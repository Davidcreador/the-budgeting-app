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

// ---- form pieces (phase 2) ----
// Generic over the caller's message type: the caller passes the messages (or functions that
// build them), so these stay plain view functions.

/** A field's error text, linked from the input with aria-describedby. Renders nothing when `text` is false. */
export const FieldError = <M>(h: Html.H<M>, id: string, text: string | false) =>
  text !== false && h.span.class("field__error").attr("id", id).children(text)

/** Label + text input + error. `big` is the large colones style of the designs. */
export const TextField = <M>(h: Html.H<M>, options: {
  readonly id: string
  readonly label: string
  readonly value: string
  readonly onInput: (value: string) => M
  readonly error?: string | false | undefined
  readonly placeholder?: string | undefined
  readonly inputMode?: "text" | "numeric" | "decimal" | undefined
  readonly type?: "text" | "date" | "month" | undefined
  readonly big?: boolean | undefined
  readonly hint?: string | undefined
  readonly disabled?: boolean | undefined
}) => {
  const error = options.error ?? false
  const hintId = `${options.id}-hint`
  const errorId = `${options.id}-error`
  const describedBy = [error !== false ? errorId : undefined, options.hint !== undefined ? hintId : undefined]
    .filter((x) => x !== undefined).join(" ")
  return h.div.class("field").children(
    h.label.class("field__label").attr("for", options.id).children(options.label),
    h.input.class("input", options.big === true && "input--big").id(options.id).attr("name", options.id)
      .attr("type", options.type ?? "text")
      .attr("inputmode", options.inputMode === "text" ? undefined : options.inputMode)
      .attr("autocomplete", "off")
      .attr("placeholder", options.placeholder)
      .attr("aria-invalid", error !== false ? "true" : undefined)
      .attr("aria-describedby", describedBy === "" ? undefined : describedBy)
      .disabled(options.disabled === true)
      .value(options.value)
      .on("input", ({ value }) => options.onInput(value)),
    options.hint !== undefined && h.span.class("small muted").attr("id", hintId).children(options.hint),
    FieldError(h, errorId, error)
  )
}

/** A labelled drop-down ("Supermercado"). The first option can be the empty choice (value ""). */
export const SelectField = <M>(h: Html.H<M>, options: {
  readonly id: string
  readonly label: string
  readonly value: string
  readonly options: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly onChange: (value: string) => M
  readonly hint?: string | undefined
  readonly disabled?: boolean | undefined
}) => {
  const hintId = `${options.id}-hint`
  return h.div.class("field").children(
    h.label.class("field__label").attr("for", options.id).children(options.label),
    h.select.class("input select").id(options.id).attr("name", options.id)
      .attr("aria-describedby", options.hint !== undefined ? hintId : undefined)
      .disabled(options.disabled === true)
      .value(options.value)
      .on("input", ({ value }) => options.onChange(value))
      .children(...options.options.map((o) => h.option.key(o.value).attr("value", o.value).selected(o.value === options.value).children(o.label))),
    options.hint !== undefined && h.span.class("small muted").attr("id", hintId).children(options.hint)
  )
}

/** Two or more big toggle buttons, one pressed ("¿Cuándo se paga?", "Se paga con"). */
export const ChoiceGroup = <M>(h: Html.H<M>, options: {
  readonly label: string
  readonly testId?: string | undefined
  readonly choices: ReadonlyArray<{ readonly key: string; readonly label: string; readonly pressed: boolean; readonly onClick: M }>
  readonly disabled?: boolean | undefined
}) =>
  h.div.class("field").attr("role", "group").attr("aria-label", options.label).attr("data-testid", options.testId).children(
    h.span.class("field__label").attr("aria-hidden", "true").children(options.label),
    h.div.class("choices").children(
      ...options.choices.map((c) =>
        h.button.key(c.key).class("choice").attr("type", "button")
          .attr("aria-pressed", c.pressed ? "true" : "false")
          .disabled(options.disabled === true)
          .on("click", c.onClick).children(c.label)
      )
    )
  )

/** A labelled on/off switch row ("Repetir cada mes", "Pagado"). */
export const SwitchRow = <M>(h: Html.H<M>, options: {
  readonly label: string
  readonly description: string
  readonly checked: boolean
  readonly onClick: M
  readonly disabled?: boolean | undefined
}) =>
  h.div.class("switch-row").children(
    h.div.class("card__grow").children(
      h.span.class("card__title").children(options.label),
      h.span.class("small muted").children(options.description)
    ),
    h.button.class("switch").attr("type", "button").attr("role", "switch")
      .attr("aria-checked", options.checked ? "true" : "false")
      .attr("aria-label", options.label)
      .disabled(options.disabled === true)
      .on("click", options.onClick).children(h.span.class("switch__knob"))
  )

/** The short notice every editing screen shows on a closed month. */
export const ClosedNotice = <M>(h: Html.H<M>, text = "Mes cerrado: no se puede cambiar. Se puede reabrir desde el mes.") =>
  h.p.class("notice").attr("role", "status").attr("data-testid", "closed-notice").children(text)

/** A "Guardado" style confirmation next to a button. */
export const Saved = <M>(h: Html.H<M>, text = "Guardado") =>
  h.span.class("saved").attr("role", "status").attr("data-testid", "saved").children(text)

/** Small note icon for rows that have a note (decorative; pair it with visually hidden text). */
export const NoteIcon = <M>(h: Html.H<M>) =>
  h.svg.attr("aria-hidden", "true").attr("width", "14").attr("height", "14").attr("viewBox", "0 0 24 24")
    .attr("fill", "none").attr("stroke", "currentColor").attr("stroke-width", "2.2")
    .attr("stroke-linecap", "round").attr("stroke-linejoin", "round").children(
      h.path.attr("d", "M5 4h14v12l-4 4H5z"),
      h.path.attr("d", "M9 9h6M9 13h4")
    )
