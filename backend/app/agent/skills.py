"""Reusable agent skills. Each model call goes through an immutable plan approved under a standing grant.

Skills return validated results only. The model proposes categories, quotes and wording; application code
decides statuses, recipients, dates and permissions.
"""

from dataclasses import dataclass
from email.utils import parseaddr
from urllib.parse import urlsplit

from pydantic import ValidationError

from app.domain.models import (
    ClipSelection,
    ContactChoice,
    DraftText,
    EvidenceDetail,
    Goal,
    OutboundDetail,
    OutboundReceipt,
    PlanCreate,
    PlanDecision,
    SkillInfo,
    StandingGrant,
)
from app.evidence_store import EvidenceStore
from app.privacy.plans import PlanProblem, build_contact_choice_plan, build_draft_plan, build_plan
from app.privacy.store import OutboundStore
from app.providers.transport import ProviderTransport
from app.services.checks import validated_analysis
from app.services.drafts import validate_contact_url

SKILLS = [
    SkillInfo(name='classify_message', provider='nebius', purpose='analyze',
              description='Reads each new message against your stop and keep lists, extracts any promise the '
                          'company makes, and quotes the exact words it relied on.',
              model_role='Semantic classification and commitment extraction with verbatim quotes'),
    SkillInfo(name='compare_commitment', provider='local', purpose=None,
              description='Checks a later message against the remembered promise: same account, later date, and a '
                          'scope the company promised to stop. Code decides; unknown stays unknown.',
              model_role='None (deterministic rule comparison-0.2)'),
    SkillInfo(name='find_official_contact', provider='tavily', purpose='public_company_search',
              description='Searches the public web for the company name only, then asks Nemotron to pick the '
                          "company's own privacy page. You confirm it before any draft can be approved.",
              model_role='Chooses the official result; domain checked by code'),
    SkillInfo(name='draft_followup', provider='nebius', purpose='draft_followup',
              description='Writes a short follow-up citing the promise and the later message. The recipient, '
                          'kept services and verbatim excerpts are added by code.',
              model_role='Writes the prose of the request'),
    SkillInfo(name='response_deadline', provider='local', purpose=None,
              description='After you export a request, tracks the one-month response window.',
              model_role='None (calendar arithmetic)'),
]


class BudgetPaused(Exception):
    def __init__(self, code: str):
        self.code = code


@dataclass
class SkillContext:
    plans: OutboundStore
    evidence: EvidenceStore
    gateway: ProviderTransport
    global_daily_limit: int | None = None

    @property
    def model(self) -> str:
        return self.gateway.config.model

    def run(self, goal: Goal, grant: StandingGrant, plan: OutboundDetail) -> OutboundReceipt:
        """Create -> approve under grant -> dispatch exactly once. Budget refusal revokes the unsent plan."""
        self.plans.create(plan)
        try:
            self.plans.approve_under_grant(goal.id, plan.id, grant.id, self.global_daily_limit)
        except PlanProblem as exc:
            self.plans.decide(goal.id, plan.id, PlanDecision(payload_sha256=plan.payload_sha256,
                                                             authorization_version=plan.authorization_version), 'revoke')
            if exc.code in {'grant_daily_limit_reached', 'global_daily_limit_reached'}:
                raise BudgetPaused(exc.code) from None
            raise
        return self.plans.dispatch(goal.id, plan.id, self.gateway)


def whole_message_clip(evidence: EvidenceDetail) -> ClipSelection:
    """Automatic clip: the longest prefix of whole lines within the 4000-character plan limit."""
    lines, total, end = evidence.text.split('\n'), 0, 0
    for index, line in enumerate(lines, start=1):
        total += len(line) + (1 if index > 1 else 0)
        if total > 4000:
            break
        end = index
    if end == 0 or not '\n'.join(lines[:end]).strip():
        raise PlanProblem('clip_empty_or_too_large', 422)
    return ClipSelection(evidence_id=evidence.id, start_line=1, end_line=end)


