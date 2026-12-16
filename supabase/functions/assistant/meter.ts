// What a model call cost. Plain TypeScript with no imports, so the app's unit tests can run
// it too (app/src/assistant/meter.test.ts).

export interface Usage {
  readonly input_tokens: number
  readonly output_tokens: number
  readonly cache_read_input_tokens: number
  readonly cache_creation_input_tokens: number
}

/** US dollars per million tokens: input, output, cache read, cache write. */
const PRICES: Readonly<Record<string, readonly [number, number, number, number]>> = {
  "claude-opus-5-5": [4, 20, 0.2, 5],
  // A request declined by the first model can be answered by one of these (server-side fallback).
  "claude-opus-5": [5, 25, 0.5, 6.25],
  "claude-opus-4-8": [5, 25, 0.5, 6.25]
}
/** A model not listed is charged at the dearest rate here, so the cap errs on the safe side. */
const DEAREST = PRICES["claude-opus-5"]

/** The models the function forwards requests for. */
export const ALLOWED_MODELS: ReadonlyArray<string> = ["claude-opus-5-5"]
export const MAX_TOKENS = 16000

export const emptyUsage: Usage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }

const count = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined)

/** Takes the counts present in `next` over the ones in `usage` (stream events repeat cumulative totals). */
export const mergeUsage = (usage: Usage, next: unknown): Usage => {
  if (typeof next !== "object" || next === null) return usage
  const n = next as Record<string, unknown>
  return {
    input_tokens: count(n.input_tokens) ?? usage.input_tokens,
    output_tokens: count(n.output_tokens) ?? usage.output_tokens,
    cache_read_input_tokens: count(n.cache_read_input_tokens) ?? usage.cache_read_input_tokens,
    cache_creation_input_tokens: count(n.cache_creation_input_tokens) ?? usage.cache_creation_input_tokens
  }
}

export const costUsd = (model: string, usage: Usage): number => {
  const [input, output, cacheRead, cacheWrite] = PRICES[model] ?? DEAREST
  const dollars = (usage.input_tokens * input + usage.output_tokens * output + usage.cache_read_input_tokens * cacheRead +
    usage.cache_creation_input_tokens * cacheWrite) / 1_000_000
  return Math.round(dollars * 10_000) / 10_000
}

/** The model that answered and the final usage of a streamed reply (the text of its SSE body). */
export const usageFromSse = (body: string, requestedModel: string): { readonly model: string; readonly usage: Usage } => {
  let model = requestedModel
  let usage = emptyUsage
  for (const line of body.split("\n")) {
    if (!line.startsWith("data:")) continue
    let event: { readonly type?: unknown; readonly message?: { readonly model?: unknown; readonly usage?: unknown }; readonly usage?: unknown }
    try {
      event = JSON.parse(line.slice(5))
    } catch {
      continue
    }
    if (event.type === "message_start") {
      if (typeof event.message?.model === "string") model = event.message.model
      usage = mergeUsage(usage, event.message?.usage)
    } else if (event.type === "message_delta") {
      usage = mergeUsage(usage, event.usage)
    }
  }
  return { model, usage }
}

/** The same for a reply that was not streamed (the parsed JSON body). */
export const usageFromJson = (body: unknown, requestedModel: string): { readonly model: string; readonly usage: Usage } => {
  const b = (typeof body === "object" && body !== null ? body : {}) as { readonly model?: unknown; readonly usage?: unknown }
  return { model: typeof b.model === "string" ? b.model : requestedModel, usage: mergeUsage(emptyUsage, b.usage) }
}
