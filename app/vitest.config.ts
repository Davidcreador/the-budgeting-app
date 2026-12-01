import { defineConfig } from "vitest/config"

// Unit / contract tests in Node (no PWA plugin). The LocalBackend tests run the real
// migrations from ../supabase on PGlite in memory.
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
    testTimeout: 30_000,
    hookTimeout: 60_000
  }
})
