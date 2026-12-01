// Sign-in (#/entrar, and every route while signed out).
//   local mode:    the David / Pau switcher (LocalBackend's built-in users)
//   supabase mode: email -> magic link (+ 6-digit code from the same email, which works
//                  inside an installed app where the link would open the browser instead)
// Signing in changes Backend.authChanges; App listens to that, so this page emits nothing.
import { Backend } from "#backend/Backend"
import { BackendError } from "#domain/Budget"
import { errorText } from "#domain/Errors"
import { ListLocalUsers } from "#queries/BudgetQueries"
import { Command, Component, Head, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Alert, Loading, Page, PageHeader } from "#components/Ui"

export const SignInMessage = UiSchema.TaggedEnum({
  ClickedLocalUser: { userId: Schema.String },
  ChangedEmail: { value: Schema.String },
  ChangedCode: { value: Schema.String },
  SubmittedEmailForm: {},
  SubmittedCodeForm: {},
  SucceededSignIn: {},
  SucceededSendMagicLink: {},
  FailedSignIn: { error: BackendError }
})

export class SignInLocal extends Command.Service<SignInLocal>()("auth/SignInLocal", {
  args: { userId: Schema.String },
  success: SignInMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ userId }) =>
      backend.signInAs(userId).pipe(
        Effect.match({
          onSuccess: () => SignInMessage.SucceededSignIn(),
          onFailure: (error) => SignInMessage.FailedSignIn({ error })
        })
      )
    )
  )
}

export class SendMagicLink extends Command.Service<SendMagicLink>()("auth/SendMagicLink", {
  args: { email: Schema.String },
  success: SignInMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ email }) =>
      // Back to this app (origin + path, no hash): PKCE puts ?code= in the query string.
      backend.sendMagicLink(email, `${window.location.origin}${window.location.pathname}`).pipe(
        Effect.match({
          onSuccess: () => SignInMessage.SucceededSendMagicLink(),
          onFailure: (error) => SignInMessage.FailedSignIn({ error })
        })
      )
    )
  )
}

export class VerifyEmailCode extends Command.Service<VerifyEmailCode>()("auth/VerifyEmailCode", {
  args: { email: Schema.String, code: Schema.String },
  success: SignInMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ code, email }) =>
      backend.verifyEmailCode(email, code).pipe(
        Effect.match({
          onSuccess: () => SignInMessage.SucceededSignIn(),
          onFailure: (error) => SignInMessage.FailedSignIn({ error })
        })
      )
    )
  )
}

const SignInDef = Html.component({
  name: "SignInPage",
  props: Schema.Struct({
    mode: Schema.Literals(["local", "supabase"]),
    /** Shown when the backend refused the current account (e.g. not on the allowlist). */
    notice: Schema.NullOr(Schema.String)
  }),
  model: Schema.Struct({
    email: Schema.String,
    code: Schema.String,
    sent: Schema.Boolean,
    busy: Schema.Boolean,
    error: Schema.NullOr(BackendError)
  }),
  message: SignInMessage,
  queries: {
    users: { query: ListLocalUsers, args: ({ props }) => (props.mode === "local" ? {} : undefined) }
  }
})

const LocalChooser = SignInDef.fragment((h) =>
  h.section.class("split").attr("aria-labelledby", "who-title").children(
    h.h2.class("section-title").attr("id", "who-title").children("¿Quién es?"),
    h.p.class("small muted").children(
      "Modo local: los datos se guardan solo en este navegador. Puede cambiar de persona en cualquier momento."
    ),
    AsyncResult.match(h.queries.users, {
      onInitial: () => Loading(h),
      onFailure: () => Alert(h, "No se pudieron cargar los usuarios locales."),
      onSuccess: ({ value }) =>
        h.div.class("user-choices").children(
          ...value.map((u) =>
            h.button.key(u.id).class("user-choice").attr("type", "button").attr("data-testid", `sign-in-${u.name}`)
              .on("click", SignInMessage.ClickedLocalUser({ userId: u.id })).children(u.name)
          )
        )
    })
  )
)

