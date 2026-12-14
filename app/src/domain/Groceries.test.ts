import { describe, expect, it } from "vitest"
import { linePreview, quantityText, quantityUnits, unitPriceOf } from "./Groceries.ts"

describe("grocery quantities and unit prices", () => {
  // The same cases as public.grocery_quantity_units (supabase/tests/groceries.test.mjs).
  it("a quantity that is just a number is that many units; anything else is one thing", () => {
    const cases: ReadonlyArray<readonly [string | null, number]> = [
      ["4", 4], [" 4 ", 4], ["1,5", 1.5], ["2.5", 2.5], ["0", 0], [null, 1], ["", 1], ["3l", 1], ["2 kg", 1], ["cartón de 30", 1], ["4 x", 1]
    ]
    for (const [quantity, units] of cases) expect(quantityUnits(quantity), JSON.stringify(quantity)).toBe(units)
  })

  it("the form's total is units x unit price, rounded like the database", () => {
    expect(linePreview("4", 1000)).toBe(4000)
    expect(linePreview("3l", 3500)).toBe(3500)
    expect(linePreview("1,5", 3333)).toBe(5000)
    expect(linePreview(null, 700)).toBe(700)
  })

  it("the unit price to edit: the saved one, or worked back from a line saved before unit prices", () => {
    expect(unitPriceOf({ quantity: "4", unitPriceCrc: 1000, priceCrc: 4000 })).toBe(1000)
    expect(unitPriceOf({ quantity: "4", unitPriceCrc: null, priceCrc: 1000 })).toBe(250)
    expect(unitPriceOf({ quantity: "0", unitPriceCrc: null, priceCrc: 1000 })).toBe(1000)
    expect(unitPriceOf({ quantity: "2 kg", unitPriceCrc: null, priceCrc: null })).toBe(null)
  })

  it("a row shows units x unit price only for several units with a price", () => {
    expect(quantityText({ quantity: "4", unitPriceCrc: 1000 })).toBe("4 × ₡1.000")
    expect(quantityText({ quantity: "1", unitPriceCrc: 1000 })).toBe("1")
    expect(quantityText({ quantity: "3l", unitPriceCrc: 3500 })).toBe("3l")
    expect(quantityText({ quantity: "4", unitPriceCrc: null })).toBe("4")
    expect(quantityText({ quantity: null, unitPriceCrc: 500 })).toBe(null)
  })
})
