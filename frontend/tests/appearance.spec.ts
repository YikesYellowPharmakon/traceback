import { test, expect } from '@playwright/test'

test('today navigation and themes never write case data; appearance persists on mobile', async ({ page }, testInfo) => {
  let writes = 0
  page.on('request', request => { if (request.url().includes('/api/') && request.method() !== 'GET') writes++ })
  await page.goto('/#home')
  await expect(page.getByRole('heading', { name: 'While you were away' })).toBeVisible()
  await page.getByRole('button', { name: '☀ Day', exact: true }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'latte')
  await page.screenshot({ path: testInfo.outputPath('latte-desktop.png') })
  await page.getByRole('button', { name: '☾ Night', exact: true }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'hackerman')
  await page.reload()
  await expect(page.getByRole('button', { name: '☾ Night', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await page.screenshot({ path: testInfo.outputPath('hackerman-desktop.png') })
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('hackerman-phone.png'), fullPage: true })
  await page.getByRole('button', { name: '☀ Day', exact: true }).click()
  await page.screenshot({ path: testInfo.outputPath('latte-phone.png'), fullPage: true })
  await page.getByRole('link', { name: 'Goal', exact: true }).click()
  await expect(page.getByLabel('Company', { exact: true })).toBeVisible()
  expect(writes).toBe(0)
})
