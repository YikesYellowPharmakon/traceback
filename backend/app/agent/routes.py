import os
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query
from pydantic import Field

from app.agent.runner import AgentRunner
from app.agent.simulator import InboxSimulator
from app.agent.skills import SKILLS
from app.domain.models import (
    AgentEvent,
    Contract,
    MemoryCreate,
    MemoryItem,
    MemoryUpdate,
    SimulatorStart,
    SkillInfo,
    StandingGrant,
    StandingGrantCreate,
    VerifiedContact,
)
from app.store import GoalStore

PURPOSE_TEXT = {'analyze': 'read new messages', 'public_company_search': 'find the official contact',
                'select_contact': 'pick the official page', 'draft_followup': 'write follow-ups'}


class RetryRequest(Contract):
    claim: str = Field(pattern=r'^(msg|contact|draft):[0-9a-f:-]{36,80}$')


def agent_routes(goals: GoalStore, runner: AgentRunner, simulator: InboxSimulator):
    router = APIRouter(prefix='/api')

    def goal(goal_id: UUID):
        found = goals.get(goal_id)
        if found is None:
            raise HTTPException(404, 'Goal not found')
        return found

    @router.get('/skills', response_model=list[SkillInfo])
    def list_skills():
        return SKILLS

    @router.get('/activity', response_model=list[AgentEvent])
    def all_activity(limit: int = Query(50, ge=1, le=100), offset: int = Query(0, ge=0),
                     open_only: bool = False):
        return runner.events.list(None, limit, offset, open_only)

    @router.get('/goals/{goal_id}/activity', response_model=list[AgentEvent])
    def goal_activity(goal_id: UUID, limit: int = Query(50, ge=1, le=100), offset: int = Query(0, ge=0),
                      open_only: bool = False):
        goal(goal_id)
        return runner.events.list(goal_id, limit, offset, open_only)

    @router.post('/goals/{goal_id}/activity/{event_id}/resolve', response_model=AgentEvent)
    def resolve(goal_id: UUID, event_id: UUID):
        goal(goal_id)
        return runner.events.resolve(goal_id, event_id)

    @router.post('/goals/{goal_id}/agent/run', response_model=list[AgentEvent])
    def run_now(goal_id: UUID):
        simulator.deliver_due()
        return runner.tick(goal(goal_id).id)

    @router.post('/goals/{goal_id}/agent/retry')
    def retry(goal_id: UUID, data: RetryRequest):
        return {'released': runner.retry(goal(goal_id), data.claim)}

    @router.get('/goals/{goal_id}/grants', response_model=list[StandingGrant])
    def list_grants(goal_id: UUID):
        goal(goal_id)
        grants = runner.grants.list(goal_id)
        used = runner.plans.grant_usage_today(goal_id)
        for grant in grants:
            grant.used_today = used if grant.status == 'active' else 0
        return grants

    @router.post('/goals/{goal_id}/grants', response_model=StandingGrant, status_code=201)
    def create_grant(goal_id: UUID, data: StandingGrantCreate):
        goal(goal_id)
        cap = int(os.environ.get('TRACEBACK_GRANT_MAX', '12')) if os.environ.get('TRACEBACK_HOSTED') == '1' else 50
        data = data.model_copy(update={'daily_limit': min(data.daily_limit, cap)})
        grant = runner.grants.create(goal_id, data)
        runner.events.add(goal_id, 'grant', 'Agent permission granted',
                          f'Up to {data.daily_limit} audited calls per day to: '
                          f'{", ".join(PURPOSE_TEXT[p] for p in data.purposes)}. Nothing is ever sent to the company.')
        return grant

    @router.post('/goals/{goal_id}/grants/{grant_id}/revoke', response_model=StandingGrant)
    def revoke_grant(goal_id: UUID, grant_id: UUID):
        goal(goal_id)
        grant = runner.grants.revoke(goal_id, grant_id)
        runner.events.add(goal_id, 'grant', 'Agent permission revoked',
                          'No new calls will be made. Calls that already started cannot be recalled.')
        return grant

    @router.get('/goals/{goal_id}/contacts', response_model=list[VerifiedContact])
    def list_contacts(goal_id: UUID):
        goal(goal_id)
        return runner.drafts.list_contacts(goal_id)

    @router.get('/memory', response_model=list[MemoryItem])
    def list_memory(goal_id: UUID | None = None, kind: str | None = Query(None, pattern='^(preference|company_fact|open_question)$')):
        return runner.memory.list(goal_id, kind)

    @router.post('/memory', response_model=MemoryItem, status_code=201)
    def create_memory(data: MemoryCreate):
        if data.goal_id is not None:
            goal(data.goal_id)
        return runner.memory.create_user(data)

    @router.patch('/memory/{item_id}', response_model=MemoryItem)
    def update_memory(item_id: UUID, data: MemoryUpdate):
        return runner.memory.update_text(item_id, data.text)

    @router.delete('/memory/{item_id}', status_code=204)
    def delete_memory(item_id: UUID):
        runner.memory.delete(item_id)

    @router.post('/goals/{goal_id}/simulator', status_code=201)
    def start_simulation(goal_id: UUID, data: SimulatorStart):
        return simulator.start(goal(goal_id), data.interval_seconds)

    @router.get('/goals/{goal_id}/simulator')
    def simulation_status(goal_id: UUID):
        goal(goal_id)
        return simulator.status(goal_id)

    return router
