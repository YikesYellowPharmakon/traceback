"""Simulated inbox: scripted synthetic emails delivered on a compressed clock. Always labelled as simulated."""

import re
import sqlite3
from contextlib import closing
from datetime import UTC, datetime, timedelta
from email.message import EmailMessage
from email.utils import format_datetime
from pathlib import Path
from uuid import UUID

from app.domain.models import Goal
from app.evidence_store import EvidenceStore
from app.ingest.parser import parse_document
from app.privacy.plans import PlanProblem

ACCOUNT = 'you@account.example'


def _scenario(company: str) -> list[tuple[str, str, str]]:
    return [
        ('confirmation', 'Your communication preferences have been updated',
         f'Hello,\n\nThanks for contacting {company} customer care.\n'
         'We have updated your preferences. Marketing emails for this account will stop from today.\n'
         'You will still receive order receipts and security notices.\n\n'
         f'{company} Customer Care'),
        ('receipt', 'Your order has shipped',
         'Thanks for your order.\nYour order has shipped and will arrive on Thursday.\n'
         'Keep this email as your receipt.\n'),
        ('promotion', 'Weekend sale: 30% off everything',
         'Hi there,\nOur biggest weekend sale is here. Browse the new collection and take 30% off everything '
         'until Sunday.\nShop now and enjoy free delivery.\n'),
    ]


def _slug(company: str) -> str:
    return re.sub(r'[^a-z0-9]+', '-', company.lower()).strip('-')[:40] or 'company'


class InboxSimulator:
    def __init__(self, path: Path):
        self.path = path
        self.evidence = EvidenceStore(path)

    def initialize(self):
        with closing(sqlite3.connect(self.path, timeout=10)) as conn, conn:
            conn.execute("""CREATE TABLE IF NOT EXISTS simulated_inbox (
                goal_id TEXT NOT NULL, idx INTEGER NOT NULL, deliver_at TEXT NOT NULL, filename TEXT NOT NULL,
                raw BLOB NOT NULL, delivered INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (goal_id, idx))""")

    def start(self, goal: Goal, interval_seconds: int) -> dict:
        if 'manual_import' not in goal.allowed_sources:
            raise PlanProblem('manual_import_goal_required', 403)
        now = datetime.now(UTC).replace(microsecond=0)
        sender = f'care@{_slug(goal.company)}.example'
        rows = []
        for index, (name, subject, body) in enumerate(_scenario(goal.company)):
            when = now + timedelta(seconds=interval_seconds * index)
            message = EmailMessage()
            message['From'] = f'{goal.company} <{sender}>'
            message['To'] = ACCOUNT
            message['Subject'] = subject
            message['Date'] = format_datetime(when)
            message['X-Traceback-Simulated'] = 'true'
            message.set_content(body)
            rows.append((str(goal.id), index, when.isoformat(), f'simulated-{index + 1}-{name}.eml',
                         bytes(message)))
        with closing(sqlite3.connect(self.path, timeout=10)) as conn, conn:
            conn.execute('BEGIN IMMEDIATE')
            if conn.execute('SELECT 1 FROM simulated_inbox WHERE goal_id=?', (str(goal.id),)).fetchone():
                raise PlanProblem('simulation_already_started')
            conn.executemany('INSERT INTO simulated_inbox (goal_id, idx, deliver_at, filename, raw) '
                             'VALUES (?, ?, ?, ?, ?)', rows)
        return self.status(goal.id)

    def status(self, goal_id: UUID) -> dict:
        with closing(sqlite3.connect(self.path, timeout=10)) as conn, conn:
            rows = conn.execute('SELECT idx, deliver_at, filename, delivered FROM simulated_inbox WHERE goal_id=? '
                                'ORDER BY idx', (str(goal_id),)).fetchall()
        return {'simulated': True, 'messages': [
            {'index': i, 'deliver_at': at, 'filename': name, 'delivered': bool(done)} for i, at, name, done in rows]}

    def deliver_due(self) -> int:
        now = datetime.now(UTC).isoformat()
        with closing(sqlite3.connect(self.path, timeout=10)) as conn, conn:
            conn.execute('BEGIN IMMEDIATE')
            rows = conn.execute('SELECT goal_id, idx, filename, raw FROM simulated_inbox WHERE delivered=0 '
                                'AND deliver_at<=? ORDER BY deliver_at, idx', (now,)).fetchall()
            conn.executemany('UPDATE simulated_inbox SET delivered=1 WHERE goal_id=? AND idx=?',
                             [(goal, idx) for goal, idx, _, _ in rows])
        for goal, _, filename, raw in rows:
            self.evidence.save(UUID(goal), filename, 'eml', raw, parse_document(raw, 'eml'))
        return len(rows)
