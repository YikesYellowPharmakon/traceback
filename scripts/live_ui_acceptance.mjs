/**
 * Staged live acceptance against a workbench already started by scripts/live_local.py.
 * Each stage stops at a human decision: prepare prints the exact payloads and sends nothing;
 * dispatch approves only the digests given on the command line and executes each plan once;
 * contact needs the reviewed URL and domain; export needs the draft digest. Nothing is retried.
 */
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(path.join(root, 'frontend/package.json'))
const { chromium, expect } = require('@playwright/test')
const BASE = 'http://127.0.0.1:8000'
const WRITE = { 'X-Traceback-Client': 'local-ui' }

const [stage, ...rest] = process.argv.slice(2)
const options = { clip: [] }
for (let i = 0; i < rest.length; i += 2) {
  const name = rest[i]?.replace(/^--/, '')
  if (!rest[i]?.startsWith('--') || rest[i + 1] === undefined) throw new Error('Options are --name value pairs')
  if (name === 'clip') options.clip.push(rest[i + 1])
  else options[name] = rest[i + 1]
}
function need(name) {
  if (!options[name]) throw new Error(`--${name} is required for ${stage}`)
  return options[name]
}
const directory = path.resolve(need('directory'))
const out = path.join(directory, 'acceptance')
const statePath = path.join(out, 'state.json')
const shortHash = value => `${value.slice(0, 12)}…`

async function readJson(file, fallback) {
  try { return JSON.parse(await readFile(file, 'utf8')) } catch (problem) {
    if (problem.code === 'ENOENT' && fallback !== undefined) return fallback
    throw problem
  }
}
const saveJson = (file, value) => writeFile(file, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })

await mkdir(out, { recursive: true, mode: 0o700 })
const state = await readJson(statePath, {})
const record = { stage, started_at: new Date().toISOString(), provider_calls: 0, external_requests: [], page_errors: [], console_errors: [] }
const browser = await chromium.launch()
const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1440, height: 900 } })
const page = await context.newPage()
page.on('request', request => { if (new URL(request.url()).origin !== BASE) record.external_requests.push(new URL(request.url()).origin) })
page.on('pageerror', error => record.page_errors.push(error.name))
page.on('console', message => { if (message.type() === 'error') record.console_errors.push(message.text().slice(0, 200)) })
const shot = name => page.screenshot({ path: path.join(out, `${stage}-${name}.png`), fullPage: true })
const api = async suffix => (await page.request.get(`${BASE}${suffix}`)).json()

async function unlock() {
  // The token goes from the private file into the local form; it is never logged or stored elsewhere.
  const token = (await readFile(path.join(directory, 'local-access.key'), 'utf8')).trim()
  await page.goto(`${BASE}/`)
  await page.getByLabel('Local access token').fill(token)
  await Promise.all([page.waitForURL(`${BASE}/`), page.getByRole('button', { name: 'Unlock Traceback' }).click()])
}

async function useGoal() {
  await page.getByRole('link', { name: 'Goal', exact: true }).click()
  const card = page.getByRole('article').filter({ hasText: state.company })
  await expect(card).toHaveCount(1)
  await card.getByRole('button', { name: 'Use', exact: true }).click()
  await expect(card).toContainText('In use')
}

async function openStep(step) {
  await page.getByRole('link', { name: 'Follow-up', exact: true }).click()
  await page.getByRole('tab', { name: new RegExp(`^${step}`) }).click()
}

