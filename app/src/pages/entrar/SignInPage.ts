// Sign-in (#/entrar, and every route while signed out).
//   local mode:    the David / Pau switcher (LocalBackend's built-in users)
//   supabase mode: email -> magic link (+ 6-digit code from the same email, which works
//                  inside an installed app where the link would open the browser instead)
// Signing in changes Backend.authChanges; App listens to that, so this page emits nothing.
//
// Supabase sign-in, as a small state machine (model.step):
//   "email"   -> SubmittedEmailForm (valid address) -> busy -> SucceededSendMagicLink -> "code"
//   "code"    -> SubmittedCodeForm (6 digits) -> busy -> SucceededSignIn (App takes over)
//   any step  -> FailedSignIn: the step stays, the reason shows (expired / rate limited / offline)
//   "code"    -> ClickedChangeEmail -> "email"
// Privacy: an address that may not sign in gets exactly the same "sent" screen (the Backend
// treats GoTrue's refusal as sent), so the screen never tells whether an address has access.
// Tested in SignInPage.test.ts (Story) and e2e/phase-5-supabase.spec.ts (fake Supabase API).
import { Backend } from "#backend/Backend"
import { BackendError } from "#domain/Budget"
import { errorText } from "#domain/Errors"
import { ListLocalUsers } from "#queries/BudgetQueries"
import { Command, Component, Head, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Alert, FieldError, Loading, Page, PageHeader } from "#components/Ui"

export const SignInMessage = UiSchema.TaggedEnum({
  ClickedLocalUser: { userId: Schema.String },
  ChangedEmail: { value: Schema.String },
  ChangedCode: { value: Schema.String },
  SubmittedEmailForm: {},
  SubmittedCodeForm: {},
  SucceededSignIn: {},
  SucceededSendMagicLink: {},
  FailedSignIn: { error: BackendError },
  ClickedChangeEmail: {}
})

/** Client-side checks (before anything is sent). */
export const emailLooksValid = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
export const codeLooksValid = (code: string) => /^\d{6}$/.test(code.replace(/\s/g, ""))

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
    step: Schema.Literals(["email", "code"]),
    email: Schema.String,
    code: Schema.String,
    busy: Schema.Boolean,
    /** A field the person must fix (shown next to it); null = none. */
    fieldError: Schema.NullOr(Schema.Literals(["email", "code"])),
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

type SignInModel = typeof SignInDef.model.Type

const EmailStep = SignInDef.fragment((h, model: SignInModel) =>
  h.form.class("stack").attr("aria-label", "Entrar con correo").attr("novalidate", "")
    .attr("data-testid", "email-step").on("submit", SignInMessage.SubmittedEmailForm()).children(
      h.p.class("muted").children("Le enviamos un enlace para entrar y un código de 6 dígitos. No hace falta contraseña."),
      h.div.class("field").children(
        h.label.class("field__label").attr("for", "email").children("Correo"),
        h.input.class("input").id("email").attr("name", "email").attr("type", "email").attr("autocomplete", "email")
          .attr("inputmode", "email").attr("placeholder", "nombre@correo.com")
          .attr("aria-invalid", model.fieldError === "email" ? "true" : undefined)
          .attr("aria-describedby", model.fieldError === "email" ? "email-error" : undefined)
          .disabled(model.busy).value(model.email)
          .on("input", ({ value }) => SignInMessage.ChangedEmail({ value })),
        FieldError(h, "email-error", model.fieldError === "email" && "Escriba un correo válido, por ejemplo nombre@correo.com.")
      ),
      h.button.class("btn btn--primary btn--block").attr("type", "submit").disabled(model.busy)
        .children(model.busy ? "Enviando…" : "Enviar enlace")
    ))

