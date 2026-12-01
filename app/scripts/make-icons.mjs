// Renders public/icon.svg to the PNG icons the manifest and iOS need, with the system
// Chrome (no third-party artwork, no downloads). Run: node scripts/make-icons.mjs
import { chromium } from "@playwright/test"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const svg = await readFile(path.join(root, "public/icon.svg"), "utf8")
// Maskable: full-bleed square (the platform applies its own mask); content is inside the safe zone.
const maskable = svg.replace('rx="112" fill="#0E6B50"', 'fill="#0E6B50"')

const targets = [
  { file: "icon-192.png", size: 192, svg },
  { file: "icon-512.png", size: 512, svg },
  { file: "icon-maskable-512.png", size: 512, svg: maskable },
  { file: "apple-touch-icon.png", size: 180, svg: maskable }
]

const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] })
const page = await browser.newPage()
for (const t of targets) {
  await page.setViewportSize({ width: t.size, height: t.size })
  await page.setContent(
    `<html><body style="margin:0;background:transparent">${t.svg.replace("<svg ", `<svg width="${t.size}" height="${t.size}" `)}</body></html>`
  )
  await page.screenshot({ path: path.join(root, "public", t.file), omitBackground: true })
  console.log("wrote", t.file)
}
await browser.close()
