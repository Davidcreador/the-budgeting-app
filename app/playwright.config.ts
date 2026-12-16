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
  // Three projects, one browser (the system Chrome):
  //  - local:    every phase-1..5 screen on LocalBackend (no WebGPU adapter: the shader's fallback path)
  //  - webgpu:   the shader tests, Chrome with WebGPU on SwiftShader (--enable-unsafe-webgpu)
  //  - supabase: a build configured for a FAKE Supabase project (dist-e2e-supabase, port 4174)
  //              whose HTTP API is answered by the test itself (e2e/fake-supabase.ts)
  projects: [
    { name: "local", testIgnore: [/phase-5-webgpu/, /phase-5-supabase/] },
    {
      name: "webgpu",
      testMatch: /phase-5-webgpu/,
      use: {
        // Headless Chrome gets a SwiftShader WebGPU adapter but never composites a WebGPU
        // canvas into screenshots; a headed Chrome on a virtual display (xvfb-run, see the
        // test:e2e script) with Vulkan on SwiftShader does.
        headless: process.env.DISPLAY === undefined,
        launchOptions: {
          executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome",
          args: [
            "--no-sandbox",
            "--enable-unsafe-webgpu",
            "--enable-features=Vulkan,SkiaGraphite",
            "--use-vulkan=swiftshader",
            "--use-webgpu-adapter=swiftshader",
            "--enable-unsafe-swiftshader"
          ]
        }
      }
    },
    { name: "supabase", testMatch: /phase-5-supabase/, use: { baseURL: "http://localhost:4174/" } }
  ],
  use: {
    baseURL: "http://localhost:4173/",
    browserName: "chromium",
    // Phone viewport (as in the designs), Chrome's own user agent.
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
    hasTouch: true,
    launchOptions: { executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", args: ["--no-sandbox"] },
    serviceWorkers: "allow",
    locale: "es-CR",
    timezoneId: "America/Costa_Rica"
  },
  webServer: [
    {
      command: "npx vite preview --port 4173 --strictPort",
      url: "http://localhost:4173/",
      reuseExistingServer: false,
      timeout: 30_000
    },
    {
      command: "npx vite preview --port 4174 --strictPort --outDir dist-e2e-supabase --bypass-lock",
      url: "http://localhost:4174/",
      reuseExistingServer: false,
      timeout: 30_000
    }
  ]
})
