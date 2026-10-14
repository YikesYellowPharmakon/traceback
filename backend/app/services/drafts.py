import hashlib
import re
import sqlite3
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import urlsplit
from uuid import UUID, uuid4

from app.domain.models import ContactVerify, DraftApproval, DraftCreate, DraftDetail, VerifiedContact
from app.privacy.plans import PlanProblem
from app.privacy.store import OutboundStore
from app.services.checks import CheckStore
from app.store import GoalStore


def validate_contact_url(url: str, official_domain: str):
    try:
        parsed = urlsplit(url)
        host = parsed.hostname or ''
        # Do not silently map Unicode hostnames: browsers and Python's IDNA codec
        # can disagree. Users must review the explicit ASCII/punycode form.
        domain = official_domain.lower()
        label = r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
        if (not domain.isascii() or len(domain) > 253 or not re.fullmatch(rf'{label}(?:\.{label})+', domain)
                or re.fullmatch(r'(?:[0-9]+|0x[0-9a-f]*)', domain.rsplit('.', 1)[-1])):
            raise ValueError
        if (parsed.scheme != 'https' or parsed.username is not None or parsed.password is not None or parsed.port not in {None, 443}
                or host.lower() not in {domain, 'www.' + domain} or '.' not in domain
                or parsed.netloc.lower() not in {host.lower(), host.lower() + ':443'}
                or '\\' in url or any(char.isspace() or ord(char) < 32 or ord(char) == 127 for char in url)
                or domain.endswith(('.localhost', '.local'))):
            raise ValueError
    except (ValueError, UnicodeError):
        raise PlanProblem('invalid_official_contact_url', 422) from None


