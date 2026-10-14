"""Prepare synthetic development plans, explicitly dispatch one, or score stored receipts.

No provider factory is invoked during preparation or reporting. Not a held-out benchmark.
"""
import argparse
import hashlib
import json
import sqlite3
import sys
from collections import Counter
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'backend'))

from app.domain.models import CheckCreate, ClipSelection, GoalCreate, PlanCreate, PlanDecision  # noqa: E402
from app.evidence_store import EvidenceStore  # noqa: E402
from app.ingest.parser import parse_document  # noqa: E402
from app.privacy.plans import PlanProblem, build_plan  # noqa: E402
from app.privacy.store import OutboundStore  # noqa: E402
from app.providers.config_file import load_provider_config  # noqa: E402
from app.providers.factory import make_gateway  # noqa: E402
from app.providers.transport import ProviderFailure, ProviderTransport  # noqa: E402
from app.services.checks import CheckStore  # noqa: E402
from app.store import GoalStore  # noqa: E402

DATASET = ROOT / 'fixtures/synthetic/evaluation/cases.json'
FORMAT = 'traceback-receipt-eval-2'


def dataset():
    raw = DATASET.read_bytes()
    saved = json.loads(raw)
    # These labels depend on input plus user attestations, not injected candidate defects.
    cases = [row for row in saved['cases'] if row['group'] == 'application_rules'
             and row['id'] != 'missing_observation_quote']
    if len(cases) != 11 or len({row['id'] for row in cases}) != 11:
        raise PlanProblem('evaluation_dataset_changed', 409)
    return hashlib.sha256(raw).hexdigest(), cases


def stores(directory):
    path = directory / 'evaluation.sqlite'
    return GoalStore(path), EvidenceStore(path), OutboundStore(path), CheckStore(path)


def prepare(directory: Path, model: str):
    dataset_hash, cases = dataset()
    if not model.startswith('nvidia/') or len(model) <= len('nvidia/') or len(model) > 200 or any(c.isspace() for c in model):
        raise PlanProblem('nvidia_model_required', 422)
    directory.mkdir(mode=0o700, parents=False, exist_ok=False)
    goals, evidence, plans, checks = stores(directory)
    for store in (goals, evidence, plans, checks):
        store.initialize()
    rows, previews = [], []
    for case_index, case in enumerate(cases):
        goal = goals.create(GoalCreate(company='Synthetic Evaluation Shop', account_ref=f'synthetic-evaluation-case-{case_index + 1}',
                                      stop_scope=case['stop_scope'], preserve_scope=['Account access', 'Receipts', 'Security notices'],
                                      allowed_sources=['manual_import']))
        clips = []
        for index, document in enumerate(case['documents']):
            raw = document.encode()
            imported = evidence.save(goal.id, f'synthetic-{index}.txt', 'txt', raw, parse_document(raw, 'txt')).evidence
            clips.append(ClipSelection(evidence_id=imported.id, start_line=1, end_line=imported.line_count))
        plan = plans.create(build_plan(goal, PlanCreate(purpose='analyze', clips=clips), evidence, model))
        rows.append({'case_id': case['id'], 'goal_id': str(goal.id), 'plan_id': str(plan.id), 'payload_sha256': plan.payload_sha256})
        previews.append({'case_id': case['id'], 'plan_id': str(plan.id), 'endpoint': plan.endpoint,
                         'payload_sha256': plan.payload_sha256, 'payload_json': plan.payload_json, 'status': 'pending_not_sent'})
    manifest = {'format': FORMAT, 'dataset_sha256': dataset_hash, 'model': model,
                'split': 'development_not_holdout', 'cases': rows}
    for name, body in (('manifest.json', manifest), ('previews.json', previews)):
        (directory / name).write_text(json.dumps(body, indent=2) + '\n')
        (directory / name).chmod(0o600)
    return manifest


def load(directory):
    manifest = json.loads((directory / 'manifest.json').read_text())
    source_hash, cases = dataset()
    if (manifest.get('format') != FORMAT or manifest.get('dataset_sha256') != source_hash
            or [row['case_id'] for row in manifest['cases']] != [case['id'] for case in cases]
            or not (directory / 'evaluation.sqlite').is_file()):
        raise PlanProblem('evaluation_manifest_mismatch', 409)
    verify_bindings(directory, manifest, cases)
    return manifest, cases


