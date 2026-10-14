import { expect, test, type Page } from '@playwright/test'
import { openAudit, revealOutbound } from './helpers'

/* Real local API (T05 outbound routes). A public-company search preview needs no key and makes no network call. */

async function useNewGoal(page: Page, company: string) {
  await page.goto('/#goal')
  await page.getByLabel('Company', { exact: true }).fill(company)
  await page.getByLabel('Allow manually selected files').check()
  await page.getByRole('button', { name: 'Save goal locally' }).click()
  await expect(page.getByRole('status')).toContainText('Goal saved locally')
  await page.getByRole('article').filter({ hasText: company }).getByRole('button', { name: 'Use', exact: true }).click()
  await expect(page.getByRole('article').filter({ hasText: company })).toContainText('In use')
}

test('create, approve, revoke a search preview against the real API; audit shows real states; nothing executes', async ({ page }, testInfo) => {
  const external: string[] = []
  const executes: string[] = []
  page.on('request', request => {
    const url = new URL(request.url())
    if (!['127.0.0.1', 'localhost'].includes(url.hostname)) external.push(request.url())
    if (url.pathname.endsWith('/execute')) executes.push(request.url())
  })
  await useNewGoal(page, 'Outbound Shop')
  await page.goto('/#follow-up')
  await revealOutbound(page)
  await openAudit(page)
  await expect(page.getByRole('heading', { name: 'Build an outbound preview' })).toBeVisible()
  await expect(page.getByText('No plans yet.')).toBeVisible()
  await expect(page.getByText('No outbound events for this goal.')).toBeVisible()

  // No NVIDIA model on the test server: analysis stays unavailable with a reason, no invented model ID.
  await expect(page.getByRole('button', { name: 'Create analysis preview' })).toBeDisabled()
  await expect(page.getByText('No NVIDIA model is configured on the local API')).toBeVisible()

  await page.getByRole('button', { name: 'Create search preview' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Preview created. Nothing was sent.' })).toBeVisible()
  const plan = page.locator('.plan').filter({ hasText: 'tavily' })
  await expect(plan).toHaveCount(1)
  await expect(plan).toContainText('Pending authorization')
  await expect(plan).toContainText('Not started')
  const detail = page.locator('.plan-detail')
  await expect(detail).toContainText('v1')  // Authorization version lives in the detail panel.
  await expect(detail).toContainText('https://api.tavily.com/search')
  await expect(detail).toContainText('Outbound Shop official privacy contact')
  await expect(detail).toContainText('Review every byte')
  await expect(detail.locator('code.hash').nth(1)).toHaveText(/^[a-f0-9]{64}$/)
  await expect(page.locator('.audit')).toContainText('Created')
  await page.screenshot({ path: testInfo.outputPath('outbound-pending.png'), fullPage: true })

  // A stale decision is rejected with 409 and the plan is reloaded, not retried.
  await page.route('**/outbound/*/approve', route => route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ detail: 'authorization_conflict' }) }), { times: 1 })
  await detail.getByRole('button', { name: 'Approve one dispatch' }).click()
  await expect(detail.locator('[role=alert]')).toContainText('409')
  await expect(detail).toContainText('Pending authorization')
  await expect(detail.locator('[role=status]')).toHaveCount(0)

  await detail.getByRole('button', { name: 'Approve one dispatch' }).click()
  await expect(detail.locator('[role=status]')).toContainText('Approved on the server')
  await expect(detail).toContainText('v2')
  await expect(plan).toContainText('Approved')
  await expect(detail.getByRole('button', { name: 'Approve one dispatch' })).toHaveCount(0)
  await expect(page.locator('.audit li').filter({ hasText: 'Approved' })).toHaveCount(1)

  await detail.getByRole('button', { name: 'Revoke', exact: true }).click()
  await expect(detail.locator('[role=status]')).toContainText('Revoked on the server')
  await expect(detail).toContainText('v3')
  await expect(plan).toContainText('Revoked')
  await expect(detail.getByRole('button', { name: 'Revoke', exact: true })).toHaveCount(0)
  await expect(page.locator('.audit li').filter({ hasText: 'Revoked' })).toHaveCount(1)
  await expect(page.locator('.audit li')).toHaveCount(3)

  // Persisted: reload reads plan and audit from the API again.
  await page.reload()
  await revealOutbound(page)
  await expect(page.locator('.plan').filter({ hasText: 'tavily' })).toContainText('Revoked')
  await expect(page.locator('.audit li')).toHaveCount(3)
  await page.screenshot({ path: testInfo.outputPath('outbound-revoked.png'), fullPage: true })

  expect(executes).toEqual([])
  expect(external).toEqual([])
})
