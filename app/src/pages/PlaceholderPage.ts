// A clearly labelled stand-in for screens that are not built yet, so no button is dead.
// Later agents replace each use in App.ts with the real page.
import type { Html } from "@effect/ui/html"
import { Page, PageHeader, TextLink } from "#components/Ui"

export const PlaceholderPage = <M>(h: Html.H<M>, options: {
  readonly title: string
  readonly backHref: string
  readonly description?: string | undefined
}) =>
  Page(h, options.title).attr("data-testid", "placeholder").children(
    PageHeader(h, { title: options.title }).children(TextLink(h, options.backHref).children("Volver")),
    h.section.class("card").children(
      h.span.class("badge badge--ink badge--start").children("En construcción"),
      h.p.children(options.description ?? "Esta pantalla todavía no está lista."),
      h.a.class("btn btn--outline").attr("href", options.backHref).children("Volver al mes")
    )
  )
