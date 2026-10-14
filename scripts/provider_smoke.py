"""Two-step, synthetic-only provider smoke through the SAME application gate.

Preview: .venv/bin/python scripts/provider_smoke.py preview nebius
Execute: .venv/bin/python scripts/provider_smoke.py execute PLAN_UUID --approve-sha256 HASH

Requires process environment; never loads .env or prints credential values.
"""

import argparse
import json
import sys
from pathlib import Path
from uuid import UUID

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'backend'))

from app.domain.models import ClipSelection, GoalCreate, PlanCreate, PlanDecision  # noqa: E402
from app.evidence_store import EvidenceStore  # noqa: E402
from app.ingest.parser import parse_document  # noqa: E402
from app.privacy.plans import PlanProblem, build_plan  # noqa: E402
from app.privacy.store import OutboundStore  # noqa: E402
from app.providers.factory import make_gateway  # noqa: E402
from app.providers.transport import ProviderFailure  # noqa: E402
from app.store import GoalStore  # noqa: E402


def main(argv=None, *, gateway=None, db_path=None):
    parser = argparse.ArgumentParser(description='Explicit two-step synthetic provider smoke; no automatic retries.')
    sub = parser.add_subparsers(dest='action', required=True)
    preview = sub.add_parser('preview')
    preview.add_argument('provider', choices=['nebius', 'tavily'])
    execute = sub.add_parser('execute')
    execute.add_argument('plan_id', type=UUID)
    execute.add_argument('--approve-sha256', required=True)
    args = parser.parse_args(argv)
    path = db_path or ROOT / 'data/provider-smoke.sqlite'
    goals, evidence, plans = GoalStore(path), EvidenceStore(path), OutboundStore(path)
    for store in (goals, evidence, plans):
        store.initialize()
    try:
        gateway = gateway or make_gateway()
        config = gateway.config
        if args.action == 'preview':
            goal_data = GoalCreate.model_validate_json((ROOT / 'fixtures/synthetic/goal.json').read_text())
            if args.provider == 'tavily':
                goal_data.company = 'Nebius'
            goal = goals.create(goal_data)
            if args.provider == 'nebius':
                raw = (ROOT / 'fixtures/synthetic/confirmation.eml').read_bytes()
                imported = evidence.save(goal.id, 'confirmation.eml', 'eml', raw, parse_document(raw, 'eml')).evidence
                data = PlanCreate(purpose='analyze', clips=[ClipSelection(evidence_id=imported.id, start_line=2, end_line=2)])
            else:
                # Public company only. No private account, evidence or name in search.
                data = PlanCreate(purpose='public_company_search', public_company='Nebius')
            plan = plans.create(build_plan(goal, data, evidence, config.model))
            print(json.dumps({'plan_id': str(plan.id), 'goal_id': str(goal.id), 'endpoint': plan.endpoint,
                              'payload_json': plan.payload_json, 'payload_sha256': plan.payload_sha256,
                              'status': 'pending_not_sent', 'warning': plan.warning}, indent=2))
        else:
            # Lookup only the synthetic smoke store, not the application's personal DB.
            import sqlite3
            with sqlite3.connect(path) as conn:
                row = conn.execute('SELECT goal_id FROM outbound_plans WHERE id=?', (str(args.plan_id),)).fetchone()
            if row is None:
                raise PlanProblem('smoke_plan_not_found', 404)
            goal_id = UUID(row[0])
            plan = plans.get(goal_id, args.plan_id).plan
            if plan.payload_sha256 != args.approve_sha256:
                raise PlanProblem('stale_preview')
            if plan.status == 'pending':
                plan = plans.decide(goal_id, plan.id, PlanDecision(payload_sha256=args.approve_sha256,
                                                                  authorization_version=plan.authorization_version), 'approve')
            result = plans.dispatch(goal_id, plan.id, gateway)
            report = {'plan_id': str(plan.id), 'provider': plan.provider, 'outcome': result.plan.outcome,
                      'error_code': result.plan.error_code, 'requested_model': json.loads(plan.payload_json).get('model'),
                      'usage': result.result.get('usage', {}) if result.result else None,
                      'started_at': str(result.plan.dispatch_started_at), 'completed_at': str(result.plan.completed_at),
                      'cost': 'not_calculated'}
            if plan.provider == 'nebius' and result.result:
                from app.domain.models import AnalysisCandidates
                from pydantic import ValidationError
                try:
                    AnalysisCandidates.model_validate(result.result['content'])
                    report['schema_valid'] = True
                except (ValidationError, KeyError):
                    report['schema_valid'] = False
            print(json.dumps(report, indent=2))
            if result.plan.outcome != 'succeeded' or report.get('schema_valid') is False:
                raise SystemExit(1)
    except (PlanProblem, ProviderFailure) as exc:
        print(json.dumps({'error_code': exc.code}))
        raise SystemExit(1) from None
    except RuntimeError:
        print(json.dumps({'error_code': 'smoke_runtime_unavailable'}))
        raise SystemExit(1) from None


if __name__ == '__main__':
    main()
