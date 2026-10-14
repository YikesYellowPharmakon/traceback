import { expect, test, type Page } from '@playwright/test'
import { openBuilder, openStep } from './helpers'

async function useGoal(page: Page, company: string) {
  await page.goto('/#goal')
  await page.getByLabel('Company', { exact: true }).fill(company)
  await page.getByRole('button', { name: 'Save goal locally' }).click()
  await expect(page.getByRole('status')).toContainText('Goal saved locally')
  await page.getByRole('article').filter({ hasText: company }).getByRole('button', { name: 'Use', exact: true }).click()
}

test('live checks and drafts stay empty on the real API and do not leak across goals', async ({ page }) => {
  await useGoal(page, 'Empty Review Shop')
  await page.goto('/#follow-up')
  await expect(page.getByText('No comparison has been generated for this goal.')).toBeVisible()
  await openStep(page, 'Review draft')
  await expect(page.getByText('No draft has been generated for this goal.')).toBeVisible()
  await expect(page.getByText('Possible conflict')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Follow-up', exact: true })).toBeVisible()
  await useGoal(page, 'Second Review Shop')
  await page.goto('/#follow-up')
  await expect(page.locator('.bench-goal')).toContainText('Second Review Shop')
  await expect(page.getByText('No comparison has been generated for this goal.')).toBeVisible()
  await openStep(page, 'Review draft')
  await expect(page.getByText('No draft has been generated for this goal.')).toBeVisible()
})

/*
 * FRONTEND ROUTE FIXTURES. These prove the UI contract for comparisons, contacts and drafts.
 * They are not a live model integration and do not write fixture rows into the API database.
 */

const GOAL_A = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', version: 1 as const,
  company: 'Fixture Conflict Shop', account_ref: 'synthetic-a',
  stop_scope: ['Marketing emails'], preserve_scope: ['Account access'],
  allowed_sources: ['manual_import'] as ('manual_import')[], created_at: '2026-09-17T00:00:00Z',
}
const GOAL_B = { ...GOAL_A, id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', company: 'Fixture Empty Shop', account_ref: 'synthetic-b' }
const EVIDENCE_A = '11111111-1111-4111-8111-111111111111'
const EVIDENCE_B = '22222222-2222-4222-8222-222222222222'
const PLAN_ID = '33333333-3333-4333-8333-333333333333'
const SEARCH_ID = '44444444-4444-4444-8444-444444444444'
const CHECK_ID = '55555555-5555-4555-8555-555555555555'
const DRAFT_ID = '66666666-6666-4666-8666-666666666666'
const CAPS = {
  mode: 'local_synthetic', goal_writes: true, evidence_import: true, persistent_storage: true, cloud_enabled: false,
  providers: [
    { provider: 'nebius', configured: false, preview_available: false, dispatch_enabled: false, live_validation: 'not_recorded' },
    { provider: 'tavily', configured: false, preview_available: true, dispatch_enabled: false, live_validation: 'not_recorded' },
  ],
  warning: 'Synthetic development only.',
}

function plan(id: string, purpose: 'analyze' | 'public_company_search', extras = {}) {
  return {
    id, goal_id: GOAL_A.id, goal_version: 1, purpose, provider: purpose === 'analyze' ? 'nebius' : 'tavily',
    payload_sha256: 'a'.repeat(64), authorization_version: 2, status: 'consumed',
    endpoint: purpose === 'analyze' ? 'https://api.tokenfactory.nebius.com/v1/chat/completions' : 'https://api.tavily.com/search',
    payload_json: purpose === 'analyze' ? '{"model":"nvidia/synthetic-test"}' : '{"query":"Fixture Conflict Shop"}',
    clips: purpose === 'analyze' ? [
      { evidence_id: EVIDENCE_A, start_line: 1, end_line: 1 },
      { evidence_id: EVIDENCE_B, start_line: 1, end_line: 1 },
    ] : [],
    created_at: '2026-09-17T00:00:00Z', warning: 'Review every byte.',
    outcome: 'succeeded', completed_at: '2026-09-17T00:01:00Z', ...extras,
  }
}

function check(status: 'possible_conflict' | 'cannot_check' | 'no_conflict_observed', reason: string) {
  return {
    id: CHECK_ID, goal_id: GOAL_A.id, goal_version: 1, plan_id: PLAN_ID,
    commitment_ref: 'clip-1', observation_ref: 'clip-2', status, reason,
    candidates: { items: [
      { ref: 'clip-1', category: 'service', commitment: 'explicit', quotes: ['stop marketing'], stop_scope_indices: [0] },
      { ref: 'clip-2', category: status === 'cannot_check' ? 'unknown' : 'marketing', commitment: 'none', quotes: ['weekend offers'], stop_scope_indices: [] },
    ] },
    citations: [
      { ref: 'clip-1', evidence_id: EVIDENCE_A, locator: `/api/goals/${GOAL_A.id}/evidence/${EVIDENCE_A}/text#L1-L1`, source_text: 'stop marketing', reviewed_text: 'stop marketing', quotes: ['stop marketing'], redacted: false },
      { ref: 'clip-2', evidence_id: EVIDENCE_B, locator: `/api/goals/${GOAL_A.id}/evidence/${EVIDENCE_B}/text#L1-L1`, source_text: 'weekend offers', reviewed_text: 'weekend offers', quotes: ['weekend offers'], redacted: false },
    ],
    same_account_confirmed: status !== 'cannot_check', chronology_confirmed: status !== 'cannot_check',
    model_id: 'nvidia/synthetic-test', rule_version: 'comparison-0.1', created_at: '2026-09-17T00:02:00Z',
    warning: 'Model candidates and user-confirmed assumptions are not a legal determination.',
  }
}

function draft(status: 'draft' | 'approved' | 'exported', recipient: string | null = 'https://example.test/privacy') {
  return {
    id: DRAFT_ID, goal_id: GOAL_A.id, version: 1, recipient_url: recipient,
    body: 'Subject: Follow-up\n\nPlease preserve: Account access.\n',
    evidence_ids: [EVIDENCE_A, EVIDENCE_B], status, approved_content_sha256: status === 'draft' ? null : 'b'.repeat(64),
    check_id: CHECK_ID, contact_id: recipient ? '77777777-7777-4777-8777-777777777777' : null,
    content_sha256: 'b'.repeat(64), created_at: '2026-09-17T00:03:00Z',
    warning: 'Draft only. Export is not sending; company confirmation is not proof of deletion.',
  }
}

async function mockWorkbench(page: Page, opts?: {
  checks?: object[]
  drafts?: object[]
  postCheck?: { status: number; body: object }
  postDraftApprove?: { status: number; body: object }
  postExport?: { status: number; body?: string }
  checksStatus?: number
}) {
  const checks = opts?.checks ?? []
  const drafts = opts?.drafts ?? []
  await page.route('**/api/capabilities', route => route.fulfill({ json: CAPS }))
  await page.route('**/api/goals', route => route.request().method() === 'GET'
    ? route.fulfill({ json: [GOAL_A, GOAL_B] }) : route.continue())
  await page.route(`**/api/goals/${GOAL_A.id}/outbound?limit=100`, route => route.fulfill({ json: [plan(PLAN_ID, 'analyze'), plan(SEARCH_ID, 'public_company_search')] }))
  await page.route(`**/api/goals/${GOAL_B.id}/outbound?**`, route => route.fulfill({ json: [] }))
  await page.route(`**/api/goals/${GOAL_A.id}/outbound/${PLAN_ID}`, route => route.fulfill({
    json: { plan: plan(PLAN_ID, 'analyze'), result: { content: { items: [
      { ref: 'clip-1', category: 'service', commitment: 'explicit', quotes: ['stop marketing'], stop_scope_indices: [0] },
      { ref: 'clip-2', category: 'marketing', commitment: 'none', quotes: ['weekend offers'], stop_scope_indices: [] },
    ] } } },
  }))
  await page.route(`**/api/goals/${GOAL_A.id}/outbound/${SEARCH_ID}`, route => route.fulfill({
    json: { plan: plan(SEARCH_ID, 'public_company_search'), result: { results: [{ url: 'https://example.test/privacy', title: 'Synthetic' }] } },
  }))
  await page.route(`**/api/goals/${GOAL_A.id}/evidence/${EVIDENCE_A}/text?**`, route => route.fulfill({
    json: { evidence_id: EVIDENCE_A, start_line: 1, end_line: 1, text: 'stop marketing', locator: 'L1', content_sha256: 'c'.repeat(64) },
  }))
  await page.route(`**/api/goals/${GOAL_A.id}/evidence/${EVIDENCE_B}/text?**`, route => route.fulfill({
    json: { evidence_id: EVIDENCE_B, start_line: 1, end_line: 1, text: 'weekend offers', locator: 'L1', content_sha256: 'd'.repeat(64) },
  }))
  await page.route(`**/api/goals/${GOAL_A.id}/checks**`, async route => {
    if (route.request().method() === 'POST') {
      const body = opts?.postCheck ?? { status: 201, body: check('possible_conflict', 'A later marketing candidate followed an explicit stop.') }
      await route.fulfill({ status: body.status, json: body.body })
      return
    }
    if (new URL(route.request().url()).pathname.endsWith(CHECK_ID)) {
      const own = checks.find(item => 'id' in item && item.id === CHECK_ID)
      await route.fulfill({ status: own ? 200 : 404, json: own ?? { detail: 'Check not found' } })
      return
    }
    await route.fulfill({ status: opts?.checksStatus ?? 200, json: opts?.checksStatus ? { detail: 'Local authentication required' } : checks })
  })
  await page.route(`**/api/goals/${GOAL_B.id}/checks**`, route => route.fulfill({ json: [] }))
  await page.route(`**/api/goals/${GOAL_A.id}/drafts**`, async route => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/approve')) {
      await route.fulfill({ status: opts?.postDraftApprove?.status ?? 200, json: opts?.postDraftApprove?.body ?? draft('approved') })
      return
    }
    if (path.endsWith('/export')) {
      await route.fulfill({
        status: opts?.postExport?.status ?? 200,
        contentType: 'text/plain',
        body: opts?.postExport?.body ?? 'Subject: Follow-up\n',
        headers: { 'content-disposition': `attachment; filename="follow-up-${DRAFT_ID}.txt"` },
      })
      return
    }
    if (route.request().method() === 'POST' && path.endsWith('/drafts')) {
      await route.fulfill({ status: 201, json: draft('draft') })
      return
    }
    if (path.endsWith(DRAFT_ID)) {
      await route.fulfill({ json: drafts[0] ?? draft('approved') })
      return
    }
    await route.fulfill({ json: drafts })
  })
  await page.route(`**/api/goals/${GOAL_B.id}/drafts**`, route => route.fulfill({ json: [] }))
  await page.route(`**/api/goals/${GOAL_A.id}/jobs**`, route => route.fulfill({ json: [] }))
  await page.route(`**/api/goals/${GOAL_B.id}/jobs**`, route => route.fulfill({ json: [] }))
  await page.route(`**/api/goals/${GOAL_A.id}/outbound/audit**`, route => route.fulfill({ json: [] }))
  await page.route(`**/api/goals/${GOAL_B.id}/outbound/audit**`, route => route.fulfill({ json: [] }))
}

