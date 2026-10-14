import sqlite3
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID, uuid4

from app.domain.models import Goal, GoalCreate


class GoalStore:
    def __init__(self, path: Path):
        self.path = path

    def initialize(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.execute("CREATE TABLE IF NOT EXISTS goals (id TEXT PRIMARY KEY, body TEXT NOT NULL)")
        self.path.chmod(0o600)

    def create(self, data: GoalCreate) -> Goal:
        goal = Goal(**data.model_dump(), id=uuid4(), created_at=datetime.now(UTC))
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.execute("INSERT INTO goals (id, body) VALUES (?, ?)", (str(goal.id), goal.model_dump_json()))
        return goal

    def get(self, goal_id: UUID) -> Goal | None:
        with closing(sqlite3.connect(self.path)) as conn, conn:
            row = conn.execute("SELECT body FROM goals WHERE id = ?", (str(goal_id),)).fetchone()
        return Goal.model_validate_json(row[0]) if row else None

    def list(self, limit: int, offset: int) -> list[Goal]:
        with closing(sqlite3.connect(self.path)) as conn, conn:
            rows = conn.execute(
                "SELECT body FROM goals ORDER BY rowid DESC LIMIT ? OFFSET ?", (limit, offset)
            ).fetchall()
        return [Goal.model_validate_json(row[0]) for row in rows]
