/** Real Vite proxy / FastAPI session recovery; only fresh synthetic credentials. */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { chromium, expect } = createRequire(path.join(root, 'frontend/package.json'))('@playwright/test')
const data = await mkdtemp(path.join(tmpdir(), 'traceback-dev-access-'))
const token = randomBytes(32).toString('hex')
const tokenFile = path.join(data, 'synthetic.key')
const children = []
let browser
function start(command, args, cwd, env, marker) {
  const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
  children.push(child)
  return new Promise((resolve, reject) => {
    let output = ''
    const timer = setTimeout(() => finish(new Error('Synthetic server startup timed out')), 15000)
    const onExit = () => finish(new Error('Synthetic server exited before binding'))
    const onError = () => finish(new Error('Synthetic server could not launch'))
    const onData = chunk => {
      output = (output + chunk.toString()).slice(-4096)
      if (output.includes(marker)) finish()
    }
    function finish(error) {
      clearTimeout(timer)
      child.off('exit', onExit)
      child.off('error', onError)
      child.stdout.off('data', onData)
      child.stderr.off('data', onData)
      error ? reject(error) : resolve()
    }
    child.on('exit', onExit)
    child.on('error', onError)
    child.stdout.on('data', onData)
    child.stderr.on('data', onData)
  })
}
try {
  await writeFile(tokenFile, token, { mode: 0o600 })
  // Through the interpreter: the venv's console scripts embed the directory the venv was created in.
  await start(path.join(root, '.venv/bin/python'), ['-m', 'uvicorn',
    'app.main:app', '--app-dir', 'backend', '--host', '127.0.0.1', '--port', '8000', '--no-access-log',
  ], root, {
    PATH: process.env.PATH, TMPDIR: data, PYTHONDONTWRITEBYTECODE: '1',
    TRACEBACK_DB_PATH: path.join(data, 'synthetic.sqlite'), TRACEBACK_LOCAL_TOKEN_FILE: tokenFile,
    TRACEBACK_CLOUD_ENABLED: '0', TRACEBACK_TRANSPORT: 'direct', TRACEBACK_PREVIEW: '0',
  }, 'Uvicorn running on http://127.0.0.1:8000')
  await start(process.execPath, ['node_modules/vite/bin/vite.js'], path.join(root, 'frontend'), {
    PATH: process.env.PATH, HOME: data, TMPDIR: data, NO_COLOR: '1',
  }, 'http://127.0.0.1:5173/')
  browser = await chromium.launch()
  const page = await browser.newPage()
  const base = 'http://127.0.0.1:5173'
  const errors = []
  let external = 0
  page.on('pageerror', error => errors.push(error.name))
  page.on('request', request => { if (new URL(request.url()).origin !== base) external++ })
  // The goal list is the first screen that reads the API; Overview is now the landing page.
  await page.goto(base + '/#goal')
  assert.equal((await page.request.get(base + '/api/capabilities')).status(), 401)
  await expect(page.locator('.banner').getByRole('link', { name: 'Unlock this browser' })).toBeVisible()
  await page.locator('.banner').getByRole('link', { name: 'Unlock this browser' }).click()
  await expect(page.getByRole('heading', { name: 'Unlock Traceback' })).toBeVisible()
  await page.getByLabel('Local access token').fill(token)
  await Promise.all([page.waitForURL(base + '/'), page.getByRole('button', { name: 'Unlock Traceback' }).click()])
  await page.getByRole('link', { name: 'Switch who you watch' }).click()
  await expect(page.getByRole('heading', { name: 'Who you watch' })).toBeVisible()
  await page.getByLabel('Company', { exact: true }).fill('Dev Access Shop')
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled()
  const caps = await page.request.get(base + '/api/capabilities')
  assert.equal(caps.status(), 200)
  assert.equal((await caps.json()).cloud_enabled, false)
  assert.equal((await page.request.post(base + '/local/lock', { headers: { Origin: 'https://example.test' } })).status(), 403)
  assert.equal((await page.request.get(base + '/api/goals')).status(), 200)
  assert.equal(await page.evaluate(() => document.cookie.includes('traceback_local_session')), false)
  const storage = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))
  assert.equal(storage.includes(token), false)
  // Revoke the session while the form remains open, reproducing an expired write.
  assert.equal((await page.request.post(base + '/local/lock')).status(), 200)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  const expired = page.locator('.new-goal').getByRole('alert').getByRole('link', { name: 'Unlock this browser' })
  await expect(expired).toBeVisible()
  await expired.click()
  await page.getByLabel('Local access token').fill(token)
  await Promise.all([page.waitForURL(base + '/'), page.getByRole('button', { name: 'Unlock Traceback' }).click()])
  assert.deepEqual(await (await page.request.get(base + '/api/goals')).json(), [])
  await page.goto(base + '/local/unlock')
  await page.getByRole('button', { name: 'Lock this browser' }).click()
  assert.equal((await page.request.get(base + '/api/goals')).status(), 401)
  await page.goto(base + '/')
  await expect(page.locator('.banner').getByRole('link', { name: 'Unlock this browser' })).toBeVisible()
  assert.equal(external, 0)
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ dev_access_passed: true, foreign_origin_rejected: true, cloud_enabled: false, external_requests: external, page_errors: errors.length }))
} finally {
  await browser?.close()
  for (const child of children.reverse()) {
    if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
      await new Promise(resolve => {
        const timer = setTimeout(() => child.kill('SIGKILL'), 3000)
        child.once('exit', () => { clearTimeout(timer); resolve() })
        child.kill('SIGTERM')
      })
    }
  }
  await rm(data, { recursive: true, force: true })
}