def verify_bindings(directory, manifest, cases):
    """Bind each label to its actual synthetic input before dispatch or scoring.

    This catches local mix-ups, not replacement of the whole experiment by a trusted operator.
    """
    goals, evidence, plans, _ = stores(directory)
    seen_goals, seen_plans = set(), set()
    for case_index, (entry, case) in enumerate(zip(manifest['cases'], cases, strict=True)):
        goal_id, plan_id = UUID(entry['goal_id']), UUID(entry['plan_id'])
        if goal_id in seen_goals or plan_id in seen_plans:
            raise PlanProblem('evaluation_binding_mismatch')
        seen_goals.add(goal_id)
        seen_plans.add(plan_id)
        goal = goals.get(goal_id)
        plan = plans.get(goal_id, plan_id).plan
        if (goal is None or goal.account_ref != f'synthetic-evaluation-case-{case_index + 1}'
                or goal.stop_scope != case['stop_scope']
                or goal.preserve_scope != ['Account access', 'Receipts', 'Security notices']
                or plan.goal_version != goal.version or plan.purpose != 'analyze'
                or plan.provider != 'nebius' or len(plan.clips) != len(case['documents'])):
            raise PlanProblem('evaluation_binding_mismatch')
        for clip, document in zip(plan.clips, case['documents'], strict=True):
            found = evidence.get(goal_id, clip.evidence_id)
            raw = document.encode()
            expected = parse_document(raw, 'txt').text
            if (found is None or found[1] != raw or found[0].text != expected
                    or clip.start_line != 1 or clip.end_line != len(expected.split('\n'))):
                raise PlanProblem('evaluation_binding_mismatch')
        rebuilt = build_plan(goal, PlanCreate(purpose='analyze', clips=plan.clips), evidence, manifest['model'])
        if (plan.payload_json != rebuilt.payload_json or plan.endpoint != rebuilt.endpoint
                or plan.payload_sha256 != rebuilt.payload_sha256
                or entry['payload_sha256'] != rebuilt.payload_sha256):
            raise PlanProblem('evaluation_binding_mismatch')


def execute(directory, plan_id, approved_hash, *, gateway=None, provider_config=None, enable_cloud=False):
    manifest, _ = load(directory)
    row = next((row for row in manifest['cases'] if row['plan_id'] == str(plan_id)), None)
    if row is None:
        raise PlanProblem('evaluation_plan_not_found', 404)
    plans = stores(directory)[2]
    goal_id = UUID(row['goal_id'])
    plan = plans.get(goal_id, plan_id).plan
    if plan.payload_sha256 != approved_hash or row['payload_sha256'] != approved_hash:
        raise PlanProblem('stale_preview')
    if plan.status != 'pending':
        # A failed/unavailable attempt may leave an approved plan; user can explicitly retry configuration.
        if plan.status != 'approved':
            raise PlanProblem('plan_not_approved')
    if provider_config is not None:
        if gateway is not None:
            raise ProviderFailure('provider_configuration_conflict')
        gateway = ProviderTransport(load_provider_config(provider_config, enabled=enable_cloud))
    gateway = gateway or make_gateway()
    if plan.status == 'pending':
        plan = plans.decide(goal_id, plan_id, PlanDecision(payload_sha256=approved_hash,
                                                          authorization_version=plan.authorization_version), 'approve')
    receipt = plans.dispatch(goal_id, plan_id, gateway)
    return {'case_id': row['case_id'], 'plan_id': str(plan_id), 'outcome': receipt.plan.outcome,
            'error_code': receipt.plan.error_code, 'warning': 'Transport outcome only; run report for citation and result checks.'}


