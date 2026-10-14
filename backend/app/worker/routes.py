from uuid import UUID

from fastapi import APIRouter, Query

from app.domain.models import DispatchJob, JobCreate
from app.privacy.plans import PlanProblem
from app.privacy.store import OutboundStore
from app.store import GoalStore
from app.worker.queue import JobStore


def job_routes(goals: GoalStore, plans: OutboundStore, jobs: JobStore):
    router = APIRouter(prefix='/api/goals/{goal_id}/jobs')

    @router.post('', response_model=DispatchJob, status_code=201)
    def enqueue(goal_id: UUID, data: JobCreate):
        return jobs.enqueue(goal_id, data.plan_id, plans)

    @router.get('', response_model=list[DispatchJob])
    def list_jobs(goal_id: UUID, limit: int = Query(50, ge=1, le=100), offset: int = Query(0, ge=0)):
        if not goals.get(goal_id):
            raise PlanProblem('goal_not_found', 404)
        return jobs.list(goal_id, limit, offset)

    @router.get('/{job_id}', response_model=DispatchJob)
    def get_job(goal_id: UUID, job_id: UUID):
        return jobs.get(goal_id, job_id)

    return router
