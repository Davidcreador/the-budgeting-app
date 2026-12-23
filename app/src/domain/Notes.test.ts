// Notes in the domain: the checks before sending, and how note changes read in Spanish in the
// Historial, in "Cambios de esta nota" and in the "Actualizado" notice.
import { describe, expect, it } from "vitest"
import type { HistoryEntry } from "./Budget.ts"
import { describeChange, historyItems, historyKind, noteChangeText, remoteChangeText, undoLabel } from "./HistoryText.ts"
import { isLongNote, noteBodyError, noteColorName } from "./Notes.ts"

const entry = (over: Partial<HistoryEntry>): HistoryEntry => ({
  id: 1, monthId: "m", tableName: "notes", action: "created", rowId: "n", rowName: "Aguinaldo llega el 20", fields: [],
  changedBy: "p", changedByName: "Pau", changedAt: "2026-11-30T21:41:00Z", undoOf: null, undoneBy: null, txId: 1,
  baseChangeId: null, rowAmountCrc: null, rowPayPeriodId: null, inOverview: true, ...over
})

describe("notes", () => {
  it("refuses an empty or too long note before sending, and says why", () => {
    expect(noteBodyError("  \n ")).toBe("Escriba algo en la nota.")
    expect(noteBodyError("x".repeat(500))).toBe(false)
    expect(noteBodyError(` ${"x".repeat(500)} `)).toBe(false)
    expect(noteBodyError("x".repeat(501))).toBe("Máximo 500 caracteres (tiene 501).")
    expect(isLongNote("corta")).toBe(false)
    expect(isLongNote("x".repeat(161))).toBe(true)
    expect(isLongNote("a\nb\nc\nd\ne\nf\ng")).toBe(true)
    expect(noteColorName("peach")).toBe("Durazno")
  })

  it("history: 'Nota agregada / cambiada / lista / reabierta / eliminada / restaurada', with old → new text cut short", () => {
    const long = "Aguinaldo llega el 18, no el 20 como decía la carta de la empresa, así que hay que mover el pago del marchamo"
    const changed = entry({
      action: "updated",
      fields: [{ field: "body", before: "Aguinaldo llega el 20", after: long }, { field: "color", before: "yellow", after: "blue" }]
    })
    expect(historyKind(changed)).toBe("Nota cambiada")
    expect(describeChange(changed)).toEqual([
      { label: "Texto", before: "Aguinaldo llega el 20", after: "Aguinaldo llega el 18, no el 20 como decía la carta de la empresa, así que hay…" },
      { label: "Color", before: "Amarillo", after: "Celeste" }
    ])
    const done = entry({ action: "updated", fields: [{ field: "done_at", before: null, after: "2026-11-30T21:45:00Z" }] })
    const reopened = entry({ action: "updated", fields: [{ field: "done_at", before: "2026-11-30T21:45:00Z", after: null }] })
    expect([historyKind(entry({})), historyKind(done), historyKind(reopened), historyKind(entry({ action: "deleted" })), historyKind(entry({ action: "restored" }))])
      .toEqual(["Nota agregada", "Nota lista", "Nota reabierta", "Nota eliminada", "Nota restaurada"])
    expect(describeChange(done)).toEqual([{ text: "Marcada como lista" }])
    expect(describeChange(entry({ fields: [{ field: "color", before: null, after: "green" }] }))).toEqual([{ text: "Agregada · Verde" }])
    // An undo is still "Deshecho" / "Restaurado", like any other undo.
    expect(historyKind(entry({ action: "updated", undoOf: 5, fields: changed.fields }))).toBe("Deshecho")

    const items = historyItems([changed, done, entry({ action: "deleted" }), entry({ monthId: null })])
    expect(items.map((i) => [i.kind, i.category, i.tone, i.title, i.detail])).toEqual([
      ["Nota cambiada", "cambios", "edit", "“Aguinaldo llega el 20”", "Nota del mes"],
      ["Nota lista", "cambios", "edit", "“Aguinaldo llega el 20”", "Nota del mes"],
      ["Nota eliminada", "eliminados", "del", "“Aguinaldo llega el 20”", "Nota del mes"],
      ["Nota agregada", "agregados", "add", "“Aguinaldo llega el 20”", "Nota de una lista del súper"]
    ])
    expect(items[1]!.lines).toEqual([])
    expect(undoLabel(entry({ action: "deleted" }), false)).toBe("Restaurar")
    expect(undoLabel(changed, true)).toBe(null)
  })

  it("the 'Actualizado' notice is brief for a note: who and what kind of change, then the note's first 40 characters", () => {
    const excerpt = "Aguinaldo llega el 18, no el 20 como de…" // change_history.row_name (note_excerpt)
    const of = (over: Partial<HistoryEntry>) => remoteChangeText(entry({ rowName: excerpt, ...over }))
    expect(of({})).toEqual({ text: "Pau agregó la nota", detail: undefined, excerpt: `“${excerpt}”` })
    expect(of({ action: "updated", fields: [{ field: "done_at", before: null, after: "x" }] }).text).toBe("Pau marcó como lista")
    expect(of({ action: "updated", fields: [{ field: "done_at", before: "x", after: null }] }).text).toBe("Pau reabrió la nota")
    expect(of({ action: "updated", fields: [{ field: "color", before: "yellow", after: "pink" }] }))
      .toEqual({ text: "Pau cambió el color de", detail: undefined, excerpt: `“${excerpt}”` })
    // A text change: no old → new in the notice (it is in the note, one tap away).
    const text = of({ action: "updated", fields: [{ field: "body", before: "Aguinaldo llega el 20", after: "Aguinaldo llega el 18, no el 20 como decía la carta" }] })
    expect(text).toEqual({ text: "Pau cambió la nota", detail: undefined, excerpt: `“${excerpt}”` })
    expect(of({ action: "deleted" }).text).toBe("Pau eliminó la nota")
    expect(of({ action: "updated", undoOf: 3, fields: [{ field: "body", before: "a", after: "b" }] }).text).toBe("Pau deshizo un cambio en")
    // Everything else keeps its one line with detail (and the notice its time).
    expect(remoteChangeText(entry({ tableName: "expenses", action: "updated", rowName: "Agua", fields: [{ field: "amount_crc", before: 8000, after: 9000 }] })))
      .toEqual({ text: "Pau cambió Agua", detail: "₡8.000 → ₡9.000" })
  })

  it("'Cambios de esta nota' says each thing once: no 'Nota lista' under 'Marcada como lista'", () => {
    const now = new Date("2026-11-30T22:00:00Z")
    const done = noteChangeText(entry({ action: "updated", fields: [{ field: "done_at", before: null, after: "x" }] }), now)
    expect(done).toEqual({ lines: [{ text: "Marcada como lista" }], byline: "Pau · hoy 3:41 p. m." })
    expect(noteChangeText(entry({ fields: [{ field: "color", before: null, after: "yellow" }] }), now))
      .toEqual({ lines: [{ text: "Agregada · Amarillo" }], byline: "Pau · hoy 3:41 p. m." })
    const edited = noteChangeText(entry({ action: "updated", fields: [{ field: "color", before: "yellow", after: "green" }] }), now)
    expect(edited.lines).toEqual([{ label: "Color", before: "Amarillo", after: "Verde" }])
    expect(edited.byline).toBe("Pau · hoy 3:41 p. m.")
    // An undo says so; a restore says "Restaurada" once.
    expect(noteChangeText(entry({ action: "updated", undoOf: 2, fields: [{ field: "color", before: "green", after: "yellow" }] }), now).byline)
      .toBe("Deshecho · Pau · hoy 3:41 p. m.")
    expect(noteChangeText(entry({ action: "restored", undoOf: 2 }), now)).toEqual({ lines: [{ text: "Restaurada" }], byline: "Pau · hoy 3:41 p. m." })
    for (const e of [done, edited]) expect(`${e.lines.map((l) => l.text ?? "").join(" ")} ${e.byline}`).not.toMatch(/Nota (lista|cambiada|agregada)/)
  })
})
