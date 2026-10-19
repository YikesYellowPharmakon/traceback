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
  await expect(page.getByRole('heading', { name: 'Agent off' })).toBeVisible()
  await expect(page.getByText('It never sends anything to a company.')).toBeVisible()
  await page.getByRole('button', { name: 'Write drafts', exact: true }).click()
  for (let n = 0; n < 9; n++) await page.getByRole('button', { name: 'Fewer', exact: true }).click()
  await expect(page.locator('output')).toHaveText('3')
  await page.getByRole('switch', { name: 'Turn on' }).click()
  await expect(page.getByText('0 of 3 calls today')).toBeVisible()
  const grants = await (await page.request.get(`/api/goals/${created.id}/grants`)).json()
  expect(grants[0].purposes).toEqual(['analyze', 'public_company_search', 'select_contact'])
  await expect(page.getByText('Read mail', { exact: true })).toBeVisible()
  await page.getByRole('switch', { name: 'Turn off' }).click()
  await expect(page.getByRole('switch', { name: 'Turn on' })).toBeVisible()
  expect((await (await page.request.get(`/api/goals/${created.id}/grants`)).json())[0].status).toBe('revoked')
})

test('memory can be added, edited and forgotten', async ({ page }) => {
  await page.goto('/#memory')
  await page.getByLabel('Add a rule').fill('Always keep security notices.')
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await page.getByRole('button', { name: 'Edit: Always keep security notices.' }).click()
  await page.getByLabel('Edit', { exact: true }).fill('Keep security notices and invoices.')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Edit: Keep security notices and invoices.' })).toBeVisible()
  page.once('dialog', dialog => void dialog.accept())
  await page.getByRole('button', { name: 'Forget: Keep security notices and invoices.' }).click()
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
  await expect(page.getByRole('heading', { name: '2 things need you' })).toBeVisible()
  const ask = page.getByRole('article', { name: 'Is this their privacy page?' })
  await expect(ask.getByText('www.fixture.example/privacy')).toBeVisible()
  await ask.getByRole('button', { name: 'Yes, that’s it' }).click()
  await expect.poll(() => verified).toEqual({ search_plan_id: '22222222-2222-4222-8222-222222222222',
    url: 'https://www.fixture.example/privacy', official_domain: 'fixture.example', user_confirmed_official: true })
  await page.getByRole('button', { name: 'Review', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('Written by NVIDIA Nemotron', { exact: false })).toBeVisible()
  await expect(dialog.getByText('Traceback never sends it', { exact: false })).toBeVisible()
  const download = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'Approve and export' }).click()
  expect((await download).suggestedFilename()).toBe('follow-up.txt')
  expect(approved).toEqual({ version: 1, content_sha256: 'a'.repeat(64) })
  await expect(dialog.getByText('Exported. Nothing was sent.')).toBeVisible()
  await expect(page.getByRole('button', { name: /^Send/ })).toHaveCount(0)
})

test('receipts page shows the agent-off state and phone layout fits', async ({ page }) => {
  await goal(page, 'Case Shop')
  await use(page, 'Case Shop')
  await page.getByRole('link', { name: 'Receipts', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Case Shop' })).toBeVisible()
  await expect(page.getByText('Agent off')).toBeVisible()
  await expect(page.getByText('No promise yet.')).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('new goals start from the remembered default until it is forgotten', async ({ page }) => {
  await page.request.post('/api/goals', { headers: HEADERS, data: {
    company: 'Prefill Shop', account_ref: 'synthetic', stop_scope: ['Newsletters', 'SMS offers'],
    preserve_scope: ['Invoices'], allowed_sources: [] } })
  await page.goto('/#goal')
  const stop = page.getByRole('group', { name: 'Stop' }), keep = page.getByRole('group', { name: 'Keep' })
  await expect(stop.getByRole('button', { name: 'Newsletters', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(stop.getByRole('button', { name: 'Marketing emails', exact: true })).toHaveAttribute('aria-pressed', 'false')
  await expect(keep.getByRole('button', { name: 'Invoices', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByText('Pre-filled from Memory', { exact: false })).toBeVisible()
  const memory = await (await page.request.get('/api/memory')).json() as { id: string; data: { type?: string } }[]
  const item = memory.find(entry => entry.data.type === 'default_scopes')!
  await page.request.delete(`/api/memory/${item.id}`, { headers: HEADERS })
  await page.reload()
  await expect(stop.getByRole('button', { name: 'Marketing emails', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByText('Pre-filled from Memory', { exact: false })).toHaveCount(0)
})
