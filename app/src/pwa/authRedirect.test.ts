// What the app reads from the address after a sign-in link: GoTrue's error, or (invite
// links) the session itself.
import { describe, expect, it } from "vitest"
import { authRedirectNotice, authRedirectSession } from "./authRedirect.ts"

describe("authRedirectSession", () => {
  it("reads the tokens of an invite link", () => {
    expect(authRedirectSession({ hash: "#access_token=aaa.bbb.ccc&expires_in=3600&refresh_token=r1&token_type=bearer&type=invite" }))
      .toEqual({ accessToken: "aaa.bbb.ccc", refreshToken: "r1" })
  })
  it("is null for an app route, an error link, or half a session", () => {
    expect(authRedirectSession({ hash: "#/mes/abc" })).toBeNull()
    expect(authRedirectSession({ hash: "" })).toBeNull()
    expect(authRedirectSession({ hash: "#error=access_denied&error_code=otp_expired" })).toBeNull()
    expect(authRedirectSession({ hash: "#access_token=aaa&token_type=bearer" })).toBeNull()
  })
})

describe("authRedirectNotice", () => {
  it("explains an expired link and says nothing for a session link", () => {
    expect(authRedirectNotice({ search: "", hash: "#error=access_denied&error_code=otp_expired" })).toContain("venció")
    expect(authRedirectNotice({ search: "", hash: "#access_token=aaa&refresh_token=r1&type=invite" })).toBeNull()
  })
})