def classify(ctx: SkillContext, goal: Goal, grant: StandingGrant, messages: list[EvidenceDetail]):
    plan = build_plan(goal, PlanCreate(purpose='analyze', clips=[whole_message_clip(m) for m in messages]),
                      ctx.evidence, ctx.model)
    receipt = ctx.run(goal, grant, plan)
    if receipt.plan.outcome != 'succeeded':
        raise PlanProblem(receipt.plan.error_code or 'provider_failed', 502)
    return validated_analysis(goal, ctx.plans.get(goal.id, plan.id), ctx.evidence)


def address(value: str | None) -> str | None:
    found = parseaddr(value or '')[1].strip().lower()
    return found if '@' in found else None


def same_account(goal: Goal, first: EvidenceDetail, later: EvidenceDetail) -> bool:
    """Header rule: both messages addressed to the same mailbox (or to the goal's account reference)."""
    a, b = address(first.recipient), address(later.recipient)
    account = address(goal.account_ref)
    return bool(a and b and (a == b or (account is not None and a == account and b == account)))


def later_in_time(first: EvidenceDetail, later: EvidenceDetail) -> bool:
    return bool(first.observed_at and later.observed_at and later.observed_at > first.observed_at)


def find_official_contact(ctx: SkillContext, goal: Goal, grant: StandingGrant) -> dict:
    search = build_plan(goal, PlanCreate(purpose='public_company_search', public_company=goal.company),
                        ctx.evidence, ctx.model)
    receipt = ctx.run(goal, grant, search)
    if receipt.plan.outcome != 'succeeded':
        raise PlanProblem(receipt.plan.error_code or 'provider_failed', 502)
    results = [r for r in (receipt.result or {}).get('results', []) if isinstance(r, dict)]
    if not results:
        return {'search_plan_id': str(search.id), 'found': False, 'reason': 'Search returned no results.'}
    choose = build_contact_choice_plan(goal, ctx.model, results)
    picked = ctx.run(goal, grant, choose)
    if picked.plan.outcome != 'succeeded':
        raise PlanProblem(picked.plan.error_code or 'provider_failed', 502)
    try:
        choice = ContactChoice.model_validate(picked.result['content'])
    except (ValidationError, KeyError, TypeError):
        raise PlanProblem('invalid_model_structure', 422) from None
    base = {'search_plan_id': str(search.id), 'choice_plan_id': str(choose.id), 'reason': choice.reason,
            'results': [{'url': str(r.get('url', ''))[:500], 'title': str(r.get('title', ''))[:200]} for r in results]}
    if choice.result_index is None or choice.official_domain is None or choice.result_index >= len(results):
        return {**base, 'found': False}
    url = str(results[choice.result_index].get('url', ''))
    # The model names the registrable domain; code requires the page host to be that domain or a subdomain,
    # then records the exact host for the user's confirmation.
    claimed = choice.official_domain.lower().strip('.')
    host = (urlsplit(url).hostname or '').lower()
    exact = host.removeprefix('www.')
    try:
        if not (exact == claimed or exact.endswith('.' + claimed)):
            raise PlanProblem('domain_mismatch', 422)
        validate_contact_url(url, exact)
    except PlanProblem:
        return {**base, 'found': False, 'reason': 'The suggested page is not on the suggested domain; review manually.'}
    return {**base, 'found': True, 'url': url, 'official_domain': exact,
            'title': str(results[choice.result_index].get('title', ''))[:200]}


def draft_followup(ctx: SkillContext, goal: Goal, grant: StandingGrant, check, first_date, later_date):
    by_ref = {c.ref: c for c in check.citations}
    commitment = {'quotes': by_ref[check.commitment_ref].quotes, 'date': first_date}
    later = {'quotes': by_ref[check.observation_ref].quotes, 'date': later_date}
    plan = build_draft_plan(goal, ctx.model, commitment, later)
    receipt = ctx.run(goal, grant, plan)
    if receipt.plan.outcome != 'succeeded':
        raise PlanProblem(receipt.plan.error_code or 'provider_failed', 502)
    try:
        return plan.id, DraftText.model_validate(receipt.result['content'])
    except (ValidationError, KeyError, TypeError):
        raise PlanProblem('invalid_model_structure', 422) from None
