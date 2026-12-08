// Notes in the domain: the checks before sending, and how note changes read in Spanish in the
// Historial, in "Cambios de esta nota" and in the "Actualizado" notice.
import { describe, expect, it } from "vitest"
import type { HistoryEntry } from "./Budget.ts"
import { describeChange, historyItems, historyKind, remoteChangeText, undoLabel } from "./HistoryText.ts"
import { isLongNote, noteBodyError, noteColorName } from "./Notes.ts"

const entry = (over: Partial<HistoryEntry>): HistoryEntry => ({
  id: 1, monthId: "m", tableName: "notes", action: "created", rowId: "n", rowName: "Aguinaldo llega el 20", fields: [],
  changedBy: "p", changedByName: "Pau", changedAt: "2026-11-30T21:41:00Z", undoOf: null, undoneBy: null, txId: 1,
  baseChangeId: null, rowAmountCrc: null, rowPayPeriodId: null, ...over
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
      ["Nota agregada", "agregados", "add", "“Aguinaldo llega el 20”", "Nota de la compra"]
    ])
    expect(items[1]!.lines).toEqual([])
    expect(undoLabel(entry({ action: "deleted" }), false)).toBe("Restaurar")
    expect(undoLabel(changed, true)).toBe(null)
  })

  it("the 'Actualizado' notice names the note by its text", () => {
    expect(remoteChangeText(entry({}))).toEqual({ text: "Pau agregó la nota “Aguinaldo llega el 20”", detail: undefined })
    expect(remoteChangeText(entry({ action: "updated", fields: [{ field: "done_at", before: null, after: "x" }] })).text)
      .toBe("Pau marcó como lista la nota “Aguinaldo llega el 20”")
    expect(remoteChangeText(entry({ action: "updated", fields: [{ field: "color", before: "yellow", after: "pink" }] })))
      .toEqual({ text: "Pau cambió la nota “Aguinaldo llega el 20”", detail: "Color: Amarillo → Rosado" })
  })
})
