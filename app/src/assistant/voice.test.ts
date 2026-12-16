import { describe, expect, it } from "vitest"
import { richBlocks } from "./richText.ts"
import { sentences, speakable, spokenDecision } from "./voice.ts"

describe("what is read aloud", () => {
  it("drops the marks and says amounts as amounts", () => {
    expect(speakable("En **Diciembre** quedarían ₡1.250.000.\n- Luz: ₡25.000\n- Agua: ₡9000")).toBe(
      "En Diciembre quedarían 1250000 colones. Luz: 25000 colones. Agua: 9000 colones"
    )
    expect(speakable("Gastó $0.08 de US$15,00 en «Cine».")).toBe("Gastó 0.08 dólares de 15.00 dólares en Cine.")
    expect(speakable("## Resumen\n\n1. Uno\n2) Dos")).toBe("Resumen. Uno. Dos")
  })

  it("is cut into pieces a speech engine can take", () => {
    const long = Array.from({ length: 12 }, (_, i) => `Esta es la frase número ${i} de la respuesta.`).join(" ")
    const pieces = sentences(long)
    expect(pieces.length).toBeGreaterThan(1)
    expect(pieces.every((p) => p.length <= 220)).toBe(true)
    expect(pieces.join(" ")).toBe(long)
    expect(sentences("")).toEqual([])
  })
})

describe("a spoken answer to a proposal", () => {
  it("takes a short plain yes or no", () => {
    for (const yes of ["Sí", "sí, dale", "Apruébelo", "de acuerdo", "Está bien", "ok"]) expect(spokenDecision(yes), yes).toBe("approve")
    for (const no of ["No", "no, mejor no", "Rechácelo", "Cancele"]) expect(spokenDecision(no), no).toBe("reject")
  })

  it("treats anything longer or different as a new message", () => {
    for (const other of ["", "sí pero que sean veinte mil colones mejor", "y cuánto queda", "sin eso", "nota para mañana"]) {
      expect(spokenDecision(other), other).toBe(null)
    }
  })
})

describe("the answer's formatting", () => {
  it("groups paragraphs and lists", () => {
    expect(richBlocks("Hola.\nVan bien.\n\n- Luz\n- Agua\n\n1. Uno\n2. Dos\n## Título\nFin")).toEqual([
      { kind: "text", lines: ["Hola.", "Van bien."] },
      { kind: "bullets", items: ["Luz", "Agua"] },
      { kind: "numbers", items: ["Uno", "Dos"] },
      { kind: "text", lines: ["**Título**", "Fin"] }
    ])
    expect(richBlocks("")).toEqual([])
  })
})
