import asyncio
import logging
import os
from contextlib import asynccontextmanager, suppress
from pathlib import Path
from typing import Literal
from urllib.parse import urlparse
from uuid import UUID

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool
from starlette.middleware.trustedhost import TrustedHostMiddleware

from app.agent.routes import agent_routes
from app.agent.runner import AgentRunner
from app.agent.simulator import InboxSimulator
from app.domain.models import (
    EvidenceDetail,
    EvidenceExcerpt,
    EvidenceImportResult,
    Goal,
    GoalCreate,
    RuntimeCapabilities,
)
from app.evidence_store import EvidenceStore
from app.ingest.parser import MAX_BYTES, ImportProblem, parse_document
from app.privacy.archive import export_case
from app.privacy.body_limit import BodyLimitMiddleware
from app.privacy.capabilities import capabilities
from app.privacy.local_access import LocalAccess
from app.privacy.plans import PlanProblem
from app.privacy.preview import preview_response
from app.privacy.routes import outbound_routes
from app.privacy.store import OutboundStore
from app.providers.factory import make_gateway
from app.providers.transport import ProviderConfig, ProviderTransport
from app.services.checks import CheckStore
from app.services.draft_routes import draft_routes
from app.services.drafts import DraftStore
from app.services.routes import check_routes
from app.store import GoalStore
from app.worker.queue import JobStore
from app.worker.routes import job_routes

LOCAL_ORIGINS = {
    "http://127.0.0.1:5173",
    "http://localhost:5173",
    "http://127.0.0.1:8000",
    "http://localhost:8000",
}
PREVIEW_HOST_SUFFIXES = (".vercel.app", ".now.sh")
PREVIEW_HOST_PATTERNS = ("*.vercel.app", "*.now.sh")


def _preview_enabled() -> bool:
    return os.environ.get("TRACEBACK_PREVIEW") == "1"


def _hostname(value: str) -> str:
    return value.split(":", 1)[0].lower()


def _preview_host(hostname: str) -> bool:
    return _preview_enabled() and any(hostname.endswith(suffix) for suffix in PREVIEW_HOST_SUFFIXES)


def _hosted() -> bool:
    return os.environ.get("TRACEBACK_HOSTED") == "1"


def _public_hosts() -> list[str]:
    return [h.strip().lower() for h in os.environ.get("TRACEBACK_PUBLIC_HOSTS", "").split(",") if h.strip()] if _hosted() else []


def _public_host_match(host: str) -> bool:
    # Exact names, or "*.suffix" patterns such as *.app.github.dev for Codespaces port forwarding.
    return any(host == p or (p.startswith("*.") and host.endswith(p[1:]) and len(host) > len(p) - 1)
               for p in _public_hosts())


def _origin_allowed(request: Request) -> bool:
    origin = request.headers.get("origin")
    if origin in LOCAL_ORIGINS or origin is None:
        return True
    host = _hostname(request.headers.get("host", ""))
    if _public_host_match(host) and origin == f"https://{host}":
        return True
    # Forwarding proxies (e.g. Codespaces) may rewrite Host; trust an https origin that matches an operator pattern.
    try:
        forwarded = urlparse(origin)
    except ValueError:
        return False
    if forwarded.scheme == "https" and forwarded.hostname and "*" in os.environ.get("TRACEBACK_PUBLIC_HOSTS", "") \
            and _public_host_match(forwarded.hostname.lower()):
        return True
    try:
        parsed = urlparse(origin)
    except ValueError:
        return False
    host = _hostname(request.headers.get("host", ""))
    return (
        parsed.scheme == "https"
        and parsed.hostname is not None
        and parsed.hostname == host
        and _preview_host(host)
    )


