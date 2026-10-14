import hashlib
import json
import re
import sqlite3
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID, uuid4

from pydantic import ValidationError

from app.domain.models import (
    AnalysisCandidates,
    AnalysisCheck,
    CandidateItem,
    CheckCreate,
    CheckedCitation,
    Goal,
    OutboundReceipt,
)
from app.evidence_store import EvidenceStore
from app.privacy.plans import PlanProblem, canonical, redact
from app.privacy.store import OutboundStore
from app.store import GoalStore

GENERIC_MARKETING = re.compile(r'\b(marketing|promotional|advertising)\b', re.I)


def squash(text: str) -> str:
    return re.sub(r'\s+', '', text)


def validated_analysis(goal: Goal, receipt: OutboundReceipt, evidence: EvidenceStore):
    """Validate a successful analysis receipt against its own payload and the current evidence snapshot."""
    plan = receipt.plan
    if plan.purpose != 'analyze' or plan.outcome != 'succeeded' or receipt.result is None:
        raise PlanProblem('analysis_dispatch_not_successful')
    if plan.goal_version != goal.version:
        raise PlanProblem('goal_version_changed')
    try:
        candidates = AnalysisCandidates.model_validate(receipt.result['content'])
        user_payload = json.loads(json.loads(plan.payload_json)['messages'][1]['content'])
    except (ValidationError, KeyError, TypeError, ValueError):
        raise PlanProblem('invalid_model_structure', 422) from None
    clips = user_payload['clips']
    by_ref = {item.ref: item for item in candidates.items}
    if len(by_ref) != len(candidates.items) or set(by_ref) != {clip['ref'] for clip in clips}:
        raise PlanProblem('invalid_model_references', 422)
    citations = []
    for selection, clip in zip(plan.clips, clips, strict=True):
        item = by_ref[clip['ref']]
        # Same characters in the same order; models sometimes drop or add whitespace at line breaks.
        if any(not quote.strip() or squash(quote) not in squash(clip['text']) for quote in item.quotes):
            raise PlanProblem('fabricated_quote', 422)
        # A message index outside the goal can only add a scope, never excuse one: drop it. Commitment
        # coverage decides accusations, so an invalid commitment index still rejects the whole analysis.
        item.message_scope_indices = sorted({i for i in item.message_scope_indices if i < len(goal.stop_scope)})
        indices = (item.stop_scope_indices,)
        if any(len(set(x)) != len(x) or any(i >= len(goal.stop_scope) for i in x) for x in indices):
            raise PlanProblem('invalid_scope_reference', 422)
        found = evidence.get(goal.id, selection.evidence_id)
        if found is None:
            raise PlanProblem('evidence_not_found', 404)
        source = '\n'.join(found[0].text.split('\n')[selection.start_line - 1:selection.end_line])
        if redact(source) != clip['text']:
            raise PlanProblem('evidence_snapshot_changed')
        citations.append(CheckedCitation(
            ref=item.ref, evidence_id=selection.evidence_id,
            locator=f'/api/goals/{goal.id}/evidence/{selection.evidence_id}/text#L{selection.start_line}-L{selection.end_line}',
            source_text=source, reviewed_text=clip['text'], quotes=item.quotes,
            redacted=source != clip['text'],
        ))
    return plan, candidates, citations


