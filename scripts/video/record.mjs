/**
 * Record the demo video against a running Traceback (live model calls, no token gate), e.g. the OpenShell
 * sandbox started with deploy/openshell/run-agent.sh. Cards are rendered from real data: OpenShell logs read at
 * recording time and the committed held-out evaluation report. Writes video.webm and marks.json to OUT.
 *   node scripts/video/record.mjs <out dir> <durations.json> [company]
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, renameSync, writeFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const require = createRequire(path.join(root, 'frontend/package.json'))
const { chromium } = require('@playwright/test')
const [out, durationsPath, company = 'Nebius'] = process.argv.slice(2)
const BASE = process.env.BASE ?? 'http://127.0.0.1:8000'
const durations = JSON.parse(readFileSync(durationsPath, 'utf8'))
const evalReport = JSON.parse(readFileSync(path.join(root, 'docs/evaluation/agent-eval-holdout2.json'), 'utf8'))
const W = 1440, H = 900

const browser = await chromium.launch()
const context = await browser.newContext({ viewport: { width: W, height: H }, recordVideo: { dir: out, size: { width: W, height: H } } })
const page = await context.newPage()
const t0 = Date.now()
const marks = []
let sceneStart = 0
const sleep = ms => new Promise(r => setTimeout(r, ms))
async function scene(id, action, { speedup = false } = {}) {
  sceneStart = Date.now()
  marks.push({ id, start: (sceneStart - t0) / 1000, speedup })
  await action()
  if (!speedup) {
    const remaining = (durations[id] + 0.9) * 1000 - (Date.now() - sceneStart)
    if (remaining > 0) await sleep(remaining)
  }
}

const card = (body, accent = '#0a72de') => `<!doctype html><html><body style="margin:0;height:100vh;display:grid;place-items:center;
  background:#f2f2f7;font-family:-apple-system,'SF Pro Display',Helvetica,sans-serif;color:#1c1c1e">
  <div style="max-width:1100px;padding:56px 64px;border-radius:28px;background:#fff;box-shadow:0 10px 40px #0000001a;
  border-top:6px solid ${accent}">${body}</div></body></html>`
const esc = s => s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))

try {
  await scene('title', () => page.setContent(card(`<div style="font-size:64px;font-weight:800;letter-spacing:-.02em">Traceback</div>
    <div style="font-size:30px;margin-top:12px;color:#3a3a3c">Your privacy agent keeps watching. You approve what leaves.</div>
    <div style="font-size:19px;margin-top:28px;color:#636366">Built with NVIDIA Nemotron on Nebius Token Factory · sandboxed with NVIDIA OpenShell</div>`)))
  await scene('problem', () => page.setContent(card(`<div style="font-size:20px;color:#636366;font-weight:600">The problem</div>
    <div style="font-size:34px;line-height:1.4;margin-top:16px">“Marketing emails for this account will stop from today.”</div>
    <div style="font-size:34px;line-height:1.4;margin-top:18px;color:#c4261d">Three weeks later: “Weekend sale: 30% off everything.”</div>
    <div style="font-size:22px;margin-top:26px;color:#636366">Nobody notices, because nobody is keeping track.</div>`, '#c4261d')))
  await scene('start', async () => {
    await page.goto(`${BASE}/#today`)
    await page.getByLabel('Company').waitFor()
    await sleep(1500)
    await page.getByLabel('Company').pressSequentially(company, { delay: 90 })
    await sleep(600)
    await page.getByRole('button', { name: 'Start the agent' }).click()
    await page.getByText('Agent permission granted').first().waitFor()
  })
  await scene('permission', async () => {
    await page.goto(`${BASE}/#agent`)
    await page.getByText('calls used today', { exact: false }).waitFor()
  })
  const badge = () => page.evaluate(() => {
    const el = document.createElement('div')
    el.textContent = 'Waiting time sped up in editing · live calls'
    el.style.cssText = 'position:fixed;right:24px;bottom:24px;z-index:9999;padding:10px 16px;border-radius:12px;background:#000000b3;color:#fff;font:600 18px -apple-system,Helvetica'
    document.body.appendChild(el)
  })
  await scene('working', async () => {
    await page.goto(`${BASE}/#today`)
    await badge()
    await page.getByRole('button', { name: 'This is their official page' }).waitFor({ timeout: 180000 })
    await sleep(1500)
    await page.mouse.wheel(0, 900)
    await sleep(2500)
    await page.mouse.wheel(0, -900)
    await sleep(800)
    await page.evaluate(() => document.querySelectorAll('div').forEach(el => {
      if (el.textContent === 'Waiting time sped up in editing · live calls') el.remove()
    }))  // A same-hash navigation would not reload the page, so remove the badge explicitly.
  }, { speedup: true })
  await scene('contact', async () => {
    await page.getByRole('button', { name: 'This is their official page' }).scrollIntoViewIfNeeded()
    await sleep(2500)
    await page.getByRole('button', { name: 'This is their official page' }).click()
    await page.getByRole('button', { name: 'Review draft' }).waitFor({ timeout: 90000 })
  })
  await scene('draft', async () => {
    await page.getByRole('button', { name: 'Review draft' }).click()
    await page.getByRole('button', { name: 'Approve and export' }).waitFor()
    await sleep(4500)
    const download = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Approve and export' }).click()
    await download
    await sleep(1500)
    await page.keyboard.press('Escape')
  })
  await scene('case', async () => {
    await page.goto(`${BASE}/#case`)
    await page.getByText('Their promise').waitFor()
    await sleep(3200)
    await page.goto(`${BASE}/#memory`)
  })
  await scene('ledger', async () => {
    await page.goto(`${BASE}/#outbound`)
    await page.getByRole('button', { name: 'Select', exact: true }).first().click()
  })
  await scene('openshell', async () => {
    const logs = execFileSync('openshell', ['logs', 'traceback-agent'], { encoding: 'utf8' }).split('\n')
      .filter(line => /HTTP:POST .*ALLOWED|DENIED/.test(line)).map(line => line.replace(/^\[[0-9.]+\] \[sandbox\] \[OCSF \] \[ocsf\] /, ''))
    const allowed = logs.filter(l => l.includes('ALLOWED')).slice(-4), denied = logs.filter(l => l.includes('DENIED')).slice(-2)
    await page.setContent(card(`<div style="font-size:20px;color:#636366;font-weight:600">NVIDIA OpenShell sandbox · live audit log</div>
      <div style="font-size:24px;margin:14px 0 20px">Two kinds of request may leave. Keys stay outside the sandbox.</div>
      <pre style="margin:0;padding:22px;border-radius:14px;background:#1c1c1e;color:#e5e5ea;font:15px/1.6 'SF Mono',Menlo,monospace;white-space:pre-wrap">${
        allowed.map(l => `<span style="color:#30d158">${esc(l)}</span>`).join('\n')}\n${
        denied.map(l => `<span style="color:#ff6961">${esc(l)}</span>`).join('\n')}</pre>`, '#76b900'))
  })
  await scene('eval', () => {
    const m = evalReport.metrics, row = (name, x) => `<tr><td style="padding:10px 18px">${name}</td><td style="padding:10px 18px;text-align:right">${x.accuracy.numerator}/${x.accuracy.denominator}</td><td style="padding:10px 18px;text-align:right">${x.conflict_precision.numerator}/${x.conflict_precision.denominator}</td></tr>`
    return page.setContent(card(`<div style="font-size:20px;color:#636366;font-weight:600">Sealed held-out evaluation · 20 synthetic cases · run once</div>
      <table style="margin-top:22px;font-size:26px;border-collapse:collapse">
      <tr style="color:#636366;font-size:18px"><td style="padding:6px 18px"></td><td style="padding:6px 18px">Accuracy</td><td style="padding:6px 18px">Conflict precision</td></tr>
      ${row('<b>Traceback</b> (Nemotron + verified quotes + rules)', m.system)}${row('Single Nemotron call', m.llm_only)}${row('Keyword rules', m.keyword)}</table>
      <div style="font-size:19px;margin-top:20px;color:#636366">About $0.001 per decision · method and failures in docs/evaluation/AGENT_EVAL.md</div>`))
  })
  await scene('end', () => page.setContent(card(`<div style="font-size:56px;font-weight:800">Traceback</div>
    <div style="font-size:26px;margin-top:12px;color:#3a3a3c">Built with NVIDIA Nemotron on Nebius · sandboxed with NVIDIA OpenShell</div>
    <div style="font-size:20px;margin-top:22px;color:#636366">Open source · MIT</div>`)))
} finally {
  marks.push({ id: 'stop', start: (Date.now() - t0) / 1000 })
  await context.close()
  await browser.close()
  const video = readdirSync(out).find(name => name.endsWith('.webm') && name !== 'video.webm')
  if (video) renameSync(path.join(out, video), path.join(out, 'video.webm'))
  writeFileSync(path.join(out, 'marks.json'), JSON.stringify(marks, null, 1))
  console.log(JSON.stringify(marks.map(m => [m.id, m.start.toFixed(1)])))
}
