import { Bird } from "#components/Icon"
// Sign-in (#/entrar, and every route while signed out).
//   local mode:    the David / Pau switcher (LocalBackend's built-in users)
//   supabase mode: email + password (the everyday way; the session then stays on the device),
//                  or, the first time / when the password is forgotten, email -> magic link
//                  (+ 6-digit code when the email template has one); once in, the account
//                  screen (#/cuenta) sets the password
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
  ChangedPassword: { value: Schema.String },
  SubmittedPasswordForm: {},
  ClickedUseEmail: {},
  ClickedUsePassword: {},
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

export class SignInWithPassword extends Command.Service<SignInWithPassword>()("auth/SignInWithPassword", {
  args: { email: Schema.String, password: Schema.String },
  success: SignInMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ email, password }) =>
      backend.signInWithPassword(email, password).pipe(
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
    step: Schema.Literals(["password", "email", "code"]),
    email: Schema.String,
    password: Schema.String,
    code: Schema.String,
    busy: Schema.Boolean,
    /** A field the person must fix (shown next to it); null = none. */
    fieldError: Schema.NullOr(Schema.Literals(["email", "password", "code"])),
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
              .on("click", SignInMessage.ClickedLocalUser({ userId: u.id })).children(h.span.class("initial").attr("aria-hidden", "true").children(u.name.slice(0, 1)), u.name)
          )
        )
    })
  )
)

type SignInModel = typeof SignInDef.model.Type

/** The everyday way in: email and password. The browser or phone can remember and fill both. */
const PasswordStep = SignInDef.fragment((h, model: SignInModel) =>
  h.div.class("stack").attr("data-testid", "password-step").children(
    h.form.class("stack").attr("aria-label", "Entrar con contraseña").attr("novalidate", "")
      .on("submit", SignInMessage.SubmittedPasswordForm()).children(
        h.div.class("field").children(
          h.label.class("field__label").attr("for", "email").children("Correo"),
          h.input.class("input").id("email").attr("name", "email").attr("type", "email").attr("autocomplete", "username")
            .attr("inputmode", "email").attr("placeholder", "nombre@correo.com")
            .attr("aria-invalid", model.fieldError === "email" ? "true" : undefined)
            .attr("aria-describedby", model.fieldError === "email" ? "email-error" : undefined)
            .disabled(model.busy).value(model.email)
            .on("input", ({ value }) => SignInMessage.ChangedEmail({ value })),
          FieldError(h, "email-error", model.fieldError === "email" && "Escriba un correo válido, por ejemplo nombre@correo.com.")
        ),
        h.div.class("field").children(
          h.label.class("field__label").attr("for", "password").children("Contraseña"),
          h.input.class("input").id("password").attr("name", "password").attr("type", "password")
            .attr("autocomplete", "current-password")
            .attr("aria-invalid", model.fieldError === "password" ? "true" : undefined)
            .attr("aria-describedby", model.fieldError === "password" ? "password-error" : undefined)
            .disabled(model.busy).value(model.password)
            .on("input", ({ value }) => SignInMessage.ChangedPassword({ value })),
          FieldError(h, "password-error", model.fieldError === "password" && "Escriba su contraseña.")
        ),
        h.button.class("btn btn--primary btn--block").attr("type", "submit").disabled(model.busy)
          .children(model.busy ? "Entrando…" : "Entrar")
      ),
    h.p.class("small muted").children(
      "La sesión queda guardada en este dispositivo: no hay que volver a entrar cada vez."
    ),
    h.div.class("inline-actions").children(
      h.button.class("text-link").attr("type", "button").attr("data-testid", "use-email").disabled(model.busy)
        .on("click", SignInMessage.ClickedUseEmail()).children("Primera vez u olvidé la contraseña")
    )
  ))

const EmailStep = SignInDef.fragment((h, model: SignInModel) =>
  h.form.class("stack").attr("aria-label", "Entrar con correo").attr("novalidate", "")
    .attr("data-testid", "email-step").on("submit", SignInMessage.SubmittedEmailForm()).children(
      h.p.class("muted").children(
        "Le enviamos un enlace para entrar y un código de 6 dígitos. Ábralo en este mismo navegador; después puede crear su contraseña."
      ),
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
        .children(model.busy ? "Enviando…" : "Enviar enlace"),
      h.div.class("inline-actions").children(
        h.button.class("text-link").attr("type", "button").attr("data-testid", "use-password").disabled(model.busy)
          .on("click", SignInMessage.ClickedUsePassword()).children("Entrar con contraseña")
      )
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
  // A failed email link (props.notice) lands on the email step, where a new one is asked for.
  init: ($) => ({
    step: $.props.notice !== null && $.props.mode === "supabase" ? "email" as const : "password" as const,
    email: "",
    password: "",
    code: "",
    busy: false,
    fieldError: null,
    error: null
  }),
  update: {
    ClickedLocalUser: ($, { userId }) =>
      $.model.busy ? $.model : $.evolve({ busy: true, error: null }).run(SignInLocal.make({ userId })),
    ChangedEmail: ($, { value }) => $.evolve({ email: value, fieldError: null }),
    ChangedCode: ($, { value }) => $.evolve({ code: value.replace(/\D/g, "").slice(0, 6), fieldError: null }),
    ChangedPassword: ($, { value }) => $.evolve({ password: value, fieldError: null }),
    SubmittedPasswordForm: ($) =>
      $.model.busy
        ? $.model
        : !emailLooksValid($.model.email)
        ? $.evolve({ fieldError: "email", error: null })
        : $.model.password === ""
        ? $.evolve({ fieldError: "password", error: null })
        : $.evolve({ busy: true, fieldError: null, error: null }).run(
          SignInWithPassword.make({ email: $.model.email.trim(), password: $.model.password })
        ),
    ClickedUseEmail: ($) => $.evolve({ step: "email", password: "", fieldError: null, error: null }),
    ClickedUsePassword: ($) => $.evolve({ step: "password", code: "", fieldError: null, error: null }),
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
    SucceededSignIn: ($) => $.evolve({ busy: false, password: "" }),
    SucceededSendMagicLink: ($) => $.evolve({ busy: false, step: "code", code: "" }),
    FailedSignIn: ($, { error }) => $.evolve({ busy: false, error }),
    ClickedChangeEmail: ($) => $.evolve({ step: "email", code: "", fieldError: null, error: null })
  },
  head: () => [Head.title("Entrar")],
  view: (h, model) =>
    Page(h, "Entrar").children(
      h.div.class("welcome").children(Bird(h), PageHeader(h, { title: "Presupuesto", eyebrow: "Entrar" })),
      h.props.notice !== null && h.p.class("alert").attr("role", "alert").attr("data-testid", "auth-notice").children(h.props.notice),
      h.props.mode === "local"
        ? LocalChooser(h)
        : model.step === "password"
        ? PasswordStep(h, model)
        : model.step === "email"
        ? EmailStep(h, model)
        : CodeStep(h, model),
      model.error !== null && h.p.class("alert").attr("role", "alert").attr("data-testid", "sign-in-error").children(
        // The same words for a wrong password and an address without access.
        model.step === "password" && model.error.reason === "auth"
          ? "El correo o la contraseña no son correctos. Si es la primera vez, use \"Primera vez u olvidé la contraseña\"."
          : errorText(model.error)
      )
    )
})

export const SignInPage = SignInPageNoDeps.pipe(
  Component.provide([ListLocalUsers.layer, SignInLocal.layer, SignInWithPassword.layer, SendMagicLink.layer, VerifyEmailCode.layer])
)

