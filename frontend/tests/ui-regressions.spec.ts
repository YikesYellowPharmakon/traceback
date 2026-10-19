import { test, expect } from '@playwright/test'

test('modal contains keyboard focus and restores its trigger after Escape', async ({ page }) => {
  const goal = await (await page.request.post('/api/goals', { headers: { 'X-Traceback-Client': 'local-ui' }, data: {
    company: 'Modal Focus Shop', account_ref: 'x', stop_scope: ['Marketing emails'], preserve_scope: ['Order receipts'], allowed_sources: [] } })).json()
  const now = new Date().toISOString()
  const draftId = '44444444-4444-4444-8444-444444444444'
  await page.route('**/api/activity?*', route => route.fulfill({ json: [{ id: '33333333-3333-4333-8333-333333333333', goal_id: goal.id,
    kind: 'draft_ready', title: 'A follow-up is ready for your review', detail: 'x', skill: 'draft_followup', plan_ids: [], evidence_ids: [],
    data: {}, needs_action: true, resolved_at: null, created_at: now, check_id: null, draft_id: draftId }] }))
  await page.route(`**/api/goals/${goal.id}/drafts/${draftId}`, route => route.fulfill({ json: { id: draftId, goal_id: goal.id, version: 1,
    recipient_url: 'https://www.modal.example/privacy', body: 'Subject: x\n\nHello', evidence_ids: [], status: 'draft',
    approved_content_sha256: null, generated_by: 'nemotron', generation_plan_id: null, check_id: draftId, contact_id: draftId,
    content_sha256: 'a'.repeat(64), created_at: now, warning: 'Draft only.' } }))
  await page.goto('/#today')
  const trigger = page.getByRole('button', { name: 'Review', exact: true })
  await trigger.click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeFocused()
  await expect(dialog.getByRole('button', { name: 'Approve and export', exact: true })).toBeVisible()
  await page.keyboard.press('Shift+Tab')
  await expect(dialog.getByRole('button', { name: 'Approve and export', exact: true })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(trigger).toBeFocused()
})
