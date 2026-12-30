// A row that can be taken off its list with a swipe to the left, and the notice that follows it.
// The gesture itself is pwa/swipe.ts; the styles are `.swipe*` and `.undo-toast` in components.css.
// Nothing is asked before: the notice offers "Deshacer" for a few seconds.
import { Command } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import type * as View from "@effect/ui/View"
import { Effect, Schema } from "effect"

/** What was just taken off, while it can be undone from the notice. */
export const Removed = Schema.Struct({ id: Schema.String, name: Schema.String })
export type Removed = typeof Removed.Type

/**
 * Wraps a row. `onRemove` null (no signal): the row cannot be swiped. "Quitar" is under the row, and
 * is reachable with the keyboard, which uncovers it.
 */
export const SwipeRow = <M, R>(
  h: Html.H<M>,
  options: { readonly key: string; readonly name: string; readonly onRemove: M | null },
  row: View.Content<M, R>
) =>
  h.div.key(options.key).class("swipe").children(
    h.div.class("swipe__front").children(row),
    options.onRemove !== null &&
      h.button.class("swipe__action").attr("type", "button").attr("aria-label", `Quitar ${options.name}`).attr("data-testid", "swipe-remove")
        .on("click", options.onRemove).children(h.span.class("swipe__label").children("Quitar"))
  )

/** The notice over the tabs. Always on the page, so a screen reader announces what appears in it. */
export const UndoToast = <M>(h: Html.H<M>, removed: Removed | null, onUndo: M) =>
  h.div.class("undo-toast").attr("role", "status").children(
    removed !== null &&
      h.div.key(removed.id).class("undo-toast__card").attr("data-testid", "undo-toast").children(
        h.span.class("undo-toast__text").children(`Se quitó «${removed.name}».`),
        h.button.class("undo-toast__button").attr("type", "button").on("click", onUndo).children("Deshacer")
      )
  )

/** Ends the time to undo: gives back the id it was for. Another removal starts it again. */
export const UndoTime = Command.make(
  "groceries/UndoTime",
  { args: { id: Schema.String }, mode: "switch" },
  ({ id }) => Effect.sleep("7 seconds").pipe(Effect.as(id))
)