async function openGoalA(page: Page) {
  await page.addInitScript(id => localStorage.setItem('traceback.active-goal', id), GOAL_A.id)
  await page.goto('/#follow-up')
  await expect(page.locator('.bench-goal')).toContainText('Fixture Conflict Shop')
}

test('route fixture: a successful comparison shows the server status and citations', async ({ page }) => {
  await mockWorkbench(page, { postCheck: { status: 201, body: check('possible_conflict', 'A later marketing candidate followed an explicit stop.') } })
  await openGoalA(page)
  await expect(page.getByText('No comparison has been generated for this goal.')).toBeVisible()
  await page.getByLabel('Succeeded analysis').selectOption(PLAN_ID)
  await expect(page.locator('.citation-card').getByText('stop marketing')).toBeVisible()
  await expect(page.getByText('Offline fixed response. Not live NVIDIA analysis.')).toBeVisible()
  await page.getByRole('checkbox', { name: 'I confirm these records concern the same account' }).check()
  await page.getByRole('checkbox', { name: 'I confirm the later event followed the commitment taking effect' }).check()
  await page.getByRole('button', { name: 'Create comparison' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Comparison saved on the local API' })).toBeVisible()
  await expect(page.locator('.review-stack')).toContainText('Possible conflict')
  await expect(page.getByText('A later marketing candidate followed an explicit stop.')).toBeVisible()
  await page.getByText('How this was checked', { exact: true }).click()
  await expect(page.getByText('A candidate inconsistency that needs review')).toBeVisible()
  await expect(page.getByText('unlawful', { exact: true })).toHaveCount(0)
  await expect(page.getByText('deletion failed', { exact: true })).toHaveCount(0)
})

test('route fixture: saved citations expose a wrong category by reference in both comparison and draft', async ({ page }) => {
  const mistaken = check('possible_conflict', 'Synthetic wrong category with a matching quote.')
  const receipt = 'Your receipt for order 123. No promotional content.'
  mistaken.candidates.items[1].quotes = [receipt]
  mistaken.citations[1] = { ...mistaken.citations[1], source_text: receipt, reviewed_text: receipt, quotes: [receipt] }
  // Candidate order is not the citation order; categories must be joined by ref.
  mistaken.candidates.items.reverse()
  await mockWorkbench(page, { checks: [mistaken], drafts: [draft('approved')] })
  await openGoalA(page)
  // A goal's only comparison opens by itself; the history list appears from the second one.
  await expect(page.locator('.finding-status')).toHaveText('Possible conflict')
  const comparison = page.locator('.review-stack .citations').first()
  await expect(comparison.locator('li').nth(0)).toContainText('Model category: Service')
  await expect(comparison.locator('li').nth(1)).toContainText('Model category: Marketing')
  await expect(comparison.locator('li').nth(1)).toContainText(receipt)
  await page.getByText('How this was checked', { exact: true }).click()
  await expect(page.getByText('Quotes match the reviewed text;', { exact: false })).toBeVisible()
  await openStep(page, 'Review draft')
  await page.getByRole('article').filter({ hasText: 'Approved' }).getByRole('button', { name: 'Select', exact: true }).click()
  const draftCitations = page.locator('.draft-detail .citations')
  await expect(draftCitations.locator('li').nth(1)).toContainText('Model category: Marketing')
  await expect(draftCitations.locator('li').nth(1)).toContainText(receipt)
})

test('case workflow opens saved evidence without writes and keeps secondary tools collapsed', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await mockWorkbench(page, { checks: [check('possible_conflict', 'A later marketing candidate followed an explicit stop.')] })
  const writes: string[] = []
  page.on('request', request => { if (request.method() !== 'GET') writes.push(request.url()) })
  await openGoalA(page)
  const excerpts = page.locator('.case-result .key-excerpt')
  await expect(excerpts).toHaveText(['stop marketing', 'weekend offers'])
  for (const excerpt of await excerpts.all()) {
    const box = await excerpt.boundingBox()
    expect(box).not.toBeNull()
    expect(box!.y + box!.height).toBeLessThan(900)
  }
  await expect(page.locator('.case-result .source-details[open]')).toHaveCount(0)
  await expect(page.locator('.method-details[open]')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Download case ZIP' })).toBeHidden()
  await expect(page.getByRole('button', { name: 'Ping local API' })).toBeHidden()
  await expect(page.getByRole('radio', { name: 'Synthetic demo' })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('case-desktop.png') })
  await expect(page.getByRole('button', { name: 'New comparison', exact: true })).toHaveAttribute('aria-expanded', 'false')
  await openBuilder(page)
  await expect(page.getByRole('checkbox', { name: 'I confirm these records concern the same account' })).not.toBeChecked()
  expect(writes).toEqual([])
  await openStep(page, 'Review draft')
  await expect(page.locator('#case-draft')).toBeVisible()
  await expect(page.locator('#case-review')).toBeHidden()
  await expect(page).toHaveURL(/#follow-up$/)
  await page.setViewportSize({ width: 390, height: 844 })
  await openStep(page, 'Compare evidence')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('case-phone.png') })
  await page.locator('.case-result .source-details summary').first().click()
  await expect(page.locator('.case-result .source-details[open] .excerpt')).toHaveText('stop marketing')
  expect(writes).toEqual([])
})

