// The WebGPU part of the "Quedarían" card, loaded only on demand (dynamic import from
// HeroShader.ts), so neither this module nor the `shaders` package delays the first paint.
// Without WebGPU, with no adapter or when anything fails, the functions report "unavailable"
// and the plain green card (painted by CSS) is all there is.
import { createShader, getWebGPUSupport, type ShaderInstance } from "shaders/js"
import type { HeroMood } from "./heroMood.ts"

const LAYER = "mood"

/**
 * Test seam for deterministic screenshots: `window.__presupuestoStillShaders = true` (set by
 * the e2e WebGPU test before the page loads) draws with speed 0 and stops the loop after a
 * few frames (the last frame stays on the canvas), so the picture does not depend on time
 * and a software GPU is not kept busy. Never set by the app.
 */
const still = () => (globalThis as { __presupuestoStillShaders?: boolean }).__presupuestoStillShaders === true

const moodProps = (mood: HeroMood) => ({
  // Explicit stops (MeshGradient's default stops would win over colorA / colorB).
  stops: [
    { color: mood.colorA, position: 0 },
    { color: mood.colorC, position: 0.5 },
    { color: mood.colorB, position: 1 }
  ],
  speed: still() ? 0 : mood.speed,
  swirl: mood.swirl,
  drift: mood.drift,
  count: 4,
  smoothness: 2.4,
  seed: 7
})

const options = (onError: (reason: string) => void) => ({
  disableTelemetry: true, // never phone home (shaders.com telemetry)
  colorSpace: "srgb" as const, // the palette is sRGB hex, checked for contrast as such
  observeElement: true, // the library keeps the canvas size in step
  onError
})

/** Whether this browser can draw at all (a granted adapter, not just navigator.gpu). */
export const gpuAvailable = async (): Promise<boolean> => {
  try {
    return (await getWebGPUSupport()).supported
  } catch {
    return false
  }
}

export interface HeroRenderer {
  readonly update: (mood: HeroMood) => void
  readonly pause: () => void
  readonly resume: () => void
  readonly destroy: () => void
}

/** The living background. `onUnavailable` fires once if the GPU gives up later. */
export const startHero = async (
  canvas: HTMLCanvasElement,
  mood: HeroMood,
  onUnavailable: (reason: string) => void
): Promise<HeroRenderer | undefined> => {
  if (!(await gpuAvailable())) return undefined
  let failed = false
  const shader: ShaderInstance = await createShader(
    canvas,
    { components: [{ type: "MeshGradient", id: LAYER, props: moodProps(mood) }] },
    options((reason) => {
      failed = true
      onUnavailable(reason)
    })
  )
  if (failed || shader.getFailureReason() !== null) {
    shader.destroy()
    return undefined
  }
  const settle = () => {
    if (!still()) return
    let frames = 0
    const tick = () => (++frames < 6 ? requestAnimationFrame(tick) : shader.pause())
    requestAnimationFrame(tick)
  }
  settle()
  return {
    update: (next) => {
      shader.update(LAYER, moodProps(next))
      if (still()) {
        shader.resume()
        settle()
      }
    },
    pause: () => shader.pause(),
    resume: () => (still() ? undefined : shader.resume()),
    destroy: () => shader.destroy()
  }
}

export const CLOSE_EFFECT_MS = 1500

/**
 * The one-shot "month closed" effect: rings spreading from the centre of the card, fading in
 * and out over 1.5 s, then the canvas is released. Resolves when done (or at once when there
 * is no GPU). Never throws.
 */
export const playCloseEffect = async (canvas: HTMLCanvasElement): Promise<void> => {
  if (!(await gpuAvailable())) return
  let shader: ShaderInstance | undefined
  try {
    shader = await createShader(
      canvas,
      {
        components: [{
          type: "Ripples",
          id: "rings",
          props: { colorA: "#FFFFFF", colorB: "#0E6B50", speed: 1.2, frequency: 6, softness: 0.6, thickness: 0.25, opacity: 0 }
        }]
      },
      options(() => undefined)
    )
    const ring = shader
    const start = performance.now()
    await new Promise<void>((resolve) => {
      const tick = (t: number) => {
        const p = Math.min(1, (t - start) / CLOSE_EFFECT_MS)
        // Up to 35 % and back: the card's text stays readable throughout.
        ring.update("rings", { opacity: 0.35 * Math.sin(Math.PI * p) })
        if (p < 1) requestAnimationFrame(tick)
        else resolve()
      }
      requestAnimationFrame(tick)
      setTimeout(resolve, CLOSE_EFFECT_MS + 500) // a hidden tab gets no frames: end anyway
    })
  } catch {
    // decorative only
  } finally {
    shader?.destroy()
  }
}
