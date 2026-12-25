// Number and date formatting for the UI (Spanish, Costa Rica).
// Colones: "₡1.733.100" (dot thousands, no decimals). Dollars: "$3.975" (decimals only when needed).
// Done by hand rather than with Intl so the output is identical in every browser and in Node.

const groupThousands = (digits: string): string => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ".")

/** ₡1.733.100. Negative amounts as "-₡5.000". */
export const crc = (amount: number): string => {
  const rounded = Math.round(amount)
  const sign = rounded < 0 ? "-" : ""
  return `${sign}₡${groupThousands(String(Math.abs(rounded)))}`
}

/** $3.975, or $3.975,50 when there are cents. */
export const usd = (amount: number): string => {
  const sign = amount < 0 ? "-" : ""
  const abs = Math.abs(amount)
  const whole = Math.trunc(abs)
  const cents = Math.round((abs - whole) * 100)
  return `${sign}$${groupThousands(String(whole))}${cents === 0 ? "" : `,${String(cents).padStart(2, "0")}`}`
}

/** An exchange rate as typed: "436" or "440,50". */
export const rate = (value: number): string => {
  const fixed = Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/0$/, "")
  return fixed.replace(".", ",")
}

/** Month names, lower case ("noviembre"). */
export const MONTH_NAMES = [
  "enero", "febrero", "marzo", "abril", "mayo", "junio",
  "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"
] as const

/** "Diciembre 2026" for "2026-12-01". */
export const monthLabel = (periodStart: string): string => {
  const [y, m] = periodStart.split("-").map(Number)
  const name = MONTH_NAMES[(m ?? 1) - 1] ?? ""
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} ${y}`
}

/** "2026-12" for a name that is a month and a year ("Diciembre 2026", "diciembre de 2026"); null for any other. */
export const monthOfLabel = (label: string): string | null => {
  const found = /^\s*(\p{L}+)\s+(?:de\s+)?(\d{4})\s*$/iu.exec(label)
  const m = found === null ? -1 : MONTH_NAMES.findIndex((name) => name === found[1]!.toLowerCase())
  return m < 0 ? null : `${found![2]}-${String(m + 1).padStart(2, "0")}`
}

/** "30 noviembre" for "2026-11-30". */
export const dayMonth = (isoDate: string): string => {
  const [, m, d] = isoDate.slice(0, 10).split("-").map(Number)
  return `${d} ${MONTH_NAMES[(m ?? 1) - 1] ?? ""}`
}

/** "4:05 p. m." in Costa Rica time for an ISO timestamp. */
export const time = (iso: string): string => {
  const date = new Date(iso)
  const parts = new Intl.DateTimeFormat("es-CR", {
    hour: "numeric", minute: "2-digit", hour12: true, timeZone: "America/Costa_Rica"
  }).formatToParts(date)
  const hour = parts.find((p) => p.type === "hour")?.value ?? ""
  const minute = parts.find((p) => p.type === "minute")?.value ?? ""
  const pm = Number(new Intl.DateTimeFormat("en-US", { hour: "numeric", hour12: false, timeZone: "America/Costa_Rica" }).format(date)) >= 12
  return `${hour}:${minute} ${pm ? "p. m." : "a. m."}`
}

/** Calendar date (YYYY-MM-DD) in Costa Rica for an instant. */
export const costaRicaDate = (instant: Date): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/Costa_Rica", year: "numeric", month: "2-digit", day: "2-digit" })
    .format(instant)

/** "hoy 4:05 p. m.", "ayer 9:10 a. m." or "28 noviembre 4:05 p. m.". */
export const whenShort = (iso: string, now: Date = new Date()): string => {
  const day = costaRicaDate(new Date(iso))
  const today = costaRicaDate(now)
  const yesterday = costaRicaDate(new Date(now.getTime() - 86_400_000))
  const prefix = day === today ? "hoy" : day === yesterday ? "ayer" : dayMonth(day)
  return `${prefix} ${time(iso)}`
}

/**
 * Parses a number typed by a person in Costa Rica: "3975", "3.975", "1.733.100",
 * "436,5", "436.5". Returns undefined for anything else.
 * A single dot followed by exactly three digits is a thousands separator; otherwise a decimal point.
 */
export const parseAmount = (input: string): number | undefined => {
  const s = input.trim().replace(/[₡$\s]/g, "")
  if (s === "") return undefined
  let normalized: string
  if (s.includes(",")) {
    normalized = s.replace(/\./g, "").replace(",", ".")
  } else if (/^\d{1,3}(\.\d{3})+$/.test(s)) {
    normalized = s.replace(/\./g, "")
  } else {
    normalized = s
  }
  if (!/^\d+(\.\d+)?$/.test(normalized)) return undefined
  const n = Number(normalized)
  return Number.isFinite(n) ? n : undefined
}

/**
 * What a colones field shows while the person types: digits only, dot thousands.
 * "12000" -> "12.000", "1.2345" -> "12.345", "₡ 5" -> "5", "" -> "".
 */
export const typedColones = (input: string): string => {
  const digits = input.replace(/\D/g, "").replace(/^0+(?=\d)/, "")
  return groupThousands(digits)
}

/** Whole colones from a field filled with typedColones, or undefined when empty / not a number. */
export const parseColones = (input: string): number | undefined => {
  const digits = input.replace(/\D/g, "")
  if (digits === "") return undefined
  const n = Number(digits)
  return Number.isSafeInteger(n) ? n : undefined
}

/** A colones amount as the field shows it: 12000 -> "12.000". */
export const colonesField = (amount: number): string => groupThousands(String(Math.round(amount)))

/** A plain number for an editable field, with a decimal comma: 436 -> "436", 440.5 -> "440,5". */
export const numberField = (value: number): string => String(value).replace(".", ",")
