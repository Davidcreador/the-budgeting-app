// Mounts for the shader on the "Quedarían" card, Effect UI's way of handing an element to an
// imperative renderer (as the canvas examples do: the view declares the element, the mount
// owns what is drawn in it, and its Scope cleans up when the element goes).
//
//  - AnimateHero (stream mount on the card's background <canvas>): starts the living
//    background, follows new moods through `changes`, pauses when the tab is hidden or the
//    card is off-screen, and reports its status: "running" | "paused" | "unavailable".
//    "unavailable" (reduced motion, no WebGPU, the package failed to load, the GPU gave up)
//    tells the page to drop the canvas: the plain green card painted by CSS stays.
//  - PlayCloseEffect (one-shot mount on an overlay <canvas>): the 1.5 s effect after a month
//    is closed. It runs after the close has completed and ends with "done" in every case.
//
// The WebGPU code and the `shaders` package are a separate chunk (heroShaderGpu.ts), imported
// only inside the mount bodies: nothing of it loads before the first paint, and nothing at
// all with reduced motion.
import { Mount } from "@effect/ui"
import { Effect, Queue, Schema, Stream } from "effect"
import type { HeroMood } from "./heroMood.ts"

export const HeroStatus = Schema.Literals(["starting", "running", "paused", "unavailable"])
export type HeroStatus = typeof HeroStatus.Type

export const prefersReducedMotion = (): boolean =>
  globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false

const loadGpu = Effect.tryPromise(() => import("./heroShaderGpu.ts"))

const MoodArgs = {
  colorA: Schema.String,
  colorB: Schema.String,
  colorC: Schema.String,
  speed: Schema.Number,
  swirl: Schema.Number,
  drift: Schema.Number
}
type MoodArgs = { readonly [K in keyof typeof MoodArgs]: (typeof MoodArgs)[K]["Type"] }

/** The mount's args: the drawing parameters of a HeroMood. */
export const moodArgs = (mood: HeroMood): MoodArgs => ({
  colorA: mood.colorA,
  colorB: mood.colorB,
  colorC: mood.colorC,
  speed: mood.speed,
  swirl: mood.swirl,
  drift: mood.drift
})

const asMood = (args: MoodArgs): HeroMood => ({ tone: "plenty", share: 0, ...args })

export const AnimateHero = Mount.makeStream(
  "AnimateHero",
  { args: MoodArgs },
  (canvas: HTMLCanvasElement, args, changes) =>
    Stream.callback<HeroStatus>(Effect.fnUntraced(function*(queue) {
      const report = (status: HeroStatus) => Queue.offerUnsafe(queue, status)
      if (prefersReducedMotion() || !("gpu" in navigator)) return report("unavailable")
      const gpu = yield* Effect.option(loadGpu)
      if (gpu._tag === "None") return report("unavailable")
      const renderer = yield* Effect.acquireRelease(
        Effect.promise(() =>
          gpu.value.startHero(canvas, asMood(args), () => report("unavailable")).catch(() => undefined)
        ),
        (r) => Effect.sync(() => r?.destroy())
      )
      if (renderer === undefined) return report("unavailable")

      // Pause while the tab is hidden or the card is scrolled out of view.
      let onScreen = true
      let running = true
      const apply = () => {
        const shouldRun = onScreen && document.visibilityState === "visible"
        if (shouldRun === running) return
        running = shouldRun
        if (shouldRun) renderer.resume()
        else renderer.pause()
        report(shouldRun ? "running" : "paused")
      }
      const observer = new IntersectionObserver((entries) => {
        onScreen = entries.some((e) => e.isIntersecting)
        apply()
      })
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          observer.observe(canvas)
          document.addEventListener("visibilitychange", apply)
        }),
        () =>
          Effect.sync(() => {
            observer.disconnect()
            document.removeEventListener("visibilitychange", apply)
          })
      )
      report("running")
      apply()
      // New month numbers: same canvas, new colours and pace.
      yield* Stream.runForEach(changes, (next) => Effect.sync(() => renderer.update(asMood(next)))).pipe(
        Effect.forkScoped
      )
    }))
)

/** 1.5 s after "Sí, cerrar mes", over the card. Ends with "done", also without WebGPU. */
export const PlayCloseEffect = Mount.make(
  "PlayCloseEffect",
  {},
  (canvas: HTMLCanvasElement) =>
    (prefersReducedMotion() || !("gpu" in navigator)
      ? Effect.void
      : Effect.option(loadGpu).pipe(
        Effect.flatMap((gpu) =>
          gpu._tag === "None" ? Effect.void : Effect.promise(() => gpu.value.playCloseEffect(canvas).catch(() => undefined))
        )
      )).pipe(Effect.as("done" as const))
)
