/** Exercise the production bundle served by FastAPI, including its real CSP. */
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { recordRehearsal } from './record_rehearsal.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(path.join(root, 'frontend/package.json'))
const { chromium, expect } = require('@playwright/test')
const data = await mkdtemp(path.join(tmpdir(), 'traceback-static-smoke-'))
const recording = process.argv.includes('--record-rehearsal')
const reviewMode = recording || process.argv.includes('--review')
let workbench
if (reviewMode) {
  const seeded = spawnSync(path.join(root, '.venv/bin/python'), ['scripts/synthetic_workbench.py', '--directory', path.join(data, 'workbench')], {
    cwd: root, env: { PATH: process.env.PATH, PYTHONDONTWRITEBYTECODE: '1' }, encoding: 'utf8', timeout: 30000,
  })
  if (seeded.status !== 0) {
    await rm(data, { recursive: true, force: true })
    throw new Error('Synthetic workbench setup failed')
  }
  workbench = JSON.parse(seeded.stdout)
}
const accessToken = randomBytes(32).toString('hex')
const tokenFile = path.join(data, 'synthetic-access.key')
await writeFile(tokenFile, accessToken, { mode: 0o600 })
const server = spawn(path.join(root, '.venv/bin/python'), ['-m', 'uvicorn',
  'app.main:app', '--app-dir', 'backend', '--host', '127.0.0.1', '--port', '8000', '--no-access-log',
], {
  cwd: root,
  env: { PATH: process.env.PATH, TMPDIR: data, PYTHONDONTWRITEBYTECODE: '1',
    TRACEBACK_DB_PATH: workbench?.database ?? path.join(data, 'synthetic.sqlite'), TRACEBACK_STATIC_DIR: path.join(root, 'frontend/dist'),
    TRACEBACK_LOCAL_TOKEN_FILE: tokenFile,
    TRACEBACK_TRANSPORT: 'direct', TRACEBACK_CLOUD_ENABLED: '0', TRACEBACK_PREVIEW: '0' },
  stdio: ['ignore', 'ignore', 'pipe'],
})
let browser
try {
  // Wait for this child to bind; never attach to an unrelated service already using port 8000.
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error('Synthetic static server did not start')), 15000)
    const onExit = () => finish(new Error('Synthetic static server exited before binding'))
    const onError = () => finish(new Error('Synthetic static server could not launch'))
    let output = ''
    const onData = chunk => {
      output = (output + chunk.toString()).slice(-4096)
      if (output.includes('Uvicorn running on http://127.0.0.1:8000')) finish()
    }
    function finish(error) {
      clearTimeout(timer)
      server.off('exit', onExit)
      server.off('error', onError)
      server.stderr.off('data', onData)
      error ? reject(error) : resolve()
    }
    server.on('exit', onExit)
    server.on('error', onError)
    server.stderr.on('data', onData)
  })
  browser = await chromium.launch()
  const page = await browser.newPage()
  let external = 0
  const errors = []
  page.on('request', request => {
    if (new URL(request.url()).origin !== 'http://127.0.0.1:8000') external++
  })
  page.on('pageerror', error => errors.push(error.name))
  await page.goto('http://127.0.0.1:8000/')
  await expect(page.getByRole('heading', { name: 'Unlock Traceback' })).toBeVisible()
  assert.equal((await page.request.get('http://127.0.0.1:8000/api/goals')).status(), 401)
  await page.getByLabel('Local access token').fill(accessToken)
  await Promise.all([
    page.waitForURL('http://127.0.0.1:8000/'),
    page.getByRole('button', { name: 'Unlock Traceback' }).click(),
  ])
  await expect(page.locator('h1.hero')).toBeVisible()
  const notices = await page.request.get('http://127.0.0.1:8000/third-party-notices.txt')
  assert.equal(notices.status(), 200)
  assert.match(notices.headers()['content-type'], /^text\/plain/)
  assert.match(await notices.text(), /Traceback browser distribution — third-party notices/)
  const response = await page.reload()
  assert.match(response.headers()['content-security-policy'], /connect-src 'self'/)
  await expect(page.locator('h1.hero')).toBeVisible()
  await page.getByRole('link', { name: 'Switch who you watch' }).click()
  await expect(page.getByRole('heading', { name: 'Who you watch' })).toBeVisible()
  await page.getByLabel('Company', { exact: true }).fill('Synthetic Static Bundle Shop')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('Saved')
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Synthetic Static Bundle Shop' })).toBeVisible()
  if (reviewMode) {
    const conflict = workbench.scenarios.find(row => row.scenario === 'conflict')
    await page.getByRole('article').filter({ hasText: 'Synthetic Conflict Shop' }).getByRole('button', { name: 'Use', exact: true }).click()
    await page.goto('http://127.0.0.1:8000/#follow-up')
    const review = page.locator('.review-stack')
    // The seeded goal already has comparisons, so the form starts folded.
    await page.getByRole('button', { name: 'New comparison', exact: true }).click()
    await page.getByLabel('Succeeded analysis').selectOption(conflict.plan_id)
    await expect(review.getByText('Offline fixed response. Not live NVIDIA analysis.').first()).toBeVisible()
    const account = page.getByRole('checkbox', { name: 'I confirm these records concern the same account' })
    const chronology = page.getByRole('checkbox', { name: 'I confirm the later event followed the commitment taking effect' })
    await expect(account).not.toBeChecked()
    await expect(chronology).not.toBeChecked()
    await account.check()
    await chronology.check()
    await page.getByRole('button', { name: 'Create comparison' }).click()
    await page.getByText('How this was checked', { exact: true }).click()
    await expect(review.getByText('A candidate inconsistency that needs review')).toBeVisible()
    await page.getByRole('tab', { name: /^Review contact/ }).click()
    await page.getByLabel('Search result').selectOption(conflict.search_plan_id)
    await page.getByRole('button', { name: 'Use this URL' }).click()
    await page.getByLabel('Official domain', { exact: true }).fill('example.test')
    const official = page.getByRole('checkbox', { name: 'I confirm this is the official contact I reviewed' })
    await expect(official).not.toBeChecked()
    await official.check()
    await page.getByRole('button', { name: 'Save reviewed contact' }).click()
    await expect(review.getByRole('status').filter({ hasText: 'Contact saved' })).toBeVisible()
    const created = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/drafts'))
    await page.getByRole('tab', { name: /^Compare evidence/ }).click()
    await page.getByRole('button', { name: 'Create draft', exact: true }).click()
    const draft = await (await created).json()
    assert.equal(draft.status, 'draft')
    assert.equal(draft.recipient_url, 'https://example.test/privacy')
    await expect(page.getByLabel('Draft body')).toHaveValue(draft.body)
    await page.getByRole('button', { name: 'Approve draft' }).click()
    await expect(page.getByRole('button', { name: 'Export text' })).toBeEnabled()
    const downloadEvent = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Export text' }).click()
    const download = await downloadEvent
    assert.equal(download.suggestedFilename(), `follow-up-${draft.id}.txt`)
    assert.equal(await readFile(await download.path(), 'utf8'), draft.body)
    const saved = await (await page.request.get(`http://127.0.0.1:8000/api/goals/${conflict.goal_id}/drafts/${draft.id}`)).json()
    assert.equal(saved.status, 'exported')
    await page.reload()
    await page.getByRole('tab', { name: /^Review draft/ }).click()
    await expect(review.getByRole('article').filter({ hasText: 'Exported' })).toHaveCount(2)
    assert.equal((await (await page.request.get('http://127.0.0.1:8000/api/capabilities')).json()).cloud_enabled, false)
    assert.equal(workbench.real_provider_calls, 0)
    await page.setViewportSize({ width: 390, height: 844 })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
    await page.getByText('Download & case tools', { exact: true }).click()
    const archiveButton = page.getByRole('button', { name: 'Download case ZIP' })
    await expect(archiveButton).toBeDisabled()
    await page.getByRole('checkbox', { name: 'I understand this download includes original files and is not encrypted' }).check()
    const archiveEvent = page.waitForEvent('download')
    await archiveButton.click()
    const archiveDownload = await archiveEvent
    assert.equal(archiveDownload.suggestedFilename(), `traceback-case-${conflict.goal_id}.zip`)
    const inspection = spawnSync(path.join(root, '.venv/bin/python'), ['-c', `
import hashlib, json, sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as archive:
    manifest = json.loads(archive.read('manifest.json'))
    metadata = json.loads(archive.read('metadata.json'))
    assert all(len(archive.read(m['path'])) == m['bytes'] and hashlib.sha256(archive.read(m['path'])).hexdigest() == m['sha256'] for m in manifest['members'])
    print(json.dumps({'goal_id': manifest['goal_id'], 'metadata_goal_id': metadata['goal']['id'], 'evidence_count': len(metadata['evidence'])}))
`, await archiveDownload.path()], { encoding: 'utf8', timeout: 10000, env: { PATH: process.env.PATH } })
    assert.equal(inspection.status, 0)
    assert.deepEqual(JSON.parse(inspection.stdout), { goal_id: conflict.goal_id, metadata_goal_id: conflict.goal_id, evidence_count: 2 })
  }
  assert.equal(await page.evaluate(() => document.cookie.includes('traceback_local_session')), false)
  if (recording) {
    const artifact = await recordRehearsal({ browser, storageState: await page.context().storageState(), workbench, root, expect })
    console.log(JSON.stringify({ synthetic_rehearsal: artifact }))
  }
  await page.goto('http://127.0.0.1:8000/local/unlock')
  await page.getByRole('button', { name: 'Lock this browser' }).click()
  await expect(page.getByRole('heading', { name: 'Unlock Traceback' })).toBeVisible()
  assert.equal((await page.request.get('http://127.0.0.1:8000/api/goals')).status(), 401)
  assert.equal(external, 0)
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ static_ui_smoke_passed: true, review_workflow_passed: reviewMode ? true : null, archive_and_phone_passed: reviewMode ? true : null, unlock_and_lock_passed: true, goal_persisted: true, external_requests: external, page_errors: errors.length }))
} finally {
  await browser?.close()
  if (server.pid !== undefined && server.exitCode === null && server.signalCode === null) {
    await new Promise(resolve => {
      const timer = setTimeout(() => server.kill('SIGKILL'), 3000)
      server.once('exit', () => { clearTimeout(timer); resolve() })
      server.kill('SIGTERM')
    })
  }
  await rm(data, { recursive: true, force: true })
}
