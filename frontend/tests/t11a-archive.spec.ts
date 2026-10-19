import { execFileSync } from 'node:child_process'
import { expect, test, type Page, type Route } from '@playwright/test'

async function useGoal(page: Page, company: string, manualImport = false) {
  if (!manualImport) {
    // The goal form always allows manual import now; the "not allowed" case comes from the API.
    const created = await page.request.post('/api/goals', { headers: { 'X-Traceback-Client': 'local-ui' }, data: {
      company, account_ref: 'synthetic', stop_scope: ['Marketing emails'], preserve_scope: ['Order receipts'], allowed_sources: [] } })
    expect(created.status()).toBe(201)
    await page.goto('/#goal')
  } else {
    await page.goto('/#goal')
    await page.getByLabel('Company', { exact: true }).fill(company)
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.getByRole('status')).toContainText('Saved')
  }
  const card = page.getByRole('article').filter({ hasText: company })
  await card.getByRole('button', { name: 'Use', exact: true }).click()
  return card
}

function inspectZip(path: string) {
  return JSON.parse(execFileSync('python3', ['-c', `
import hashlib, json, zipfile, sys
z = zipfile.ZipFile(sys.argv[1])
manifest = json.loads(z.read('manifest.json'))
print(json.dumps({
  'names': z.namelist(),
  'goal_id': manifest['goal_id'],
  'format': manifest['format'],
  'hashes_valid': all(len(z.read(m['path'])) == m['bytes'] and hashlib.sha256(z.read(m['path'])).hexdigest() == m['sha256'] for m in manifest['members']),
  'originals': [z.read(name).decode('utf-8') for name in z.namelist() if name.startswith('evidence/')],
  'evidence': [name for name in z.namelist() if name.startswith('evidence/')],
}))
`, path], { encoding: 'utf8' }))
}

test('empty and imported goals download a real case ZIP from the local API', async ({ page }) => {
  await useGoal(page, 'Empty Archive Shop')
  await page.goto('/#follow-up')
  await page.getByText('Download & case tools', { exact: true }).click()
  await expect(page.getByText('No comparison has been generated for this goal.')).toBeVisible()
  await expect(page.getByText('The ZIP contains original imported files')).toBeVisible()
  const downloadButton = page.getByRole('button', { name: 'Download case ZIP' })
  await expect(downloadButton).toBeDisabled()
  await page.getByRole('checkbox', { name: 'I understand this download includes original files and is not encrypted' }).check()
  const emptyDownload = page.waitForEvent('download')
  await downloadButton.click()
  const emptyFile = await emptyDownload
  const emptyName = emptyFile.suggestedFilename()
  expect(emptyName).toMatch(/^traceback-case-[0-9a-f-]{36}\.zip$/)
  const emptyId = emptyName.slice('traceback-case-'.length, -'.zip'.length)
  const empty = inspectZip(await emptyFile.path())
  expect(empty.names).toEqual(expect.arrayContaining(['README.txt', 'metadata.json', 'manifest.json']))
  expect(empty.evidence).toEqual([])
  expect(empty.format).toBe('traceback-case-archive-1')
  expect(empty.goal_id).toBe(emptyId)
  expect(empty.hashes_valid).toBe(true)
  await expect(page.getByRole('status').filter({ hasText: 'Case ZIP downloaded' })).toBeVisible()

  await useGoal(page, 'Evidence Archive Shop', true)
  await page.goto('/#evidence')
  await page.getByLabel('Synthetic .eml or .txt').setInputFiles({
    name: 'synthetic-note.txt', mimeType: 'text/plain',
    buffer: Buffer.from('SYNTHETIC FIXTURE - archive member only.\n', 'utf8'),
  })
  await page.getByRole('button', { name: 'Import to local API' }).click()
  await expect(page.locator('.import-form [role=status]')).toContainText('Imported')
  await page.goto('/#follow-up')
  await page.getByText('Download & case tools', { exact: true }).click()
  await page.getByRole('checkbox', { name: 'I understand this download includes original files and is not encrypted' }).check()
  const filledDownload = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download case ZIP' }).click()
  const filledFile = await filledDownload
  const filled = inspectZip(await filledFile.path())
  expect(filled.goal_id).toBe(filledFile.suggestedFilename().slice('traceback-case-'.length, -'.zip'.length))
  expect(filled.goal_id).not.toBe(emptyId)
  expect(filled.hashes_valid).toBe(true)
  expect(filled.originals).toEqual(['SYNTHETIC FIXTURE - archive member only.\n'])
  expect(filled.evidence.some((name: string) => /^evidence\/[0-9a-f-]{36}\.txt$/.test(name))).toBe(true)
})

/*
 * FRONTEND ROUTE FIXTURES. These prove the archive UI contract for failure and goal isolation.
 * They are not a live archive integration and do not write fixture rows into the API database.
 */

