"""Persistent agent state: standing grants, memory and the activity feed. One SQLite file, JSON bodies."""

import sqlite3
from contextlib import closing
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

from app.domain.models import AgentEvent, MemoryCreate, MemoryItem, StandingGrant, StandingGrantCreate
from app.privacy.plans import PlanProblem


def _connect(path: Path):
    return closing(sqlite3.connect(path, timeout=10))


class GrantStore:
    def __init__(self, path: Path):
        self.path = path

    def initialize(self):
        with _connect(self.path) as conn, conn:
            conn.execute("""CREATE TABLE IF NOT EXISTS standing_grants (
                id TEXT PRIMARY KEY, goal_id TEXT NOT NULL, status TEXT NOT NULL, body TEXT NOT NULL)""")

    def create(self, goal_id: UUID, data: StandingGrantCreate) -> StandingGrant:
        now = datetime.now(UTC)
        grant = StandingGrant(**data.model_dump(), id=uuid4(), goal_id=goal_id, status='active', created_at=now)
        with _connect(self.path) as conn, conn:
            conn.execute('BEGIN IMMEDIATE')
            # One active grant per goal: a new consent replaces, never widens, the old one silently.
            for (body,) in conn.execute("SELECT body FROM standing_grants WHERE goal_id=? AND status='active'",
                                        (str(goal_id),)).fetchall():
                old = StandingGrant.model_validate_json(body)
                old.status, old.revoked_at = 'revoked', now
                conn.execute("UPDATE standing_grants SET status='revoked', body=? WHERE id=?",
                             (old.model_dump_json(), str(old.id)))
            conn.execute('INSERT INTO standing_grants VALUES (?, ?, ?, ?)',
                         (str(grant.id), str(goal_id), 'active', grant.model_dump_json()))
        return grant

    def active(self, goal_id: UUID) -> StandingGrant | None:
        with _connect(self.path) as conn, conn:
            row = conn.execute("SELECT body FROM standing_grants WHERE goal_id=? AND status='active'",
                               (str(goal_id),)).fetchone()
        return StandingGrant.model_validate_json(row[0]) if row else None

    def active_goal_ids(self) -> list[UUID]:
        with _connect(self.path) as conn, conn:
            rows = conn.execute("SELECT goal_id FROM standing_grants WHERE status='active' ORDER BY rowid").fetchall()
        return [UUID(row[0]) for row in rows]

    def list(self, goal_id: UUID) -> list[StandingGrant]:
        with _connect(self.path) as conn, conn:
            rows = conn.execute('SELECT body FROM standing_grants WHERE goal_id=? ORDER BY rowid DESC LIMIT 20',
                                (str(goal_id),)).fetchall()
        return [StandingGrant.model_validate_json(row[0]) for row in rows]

    def revoke(self, goal_id: UUID, grant_id: UUID) -> StandingGrant:
        with _connect(self.path) as conn, conn:
            conn.execute('BEGIN IMMEDIATE')
            row = conn.execute('SELECT body FROM standing_grants WHERE id=? AND goal_id=?',
                               (str(grant_id), str(goal_id))).fetchone()
            if row is None:
                raise PlanProblem('grant_not_found', 404)
            grant = StandingGrant.model_validate_json(row[0])
            if grant.status == 'active':
                grant.status, grant.revoked_at = 'revoked', datetime.now(UTC)
                conn.execute("UPDATE standing_grants SET status='revoked', body=? WHERE id=?",
                             (grant.model_dump_json(), str(grant.id)))
        return grant


