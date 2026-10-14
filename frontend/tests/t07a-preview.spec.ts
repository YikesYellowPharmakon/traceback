import { expect, test } from '@playwright/test'

/*
 * FRONTEND TEST WITH ROUTE MOCKS. The real public-preview server behaviour (403 on writes, no database read)
 * is covered by backend/tests/test_preview.py. Here Playwright fulfils /api/capabilities and /api/goals with the
 * fixed preview shapes so the UI's disabled controls and explanations can be checked without TRACEBACK_PREVIEW.
 */

const PREVIEW_GOAL = {
  id: '00000000-0000-4000-8000-000000000001', version: 1,
  company: 'Example Shop (synthetic preview)', account_ref: 'synthetic-preview-account',
  stop_scope: ['Marketing emails'], preserve_scope: ['Account access', 'Order receipts', 'Security notices'],
  allowed_sources: [], created_at: '2026-09-14T00:00:00Z',
}
const PREVIEW_CAPS = {
  mode: 'public_synthetic_preview', goal_writes: false, evidence_import: false, persistent_storage: false, cloud_enabled: false,
  providers: [
    { provider: 'nebius', configured: false, preview_available: false, dispatch_enabled: false, live_validation: 'not_recorded' },
    { provider: 'tavily', configured: false, preview_available: false, dispatch_enabled: false, live_validation: 'not_recorded' },
  ],
  warning: 'Read-only public fixtures. Imports, saved changes and provider calls are unavailable.',
}

test.beforeEach(async ({ page }) => {
  await page.route('**/api/capabilities', route => route.fulfill({ json: PREVIEW_CAPS }))
  await page.route('**/api/goals', route => route.request().method() === 'GET'
    ? route.fulfill({ json: [PREVIEW_GOAL] })
    : route.fulfill({ status: 403, json: { detail: 'Public preview is read-only. Use the local app for imports and saved goals.' } }))
  await page.route('**/api/goals/*/**', route => route.fulfill({ status: route.request().method() === 'GET' ? 404 : 403, json: { detail: 'Not available in public preview' } }))
})

test('public preview capabilities disable every write and explain the local app', async ({ page }) => {
  await page.goto('/#goal')
  await expect(page.getByText('Read-only public preview.')).toBeVisible()
  await expect(page.getByText('This form is disabled in the public preview.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Save goal locally' })).toBeDisabled()
  await expect(page.getByLabel('Company', { exact: true })).toBeDisabled()
  await expect(page.getByText('Fixed preview fixtures')).toBeVisible()
  await expect(page.getByText('your goals are saved on this machine')).toHaveCount(0)
  await expect(page.getByText('Local database available')).toHaveCount(0)
  await expect(page.locator('footer')).toContainText('Read-only public fixtures')

  await page.getByRole('article').filter({ hasText: 'Example Shop (synthetic preview)' }).getByRole('button', { name: 'Inspect' }).click()
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Save as new goal' })).toBeDisabled()
  await page.getByRole('button', { name: 'Close', exact: true }).click()

  await page.goto('/#evidence')
  // Preview lands on the labeled synthetic demo; the local workbench only explains itself.
  await expect(page.getByRole('radio', { name: 'Synthetic demo' })).toBeChecked()
  await expect(page.getByText('Synthetic demo / Not connected')).toBeVisible()
  await page.getByRole('radio', { name: 'Local API' }).click()
  await expect(page.getByText('File import and evidence reads are disabled in the public preview.')).toBeVisible()
  await expect(page.getByLabel('Synthetic .eml or .txt')).toHaveCount(0)

  await page.goto('/#outbound')
  await expect(page.getByText('Plans, approvals, comparisons, drafts and export are disabled in the public preview.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Approve one dispatch' })).toHaveCount(0)
  await page.goto('/#follow-up')
  await expect(page.getByText('Comparisons, contact review, draft approval, export and case download are disabled')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Approve one dispatch' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Create search preview' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Create comparison' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Approve draft' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Export text' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Download case ZIP' })).toHaveCount(0)
})

test('capabilities failure keeps writes disabled and offers retry', async ({ page }) => {
  await page.route('**/api/capabilities', route => route.fulfill({ status: 503, json: { detail: 'down' } }))
  await page.goto('/#goal')
  await expect(page.getByRole('alert')).toContainText('Capabilities unavailable')
  await expect(page.getByRole('button', { name: 'Save goal locally' })).toBeDisabled()
  await page.route('**/api/capabilities', route => route.fulfill({ json: { ...PREVIEW_CAPS, mode: 'local_synthetic', goal_writes: true, evidence_import: true, persistent_storage: true } }))
  await page.getByRole('button', { name: 'Retry' }).click()
  await expect(page.getByText('Local synthetic mode')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Save goal locally' })).toBeEnabled()
})
