// The "Quedarían" card's mood: share -> tone and colours, and the contrast guarantee.
import { describe, expect, it } from "vitest"
import { contrast, heroMood, PALETTE } from "./heroMood.ts"

const WHITE = "#FFFFFF"
const MUTED = "#D5EBE2" // --color-on-accent-muted

describe("heroMood", () => {
  it("maps the share of the salary that is left to a tone", () => {
    expect(heroMood(1_000_000, 1_733_100).tone).toBe("plenty")
    expect(heroMood(676_300, 1_733_100).tone).toBe("some")
    expect(heroMood(120_400, 1_177_200).tone).toBe("little")
    expect(heroMood(0, 1_000_000).tone).toBe("little")
    expect(heroMood(-54_000, 1_002_800).tone).toBe("negative")
    expect(heroMood(100, 0).share).toBe(0)
  })

  it("is calm and green with plenty left, warmer and livelier as it shrinks", () => {
    const plenty = heroMood(900_000, 1_733_100)
    const little = heroMood(50_000, 1_733_100)
    expect(plenty.colorA).toBe(PALETTE.calmA)
    expect(little.speed).toBeGreaterThan(plenty.speed)
    expect(Number.parseInt(little.colorA.slice(1, 3), 16)).toBeGreaterThan(Number.parseInt(plenty.colorA.slice(1, 3), 16))
    const negative = heroMood(-1, 1_733_100)
    expect([negative.colorA, negative.colorB, negative.colorC]).toEqual([PALETTE.negativeA, PALETTE.negativeB, PALETTE.negativeC])
  })

  it("keeps white and the muted text at 4.5:1 or more over every colour it can produce", () => {
    const shares = Array.from({ length: 41 }, (_, i) => i / 40)
    const colours = new Set<string>(Object.values(PALETTE))
    for (const share of shares) {
      const m = heroMood(share * 1_000_000, 1_000_000)
      colours.add(m.colorA).add(m.colorB).add(m.colorC)
    }
    for (const colour of colours) {
      expect(contrast(WHITE, colour), `white on ${colour}`).toBeGreaterThanOrEqual(4.5)
      expect(contrast(MUTED, colour), `muted on ${colour}`).toBeGreaterThanOrEqual(4.5)
    }
  })
})
