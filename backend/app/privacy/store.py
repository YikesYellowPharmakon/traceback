from __future__ import annotations

import json
import sqlite3
from contextlib import closing
from datetime import UTC, datetime, time
from pathlib import Path
from uuid import UUID

from app.domain.models import OutboundAudit, OutboundDetail, OutboundReceipt, PlanDecision, StandingGrant
from app.privacy.plans import PlanProblem, digest
from app.providers.transport import ProviderFailure, ProviderTransport


class OutboundStore:
    def __init__(self, path: Path):
        self.path = path

    def initialize(self):
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.execute("""CREATE TABLE IF NOT EXISTS outbound_plans (
                id TEXT PRIMARY KEY, goal_id TEXT NOT NULL REFERENCES goals(id),
                body TEXT NOT NULL, result TEXT)""")
            conn.execute("CREATE INDEX IF NOT EXISTS outbound_goal ON outbound_plans(goal_id)")
            conn.execute("""CREATE TABLE IF NOT EXISTS outbound_audit (
                sequence INTEGER PRIMARY KEY AUTOINCREMENT, plan_id TEXT NOT NULL, goal_id TEXT NOT NULL,
                event TEXT NOT NULL, authorization_version INTEGER NOT NULL, payload_sha256 TEXT NOT NULL,
                created_at TEXT NOT NULL, error_code TEXT)""")
            # Standing grants authorize analysis-class calls only; GrantStore manages their lifecycle.
            conn.execute("""CREATE TABLE IF NOT EXISTS standing_grants (
                id TEXT PRIMARY KEY, goal_id TEXT NOT NULL, status TEXT NOT NULL, body TEXT NOT NULL)""")

    def create(self, plan: OutboundDetail) -> OutboundDetail:
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.execute("PRAGMA foreign_keys=ON")
            conn.execute("INSERT INTO outbound_plans VALUES (?, ?, ?, NULL)",
                         (str(plan.id), str(plan.goal_id), plan.model_dump_json()))
            self._audit(conn, plan, "created")
        return plan

    def _read(self, conn, goal_id: UUID, plan_id: UUID) -> OutboundReceipt:
        row = conn.execute("SELECT body, result FROM outbound_plans WHERE id=? AND goal_id=?",
                           (str(plan_id), str(goal_id))).fetchone()
        if row is None:
            raise PlanProblem("plan_not_found", 404)
        return OutboundReceipt(plan=OutboundDetail.model_validate_json(row[0]),
                               result=json.loads(row[1]) if row[1] else None)

    def get(self, goal_id: UUID, plan_id: UUID) -> OutboundReceipt:
        with closing(sqlite3.connect(self.path)) as conn, conn:
            return self._read(conn, goal_id, plan_id)

    def list(self, goal_id: UUID, limit: int, offset: int) -> list[OutboundDetail]:
        with closing(sqlite3.connect(self.path)) as conn, conn:
            rows = conn.execute("SELECT body FROM outbound_plans WHERE goal_id=? ORDER BY rowid DESC LIMIT ? OFFSET ?",
                                (str(goal_id), limit, offset)).fetchall()
        return [OutboundDetail.model_validate_json(row[0]) for row in rows]

    def _audit(self, conn, plan: OutboundDetail, event: str):
        conn.execute("""INSERT INTO outbound_audit
            (plan_id, goal_id, event, authorization_version, payload_sha256, created_at, error_code)
            VALUES (?, ?, ?, ?, ?, ?, ?)""", (str(plan.id), str(plan.goal_id), event,
                plan.authorization_version, plan.payload_sha256, datetime.now(UTC).isoformat(), plan.error_code))

    def audit(self, goal_id: UUID, limit: int, offset: int) -> list[OutboundAudit]:
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.row_factory = sqlite3.Row
            rows = conn.execute("SELECT * FROM outbound_audit WHERE goal_id=? ORDER BY sequence DESC LIMIT ? OFFSET ?",
                                (str(goal_id), limit, offset)).fetchall()
        return [OutboundAudit.model_validate(dict(row)) for row in rows]

    def _write(self, conn, plan: OutboundDetail):
        conn.execute("UPDATE outbound_plans SET body=? WHERE id=?", (plan.model_dump_json(), str(plan.id)))

    def decide(self, goal_id: UUID, plan_id: UUID, decision: PlanDecision, action: str) -> OutboundDetail:
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.execute("BEGIN IMMEDIATE")
            plan = self._read(conn, goal_id, plan_id).plan
            if decision.payload_sha256 != plan.payload_sha256 or decision.authorization_version != plan.authorization_version:
                raise PlanProblem("stale_preview")
            if plan.status not in {"pending", "approved"}:
                raise PlanProblem("plan_not_authorizable")
            if action == "approve" and plan.status != "pending":
                raise PlanProblem("already_approved")
            plan.status = "approved" if action == "approve" else "revoked"
            if action == "approve":
                plan.approved_by = "user"
            plan.authorization_version += 1
            self._write(conn, plan)
            self._audit(conn, plan, plan.status)
            return plan

    def approve_under_grant(self, goal_id: UUID, plan_id: UUID, grant_id: UUID,
                            global_daily_limit: int | None = None) -> OutboundDetail:
        """Approve one pending plan under an active standing grant, inside its daily budget."""
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.execute("BEGIN IMMEDIATE")
            plan = self._read(conn, goal_id, plan_id).plan
            if plan.status != "pending":
                raise PlanProblem("plan_not_authorizable")
            row = conn.execute("SELECT body FROM standing_grants WHERE id=? AND goal_id=?",
                               (str(grant_id), str(goal_id))).fetchone()
            grant = StandingGrant.model_validate_json(row[0]) if row else None
            if grant is None or grant.status != "active" or plan.purpose not in grant.purposes:
                raise PlanProblem("grant_does_not_cover_plan", 403)
            since = datetime.combine(datetime.now(UTC).date(), time(), UTC).isoformat()
            used = conn.execute("""SELECT COUNT(*) FROM outbound_audit WHERE goal_id=? AND event='approved_by_grant'
                                   AND created_at>=?""", (str(goal_id), since)).fetchone()[0]
            if used >= grant.daily_limit:
                raise PlanProblem("grant_daily_limit_reached", 429)
            if global_daily_limit is not None:
                total = conn.execute("""SELECT COUNT(*) FROM outbound_audit WHERE event='approved_by_grant'
                                        AND created_at>=?""", (since,)).fetchone()[0]
                if total >= global_daily_limit:
                    raise PlanProblem("global_daily_limit_reached", 429)
            plan.status, plan.approved_by, plan.grant_id = "approved", "standing_grant", grant.id
            plan.authorization_version += 1
            self._write(conn, plan)
            self._audit(conn, plan, "approved_by_grant")
            return plan

    def grant_usage_today(self, goal_id: UUID) -> int:
        since = datetime.combine(datetime.now(UTC).date(), time(), UTC).isoformat()
        with closing(sqlite3.connect(self.path)) as conn, conn:
            return conn.execute("""SELECT COUNT(*) FROM outbound_audit WHERE goal_id=? AND event='approved_by_grant'
                                   AND created_at>=?""", (str(goal_id), since)).fetchone()[0]

    def revoke_all(self, goal_id: UUID) -> int:
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.execute("BEGIN IMMEDIATE")
            now = datetime.now(UTC)
            for row in conn.execute("SELECT body FROM standing_grants WHERE goal_id=? AND status='active'",
                                    (str(goal_id),)).fetchall():
                grant = StandingGrant.model_validate_json(row[0])
                grant.status, grant.revoked_at = "revoked", now
                conn.execute("UPDATE standing_grants SET status='revoked', body=? WHERE id=?",
                             (grant.model_dump_json(), str(grant.id)))
            rows = conn.execute("SELECT body FROM outbound_plans WHERE goal_id=?", (str(goal_id),)).fetchall()
            count = 0
            for row in rows:
                plan = OutboundDetail.model_validate_json(row[0])
                if plan.status in {"pending", "approved"}:
                    plan.status = "revoked"
                    plan.authorization_version += 1
                    self._write(conn, plan)
                    self._audit(conn, plan, "revoked")
                    count += 1
            return count

    def dispatch(self, goal_id: UUID, plan_id: UUID, gateway: ProviderTransport) -> OutboundReceipt:
        # Claim is the dispatch linearization point. A concurrent revoke either wins before
        # this transaction or sees consumed. Never retry an uncertain/started dispatch.
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.execute("BEGIN IMMEDIATE")
            plan = self._read(conn, goal_id, plan_id).plan
            if plan.status != "approved":
                raise PlanProblem("plan_not_approved")
            if digest(plan.endpoint, plan.payload_json) != plan.payload_sha256:
                raise PlanProblem("payload_integrity_failed")
            goal = conn.execute("SELECT body FROM goals WHERE id=?", (str(goal_id),)).fetchone()
            if goal is None or json.loads(goal[0])["version"] != plan.goal_version:
                raise PlanProblem("goal_version_changed")
            try:
                gateway.config.check(plan.provider, json.loads(plan.payload_json))
            except ProviderFailure as exc:
                raise PlanProblem(exc.code, 503) from None
            plan.status = "consumed"
            plan.authorization_version += 1
            plan.dispatch_started_at = datetime.now(UTC)
            plan.outcome = "started"
            self._write(conn, plan)
            self._audit(conn, plan, "dispatch_started")
        result = None
        try:
            result = gateway.send(plan.provider, plan.endpoint, plan.payload_json, dispatch_id=str(plan.id))
            plan.outcome = "succeeded"
        except ProviderFailure as exc:
            plan.outcome, plan.error_code = "failed", exc.code
        plan.completed_at = datetime.now(UTC)
        with closing(sqlite3.connect(self.path)) as conn, conn:
            self._write(conn, plan)
            self._audit(conn, plan, "dispatch_" + plan.outcome)
            conn.execute("UPDATE outbound_plans SET result=? WHERE id=?",
                         (json.dumps(result) if result is not None else None, str(plan.id)))
        return OutboundReceipt(plan=plan, result=result)
