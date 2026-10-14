"""Private relay service. Only minimal signed requests; no original-data mount."""

import json
import os
import sqlite3
from contextlib import asynccontextmanager, closing
from datetime import UTC, datetime
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from app.privacy.body_limit import BodyLimitMiddleware
from app.privacy.plans import digest
from app.providers.relay import SIGNATURE_HEADER, RelayMetadata, RelayRequest, read_secret, verify_signature
from app.providers.transport import ENDPOINTS, ProviderConfig, ProviderFailure, ProviderTransport


class ReplayLedger:
    def __init__(self, path: Path):
        self.path = path

    def initialize(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(self.path)) as connection, connection:
            connection.execute('CREATE TABLE IF NOT EXISTS claims (dispatch_id TEXT PRIMARY KEY, payload_sha256 TEXT NOT NULL, created_at TEXT NOT NULL)')

    def claim(self, request: RelayRequest) -> bool:
        with closing(sqlite3.connect(self.path)) as connection, connection:
            try:
                connection.execute('INSERT INTO claims VALUES (?, ?, ?)',
                                   (str(request.dispatch_id), request.payload_sha256, datetime.now(UTC).isoformat()))
            except sqlite3.IntegrityError:
                return False
        return True


def create_egress_app(gateway: ProviderTransport, secret: bytes, ledger_path: Path) -> FastAPI:
    if len(secret) < 32:
        raise RuntimeError('egress_secret_invalid')
    ledger = ReplayLedger(ledger_path)

    @asynccontextmanager
    async def lifespan(app):
        ledger.initialize()
        yield

    app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    app.add_middleware(BodyLimitMiddleware)

    @app.exception_handler(RequestValidationError)
    async def invalid_request(request, error):
        return JSONResponse({'error': 'invalid_egress_request'}, status_code=422)

    @app.middleware('http')
    async def headers(request, call_next):
        response = await call_next(request)
        response.headers['Cache-Control'] = 'no-store'
        response.headers['X-Content-Type-Options'] = 'nosniff'
        return response

    @app.get('/health')
    def health():
        return {'status': 'ok'}

    @app.get('/config')
    def config(request: Request):
        if not verify_signature(secret, request.headers.get(SIGNATURE_HEADER, '')):
            return JSONResponse({'error': 'unauthorized'}, status_code=401)
        return RelayMetadata(model=gateway.config.model, enabled=gateway.config.enabled,
                             configured=[provider for provider in ENDPOINTS if gateway.config.is_configured(provider)])

    @app.post('/dispatch')
    def dispatch(data: RelayRequest, request: Request):
        if not verify_signature(secret, request.headers.get(SIGNATURE_HEADER, ''), data):
            return JSONResponse({'error': 'unauthorized'}, status_code=401)
        endpoint = ENDPOINTS[data.provider]
        if len(data.payload_json.encode()) > 32000 or digest(endpoint, data.payload_json) != data.payload_sha256:
            return JSONResponse({'error': 'payload_integrity_failed'}, status_code=422)
        try:
            payload = json.loads(data.payload_json)
            if not isinstance(payload, dict):
                raise ValueError
        except (ValueError, RecursionError):
            return JSONResponse({'error': 'invalid_payload'}, status_code=422)
        try:
            gateway.config.check(data.provider, payload)
        except ProviderFailure:
            return JSONResponse({'error': 'provider_unavailable'}, status_code=503)
        if not ledger.claim(data):
            return JSONResponse({'error': 'dispatch_already_claimed'}, status_code=409)
        try:
            return gateway.send(data.provider, endpoint, data.payload_json, dispatch_id=str(data.dispatch_id))
        except ProviderFailure:
            return JSONResponse({'error': 'provider_dispatch_failed'}, status_code=502)

    return app


def create_runtime_app():
    # Docker secrets only. Neither the application nor this gateway mounts .env files.
    secret = read_secret(Path(os.environ.get('TRACEBACK_EGRESS_SECRET_FILE', '/run/secrets/gateway')))
    config = ProviderConfig(
        nebius_key=read_secret(Path('/run/secrets/nebius'), optional=True).decode(),
        tavily_key=read_secret(Path('/run/secrets/tavily'), optional=True).decode(),
        model=os.environ.get('NEBIUS_MODEL', ''), enabled=os.environ.get('TRACEBACK_CLOUD_ENABLED') == '1',
    )
    proxy = 'http://proxy:3128'
    return create_egress_app(ProviderTransport(config, proxy=proxy), secret,
                             Path(os.environ.get('TRACEBACK_EGRESS_LEDGER', '/ledger/dispatch.sqlite')))
