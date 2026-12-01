import { defineConfig } from "vite"
import { VitePWA } from "vite-plugin-pwa"

export default defineConfig({
  // Relative asset URLs: works at any path (Cloudflare Pages root or a preview subpath).
  base: "./",
  server: {
    // The migrations and seed are read from ../supabase at build time (single source of truth).
    fs: { allow: [".."] }
  },
  optimizeDeps: {
    // PGlite ships its own wasm/data files; pre-bundling breaks their URLs.
    exclude: ["@electric-sql/pglite"]
  },
  build: {
    target: "es2022",
    sourcemap: true
  },
  plugins: [
    VitePWA({
      registerType: "autoUpdate",
      injectRegister: false, // registered in src/pwa/register.ts
      includeAssets: ["icon.svg", "apple-touch-icon.png"],
      manifest: {
        name: "Presupuesto",
        short_name: "Presupuesto",
        description: "El presupuesto del mes de la casa: salario, pagos del 30 y del 15, extra e historial.",
        lang: "es-CR",
        dir: "ltr",
        start_url: "./",
        scope: "./",
        display: "standalone",
        orientation: "portrait",
        background_color: "#F4F5F2",
        theme_color: "#0E6B50",
        icons: [
          { src: "icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "icon-512.png", sizes: "512x512", type: "image/png" },
          { src: "icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
          { src: "icon.svg", sizes: "any", type: "image/svg+xml" }
        ]
      },
      workbox: {
        // App shell: HTML, JS, CSS, fonts and icons are precached, so the app opens offline.
        globPatterns: ["**/*.{js,css,html,svg,png,woff2}"],
        // PGlite (local/demo mode only) is large: not precached, cached on first use instead.
        // The shader chunk (WebGPU, several MB) is lazy and decorative: cached on first use only.
        globIgnores: ["**/pglite*", "**/*.wasm", "**/*.data", "**/LocalBackend*", "**/sql-*", "**/heroShaderGpu*"],
        maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
        navigateFallback: "index.html",
        runtimeCaching: [
          {
            urlPattern: ({ url }) => /\.(wasm|data)$/.test(url.pathname) || /pglite|LocalBackend|sql-/.test(url.pathname),
            handler: "CacheFirst",
            options: { cacheName: "local-backend", expiration: { maxEntries: 20 } }
          },
          {
            urlPattern: ({ url }) => /heroShaderGpu/.test(url.pathname),
            handler: "CacheFirst",
            options: { cacheName: "shaders", expiration: { maxEntries: 4 } }
          }
        ]
      }
    })
  ]
})