test('route fixture: unknown and missing citations stay cannot-check or unsaved', async ({ page }) => {
  await mockWorkbench(page, {
    checks: [check('cannot_check', 'The later record is unknown and cannot complete a comparison.')],
    postCheck: { status: 422, body: { detail: 'selected_reference_not_found' } },
  })
  await openGoalA(page)
  await expect(page.locator('.finding-status')).toHaveText('Cannot check')
  await expect(page.getByText('The later record is unknown and cannot complete a comparison.')).toBeVisible()
  await expect(page.getByText('Missing identity, time, scope or distinct sources is not a pass.')).toBeVisible()
  await openBuilder(page)
  await page.getByLabel('Succeeded analysis').selectOption(PLAN_ID)
  await expect(page.locator('.citation-card').getByText('stop marketing')).toBeVisible()
  await page.getByRole('button', { name: 'Create comparison' }).click()
  await expect(page.getByRole('alert')).toContainText('422')
  await expect(page.getByRole('status').filter({ hasText: 'Comparison saved' })).toHaveCount(0)
})

test('route fixture: draft approval 409 reloads and export failure does not claim success', async ({ page }) => {
  await mockWorkbench(page, {
    checks: [check('possible_conflict', 'A later marketing candidate followed an explicit stop.')],
    drafts: [draft('draft')],
    postDraftApprove: { status: 409, body: { detail: 'stale_draft_approval' } },
    postExport: { status: 503, body: 'down' },
  })
  await openGoalA(page)
  await expect(page.locator('.finding-status')).toHaveText('Possible conflict')
  await openStep(page, 'Review draft')
  await page.locator('.review-stack').getByRole('article').filter({ hasText: 'Draft' }).getByRole('button', { name: 'Select' }).click()
  await expect(page.getByLabel('Draft body')).toHaveValue(/Please preserve: Account access/)
  await page.getByRole('button', { name: 'Approve draft' }).click()
  await expect(page.getByRole('alert')).toContainText('409')
  await expect(page.getByRole('status').filter({ hasText: 'Approved on the server' })).toHaveCount(0)
})

