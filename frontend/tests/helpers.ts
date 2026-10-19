import { type Page } from '@playwright/test'

/* Outbound plans and their audit trail live on their own page. */
export async function revealOutbound(page: Page) {
  // In-page navigation keeps selected excerpts, which live in memory.
  await page.evaluate(() => { window.location.hash = '#outbound' })
}

/* The audit log is folded under the plans; open it before reading its rows. */
export async function openAudit(page: Page) {
  const fold = page.locator('.audit-panel details')
  if (await fold.getAttribute('open') === null) await fold.locator('summary').click()
}

/* The comparison form is folded once the goal has a comparison. */
export async function openBuilder(page: Page) {
  const toggle = page.getByRole('button', { name: 'New comparison', exact: true })
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
}

/* Follow-up shows one step at a time; open the step before touching its controls. */
export async function openStep(page: Page, step: 'Compare evidence' | 'Review contact' | 'Review draft') {
  await page.getByRole('tab', { name: new RegExp(`^${step}`) }).click()
}
