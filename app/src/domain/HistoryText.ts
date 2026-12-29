// Spanish text for history entries (change_history / month_history rows): what changed,
// with the old value (shown crossed out) and the new one. Pure functions; the screens decide
// the markup. Used by "Cambios de este gasto" (Editar gasto) and meant for the Historial screen.
import type { HistoryEntry } from "./Budget.ts"
import { costaRicaDate, crc, dayMonth, MONTH_NAMES, monthLabel, rate, usd, whenShort } from "./Format.ts"
import { noteColorName } from "./Notes.ts"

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
  period_start: "Mes",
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
  default_amount_crc: "Monto base",
  body: "Texto",
  color: "Color"
}

/** A note's text in one line, cut to `max` characters ("…"), for old → new lines. */
export const noteSnippet = (text: unknown, max = 80): string => {
  const t = asTextOrEmpty(text).replace(/\s+/g, " ").trim()
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t
}
const asTextOrEmpty = (v: unknown): string => (v === null || v === undefined ? "" : String(v))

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
    case "period_start": {
      const d = asText(v)
      return d === null ? "—" : monthLabel(d)
    }
    case "note": {
      const t = asText(v)
      return t === null || t.trim() === "" ? "sin nota" : t
    }
    case "body":
      return noteSnippet(v) || "—"
    case "color":
      return asText(v) === null ? "—" : noteColorName(String(v))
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
  if (entry.tableName === "notes") {
    return { text: `Agregada · ${noteColorName(String(after("color") ?? ""))}` }
  }
  return { text: "Creado" }
}

