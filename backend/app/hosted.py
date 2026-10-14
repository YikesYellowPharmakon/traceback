"""Hosted public demo: one isolated synthetic workspace per visitor, real NVIDIA calls under strict budgets.

Each browser gets a random cookie that selects its own SQLite file. File import is disabled: visitors use the
labelled simulated inbox. Calls go through a shared transport that enforces a global daily budget across all
visitors, on top of each workspace's standing-grant limit. Idle workspaces are deleted.

Run: TRACEBACK_HOSTED_ROOT=/data TRACEBACK_PUBLIC_HOSTS=demo.example.org uvicorn app.hosted:create_hosted_app --factory
"""

import asyncio
import hashlib
import json
import logging
import os
import secrets
import shutil
import sqlite3
import threading
import time
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path

from starlette.concurrency import run_in_threadpool
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.staticfiles import StaticFiles

from app.agent.runner import AgentRunner
from app.agent.simulator import InboxSimulator
from app.providers.transport import ProviderConfig, ProviderFailure, ProviderTransport
from app.worker.queue import JobStore

COOKIE = 'traceback_demo'
CSP = ("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; "
       "font-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'")


class BudgetedTransport(ProviderTransport):
    """Counts every outbound call in a shared ledger and refuses calls beyond the global daily budget."""

    def __init__(self, config: ProviderConfig, ledger: Path, daily_limit: int, **kwargs):
        super().__init__(config, **kwargs)
        self.ledger, self.daily_limit = ledger, daily_limit
        with closing(sqlite3.connect(ledger)) as conn, conn:
            conn.execute('CREATE TABLE IF NOT EXISTS calls (day TEXT NOT NULL, provider TEXT NOT NULL, at TEXT NOT NULL)')
            # Public web search results only (the query is a company name); shared across visitors for 24 h.
            conn.execute('CREATE TABLE IF NOT EXISTS search_cache (key TEXT PRIMARY KEY, at REAL NOT NULL, body TEXT NOT NULL)')

    def used_today(self) -> int:
        with closing(sqlite3.connect(self.ledger, timeout=10)) as conn, conn:
            return conn.execute('SELECT COUNT(*) FROM calls WHERE day=?', (datetime.now(UTC).date().isoformat(),)).fetchone()[0]

    def send(self, provider, endpoint, payload_json, *, dispatch_id=None):
        key = hashlib.sha256(payload_json.encode()).hexdigest() if provider == 'tavily' else None
        if key:
            with closing(sqlite3.connect(self.ledger, timeout=10)) as conn, conn:
                row = conn.execute('SELECT body FROM search_cache WHERE key=? AND at>?', (key, time.time() - 86400)).fetchone()
            if row:
                return {**json.loads(row[0]), 'cache': 'hit'}
        day = datetime.now(UTC).date().isoformat()
        with closing(sqlite3.connect(self.ledger, timeout=10)) as conn, conn:
            conn.execute('BEGIN IMMEDIATE')
            if conn.execute('SELECT COUNT(*) FROM calls WHERE day=?', (day,)).fetchone()[0] >= self.daily_limit:
                raise ProviderFailure('global_daily_limit_reached')
            conn.execute('INSERT INTO calls VALUES (?, ?, ?)', (day, provider, datetime.now(UTC).isoformat()))
        result = super().send(provider, endpoint, payload_json, dispatch_id=dispatch_id)
        if key:
            with closing(sqlite3.connect(self.ledger, timeout=10)) as conn, conn:
                conn.execute('INSERT OR REPLACE INTO search_cache VALUES (?, ?, ?)', (key, time.time(), json.dumps(result)))
        return result


class Session:
    def __init__(self, directory: Path, gateway: ProviderTransport):
        from app.main import create_app  # Imported late: the caller sets hosted environment flags first.
        self.directory = directory
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        path = directory / 'demo.sqlite'
        self.runner, self.simulator = AgentRunner(path, gateway), InboxSimulator(path)
        self.runner.initialize()
        self.simulator.initialize()
        JobStore(path).initialize()
        self.app = create_app(db_path=path, gateway=gateway)
        self.seen = time.monotonic()

    def tick(self):
        self.simulator.deliver_due()
        self.runner.tick()


