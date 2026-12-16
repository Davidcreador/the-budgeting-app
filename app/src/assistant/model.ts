// The one place that talks to the Claude API. The browser never holds the API key: requests
// go to the `assistant` Edge Function (supabase/functions/assistant), which checks the
// person's session, enforces the monthly spending cap, adds the key and forwards them.
import { BackendError } from "#domain/Budget"
import type Anthropic from "@anthropic-ai/sdk"
import type { AssistantTool } from "./tools.ts"

export type AssistantMessage = Anthropic.Beta.BetaMessageParam
export type AssistantBlock = Anthropic.Beta.BetaContentBlockParam
export type AssistantReply = Anthropic.Beta.BetaMessage

export interface AssistantRequest {
  readonly system: string
  readonly tools: ReadonlyArray<AssistantTool>
  readonly messages: ReadonlyArray<AssistantMessage>
  /** Called with the answer's text so far while it is being written, so the screen can show it. */
  readonly onText?: ((soFar: string) => void) | undefined
}

/** Where the function is and how this person proves who they are. */
export interface AssistantEndpoint {
  readonly baseURL: string
  readonly headers: Readonly<Record<string, string>>
}

/** The function only forwards requests for this model. */
export const ASSISTANT_MODEL = "claude-opus-5-5"
export const ASSISTANT_MAX_TOKENS = 16000

const toApiTool = (t: AssistantTool): Anthropic.Beta.BetaTool => ({
  name: t.name,
  description: t.description,
  input_schema: { type: "object", properties: t.properties, required: [...t.required], additionalProperties: false }
})

export const complete = async (endpoint: AssistantEndpoint, request: AssistantRequest): Promise<AssistantReply> => {
  // Loaded on first use: the SDK stays out of the app's first download.
  const { default: AnthropicClient } = await import("@anthropic-ai/sdk")
  const client = new AnthropicClient({
    // Not a key: the function replaces this header with the real one, which never leaves the server.
    apiKey: "added-by-the-assistant-function",
    baseURL: endpoint.baseURL,
    defaultHeaders: endpoint.headers,
    dangerouslyAllowBrowser: true,
    maxRetries: 1
  })
  try {
    const stream = client.beta.messages
      .stream({
        model: ASSISTANT_MODEL,
        max_tokens: ASSISTANT_MAX_TOKENS,
        thinking: { type: "adaptive" },
        output_config: { effort: "medium" },
        // A request the model declines for policy reasons is retried on the recommended fallback.
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        // Tools and system prompt never change, the conversation only grows: cache the prefix.
        cache_control: { type: "ephemeral" },
        system: request.system,
        tools: request.tools.map(toApiTool),
        messages: [...request.messages]
      })
    const onText = request.onText
    if (onText !== undefined) stream.on("text", (_delta, soFar) => onText(soFar))
    return await stream.finalMessage()
  } catch (cause) {
    if (cause instanceof AnthropicClient.APIConnectionError) throw new BackendError({ reason: "network", message: cause.message })
    if (cause instanceof AnthropicClient.AuthenticationError) throw new BackendError({ reason: "auth", message: cause.message })
    if (cause instanceof AnthropicClient.PermissionDeniedError) throw new BackendError({ reason: "not_allowed", message: cause.message })
    if (cause instanceof AnthropicClient.APIError) {
      // The function's own refusals use the API's error shape with these types.
      const type = (cause.error as { readonly error?: { readonly type?: unknown } } | undefined)?.error?.type
      const reason = type === "assistant_cap_reached" ? "limit"
        : type === "assistant_not_configured" || cause.status === 404 ? "unavailable"
        : cause instanceof AnthropicClient.RateLimitError || (cause.status ?? 0) >= 500 ? "network"
        : "unknown"
      throw new BackendError({ reason, message: `${cause.status ?? ""} ${cause.message}`.trim() })
    }
    throw new BackendError({ reason: "unknown", message: cause instanceof Error ? cause.message : String(cause) })
  }
}
