// "Cuenta" (#/cuenta): the signed-in person's account. Choose or change the password used to
// sign in (Supabase mode). The first sign-in is by email; with a password the email step is
// not needed again, and the session stays on the device either way.
import { Backend } from "#backend/Backend"
import { BackendError } from "#domain/Budget"
import { errorText } from "#domain/Errors"
import { HasPassword } from "#queries/BudgetQueries"
import { Command, Component, Head, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { FieldError, Page, PageHeader, Saved, TextLink } from "#components/Ui"
import { AppRoute } from "../../routes.ts"

export const AccountMessage = UiSchema.TaggedEnum({
  ChangedPassword: { value: Schema.String },
  ToggledShow: {},
  SubmittedPasswordForm: {},
  SucceededSetPassword: {},
  FailedSetPassword: { error: BackendError }
})

/** Shortest password accepted (Supabase's own minimum is lower; this is the app's). */
export const MIN_PASSWORD = 8
export const passwordLooksValid = (password: string) => password.length >= MIN_PASSWORD

export class SetPassword extends Command.Service<SetPassword>()("auth/SetPassword", {
  args: { password: Schema.String },
  success: AccountMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ password }) =>
      backend.setPassword(password).pipe(
        Effect.match({
          onSuccess: () => AccountMessage.SucceededSetPassword(),
          onFailure: (error) => AccountMessage.FailedSetPassword({ error })
        })
      )
    )
  )
}

const AccountDef = Html.component({
  name: "AccountPage",
  props: Schema.Struct({
    mode: Schema.Literals(["local", "supabase"]),
    userId: Schema.String,
    name: Schema.String,
    email: Schema.NullOr(Schema.String)
  }),
  model: Schema.Struct({
    password: Schema.String,
    show: Schema.Boolean,
    busy: Schema.Boolean,
    saved: Schema.Boolean,
    invalid: Schema.Boolean,
    error: Schema.NullOr(BackendError)
  }),
  message: AccountMessage,
  queries: { hasPassword: { query: HasPassword, args: ({ props }) => (props.mode === "supabase" ? { userId: props.userId } : undefined) } }
})

export const AccountPageNoDeps = AccountDef.make({
  init: () => ({ password: "", show: false, busy: false, saved: false, invalid: false, error: null }),
  update: {
    ChangedPassword: ($, { value }) => $.evolve({ password: value, invalid: false, saved: false, error: null }),
    ToggledShow: ($) => $.evolve({ show: (s) => !s }),
    SubmittedPasswordForm: ($) =>
      $.model.busy
        ? $.model
        : !passwordLooksValid($.model.password)
        ? $.evolve({ invalid: true, saved: false, error: null })
        : $.evolve({ busy: true, invalid: false, saved: false, error: null }).run(SetPassword.make({ password: $.model.password })),
    SucceededSetPassword: ($) => $.evolve({ busy: false, saved: true, password: "", show: false }),
    FailedSetPassword: ($, { error }) => $.evolve({ busy: false, error })
  },
  head: () => [Head.title("Cuenta")],
  view: (h, model) => {
    const has = AsyncResult.isSuccess(h.queries.hasPassword) ? h.queries.hasPassword.value : undefined
    return Page(h, "Cuenta").children(
      PageHeader(h, { title: "Cuenta", eyebrow: h.props.name }).children(TextLink(h, AppRoute.Home.href()).children("Volver")),
      h.props.email !== null && h.p.class("muted").attr("data-testid", "account-email").children(`Entra con ${h.props.email}.`),
      h.props.mode === "local"
        ? h.p.class("notice").children("Modo local: no hay contraseña. Los datos están solo en este navegador.")
        : h.form.class("stack").attr("aria-label", "Contraseña").attr("novalidate", "").attr("data-testid", "password-form")
          .on("submit", AccountMessage.SubmittedPasswordForm()).children(
            h.h2.class("section-title").children(has === false ? "Crear contraseña" : "Cambiar contraseña"),
            h.p.class("small muted").children(
              has === false
                ? "Con una contraseña entra con su correo y la contraseña, sin esperar un correo. El teléfono puede guardarla."
                : "Escriba la contraseña nueva. La anterior deja de servir."
            ),
            h.div.class("field").children(
              h.label.class("field__label").attr("for", "new-password").children("Contraseña nueva"),
              h.input.class("input").id("new-password").attr("name", "new-password")
                .attr("type", model.show ? "text" : "password").attr("autocomplete", "new-password")
                .attr("aria-invalid", model.invalid ? "true" : undefined)
                .attr("aria-describedby", model.invalid ? "new-password-error" : "new-password-hint")
                .disabled(model.busy).value(model.password)
                .on("input", ({ value }) => AccountMessage.ChangedPassword({ value })),
              FieldError(h, "new-password-error", model.invalid && `La contraseña debe tener al menos ${MIN_PASSWORD} caracteres.`),
              h.span.class("small muted").attr("id", "new-password-hint").children(`Al menos ${MIN_PASSWORD} caracteres.`)
            ),
            h.div.class("inline-actions").children(
              h.button.class("text-link").attr("type", "button").attr("aria-pressed", model.show ? "true" : "false")
                .on("click", AccountMessage.ToggledShow()).children(model.show ? "Ocultar" : "Mostrar lo escrito")
            ),
            h.button.class("btn btn--primary btn--block").attr("type", "submit").disabled(model.busy)
              .children(model.busy ? "Guardando…" : "Guardar contraseña"),
            model.saved && Saved(h, "Contraseña guardada. La próxima vez entre con su correo y esta contraseña."),
            model.error !== null && h.p.class("alert").attr("role", "alert").attr("data-testid", "password-error").children(
              model.error.reason === "invalid" ? "Esa contraseña es demasiado débil. Pruebe una más larga." : errorText(model.error)
            )
          )
    )
  }
})

export const AccountPage = AccountPageNoDeps.pipe(Component.provide([HasPassword.layer, SetPassword.layer]))