class HostedDemo:
    def __init__(self, root: Path, static_dir: Path | None, gateway: ProviderTransport, *, max_sessions: int = 300,
                 idle_seconds: int = 6 * 3600, interval: float = 3.0):
        self.root, self.gateway = root, gateway
        self.max_sessions, self.idle_seconds, self.interval = max_sessions, idle_seconds, interval
        self.sessions: dict[str, Session] = {}
        self.static = StaticFiles(directory=static_dir, html=True) if static_dir else None
        (root / 'sessions').mkdir(parents=True, exist_ok=True)
        self._task = None
        self._lock = threading.Lock()  # Request threads and the loop both touch the session table.

    # ---- sessions -------------------------------------------------------------------------------------

    def _session(self, token: str) -> Session:
        key = hashlib.sha256(token.encode()).hexdigest()[:32]
        with self._lock:
            session = self.sessions.get(key)
            if session is None:
                if len(self.sessions) >= self.max_sessions:
                    oldest = min(self.sessions, key=lambda k: self.sessions[k].seen)
                    self._drop(oldest)
                session = self.sessions[key] = Session(self.root / 'sessions' / key, self.gateway)
            session.seen = time.monotonic()
        return session

    def _drop(self, key: str):
        session = self.sessions.pop(key, None)
        if session is not None:
            shutil.rmtree(session.directory, ignore_errors=True)

    async def _loop(self):
        while True:
            now = time.monotonic()
            with self._lock:
                for key in [k for k, s in self.sessions.items() if now - s.seen > self.idle_seconds]:
                    self._drop(key)
                active = [s for s in self.sessions.values() if now - s.seen < 2 * 3600]
            # Up to four workspaces advance in parallel; each tick is at-most-once per step.
            for start in range(0, len(active), 4):
                results = await asyncio.gather(*(run_in_threadpool(s.tick) for s in active[start:start + 4]),
                                               return_exceptions=True)
                for result in results:
                    if isinstance(result, Exception):
                        logging.getLogger('traceback.hosted').warning('tick failed: %s', type(result).__name__)
            await asyncio.sleep(self.interval)

    # ---- ASGI -----------------------------------------------------------------------------------------

    async def __call__(self, scope, receive, send):
        if scope['type'] == 'lifespan':
            while True:
                message = await receive()
                if message['type'] == 'lifespan.startup':
                    self._task = asyncio.create_task(self._loop())
                    await send({'type': 'lifespan.startup.complete'})
                elif message['type'] == 'lifespan.shutdown':
                    if self._task:
                        self._task.cancel()
                    await send({'type': 'lifespan.shutdown.complete'})
                    return
        if scope['type'] != 'http':
            return
        request = Request(scope)
        token = request.cookies.get(COOKIE, '')
        fresh = not (len(token) == 64 and all(c in '0123456789abcdef' for c in token))
        if fresh:
            token = secrets.token_hex(32)
        path = scope['path']

        async def send_with_cookie(message):
            if message['type'] == 'http.response.start':
                headers = list(message.get('headers', []))
                if fresh:
                    secure = '; Secure' if request.url.scheme == 'https' or os.environ.get('TRACEBACK_PUBLIC_HOSTS') else ''
                    headers.append((b'set-cookie', f'{COOKIE}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400{secure}'.encode()))
                if not path.startswith('/api/'):
                    headers.append((b'content-security-policy', CSP.encode()))
                    headers.append((b'x-content-type-options', b'nosniff'))
                message['headers'] = headers
            await send(message)

        if path == '/api/demo/budget':
            response = JSONResponse({'used_today': self.gateway.used_today() if isinstance(self.gateway, BudgetedTransport) else None,
                                     'daily_limit': getattr(self.gateway, 'daily_limit', None)},
                                    headers={'Cache-Control': 'no-store'})
            await response(scope, receive, send_with_cookie)
            return
        if path.startswith('/api/'):
            session = await run_in_threadpool(self._session, token)
            await session.app(scope, receive, send_with_cookie)
            return
        if self.static is None:
            await JSONResponse({'detail': 'Not found'}, status_code=404)(scope, receive, send_with_cookie)
            return
        await self.static(scope, receive, send_with_cookie)


def create_hosted_app() -> HostedDemo:
    root = Path(os.environ.get('TRACEBACK_HOSTED_ROOT', 'data/hosted'))
    root.mkdir(parents=True, exist_ok=True)
    # Session apps must not open the local token gate, the public preview, their own loop or static mount.
    os.environ.update(TRACEBACK_HOSTED='1', TRACEBACK_PREVIEW='0', TRACEBACK_AGENT_LOOP='0', TRACEBACK_LOCAL_TOKEN_FILE='',
                      TRACEBACK_STATIC_DIR='')
    config = ProviderConfig.from_env()
    gateway = BudgetedTransport(config, root / 'budget.sqlite', int(os.environ.get('TRACEBACK_GLOBAL_DAILY_LIMIT', '300')))
    static = os.environ.get('TRACEBACK_HOSTED_STATIC', 'frontend/dist')
    return HostedDemo(root, Path(static) if static and Path(static).is_dir() else None, gateway)
