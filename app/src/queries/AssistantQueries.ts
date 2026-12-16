// Read queries for "Asistente". They refresh on BudgetKeys like every other read: the
// conversation is saved after each step, which invalidates them, so the screen follows along.
import { toView } from "#assistant/transcript"
import type { AssistantMessage } from "#assistant/model"
import { Backend } from "#backend/Backend"
import { AssistantMemory, AssistantStatus, AssistantView } from "#domain/Assistant"
import { BackendError, BudgetKeys } from "#domain/Budget"
import { Query } from "@effect/ui"
import { Effect, Schema } from "effect"

/** The conversation in progress, as the screen shows it. */
export class GetAssistantView extends Query.Service<GetAssistantView>()("assistant/GetAssistantView", {
  success: AssistantView,
  error: BackendError,
  staleTime: "30 seconds",
  reactivityKeys: () => BudgetKeys
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => () =>
      Effect.map(backend.getAssistantConversation, (c) => toView(c.id, c.messages as ReadonlyArray<AssistantMessage>, c.descriptions))
    )
  )
}

export class GetAssistantStatus extends Query.Service<GetAssistantStatus>()("assistant/GetAssistantStatus", {
  success: AssistantStatus,
  error: BackendError,
  staleTime: "30 seconds",
  reactivityKeys: () => BudgetKeys
}) {
  static readonly layer = this.toLayer(Backend.useSync((backend) => () => backend.getAssistantStatus))
}

export class ListAssistantMemory extends Query.Service<ListAssistantMemory>()("assistant/ListAssistantMemory", {
  success: Schema.Array(AssistantMemory),
  error: BackendError,
  staleTime: "30 seconds",
  reactivityKeys: () => BudgetKeys
}) {
  static readonly layer = this.toLayer(Backend.useSync((backend) => () => backend.listAssistantMemory))
}