const GOAL_A = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', version: 1 as const,
  company: 'Fixture Archive Shop', account_ref: 'synthetic-a',
  stop_scope: ['Marketing emails'], preserve_scope: ['Account access'],
  allowed_sources: ['manual_import'] as ('manual_import')[], created_at: '2026-09-17T00:00:00Z',
}
const GOAL_B = { ...GOAL_A, id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', company: 'Fixture Other Shop', account_ref: 'synthetic-b' }
const CAPS = {
  mode: 'local_synthetic', goal_writes: true, evidence_import: true, persistent_storage: true, cloud_enabled: false,
  providers: [
    { provider: 'nebius', configured: false, preview_available: false, dispatch_enabled: false, live_validation: 'not_recorded' },
    { provider: 'tavily', configured: false, preview_available: true, dispatch_enabled: false, live_validation: 'not_recorded' },
  ],
  warning: 'Synthetic development only.',
}

async function mockArchive(page: Page, fulfill: (route: Route) => Promise<void>) {
  await page.route('**/api/capabilities', route => route.fulfill({ json: CAPS }))
  await page.route('**/api/goals', route => route.request().method() === 'GET'
    ? route.fulfill({ json: [GOAL_A, GOAL_B] }) : route.continue())
  for (const goal of [GOAL_A, GOAL_B]) {
    await page.route(`**/api/goals/${goal.id}/outbound**`, route => route.fulfill({ json: [] }))
    await page.route(`**/api/goals/${goal.id}/checks**`, route => route.fulfill({ json: [] }))
    await page.route(`**/api/goals/${goal.id}/drafts**`, route => route.fulfill({ json: [] }))
    await page.route(`**/api/goals/${goal.id}/jobs**`, route => route.fulfill({ json: [] }))
    await page.route(`**/api/goals/${goal.id}/outbound/audit**`, route => route.fulfill({ json: [] }))
  }
  await page.route('**/api/goals/*/archive', async route => {
    await fulfill(route)
  })
}

async function openArchiveGoal(page: Page) {
  await page.addInitScript(id => localStorage.setItem('traceback.active-goal', id), GOAL_A.id)
  await page.goto('/#follow-up')
  await page.getByText('Download & case tools', { exact: true }).click()
  await expect(page.locator('.goal-pill')).toContainText('Fixture Archive Shop')
}

test('route fixture: 413 and 401 archive failures do not claim a download', async ({ page }) => {
  let archiveStatus = 413
  await mockArchive(page, async route => {
    await route.fulfill({
      status: archiveStatus,
      json: { detail: archiveStatus === 413 ? 'case_archive_too_large' : 'Local authentication required' },
    })
  })
  await openArchiveGoal(page)
  await page.getByRole('checkbox', { name: 'I understand this download includes original files and is not encrypted' }).check()
  await page.getByRole('button', { name: 'Download case ZIP' }).click()
  await expect(page.getByRole('alert')).toContainText('413')
  await expect(page.getByRole('status').filter({ hasText: 'Case ZIP downloaded' })).toHaveCount(0)

  archiveStatus = 401
  await page.reload()
  await page.getByText('Download & case tools', { exact: true }).click()
  await page.getByRole('checkbox', { name: 'I understand this download includes original files and is not encrypted' }).check()
  await page.getByRole('button', { name: 'Download case ZIP' }).click()
  await expect(page.getByRole('alert')).toContainText('Local session is locked or expired')
  await expect(page.getByRole('link', { name: 'Unlock this browser' })).toHaveAttribute('href', '/local/unlock')
  await expect(page.getByRole('status').filter({ hasText: 'Case ZIP downloaded' })).toHaveCount(0)
})

test('route fixture: switching goals cancels an in-flight archive', async ({ page }) => {
  const downloads: string[] = []
  page.on('download', item => downloads.push(item.suggestedFilename()))
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  await mockArchive(page, async route => {
    if (route.request().url().includes(GOAL_A.id)) {
      await held
      await route.fulfill({ status: 200, contentType: 'application/zip', body: 'synthetic late response' })
      return
    }
    await route.fulfill({ status: 503, json: { detail: 'other' } })
  })
  await openArchiveGoal(page)
  await page.getByRole('checkbox', { name: 'I understand this download includes original files and is not encrypted' }).check()
  await page.getByRole('button', { name: 'Download case ZIP' }).click()
  await page.goto('/#goal')
  await page.getByRole('article').filter({ hasText: 'Fixture Other Shop' }).getByRole('button', { name: 'Use', exact: true }).click()
  await page.goto('/#follow-up')
  await page.getByText('Download & case tools', { exact: true }).click()
  await expect(page.locator('.goal-pill')).toContainText('Fixture Other Shop')
  release()
  await expect(page.getByRole('checkbox', { name: 'I understand this download includes original files and is not encrypted' })).not.toBeChecked()
  await expect(page.getByRole('status').filter({ hasText: 'Case ZIP downloaded' })).toHaveCount(0)
  expect(downloads).toEqual([])
})

test('route fixture: phone layout and keyboard disclosure remain usable', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockArchive(page, route => route.fulfill({ status: 503, json: { detail: 'synthetic' } }))
  await openArchiveGoal(page)
  const toggle = page.getByRole('button', { name: 'Dispatch jobs' })
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await toggle.focus()
  await page.keyboard.press('Enter')
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await page.keyboard.press('Enter')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  const confirmation = page.getByRole('checkbox', { name: 'I understand this download includes original files and is not encrypted' })
  await confirmation.focus()
  await expect(confirmation).toBeFocused()
  await page.keyboard.press('Space')
  await expect(confirmation).toBeChecked()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})
