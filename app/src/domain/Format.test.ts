import { defaultPayDates } from "../pages/nuevo-mes/NewMonthPage.ts"
import { describe, expect, it } from "vitest"
import type { HistoryEntry } from "./Budget.ts"
import { monthOfLabel } from "./Format.ts"
import { describeChange } from "./HistoryText.ts"

describe("which month it is", () => {
  it("monthOfLabel reads a month's name, and only that", () => {
    expect(["Diciembre 2026", " diciembre de 2026 ", "ENERO 2027"].map(monthOfLabel)).toEqual(["2026-12", "2026-12", "2027-01"])
    expect(["Vacaciones 2026", "Diciembre", "Diciembre 26", "Enero 2027 (viaje)", ""].map(monthOfLabel)).toEqual([null, null, null, null, null])
  })

  it("a new month's pay dates are the 1st and the 15th of that same month, in any month", () => {
    expect(["2027-01", "2027-02", "2027-12"].map(defaultPayDates)).toEqual([
      { payDate30: "2027-01-01", payDate15: "2027-01-15" },
      { payDate30: "2027-02-01", payDate15: "2027-02-15" },
      { payDate30: "2027-12-01", payDate15: "2027-12-15" }
    ])
  })

  it("the Historial names the months instead of showing the column and its dates", () => {
    const entry = {
      action: "updated", tableName: "months", fields: [{ field: "period_start", before: "2027-01-01", after: "2026-12-01" }]
    } as unknown as HistoryEntry
    expect(describeChange(entry)).toEqual([{ label: "Mes", before: "Enero 2027", after: "Diciembre 2026" }])
  })
})
