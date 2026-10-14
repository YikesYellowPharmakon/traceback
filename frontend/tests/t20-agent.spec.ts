import { test, expect, type Page } from '@playwright/test'

const HEADERS = { 'X-Traceback-Client': 'local-ui' }

async function goal(page: Page, company: string) {
  const response = await page.request.post('/api/goals', { headers: HEADERS, data: {
    company, account_ref: 'synthetic', stop_scope: ['Marketing emails'], preserve_scope: ['Order receipts'],
    allowed_sources: ['manual_import'],
  } })
  return await response.json() as { id: string; company: string }
}

async function use(page: Page, company: string) {
  await page.goto('/#goal')
  await page.locator('.goal-row').filter({ hasText: company }).getByRole('button', { name: 'Use', exact: true }).click()
}

test('agent permission is explicit, budgeted and revocable through the real API', async ({ page }) => {
  const created = await goal(page, 'Permission Shop')
  await use(page, 'Permission Shop')
  await page.getByRole('link', { name: 'Agent', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Your agent, on your terms' })).toBeVisible()
  await expect(page.getByText('Without permission the agent stores mail locally and does nothing else.')).toBeVisible()
  await expect(page.getByText('Never included: sending anything to the company.')).toBeVisible()
  await page.getByRole('checkbox', { name: /Write follow-ups/ }).uncheck()
  await page.getByLabel('Calls per day').fill('3')
  await page.getByRole('button', { name: 'Allow the agent', exact: true }).click()
  await expect(page.getByText('0 of 3 calls used today.')).toBeVisible()
  const grants = await (await page.request.get(`/api/goals/${created.id}/grants`)).json()
  expect(grants[0].purposes).toEqual(['analyze', 'public_company_search', 'select_contact'])
  await expect(page.getByText('classify_message', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Revoke permission' }).click()
  await expect(page.getByRole('button', { name: 'Allow the agent', exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'Today', exact: true }).click()
  await expect(page.getByText('Agent permission revoked').first()).toBeVisible()
})

test('memory can be added, edited and forgotten', async ({ page }) => {
  await page.goto('/#memory')
  await page.getByLabel('Add a preference').fill('Always keep security notices.')
  await page.getByRole('button', { name: 'Remember', exact: true }).click()
  const row = page.locator('.ag-memory').first()
  await expect(row).toContainText('Always keep security notices.')
  await row.getByRole('button', { name: 'Edit', exact: true }).click()
  await row.getByLabel('Edit memory').fill('Keep security notices and invoices.')
  await row.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Keep security notices and invoices.')).toBeVisible()
  page.once('dialog', dialog => void dialog.accept())
  await page.locator('.ag-memory').filter({ hasText: 'Keep security notices and invoices.' }).getByRole('button', { name: 'Forget' }).click()
  await expect(page.getByText('Keep security notices and invoices.')).toHaveCount(0)
})

test('route fixture: needs-you cards confirm a contact and approve a Nemotron draft without sending', async ({ page }) => {
  const created = await goal(page, 'Fixture Shop')
  const base = `/api/goals/${created.id}`
  const now = new Date().toISOString()
  const contact = { id: '11111111-1111-4111-8111-111111111111', goal_id: created.id, kind: 'contact_candidate',
    title: 'Confirm the official privacy contact', detail: 'Published on the company domain. Only you can confirm it.',
    skill: 'find_official_contact', plan_ids: [], evidence_ids: [], data: { found: true, url: 'https://www.fixture.example/privacy',
      official_domain: 'fixture.example', search_plan_id: '22222222-2222-4222-8222-222222222222', reason: 'x' },
    needs_action: true, resolved_at: null, created_at: now, check_id: null, draft_id: null }
  const draftEvent = { ...contact, id: '33333333-3333-4333-8333-333333333333', kind: 'draft_ready', title: 'A follow-up is ready for your review',
    detail: 'Nothing is sent until you approve and export it.', skill: 'draft_followup', data: {},
    draft_id: '44444444-4444-4444-8444-444444444444' }
  const draft = { id: draftEvent.draft_id, goal_id: created.id, version: 1, recipient_url: 'https://www.fixture.example/privacy',
    body: 'Subject: Question\n\nHello privacy team,\n\nPlease explain.\n', evidence_ids: [], status: 'draft',
    approved_content_sha256: null, generated_by: 'nemotron', generation_plan_id: null, check_id: contact.id, contact_id: contact.id,
    content_sha256: 'a'.repeat(64), created_at: now, warning: 'Draft only.' }
  let verified: unknown = null
  let approved: unknown = null
  await page.route('**/api/activity?*', route => route.fulfill({ json: [contact, draftEvent] }))
  await page.route(`**${base}/contacts/verify`, async route => { verified = route.request().postDataJSON(); await route.fulfill({ status: 201, json: {} }) })
  await page.route(`**${base}/drafts/${draft.id}`, route => route.fulfill({ json: draft }))
  await page.route(`**${base}/drafts/${draft.id}/approve`, async route => { approved = route.request().postDataJSON(); await route.fulfill({ json: { ...draft, status: 'approved', approved_content_sha256: draft.content_sha256 } }) })
  await page.route(`**${base}/drafts/${draft.id}/export`, route => route.fulfill({ body: draft.body, contentType: 'text/plain',
    headers: { 'content-disposition': 'attachment; filename="follow-up.txt"' } }))
  await page.goto('/#today')
  const needs = page.getByRole('region', { name: 'Needs you' })
  await expect(needs.getByText('https://www.fixture.example/privacy')).toBeVisible()
  await needs.getByRole('button', { name: 'This is their official page' }).click()
  await expect.poll(() => verified).toEqual({ search_plan_id: '22222222-2222-4222-8222-222222222222',
    url: 'https://www.fixture.example/privacy', official_domain: 'fixture.example', user_confirmed_official: true })
  await needs.getByRole('button', { name: 'Review draft' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('NVIDIA Nemotron, with excerpts and recipient added by Traceback')).toBeVisible()
  await expect(dialog.getByText('Traceback never sends it')).toBeVisible()
  const download = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'Approve and export' }).click()
  expect((await download).suggestedFilename()).toBe('follow-up.txt')
  expect(approved).toEqual({ version: 1, content_sha256: 'a'.repeat(64) })
  await expect(dialog.getByText('Exported. Nothing was sent.')).toBeVisible()
  await expect(page.getByRole('button', { name: /^Send/ })).toHaveCount(0)
})

test('case page shows the empty agent state and phone layout fits', async ({ page }) => {
  await goal(page, 'Case Shop')
  await use(page, 'Case Shop')
  await page.getByRole('link', { name: 'Case', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Case Shop' })).toBeVisible()
  await expect(page.getByText('Agent not allowed')).toBeVisible()
  await expect(page.getByText('No promise on file yet.', { exact: false })).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('new goals start from the remembered default until it is forgotten', async ({ page }) => {
  await page.request.post('/api/goals', { headers: HEADERS, data: {
    company: 'Prefill Shop', account_ref: 'synthetic', stop_scope: ['Newsletters', 'SMS offers'],
    preserve_scope: ['Invoices'], allowed_sources: [] } })
  await page.goto('/#goal')
  await expect(page.locator('#goal-stop')).toHaveValue('Newsletters\nSMS offers')
  await expect(page.locator('#goal-keep')).toHaveValue('Invoices')
  await expect(page.getByText('Pre-filled from Memory (your last goal).', { exact: false })).toBeVisible()
  const memory = await (await page.request.get('/api/memory')).json() as { id: string; data: { type?: string } }[]
  const item = memory.find(entry => entry.data.type === 'default_scopes')!
  await page.request.delete(`/api/memory/${item.id}`, { headers: HEADERS })
  await page.reload()
  await expect(page.locator('#goal-stop')).toHaveValue('Marketing emails')
  await expect(page.getByText('Pre-filled from Memory', { exact: false })).toHaveCount(0)
})
