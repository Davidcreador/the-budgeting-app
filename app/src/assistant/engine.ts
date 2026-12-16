// The conversation loop. It runs in the app, as the signed-in person:
//   1. the person's message (or decision) is added to the stored conversation
//   2. the model answers; when it asks for tools, look-ups run at once and changes either run
//      (settings: "aplicar sin preguntar") or wait on screen for "Aprobar" / "Rechazar"
//   3. tool results go back to the model, until it answers without asking for more
// The conversation is saved after every step, so the screen follows along (queries refresh
// on every save) and a closed app or a lost connection resumes where it stopped.
import type { BackendShape } from "#backend/Backend"
import type { BackendError } from "#domain/Budget"
import { errorText } from "#domain/Errors"
import { Effect, Option } from "effect"
import type { AssistantBlock, AssistantMessage, AssistantReply } from "./model.ts"
import { ASSISTANT_SYSTEM_PROMPT, contextBlock } from "./prompt.ts"
import { ASSISTANT_TOOLS, describeCall, runTool, todayInCostaRica } from "./tools.ts"
import { isWrite, REJECTED_PREFIX, type ToolCall, unresolvedCalls } from "./transcript.ts"

export type AssistantInput =
  | { readonly kind: "say"; readonly text: string }
  | { readonly kind: "decide"; readonly approve: boolean }
  /** After an error or a reload: carry on from wherever the conversation stopped. */
  | { readonly kind: "resume" }

export interface AssistantOptions {
  readonly now?: (() => Date) | undefined
  /** Model calls per message, so a confused loop cannot spend without end. */
  readonly maxSteps?: number | undefined
  /** The text of the answer being written, as it grows; "" when a step ends. */
  readonly onText?: ((soFar: string) => void) | undefined
}

const DEFAULT_MAX_STEPS = 12

type ToolResult = Extract<AssistantBlock, { readonly type: "tool_result" }>

const rejected = (call: ToolCall, why: string): ToolResult => ({
  type: "tool_result",
  tool_use_id: call.id,
  is_error: true,
  content: `${REJECTED_PREFIX}: ${why} Nothing was changed. Do not retry this change unless asked.`
})

/** Runs the calls in order. With approve=false the changes are refused; look-ups and memory still run. */
const settle = (backend: BackendShape, calls: ReadonlyArray<ToolCall>, approve: boolean) =>
  Effect.forEach(calls, (call): Effect.Effect<ToolResult> =>
    !approve && isWrite(call)
      ? Effect.succeed(rejected(call, "the person pressed \"Rechazar\"."))
      : runTool(backend, call.name, call.input).pipe(
        Effect.match({
          onSuccess: (value): ToolResult => ({ type: "tool_result", tool_use_id: call.id, content: JSON.stringify(value) }),
          // The model is told what the person would be told, plus the database's own words.
          onFailure: (error): ToolResult => ({
            type: "tool_result",
            tool_use_id: call.id,
            is_error: true,
            content: `${errorText(error)} (${error.reason}: ${error.message})`
          })
        })
      ))

/** The reply as it is stored and sent back: unchanged, except that it must end in something the person can read. */
const replyBlocks = (reply: AssistantReply): Array<AssistantBlock> => {
  const asksForTools = reply.stop_reason === "tool_use"
  // A reply cut short may carry a tool call that will never get a result: it cannot be sent back.
  const blocks = (reply.content as Array<AssistantBlock>).filter((b) => asksForTools || b.type !== "tool_use")
  if (asksForTools || blocks.some((b) => b.type === "text" && b.text.trim() !== "")) return blocks
  const note = reply.stop_reason === "refusal"
    ? "No puedo ayudar con eso."
    : reply.stop_reason === "max_tokens"
    ? "La respuesta se cortó por larga. Pídame que continúe."
    : "No tengo nada que agregar."
  return [...blocks, { type: "text", text: note }]
}

export const runAssistant = (
  backend: BackendShape,
  input: AssistantInput,
  options: AssistantOptions = {}
): Effect.Effect<void, BackendError> =>
  Effect.gen(function*() {
    const conversation = yield* backend.getAssistantConversation
    const status = yield* backend.getAssistantStatus
    const messages = [...conversation.messages] as Array<AssistantMessage>
    const descriptions: Record<string, string> = { ...conversation.descriptions }
    // A copy each time: what is saved is the conversation as it was at that step.
    const save = Effect.suspend(() => backend.saveAssistantConversation(conversation.id, [...messages], { ...descriptions }))
    const waitsForDecision = (calls: ReadonlyArray<ToolCall>) => !status.autoApply && calls.some(isWrite)

    const open = unresolvedCalls(messages)
    if (input.kind === "say") {
      const text = input.text.trim()
      if (text === "") return
      const blocks: Array<AssistantBlock> = open.map((call) =>
        isWrite(call)
          ? rejected(call, "the person wrote a new message instead of approving.")
          : rejected(call, "the conversation moved on before this ran.")
      )
      if (messages.length === 0) {
        const user = yield* backend.currentUser
        const memory = yield* backend.listAssistantMemory
        const who = Option.match(user, { onNone: () => "alguien de la casa", onSome: (u) => u.name })
        blocks.push({ type: "text", text: contextBlock(who, todayInCostaRica((options.now ?? (() => new Date()))()), memory) })
      }
      blocks.push({ type: "text", text })
      messages.push({ role: "user", content: blocks })
    } else if (input.kind === "decide") {
      if (open.length === 0) return
      messages.push({ role: "user", content: yield* settle(backend, open, input.approve) })
    } else {
      const last = messages[messages.length - 1]
      if (last === undefined) return
      if (open.length > 0) {
        if (waitsForDecision(open)) return
        messages.push({ role: "user", content: yield* settle(backend, open, true) })
      } else if (last.role === "assistant") {
        return
      }
    }
    yield* save

    for (let step = 0; step < (options.maxSteps ?? DEFAULT_MAX_STEPS); step++) {
      const reply = yield* backend.assistantComplete({
        system: ASSISTANT_SYSTEM_PROMPT,
        tools: ASSISTANT_TOOLS,
        messages,
        onText: options.onText
      })
      messages.push({ role: "assistant", content: replyBlocks(reply) })
      const calls = unresolvedCalls(messages)
      // Said now, before anything runs: "₡40.000 → ₡45.000" must keep saying that afterwards.
      for (const call of calls.filter(isWrite)) descriptions[call.id] = yield* describeCall(backend, call.name, call.input)
      yield* save
      options.onText?.("")
      if (calls.length === 0 || waitsForDecision(calls)) return
      messages.push({ role: "user", content: yield* settle(backend, calls, true) })
      yield* save
    }
  })
