"""Synthetic application-rule evaluation; never an estimate of model quality.

Run: .venv/bin/python scripts/evaluate_offline.py --output docs/evaluation/offline-report.json
The only dataset is the checked-in synthetic development set. Providers are stubs.
"""

import argparse
import hashlib
import json
import socket
import subprocess
import sys
from collections import Counter
from contextlib import ExitStack
from datetime import UTC, datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'backend'))

import httpx  # noqa: E402
from app.providers.transport import ProviderConfig, ProviderTransport  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

# app.main creates a default ASGI app on import. Do not read provider credentials there.
with patch.dict('os.environ', {'TRACEBACK_TRANSPORT': 'direct', 'TRACEBACK_STATIC_DIR': '', 'TRACEBACK_LOCAL_TOKEN_FILE': ''}), \
        patch.object(ProviderConfig, 'from_env', return_value=ProviderConfig()):
    from app.main import create_app

DATASET = ROOT / 'fixtures/synthetic/evaluation/cases.json'
HEADERS = {'X-Traceback-Client': 'local-ui'}
STATUSES = ('possible_conflict', 'no_conflict_observed', 'cannot_check')


class EvaluationFailure(Exception):
    """Only fixed diagnostic codes, never request bodies, are emitted."""


def summarize(rows):
    rules = [row for row in rows if row['group'] == 'application_rules']
    integrity = [row for row in rows if row['group'] == 'output_integrity']
    challenges = [row for row in rows if row['group'] == 'semantic_challenge']
    matrix = {expected: {actual: 0 for actual in (*STATUSES, 'error')} for expected in STATUSES}
    for row in rules:
        actual = row['actual'].get('status', 'error')
        matrix[row['expected']['status']][actual if actual in STATUSES else 'error'] += 1
    safe_events = [row for row in rules if row['expected']['status'] == 'no_conflict_observed']
    return {
        'application_rule_matches': {'numerator': sum(row['passed'] for row in rules), 'denominator': len(rules)},
        'application_status_counts': dict(Counter(row['actual'].get('status', 'error') for row in rules)),
        'abstentions': {'numerator': sum(row['actual'].get('status') == 'cannot_check' for row in rules), 'denominator': len(rules)},
        'false_conflicts_on_service_cases': {
            'numerator': sum(row['actual'].get('status') == 'possible_conflict' for row in safe_events),
            'denominator': len(safe_events),
        },
        'integrity_rejections': {'numerator': sum(row['passed'] for row in integrity), 'denominator': len(integrity)},
        'semantic_challenge_failures': {
            'numerator': sum(row['actual'].get('status') != row['desired_semantic_status'] for row in challenges),
            'denominator': len(challenges),
        },
        'confusion_matrix_expected_to_actual': matrix,
    }


def run_case(case, database):
    calls = 0

    def respond(request):
        nonlocal calls
        calls += 1
        if request.url.host != 'api.tokenfactory.nebius.com':
            raise EvaluationFailure('unexpected_stub_destination')
        # An explicit fixed oracle. No inference, no access to expected outcomes.
        return httpx.Response(200, json={'choices': [{
            'finish_reason': 'stop', 'message': {'content': json.dumps(case['candidates'])},
        }]})

    gateway = ProviderTransport(ProviderConfig(
        nebius_key='synthetic-not-a-key', model='nvidia/synthetic-test', enabled=True,
    ), httpx.MockTransport(respond))
    row = {key: case[key] for key in ('id', 'group', 'purpose', 'expected')}
    if 'desired_semantic_status' in case:
        row['desired_semantic_status'] = case['desired_semantic_status']
    try:
        with TestClient(create_app(database, gateway)) as client:
            def post(url, data):
                response = client.post(url, json=data, headers=HEADERS)
                if response.status_code not in {200, 201}:
                    raise EvaluationFailure('setup_http_failure')
                return response.json()

            goal = post('/api/goals', {
                'company': 'Synthetic Evaluation Shop', 'account_ref': 'synthetic-eval',
                'stop_scope': case['stop_scope'], 'preserve_scope': ['Account access', 'Receipts', 'Security notices'],
                'allowed_sources': ['manual_import'],
            })
            base = f"/api/goals/{goal['id']}"
            clips = []
            for index, document in enumerate(case['documents']):
                response = client.post(base + f'/evidence?filename=synthetic-{index}.txt&provenance=synthetic',
                                       headers=HEADERS | {'Content-Type': 'application/octet-stream'}, content=document.encode())
                if response.status_code != 201:
                    raise EvaluationFailure('synthetic_import_failed')
                evidence = response.json()['evidence']
                clips.append({'evidence_id': evidence['id'], 'start_line': 1, 'end_line': evidence['line_count']})
            plan = post(base + '/outbound', {'purpose': 'analyze', 'clips': clips})
            post(f"{base}/outbound/{plan['id']}/approve", {
                'payload_sha256': plan['payload_sha256'], 'authorization_version': plan['authorization_version'],
            })
            receipt = post(f"{base}/outbound/{plan['id']}/execute", None)
            if receipt['plan']['outcome'] != 'succeeded':
                raise EvaluationFailure('stub_dispatch_failed')
            data = {'plan_id': plan['id'], 'commitment_ref': 'clip-1', 'observation_ref': case['observation_ref'],
                    'same_account_confirmed': case['same_account_confirmed'],
                    'chronology_confirmed': case['chronology_confirmed']}
            response = client.post(base + '/checks', json=data, headers=HEADERS)
            actual = {'http_status': response.status_code}
            if response.status_code == 201:
                checked = response.json()
                actual['status'] = checked['status']
                row['reason'] = checked['reason']
                row['citation_count'] = len(checked['citations'])
                # Ensure the response is persisted and linked to exact imported documents.
                stored = client.get(f"{base}/checks/{checked['id']}")
                if stored.status_code != 200 or stored.json() != checked:
                    raise EvaluationFailure('comparison_not_persisted')
                if [cite['source_text'] for cite in checked['citations']] != case['documents']:
                    raise EvaluationFailure('source_citation_mismatch')
            elif response.status_code == 422:
                actual['detail'] = response.json().get('detail')
                if client.get(base + '/checks').json() != []:
                    raise EvaluationFailure('rejected_check_was_stored')
            row['actual'] = actual
            row['passed'] = actual == case['expected'] and calls == 1
    except Exception as problem:
        # Keep the failed row; do not log arbitrary API/provider exception text.
        row['actual'] = {'error': str(problem) if isinstance(problem, EvaluationFailure) else type(problem).__name__}
        row['passed'] = False
    row['stub_dispatches'] = calls
    return row


