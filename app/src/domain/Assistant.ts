// "Asistente": the finance helper. Domain types shared by both backends and the UI.
// The conversation is stored exactly as it is sent to the model (src/assistant/engine.ts);
// what the screen shows is derived from it (src/assistant/transcript.ts).
import { Schema } from "effect"

/** At most this many characters per thing remembered (database CHECK assistant_memory_content_length). */
export const MEMORY_MAX_LENGTH = 500

export const AssistantConversation = Schema.Struct({
  id: Schema.String,
  /** The API transcript: user, assistant and tool-result messages, in order. */
  messages: Schema.Array(Schema.Unknown),
  /** What each proposed change said it would do, by tool call id (written before it runs). */
  descriptions: Schema.Record(Schema.String, Schema.String),
  createdAt: Schema.String
})
export type AssistantConversation = typeof AssistantConversation.Type

export const AssistantMemory = Schema.Struct({
  id: Schema.String,
  content: Schema.String,
  createdAt: Schema.String
})
export type AssistantMemory = typeof AssistantMemory.Type

/** assistant_status: the household's settings and what this month has cost. */
export const AssistantStatus = Schema.Struct({
  monthlyCapUsd: Schema.Number,
  /** true: changes are applied without asking first. */
  autoApply: Schema.Boolean,
  spentUsd: Schema.Number
})
export type AssistantStatus = typeof AssistantStatus.Type

export const AssistantSettingsPatch = Schema.Struct({
  monthlyCapUsd: Schema.optionalKey(Schema.Number),
  autoApply: Schema.optionalKey(Schema.Boolean)
})
export type AssistantSettingsPatch = typeof AssistantSettingsPatch.Type

/** One thing on the conversation screen. */
export const AssistantItem = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("user"), key: Schema.String, text: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("assistant"), key: Schema.String, text: Schema.String }),
  /** What it looked at ("Consultó: el mes, el historial"). */
  Schema.Struct({ kind: Schema.Literal("looked"), key: Schema.String, text: Schema.String }),
  /** A change it made (or tried to make). */
  Schema.Struct({
    kind: Schema.Literal("change"),
    key: Schema.String,
    text: Schema.String,
    outcome: Schema.Literals(["done", "failed", "rejected"])
  }),
  /** A change waiting for "Aprobar" / "Rechazar". */
  Schema.Struct({ kind: Schema.Literal("proposal"), key: Schema.String, text: Schema.String })
])
export type AssistantItem = typeof AssistantItem.Type

export const AssistantView = Schema.Struct({
  conversationId: Schema.String,
  items: Schema.Array(AssistantItem),
  /** How many changes wait for a decision. */
  pendingCount: Schema.Number,
  /** The last message is the person's (or tool results) and no answer came: offer "Reintentar". */
  unanswered: Schema.Boolean
})
export type AssistantView = typeof AssistantView.Type

export const usdCents = (amount: number): string => `$${amount.toFixed(2)}`