def create_app(db_path: Path | None = None, gateway: ProviderTransport | None = None) -> FastAPI:
    preview = _preview_enabled()
    local_access = LocalAccess.from_env(preview)
    static_dir = os.environ.get('TRACEBACK_STATIC_DIR')
    store = GoalStore(db_path or Path(os.environ.get("TRACEBACK_DB_PATH", "data/traceback.sqlite")))
    evidence_store = EvidenceStore(store.path)
    plans = OutboundStore(store.path)
    checks = CheckStore(store.path)
    drafts = DraftStore(store.path)
    jobs = JobStore(store.path)
    gateway = gateway or (ProviderTransport(ProviderConfig()) if preview else make_gateway())
    limit = os.environ.get('TRACEBACK_GLOBAL_DAILY_LIMIT')
    runner = AgentRunner(store.path, gateway, int(limit) if limit else None)
    simulator = InboxSimulator(store.path)

    async def agent_loop(interval: float):
        # The in-process agent: deliver simulated mail, then advance every goal with an active grant.
        while True:
            try:
                await run_in_threadpool(simulator.deliver_due)
                await run_in_threadpool(runner.tick)
            except Exception as exc:  # Never log content; keep the loop alive.
                logging.getLogger('traceback.agent').warning('agent tick failed: %s', type(exc).__name__)
            await asyncio.sleep(interval)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        if preview:
            yield
            return
        store.initialize()
        evidence_store.initialize()
        plans.initialize()
        checks.initialize()
        drafts.initialize()
        jobs.initialize()
        runner.initialize()
        simulator.initialize()
        task = None
        if os.environ.get('TRACEBACK_AGENT_LOOP') == '1':
            task = asyncio.create_task(agent_loop(float(os.environ.get('TRACEBACK_AGENT_INTERVAL', '3'))))
        yield
        if task:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task

    app = FastAPI(title="Traceback", version="0.3.0", lifespan=lifespan,
                  docs_url=None if preview or static_dir or local_access or _hosted() else "/docs", redoc_url=None if preview or static_dir or local_access else "/redoc",
                  openapi_url=None if preview or static_dir or local_access else "/openapi.json")
    app.add_middleware(BodyLimitMiddleware)
    hosts = ["localhost", "127.0.0.1", "testserver"]
    if _preview_enabled():
        hosts.extend(PREVIEW_HOST_PATTERNS)
    hosts.extend(_public_hosts())
    hosted = _hosted()

    @app.middleware("http")
    async def local_boundary(request: Request, call_next):
        # No CORS wildcard. Local UI uses the Vite proxy; preview allows only the same Vercel host.
        if not _origin_allowed(request):
            return JSONResponse({"detail": "Origin not allowed"}, status_code=403)
        if request.headers.get("sec-fetch-site") == "cross-site":
            return JSONResponse({"detail": "Cross-site access not allowed"}, status_code=403)
        if local_access:
            denied_or_session = await local_access.boundary(request)
            if denied_or_session is not None:
                return denied_or_session
        if preview and request.url.path.startswith("/api/"):
            return preview_response(request)
        if request.method not in {"GET", "HEAD", "OPTIONS"}:
            if request.headers.get("x-traceback-client") != "local-ui":
                return JSONResponse({"detail": "Local client header required"}, status_code=403)
        response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        if static_dir and 'Content-Security-Policy' not in response.headers:
            response.headers['Content-Security-Policy'] = (
                "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
                "connect-src 'self'; font-src 'self'; img-src 'self' data:; "
                "object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
            )
        return response

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError):
        # Field names and validator messages may also contain submitted content.
        # Keep only the framework's source category and diagnostic type code.
        return JSONResponse(
            status_code=422,
            content={
                "detail": [
                    {
                        "loc": [error["loc"][0]] if error["loc"] and error["loc"][0] in
                        {"body", "path", "query", "header", "cookie"} else [],
                        "type": error["type"], "msg": "Request validation failed",
                    }
                    for error in exc.errors()
                ]
            },
        )

    @app.exception_handler(PlanProblem)
    async def plan_error(request: Request, exc: PlanProblem):
        return JSONResponse({"detail": exc.code}, status_code=exc.status)

    app.include_router(outbound_routes(store, evidence_store, plans, gateway))
    app.include_router(check_routes(store, evidence_store, plans, checks))
    app.include_router(draft_routes(store, checks, drafts, plans))
    app.include_router(job_routes(store, plans, jobs))
    app.include_router(agent_routes(store, runner, simulator))

    @app.get("/api/capabilities", response_model=RuntimeCapabilities)
    def get_capabilities():
        return capabilities(gateway.config, preview, hosted)

    @app.get("/api/health")
    def health() -> dict[str, str]:
        return {"status": "ok", "stage": "agent", "cloud": "enabled_requires_plan" if gateway.config.enabled else "disabled",
                "agent_loop": "on" if os.environ.get('TRACEBACK_AGENT_LOOP') == '1' else "off"}

    @app.post("/api/goals", response_model=Goal, status_code=201)
    def create_goal(data: GoalCreate) -> Goal:
        if hosted and len(store.list(10, 0)) >= 5:
            raise HTTPException(429, "demo_goal_limit")
        goal = store.create(data)
        runner.memory.remember_default_scopes(goal.stop_scope, goal.preserve_scope)
        return goal

    @app.get("/api/goals", response_model=list[Goal])
    def list_goals(limit: int = Query(50, ge=1, le=100), offset: int = Query(0, ge=0)) -> list[Goal]:
        return store.list(limit, offset)

    @app.get("/api/goals/{goal_id}", response_model=Goal)
    def get_goal(goal_id: UUID) -> Goal:
        goal = store.get(goal_id)
        if goal is None:
            raise HTTPException(status_code=404, detail="Goal not found")
        return goal

    @app.post('/api/goals/{goal_id}/archive', response_class=Response,
              responses={200: {'content': {'application/zip': {'schema': {'type': 'string', 'format': 'binary'}}}}})
    def download_case_archive(goal_id: UUID):
        return Response(export_case(store.path, goal_id), media_type='application/zip', headers={
            'Content-Disposition': f'attachment; filename="traceback-case-{goal_id}.zip"',
            'Content-Security-Policy': "sandbox; default-src 'none'",
        })

    @app.post(
        "/api/goals/{goal_id}/evidence", response_model=EvidenceImportResult,
        openapi_extra={"requestBody": {"required": True, "content": {
            "application/octet-stream": {"schema": {"type": "string", "format": "binary"}},
        }}},
        responses={201: {"model": EvidenceImportResult, "description": "New evidence"}},
    )
    async def import_evidence(
        goal_id: UUID, request: Request, response: Response,
        filename: str = Query(min_length=1, max_length=120),
        provenance: Literal["synthetic"] = Query(),
    ) -> EvidenceImportResult:
        goal = await run_in_threadpool(get_goal, goal_id)
        if hosted:
            raise HTTPException(403, "hosted_demo_uses_simulated_inbox")
        if "manual_import" not in goal.allowed_sources:
            raise HTTPException(403, "Manual import is not allowed for this goal")
        if any(ord(char) < 32 or ord(char) == 127 or char in '/\\' for char in filename):
            raise HTTPException(422, "Filename must be a plain basename without control characters")
        source = Path(filename).suffix.lower().removeprefix(".")
        if source not in {"eml", "txt"}:
            raise HTTPException(415, "Only EML and TXT are supported")
        if request.headers.get("content-type", "").split(";", 1)[0].strip().lower() != "application/octet-stream":
            raise HTTPException(415, "Use application/octet-stream")
        if request.headers.get("content-encoding", "identity").lower() != "identity":
            raise HTTPException(415, "Compressed request bodies are not supported")
        raw = bytearray()
        async for chunk in request.stream():
            if len(raw) + len(chunk) > MAX_BYTES:
                raise HTTPException(413, "Document exceeds 256 KiB")
            raw.extend(chunk)
        try:
            parsed = await run_in_threadpool(parse_document, bytes(raw), source)
        except ImportProblem as exc:
            raise HTTPException(exc.status, exc.detail) from exc
        result = await run_in_threadpool(evidence_store.save, goal_id, filename, source, bytes(raw), parsed)
        response.status_code = 200 if result.duplicate else 201
        return result

    @app.get("/api/goals/{goal_id}/evidence", response_model=list[EvidenceDetail])
    def list_evidence(goal_id: UUID, limit: int = Query(50, ge=1, le=100), offset: int = Query(0, ge=0)):
        get_goal(goal_id)
        return evidence_store.list(goal_id, limit, offset)

    def find_evidence(goal_id: UUID, evidence_id: UUID):
        get_goal(goal_id)
        found = evidence_store.get(goal_id, evidence_id)
        if found is None:
            raise HTTPException(404, "Evidence not found")
        return found

    @app.get("/api/goals/{goal_id}/evidence/{evidence_id}", response_model=EvidenceDetail)
    def get_evidence(goal_id: UUID, evidence_id: UUID):
        return find_evidence(goal_id, evidence_id)[0]

    @app.get("/api/goals/{goal_id}/evidence/{evidence_id}/text", response_model=EvidenceExcerpt)
    def get_excerpt(
        goal_id: UUID, evidence_id: UUID,
        start_line: int = Query(1, ge=1), end_line: int | None = Query(None, ge=1),
    ):
        evidence = find_evidence(goal_id, evidence_id)[0]
        end = evidence.line_count if end_line is None else end_line
        if start_line > end or end > evidence.line_count:
            raise HTTPException(422, "Line range is outside the extracted text")
        return EvidenceExcerpt(
            evidence_id=evidence_id, start_line=start_line, end_line=end,
            text="\n".join(evidence.text.split("\n")[start_line - 1:end]),
            locator=f"/api/goals/{goal_id}/evidence/{evidence_id}/text#L{start_line}-L{end}",
            content_sha256=evidence.content_sha256,
        )

    @app.get(
        "/api/goals/{goal_id}/evidence/{evidence_id}/original", response_class=Response,
        responses={200: {"content": {"application/octet-stream": {
            "schema": {"type": "string", "format": "binary"},
        }}}},
    )
    def get_original(goal_id: UUID, evidence_id: UUID):
        evidence, raw = find_evidence(goal_id, evidence_id)
        return Response(raw, media_type="application/octet-stream", headers={
            "Content-Disposition": f'attachment; filename="{evidence.id}.{evidence.source}"',
            "Content-Security-Policy": "sandbox; default-src 'none'",
        })

    if static_dir:
        # Container-built assets only; raw storage is never mounted under this directory.
        app.mount('/', StaticFiles(directory=static_dir, html=True), name='frontend')

    # Host checks must also run before the access gate's early responses.
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=hosts)
    return app


app = create_app()
