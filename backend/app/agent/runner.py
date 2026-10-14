"""The background agent loop: new message -> classify -> compare -> contact -> draft -> deadline.

Every step is claimed at most once. A step that started an outbound call is never retried automatically;
the user can ask for a fresh attempt, which creates a new plan under the same standing grant.
"""

import re
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID

from app.agent import skills
from app.agent.deadline import add_one_month
from app.agent.stores import EventStore, GrantStore, MemoryStore
from app.domain.models import AgentEvent, CheckCreate, EvidenceDetail, Goal, StandingGrant
from app.evidence_store import EvidenceStore
from app.privacy.plans import PlanProblem
from app.privacy.store import OutboundStore
from app.providers.transport import ProviderTransport
from app.services.checks import CheckStore
from app.services.drafts import DraftStore
from app.store import GoalStore

PROMISE_WORDS = re.compile(r'\b(stop|no longer|unsubscrib|opted? out|removed?|will not|won.t)\w*', re.I)


def promise_first(quotes: list[str], scopes: list[str]) -> list[str]:
    """Order verified quotes so the one stating the promise leads; the model may list a greeting first."""
    words = {w.lower() for scope in scopes for w in re.findall(r'[a-z]{4,}', scope.lower())}
    def score(quote: str) -> tuple[int, int]:
        return (bool(PROMISE_WORDS.search(quote)) + sum(w in quote.lower() for w in words), len(quote))
    return sorted(quotes, key=score, reverse=True)


CATEGORY_TEXT = {'marketing': 'marketing', 'service': 'a service message', 'mixed': 'mixed content',
                 'unknown': 'unclear'}


