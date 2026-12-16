// Render the same paper bird used in the app. Maskable icons keep a wider safe area.
import { chromium } from "@playwright/test"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../public")
const source = (await readFile(path.join(root, "ave.png"))).toString("base64")
const targets = [
  ["icon-192.png", 192, 80],
  ["icon-512.png", 512, 80],
  ["icon-maskable-512.png", 512, 70],
  ["apple-touch-icon.png", 180, 78]
]
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", args: ["--no-sandbox"]
})
try {
  const page = await browser.newPage()
  for (const [file, size, width] of targets) {
    await page.setViewportSize({ width: size, height: size })
    await page.setContent(
      `<!doctype html><body style="margin:0;display:grid;place-items:center;height:100vh;background:#FDF9F3">
      <img width="${Math.round(size * width / 100)}" alt="" src="data:image/png;base64,${source}">`
    )
    await page.locator("img").evaluate(el => el.decode())
    await page.screenshot({ path: path.join(root, file) })
  }
} finally {
  await browser.close()
}
