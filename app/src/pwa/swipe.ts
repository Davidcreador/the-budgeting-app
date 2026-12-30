// Swipe a row to the left to take it off its list, the way phones do it: a short swipe uncovers
// "Quitar", a swipe across most of the row does it at once.
//
// One set of listeners for every `SwipeRow` (components/SwipeRow.ts). This module only moves the
// row (the `--swipe` custom property) and, in the end, presses the row's own button: what
// "Quitar" does is the page's business, and the keyboard and screen readers use the same button.
//
// The browser keeps the vertical pan (`touch-action: pan-y`), so scrolling the page is never held up.

/** Width of the uncovered button; the same as `.swipe__action` in components.css. */
const ACTION_WIDTH = 96
/** Movement before a touch counts as a swipe and not as a tap. */
const SLOP = 8
/** Letting go past this part of the row removes it without a second touch. */
const FULL_SWIPE = 0.6
/** px per ms: a quick flick opens or closes the row whatever the distance. */
const FLICK = 0.4
const SLIDE_OUT_MS = 180

interface Drag {
  readonly row: HTMLElement
  readonly pointerId: number
  readonly width: number
  /** Where the row was when the finger came down: 0, or -ACTION_WIDTH if it was open. */
  readonly base: number
  startX: number
  readonly startY: number
  swiping: boolean
  x: number
  lastX: number
  lastTime: number
  velocity: number
}

const move = (row: HTMLElement, x: number): void => {
  if (x === 0) row.style.removeProperty("--swipe")
  else row.style.setProperty("--swipe", `${x}px`)
}

/** Called once from main.ts, before the app mounts. */
export const installSwipeRows = (): void => {
  let drag: Drag | undefined
  let openRow: HTMLElement | undefined
  let swallowClick = false

  const settle = (row: HTMLElement, x: number): void => {
    row.removeAttribute("data-swiping")
    row.removeAttribute("data-full")
    row.toggleAttribute("data-open", x !== 0)
    move(row, x)
    openRow = x === 0 ? (openRow === row ? undefined : openRow) : row
  }
  const close = (): void => {
    if (openRow !== undefined) settle(openRow, 0)
  }

  document.addEventListener("pointerdown", (event) => {
    swallowClick = false
    const target = event.target instanceof Element ? event.target : null
    const row = target?.closest<HTMLElement>(".swipe") ?? null
    if (openRow !== undefined && openRow !== row) close()
    if (!event.isPrimary || event.pointerType === "mouse" || row === null) return
    if (target?.closest(".swipe__action") !== null || row.querySelector(".swipe__action") === null) return
    const base = openRow === row ? -ACTION_WIDTH : 0
    drag = {
      row, base, pointerId: event.pointerId, width: row.clientWidth, startX: event.clientX, startY: event.clientY,
      swiping: false, x: base, lastX: event.clientX, lastTime: event.timeStamp, velocity: 0
    }
  })

  document.addEventListener("pointermove", (event) => {
    if (drag === undefined || event.pointerId !== drag.pointerId) return
    if (!drag.swiping) {
      const dx = event.clientX - drag.startX
      const dy = event.clientY - drag.startY
      if (Math.abs(dx) < SLOP && Math.abs(dy) < SLOP) return
      // Up or down is the page's; to the right only closes a row that is open.
      if (Math.abs(dy) >= Math.abs(dx) || (dx > 0 && drag.base === 0)) {
        drag = undefined
        return
      }
      drag.swiping = true
      drag.startX = event.clientX   // from here on, so the row does not jump by the slop
      swallowClick = true
      drag.row.setPointerCapture(event.pointerId)
      drag.row.setAttribute("data-swiping", "")
    }
    const elapsed = event.timeStamp - drag.lastTime
    if (elapsed > 0) drag.velocity = (event.clientX - drag.lastX) / elapsed
    drag.lastX = event.clientX
    drag.lastTime = event.timeStamp
    drag.x = Math.min(0, Math.max(-drag.width, drag.base + event.clientX - drag.startX))
    drag.row.toggleAttribute("data-full", -drag.x > drag.width * FULL_SWIPE)
    move(drag.row, drag.x)
  })

  document.addEventListener("pointerup", (event) => {
    if (drag === undefined || event.pointerId !== drag.pointerId) return
    const { row, swiping, velocity, width, x } = drag
    drag = undefined
    if (!swiping) return
    if (-x > width * FULL_SWIPE) {
      settle(row, -width)
      openRow = undefined
      window.setTimeout(() => {
        swallowClick = false
        row.querySelector<HTMLElement>(".swipe__action")?.click()
      }, SLIDE_OUT_MS)
    } else {
      settle(row, velocity < -FLICK || (velocity <= FLICK && -x > ACTION_WIDTH / 2) ? -ACTION_WIDTH : 0)
    }
  })

  // The browser took the touch (it became a scroll): as it was.
  document.addEventListener("pointercancel", (event) => {
    if (drag === undefined || event.pointerId !== drag.pointerId) return
    if (drag.swiping) settle(drag.row, drag.base)
    drag = undefined
  })

  // Capture phase, before the row's own link or button: the end of a swipe is not a tap, and a tap
  // on an open row only closes it. A click without a pointer (`detail` 0: keyboard, or the one above) goes through.
  document.addEventListener("click", (event) => {
    if (event.detail === 0) return
    const target = event.target instanceof Element ? event.target : null
    const onOpenRow = openRow !== undefined && target !== null && openRow.contains(target) && target.closest(".swipe__action") === null
    if (!swallowClick && !onOpenRow) return
    if (!swallowClick) close()
    swallowClick = false
    event.preventDefault()
    event.stopPropagation()
  }, true)

  window.addEventListener("scroll", close, { passive: true })
}
