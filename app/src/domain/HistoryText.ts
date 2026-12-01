// Spanish text for history entries (change_history / month_history rows): what changed,
// with the old value (shown crossed out) and the new one. Pure functions; the screens decide
// the markup. Used by "Cambios de este gasto" (Editar gasto) and meant for the Historial screen.
import type { HistoryEntry } from "./Budget.ts"
import { crc, dayMonth, rate, usd, whenShort } from "./Format.ts"

/**
 * One line of a change. Either a sentence (`text`), or a field change: optional `label`,
 * `before` (crossed out) and `after`.
 */
export interface ChangeLine {
  readonly text?: string | undefined
  readonly label?: string | undefined
  readonly before?: string | undefined
  readonly after?: string | undefined
}

export interface ChangeContext {
  /** "30 noviembre" for a pay period id, to describe a move between splits. */
  readonly payPeriodLabel?: ((payPeriodId: string) => string | undefined) | undefined
}

const asNumber = (v: unknown): number | null => (v === null || v === undefined || v === "" ? null : Number(v))
const asText = (v: unknown): string | null => (v === null || v === undefined ? null : String(v))

const colonesOr = (v: unknown, empty: string) => {
  const n = asNumber(v)
  return n === null ? empty : crc(n)
}

const fundedBy = (v: unknown) => (v === "extra" ? "Extra" : "Salario")

const FIELD_LABELS: Readonly<Record<string, string>> = {
  name: "Concepto",
  label: "Nombre",
  note: "Nota",
  actual_amount_crc: "Monto real",
  funded_by: "Se paga con",
  pay_period_id: "Pago",
  received_on: "Fecha en que llegó",
  salary_usd: "Salario",
  exchange_rate: "Tipo de cambio (plan)",
  rate_date: "Fecha del tipo de cambio",
  actual_rate: "Tipo de cambio real",
  actual_rate_date: "Fecha del tipo de cambio real",
  subs_usd: "Suscripciones",
  pay_date: "Fecha de pago",
  default_amount_crc: "Monto base"
}

/** Fields that are bookkeeping, not something a person changed on purpose. */
const SKIPPED = new Set(["sort_order", "base_synced", "base_expense_id", "month_id", "deleted_at", "closed_by", "rate_source"])

const valueText = (field: string, v: unknown, ctx: ChangeContext): string => {
  switch (field) {
    case "amount_crc":
    case "default_amount_crc":
      return colonesOr(v, "—")
    case "actual_amount_crc":
      return colonesOr(v, "igual al plan")
    case "funded_by":
      return fundedBy(v)
    case "pay_period_id": {
      const id = asText(v)
      return id === null ? "—" : ctx.payPeriodLabel?.(id) ?? "otro pago"
    }
    case "salary_usd":
    case "subs_usd": {
      const n = asNumber(v)
      return n === null ? "—" : usd(n)
    }
    case "exchange_rate":
    case "actual_rate": {
      const n = asNumber(v)
      return n === null ? "sin anotar" : `₡${rate(n)}`
    }
    case "received_on":
    case "rate_date":
    case "actual_rate_date":
    case "pay_date": {
      const d = asText(v)
      return d === null ? "—" : dayMonth(d)
    }
    case "note": {
      const t = asText(v)
      return t === null || t.trim() === "" ? "sin nota" : t
    }
    default:
      return asText(v) ?? "—"
  }
}

const createdLine = (entry: HistoryEntry): ChangeLine => {
  const after = (field: string) => entry.fields.find((f) => f.field === field)?.after
  if (entry.tableName === "expenses") {
    const amount = colonesOr(after("amount_crc"), "")
    const fromBase = asText(after("base_expense_id")) !== null
    return { text: `${fromBase ? "Creado con los gastos base" : "Agregado"}${amount !== "" ? ` · ${amount}` : ""}` }
  }
  if (entry.tableName === "extra_income") {
    return { text: `Agregado · ${colonesOr(after("amount_crc"), "")}` }
  }
  return { text: "Creado" }
}

/** What one history entry changed, line by line. */
export const describeChange = (entry: HistoryEntry, ctx: ChangeContext = {}): ReadonlyArray<ChangeLine> => {
  switch (entry.action) {
    case "created":
      return [createdLine(entry)]
    case "deleted":
      return [{ text: "Eliminado" }]
    case "restored":
      return [{ text: "Restaurado" }]
    case "updated": {
      const lines: Array<ChangeLine> = []
      for (const f of entry.fields) {
        if (SKIPPED.has(f.field)) continue
        if (f.field === "paid_at") {
          lines.push({ text: asText(f.after) !== null ? "Marcado como pagado" : "Desmarcado como pagado" })
        } else if (f.field === "closed_at") {
          lines.push({ text: asText(f.after) !== null ? "Mes cerrado" : "Mes reabierto" })
        } else {
          lines.push({
            label: f.field === "amount_crc" ? undefined : FIELD_LABELS[f.field] ?? f.field,
            before: valueText(f.field, f.before, ctx),
            after: valueText(f.field, f.after, ctx)
          })
        }
      }
      return lines.length > 0 ? lines : [{ text: "Cambio" }]
    }
  }
}

/** "Pau · hoy 4:05 p. m." */
export const changeByline = (entry: HistoryEntry, now?: Date): string =>
  `${entry.changedByName ?? "Alguien"} · ${whenShort(entry.changedAt, now)}`
