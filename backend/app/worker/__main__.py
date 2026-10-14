import argparse
import json
import os
import time
from pathlib import Path
from uuid import UUID

from app.agent.runner import AgentRunner
from app.agent.simulator import InboxSimulator
from app.evidence_store import EvidenceStore
from app.privacy.plans import PlanProblem
from app.privacy.store import OutboundStore
from app.providers.factory import make_gateway
from app.store import GoalStore
from app.worker.folder import scan_synthetic_folder
from app.worker.queue import JobStore


def main():
    parser = argparse.ArgumentParser(description='Traceback local worker; never retries started dispatches.')
    parser.add_argument('--once', action='store_true', help='Process one queued job and exit')
    parser.add_argument('--synthetic-folder', type=Path, help='Explicitly authorize scanning synthetic EML/TXT in this directory')
    parser.add_argument('--goal-id', type=UUID)
    args = parser.parse_args()
    if bool(args.synthetic_folder) != bool(args.goal_id):
        parser.error('--synthetic-folder and --goal-id must be provided together')
    path = Path(os.environ.get('TRACEBACK_DB_PATH', 'data/traceback.sqlite'))
    goals, evidence, plans, jobs = GoalStore(path), EvidenceStore(path), OutboundStore(path), JobStore(path)
    for store in (goals, evidence, plans, jobs):
        store.initialize()
    gateway = make_gateway()
    limit = os.environ.get('TRACEBACK_GLOBAL_DAILY_LIMIT')
    runner, simulator = AgentRunner(path, gateway, int(limit) if limit else None), InboxSimulator(path)
    runner.initialize()
    simulator.initialize()
    while True:
        try:
            if args.synthetic_folder:
                print(json.dumps({'scan': scan_synthetic_folder(args.synthetic_folder, args.goal_id, goals, evidence)}), flush=True)
            job = jobs.run_once(plans, gateway)
            if job:
                print(json.dumps({'job_id': str(job.id), 'status': job.status, 'error_code': job.error_code}), flush=True)
            simulator.deliver_due()
            # Without cloud access this worker only imports mail; the API's agent loop does the reading.
            for event in (runner.tick() if gateway.config.enabled else []):
                print(json.dumps({'goal_id': str(event.goal_id), 'event': event.kind}), flush=True)
        except PlanProblem as exc:
            print(json.dumps({'error_code': exc.code}), flush=True)
            raise SystemExit(1) from None
        if args.once:
            break
        time.sleep(5)


if __name__ == '__main__':
    main()
