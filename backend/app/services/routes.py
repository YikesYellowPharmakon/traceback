from uuid import UUID

from fastapi import APIRouter, Query

from app.domain.models import AnalysisCheck, CheckCreate
from app.evidence_store import EvidenceStore
from app.privacy.plans import PlanProblem
from app.privacy.store import OutboundStore
from app.services.checks import CheckStore
from app.store import GoalStore


def check_routes(goals: GoalStore, evidence: EvidenceStore, plans: OutboundStore, checks: CheckStore):
    router = APIRouter(prefix='/api/goals/{goal_id}/checks')

    @router.post('', response_model=AnalysisCheck, status_code=201)
    def create(goal_id: UUID, data: CheckCreate):
        return checks.create(goal_id, data, goals, evidence, plans)

    @router.get('', response_model=list[AnalysisCheck])
    def list_checks(goal_id: UUID, limit: int = Query(50, ge=1, le=100), offset: int = Query(0, ge=0)):
        if not goals.get(goal_id):
            raise PlanProblem('goal_not_found', 404)
        return checks.list(goal_id, limit, offset)

    @router.get('/{check_id}', response_model=AnalysisCheck)
    def get_check(goal_id: UUID, check_id: UUID):
        return checks.get(goal_id, check_id)

    return router
