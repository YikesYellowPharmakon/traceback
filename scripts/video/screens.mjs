/**
 * Capture the README screenshots from one live run against hosted demo mode (fresh workspace, real model calls).
 *   node scripts/video/screens.mjs <out dir> [company]
 * Also writes phone and night-theme views to <out dir>/check/ for visual review; those are not committed.
 */
import { mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const require = createRequire(path.join(root, 'frontend/package.json'))
const { chromium } = require('@playwright/test')
const [out, company = 'Nebius'] = process.argv.slice(2)
const BASE = process.env.BASE ?? 'http://127.0.0.1:8000'
const check = path.join(out, 'check')
mkdirSync(check, { recursive: true })

const browser = await chromium.launch()
const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1.25 })
const page = await context.newPage()
const errors = []
page.on('pageerror', error => errors.push(error.message))
const shot = name => page.screenshot({ path: path.join(out, `${name}.png`) })
const views = async name => {
  for (const [w, h, tag] of [[390, 844, 'phone'], [1440, 900, 'wide']]) {
    for (const theme of ['latte', 'hackerman']) {
      await page.setViewportSize({ width: w, height: h })
      await page.evaluate(t => { document.documentElement.dataset.theme = t }, theme)
      await page.waitForTimeout(400)
      await page.screenshot({ path: path.join(check, `${name}-${tag}-${theme}.png`), fullPage: true })
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)
      if (overflow) errors.push(`${name} overflows at ${w}px`)
    }
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = 'latte' })
  await page.setViewportSize({ width: 1280, height: 800 })
}

try {
  await page.goto(`${BASE}/#today`)
  await page.getByLabel('Company', { exact: true }).waitFor()
  await views('start')
  await page.getByLabel('Company', { exact: true }).fill(company)
  await page.getByRole('button', { name: 'Start watching' }).click()
  const yes = page.getByRole('button', { name: 'Yes, that’s it' })
  await yes.waitFor({ timeout: 240000 })
  await page.waitForTimeout(1500)
  await shot('today')
  await views('today')
  await yes.click()
  const review = page.getByRole('button', { name: 'Review', exact: true })
  await review.waitFor({ timeout: 120000 })
  await review.click()
  await page.getByRole('button', { name: 'Approve and export' }).waitFor()
  await shot('draft')
  await views('draft')
  await page.keyboard.press('Escape')
  for (const [hash, name] of [['case', 'case'], ['agent', 'agent'], ['memory', 'memory']]) {
    await page.goto(`${BASE}/#${hash}`)
    await page.waitForTimeout(1500)
    await shot(name)
    await views(name)
  }
  await page.goto(`${BASE}/#case`)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(800)
  await page.screenshot({ path: path.join(out, 'phone-case.png') })
} finally {
  await browser.close()
  console.log(JSON.stringify({ page_errors: errors }))
}
