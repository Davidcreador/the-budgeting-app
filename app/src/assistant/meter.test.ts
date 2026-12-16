// The Edge Function's cost arithmetic (supabase/functions/assistant/meter.ts).
import { describe, expect, it } from "vitest"
import { ALLOWED_MODELS, costUsd, emptyUsage, usageFromJson, usageFromSse } from "../../../supabase/functions/assistant/meter.ts"
import { ASSISTANT_MAX_TOKENS, ASSISTANT_MODEL } from "./model.ts"
import { MAX_TOKENS } from "../../../supabase/functions/assistant/meter.ts"

describe("assistant function metering", () => {
  it("forwards exactly the model and the size the app asks for", () => {
    expect(ALLOWED_MODELS).toEqual([ASSISTANT_MODEL])
    expect(MAX_TOKENS).toBe(ASSISTANT_MAX_TOKENS)
  })

  it("prices a call from its tokens, cache included", () => {
    expect(costUsd(ASSISTANT_MODEL, emptyUsage)).toBe(0)
    // 10k input at $4/M + 2k output at $20/M + 50k cache read at $0.20/M + 5k cache write at $5/M.
    expect(costUsd(ASSISTANT_MODEL, { input_tokens: 10_000, output_tokens: 2_000, cache_read_input_tokens: 50_000, cache_creation_input_tokens: 5_000 }))
      .toBe(0.115)
    // A model it has no price for is charged at the dearest rate.
    expect(costUsd("something-new", { ...emptyUsage, input_tokens: 1_000_000 })).toBe(5)
  })

  it("reads the usage of a streamed reply: the last totals win, and the model that answered", () => {
    const sse = [
      "event: message_start",
      `data: {"type":"message_start","message":{"model":"claude-opus-5","usage":{"input_tokens":120,"cache_read_input_tokens":900,"cache_creation_input_tokens":30,"output_tokens":1}}}`,
      "",
      "event: content_block_delta",
      `data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"data: {not json"}}`,
      "",
      "event: message_delta",
      `data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":345}}`,
      "data: [DONE]",
      ""
    ].join("\n")
    expect(usageFromSse(sse, ASSISTANT_MODEL)).toEqual({
      model: "claude-opus-5",
      usage: { input_tokens: 120, output_tokens: 345, cache_read_input_tokens: 900, cache_creation_input_tokens: 30 }
    })
    expect(usageFromSse("", ASSISTANT_MODEL)).toEqual({ model: ASSISTANT_MODEL, usage: emptyUsage })
  })

  it("reads the usage of a plain JSON reply", () => {
    expect(usageFromJson({ model: "m", usage: { input_tokens: 5, output_tokens: 7, cache_read_input_tokens: null } }, "x")).toEqual({
      model: "m",
      usage: { ...emptyUsage, input_tokens: 5, output_tokens: 7 }
    })
    expect(usageFromJson("nonsense", "x")).toEqual({ model: "x", usage: emptyUsage })
  })
})
