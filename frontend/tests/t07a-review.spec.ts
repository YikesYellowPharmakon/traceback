import { expect, test, type Page } from '@playwright/test'
import { openAudit, revealOutbound } from './helpers'

const headers = { 'X-Traceback-Client': 'local-ui' }

async function openPlans(page: Page, count = 1) {
  const created = await page.request.post('/api/goals', { headers, data: {
    company: 'Synthetic Review Shop', account_ref: 'synthetic-review',
    stop_scope: ['Marketing emails'], preserve_scope: ['Receipts'], allowed_sources: [],
  } })
  const goal = await created.json()
  for (let index = 0; index < count; index++) {
    const response = await page.request.post(`/api/goals/${goal.id}/outbound`, {
      headers, data: { purpose: 'public_company_search', public_company: goal.company },
    })
    expect(response.status()).toBe(201)
  }
  await page.addInitScript(id => localStorage.setItem('traceback.active-goal', id), goal.id)
  await page.goto('/#follow-up')
  await revealOutbound(page)
  await expect(page.locator('.plan')).toHaveCount(Math.min(count, 100))
  await page.locator('.plan').first().getByRole('button', { name: 'Select', exact: true }).click()
  return goal
}

test('a lost approval response body refreshes the stored decision without resending', async ({ page }) => {
  await page.addInitScript(() => {
    const original = window.fetch.bind(window)
    let interrupted = false
    window.fetch = async (input, init) => {
      const response = await original(input, init)
      if (!interrupted && String(input).endsWith('/approve') && init?.method === 'POST') {
        interrupted = true
        response.json = async () => { throw new DOMException('Synthetic interrupted body', 'TimeoutError') }
      }
      return response
    }
  })
  let approvals = 0
  page.on('request', request => { if (new URL(request.url()).pathname.endsWith('/approve')) approvals++ })
  await openPlans(page)
  const detail = page.locator('.plan-detail')
  await detail.getByRole('button', { name: 'Approve one dispatch' }).click()
  await expect(detail.locator('.chip-approved')).toBeVisible()
  await expect(detail.getByRole('button', { name: 'Approve one dispatch' })).toHaveCount(0)
  await expect(detail.locator('[role=status]')).toHaveCount(0)
  expect(approvals).toBe(1)
})

test('plan selection stays fixed while its approval is in flight', async ({ page }) => {
  await openPlans(page, 2)
  let release!: () => void
  let intercepted = false
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route('**/outbound/*/approve', async route => {
    intercepted = true
    await held
    await route.continue()
  })
  try {
    await page.locator('.plan-detail').getByRole('button', { name: 'Approve one dispatch' }).click()
    await expect.poll(() => intercepted).toBe(true)
    await expect(page.locator('.plan').last().getByRole('button', { name: 'Select', exact: true })).toBeDisabled()
  } finally { release() }
  await expect(page.locator('.plan-detail .chip-approved')).toBeVisible()
})

test('a pending list refresh cannot race with creating another plan', async ({ page }) => {
  await openPlans(page)
  let release!: () => void
  let intercepted = false
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route('**/outbound?limit=100', async route => {
    intercepted = true
    await held
    await route.continue()
  })
  try {
    const list = page.locator('section.panel').filter({ has: page.getByRole('heading', { name: 'Plans for this goal', exact: true }) })
    await list.getByRole('button', { name: 'Refresh', exact: true }).click()
    await expect.poll(() => intercepted).toBe(true)
    await expect(page.getByRole('button', { name: 'Create search preview', exact: true })).toBeDisabled()
  } finally { release() }
  await expect(page.getByRole('button', { name: 'Create search preview', exact: true })).toBeEnabled()
})

test('real plan and audit history recover from page failure and preserve exact approval', async ({ page }) => {
  let dispatches = 0
  page.on('request', request => { if (new URL(request.url()).pathname.endsWith('/execute')) dispatches++ })
  const goal = await openPlans(page, 101)
  const list = page.locator('section.panel').filter({ has: page.getByRole('heading', { name: 'Plans for this goal', exact: true }) })
  const audit = page.locator('section.panel').filter({ has: page.getByRole('heading', { name: 'Audit', exact: true }) })
  await openAudit(page)
  await page.getByRole('button', { name: 'Create search preview', exact: true }).click()
  await expect(list.getByRole('article')).toHaveCount(101)
  let unavailable = true
  await page.route(`**/api/goals/${goal.id}/outbound?limit=100&offset=101`, route => unavailable
    ? route.fulfill({ status: 503, json: { detail: 'Unavailable' } }) : route.continue())
  await list.getByRole('button', { name: 'Load older analysis and search plans' }).click()
  await expect(list.getByRole('alert')).toContainText('503')
  await expect(list.getByRole('article')).toHaveCount(101)
  unavailable = false
  await list.getByRole('button', { name: 'Load older analysis and search plans' }).click()
  await expect(list.getByRole('article')).toHaveCount(102)
  await list.getByRole('article').last().getByRole('button', { name: 'Select', exact: true }).click()
  await page.locator('.plan-detail').getByRole('button', { name: 'Approve one dispatch' }).click()
  await expect(page.locator('.plan-detail .chip-approved')).toBeVisible()
  await expect(audit.locator('li')).toHaveCount(100)

  let release!: () => void
  let arrived!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const started = new Promise<void>(resolve => { arrived = resolve })
  await page.route(`**/api/goals/${goal.id}/outbound/audit?limit=100&offset=100`, async route => {
    arrived()
    await held
    await route.continue()
  })
  try {
    await audit.getByRole('button', { name: 'Load older audit events' }).click()
    await started
    await expect(audit.getByRole('button', { name: 'Refresh', exact: true })).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Create search preview', exact: true })).toBeDisabled()
    await expect(page.locator('.plan-detail').getByRole('button', { name: 'Revoke', exact: true })).toBeDisabled()
  } finally { release() }
  await expect(audit.locator('li')).toHaveCount(103)
  await expect(audit.getByRole('button', { name: 'Load older audit events' })).toHaveCount(0)
  const all = await (await page.request.get(`/api/goals/${goal.id}/outbound?limit=100&offset=100`)).json()
  expect(all.at(-1).status).toBe('approved')
  expect(all.at(-1).outcome).toBe('not_started')
  expect(dispatches).toBe(0)
})
