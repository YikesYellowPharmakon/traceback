import { defineConfig } from '@playwright/test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const testData = mkdtempSync(join(tmpdir(), 'traceback-e2e-'))

// Override known Traceback provider and access configuration in both synthetic test servers.
const offlineEnv = {
  TRACEBACK_CLOUD_ENABLED: '0', TRACEBACK_PREVIEW: '0', TRACEBACK_TRANSPORT: 'direct',
  TRACEBACK_LOCAL_TOKEN_FILE: '', TRACEBACK_STATIC_DIR: '', TRACEBACK_EGRESS_SECRET_FILE: '',
  NEBIUS_API_KEY: '', NEBIUS_MODEL: '', TAVILY_API_KEY: '', VITE_PREVIEW: '0',
}

export default defineConfig({
  testDir: './tests', workers: 1,
  use: { baseURL: 'http://127.0.0.1:5173', browserName: 'chromium', trace: 'retain-on-failure' },
  webServer: [
    {
      command: '../.venv/bin/python -m uvicorn app.main:app --app-dir ../backend --host 127.0.0.1 --port 8000',
      url: 'http://127.0.0.1:8000/api/health', reuseExistingServer: false,
      env: {
        TRACEBACK_DB_PATH: join(testData, 'goals.sqlite'),
        ...offlineEnv,
      },
    },
    { command: 'npm run dev', url: 'http://127.0.0.1:5173', reuseExistingServer: false, env: offlineEnv },
  ],
})
