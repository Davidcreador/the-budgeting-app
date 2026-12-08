// The note colours in styles/tokens.css keep the note's text readable: body text, the softer
// footer text, the text of a "lista" note and its stamp at 4.5:1 or more on every paper colour,
// done or not (a done note is 35 % of its colour over --note-done, as notes.css mixes it).
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { NOTE_COLORS } from "#domain/Notes"

const css = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "styles", "tokens.css"), "utf8")
const token = (name: string): string => {
  const m = new RegExp(`--${name}:\\s*(#[0-9A-Fa-f]{6})`).exec(css)
  if (m === null) throw new Error(`no --${name} in tokens.css`)
  return m[1]!
}
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number]
const luminance = ([r, g, b]: readonly [number, number, number]) => {
  const c = [r, g, b].map((v) => {
    const s = v / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!
}
const contrast = (a: readonly [number, number, number], b: readonly [number, number, number]) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
  return (hi + 0.05) / (lo + 0.05)
}
/** color-mix(in srgb, a p, b) */
const mix = (a: readonly [number, number, number], b: readonly [number, number, number], p: number) =>
  a.map((v, i) => Math.round(v * p + b[i]! * (1 - p))) as unknown as [number, number, number]

describe("note colours", () => {
  const ink = rgb(token("note-ink"))
  const soft = rgb(token("note-ink-soft"))
  const doneInk = rgb(token("note-ink-done"))
  const stamp = rgb(token("color-accent"))
  const done = rgb(token("note-done"))

  it("every colour the app offers has a paper token", () => {
    for (const c of NOTE_COLORS) expect(() => token(`note-${c.key}`)).not.toThrow()
  })

  it.each(NOTE_COLORS.map((c) => [c.name, c.key] as const))("%s: text, footer, done text and stamp at 4.5:1 or more", (_name, key) => {
    const paper = rgb(token(`note-${key}`))
    const drained = mix(paper, done, 0.35)
    expect(contrast(ink, paper)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(soft, paper)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(doneInk, drained)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(soft, drained)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(stamp, drained)).toBeGreaterThanOrEqual(4.5)
    // The text on a note is well above the minimum, so a phone in the sun still reads it.
    expect(contrast(ink, paper)).toBeGreaterThan(12)
  })
})