test('route fixture: failed export reloads the draft and does not toast success', async ({ page }) => {
  await mockWorkbench(page, {
    checks: [check('possible_conflict', 'A later marketing candidate followed an explicit stop.')],
    drafts: [draft('approved')],
    postExport: { status: 503 },
  })
  await openGoalA(page)
  await openStep(page, 'Review draft')
  await page.locator('.review-stack').getByRole('article').filter({ hasText: 'Approved' }).getByRole('button', { name: 'Select' }).click()
  await page.getByRole('button', { name: 'Export text' }).click()
  await expect(page.getByRole('alert')).toContainText('Download failed')
  await expect(page.getByText('Text downloaded')).toHaveCount(0)
})

test('route fixture: 401 shows the same-origin unlock link', async ({ page }) => {
  await mockWorkbench(page, { checksStatus: 401 })
  await openGoalA(page)
  await expect(page.getByRole('alert')).toContainText('Local session is locked or expired')
  const unlock = page.getByRole('link', { name: 'Unlock this browser' })
  await expect(unlock).toHaveCount(1)
  await expect(unlock).toHaveAttribute('href', '/local/unlock')
})

test('route fixture: switching goals clears the previous comparison', async ({ page }) => {
  await mockWorkbench(page, { checks: [check('possible_conflict', 'A later marketing candidate followed an explicit stop.')] })
  await openGoalA(page)
  await expect(page.locator('.review-stack').getByText('Possible conflict').first()).toBeVisible()
  await page.goto('/#goal')
  await page.getByRole('article').filter({ hasText: 'Fixture Empty Shop' }).getByRole('button', { name: 'Use', exact: true }).click()
  await page.goto('/#follow-up')
  await expect(page.locator('.bench-goal')).toContainText('Fixture Empty Shop')
  await expect(page.getByText('No comparison has been generated for this goal.')).toBeVisible()
  await expect(page.locator('.review-stack').getByText('A later marketing candidate')).toHaveCount(0)
})