class MemoryStore:
    def __init__(self, path: Path):
        self.path = path

    def initialize(self):
        with _connect(self.path) as conn, conn:
            conn.execute("""CREATE TABLE IF NOT EXISTS memory_items (
                id TEXT PRIMARY KEY, goal_id TEXT, kind TEXT NOT NULL, body TEXT NOT NULL)""")

    def _insert(self, item: MemoryItem) -> MemoryItem:
        with _connect(self.path) as conn, conn:
            conn.execute('INSERT INTO memory_items VALUES (?, ?, ?, ?)',
                         (str(item.id), str(item.goal_id) if item.goal_id else None, item.kind, item.model_dump_json()))
        return item

    def create_user(self, data: MemoryCreate) -> MemoryItem:
        now = datetime.now(UTC)
        return self._insert(MemoryItem(id=uuid4(), kind=data.kind, text=data.text, goal_id=data.goal_id,
                                       company=data.company, source='user', created_at=now, updated_at=now))

    def remember(self, kind: str, text: str, goal_id: UUID, company: str, *, evidence_ids=(), plan_id=None,
                 data=None) -> MemoryItem:
        now = datetime.now(UTC)
        return self._insert(MemoryItem(id=uuid4(), kind=kind, text=text[:500], goal_id=goal_id, company=company,
                                       source='agent', evidence_ids=list(evidence_ids), plan_id=plan_id,
                                       data=data or {}, created_at=now, updated_at=now))

    def remember_default_scopes(self, stop: list[str], keep: list[str]) -> MemoryItem:
        """One user preference that pre-fills new goals; replaced on each save, gone when the user forgets it."""
        now = datetime.now(UTC)
        text = f'Default for new goals. Stop: {"; ".join(stop)}. Keep: {"; ".join(keep)}.'[:500]
        data = {'type': 'default_scopes', 'stop': stop, 'keep': keep}
        with _connect(self.path) as conn, conn:
            conn.execute('BEGIN IMMEDIATE')
            for (body,) in conn.execute("SELECT body FROM memory_items WHERE kind='preference'").fetchall():
                old = MemoryItem.model_validate_json(body)
                if old.data.get('type') == 'default_scopes':
                    old.text, old.data, old.updated_at = text, data, now
                    conn.execute('UPDATE memory_items SET body=? WHERE id=?', (old.model_dump_json(), str(old.id)))
                    return old
            item = MemoryItem(id=uuid4(), kind='preference', text=text, goal_id=None, company=None, source='user',
                              data=data, created_at=now, updated_at=now)
            conn.execute('INSERT INTO memory_items VALUES (?, ?, ?, ?)', (str(item.id), None, item.kind, item.model_dump_json()))
            return item

    def list(self, goal_id: UUID | None = None, kind: str | None = None, limit: int = 100) -> list[MemoryItem]:
        query, args = 'SELECT body FROM memory_items WHERE 1=1', []
        if goal_id is not None:
            query += ' AND (goal_id=? OR goal_id IS NULL)'
            args.append(str(goal_id))
        if kind is not None:
            query += ' AND kind=?'
            args.append(kind)
        with _connect(self.path) as conn, conn:
            rows = conn.execute(query + ' ORDER BY rowid DESC LIMIT ?', (*args, limit)).fetchall()
        return [MemoryItem.model_validate_json(row[0]) for row in rows]

    def get(self, item_id: UUID) -> MemoryItem:
        with _connect(self.path) as conn, conn:
            row = conn.execute('SELECT body FROM memory_items WHERE id=?', (str(item_id),)).fetchone()
        if row is None:
            raise PlanProblem('memory_not_found', 404)
        return MemoryItem.model_validate_json(row[0])

    def update_text(self, item_id: UUID, text: str) -> MemoryItem:
        item = self.get(item_id)
        item.text, item.updated_at = text, datetime.now(UTC)
        with _connect(self.path) as conn, conn:
            conn.execute('UPDATE memory_items SET body=? WHERE id=?', (item.model_dump_json(), str(item_id)))
        return item

    def delete(self, item_id: UUID) -> None:
        with _connect(self.path) as conn, conn:
            if conn.execute('DELETE FROM memory_items WHERE id=?', (str(item_id),)).rowcount == 0:
                raise PlanProblem('memory_not_found', 404)

    def active_commitment(self, goal_id: UUID) -> MemoryItem | None:
        """The latest remembered commitment is the comparison anchor; deleting it stops future comparisons."""
        for item in self.list(goal_id, 'company_fact'):
            if item.goal_id == goal_id and item.data.get('type') == 'commitment':
                return item
        return None


