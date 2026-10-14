import { expect, test } from '@playwright/test'

test('synthetic API ignores parent runtime provider and access configuration', async ({ request }) => {
  const response = await request.get('/api/capabilities')
  expect(response.status()).toBe(200)
  const capabilities = await response.json()
  expect(capabilities.mode).toBe('local_synthetic')
  expect(capabilities.cloud_enabled).toBe(false)
  expect(capabilities.goal_writes).toBe(true)
  expect(capabilities.providers).toHaveLength(2)
  for (const provider of capabilities.providers) {
    expect(provider.configured).toBe(false)
    expect(provider.dispatch_enabled).toBe(false)
    expect(provider.live_validation).toBe('not_recorded')
  }
})
