// Leaving a screen the way the phone expects.
//
// The back gesture (edge swipe, Android's back button) walks the browser history, so the app
// keeps that history shaped like the way the person moved:
//   - "Volver" / "Cancelar" at the top of a screen goes BACK one entry when the entry before is
//     the place the link points to (the usual case: Mes -> Editar gasto -> Cancelar). The
//     router then restores the scroll position of that screen. Otherwise the link is followed
//     as a normal link.
//   - After saving, a form leaves the same way (the `Leave` command): back when the entry
//     before is where it returns to, else it REPLACES itself with that place. Either way the
//     back gesture never lands on a form that was already saved.
//
// What the entry before is: the router numbers history entries (in `history.state`); this
// module remembers the address of each numbered entry as it is left (every in-app navigation
// starts with a click or a history move, and both are observed here).
import { Command, Router } from "@effect/ui"
import { Effect, Schema } from "effect"

const addresses = new Map<number, string>()

const currentIndex = (): number | undefined => {
  // The router's own slot in history.state: { "@effect/ui": { index } }.
  const state = window.history.state as { readonly "@effect/ui"?: { readonly index?: unknown } } | null
  const index = state?.["@effect/ui"]?.index
  return typeof index === "number" ? index : undefined
}

const remember = (): void => {
  const index = currentIndex()
  if (index !== undefined) addresses.set(index, window.location.href)
}

/** Is the history entry before this one the address `href` (as a link would resolve it)? */
export const previousEntryIs = (href: string): boolean => {
  const index = currentIndex()
  if (index === undefined || index === 0) return false
  const before = addresses.get(index - 1)
  if (before === undefined) return false
  const target = new URL(href, window.location.href)
  if (before === target.href) return true
  // "#/" (Home) shows a month without its id in the address: a screen opened straight from it
  // belongs to that month, so its way back to "#/mes/<id>" is Home.
  const previous = new URL(before)
  return (previous.hash === "" || previous.hash === "#/") && /^#\/mes\/[^/?]+$/.test(target.hash) &&
    previous.href.split("#")[0] === target.href.split("#")[0]
}

/** Called once from main.ts, before the app mounts. */
export const installBackLinks = (): void => {
  remember()
  window.addEventListener("popstate", remember)
  // Capture phase: before the router follows the link.
  document.addEventListener("click", (event) => {
    remember()
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    const target = event.target instanceof Element ? event.target.closest(".page-header__actions > a.text-link") : null
    if (!(target instanceof HTMLAnchorElement) || !previousEntryIs(target.href)) return
    event.preventDefault()
    event.stopPropagation()
    window.history.back()
  }, true)
}

/**
 * Leave a form after it saved: back to `to` when that is where the person came from, else
 * replace this entry with `to`. `to` is an href from `AppRoute.X.href(...)`.
 */
export class Leave extends Command.Service<Leave>()("budget/Leave", {
  args: { to: Schema.String },
  success: Router.Outcome
}) {
  static readonly layer = this.toLayer(
    Effect.map(Router.Router, (router) => ({ to }) =>
      Effect.suspend(() => (previousEntryIs(to) ? router.back : router.navigate(to, { replace: true }))))
  )
}
