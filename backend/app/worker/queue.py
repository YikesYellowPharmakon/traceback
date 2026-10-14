import sqlite3
from contextlib import closing
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

from app.domain.models import DispatchJob
from app.privacy.plans import PlanProblem
from app.privacy.store import OutboundStore
from app.providers.transport import ProviderTransport


class JobStore:
    def __init__(self, path: Path):
        self.path = path

    def initialize(self):
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.execute('''CREATE TABLE IF NOT EXISTS dispatch_jobs (
                id TEXT PRIMARY KEY, goal_id TEXT NOT NULL, plan_id TEXT NOT NULL UNIQUE, body TEXT NOT NULL)''')

    def enqueue(self, goal_id: UUID, plan_id: UUID, plans: OutboundStore) -> DispatchJob:
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.execute('BEGIN IMMEDIATE')
            saved = conn.execute('SELECT body FROM dispatch_jobs WHERE plan_id=? AND goal_id=?',
                                 (str(plan_id), str(goal_id))).fetchone()
            if saved:
                return DispatchJob.model_validate_json(saved[0])
            plan = plans.get(goal_id, plan_id).plan
            if plan.status != 'approved':
                raise PlanProblem('plan_not_approved')
            job = DispatchJob(id=uuid4(), goal_id=goal_id, plan_id=plan_id, input_version=plan.goal_version,
                              idempotency_key=str(plan_id), status='queued', attempts=0, lease_until=None,
                              created_at=datetime.now(UTC))
            conn.execute('INSERT INTO dispatch_jobs VALUES (?, ?, ?, ?)',
                         (str(job.id), str(goal_id), str(plan_id), job.model_dump_json()))
        return job

    def get(self, goal_id: UUID, job_id: UUID):
        with closing(sqlite3.connect(self.path)) as conn, conn:
            row = conn.execute('SELECT body FROM dispatch_jobs WHERE goal_id=? AND id=?', (str(goal_id), str(job_id))).fetchone()
        if not row:
            raise PlanProblem('job_not_found', 404)
        return DispatchJob.model_validate_json(row[0])

    def list(self, goal_id: UUID, limit: int, offset: int):
        with closing(sqlite3.connect(self.path)) as conn, conn:
            rows = conn.execute('SELECT body FROM dispatch_jobs WHERE goal_id=? ORDER BY rowid DESC LIMIT ? OFFSET ?',
                                (str(goal_id), limit, offset)).fetchall()
        return [DispatchJob.model_validate_json(row[0]) for row in rows]

    def _save(self, conn, job):
        conn.execute('UPDATE dispatch_jobs SET body=? WHERE id=?', (job.model_dump_json(), str(job.id)))

    def run_once(self, plans: OutboundStore, gateway: ProviderTransport) -> DispatchJob | None:
        now = datetime.now(UTC)
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.execute('BEGIN IMMEDIATE')
            rows = conn.execute('SELECT body FROM dispatch_jobs ORDER BY rowid').fetchall()
            selected = None
            for row in rows:
                job = DispatchJob.model_validate_json(row[0])
                if job.status == 'running' and job.lease_until is not None and job.lease_until < now:
                    receipt = plans.get(job.goal_id, job.plan_id)
                    if receipt.plan.status == 'consumed':
                        job.status = 'succeeded' if receipt.plan.outcome == 'succeeded' else 'failed'
                        job.error_code = None if job.status == 'succeeded' else 'dispatch_uncertain_or_failed'
                        job.lease_until = None
                        self._save(conn, job)
                        continue
                    job.status = 'queued' if job.attempts < 3 else 'failed'
                    job.error_code = None if job.attempts < 3 else 'attempt_limit'
                    job.lease_until = None
                    self._save(conn, job)
                if job.status == 'queued' and selected is None:
                    selected = job
            if selected is None:
                return None
            selected.status = 'running'
            selected.attempts += 1
            selected.lease_until = now + timedelta(seconds=90)
            selected.error_code = None
            self._save(conn, selected)
        try:
            receipt = plans.dispatch(selected.goal_id, selected.plan_id, gateway)
            selected.status = 'succeeded' if receipt.plan.outcome == 'succeeded' else 'failed'
            selected.error_code = receipt.plan.error_code
        except PlanProblem as exc:
            current = plans.get(selected.goal_id, selected.plan_id).plan
            if current.status == 'consumed':
                # The synchronous execute route may have won the same atomic claim.
                # Reconcile its receipt instead of labelling a successful call failed.
                selected.status = {'succeeded': 'succeeded', 'failed': 'failed'}.get(current.outcome, 'running')
                selected.error_code = current.error_code
            else:
                selected.status = 'cancelled' if current.status == 'revoked' else 'failed'
                selected.error_code = exc.code
        if selected.status != 'running':
            selected.lease_until = None
        with closing(sqlite3.connect(self.path)) as conn, conn:
            self._save(conn, selected)
        return selected
