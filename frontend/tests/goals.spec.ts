import { expect, test } from '@playwright/test'

test('save a synthetic goal, retain its scopes after reload, make no external page requests', async ({ page }, testInfo) => {
  const external: string[] = []
  page.on('request', request => {
    if (!['127.0.0.1', 'localhost'].includes(new URL(request.url()).hostname)) external.push(request.url())
  })
  await page.goto('/#goal')
  await expect(page.getByRole('heading', { name: 'Who you watch', exact: true })).toBeVisible()
  await expect(page.getByText('No companies yet.')).toBeVisible()
  await page.getByLabel('Company', { exact: true }).fill('Synthetic Browser Shop')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('Saved')
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Synthetic Browser Shop' })).toBeVisible()
  await expect(page.locator('article')).toContainText('Marketing emails')
  expect(external).toEqual([])
  await page.screenshot({ path: testInfo.outputPath('goal-saved.png'), fullPage: true })
})

test('API failure stays visible and does not claim a goal was saved', async ({ page }) => {
  await page.goto('/#goal')
  await page.getByLabel('Company', { exact: true }).fill('Failure Shop')
  await page.route('**/api/goals', route => route.request().method() === 'POST'
    ? route.fulfill({ status: 503, body: 'Unavailable' }) : route.continue())
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('503')
  await expect(page.getByRole('status')).toHaveCount(0)
})

test('stop and keep chips toggle, and a custom item can be added before saving', async ({ page }) => {
  await page.goto('/#goal')
  await page.getByLabel('Company', { exact: true }).fill('Chip Shop')
  await page.getByRole('button', { name: 'Newsletters', exact: true }).click()
  await page.getByLabel('Keep: Add your own').fill('Loyalty points')
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Loyalty points', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('Saved')
  const goals = await (await page.request.get('/api/goals')).json() as { company: string; stop_scope: string[]; preserve_scope: string[] }[]
  const saved = goals.find(goal => goal.company === 'Chip Shop')!
  expect(saved.stop_scope).toEqual(['Marketing emails', 'Newsletters'])
  expect(saved.preserve_scope).toContain('Loyalty points')
})

test('evidence and follow-up stay labeled as synthetic and do not send', async ({ page }, testInfo) => {
  const external: string[] = []
  page.on('request', request => {
    if (!['127.0.0.1', 'localhost'].includes(new URL(request.url()).hostname)) external.push(request.url())
  })
  await page.goto('/#evidence')
  // Local mode opens only the real workbench; the static storyboard exists only in the public preview.
  await expect(page.getByText('Pick a goal on the Goal screen and press Use.')).toBeVisible()
  await expect(page.getByRole('radio', { name: 'Synthetic demo' })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('evidence-empty.png'), fullPage: true })
  await page.goto('/#follow-up')
  // Follow-up now has one local workflow, regardless of the evidence illustration toggle.
  await expect(page.getByRole('heading', { name: 'Follow-up', exact: true })).toBeVisible()
  await expect(page.getByRole('radio', { name: 'Synthetic demo' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Send draft', exact: true })).toHaveCount(0)
  expect(external).toEqual([])
  await page.screenshot({ path: testInfo.outputPath('follow-up.png'), fullPage: true })
})

test('an active goal older than the first list page survives reload', async ({ page, request }) => {
  const create = async (company: string) => {
    const response = await request.post('/api/goals', {
      headers: { 'X-Traceback-Client': 'local-ui' },
      data: { company, account_ref: 'synthetic', stop_scope: ['Marketing emails'], preserve_scope: ['Account access'], allowed_sources: ['manual_import'] },
    })
    expect(response.status()).toBe(201)
    return response.json()
  }
  const older = await create('Synthetic Older Active Goal')
  for (let index = 0; index < 51; index++) await create(`Synthetic Newer Goal ${index}`)
  await page.goto('/#goal')
  await page.evaluate(id => localStorage.setItem('traceback.active-goal', id), older.id)
  await page.goto('/#evidence')
  await page.reload()
  await expect(page.locator('.goal-pill')).toContainText('Synthetic Older Active Goal')
})

test('goal restoration preserves selection on temporary failure and clears a confirmed missing ID', async ({ page }) => {
  const id = 'be372727-bbca-4426-94ac-f1b94bb0ca90'
  await page.addInitScript(value => localStorage.setItem('traceback.active-goal', value), id)
  await page.route(`**/api/goals/${id}`, route => route.fulfill({ status: 503, json: { detail: 'Unavailable' } }))
  const failed = page.waitForResponse(response => response.url().endsWith(id) && response.status() === 503)
  await page.goto('/#goal')
  await failed
  expect(await page.evaluate(() => localStorage.getItem('traceback.active-goal'))).toBe(id)
  await page.unroute(`**/api/goals/${id}`)
  await page.reload()
  await expect.poll(() => page.evaluate(() => localStorage.getItem('traceback.active-goal'))).toBeNull()
})

test('load more goals keeps existing rows on failure and accounts for a newly saved goal', async ({ page, request }, testInfo) => {
  const oldest = `Synthetic Paging Oldest ${testInfo.repeatEachIndex}`
  const addition = `Synthetic Paging Local Addition ${testInfo.repeatEachIndex}`
  const newer = `Synthetic Paging Newer ${testInfo.repeatEachIndex}`
  const created = await request.post('/api/goals', {
    headers: { 'X-Traceback-Client': 'local-ui' },
    data: { company: oldest, account_ref: 'synthetic', stop_scope: ['Marketing emails'], preserve_scope: ['Account access'], allowed_sources: [] },
  })
  expect(created.status()).toBe(201)
  for (let index = 0; index < 51; index++) {
    expect((await request.post('/api/goals', {
      headers: { 'X-Traceback-Client': 'local-ui' },
      data: { company: `${newer} ${index}`, account_ref: 'synthetic', stop_scope: ['Marketing emails'], preserve_scope: ['Account access'], allowed_sources: [] },
    })).status()).toBe(201)
  }
  await page.goto('/#goal')
  await expect(page.getByRole('article')).toHaveCount(50)
  await page.getByLabel('Company', { exact: true }).fill(addition)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('article')).toHaveCount(51)
  await page.route('**/api/goals?*', route => route.fulfill({ status: 503, json: { detail: 'Unavailable' } }))
  await page.getByRole('button', { name: 'Load more goals' }).click()
  await expect(page.getByRole('alert')).toContainText('503')
  await expect(page.getByRole('article')).toHaveCount(51)
  await page.unroute('**/api/goals?*')
  const nextPage = page.waitForResponse(response => response.url().includes('offset=51') && response.status() === 200)
  await page.getByRole('button', { name: 'Load more goals' }).click()
  await nextPage
  await expect(page.getByRole('heading', { name: oldest, exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: `${newer} 0`, exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: addition, exact: true })).toHaveCount(1)
  await page.getByRole('article').filter({ hasText: oldest }).getByRole('button', { name: 'Use', exact: true }).click()
  await page.goto('/#evidence')
  await page.reload()
  await expect(page.locator('.goal-pill')).toContainText(oldest)
})