/** What one history entry changed, line by line. */
export const describeChange = (entry: HistoryEntry, ctx: ChangeContext = {}): ReadonlyArray<ChangeLine> => {
  switch (entry.action) {
    case "created":
      return [createdLine(entry)]
    case "deleted":
      return [{ text: entry.tableName === "notes" ? "Eliminada" : "Eliminado" }]
    case "restored":
      return [{ text: entry.tableName === "notes" ? "Restaurada" : "Restaurado" }]
    case "updated": {
      const lines: Array<ChangeLine> = []
      for (const f of entry.fields) {
        if (f.field === "base_expense_id" && entry.tableName === "expenses") {
          lines.push({ text: asText(f.after) !== null ? "Ahora se repite cada mes" : "Ya no se repite cada mes" })
          continue
        }
        if (SKIPPED.has(f.field)) continue
        if (f.field === "paid_at") {
          lines.push({ text: asText(f.after) !== null ? "Marcado como pagado" : "Desmarcado como pagado" })
        } else if (f.field === "done_at" && entry.tableName === "notes") {
          lines.push({ text: asText(f.after) !== null ? "Marcada como lista" : "Reabierta" })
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

/**
 * One entry of "Cambios de esta nota" (the note's own history): what happened, said once
 * ("Marcada como lista", "Texto: old → new", "Agregada · Amarillo"), then who and when. The kind
 * ("Nota lista", "Nota cambiada") is not repeated under it; only an undo says "Deshecho".
 */
export const noteChangeText = (entry: HistoryEntry, now?: Date): { readonly lines: ReadonlyArray<ChangeLine>; readonly byline: string } => ({
  lines: describeChange(entry),
  byline: entry.undoOf !== null && entry.action !== "restored" ? `Deshecho · ${changeByline(entry, now)}` : changeByline(entry, now)
})

// ---- Historial screen (phase 3) ----

/** The label of an entry on the Historial screen. */
export type HistoryKind =
  | "Agregado"
  | "Cambio"
  | "Eliminado"
  | "Restaurado"
  | "Mes creado"
  | "Mes cerrado"
  | "Mes reabierto"
  | "Deshecho"
  | "Nota agregada"
  | "Nota cambiada"
  | "Nota lista"
  | "Nota reabierta"
  | "Nota eliminada"
  | "Nota restaurada"

/** The filter chip an entry belongs to ("Todo" shows all). */
export type HistoryCategory = "agregados" | "cambios" | "eliminados"

/** Colour of the timeline dot. */
export type HistoryTone = "add" | "edit" | "del" | "month"

const closedAtField = (entry: HistoryEntry) => entry.fields.find((f) => f.field === "closed_at")

const doneAtField = (entry: HistoryEntry) => entry.fields.find((f) => f.field === "done_at")

const noteKind = (entry: HistoryEntry): HistoryKind => {
  switch (entry.action) {
    case "created":
      return "Nota agregada"
    case "deleted":
      return "Nota eliminada"
    case "restored":
      return "Nota restaurada"
    case "updated": {
      const done = doneAtField(entry)
      if (done !== undefined && entry.fields.length === 1) return asText(done.after) !== null ? "Nota lista" : "Nota reabierta"
      return "Nota cambiada"
    }
  }
}

export const historyKind = (entry: HistoryEntry): HistoryKind => {
  if (entry.undoOf !== null) return entry.action === "restored" ? "Restaurado" : "Deshecho"
  if (entry.tableName === "notes") return noteKind(entry)
  if (entry.tableName === "months") {
    if (entry.action === "created") return "Mes creado"
    const closed = closedAtField(entry)
    if (closed !== undefined) return asText(closed.after) !== null ? "Mes cerrado" : "Mes reabierto"
  }
  switch (entry.action) {
    case "created":
      return "Agregado"
    case "deleted":
      return "Eliminado"
    case "restored":
      return "Restaurado"
    case "updated":
      return "Cambio"
  }
}

export const historyCategory = (kind: HistoryKind): HistoryCategory =>
  kind === "Agregado" || kind === "Mes creado" || kind === "Nota agregada" ? "agregados"
  : kind === "Eliminado" || kind === "Nota eliminada" ? "eliminados"
  : "cambios"

const tone = (kind: HistoryKind): HistoryTone =>
  kind === "Agregado" || kind === "Restaurado" || kind === "Nota agregada" || kind === "Nota restaurada" ? "add"
  : kind === "Eliminado" || kind === "Nota eliminada" ? "del"
  : kind === "Mes creado" || kind === "Mes cerrado" || kind === "Mes reabierto" ? "month"
  : "edit"

/**
 * "Deshacer" / "Restaurar", or null where the database would refuse for sure:
 * a closed month, a change already undone, creating a month or a split (not undoable),
 * closing / reopening (use "Reabrir mes" / "Cerrar mes" instead).
 */
export const undoLabel = (entry: HistoryEntry, monthClosed: boolean): "Deshacer" | "Restaurar" | null => {
  if (monthClosed || entry.undoneBy !== null) return null
  if ((entry.tableName === "months" || entry.tableName === "pay_periods") && entry.action === "created") return null
  if (entry.tableName === "months" && closedAtField(entry) !== undefined) return null
  return entry.action === "deleted" ? "Restaurar" : "Deshacer"
}

/** One block of the Historial timeline: an entry, or "Mes creado" with what it copied. */
export interface HistoryItem {
  readonly entry: HistoryEntry
  readonly kind: HistoryKind
  readonly category: HistoryCategory
  readonly tone: HistoryTone
  readonly title: string
  readonly lines: ReadonlyArray<ChangeLine>
  readonly detail: string | undefined
}

/** "30 noviembre" -> "Pago del 30 de noviembre". */
const PERIOD_LINE = (label: string | undefined) => (label === undefined ? undefined : `Pago del ${label.replace(" ", " de ")}`)

const fieldAfter = (entry: HistoryEntry, field: string) => entry.fields.find((f) => f.field === field)?.after

/**
 * Turns month_history rows (newest first) into Historial items. Rows written by the same
 * operation as a "Mes creado" (same transaction) are folded into it: "12 gastos base".
 */
export const historyItems = (
  entries: ReadonlyArray<HistoryEntry>,
  ctx: ChangeContext & { readonly salaryLine?: string | undefined } = {}
): ReadonlyArray<HistoryItem> => {
  const created = entries.find((e) => e.tableName === "months" && e.action === "created")
  const folded = (e: HistoryEntry) =>
    created !== undefined && e !== created && e.txId !== null && e.txId === created.txId && e.action === "created"
  const items: Array<HistoryItem> = []
  for (const entry of entries) {
    if (folded(entry)) continue
    const kind = historyKind(entry)
    const base = { entry, kind, category: historyCategory(kind), tone: tone(kind) }
    if (kind === "Mes creado") {
      const copied = entries.filter((e) => folded(e) && e.tableName === "expenses").length
      const salary = asNumber(fieldAfter(entry, "salary_usd"))
      const rateValue = asNumber(fieldAfter(entry, "exchange_rate"))
      items.push({
        ...base,
        title: `${entry.rowName ?? "Mes"} · ${copied} ${copied === 1 ? "gasto base" : "gastos base"}`,
        lines: [],
        detail: salary !== null && rateValue !== null ? `Salario ${usd(salary)} × ₡${rate(rateValue)}` : undefined
      })
      continue
    }
    if (kind === "Mes cerrado" || kind === "Mes reabierto") {
      items.push({ ...base, title: entry.rowName ?? "Mes", lines: [], detail: undefined })
      continue
    }
    if (entry.tableName === "notes") {
      // "“Pagar marchamo antes del 31…”", then what changed (text / colour); "lista" and
      // "reabierta" are already in the kind.
      items.push({
        ...base,
        title: `“${entry.rowName ?? "Nota"}”`,
        lines: entry.action === "updated" ? describeChange(entry, ctx).filter((l) => l.text === undefined) : [],
        detail: entry.monthId !== null ? "Nota del mes" : "Nota de una lista del súper"
      })
      continue
    }
    const name = entry.rowName ?? "—"
    const period = entry.rowPayPeriodId === null ? undefined : ctx.payPeriodLabel?.(entry.rowPayPeriodId)
    const where = entry.tableName === "extra_income"
      ? "Extra del mes"
      : entry.tableName === "months"
      ? "Datos del mes"
      : entry.tableName === "pay_periods"
      ? "Fecha de pago"
      : undefined
    if (entry.action === "created" || entry.action === "deleted" || (entry.action === "restored")) {
      // Name and amount in the title, as in the design: "Feria · ₡25.000".
      const amount = entry.rowAmountCrc
      const fromBase = entry.action === "created" && asText(fieldAfter(entry, "base_expense_id") ?? null) !== null
      items.push({
        ...base,
        title: amount !== null ? `${name} · ${crc(amount)}` : name,
        lines: [],
        detail: [where ?? PERIOD_LINE(period), fromBase ? "repite cada mes" : undefined]
          .filter((x) => x !== undefined).join(" · ") || undefined
      })
      continue
    }
    const lines = describeChange(entry, ctx).filter((l) => l.text !== "Cambio")
    const allLines = lines
    items.push({
      ...base,
      title: entry.tableName === "pay_periods" ? `${name.replace("Pago ", "Pago del ")}` : name,
      lines: allLines.length > 0 ? allLines : [{ text: "Cambio" }],
      detail: [where, entry.baseChangeId !== null ? "Por un cambio en Gastos base" : undefined]
        .filter((x) => x !== undefined).join(" · ") || undefined
    })
  }
  return items
}

/** Day heading of the Historial: "Hoy, 30 de noviembre", "Ayer, 29 de noviembre", "28 de noviembre". */
export const dayHeading = (iso: string, now: Date = new Date()): string => {
  const day = costaRicaDate(new Date(iso))
  const today = costaRicaDate(now)
  const yesterday = costaRicaDate(new Date(now.getTime() - 86_400_000))
  const [y, m, d] = day.split("-").map(Number) as [number, number, number]
  const date = `${d} de ${MONTH_NAMES[m - 1] ?? ""}${String(y) === today.slice(0, 4) ? "" : ` de ${y}`}`
  return day === today ? `Hoy, ${date}` : day === yesterday ? `Ayer, ${date}` : date
}

/** The Costa Rica calendar day of an entry, to group the timeline. */
export const entryDay = (entry: HistoryEntry): string => costaRicaDate(new Date(entry.changedAt))

// ---- "Actualizado" notice (phase 5) ----

const VERB: Readonly<Record<HistoryKind, string>> = {
  "Agregado": "agregó",
  "Cambio": "cambió",
  "Eliminado": "eliminó",
  "Restaurado": "restauró",
  "Mes creado": "creó",
  "Mes cerrado": "cerró",
  "Mes reabierto": "reabrió",
  "Deshecho": "deshizo un cambio en",
  "Nota agregada": "agregó la nota",
  "Nota cambiada": "cambió la nota",
  "Nota lista": "marcó como lista la nota",
  "Nota reabierta": "reabrió la nota",
  "Nota eliminada": "eliminó la nota",
  "Nota restaurada": "restauró la nota"
}

/** What the other person did to a note, for the notice: "cambió el color de la nota". */
const noteVerb = (entry: HistoryEntry, kind: HistoryKind): string =>
  kind === "Nota cambiada" && entry.fields.every((f) => f.field === "color")
    ? "cambió el color de"
    : kind === "Deshecho"
    ? "deshizo un cambio en"
    : kind === "Restaurado"
    ? "restauró la nota"
    : kind === "Nota lista"
    ? "marcó como lista"
    : VERB[kind]

/**
 * The short text of the "Actualizado" notice for a change made by the other person, from
 * the same history row the Historial shows: "Pau cambió Agua", detail "₡8.000 → ₡9.000".
 * A note is brief (two lines on a phone): who and what kind of change ("Pau cambió la nota"),
 * then the note's first 40 characters (change_history.row_name) as `excerpt`; no old → new text
 * and no time (both are one tap away, in the note).
 */
export const remoteChangeText = (
  entry: HistoryEntry
): {
  readonly text: string
  readonly detail: string | undefined
  /** A note: “Aguinaldo llega el 18, no el 20 como de…” (shown on its own line). */
  readonly excerpt?: string | undefined
} => {
  const kind = historyKind(entry)
  const who = entry.changedByName ?? "Alguien"
  if (entry.tableName === "notes") {
    return { text: `${who} ${noteVerb(entry, kind)}`, detail: undefined, excerpt: `“${entry.rowName ?? "…"}”` }
  }
  const name = entry.tableName === "pay_periods"
    ? (entry.rowName ?? "un pago").replace("Pago ", "el pago del ")
    : entry.tableName === "months" && kind === "Cambio"
    ? `los datos de ${entry.rowName ?? "el mes"}`
    : entry.rowName ?? "un dato"
  const first = kind === "Cambio" || kind === "Deshecho"
    ? describeChange(entry).find((l) => l.text !== "Cambio")
    : undefined
  const detail = first === undefined
    ? entry.rowAmountCrc !== null && (kind === "Agregado" || kind === "Eliminado" || kind === "Restaurado")
      ? crc(entry.rowAmountCrc)
      : undefined
    : first.text !== undefined
    ? first.text
    : `${first.label !== undefined ? `${first.label}: ` : ""}${first.before ?? "—"} → ${first.after ?? "—"}`
  return { text: `${who} ${VERB[kind]} ${name}`, detail }
}
