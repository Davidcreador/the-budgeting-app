// The "Instalar" card's data source. The browser fires `beforeinstallprompt` once, early,
// often before any component mounts, so `captureInstallPrompt()` is called from main.ts
// before the app starts and keeps the event; the service exposes it as state + a Command.
//   available    Chrome/Edge/Android: a real install prompt can be shown
//   ios          iPhone/iPad Safari: no prompt exists, show "Compartir → Agregar a inicio"
//   installed    already running as an installed app (standalone): hide the card
//   unsupported  anything else: short generic instructions
import { Context, Effect, Layer, Schema, Stream, SubscriptionRef } from "effect"

export const InstallState = Schema.Literals(["available", "ios", "installed", "unsupported"])
export type InstallState = typeof InstallState.Type

interface BeforeInstallPromptEvent extends Event {
  readonly prompt: () => Promise<void>
  readonly userChoice: Promise<{ readonly outcome: "accepted" | "dismissed" }>
}

let deferred: BeforeInstallPromptEvent | undefined
let installed = false
const listeners = new Set<() => void>()

/** Call once at startup, before the app mounts. */
export const captureInstallPrompt = (): void => {
  if (typeof window === "undefined") return
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault() // keep it for our own button
    deferred = event as BeforeInstallPromptEvent
    listeners.forEach((f) => f())
  })
  window.addEventListener("appinstalled", () => {
    installed = true
    deferred = undefined
    listeners.forEach((f) => f())
  })
}

const isStandalone = (): boolean =>
  typeof window !== "undefined" &&
  (window.matchMedia?.("(display-mode: standalone)").matches === true ||
    (window.navigator as { standalone?: boolean }).standalone === true)

const isIos = (): boolean =>
  typeof navigator !== "undefined" &&
  (/iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1))

const currentState = (): InstallState =>
  installed || isStandalone() ? "installed" : deferred !== undefined ? "available" : isIos() ? "ios" : "unsupported"

export class InstallPrompt extends Context.Service<InstallPrompt, {
  readonly state: Stream.Stream<InstallState>
  /** Shows the browser's install prompt; resolves to whether the user accepted. */
  readonly prompt: Effect.Effect<boolean>
}>()("budget/InstallPrompt") {
  static readonly layer = Layer.effect(
    InstallPrompt,
    Effect.gen(function*() {
      const ref = yield* SubscriptionRef.make(currentState())
      const update = () => Effect.runFork(SubscriptionRef.set(ref, currentState()))
      listeners.add(update)
      yield* Effect.addFinalizer(() => Effect.sync(() => listeners.delete(update)))
      return InstallPrompt.of({
        state: SubscriptionRef.changes(ref),
        prompt: Effect.promise(async () => {
          const event = deferred
          if (event === undefined) return false
          await event.prompt()
          const choice = await event.userChoice
          deferred = undefined
          update()
          return choice.outcome === "accepted"
        })
      })
    })
  )
}