const EmailForms = SignInDef.fragment((h, model: typeof SignInDef.model.Type) => {
  return h.div.class("stack").children(
    h.form.class("stack").attr("aria-label", "Entrar con correo").attr("novalidate", "")
      .on("submit", SignInMessage.SubmittedEmailForm()).children(
        h.div.class("field").children(
          h.label.class("field__label").attr("for", "email").children("Correo"),
          h.input.class("input").id("email").attr("type", "email").attr("autocomplete", "email")
            .attr("inputmode", "email").attr("placeholder", "nombre@correo.com").value(model.email)
            .on("input", ({ value }) => SignInMessage.ChangedEmail({ value }))
        ),
        h.button.class("btn btn--primary btn--block").attr("type", "submit").disabled(model.busy)
          .children(model.sent ? "Enviar otro enlace" : "Enviar enlace")
      ),
    model.sent &&
      h.p.class("notice").attr("role", "status").children(
        `Le enviamos un enlace a ${model.email}. Ábralo en este teléfono, o escriba aquí el código de 6 dígitos del mismo correo.`
      ),
    model.sent &&
      h.form.class("stack").attr("aria-label", "Entrar con código").attr("novalidate", "")
        .on("submit", SignInMessage.SubmittedCodeForm()).children(
          h.div.class("field").children(
            h.label.class("field__label").attr("for", "code").children("Código del correo"),
            h.input.class("input").id("code").attr("type", "text").attr("inputmode", "numeric")
              .attr("autocomplete", "one-time-code").attr("maxlength", "10").value(model.code)
              .on("input", ({ value }) => SignInMessage.ChangedCode({ value }))
          ),
          h.button.class("btn btn--outline btn--block").attr("type", "submit").disabled(model.busy).children("Entrar")
        )
  )
})

export const SignInPageNoDeps = SignInDef.make({
  init: () => ({ email: "", code: "", sent: false, busy: false, error: null }),
  update: {
    ClickedLocalUser: ($, { userId }) =>
      $.model.busy ? $.model : $.evolve({ busy: true, error: null }).run(SignInLocal.make({ userId })),
    ChangedEmail: ($, { value }) => $.evolve({ email: value }),
    ChangedCode: ($, { value }) => $.evolve({ code: value }),
    SubmittedEmailForm: ($) =>
      $.model.busy || !/^\S+@\S+\.\S+$/.test($.model.email.trim())
        ? $.evolve({ error: new BackendError({ reason: "auth", message: "invalid email" }) })
        : $.evolve({ busy: true, error: null }).run(SendMagicLink.make({ email: $.model.email.trim() })),
    SubmittedCodeForm: ($) =>
      $.model.busy || $.model.code.trim() === ""
        ? $.model
        : $.evolve({ busy: true, error: null }).run(VerifyEmailCode.make({ email: $.model.email.trim(), code: $.model.code }))
    ,
    SucceededSignIn: ($) => $.evolve({ busy: false }),
    SucceededSendMagicLink: ($) => $.evolve({ busy: false, sent: true }),
    FailedSignIn: ($, { error }) => $.evolve({ busy: false, error })
  },
  head: () => [Head.title("Entrar")],
  view: (h, model) =>
    Page(h, "Entrar").children(
      PageHeader(h, { title: "Presupuesto", eyebrow: "Entrar" }),
      h.props.notice !== null && Alert(h, h.props.notice),
      h.props.mode === "local" ? LocalChooser(h) : EmailForms(h, model),
      model.error !== null && Alert(h, errorText(model.error))
    )
})

export const SignInPage = SignInPageNoDeps.pipe(
  Component.provide([ListLocalUsers.layer, SignInLocal.layer, SendMagicLink.layer, VerifyEmailCode.layer])
)