test('route fixture: changing analysis clears attestations and blocks submission until its evidence loads', async ({ page }) => {
  await mockWorkbench(page)
  const second = '88888888-8888-4888-8888-888888888888'
  await page.route(`**/api/goals/${GOAL_A.id}/outbound?limit=100`, route => route.fulfill({ json: [plan(PLAN_ID, 'analyze'), plan(second, 'analyze')] }))
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route(`**/api/goals/${GOAL_A.id}/outbound/${second}`, async route => {
    await held
    await route.fulfill({ json: { plan: plan(second, 'analyze'), result: { content: { items: [] } } } })
  })
  await openGoalA(page)
  await page.getByLabel('Succeeded analysis').selectOption(PLAN_ID)
  await expect(page.locator('.citation-card').getByText('stop marketing')).toBeVisible()
  await page.getByRole('checkbox', { name: 'I confirm these records concern the same account' }).check()
  await page.getByRole('checkbox', { name: 'I confirm the later event followed the commitment taking effect' }).check()
  await page.getByLabel('Succeeded analysis').selectOption(second)
  try {
    await expect(page.getByRole('button', { name: 'Create comparison' })).toBeDisabled()
    await expect(page.locator('.citation-card')).toHaveCount(0)
    await expect(page.getByRole('checkbox', { name: 'I confirm these records concern the same account' })).not.toBeChecked()
    await expect(page.getByRole('checkbox', { name: 'I confirm the later event followed the commitment taking effect' })).not.toBeChecked()
  } finally { release() }
  await expect(page.getByRole('button', { name: 'Create comparison' })).toBeEnabled()
})

test('route fixture: malformed unvalidated provider items do not crash evidence review', async ({ page }) => {
  await mockWorkbench(page)
  await page.route(`**/api/goals/${GOAL_A.id}/outbound/${PLAN_ID}`, route => route.fulfill({
    json: { plan: plan(PLAN_ID, 'analyze'), result: { content: { items: [null, { ref: 'clip-1', category: {}, commitment: {} }] } } },
  }))
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await openGoalA(page)
  await page.getByLabel('Succeeded analysis').selectOption(PLAN_ID)
  await expect(page.locator('.citation-card').getByText('stop marketing')).toBeVisible()
  expect(errors).toEqual([])
})

