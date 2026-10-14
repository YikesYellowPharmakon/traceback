import { expect, test } from '@playwright/test'

for (const timezoneId of ['America/Los_Angeles', 'Europe/Berlin']) {
  test.describe(timezoneId, () => {
    test.use({ timezoneId })
    test('calendar preview clamps month ends without timezone shifts', async ({ page }) => {
      await page.route('**/api/goals', route => route.fulfill({ json: [] }))
      await page.goto('/#goal')
      await page.getByText('Rights & calendar reference', { exact: true }).click()
      const input = page.getByLabel('Assumed receipt date')
      const dates = page.locator('.deadline-grid .readout-value')
      for (const [receipt, oneMonth, threeMonths] of [
        ['2026-01-31', '2026-02-28', '2026-04-30'],
        ['2024-01-31', '2024-02-29', '2024-04-30'],
        ['2026-09-14', '2026-10-14', '2026-12-14'],
        ['2026-12-31', '2027-01-31', '2027-03-31'],
      ]) {
        await input.fill(receipt)
        await expect(dates).toHaveText([oneMonth, threeMonths])
      }
      await input.fill('')
      await expect(dates).toHaveText(['—', '—'])
      await expect(page.locator('.deadline .chip')).toHaveText('—')
      await expect(page.locator('.deadline')).toContainText('Not a case deadline')
    })
  })
}

test('modal contains keyboard focus and restores its trigger after Escape', async ({ page }) => {
  await page.goto('/#goal')
  await page.getByLabel('Company', { exact: true }).fill('Modal Focus Shop')
  await page.getByRole('button', { name: 'Save goal locally' }).click()
  await page.reload()
  const trigger = page.getByRole('article').filter({ hasText: 'Modal Focus Shop' }).getByRole('button', { name: 'Inspect', exact: true })
  await trigger.click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(dialog.getByRole('button', { name: 'New goal', exact: true })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(trigger).toBeFocused()
})
