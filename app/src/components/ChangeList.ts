// A list of history entries: each line "old (crossed out) → new" or a sentence, then
// "who · when". Text comes from #domain/HistoryText (describeChange, changeByline).
import type { ChangeLine } from "#domain/HistoryText"
import type { Html } from "@effect/ui/html"

export interface ChangeItem {
  readonly key: string
  readonly lines: ReadonlyArray<ChangeLine>
  readonly byline: string
}

const Line = <M>(h: Html.H<M>, line: ChangeLine) =>
  line.text !== undefined
    ? h.span.class("change__line").children(line.text)
    : h.span.class("change__line").children(
      line.label !== undefined ? `${line.label}: ` : "",
      h.s.class("change__old").children(h.span.class("visually-hidden").children("antes "), line.before ?? ""),
      " → ",
      h.span.class("change__new").children(line.after ?? "")
    )

export const ChangeList = <M>(h: Html.H<M>, items: ReadonlyArray<ChangeItem>) =>
  h.ul.class("changes").attr("role", "list").children(
    ...items.map((item) =>
      h.li.key(item.key).class("change").attr("data-testid", "change").children(
        ...item.lines.map((line) => Line(h, line)),
        h.span.class("small muted").children(item.byline)
      )
    )
  )
