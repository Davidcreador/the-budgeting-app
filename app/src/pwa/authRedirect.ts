// A magic link that failed (expired, already used) comes back to the app with GoTrue's error
// in the address: `?error=access_denied&error_code=otp_expired&error_description=...`, or the
// same after `#`. Read it once at start-up, turn it into a Spanish notice for the sign-in
// screen, and clean the address so the hash router sees "#/" (not an error string).
export const authRedirectNotice = (location: Pick<Location, "search" | "hash">): string | null => {
  const search = new URLSearchParams(location.search)
  const hash = new URLSearchParams(location.hash.replace(/^#\/?/, ""))
  const code = search.get("error_code") ?? hash.get("error_code")
  const error = search.get("error") ?? hash.get("error")
  if (code === null && error === null) return null
  return code === "otp_expired"
    ? "El enlace venció o ya se usó. Pida uno nuevo abajo, o use el código de 6 dígitos del correo más reciente."
    : "No se pudo entrar con ese enlace. Pida uno nuevo abajo."
}

/** Removes GoTrue's error parameters from the address (keeps everything else). */
export const cleanAuthRedirect = (): void => {
  const url = new URL(window.location.href)
  let changed = false
  for (const key of ["error", "error_code", "error_description"]) {
    if (url.searchParams.has(key)) {
      url.searchParams.delete(key)
      changed = true
    }
  }
  if (/error(_code)?=/.test(url.hash)) {
    url.hash = "#/"
    changed = true
  }
  if (changed) window.history.replaceState(window.history.state, "", url.toString())
}
