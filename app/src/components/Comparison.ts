// "Contra el mes anterior": rows of month_comparison / month_comparison_preview, grouped as
// Agregados / Quitados / Cambiaron de monto, with the old amount crossed out, the new one and
// the difference (all three from the database). Plain view functions.
import type { ComparisonRow } from "#domain/Budget"
import { crc } from "#domain/Format"
import type { Html } from "@effect/ui/html"

const GROUPS = [
  { change: "added", title: "Agregados" },
  { change: "removed", title: "Quitados" },
  { change: "changed", title: "Cambiaron de monto" }
] as const

/** "+₡3.200" / "-₡48.800". */
export const signedCrc = (n: number) => (n > 0 ? `+${crc(n)}` : crc(n))

/** "2 agregados · 1 quitado · 3 cambiaron de monto" (row counts). */
export const comparisonSummary = (rows: ReadonlyArray<ComparisonRow>): string => {
  const n = (c: ComparisonRow["change"]) => rows.filter((r) => r.change === c).length
  const parts = [
    n("added") > 0 ? `${n("added")} ${n("added") === 1 ? "agregado" : "agregados"}` : undefined,
    n("removed") > 0 ? `${n("removed")} ${n("removed") === 1 ? "quitado" : "quitados"}` : undefined,
    n("changed") > 0 ? `${n("changed")} ${n("changed") === 1 ? "cambió de monto" : "cambiaron de monto"}` : undefined
  ].filter((x) => x !== undefined)
  return parts.length === 0 ? "Mismos gastos y montos" : parts.join(" · ")
}

const Row = <M>(h: Html.H<M>, r: ComparisonRow) =>
  h.li.key(`${r.change}-${r.baseExpenseId ?? r.name}-${r.slot}`).class("compare-row")
    .attr("data-testid", "compare-row").attr("data-change", r.change).children(
      h.span.class("compare-row__name").children(
        h.span.attr("data-testid", "compare-name").children(r.name),
        h.span.class("check__sub").children(`Pago ${r.slot}`)
      ),
      h.span.class("compare-row__amounts").children(
        r.previousAmountCrc !== null &&
          h.s.class("change__old").attr("data-testid", "compare-previous").children(
            h.span.class("visually-hidden").children("antes "),
            crc(r.previousAmountCrc)
          ),
        r.previousAmountCrc !== null && r.currentAmountCrc !== null && " → ",
        r.currentAmountCrc !== null &&
          h.span.class("change__new").attr("data-testid", "compare-current").children(crc(r.currentAmountCrc)),
        h.span.class("compare-row__diff", r.differenceCrc > 0 ? "is-up" : "is-down").attr("data-testid", "compare-diff")
          .children(signedCrc(r.differenceCrc))
      )
    )

/** The three groups (only those with rows). `limit` shortens each group (compact versions). */
export const ComparisonGroups = <M>(h: Html.H<M>, rows: ReadonlyArray<ComparisonRow>, limit?: number) =>
  h.div.class("compare").attr("data-testid", "compare-groups").children(
    ...GROUPS.map((g) => {
      const mine = rows.filter((r) => r.change === g.change)
      const shown = limit === undefined ? mine : mine.slice(0, limit)
      return mine.length > 0 &&
        h.section.key(g.change).class("compare__group").attr("data-testid", `compare-${g.change}`).children(
          h.h3.class("compare__title").children(`${g.title} (${mine.length})`),
          h.ul.class("compare__rows").attr("role", "list").children(...shown.map((r) => Row(h, r))),
          shown.length < mine.length && h.span.class("small muted").children(`y ${mine.length - shown.length} más`)
        )
    })
  )