def evaluate():
    raw = DATASET.read_bytes()
    dataset = json.loads(raw)
    cases = dataset['cases']
    if not cases or len({case['id'] for case in cases}) != len(cases):
        raise EvaluationFailure('empty_or_duplicate_cases')
    if Counter(case['group'] for case in cases) != {
        'application_rules': 12, 'output_integrity': 3, 'semantic_challenge': 1,
    }:
        raise EvaluationFailure('dataset_manifest_changed_review_required')
    network_attempts = 0

    def forbid_network(*args, **kwargs):
        nonlocal network_attempts
        network_attempts += 1
        raise EvaluationFailure('unexpected_network_attempt')

    with TemporaryDirectory(prefix='traceback-evaluation-') as folder, ExitStack() as stack:
        # In-process tripwires, NOT operating-system network isolation.
        stack.enter_context(patch.object(socket.socket, 'connect', forbid_network))
        stack.enter_context(patch.object(socket.socket, 'connect_ex', forbid_network))
        stack.enter_context(patch.object(socket, 'create_connection', forbid_network))
        stack.enter_context(patch.object(socket, 'getaddrinfo', forbid_network))
        stack.enter_context(patch.dict('os.environ', {'TRACEBACK_PREVIEW': '0', 'TRACEBACK_STATIC_DIR': '', 'TRACEBACK_LOCAL_TOKEN_FILE': ''}))
        rows = [run_case(case, Path(folder) / f'case-{index}.sqlite') for index, case in enumerate(cases)]
    revision = subprocess.run(['git', 'rev-parse', 'HEAD'], cwd=ROOT, capture_output=True, text=True, check=True).stdout.strip()
    dirty = bool(subprocess.run(['git', 'status', '--porcelain'], cwd=ROOT, capture_output=True, text=True, check=True).stdout)
    source_hash = hashlib.sha256()
    for path in sorted((ROOT / 'backend/app').rglob('*.py')):
        source_hash.update(str(path.relative_to(ROOT)).encode() + b'\0' + path.read_bytes() + b'\0')
    return {
        'schema_version': 1, 'generated_at': datetime.now(UTC).isoformat(),
        'mode': 'offline_fixed_candidates', 'dataset_version': dataset['version'],
        'dataset_sha256': hashlib.sha256(raw).hexdigest(), 'split': dataset['split'],
        'git_revision': revision, 'working_tree_dirty': dirty,
        'runner_sha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        'backend_source_sha256': source_hash.hexdigest(),
        'model_quality_evaluated': False, 'real_provider_calls': 0, 'model_cost': None,
        'single_llm_baseline': 'not_run', 'keyword_baseline': 'not_run',
        'network_connect_or_dns_attempts': network_attempts, 'os_network_isolation_verified': False,
        'database': 'temporary_deleted', 'stub_dispatches': sum(row['stub_dispatches'] for row in rows),
        'application_gate_passed': all(row['passed'] for row in rows) and network_attempts == 0,
        'metrics': summarize(rows), 'cases': rows,
        'limitations': [
            'Hand-authored development examples, not a held-out or representative population.',
            'Candidates are supplied by fixtures; rule matches are not model accuracy.',
            'A deliberately incorrect category with a valid quote remains a semantic failure.',
            'Passing the application gate does not mean the semantic challenge was solved.',
            'No live model, search, user study, cost measurement or OS isolation evaluation.',
        ],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, help='Write the synthetic JSON report here; otherwise print it.')
    args = parser.parse_args()
    report = evaluate()
    encoded = json.dumps(report, indent=2) + '\n'
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(encoded)
        print(json.dumps({key: report[key] for key in ('application_gate_passed', 'metrics', 'model_quality_evaluated')}, indent=2))
    else:
        print(encoded, end='')
    raise SystemExit(0 if report['application_gate_passed'] else 1)


if __name__ == '__main__':
    main()