const stages = {
  async prepare() {
    assert.equal(state.goal_id, undefined, 'This workbench already holds an acceptance case')
    const company = need('company')
    const evidence = path.resolve(need('evidence'))
    assert.ok(options.clip.length >= 2, 'Give at least two --clip file:start-end values')
    const capabilities = await api('/api/capabilities')
    assert.equal(capabilities.cloud_enabled, true)
    await page.getByRole('link', { name: 'Goal', exact: true }).click()
    await page.getByLabel('Company', { exact: true }).fill(company)
    await page.getByLabel('Account reference').fill('synthetic-account')
    await page.getByLabel('Allow manually selected files').check()
    const saved = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/goals')
    await page.getByRole('button', { name: 'Save goal locally' }).click()
    const goal = await (await saved).json()
    Object.assign(state, { company, goal_id: goal.id })
    await useGoal()
    await page.getByRole('link', { name: 'Evidence', exact: true }).click()
    for (const clip of options.clip) {
      const [, file, start, end] = /^(.+):(\d+)-(\d+)$/.exec(clip)
      await page.getByLabel('Synthetic .eml or .txt').setInputFiles(path.join(evidence, file))
      await page.getByRole('button', { name: 'Import to local API' }).click()
      await expect(page.locator('.import-form [role=status]')).toContainText('Imported. A new evidence record was created.')
      await page.getByLabel('From line').fill(start)
      await page.getByLabel('To line').fill(end)
      await page.getByRole('button', { name: 'Add range to analysis' }).click()
      await expect(page.locator('.range-box [role=status]')).toContainText('Range added')
    }
    await shot('evidence')
    await page.getByRole('link', { name: 'Outbound', exact: true }).click()
    const previews = {}
    for (const [key, button] of [['analysis', 'Create analysis preview'], ['search', 'Create search preview']]) {
      const created = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/outbound'))
      await page.getByRole('button', { name: button }).click()
      const plan = await (await created).json()
      await expect(page.locator('.plan-detail')).toContainText(plan.payload_sha256)
      assert.equal(plan.status, 'pending')
      for (const leak of ['synthetic-account', 'example.test', ...options.clip.map(clip => clip.split(':')[0])]) {
        assert.equal(plan.payload_json.includes(leak), false, `payload contains ${leak}`)
      }
      previews[key] = { id: plan.id, provider: plan.provider, endpoint: plan.endpoint, payload_sha256: plan.payload_sha256,
        authorization_version: plan.authorization_version, warning: plan.warning, payload: JSON.parse(plan.payload_json) }
      await shot(`preview-${key}`)
    }
    state.plans = Object.fromEntries(Object.entries(previews).map(([key, plan]) => [key, { id: plan.id, payload_sha256: plan.payload_sha256 }]))
    await saveJson(path.join(out, 'previews.json'), previews)
    record.result = { goal_id: goal.id, plans: state.plans, capabilities }
  },

  async dispatch() {
    const digests = { analysis: need('analysis-sha256'), search: need('search-sha256') }
    await useGoal()
    await page.getByRole('link', { name: 'Outbound', exact: true }).click()
    for (const key of ['analysis', 'search']) {
      const plan = state.plans[key]
      assert.equal(digests[key], plan.payload_sha256, `${key} digest differs from the reviewed preview`)
      await page.locator('.plan-list article').filter({ hasText: shortHash(plan.payload_sha256) }).getByRole('button', { name: 'Select' }).click()
      await expect(page.locator('.plan-detail')).toContainText(plan.payload_sha256)
      await page.getByRole('button', { name: 'Approve one dispatch' }).click()
      await expect(page.locator('.plan-detail [role=status]')).toContainText('Approved on the server')
    }
    await shot('approved')
    state.receipts = {}
    for (const key of ['analysis', 'search']) {
      const plan = state.plans[key]
      const suffix = `/api/goals/${state.goal_id}/outbound/${plan.id}`
      const current = (await api(suffix)).plan
      assert.equal(current.status, 'approved')
      assert.equal(current.payload_sha256, plan.payload_sha256)
      // The single dispatch. A lost or failed answer is recorded as such; the consumed plan is never re-sent.
      record.provider_calls++
      let receipt
      try {
        const response = await page.request.post(`${BASE}${suffix}/execute`, { headers: WRITE, timeout: 180000 })
        receipt = response.ok() ? await response.json() : { http_status: response.status(), ...(await api(suffix)) }
      } catch {
        receipt = { uncertain: true, ...(await api(suffix)) }
      }
      await saveJson(path.join(out, `receipt-${key}.json`), receipt)
      state.receipts[key] = { http_status: receipt.http_status ?? 200, uncertain: receipt.uncertain ?? false, status: receipt.plan.status,
        outcome: receipt.plan.outcome, error_code: receipt.plan.error_code, started_at: receipt.plan.dispatch_started_at,
        completed_at: receipt.plan.completed_at, usage: receipt.result?.usage ?? null }
      await saveJson(statePath, state)
    }
    await page.reload()
    await useGoal()
    await page.getByRole('link', { name: 'Outbound', exact: true }).click()
    await expect(page.locator('.audit')).toContainText('#')
    await shot('audit')
    record.result = { receipts: state.receipts, audit: (await api(`/api/goals/${state.goal_id}/outbound/audit`)).map(({ event, plan_id, error_code }) => ({ event, plan_id, error_code })) }
    if (state.receipts.analysis.outcome !== 'succeeded') return
    await openStep('Compare evidence')
    await page.getByLabel('Succeeded analysis').selectOption(state.plans.analysis.id)
    await expect(page.locator('.citation-card')).toHaveCount(options.clip.length || 2)
    await expect(page.locator('.review-stack')).toContainText('Live validation is not recorded.')
    await page.getByRole('checkbox', { name: 'I confirm these records concern the same account' }).check()
    await page.getByRole('checkbox', { name: 'I confirm the later event followed the commitment taking effect' }).check()
    const created = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/checks'))
    await page.getByRole('button', { name: 'Create comparison' }).click()
    const response = await created
    const check = await response.json()
    state.check = response.ok()
      ? { id: check.id, status: check.status, reason: check.reason, model_id: check.model_id, rule_version: check.rule_version,
        candidates: check.candidates.items.map(({ ref, category, commitment, quotes }) => ({ ref, category, commitment, quotes })) }
      : { http_status: response.status(), detail: check.detail }
    record.result.check = state.check
    await page.getByText('How this was checked', { exact: true }).click().catch(() => {})
    await shot('comparison')
  },

  async contact() {
    const url = need('contact-url')
    const domain = need('official-domain')
    assert.equal(state.check?.status, 'possible_conflict', 'A draft needs a possible_conflict comparison')
    assert.equal(state.receipts.search.outcome, 'succeeded')
    await useGoal()
    await openStep('Review contact')
    await page.getByLabel('Search result').selectOption(state.plans.search.id)
    await page.locator('.candidate').filter({ has: page.getByText(url, { exact: true }) }).getByRole('button', { name: 'Use this URL' }).click()
    await page.getByLabel('Official domain', { exact: true }).fill(domain)
    await page.getByRole('checkbox', { name: 'I confirm this is the official contact I reviewed' }).check()
    await page.getByRole('button', { name: 'Save reviewed contact' }).click()
    await expect(page.locator('.review-stack').getByRole('status').filter({ hasText: 'Contact saved' })).toBeVisible()
    await shot('contact')
    const created = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/drafts'))
    await page.getByRole('tab', { name: /^Compare evidence/ }).click()
    await page.getByRole('button', { name: 'Create draft', exact: true }).click()
    const draft = await (await created).json()
    await expect(page.getByLabel('Draft body')).toHaveValue(draft.body)
    state.draft = { id: draft.id, status: draft.status, recipient_url: draft.recipient_url, content_sha256: draft.content_sha256 }
    await saveJson(path.join(out, 'draft.json'), draft)
    await shot('draft')
    record.result = { contact: { url, official_domain: domain }, draft: state.draft }
  },

  async export() {
    assert.equal(need('draft-sha256'), state.draft.content_sha256, 'Draft digest differs from the reviewed draft')
    const suffix = `/api/goals/${state.goal_id}/drafts/${state.draft.id}`
    const draft = await api(suffix)
    assert.equal(draft.content_sha256, state.draft.content_sha256)
    await useGoal()
    await openStep('Review draft')
    await page.locator('#case-draft article').filter({ hasText: shortHash(draft.content_sha256) }).getByRole('button', { name: 'Select' }).click()
    await expect(page.getByLabel('Draft body')).toHaveValue(draft.body)
    await page.getByRole('button', { name: 'Approve draft' }).click()
    await expect(page.getByRole('button', { name: 'Export text' })).toBeEnabled()
    const downloading = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Export text' }).click()
    const download = await downloading
    const exported = path.join(out, download.suggestedFilename())
    await download.saveAs(exported)
    assert.equal(await readFile(exported, 'utf8'), draft.body)
    state.draft.status = (await api(suffix)).status
    assert.equal(state.draft.status, 'exported')
    await shot('exported')
    await page.setViewportSize({ width: 390, height: 844 })
    const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
    await shot('exported-phone')
    record.result = { draft: state.draft, exported_file: path.basename(exported), exported_matches_body: true, phone_fits: fits, sent: false }
  },
}

let failure = null
try {
  if (!Object.hasOwn(stages, stage)) throw new Error('Stage must be prepare, dispatch, contact or export')
  await unlock()
  await stages[stage]()
  await page.goto(`${BASE}/local/unlock`)
  await page.getByRole('button', { name: 'Lock this browser' }).click()
} catch (problem) {
  failure = problem
  record.failed = String(problem.message ?? problem).split('\n')[0].slice(0, 300)
  await shot('failure').catch(() => {})
} finally {
  await browser.close()
  record.finished_at = new Date().toISOString()
  await saveJson(statePath, state)
  const log = await readJson(path.join(out, 'stages.json'), [])
  await saveJson(path.join(out, 'stages.json'), [...log, record])
  console.log(JSON.stringify(record, null, 2))
}
if (failure) process.exitCode = 1