const CodeStep = SignInDef.fragment((h, model: SignInModel) =>
  h.div.class("stack").attr("data-testid", "code-step").children(
    h.p.class("notice").attr("role", "status").attr("data-testid", "sent-notice").children(
      `Si ${model.email.trim()} tiene acceso, le llegó un correo con un enlace y un código de 6 dígitos. ` +
        "Abra el enlace en este teléfono, o escriba el código aquí."
    ),
    h.form.class("stack").attr("aria-label", "Entrar con código").attr("novalidate", "")
      .on("submit", SignInMessage.SubmittedCodeForm()).children(
        h.div.class("field").children(
          h.label.class("field__label").attr("for", "code").children("Código de 6 dígitos"),
          h.input.class("input input--code").id("code").attr("name", "code").attr("type", "text").attr("inputmode", "numeric")
            .attr("autocomplete", "one-time-code").attr("maxlength", "6").attr("pattern", "[0-9]*")
            .attr("aria-invalid", model.fieldError === "code" ? "true" : undefined)
            .attr("aria-describedby", model.fieldError === "code" ? "code-error" : undefined)
            .disabled(model.busy).value(model.code)
            .on("input", ({ value }) => SignInMessage.ChangedCode({ value })),
          FieldError(h, "code-error", model.fieldError === "code" && "El código tiene 6 dígitos.")
        ),
        h.button.class("btn btn--primary btn--block").attr("type", "submit").disabled(model.busy)
          .children(model.busy ? "Entrando…" : "Entrar")
      ),
    h.div.class("inline-actions").children(
      h.button.class("text-link").attr("type", "button").disabled(model.busy)
        .on("click", SignInMessage.SubmittedEmailForm()).children("Enviar otro correo"),
      h.button.class("text-link").attr("type", "button").disabled(model.busy)
        .on("click", SignInMessage.ClickedChangeEmail()).children("Usar otro correo")
    )
  ))

export const SignInPageNoDeps = SignInDef.make({
  init: () => ({ step: "email" as const, email: "", code: "", busy: false, fieldError: null, error: null }),
  update: {
    ClickedLocalUser: ($, { userId }) =>
      $.model.busy ? $.model : $.evolve({ busy: true, error: null }).run(SignInLocal.make({ userId })),
    ChangedEmail: ($, { value }) => $.evolve({ email: value, fieldError: null }),
    ChangedCode: ($, { value }) => $.evolve({ code: value.replace(/\D/g, "").slice(0, 6), fieldError: null }),
    SubmittedEmailForm: ($) =>
      $.model.busy
        ? $.model
        : !emailLooksValid($.model.email)
        ? $.evolve({ step: "email", fieldError: "email", error: null })
        : $.evolve({ busy: true, fieldError: null, error: null }).run(SendMagicLink.make({ email: $.model.email.trim() })),
    SubmittedCodeForm: ($) =>
      $.model.busy
        ? $.model
        : !codeLooksValid($.model.code)
        ? $.evolve({ fieldError: "code", error: null })
        : $.evolve({ busy: true, fieldError: null, error: null }).run(
          VerifyEmailCode.make({ email: $.model.email.trim(), code: $.model.code })
        ),
    SucceededSignIn: ($) => $.evolve({ busy: false }),
    SucceededSendMagicLink: ($) => $.evolve({ busy: false, step: "code", code: "" }),
    FailedSignIn: ($, { error }) => $.evolve({ busy: false, error }),
    ClickedChangeEmail: ($) => $.evolve({ step: "email", code: "", fieldError: null, error: null })
  },
  head: () => [Head.title("Entrar")],
  view: (h, model) =>
    Page(h, "Entrar").children(
      PageHeader(h, { title: "Presupuesto", eyebrow: "Entrar" }),
      h.props.notice !== null && h.p.class("alert").attr("role", "alert").attr("data-testid", "auth-notice").children(h.props.notice),
      h.props.mode === "local" ? LocalChooser(h) : model.step === "email" ? EmailStep(h, model) : CodeStep(h, model),
      model.error !== null && h.p.class("alert").attr("role", "alert").attr("data-testid", "sign-in-error").children(errorText(model.error))
    )
})

export const SignInPage = SignInPageNoDeps.pipe(
  Component.provide([ListLocalUsers.layer, SignInLocal.layer, SendMagicLink.layer, VerifyEmailCode.layer])
)

