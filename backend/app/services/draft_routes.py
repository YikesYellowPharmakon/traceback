from uuid import UUID

from fastapi import APIRouter, Query
from fastapi.responses import Response

from app.domain.models import ContactVerify, DraftApproval, DraftCreate, DraftDetail, VerifiedContact
from app.privacy.plans import PlanProblem
from app.privacy.store import OutboundStore
from app.services.checks import CheckStore
from app.services.drafts import DraftStore
from app.store import GoalStore


def draft_routes(goals: GoalStore, checks: CheckStore, drafts: DraftStore, plans: OutboundStore):
    router = APIRouter(prefix='/api/goals/{goal_id}')

    def require_goal(goal_id):
        if not goals.get(goal_id):
            raise PlanProblem('goal_not_found', 404)

    @router.post('/contacts/verify', response_model=VerifiedContact, status_code=201)
    def verify(goal_id: UUID, data: ContactVerify):
        require_goal(goal_id)
        return drafts.verify_contact(goal_id, data, plans)

    @router.get('/contacts/{contact_id}', response_model=VerifiedContact)
    def contact(goal_id: UUID, contact_id: UUID):
        return drafts.get_contact(goal_id, contact_id)

    @router.post('/drafts', response_model=DraftDetail, status_code=201)
    def create(goal_id: UUID, data: DraftCreate):
        return drafts.create(goal_id, data, checks)

    @router.get('/drafts', response_model=list[DraftDetail])
    def list_drafts(goal_id: UUID, limit: int = Query(50, ge=1, le=100), offset: int = Query(0, ge=0)):
        require_goal(goal_id)
        return drafts.list(goal_id, limit, offset)

    @router.get('/drafts/{draft_id}', response_model=DraftDetail)
    def get_draft(goal_id: UUID, draft_id: UUID):
        return drafts.get(goal_id, draft_id)

    @router.post('/drafts/{draft_id}/approve', response_model=DraftDetail)
    def approve(goal_id: UUID, draft_id: UUID, data: DraftApproval):
        return drafts.approve(goal_id, draft_id, data)

    @router.post('/drafts/{draft_id}/export', response_class=Response,
                 responses={200: {'content': {'text/plain': {'schema': {'type': 'string'}}}}})
    def export(goal_id: UUID, draft_id: UUID):
        draft = drafts.export(goal_id, draft_id)
        return Response(draft.body, media_type='text/plain', headers={
            'Content-Disposition': f'attachment; filename="follow-up-{draft.id}.txt"',
            'Content-Security-Policy': "sandbox; default-src 'none'",
        })

    return router
