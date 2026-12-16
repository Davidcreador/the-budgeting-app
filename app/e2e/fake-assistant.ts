// A scripted Claude Messages API for the e2e tests. The app (local mode) is pointed at it with
// `window.__assistantEndpoint`; every request the app's assistant makes is answered by the next
// step of the script, as the same server-sent events the real API streams.
import type { Page, Route } from "@playwright/test"

export type FakeBlock =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "tool_use"; readonly id: string; readonly name: string; readonly input: Record<string, unknown> }

export interface FakeRequest {
  readonly model: string
  readonly system: string
  readonly tools: ReadonlyArray<{ readonly name: string }>
  readonly messages: ReadonlyArray<{ readonly role: string; readonly content: unknown }>
}

export type FakeStep = (request: FakeRequest) => ReadonlyArray<FakeBlock>

export const say = (text: string): FakeBlock => ({ type: "text", text })
export const use = (id: string, name: string, input: Record<string, unknown>): FakeBlock => ({ type: "tool_use", id, name, input })

/** Tool results in the last message of a request, by tool_use id. */
export const resultsOf = (request: FakeRequest): Record<string, string> => {
  const last = request.messages[request.messages.length - 1]
  const out: Record<string, string> = {}
  if (last === undefined || !Array.isArray(last.content)) return out
  for (const block of last.content as ReadonlyArray<{ type: string; tool_use_id?: string; content?: unknown }>) {
    if (block.type === "tool_result" && block.tool_use_id !== undefined) {
      out[block.tool_use_id] = typeof block.content === "string" ? block.content : JSON.stringify(block.content)
    }
  }
  return out
}

const sse = (blocks: ReadonlyArray<FakeBlock>, n: number): string => {
  const events: Array<[string, unknown]> = [[
    "message_start",
    {
      type: "message_start",
      message: {
        id: `msg_fake_${n}`, type: "message", role: "assistant", model: "claude-opus-5-5", content: [],
        stop_reason: null, stop_sequence: null, usage: { input_tokens: 1200, output_tokens: 1 }
      }
    }
  ]]
  blocks.forEach((block, index) => {
    if (block.type === "text") {
      events.push(["content_block_start", { type: "content_block_start", index, content_block: { type: "text", text: "" } }])
      events.push(["content_block_delta", { type: "content_block_delta", index, delta: { type: "text_delta", text: block.text } }])
    } else {
      events.push(["content_block_start", { type: "content_block_start", index, content_block: { type: "tool_use", id: block.id, name: block.name, input: {} } }])
      events.push(["content_block_delta", { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) } }])
    }
    events.push(["content_block_stop", { type: "content_block_stop", index }])
  })
  const stop = blocks.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn"
  events.push(["message_delta", { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 80 } }])
  events.push(["message_stop", { type: "message_stop" }])
  return events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join("")
}

export const ASSISTANT_PATH = "/__assistant"

/**
 * Points the app at the scripted API (before it loads) and answers its requests. `script` is
 * consumed in order; `requests` keeps what the app sent. A request with no step left gets a 500.
 */
export const fakeAssistant = async (page: Page) => {
  const script: Array<FakeStep> = []
  const requests: Array<FakeRequest> = []
  const failures: Array<string> = []
  await page.addInitScript((path) => {
    ;(window as unknown as { __assistantEndpoint: string }).__assistantEndpoint = `${location.origin}${path}`
  }, ASSISTANT_PATH)
  await page.route(`**${ASSISTANT_PATH}/v1/messages**`, async (route: Route) => {
    const request = route.request().postDataJSON() as FakeRequest
    requests.push(request)
    const step = script.shift()
    if (step === undefined) {
      failures.push("a request with no scripted answer")
      return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ type: "error", error: { type: "api_error", message: "no script" } }) })
    }
    try {
      return await route.fulfill({ status: 200, contentType: "text/event-stream", body: sse(step(request), requests.length) })
    } catch (cause) {
      failures.push(String(cause))
      return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ type: "error", error: { type: "api_error", message: String(cause) } }) })
    }
  })
  return { script, requests, failures }
}