class DraftStore:
    def __init__(self, path: Path):
        self.path = path

    def initialize(self):
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.execute('CREATE TABLE IF NOT EXISTS verified_contacts (id TEXT PRIMARY KEY, goal_id TEXT NOT NULL, body TEXT NOT NULL)')
            conn.execute('CREATE TABLE IF NOT EXISTS drafts (id TEXT PRIMARY KEY, goal_id TEXT NOT NULL, body TEXT NOT NULL)')

    def verify_contact(self, goal_id: UUID, data: ContactVerify, plans: OutboundStore) -> VerifiedContact:
        receipt = plans.get(goal_id, data.search_plan_id)
        if receipt.plan.purpose != 'public_company_search' or receipt.plan.outcome != 'succeeded' or not receipt.result:
            raise PlanProblem('successful_search_required')
        goal = GoalStore(self.path).get(goal_id)
        if goal is None or receipt.plan.goal_version != goal.version:
            raise PlanProblem('goal_version_changed')
        results = receipt.result.get('results', [])
        if not any(isinstance(item, dict) and item.get('url') == data.url for item in results):
            raise PlanProblem('contact_not_in_search_results', 422)
        validate_contact_url(data.url, data.official_domain)
        contact = VerifiedContact(id=uuid4(), goal_id=goal_id, search_plan_id=data.search_plan_id,
                                  url=data.url, official_domain=data.official_domain, verified_at=datetime.now(UTC))
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.execute('INSERT INTO verified_contacts VALUES (?, ?, ?)', (str(contact.id), str(goal_id), contact.model_dump_json()))
        return contact

    def get_contact(self, goal_id: UUID, contact_id: UUID) -> VerifiedContact:
        with closing(sqlite3.connect(self.path)) as conn, conn:
            row = conn.execute('SELECT body FROM verified_contacts WHERE id=? AND goal_id=?',
                               (str(contact_id), str(goal_id))).fetchone()
        if row is None:
            raise PlanProblem('contact_not_found', 404)
        return VerifiedContact.model_validate_json(row[0])

    def create(self, goal_id: UUID, data: DraftCreate, checks: CheckStore) -> DraftDetail:
        check = checks.get(goal_id, data.check_id)
        if check.status != 'possible_conflict':
            raise PlanProblem('possible_conflict_check_required')
        contact = self.get_contact(goal_id, data.contact_id) if data.contact_id else None
        goal = GoalStore(self.path).get(goal_id)
        if goal is None or goal.version != check.goal_version:
            raise PlanProblem('goal_version_changed')
        selected = [x for x in check.citations if x.ref in {check.commitment_ref, check.observation_ref}]
        excerpts = '\n\n'.join(f'Record {index + 1}:\n{citation.source_text}' for index, citation in enumerate(selected))
        body = (
            'Subject: Follow-up on my marketing preferences\n\n'
            'Hello privacy team,\n\n'
            f'I asked to stop: {"; ".join(goal.stop_scope)}. '
            f'I asked to preserve: {"; ".join(goal.preserve_scope)}. '
            'The selected records appear to show marketing after a commitment to stop it. '
            'I have reviewed that the records concern the same account and that the later event followed the commitment taking effect.\n\n'
            'Please clarify whether marketing emails have stopped and explain the later message. '
            f'Please preserve: {"; ".join(goal.preserve_scope)}.\n\n'
            'Supporting records (review these excerpts before sharing):\n\n' + excerpts + '\n\nThank you.\n'
        )
        if len(body) > 20000:
            raise PlanProblem('draft_too_large', 422)
        content_hash = hashlib.sha256(((contact.url if contact else '') + '\n' + body).encode()).hexdigest()
        draft = DraftDetail(id=uuid4(), goal_id=goal_id, version=1, recipient_url=contact.url if contact else None,
                            body=body, evidence_ids=list(dict.fromkeys(x.evidence_id for x in selected)),
                            status='draft', approved_content_sha256=None, check_id=check.id,
                            contact_id=contact.id if contact else None, content_sha256=content_hash, created_at=datetime.now(UTC))
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.execute('INSERT INTO drafts VALUES (?, ?, ?)', (str(draft.id), str(goal_id), draft.model_dump_json()))
        return draft

    def list_contacts(self, goal_id: UUID) -> list[VerifiedContact]:
        with closing(sqlite3.connect(self.path)) as conn, conn:
            rows = conn.execute('SELECT body FROM verified_contacts WHERE goal_id=? ORDER BY rowid DESC LIMIT 20',
                                (str(goal_id),)).fetchall()
        return [VerifiedContact.model_validate_json(row[0]) for row in rows]

    def create_agent(self, goal_id: UUID, check, contact: VerifiedContact, subject: str, paragraphs: list[str],
                     plan_id: UUID) -> DraftDetail:
        """Model-written prose; application code fixes the recipient, greeting, kept scopes and verbatim excerpts."""
        if check.status != 'possible_conflict':
            raise PlanProblem('possible_conflict_check_required')
        goal = GoalStore(self.path).get(goal_id)
        if goal is None or goal.version != check.goal_version:
            raise PlanProblem('goal_version_changed')
        for text in [subject, *paragraphs]:
            if re.search(r'@|https?://|www\.|\[(?:EMAIL|URL|NUMBER)\]', text, re.I) or '\n\n' in text.strip():
                raise PlanProblem('draft_text_rejected', 422)
        selected = [x for x in check.citations if x.ref in {check.commitment_ref, check.observation_ref}]
        excerpts = '\n\n'.join(f'Record {index + 1}:\n{citation.source_text}' for index, citation in enumerate(selected))
        body = (f'Subject: {subject.strip()}\n\nHello privacy team,\n\n' + '\n\n'.join(p.strip() for p in paragraphs)
                + f'\n\nPlease keep: {"; ".join(goal.preserve_scope)}.'
                + '\n\nSupporting records (review these excerpts before sharing):\n\n' + excerpts + '\n\nThank you.\n')
        if len(body) > 20000:
            raise PlanProblem('draft_too_large', 422)
        draft = DraftDetail(id=uuid4(), goal_id=goal_id, version=1, recipient_url=contact.url, body=body,
                            evidence_ids=list(dict.fromkeys(x.evidence_id for x in selected)), status='draft',
                            approved_content_sha256=None, check_id=check.id, contact_id=contact.id,
                            content_sha256=hashlib.sha256((contact.url + '\n' + body).encode()).hexdigest(),
                            created_at=datetime.now(UTC), generated_by='nemotron', generation_plan_id=plan_id)
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.execute('INSERT INTO drafts VALUES (?, ?, ?)', (str(draft.id), str(goal_id), draft.model_dump_json()))
        return draft

    def _read(self, conn, goal_id: UUID, draft_id: UUID):
        row = conn.execute('SELECT body FROM drafts WHERE id=? AND goal_id=?', (str(draft_id), str(goal_id))).fetchone()
        if row is None:
            raise PlanProblem('draft_not_found', 404)
        return DraftDetail.model_validate_json(row[0])

    def get(self, goal_id: UUID, draft_id: UUID):
        with closing(sqlite3.connect(self.path)) as conn, conn:
            return self._read(conn, goal_id, draft_id)

    def list(self, goal_id: UUID, limit: int, offset: int):
        with closing(sqlite3.connect(self.path)) as conn, conn:
            rows = conn.execute('SELECT body FROM drafts WHERE goal_id=? ORDER BY rowid DESC LIMIT ? OFFSET ?',
                                (str(goal_id), limit, offset)).fetchall()
        return [DraftDetail.model_validate_json(row[0]) for row in rows]

    def approve(self, goal_id: UUID, draft_id: UUID, data: DraftApproval):
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.execute('BEGIN IMMEDIATE')
            draft = self._read(conn, goal_id, draft_id)
            if draft.status != 'draft' or draft.version != data.version or draft.content_sha256 != data.content_sha256:
                raise PlanProblem('stale_draft_approval')
            if draft.recipient_url is None:
                raise PlanProblem('verified_contact_required')
            draft.status, draft.approved_content_sha256 = 'approved', draft.content_sha256
            conn.execute('UPDATE drafts SET body=? WHERE id=?', (draft.model_dump_json(), str(draft.id)))
        return draft

    def export(self, goal_id: UUID, draft_id: UUID):
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.execute('BEGIN IMMEDIATE')
            draft = self._read(conn, goal_id, draft_id)
            digest = hashlib.sha256(((draft.recipient_url or '') + '\n' + draft.body).encode()).hexdigest()
            if draft.status not in {'approved', 'exported'} or draft.approved_content_sha256 != digest:
                raise PlanProblem('approved_draft_required')
            draft.status = 'exported'
            conn.execute('UPDATE drafts SET body=? WHERE id=?', (draft.model_dump_json(), str(draft.id)))
        return draft
