// A list of history entries: each line "old (crossed out) → new" or a sentence, then
// "who · when". Text comes from #domain/HistoryText (describeChange, changeByline).
// Optional per entry: a note ("Deshecho por Pau · …") and an undo control ("Deshacer" /
// "Restaurar") with its outcome or the reason it was refused, shown in place.
import type { ChangeLine } from "#domain/HistoryText"
import type { Html } from "@effect/ui/html"

/** "Deshacer" / "Restaurar" on one entry. The caller passes the message to send. */
export interface UndoControl<M> {
  readonly label: "Deshacer" | "Restaurar"
  readonly onClick: M
  readonly busy: boolean
  /** "Deshecho" / "Restaurado" once it worked. */
  readonly done: string | null
  /** Why the database refused, in Spanish. */
  readonly error: string | null
  /** What the button acts on, for its accessible name ("Deshacer: Cel David"). */
  readonly target: string
}

export interface ChangeItem<M = never> {
  readonly key: string
  readonly lines: ReadonlyArray<ChangeLine>
  readonly byline: string
  readonly note?: string | undefined
  readonly undo?: UndoControl<M> | null | undefined
}

export const ChangeLineView = <M>(h: Html.H<M>, line: ChangeLine) =>
  line.text !== undefined
    ? h.span.class("change__line").children(line.text)
    : h.span.class("change__line").children(
      line.label !== undefined ? `${line.label}: ` : "",
      h.s.class("change__old").children(h.span.class("visually-hidden").children("antes "), line.before ?? ""),
      " → ",
      h.span.class("change__new").children(line.after ?? "")
    )

/** The undo button with its outcome or refusal reason (nothing when `undo` is null). */
export const UndoControlView = <M>(h: Html.H<M>, undo: UndoControl<M> | null | undefined) =>
  undo === null || undo === undefined
    ? h.span.class("undo").attr("hidden", "")
    : h.div.class("undo").children(
      undo.done !== null
        ? h.span.class("saved").attr("role", "status").attr("data-testid", "undo-done").children(undo.done)
        : h.button.class("btn btn--chip undo__button").attr("type", "button")
          .attr("aria-label", `${undo.label}: ${undo.target}`)
          .attr("data-testid", "undo-button")
          .attr("aria-busy", undo.busy ? "true" : undefined)
          .disabled(undo.busy)
          .on("click", undo.onClick)
          .children(undo.busy ? `${undo.label}…` : undo.label),
      undo.error !== null &&
        h.span.class("undo__error").attr("role", "alert").attr("data-testid", "undo-error").children(undo.error)
    )

export const ChangeList = <M>(h: Html.H<M>, items: ReadonlyArray<ChangeItem<M>>) =>
  h.ul.class("changes").attr("role", "list").children(
    ...items.map((item) =>
      h.li.key(item.key).class("change").attr("data-testid", "change").attr("data-change-id", item.key).children(
        ...item.lines.map((line) => ChangeLineView(h, line)),
        h.span.class("small muted").children(item.byline),
        item.note !== undefined && h.span.class("small muted").attr("data-testid", "change-note").children(item.note),
        item.undo !== undefined && item.undo !== null && UndoControlView(h, item.undo)
      )
    )
  )
