from uuid import UUID

from fastapi import APIRouter, HTTPException, Query

from app.domain.models import OutboundAudit, OutboundDetail, OutboundReceipt, PlanCreate, PlanDecision
from app.evidence_store import EvidenceStore
from app.privacy.plans import build_plan
from app.privacy.store import OutboundStore
from app.providers.transport import ProviderTransport
from app.store import GoalStore


def outbound_routes(goals: GoalStore, evidence: EvidenceStore, plans: OutboundStore, gateway: ProviderTransport):
    router = APIRouter(prefix="/api/goals/{goal_id}/outbound")

    def goal(goal_id):
        found = goals.get(goal_id)
        if found is None:
            raise HTTPException(404, "Goal not found")
        return found

    @router.post("", response_model=OutboundDetail, status_code=201)
    def create(goal_id: UUID, data: PlanCreate):
        return plans.create(build_plan(goal(goal_id), data, evidence, gateway.config.model))

    @router.get("", response_model=list[OutboundDetail])
    def list_plans(goal_id: UUID, limit: int = Query(50, ge=1, le=100), offset: int = Query(0, ge=0)):
        goal(goal_id)
        return plans.list(goal_id, limit, offset)

    @router.get("/audit", response_model=list[OutboundAudit])
    def audit(goal_id: UUID, limit: int = Query(50, ge=1, le=100), offset: int = Query(0, ge=0)):
        goal(goal_id)
        return plans.audit(goal_id, limit, offset)

    @router.post("/revoke-all")
    def revoke_all(goal_id: UUID):
        goal(goal_id)
        return {"revoked": plans.revoke_all(goal_id), "started_calls_recalled": False}

    @router.get("/{plan_id}", response_model=OutboundReceipt)
    def get_plan(goal_id: UUID, plan_id: UUID):
        goal(goal_id)
        return plans.get(goal_id, plan_id)

    @router.post("/{plan_id}/approve", response_model=OutboundDetail)
    def approve(goal_id: UUID, plan_id: UUID, data: PlanDecision):
        goal(goal_id)
        return plans.decide(goal_id, plan_id, data, "approve")

    @router.post("/{plan_id}/revoke", response_model=OutboundDetail)
    def revoke(goal_id: UUID, plan_id: UUID, data: PlanDecision):
        goal(goal_id)
        return plans.decide(goal_id, plan_id, data, "revoke")

    @router.post("/{plan_id}/execute", response_model=OutboundReceipt)
    def execute(goal_id: UUID, plan_id: UUID):
        goal(goal_id)
        return plans.dispatch(goal_id, plan_id, gateway)

    return router
