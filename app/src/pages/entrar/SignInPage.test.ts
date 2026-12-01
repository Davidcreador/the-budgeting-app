// The Supabase sign-in state machine as an Effect UI Story (update logic, Commands resolved by
// hand). What the Commands call (SupabaseBackend's auth over a FAKE supabase-js client: error
// mapping, nothing revealed for refused addresses, session restore) is in
// src/backend/SupabaseBackend.test.ts.
// The live flow (real emails from Supabase Auth, a real magic link) is NOT proven here; see
// docs/SETUP.md › Verification checklist.
import { BackendError } from "#domain/Budget"
import { Story } from "@effect/ui/testing"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import { authRedirectNotice } from "../../pwa/authRedirect.ts"
import {
  codeLooksValid,
  emailLooksValid,
  SendMagicLink,
  SignInMessage,
  SignInPageNoDeps,
  SignInWithPassword,
  VerifyEmailCode
} from "./SignInPage.ts"

const props = { mode: "supabase" as const, notice: null }
const makeStory = () => Story.make(SignInPageNoDeps, props)
type SignInStory = Effect.Success<ReturnType<typeof makeStory>>
const story = <A>(f: (s: SignInStory) => A) => Effect.runPromise(Effect.scoped(Effect.map(makeStory(), f)))

describe("Sign-in state machine (Supabase mode)", () => {
  it("password: the first screen; checks both fields, signs in, and a wrong password keeps the step", () =>
    story((s) => {
      expect(s.model.step).toBe("password")
      s.send(SignInMessage.ChangedEmail({ value: "david@" })).send(SignInMessage.SubmittedPasswordForm())
      expect(s.model).toMatchObject({ fieldError: "email", busy: false })
      s.send(SignInMessage.ChangedEmail({ value: " david@example.test " })).send(SignInMessage.SubmittedPasswordForm())
      expect(s.model).toMatchObject({ fieldError: "password", busy: false })
      expect(s.pending).toHaveLength(0)
      s.send(SignInMessage.ChangedPassword({ value: "una clave larga" }))
        .send(SignInMessage.SubmittedPasswordForm())
        .expectExact(SignInWithPassword)
      // The address is trimmed; the password is sent exactly as typed.
      expect(s.pending[0]!.command.args).toEqual({ email: "david@example.test", password: "una clave larga" })
      s.resolve(SignInWithPassword, SignInMessage.FailedSignIn({ error: new BackendError({ reason: "auth", message: "invalid_credentials" }) }))
      expect(s.model).toMatchObject({ step: "password", busy: false, password: "una clave larga" })
      expect(s.model.error?.reason).toBe("auth")
      s.send(SignInMessage.SubmittedPasswordForm()).resolve(SignInWithPassword, SignInMessage.SucceededSignIn())
      // Signed in: the password is not kept in the model.
      expect(s.model).toMatchObject({ busy: false, password: "", error: null })
    }))

  it("first time / forgotten password: the email step, and back to the password step", () =>
    story((s) => {
      s.send(SignInMessage.ChangedPassword({ value: "x" })).send(SignInMessage.ClickedUseEmail())
      expect(s.model).toMatchObject({ step: "email", password: "", error: null })
      s.send(SignInMessage.ClickedUsePassword())
      expect(s.model.step).toBe("password")
    }))

  it("email -> Enviar enlace -> code step -> Entrar", () =>
    story((s) => {
      s.send(SignInMessage.ClickedUseEmail())
      expect(s.model.step).toBe("email")
      s.send(SignInMessage.ChangedEmail({ value: " david@example.test " }))
        .send(SignInMessage.SubmittedEmailForm())
        .expectExact(SendMagicLink)
      expect(s.pending[0]!.command.args).toEqual({ email: "david@example.test" })
      expect(s.model.busy).toBe(true)
      s.resolve(SendMagicLink, SignInMessage.SucceededSendMagicLink())
      expect(s.model).toMatchObject({ step: "code", busy: false, error: null })
      // Only digits are kept, at most 6.
      s.send(SignInMessage.ChangedCode({ value: "12 34-567" }))
      expect(s.model.code).toBe("123456")
      s.send(SignInMessage.SubmittedCodeForm()).expectExact(VerifyEmailCode)
      expect(s.pending[0]!.command.args).toEqual({ email: "david@example.test", code: "123456" })
      s.resolve(VerifyEmailCode, SignInMessage.SucceededSignIn())
      expect(s.model.busy).toBe(false)
    }))

  it("checks the email and the code before sending anything", () =>
    story((s) => {
      s.send(SignInMessage.ClickedUseEmail())
      s.send(SignInMessage.ChangedEmail({ value: "david@" })).send(SignInMessage.SubmittedEmailForm())
      expect(s.model).toMatchObject({ step: "email", fieldError: "email", busy: false })
      expect(s.pending).toHaveLength(0)
      s.send(SignInMessage.ChangedEmail({ value: "david@example.test" }))
      expect(s.model.fieldError).toBe(null)
      s.send(SignInMessage.SubmittedEmailForm()).resolve(SendMagicLink, SignInMessage.SucceededSendMagicLink())
      s.send(SignInMessage.ChangedCode({ value: "123" })).send(SignInMessage.SubmittedCodeForm())
      expect(s.model).toMatchObject({ fieldError: "code", busy: false })
      expect(s.pending).toHaveLength(0)
    }))

  it("errors keep the step and show the reason; Usar otro correo goes back", () =>
    story((s) => {
      s.send(SignInMessage.ClickedUseEmail())
      s.send(SignInMessage.ChangedEmail({ value: "david@example.test" }))
        .send(SignInMessage.SubmittedEmailForm())
        .resolve(SendMagicLink, SignInMessage.FailedSignIn({ error: new BackendError({ reason: "rate_limited", message: "429" }) }))
      expect(s.model).toMatchObject({ step: "email", busy: false })
      expect(s.model.error?.reason).toBe("rate_limited")
      s.send(SignInMessage.SubmittedEmailForm()).resolve(SendMagicLink, SignInMessage.SucceededSendMagicLink())
      expect(s.model.error).toBe(null)
      s.send(SignInMessage.ChangedCode({ value: "000000" }))
        .send(SignInMessage.SubmittedCodeForm())
        .resolve(VerifyEmailCode, SignInMessage.FailedSignIn({ error: new BackendError({ reason: "expired", message: "otp_expired" }) }))
      expect(s.model).toMatchObject({ step: "code", busy: false })
      expect(s.model.error?.reason).toBe("expired")
      s.send(SignInMessage.ClickedChangeEmail())
      expect(s.model).toMatchObject({ step: "email", code: "", error: null })
    }))

  it("client checks", () => {
    expect(emailLooksValid("a@b.cr")).toBe(true)
    expect(emailLooksValid("a@b")).toBe(false)
    expect(codeLooksValid("123 456")).toBe(true)
    expect(codeLooksValid("12345")).toBe(false)
  })

  it("a failed magic link in the address becomes a Spanish notice", () => {
    expect(authRedirectNotice({ search: "?error=access_denied&error_code=otp_expired", hash: "" })).toMatch(/venció/)
    expect(authRedirectNotice({ search: "", hash: "#error=access_denied&error_code=otp_expired&error_description=x" })).toMatch(/venció/)
    expect(authRedirectNotice({ search: "", hash: "#error=server_error" })).toMatch(/No se pudo entrar/)
    expect(authRedirectNotice({ search: "?code=abc", hash: "#/" })).toBe(null)
  })
})
