import { defineConfig } from "@playwright/test"

// e2e against the PRODUCTION build served by `vite preview` (npm run test:e2e builds first).
// Browser: the system Chrome (no Playwright browser download on this machine).
// Each test gets a new browser context, so a fresh IndexedDB = a fresh local database.
export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 2,
  reporter: [["list"]],
  use: {
    baseURL: "http://localhost:4173/",
    browserName: "chromium",
    // Phone viewport (as in the designs), Chrome's own user agent.
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
    hasTouch: true,
    launchOptions: { executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] },
    serviceWorkers: "allow",
    locale: "es-CR",
    timezoneId: "America/Costa_Rica"
  },
  webServer: {
    command: "npx vite preview --port 4173 --strictPort",
    url: "http://localhost:4173/",
    reuseExistingServer: false,
    timeout: 30_000
  }
})
