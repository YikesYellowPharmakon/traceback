/** Explicit offline recording, called only by the isolated synthetic smoke runner. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

export async function recordRehearsal({ browser, storageState, workbench, root, expect }) {
  const origin = 'http://127.0.0.1:8000'
  // Test runners clear test-results on startup; keep user-reviewable media separately.
  const parent = path.join(root, 'data/rehearsals')
  await mkdir(parent, { recursive: true })
  const directory = await mkdtemp(path.join(parent, 'synthetic-rehearsal-'))
  const context = await browser.newContext({
    storageState, viewport: { width: 1440, height: 960 },
    recordVideo: { dir: directory, size: { width: 1440, height: 960 } },
  })
  let external = 0
  let dispatches = 0
  let errors = 0
  const scenes = []
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) { external++; return route.abort() }
    if (url.pathname.endsWith('/execute')) { dispatches++; return route.abort() }
    return route.continue()
  })
  await context.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      const marker = document.createElement('div')
      marker.id = 'rehearsal-marker'
      marker.textContent = 'SYNTHETIC RECORDS · FIXED PROVIDER RESPONSES · NOT LIVE INFERENCE'
      marker.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:2147483647;padding:12px;background:#173e35;color:white;font:600 16px system-ui;text-align:center;pointer-events:none'
      const caption = document.createElement('div')
      caption.id = 'rehearsal-caption'
      caption.style.cssText = 'position:fixed;bottom:0;left:0;right:0;z-index:2147483647;padding:16px;background:#173e35;color:white;font:20px system-ui;text-align:center;pointer-events:none'
      caption.textContent = 'Traceback — offline workflow rehearsal'
      document.body.append(marker, caption)
    })
  })
  const page = await context.newPage()
  page.on('pageerror', () => { errors++ })
  const video = page.video()
  async function scene(name, caption, target) {
    if (target) await target.evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' }))
    await page.locator('#rehearsal-caption').evaluate((element, text) => { element.textContent = text }, caption)
    await expect(page.locator('#rehearsal-marker')).toBeVisible()
    // Deliberate reading time for the recording, after readiness assertions.
    await page.waitForTimeout(4000)
    const file = `${String(scenes.length + 1).padStart(2, '0')}-${name}.png`
    await page.screenshot({ path: path.join(directory, file) })
    scenes.push({ name, caption, screenshot: file })
  }
  async function selectGoal(company) {
    await page.goto(`${origin}/#goal`)
    await page.getByRole('article').filter({ hasText: company }).getByRole('button', { name: 'Use', exact: true }).click()
    await page.goto(`${origin}/#follow-up`)
    await expect(page.locator('.bench-goal')).toContainText(company)
  }
  try {
    const conflict = workbench.scenarios.find(row => row.scenario === 'conflict')
    await selectGoal('Synthetic Conflict Shop')
    const capabilities = await (await page.request.get(`${origin}/api/capabilities`)).json()
    assert.equal(capabilities.cloud_enabled, false)
    assert.equal(workbench.real_provider_calls, 0)
    const detail = page.locator('.review-stack section.panel').filter({ has: page.getByRole('heading', { name: 'Selected comparison', exact: true }) })
    await expect(detail.locator('.key-excerpt')).toHaveCount(2)
    await scene('commitment', 'Saved synthetic evidence: the company said marketing would stop.', detail.locator('.key-excerpt').first())
    await scene('later-event', 'The later message promotes weekend offers. These are fixed synthetic records.', detail.locator('.key-excerpt').last())
    await page.getByLabel('Succeeded analysis').selectOption(conflict.plan_id)
    const account = page.getByRole('checkbox', { name: 'I confirm these records concern the same account' })
    const chronology = page.getByRole('checkbox', { name: 'I confirm the later event followed the commitment taking effect' })
    await expect(account).not.toBeChecked()
    await expect(chronology).not.toBeChecked()
    await account.check()
    await chronology.check()
    await page.getByRole('button', { name: 'Create comparison', exact: true }).click()
    await expect(detail).toContainText('Possible conflict')
    await scene('possible-conflict', 'Rechecking the fixed receipt returns the saved possible conflict. This is not a legal ruling.', detail.locator('.finding-head'))
    for (const [company, label, name, caption] of [
      ['Synthetic Service Shop', 'No conflict observed', 'service', 'Saved service-message example: a receipt should remain a service notification.'],
      ['Synthetic Unknown Shop', 'Cannot check', 'unknown', 'Saved ambiguous example: uncertainty remains visible.'],
    ]) {
      await selectGoal(company)
      await page.locator('.review-stack').getByRole('article').filter({ hasText: label }).first().getByRole('button', { name: 'Select', exact: true }).click()
      await expect(detail).toContainText(label)
      await scene(name, caption, detail.locator('.finding-head'))
    }
    await selectGoal('Synthetic Conflict Shop')
    await page.locator('.review-stack').getByRole('article').filter({ hasText: 'Possible conflict' }).first().getByRole('button', { name: 'Select', exact: true }).click()
    await page.getByLabel('Search result').selectOption(conflict.search_plan_id)
    await page.getByRole('button', { name: 'Use this URL' }).click()
    await page.getByLabel('Official domain', { exact: true }).fill('example.test')
    await page.getByRole('checkbox', { name: 'I confirm this is the official contact I reviewed' }).check()
    await page.getByRole('button', { name: 'Save reviewed contact' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Contact saved' })).toBeVisible()
    const created = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/drafts'))
    await page.getByRole('button', { name: 'Create draft', exact: true }).click()
    const draft = await (await created).json()
    assert.equal(draft.status, 'draft')
    await expect(page.getByLabel('Draft body')).toHaveValue(draft.body)
    await scene('draft', 'Create a new draft using a synthetic reviewed contact. Check its text and citations.', page.getByLabel('Draft body'))
    await page.getByRole('button', { name: 'Approve draft' }).click()
    await expect(page.getByRole('button', { name: 'Export text' })).toBeEnabled()
    const downloadEvent = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Export text' }).click()
    const download = await downloadEvent
    assert.equal(await readFile(await download.path(), 'utf8'), draft.body)
    const stored = await (await page.request.get(`${origin}/api/goals/${conflict.goal_id}/drafts/${draft.id}`)).json()
    assert.equal(stored.status, 'exported')
    await scene('exported', 'Approved and exported locally. Nothing was sent. Live NVIDIA validation remains pending.', page.locator('.draft-detail .draft-recipient'))
    assert.equal(external, 0)
    assert.equal(dispatches, 0)
    assert.equal(errors, 0)
  } finally { await context.close() }
  const videoPath = await video.path()
  const videoBytes = await readFile(videoPath)
  assert.ok(videoBytes.length > 1024, 'Recording is empty or truncated; no successful manifest will be written')
  assert.equal(videoBytes.subarray(0, 4).toString('hex'), '1a45dfa3', 'Recording is not an EBML/WebM file')
  const manifest = {
    mode: 'synthetic_fixed_response_rehearsal', ready_for_submission: false,
    audio: 'none', real_provider_calls: 0, execute_requests: dispatches, external_page_requests: external, page_errors: errors,
    video: path.basename(videoPath), bytes: videoBytes.length, sha256: createHash('sha256').update(videoBytes).digest('hex'), scenes,
  }
  await writeFile(path.join(directory, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 })
  return { directory, video: videoPath, ready_for_submission: false }
}