def compare(stop_scope: list[str], first: CandidateItem, later: CandidateItem, same_source: bool,
            same_account: bool, chronology: bool) -> tuple[str, str]:
    """comparison-0.2: any user-defined stop scope; the model only names scopes, code decides the status."""
    # Records before 2026-10-12 named the message's own scope in stop_scope_indices; keep reading them.
    covered = set(first.stop_scope_indices)
    observed = set(later.message_scope_indices) or set(later.stop_scope_indices if later.commitment == 'none' else [])
    if later.category == 'marketing':
        # Definitional: any marketing email is an instance of a generic "Marketing/Promotional emails" entry.
        observed |= {i for i, scope in enumerate(stop_scope) if GENERIC_MARKETING.search(scope)}
    if same_source:
        return 'cannot_check', 'Two distinct source documents are required; a forwarded quote is not a new event.'
    if not same_account or not chronology:
        return 'cannot_check', 'Confirm account identity and that the new event followed the commitment taking effect.'
    if not first.quotes or not later.quotes:
        return 'cannot_check', 'Both sides need verified source excerpts.'
    if later.category == 'service':
        # A service message is what the user asked to keep, with or without a promise on file.
        return ('no_conflict_observed',
                'This selected event was classified as a service notice; this does not establish broader compliance.')
    if first.commitment != 'explicit' or not covered:
        # Partial promises are narrower than requested; a human decides whether the later message is covered.
        return 'cannot_check', 'The commitment is vague, partial, or does not explicitly cover a requested stop scope.'
    if later.category != 'marketing':
        return 'cannot_check', 'Mixed or unknown content needs human review.'
    hit = observed & covered
    if hit:
        names = ', '.join(stop_scope[i] for i in sorted(hit))
        return ('possible_conflict',
                f'A message the model classified as {names} arrived after the company promised to stop it, '
                'under the account and timing assumptions shown.')
    if not observed:
        return 'cannot_check', 'The later message was not identified as an instance of any requested stop scope.'
    return 'cannot_check', 'The later message falls outside the scopes the company promised to stop.'


class CheckStore:
    def __init__(self, path: Path):
        self.path = path

    def initialize(self):
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.execute('''CREATE TABLE IF NOT EXISTS analysis_checks (
                id TEXT PRIMARY KEY, goal_id TEXT NOT NULL, input_key TEXT NOT NULL UNIQUE, body TEXT NOT NULL)''')

    def create(self, goal_id: UUID, data: CheckCreate, goals: GoalStore,
               evidence: EvidenceStore, plans: OutboundStore, basis: str = 'user') -> AnalysisCheck:
        goal = goals.get(goal_id)
        if not goal:
            raise PlanProblem('goal_not_found', 404)
        plan, candidates, citations = validated_analysis(goal, plans.get(goal_id, data.plan_id), evidence)
        by_ref = {item.ref: item for item in candidates.items}
        if data.commitment_ref not in by_ref or data.observation_ref not in by_ref:
            raise PlanProblem('selected_reference_not_found', 422)
        first, later = by_ref[data.commitment_ref], by_ref[data.observation_ref]
        first_source = next(x.evidence_id for x in citations if x.ref == first.ref)
        later_source = next(x.evidence_id for x in citations if x.ref == later.ref)
        status, reason = compare(goal.stop_scope, first, later, first_source == later_source,
                                 data.same_account_confirmed, data.chronology_confirmed)
        check = AnalysisCheck(
            id=uuid4(), goal_id=goal_id, goal_version=goal.version, plan_id=plan.id,
            commitment_ref=data.commitment_ref, observation_ref=data.observation_ref,
            status=status, reason=reason, candidates=candidates, citations=citations,
            same_account_confirmed=data.same_account_confirmed, chronology_confirmed=data.chronology_confirmed,
            confirmation_basis=basis, model_id=json.loads(plan.payload_json)['model'], created_at=datetime.now(UTC),
        )
        key = hashlib.sha256((str(goal_id) + canonical(data.model_dump(mode='json'))).encode()).hexdigest()
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.execute('INSERT OR IGNORE INTO analysis_checks VALUES (?, ?, ?, ?)',
                         (str(check.id), str(goal_id), key, check.model_dump_json()))
            saved = conn.execute('SELECT body FROM analysis_checks WHERE input_key=?', (key,)).fetchone()
        return AnalysisCheck.model_validate_json(saved[0])

    def list(self, goal_id: UUID, limit: int, offset: int) -> list[AnalysisCheck]:
        with closing(sqlite3.connect(self.path)) as conn, conn:
            rows = conn.execute('SELECT body FROM analysis_checks WHERE goal_id=? ORDER BY rowid DESC LIMIT ? OFFSET ?',
                                (str(goal_id), limit, offset)).fetchall()
        return [AnalysisCheck.model_validate_json(row[0]) for row in rows]

    def get(self, goal_id: UUID, check_id: UUID) -> AnalysisCheck:
        with closing(sqlite3.connect(self.path)) as conn, conn:
            row = conn.execute('SELECT body FROM analysis_checks WHERE goal_id=? AND id=?',
                               (str(goal_id), str(check_id))).fetchone()
        if row is None:
            raise PlanProblem('check_not_found', 404)
        return AnalysisCheck.model_validate_json(row[0])