test('route fixture: contact edits invalidate confirmation and the previously selected recipient', async ({ page }) => {
  await mockWorkbench(page, { checks: [check('possible_conflict', 'Synthetic conflict')] })
  await page.route(`**/api/goals/${GOAL_A.id}/contacts/verify`, route => route.fulfill({ status: 201, json: {
    id: '77777777-7777-4777-8777-777777777777', goal_id: GOAL_A.id, search_plan_id: SEARCH_ID,
    url: 'https://example.test/privacy', official_domain: 'example.test', verified_at: '2026-09-17T00:00:00Z',
    basis: 'user_confirmed_search_result',
  } }))
  await openGoalA(page)
  await openStep(page, 'Review contact')
  await page.getByLabel('Search result').selectOption(SEARCH_ID)
  await page.getByRole('button', { name: 'Use this URL' }).click()
  await page.getByLabel('Official domain', { exact: true }).fill('example.test')
  const confirmation = page.getByRole('checkbox', { name: 'I confirm this is the official contact I reviewed' })
  await confirmation.check()
  await page.getByRole('button', { name: 'Save reviewed contact' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Contact' })).toBeVisible()
  await page.getByLabel('URL', { exact: true }).fill('https://example.test/another')
  await expect(confirmation).not.toBeChecked()
  await expect(page.getByRole('button', { name: 'Save reviewed contact' })).toBeDisabled()
  await openStep(page, 'Compare evidence')
  await expect(page.locator('.finding-status')).toHaveText('Possible conflict')
  const request = page.waitForRequest(request => request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/drafts'))
  await page.getByRole('button', { name: 'Create draft', exact: true }).click()
  expect((await request).postDataJSON().contact_id).toBeNull()
})

test('route fixture: failed drafts read can be retried without reloading the entire app', async ({ page }) => {
  await mockWorkbench(page)
  let recovered = false
  await page.route(`**/api/goals/${GOAL_A.id}/drafts?limit=100`, route => {
    return !recovered ? route.fulfill({ status: 503, json: { detail: 'synthetic_read_failure' } }) : route.fulfill({ json: [] })
  })
  await openGoalA(page)
  await openStep(page, 'Review draft')
  const panel = page.locator('section.panel').filter({ has: page.getByRole('heading', { name: 'Drafts for this goal' }) })
  await expect(panel.getByRole('alert')).toBeVisible()
  recovered = true
  await panel.getByRole('button', { name: 'Refresh' }).click()
  await expect(panel).toContainText('No draft has been generated for this goal.')
})

test('route fixture: archive cannot replace an in-flight draft approval lock', async ({ page }) => {
  await mockWorkbench(page, { drafts: [draft('draft')] })
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route(`**/api/goals/${GOAL_A.id}/drafts/${DRAFT_ID}/approve`, async route => {
    await held
    await route.fulfill({ json: draft('approved') })
  })
  await openGoalA(page)
  await page.getByText('Download & case tools', { exact: true }).click()
  await page.getByRole('checkbox', { name: 'I understand this download includes original files and is not encrypted' }).check()
  await openStep(page, 'Review draft')
  await page.locator('.review-stack').getByRole('article').filter({ hasText: 'Draft' }).getByRole('button', { name: 'Select' }).click()
  await page.getByRole('button', { name: 'Approve draft' }).click()
  try {
    await expect(page.getByRole('button', { name: 'Download case ZIP' })).toBeDisabled()
  } finally { release() }
})

test('route fixture: next step follows the selected draft rather than unrelated unknown recipients', async ({ page }) => {
  await mockWorkbench(page, { drafts: [draft('approved'), { ...draft('draft', null), id: '99999999-9999-4999-8999-999999999999' }] })
  await openGoalA(page)
  await openStep(page, 'Review draft')
  await page.locator('.review-stack').getByRole('article').filter({ hasText: 'Approved' }).getByRole('button', { name: 'Select' }).click()
  await expect(page.locator('.next-panel')).toContainText('Export an approved draft as text')
  await expect(page.locator('.next-panel .blockers li')).toHaveCount(0)
})

test('route fixture: a draft loads its own comparison outside the list and recovers from a failed read', async ({ page }) => {
  const ownCheck = check('possible_conflict', 'Older comparison outside the first page.')
  await mockWorkbench(page, { drafts: [draft('approved')], checks: [] })
  let unavailable = true
  await page.route(`**/api/goals/${GOAL_A.id}/checks/${CHECK_ID}`, route => unavailable
    ? route.fulfill({ status: 503, json: { detail: 'Unavailable' } })
    : route.fulfill({ json: ownCheck }))
  await openGoalA(page)
  await openStep(page, 'Review draft')
  await page.getByRole('article').filter({ hasText: 'Approved' }).getByRole('button', { name: 'Select', exact: true }).click()
  const panel = page.locator('.panel').filter({ has: page.getByLabel('Draft body') })
  await panel.locator('summary').filter({ hasText: /^Citations$/ }).click()
  await expect(panel.getByRole('alert')).toContainText('503')
  await expect(panel.getByLabel('Draft body')).toHaveValue(draft('approved').body)
  unavailable = false
  await panel.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(panel.locator('.citations')).toContainText('stop marketing')
  await expect(panel.locator('.citations')).toContainText('weekend offers')
})

test('route fixture: a late citation read cannot replace another draft’s evidence', async ({ page }) => {
  const otherCheck = {
    ...check('possible_conflict', 'Other synthetic comparison.'), id: '88888888-8888-4888-8888-888888888888',
    citations: check('possible_conflict', '').citations.map(item => ({ ...item, source_text: 'Other draft source', reviewed_text: 'Other draft source', quotes: ['Other draft source'] })),
  }
  const otherDraft = { ...draft('exported'), id: '99999999-9999-4999-8999-999999999999', check_id: otherCheck.id }
  await mockWorkbench(page, { drafts: [draft('approved'), otherDraft], checks: [otherCheck] })
  let release!: () => void
  let arrived!: () => void
  let completed!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const started = new Promise<void>(resolve => { arrived = resolve })
  const settled = new Promise<void>(resolve => { completed = resolve })
  await page.route(`**/api/goals/${GOAL_A.id}/checks/${CHECK_ID}`, async route => {
    arrived()
    await held
    await route.fulfill({ json: check('possible_conflict', 'Old delayed comparison.') }).catch(() => {})
    completed()
  })
  await openGoalA(page)
  const panel = page.locator('.draft-detail')
  try {
    await openStep(page, 'Review draft')
    await page.getByRole('article').filter({ hasText: 'Approved' }).getByRole('button', { name: 'Select', exact: true }).click()
    await panel.locator('summary').filter({ hasText: /^Citations$/ }).click()
    await started
    await expect(panel.getByRole('status')).toContainText('Loading this draft')
    await page.getByRole('article').filter({ hasText: 'Exported' }).getByRole('button', { name: 'Select', exact: true }).click()
    await expect(panel.locator('.citations')).toContainText('Other draft source')
  } finally { release() }
  await settled
  await expect(panel.locator('.citations')).toContainText('Other draft source')
  await expect(panel.locator('.citations')).not.toContainText('weekend offers')
})

test('route fixture: draft history pagination preserves selection and shares the operation lock', async ({ page }) => {
  const recent = Array.from({ length: 100 }, (_, index) => ({
    ...draft(index === 0 ? 'approved' : 'draft'),
    id: `12345678-1234-4234-8234-${String(index).padStart(12, '0')}`,
  }))
  const older = { ...draft('exported'), body: 'Synthetic older exported draft.' }
  await mockWorkbench(page, { drafts: recent, checks: [check('possible_conflict', 'Synthetic comparison.')] })
  const added = { ...draft('draft', null), id: 'abcdefab-cdef-4abc-8def-abcdefabcdef' }
  await page.route(`**/api/goals/${GOAL_A.id}/drafts`, route => route.fulfill({ status: 201, json: added }))
  let unavailable = true
  let release!: () => void
  let arrived!: () => void
  let completed!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const started = new Promise<void>(resolve => { arrived = resolve })
  const settled = new Promise<void>(resolve => { completed = resolve })
  await page.route(`**/api/goals/${GOAL_A.id}/drafts?limit=100&offset=101`, async route => {
    if (unavailable) { await route.fulfill({ status: 503, json: { detail: 'Unavailable' } }); return }
    arrived()
    await held
    await route.fulfill({ json: [older] })
    completed()
  })
  await openGoalA(page)
  await page.getByText('Download & case tools', { exact: true }).click()
  await openStep(page, 'Review draft')
  const list = page.locator('.panel').filter({ has: page.getByRole('button', { name: 'Load more drafts', exact: true }) })
  await expect(list.getByRole('article')).toHaveCount(100)
  await openStep(page, 'Compare evidence')
  await expect(page.locator('.finding-status')).toHaveText('Possible conflict')
  await page.getByRole('button', { name: 'Create draft', exact: true }).click()
  await expect(list.getByRole('article')).toHaveCount(101)
  await list.getByRole('article').filter({ hasText: 'Approved' }).getByRole('button', { name: 'Select', exact: true }).click()
  await page.getByRole('checkbox', { name: 'I understand this download includes original files and is not encrypted' }).check()
  await page.getByRole('button', { name: 'Load more drafts' }).click()
  await expect(list.getByRole('alert')).toContainText('503')
  await expect(list.getByRole('article')).toHaveCount(101)
  await expect(page.getByLabel('Draft body')).toHaveValue(draft('approved').body)
  unavailable = false
  try {
    await page.getByRole('button', { name: 'Load more drafts' }).click()
    await started
    await expect(page.getByRole('button', { name: 'Export text', exact: true })).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Download case ZIP' })).toBeDisabled()
  } finally { release() }
  await settled
  await expect(page.getByRole('button', { name: 'Load more drafts' })).toHaveCount(0)
  await page.getByRole('article').filter({ hasText: 'Exported' }).getByRole('button', { name: 'Select', exact: true }).click()
  await expect(page.getByLabel('Draft body')).toHaveValue(older.body)
  await expect(page.locator('.draft-detail .citations')).toContainText('stop marketing')
  await expect(page.getByRole('button', { name: 'Export text', exact: true })).toBeEnabled()
})

test('route fixture: older successful receipts remain reachable when the first page has none', async ({ page }) => {
  await mockWorkbench(page)
  const recent = Array.from({ length: 100 }, (_, index) => plan(
    `12345678-1234-4234-8234-${String(index).padStart(12, '0')}`, 'analyze', { outcome: null, status: 'pending' },
  ))
  await page.route(`**/api/goals/${GOAL_A.id}/outbound?limit=100`, route => route.fulfill({ json: recent }))
  let unavailable = true
  await page.route(`**/api/goals/${GOAL_A.id}/outbound?limit=100&offset=100`, route => unavailable
    ? route.fulfill({ status: 503, json: { detail: 'Unavailable' } })
    : route.fulfill({ json: [plan(PLAN_ID, 'analyze'), plan(SEARCH_ID, 'public_company_search')] }))
  await openGoalA(page)
  const more = page.getByRole('button', { name: 'Load older analysis and search plans' })
  await expect(page.getByLabel('Succeeded analysis')).toHaveCount(0)
  await more.click()
  await expect(page.getByRole('alert')).toContainText('503')
  await expect(more).toBeEnabled()
  unavailable = false
  await more.click()
  await expect(more).toHaveCount(0)
  await page.getByLabel('Succeeded analysis').selectOption(PLAN_ID)
  await expect(page.locator('.citation-card')).toHaveCount(2)
  await expect(page.locator('.citation-card').first()).toContainText('stop marketing')
  await expect(page.locator(`select option[value="${SEARCH_ID}"]`)).toHaveCount(1)
  await expect(page.getByRole('checkbox', { name: 'I confirm these records concern the same account' })).not.toBeChecked()
  await expect(page.getByRole('checkbox', { name: 'I confirm the later event followed the commitment taking effect' })).not.toBeChecked()
})

test('route fixture: loading plan history preserves confirmations and locks archive', async ({ page }) => {
  await mockWorkbench(page)
  const recent = [plan(PLAN_ID, 'analyze'), ...Array.from({ length: 99 }, (_, index) => plan(
    `12345678-1234-4234-8234-${String(index).padStart(12, '0')}`, 'analyze', { outcome: null, status: 'pending' },
  ))]
  await page.route(`**/api/goals/${GOAL_A.id}/outbound?limit=100`, route => route.fulfill({ json: recent }))
  let release!: () => void
  let arrived!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const started = new Promise<void>(resolve => { arrived = resolve })
  await page.route(`**/api/goals/${GOAL_A.id}/outbound?limit=100&offset=100`, async route => {
    arrived()
    await held
    await route.fulfill({ json: [plan(PLAN_ID, 'analyze'), plan(SEARCH_ID, 'public_company_search')] })
  })
  await openGoalA(page)
  await page.getByText('Download & case tools', { exact: true }).click()
  await page.getByLabel('Succeeded analysis').selectOption(PLAN_ID)
  const identity = page.getByRole('checkbox', { name: 'I confirm these records concern the same account' })
  const chronology = page.getByRole('checkbox', { name: 'I confirm the later event followed the commitment taking effect' })
  await identity.check()
  await chronology.check()
  await page.getByRole('checkbox', { name: 'I understand this download includes original files and is not encrypted' }).check()
  try {
    await page.getByRole('button', { name: 'Load older analysis and search plans' }).click()
    await started
    await expect(page.getByRole('button', { name: 'Download case ZIP' })).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Create comparison', exact: true })).toBeDisabled()
  } finally { release() }
  await expect(page.getByRole('button', { name: 'Load older analysis and search plans' })).toHaveCount(0)
  await expect(page.getByLabel('Succeeded analysis')).toHaveValue(PLAN_ID)
  await expect(page.locator(`select option[value="${PLAN_ID}"]`)).toHaveCount(1)
  await expect(identity).toBeChecked()
  await expect(chronology).toBeChecked()
  await expect(page.getByRole('button', { name: 'Create comparison', exact: true })).toBeEnabled()
  await page.getByLabel('Succeeded analysis').selectOption('')
  await expect(identity).not.toBeChecked()
  await expect(chronology).not.toBeChecked()
})

test('route fixture: a late plan history page cannot populate another goal', async ({ page }) => {
  await mockWorkbench(page)
  const recent = Array.from({ length: 100 }, (_, index) => plan(
    `12345678-1234-4234-8234-${String(index).padStart(12, '0')}`, 'analyze', { outcome: null, status: 'pending' },
  ))
  await page.route(`**/api/goals/${GOAL_A.id}/outbound?limit=100`, route => route.fulfill({ json: recent }))
  let release!: () => void
  let arrived!: () => void
  let completed!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const started = new Promise<void>(resolve => { arrived = resolve })
  const settled = new Promise<void>(resolve => { completed = resolve })
  await page.route(`**/api/goals/${GOAL_A.id}/outbound?limit=100&offset=100`, async route => {
    arrived()
    await held
    await route.fulfill({ json: [plan(PLAN_ID, 'analyze')] }).catch(() => {})
    completed()
  })
  await openGoalA(page)
  try {
    await page.getByRole('button', { name: 'Load older analysis and search plans' }).click()
    await started
    await page.goto('/#goal')
    await page.getByRole('article').filter({ hasText: 'Fixture Empty Shop' }).getByRole('button', { name: 'Use', exact: true }).click()
    await page.goto('/#follow-up')
    await expect(page.locator('.bench-goal')).toContainText('Fixture Empty Shop')
  } finally { release() }
  await settled
  await expect(page.getByLabel('Succeeded analysis')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Load older analysis and search plans' })).toHaveCount(0)
  await page.getByText('Download & case tools', { exact: true }).click()
  await expect(page.getByRole('checkbox', { name: 'I understand this download includes original files and is not encrypted' })).toBeEnabled()
})

test('route fixture: older comparisons remain selectable after the first page', async ({ page }) => {
  const recent = Array.from({ length: 100 }, (_, index) => ({
    ...check('possible_conflict', `Recent synthetic comparison ${index}.`),
    id: `12345678-1234-4234-8234-${String(index).padStart(12, '0')}`,
  }))
  const older = { ...check('no_conflict_observed', 'Older service notification.'), id: 'abcdefab-cdef-4abc-8def-abcdefabcdef' }
  await mockWorkbench(page, { checks: recent })
  await page.route(`**/api/goals/${GOAL_A.id}/checks?limit=100&offset=100`, route => route.fulfill({ json: [older] }))
  await openGoalA(page)
  const list = page.locator('.case-history')
  await expect(list.getByRole('article')).toHaveCount(100)
  await list.getByRole('button', { name: 'Load older comparisons', exact: true }).click()
  await expect(list.getByRole('article')).toHaveCount(101)
  await list.getByRole('article').filter({ hasText: 'No conflict observed' }).getByRole('button', { name: 'Select', exact: true }).click()
  await expect(page.getByText('Older service notification.')).toBeVisible()
})

for (const duplicate of [false, true]) {
  test(`route fixture: comparison pagination rebases after ${duplicate ? 'an existing result' : 'a new result'}`, async ({ page }) => {
    const recent = Array.from({ length: 100 }, (_, index) => ({
      ...check('possible_conflict', `Recent comparison ${index}.`),
      id: `12345678-1234-4234-8234-${String(index).padStart(12, '0')}`,
    }))
    const older = { ...check('no_conflict_observed', 'Historical service notice.'), id: 'abcdefab-cdef-4abc-8def-abcdefabcdef' }
    const added = check('cannot_check', 'New unconfirmed comparison.')
    const stored = [...recent, older]
    await mockWorkbench(page)
    await page.route(`**/api/goals/${GOAL_A.id}/checks?limit=100`, route => route.fulfill({ json: stored.slice(0, 100) }))
    await page.route(`**/api/goals/${GOAL_A.id}/checks`, route => {
      if (!duplicate) stored.unshift(added)
      return route.fulfill({ status: 201, json: duplicate ? older : added })
    })
    let unavailable = true
    await page.route(`**/api/goals/${GOAL_A.id}/checks?limit=100&offset=100`, route => unavailable
      ? route.fulfill({ status: 503, json: { detail: 'Unavailable' } })
      : route.fulfill({ json: stored.slice(100) }))
    await openGoalA(page)
    await openBuilder(page)
    await page.getByLabel('Succeeded analysis').selectOption(PLAN_ID)
    await page.getByRole('button', { name: 'Create comparison', exact: true }).click()
    const list = page.locator('.case-history')
    await expect(list.getByRole('article')).toHaveCount(101)
    await list.getByRole('button', { name: 'Load older comparisons' }).click()
    await expect(list.getByRole('alert')).toContainText('503')
    await expect(page.getByText(duplicate ? older.reason : added.reason, { exact: true })).toBeVisible()
    unavailable = false
    await list.getByRole('button', { name: 'Load older comparisons' }).click()
    await expect(list.getByRole('article')).toHaveCount(stored.length)
    await expect(list.getByRole('button', { name: 'Load older comparisons' })).toHaveCount(0)
    await list.getByRole('article').filter({ hasText: 'No conflict observed' }).getByRole('button', { name: 'Select', exact: true }).click()
    await expect(page.getByText(older.reason, { exact: true })).toBeVisible()
  })
}