class EventStore:
    def __init__(self, path: Path):
        self.path = path

    def initialize(self):
        with _connect(self.path) as conn, conn:
            conn.execute("""CREATE TABLE IF NOT EXISTS agent_events (
                id TEXT PRIMARY KEY, goal_id TEXT NOT NULL, needs_action INTEGER NOT NULL, body TEXT NOT NULL)""")
            # Claims make each agent step at-most-once across the API loop and separate workers.
            conn.execute("""CREATE TABLE IF NOT EXISTS agent_claims (
                key TEXT PRIMARY KEY, goal_id TEXT NOT NULL, status TEXT NOT NULL, updated_at TEXT NOT NULL)""")

    def add(self, goal_id: UUID, kind: str, title: str, detail: str, **fields) -> AgentEvent:
        event = AgentEvent(id=uuid4(), goal_id=goal_id, kind=kind, title=title[:200], detail=detail[:2000],
                           created_at=datetime.now(UTC), **fields)
        with _connect(self.path) as conn, conn:
            conn.execute('INSERT INTO agent_events VALUES (?, ?, ?, ?)',
                         (str(event.id), str(goal_id), int(event.needs_action and event.resolved_at is None),
                          event.model_dump_json()))
        return event

    def list(self, goal_id: UUID | None, limit: int, offset: int = 0, open_only: bool = False) -> list[AgentEvent]:
        query, args = 'SELECT body FROM agent_events WHERE 1=1', []
        if goal_id is not None:
            query += ' AND goal_id=?'
            args.append(str(goal_id))
        if open_only:
            query += ' AND needs_action=1'
        with _connect(self.path) as conn, conn:
            rows = conn.execute(query + ' ORDER BY rowid DESC LIMIT ? OFFSET ?', (*args, limit, offset)).fetchall()
        return [AgentEvent.model_validate_json(row[0]) for row in rows]

    def resolve(self, goal_id: UUID, event_id: UUID) -> AgentEvent:
        with _connect(self.path) as conn, conn:
            row = conn.execute('SELECT body FROM agent_events WHERE id=? AND goal_id=?',
                               (str(event_id), str(goal_id))).fetchone()
            if row is None:
                raise PlanProblem('event_not_found', 404)
            event = AgentEvent.model_validate_json(row[0])
            if event.resolved_at is None:
                event.resolved_at = datetime.now(UTC)
                conn.execute('UPDATE agent_events SET body=?, needs_action=0 WHERE id=?',
                             (event.model_dump_json(), str(event_id)))
        return event

    def claim(self, key: str, goal_id: UUID) -> bool:
        with _connect(self.path) as conn, conn:
            cursor = conn.execute('INSERT OR IGNORE INTO agent_claims VALUES (?, ?, ?, ?)',
                                  (key, str(goal_id), 'running', datetime.now(UTC).isoformat()))
        return cursor.rowcount == 1

    def finish(self, key: str, status: str = 'done'):
        with _connect(self.path) as conn, conn:
            conn.execute('UPDATE agent_claims SET status=?, updated_at=? WHERE key=?',
                         (status, datetime.now(UTC).isoformat(), key))

    def release(self, key: str):
        """Only for steps that made no outbound call, e.g. a budget pause before plan approval."""
        with _connect(self.path) as conn, conn:
            conn.execute('DELETE FROM agent_claims WHERE key=?', (key,))

    def claimed(self, key: str) -> str | None:
        with _connect(self.path) as conn, conn:
            row = conn.execute('SELECT status FROM agent_claims WHERE key=?', (key,)).fetchone()
        return row[0] if row else None

    def stale_running(self, older_than: timedelta) -> list[tuple[str, UUID]]:
        cutoff = (datetime.now(UTC) - older_than).isoformat()
        with _connect(self.path) as conn, conn:
            rows = conn.execute("SELECT key, goal_id FROM agent_claims WHERE status='running' AND updated_at<?",
                                (cutoff,)).fetchall()
        return [(key, UUID(goal)) for key, goal in rows]