class AgentRunner:
    def __init__(self, path: Path, gateway: ProviderTransport, global_daily_limit: int | None = None):
        self.goals, self.evidence = GoalStore(path), EvidenceStore(path)
        self.plans, self.checks, self.drafts = OutboundStore(path), CheckStore(path), DraftStore(path)
        self.grants, self.memory, self.events = GrantStore(path), MemoryStore(path), EventStore(path)
        self.ctx = skills.SkillContext(self.plans, self.evidence, gateway, global_daily_limit)

    def initialize(self):
        for store in (self.goals, self.evidence, self.plans, self.checks, self.drafts, self.grants, self.memory,
                      self.events):
            store.initialize()

    # ---- loop entry points -------------------------------------------------------------------------

    def tick(self, goal_id: UUID | None = None) -> list[AgentEvent]:
        created: list[AgentEvent] = []
        for key, owner in self.events.stale_running(timedelta(minutes=10)):
            # An interrupted step may have started a call; record it and never replay it.
            self.events.finish(key, 'interrupted')
            created.append(self.events.add(owner, 'error', 'A step was interrupted',
                                           'The agent stopped mid-step. It will not repeat a call that may have '
                                           'started. Use "Try again" to run a fresh, separately audited attempt.',
                                           data={'claim': key}, needs_action=True))
        ids = [goal_id] if goal_id else self.grants.active_goal_ids()
        for gid in ids:
            goal = self.goals.get(gid)
            if goal is not None:
                created += self.process_goal(goal)
        return created

    def process_goal(self, goal: Goal) -> list[AgentEvent]:
        out: list[AgentEvent] = []
        self._auto_resolve(goal)
        out += self._deadlines(goal)
        grant = self.grants.active(goal.id)
        if grant is None:
            return out
        try:
            for message in self._new_messages(goal):
                out += self._step(goal, f'msg:{message.id}', lambda m=message: self._handle_message(goal, grant, m))
            for check in self.checks.list(goal.id, 20, 0):
                if check.status != 'possible_conflict':
                    continue
                contacts = self.drafts.list_contacts(goal.id)
                if not contacts:
                    out += self._step(goal, f'contact:{goal.id}', lambda: self._find_contact(goal, grant))
                elif not any(d.check_id == check.id for d in self.drafts.list(goal.id, 100, 0)):
                    out += self._step(goal, f'draft:{check.id}:{contacts[0].id}',
                                      lambda c=check, k=contacts[0]: self._draft(goal, grant, c, k))
        except skills.BudgetPaused as exc:
            key = f'paused:{goal.id}:{datetime.now(UTC).date()}'
            if self.events.claim(key, goal.id):
                self.events.finish(key)
                out.append(self.events.add(
                    goal.id, 'paused', 'Paused: daily limit reached',
                    'The agent stopped before sending anything more today. New messages wait until tomorrow, or '
                    'you can raise the limit in Permissions.', data={'code': exc.code}, needs_action=True))
        return out

    def retry(self, goal: Goal, key: str) -> bool:
        if self.events.claimed(key) in {'failed', 'interrupted'}:
            self.events.release(key)
            return True
        return False

    # ---- steps ---------------------------------------------------------------------------------------

    def _step(self, goal: Goal, key: str, action) -> list[AgentEvent]:
        if not self.events.claim(key, goal.id):
            return []
        try:
            result = action()
        except skills.BudgetPaused:
            # The budget refusal happened before this step's next call. Calls it already made stay audited;
            # tomorrow the step runs again as new, separately approved plans, never a replay.
            self.events.release(key)
            raise
        except PlanProblem as exc:
            self.events.finish(key, 'failed')
            return [self.events.add(goal.id, 'error', 'A step did not complete',
                                    f'The agent stopped safely ({exc.code}). Nothing was sent to the company.',
                                    data={'claim': key, 'code': exc.code}, needs_action=True)]
        self.events.finish(key)
        return result

    def _new_messages(self, goal: Goal) -> list[EvidenceDetail]:
        items = [e for e in self.evidence.list(goal.id, 100, 0) if self.events.claimed(f'msg:{e.id}') is None]
        return sorted(items, key=lambda e: (e.observed_at or e.imported_at, e.imported_at))

    def _handle_message(self, goal: Goal, grant: StandingGrant, message: EvidenceDetail) -> list[AgentEvent]:
        label = message.subject or message.filename
        seen = any(e.kind == 'message' and message.id in e.evidence_ids for e in self.events.list(goal.id, 100))
        out = [] if seen else [self.events.add(goal.id, 'message', f'New message: {label}',
                                               f'From {message.sender or "an unknown sender"}. The agent is reading it.',
                                               evidence_ids=[message.id])]
        anchor = self.memory.active_commitment(goal.id)
        anchor_msg = None
        if anchor is not None:
            found = self.evidence.get(goal.id, UUID(anchor.data['evidence_id']))
            anchor_msg = found[0] if found else None
        if anchor_msg is None or anchor_msg.id == message.id:
            plan, candidates, citations = skills.classify(self.ctx, goal, grant, [message])
            item = candidates.items[0]
            out += self._maybe_remember(goal, message, item, plan.id)
            if not any(e.kind == 'commitment' for e in out):
                out.append(self.events.add(
                    goal.id, 'classified', f'Read as {CATEGORY_TEXT[item.category]}',
                    'No promise from the company is on file yet, so there is nothing to compare it with.'
                    if anchor_msg is None else 'Recorded.', skill='classify_message', plan_ids=[plan.id],
                    evidence_ids=[message.id], data={'quotes': item.quotes, 'category': item.category}))
            return out
        plan, candidates, citations = skills.classify(self.ctx, goal, grant, [anchor_msg, message])
        account_ok, time_ok = skills.same_account(goal, anchor_msg, message), skills.later_in_time(anchor_msg, message)
        check = self.checks.create(goal.id, CheckCreate(plan_id=plan.id, commitment_ref='clip-1',
                                                        observation_ref='clip-2', same_account_confirmed=account_ok,
                                                        chronology_confirmed=time_ok),
                                   self.goals, self.evidence, self.plans, basis='header_rule')
        later = next(i for i in candidates.items if i.ref == 'clip-2')
        common = {'skill': 'compare_commitment', 'plan_ids': [plan.id], 'evidence_ids': [anchor_msg.id, message.id],
                  'check_id': check.id}
        if check.status == 'possible_conflict':
            out.append(self.events.add(goal.id, 'finding', 'Possible conflict with their promise',
                                       f'{check.reason} This is a candidate for review, not a legal finding.', **common))
            self.memory.remember('open_question', f'Why did "{label}" arrive after the promise to stop?', goal.id,
                                 goal.company, evidence_ids=[anchor_msg.id, message.id], plan_id=plan.id,
                                 data={'check_id': str(check.id)})
        elif check.status == 'no_conflict_observed':
            out.append(self.events.add(goal.id, 'no_conflict', 'Kept: this looks like a service message',
                                       'It matches what you asked to keep. No action needed.', **common))
        elif not (account_ok and time_ok):
            missing = [x for x, ok in (('the same account', account_ok), ('arriving after the promise', time_ok))
                       if not ok]
            out.append(self.events.add(
                goal.id, 'needs_review', 'Please confirm before the agent compares',
                f'The headers do not establish {" and ".join(missing)}. Confirm only if you know it is true.',
                needs_action=True, data={'plan_id': str(plan.id), 'category': later.category,
                                         'account_ok': account_ok, 'chronology_ok': time_ok}, **common))
        else:
            out.append(self.events.add(goal.id, 'classified', f'Read as {CATEGORY_TEXT[later.category]}',
                                       check.reason, **common))
        out += self._maybe_remember(goal, message, later, plan.id)
        return out

    def _maybe_remember(self, goal, message, item, plan_id) -> list[AgentEvent]:
        if item.commitment != 'explicit' or not item.stop_scope_indices or not item.quotes:
            return []
        scopes = [goal.stop_scope[i] for i in item.stop_scope_indices]
        when = message.observed_at.date().isoformat() if message.observed_at else 'an unknown date'
        quotes = promise_first(item.quotes, scopes)
        self.memory.remember('company_fact', f'{goal.company} promised on {when}: "{quotes[0]}"', goal.id,
                             goal.company, evidence_ids=[message.id], plan_id=plan_id,
                             data={'type': 'commitment', 'evidence_id': str(message.id), 'scopes': scopes,
                                   'observed_at': message.observed_at.isoformat() if message.observed_at else None})
        return [self.events.add(goal.id, 'commitment', 'Remembered their promise',
                                f'{goal.company} committed to stop: {", ".join(scopes)}. Later messages are checked '
                                'against this.', skill='classify_message', plan_ids=[plan_id],
                                evidence_ids=[message.id], data={'quotes': quotes})]

    def _find_contact(self, goal: Goal, grant: StandingGrant) -> list[AgentEvent]:
        found = skills.find_official_contact(self.ctx, goal, grant)
        plan_ids = [UUID(found[k]) for k in ('search_plan_id', 'choice_plan_id') if k in found]
        if not found['found']:
            return [self.events.add(goal.id, 'contact_candidate', 'No official contact page confirmed',
                                    f'{found["reason"]} You can pick one from the search results.',
                                    skill='find_official_contact', plan_ids=plan_ids, data=found, needs_action=True)]
        return [self.events.add(goal.id, 'contact_candidate', 'Confirm the official privacy contact',
                                f'{found["reason"]} Only you can confirm it.',
                                skill='find_official_contact', plan_ids=plan_ids, data=found, needs_action=True)]

    def _draft(self, goal: Goal, grant: StandingGrant, check, contact) -> list[AgentEvent]:
        dates = {}
        for citation in check.citations:
            found = self.evidence.get(goal.id, citation.evidence_id)
            observed = found[0].observed_at if found else None
            dates[citation.ref] = observed.date().isoformat() if observed else None
        plan_id, text = skills.draft_followup(self.ctx, goal, grant, check, dates.get(check.commitment_ref),
                                              dates.get(check.observation_ref))
        draft = self.drafts.create_agent(goal.id, check, contact, text.subject, text.paragraphs, plan_id)
        return [self.events.add(goal.id, 'draft_ready', 'A follow-up is ready for your review',
                                f'"{text.subject}" to {contact.url}. Nothing is sent until you approve and export it.',
                                skill='draft_followup', plan_ids=[plan_id], check_id=check.id, draft_id=draft.id,
                                needs_action=True)]

    def _deadlines(self, goal: Goal) -> list[AgentEvent]:
        out = []
        for draft in self.drafts.list(goal.id, 100, 0):
            if draft.status != 'exported' or not self.events.claim(f'deadline:{draft.id}', goal.id):
                continue
            self.events.finish(f'deadline:{draft.id}')
            due = add_one_month(datetime.now(UTC).date())
            self.memory.remember('open_question', f'Waiting for {goal.company} to reply by {due.isoformat()}.',
                                 goal.id, goal.company, data={'draft_id': str(draft.id), 'due': due.isoformat()})
            out.append(self.events.add(
                goal.id, 'deadline', f'Reply expected by {due.strftime("%d %b %Y")}',
                'Counted one month from today, assuming you send the exported request today. Extensions, identity '
                'checks or a later send date change this.', skill='response_deadline', draft_id=draft.id,
                data={'due': due.isoformat()}))
        return out

    def _auto_resolve(self, goal: Goal):
        open_events = self.events.list(goal.id, 100, open_only=True)
        if not open_events:
            return
        contacts = self.drafts.list_contacts(goal.id)
        drafts = {d.id: d for d in self.drafts.list(goal.id, 100, 0)}
        checks = self.checks.list(goal.id, 100, 0)
        grant = self.grants.active(goal.id)
        for event in open_events:
            done = (
                (event.kind == 'contact_candidate' and bool(contacts))
                or (event.kind == 'draft_ready' and event.draft_id in drafts and drafts[event.draft_id].status != 'draft')
                or (event.kind == 'needs_review' and any(str(c.plan_id) == event.data.get('plan_id')
                                                         and c.confirmation_basis == 'user' for c in checks))
                or (event.kind == 'paused' and grant is not None and event.created_at.date() != datetime.now(UTC).date())
            )
            if done:
                self.events.resolve(goal.id, event.id)
