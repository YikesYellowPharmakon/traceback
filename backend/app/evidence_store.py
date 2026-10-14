import hashlib
import sqlite3
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID, uuid4

from app.domain.models import EvidenceDetail, EvidenceImportResult
from app.ingest.parser import ParsedText


class EvidenceStore:
    def __init__(self, path: Path):
        self.path = path

    def initialize(self) -> None:
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.execute("""CREATE TABLE IF NOT EXISTS evidence (
                id TEXT PRIMARY KEY, goal_id TEXT NOT NULL REFERENCES goals(id), source TEXT NOT NULL,
                sha256 TEXT NOT NULL, body TEXT NOT NULL, original BLOB NOT NULL,
                UNIQUE(goal_id, source, sha256))""")

    def save(self, goal_id: UUID, filename: str, source: str, raw: bytes, parsed: ParsedText) -> EvidenceImportResult:
        digest = hashlib.sha256(raw).hexdigest()
        evidence_id = uuid4()
        line_count = len(parsed.text.split("\n"))
        evidence = EvidenceDetail(
            id=evidence_id, goal_id=goal_id, source=source, provenance="synthetic",
            locator=f"/api/goals/{goal_id}/evidence/{evidence_id}/text#L1-L{line_count}", content_sha256=digest,
            observed_at=parsed.observed_at,
            time_basis="unverified_header" if parsed.observed_at else "unknown",
            subject_ref=None, filename=filename, imported_at=datetime.now(UTC),
            raw_size=len(raw), text=parsed.text, line_count=line_count,
            sender=parsed.sender, recipient=parsed.recipient, subject=parsed.subject,
            warnings=parsed.warnings,
        )
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.execute("PRAGMA foreign_keys = ON")
            cursor = conn.execute(
                "INSERT OR IGNORE INTO evidence VALUES (?, ?, ?, ?, ?, ?)",
                (str(evidence.id), str(goal_id), source, digest, evidence.model_dump_json(), raw),
            )
            row = conn.execute(
                "SELECT body FROM evidence WHERE goal_id=? AND source=? AND sha256=?",
                (str(goal_id), source, digest),
            ).fetchone()
        return EvidenceImportResult(evidence=EvidenceDetail.model_validate_json(row[0]), duplicate=cursor.rowcount == 0)

    def list(self, goal_id: UUID, limit: int, offset: int) -> list[EvidenceDetail]:
        with closing(sqlite3.connect(self.path)) as conn, conn:
            rows = conn.execute(
                "SELECT body FROM evidence WHERE goal_id=? ORDER BY rowid DESC LIMIT ? OFFSET ?",
                (str(goal_id), limit, offset),
            ).fetchall()
        return [EvidenceDetail.model_validate_json(row[0]) for row in rows]

    def get(self, goal_id: UUID, evidence_id: UUID) -> tuple[EvidenceDetail, bytes] | None:
        with closing(sqlite3.connect(self.path)) as conn, conn:
            row = conn.execute("SELECT body, original FROM evidence WHERE id=? AND goal_id=?", (str(evidence_id), str(goal_id))).fetchone()
        return (EvidenceDetail.model_validate_json(row[0]), row[1]) if row else None
