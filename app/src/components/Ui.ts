// Stateless view functions shared by pages. Each takes the caller's `h` and returns a
// builder, so callers can chain `.class(...)`, `.attr(...)`, `.children(...)`.
// Styling lives in src/styles/components.css under the same class names.
import type { Html } from "@effect/ui/html"

/** Page shell: one centred column. */
export const Page = <M>(h: Html.H<M>, label: string) => h.main.class("page").attr("aria-label", label)

/**
 * Title block with an optional eyebrow line above the h1. The caller's children land in
 * the actions slot on the right: `PageHeader(h, { title }).children(PillLink(...))`.
 */
export const PageHeader = <M>(h: Html.H<M>, options: {
  readonly title: string
  readonly eyebrow?: string | undefined
  readonly titleId?: string | undefined
}) =>
  h.div.class("page-header__actions").forward((actions) =>
    h.header.class("page-header").children(
      h.div.class("page-header__titles").children(
        options.eyebrow !== undefined && h.span.class("eyebrow").children(options.eyebrow),
        h.h1.class("page-title").attr("id", options.titleId).children(options.title)
      ),
      actions
    )
  )

/** A link that looks like a pill button ("Nuevo mes"). */
export const PillLink = <M>(h: Html.H<M>, href: string) => h.a.class("pill-link").attr("href", href)

/** A plain text link ("Cancelar", "Volver"). */
export const TextLink = <M>(h: Html.H<M>, href: string) => h.a.class("text-link").attr("href", href)

export const Card = <M>(h: Html.H<M>) => h.section.class("card")

export const Alert = <M>(h: Html.H<M>, text: string) => h.p.class("alert").attr("role", "alert").children(text)

export const Loading = <M>(h: Html.H<M>, text = "Cargando…") =>
  h.p.class("loading").attr("role", "status").children(text)

// ---- icons (inline SVG, decorative) ----

export const HistoryIcon = <M>(h: Html.H<M>) =>
  h.svg.attr("aria-hidden", "true").attr("width", "22").attr("height", "22").attr("viewBox", "0 0 24 24")
    .attr("fill", "none").attr("stroke", "#0E6B50").attr("stroke-width", "2")
    .attr("stroke-linecap", "round").attr("stroke-linejoin", "round").children(
      h.path.attr("d", "M3 12a9 9 0 1 0 3-6.7"),
      h.path.attr("d", "M3 4v5h5"),
      h.path.attr("d", "M12 7v5l3 2")
    )

export const ChevronIcon = <M>(h: Html.H<M>) =>
  h.svg.attr("aria-hidden", "true").attr("width", "18").attr("height", "18").attr("viewBox", "0 0 24 24")
    .attr("fill", "none").attr("stroke", "#5C6862").attr("stroke-width", "2.2")
    .attr("stroke-linecap", "round").attr("stroke-linejoin", "round").children(
      h.path.attr("d", "M9 6l6 6-6 6")
    )

export const PlusIcon = <M>(h: Html.H<M>) =>
  h.svg.attr("aria-hidden", "true").attr("width", "18").attr("height", "18").attr("viewBox", "0 0 24 24")
    .attr("fill", "none").attr("stroke", "currentColor").attr("stroke-width", "2.4")
    .attr("stroke-linecap", "round").children(h.path.attr("d", "M12 5v14M5 12h14"))

export const CheckIcon = <M>(h: Html.H<M>) =>
  h.svg.attr("aria-hidden", "true").attr("width", "14").attr("height", "14").attr("viewBox", "0 0 24 24")
    .attr("fill", "none").attr("stroke", "#FFFFFF").attr("stroke-width", "3.2")
    .attr("stroke-linecap", "round").attr("stroke-linejoin", "round").children(h.path.attr("d", "M5 12.5l4.5 4.5L19 7.5"))
