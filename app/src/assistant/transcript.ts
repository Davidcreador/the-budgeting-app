// From the stored conversation (the API transcript) to what the screen shows. Pure.
import type { AssistantItem, AssistantView } from "#domain/Assistant"
import type { AssistantBlock, AssistantMessage } from "./model.ts"
import { CONTEXT_OPEN } from "./prompt.ts"
import { findTool } from "./tools.ts"

/** A tool result that starts with this was refused by the person, not by the database. */
export const REJECTED_PREFIX = "REJECTED BY THE PERSON"

export interface ToolCall {
  readonly id: string
  readonly name: string
  readonly input: unknown
}

const blocksOf = (message: AssistantMessage): ReadonlyArray<AssistantBlock> =>
  typeof message.content === "string"
    ? [{ type: "text", text: message.content }]
    : ((message.content ?? []) as ReadonlyArray<AssistantBlock>)

const resultText = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
    ? content.map((b) => (typeof b === "object" && b !== null && "text" in b ? String((b as { text: unknown }).text) : "")).join("")
    : ""

/** The tool calls of the last assistant message that have no result yet. */
export const unresolvedCalls = (messages: ReadonlyArray<AssistantMessage>): ReadonlyArray<ToolCall> => {
  const last = messages[messages.length - 1]
  if (last === undefined || last.role !== "assistant") return []
  return blocksOf(last).flatMap((b) => (b.type === "tool_use" ? [{ id: b.id, name: b.name, input: b.input }] : []))
}

export const isWrite = (call: ToolCall): boolean => findTool(call.name)?.kind === "write"

export const toView = (
  conversationId: string,
  messages: ReadonlyArray<AssistantMessage>,
  descriptions: Readonly<Record<string, string>>
): AssistantView => {
  const results = new Map<string, { readonly failed: boolean; readonly rejected: boolean }>()
  for (const message of messages) {
    if (message.role !== "user") continue
    for (const b of blocksOf(message)) {
      if (b.type !== "tool_result") continue
      const rejected = resultText(b.content).startsWith(REJECTED_PREFIX)
      results.set(b.tool_use_id, { failed: b.is_error === true && !rejected, rejected })
    }
  }

  const items: Array<AssistantItem> = []
  let pendingCount = 0
  const looked = (key: string, label: string) => {
    const last = items[items.length - 1]
    // Several look-ups in a row read as one line.
    if (last !== undefined && last.kind === "looked") {
      if (!last.text.split(", ").includes(label)) items[items.length - 1] = { ...last, text: `${last.text}, ${label}` }
    } else {
      items.push({ kind: "looked", key, text: label })
    }
  }

  messages.forEach((message, m) => {
    blocksOf(message).forEach((b, i) => {
      const key = `${m}-${i}`
      if (b.type === "text") {
        const text = b.text.trim()
        if (text === "" || text.startsWith(CONTEXT_OPEN)) return
        items.push({ kind: message.role === "user" ? "user" : "assistant", key, text })
        return
      }
      if (message.role !== "assistant" || b.type !== "tool_use") return
      const tool = findTool(b.name)
      const result = results.get(b.id)
      if (tool === undefined || tool.kind === "read") {
        if (result !== undefined && !result.failed) looked(key, tool?.label ?? b.name)
        return
      }
      const text = tool.kind === "memory"
        ? (b.name === "remember" ? `Recordar: «${String((b.input as { fact?: unknown } | null)?.fact ?? "")}»` : "Olvidar un recuerdo.")
        : descriptions[b.id] ?? `${tool.label}.`
      if (result === undefined) {
        // Memory and look-ups never wait for a decision; only changes to the budget do.
        if (tool.kind === "write") {
          pendingCount += 1
          items.push({ kind: "proposal", key, text })
        }
        return
      }
      items.push({ kind: "change", key, text, outcome: result.rejected ? "rejected" : result.failed ? "failed" : "done" })
    })
  })

  const last = messages[messages.length - 1]
  const unanswered = last !== undefined && (last.role === "user" || (unresolvedCalls(messages).length > 0 && pendingCount === 0))
  return { conversationId, items, pendingCount, unanswered }
}
