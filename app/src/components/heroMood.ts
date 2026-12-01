// How the "Quedarían" card looks for this month: a pure mapping from two backend numbers
// (month_summary.remaining and month_summary.salary_crc) to the shader's parameters.
// No totals here: the share is only a ratio of two values the database computed.
//
//   plenty  share >= 40 %  calm, green, slow
//   some    15 % .. 40 %   green turning teal-olive, a little livelier
//   little  0 .. 15 %      warm amber-brown, more movement
//   negative  < 0          a distinct deep red-plum state, a slow swirl
//
// Every colour here keeps white text (and the card's muted text, #D5EBE2) at 4.5:1 or more;
// heroMood.test.ts checks it, and the e2e WebGPU test samples the rendered pixels behind the
// big number. A scrim under the text adds margin on top of that.

export type HeroTone = "plenty" | "some" | "little" | "negative"

export interface HeroMood {
  readonly tone: HeroTone
  /** remaining / salary, clamped to [-1, 1]; 0 when there is no salary. */
  readonly share: number
  readonly colorA: string
  readonly colorB: string
  readonly colorC: string
  /** MeshGradient `speed` (0..10): how lively. */
  readonly speed: number
  /** MeshGradient `swirl`. */
  readonly swirl: number
  /** MeshGradient `drift`. */
  readonly drift: number
}

type Rgb = readonly [number, number, number]

const hex = (value: string): Rgb => {
  const n = Number.parseInt(value.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}
const toHex = (rgb: Rgb) => `#${rgb.map((c) => Math.round(c).toString(16).padStart(2, "0")).join("").toUpperCase()}`
const mix = (a: string, b: string, t: number) => {
  const x = hex(a)
  const y = hex(b)
  return toHex([0, 1, 2].map((i) => x[i]! + (y[i]! - x[i]!) * t) as unknown as Rgb)
}
const lerp = (a: number, b: number, t: number) => a + (b - a) * t
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x))

/** The two ends of the scale and the negative state. */
export const PALETTE = {
  calmA: "#0E6B50", // the card's own green (--color-accent)
  calmB: "#0A4F3B",
  calmC: "#17616B",
  warmA: "#8A4A12",
  warmB: "#6B2E12",
  warmC: "#7D3A20",
  negativeA: "#7A1F2B",
  negativeB: "#46123A",
  negativeC: "#5E1A1A"
} as const

export const heroMood = (remaining: number, salary: number): HeroMood => {
  const share = salary > 0 ? clamp(remaining / salary, -1, 1) : 0
  if (remaining < 0) {
    return { tone: "negative", share, colorA: PALETTE.negativeA, colorB: PALETTE.negativeB, colorC: PALETTE.negativeC, speed: 0.5, swirl: 0.8, drift: 0.4 }
  }
  // 0 at >= 40 % left, 1 at nothing left.
  const heat = 1 - clamp(share / 0.4, 0, 1)
  const tone: HeroTone = share >= 0.4 ? "plenty" : share >= 0.15 ? "some" : "little"
  return {
    tone,
    share,
    colorA: mix(PALETTE.calmA, PALETTE.warmA, heat),
    colorB: mix(PALETTE.calmB, PALETTE.warmB, heat),
    colorC: mix(PALETTE.calmC, PALETTE.warmC, heat),
    speed: lerp(0.15, 0.7, heat),
    swirl: lerp(0.15, 0.45, heat),
    drift: lerp(0.25, 0.6, heat)
  }
}

// ---- contrast (WCAG 2.x) ----

const channel = (c: number) => {
  const s = c / 255
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}
export const luminance = (rgb: Rgb): number => 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2])
export const contrast = (a: Rgb | string, b: Rgb | string): number => {
  const la = luminance(typeof a === "string" ? hex(a) : a)
  const lb = luminance(typeof b === "string" ? hex(b) : b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}