def report(directory):
    manifest, cases = load(directory)
    goals, evidence, plans, checks = stores(directory)
    rows = []
    for entry, case in zip(manifest['cases'], cases, strict=True):
        goal_id, plan_id = UUID(entry['goal_id']), UUID(entry['plan_id'])
        receipt = plans.get(goal_id, plan_id)
        plan = receipt.plan
        if plan.payload_sha256 != entry['payload_sha256'] or json.loads(plan.payload_json)['model'] != manifest['model']:
            raise PlanProblem('evaluation_plan_mismatch', 409)
        row = {'case_id': case['id'], 'expected_status': case['expected']['status'],
               'plan_id': str(plan_id), 'payload_sha256': plan.payload_sha256,
               'plan_status': plan.status, 'outcome': plan.outcome, 'usage': None,
               'actual_status': None, 'matches_expected': False, 'error_code': plan.error_code}
        if plan.outcome == 'succeeded' and receipt.result is not None:
            row['usage'] = receipt.result.get('usage') or None
            try:
                checked = checks.create(goal_id, CheckCreate(plan_id=plan_id, commitment_ref='clip-1',
                    observation_ref=case['observation_ref'], same_account_confirmed=case['same_account_confirmed'],
                    chronology_confirmed=case['chronology_confirmed']), goals, evidence, plans)
                row.update(state='scored', actual_status=checked.status, rule_version=checked.rule_version,
                           matches_expected=checked.status == row['expected_status'])
            except PlanProblem as problem:
                row.update(state='rejected', error_code=problem.code)
        elif plan.outcome == 'started':
            row['state'] = 'uncertain'
        elif plan.outcome == 'failed':
            row['state'] = 'transport_failed'
        else:
            row['state'] = 'not_executed'
        rows.append(row)
    counts = Counter(row['state'] for row in rows)
    return {'format': FORMAT, 'generated_at': datetime.now(UTC).isoformat(),
            'mode': 'stored_receipts', 'split': manifest['split'], 'dataset_sha256': manifest['dataset_sha256'],
            'requested_model': manifest['model'], 'transport_provenance': 'not_independently_attested',
            'runner_sha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
            'complete': all(row['state'] in {'scored', 'rejected', 'transport_failed'} for row in rows),
            'metrics': {'expected_matches': {'numerator': sum(row['matches_expected'] for row in rows), 'denominator': len(rows)},
                        'case_states': dict(counts), 'abstentions': sum(row['actual_status'] == 'cannot_check' for row in rows)},
            'model_cost': None, 'cases': rows,
            'limitations': ['Public hand-authored development set, not a held-out or representative benchmark.',
                           'Expected labels are development judgments; agreement is not legal or deletion proof.',
                           'Receipt storage cannot independently prove use of a live provider or model identity.',
                           'Reporting never calls a provider; it may persist validated comparisons idempotently.',
                           'Pending, rejected, failed and uncertain cases stay in the denominator.',
                           'No provider prices, missing usage imputation, user study or baseline comparison.']}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest='action', required=True)
    setup = sub.add_parser('prepare')
    setup.add_argument('--directory', type=Path, required=True)
    setup.add_argument('--model', required=True)
    dispatch = sub.add_parser('execute')
    dispatch.add_argument('--directory', type=Path, required=True)
    dispatch.add_argument('--plan-id', type=UUID, required=True)
    dispatch.add_argument('--approve-sha256', required=True)
    dispatch.add_argument('--provider-config', type=Path, help='Explicit owner-only credentials file')
    dispatch.add_argument('--enable-cloud', action='store_true', help='Enable dispatch with --provider-config')
    score = sub.add_parser('report')
    score.add_argument('--directory', type=Path, required=True)
    args = parser.parse_args()
    try:
        if args.action == 'prepare':
            result = prepare(args.directory, args.model)
        elif args.action == 'execute':
            result = execute(args.directory, args.plan_id, args.approve_sha256,
                             provider_config=args.provider_config, enable_cloud=args.enable_cloud)
        else:
            result = report(args.directory)
        print(json.dumps(result, indent=2))
        if args.action == 'execute' and result['outcome'] != 'succeeded':
            return 1
        if args.action == 'report':
            if not result['complete']:
                return 2
            if result['metrics']['expected_matches']['numerator'] != result['metrics']['expected_matches']['denominator']:
                return 1
        return 0
    except (PlanProblem, ProviderFailure) as problem:
        print(json.dumps({'error_code': problem.code}))
    except (OSError, ValueError, KeyError, TypeError, RuntimeError, sqlite3.Error):
        print(json.dumps({'error_code': 'evaluation_runtime_or_input_invalid'}))
    return 1


if __name__ == '__main__':
    raise SystemExit(main())
