// Row mapping for the assistant's tables: the same JSON shape from PostgREST and from
// to_jsonb, so both backends share it.
import type { AssistantConversation, AssistantMemory, AssistantSettingsPatch, AssistantStatus } from "#domain/Assistant"
import type { Row } from "./rows.ts"

const str = (v: unknown): string => (v === null || v === undefined ? "" : String(v))

export const toAssistantConversation = (r: Row): AssistantConversation => ({
  id: str(r.id),
  messages: Array.isArray(r.messages) ? r.messages : [],
  descriptions: typeof r.descriptions === "object" && r.descriptions !== null && !Array.isArray(r.descriptions)
    ? Object.fromEntries(Object.entries(r.descriptions as Record<string, unknown>).map(([k, v]) => [k, str(v)]))
    : {},
  createdAt: str(r.created_at)
})

export const toAssistantMemory = (r: Row): AssistantMemory => ({
  id: str(r.id),
  content: str(r.content),
  createdAt: str(r.created_at)
})

export const toAssistantStatus = (r: Row | undefined): AssistantStatus => ({
  monthlyCapUsd: Number(r?.monthly_cap_usd ?? 0),
  autoApply: r?.auto_apply === true,
  spentUsd: Number(r?.spent_usd ?? 0)
})

export const assistantSettingsColumns = (patch: AssistantSettingsPatch): Record<string, unknown> => ({
  ...(patch.monthlyCapUsd !== undefined ? { monthly_cap_usd: patch.monthlyCapUsd } : {}),
  ...(patch.autoApply !== undefined ? { auto_apply: patch.autoApply } : {})
})
