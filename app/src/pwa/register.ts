// Service worker registration (vite-plugin-pwa). The worker precaches the app shell, so
// the app opens offline; new versions activate on the next load (registerType autoUpdate).
import { registerSW } from "virtual:pwa-register"

export const registerServiceWorker = (): void => {
  if (!("serviceWorker" in navigator)) return
  registerSW({ immediate: true })
}
