"""Create a NEW synthetic API workbench; fixed responses are never live model inference."""

import argparse
import json
import os
import socket
import subprocess
import sys
import tempfile
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'backend'))

import httpx  # noqa: E402
from app.privacy.store import OutboundStore  # noqa: E402
from app.providers.transport import ProviderConfig, ProviderTransport  # noqa: E402
from app.worker.queue import JobStore  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

SAFE_ENV = {'TRACEBACK_TRANSPORT': 'direct', 'TRACEBACK_STATIC_DIR': '',
            'TRACEBACK_LOCAL_TOKEN_FILE': '', 'TRACEBACK_PREVIEW': '0', 'TRACEBACK_CLOUD_ENABLED': '0'}
with patch.dict('os.environ', SAFE_ENV), patch.object(ProviderConfig, 'from_env', return_value=ProviderConfig()):
    from app.main import create_app

HEADERS = {'X-Traceback-Client': 'local-ui'}
PROMISE = 'Marketing emails for this account will stop from today.'
OBSERVATIONS = {
    'conflict': ('Browse our new collection and shop the weekend offers.', 'marketing'),
    'service': ('Your order is paid. Keep this receipt for your records.', 'service'),
    'unknown': ('We have an update for you. Please review your account.', 'unknown'),
}


class WorkbenchFailure(Exception):
    pass


def seed(directory: Path):
    # Refuse even an existing empty directory; never open an existing database.
    directory.mkdir(mode=0o700, parents=False, exist_ok=False)
    database = directory / 'synthetic.sqlite'
    calls, network_attempts = [], 0

    def no_network(*args, **kwargs):
        nonlocal network_attempts
        network_attempts += 1
        raise WorkbenchFailure('unexpected_network_attempt')

    def fixed_response(request):
        calls.append(request.url.host)
        if request.url.host == 'api.tavily.com':
            return httpx.Response(200, json={'results': [{'url': 'https://example.test/privacy',
                                                        'title': 'Synthetic contact; not a real official verification'}]})
        if request.url.host != 'api.tokenfactory.nebius.com':
            raise WorkbenchFailure('unexpected_stub_host')
        clips = json.loads(json.loads(request.content)['messages'][1]['content'])['clips']
        items = []
        for clip in clips:
            text = clip['text']
            if text == PROMISE:
                category, commitment, scopes = 'service', 'explicit', [0]
            else:
                matches = [category for observation, category in OBSERVATIONS.values() if text == observation]
                if len(matches) != 1:
                    raise WorkbenchFailure('unrecognized_synthetic_clip')
                category, commitment, scopes = matches[0], 'none', [0] if matches[0] == 'marketing' else []
            items.append({'ref': clip['ref'], 'category': category, 'commitment': commitment,
                          'quotes': [text], 'stop_scope_indices': scopes})
        return httpx.Response(200, json={'choices': [{'finish_reason': 'stop',
                                                    'message': {'content': json.dumps({'items': items})}}]})

    gateway = ProviderTransport(ProviderConfig('synthetic-not-a-key', 'synthetic-not-a-key', 'nvidia/synthetic-test', True),
                                httpx.MockTransport(fixed_response))
    rows = []
    with ExitStack() as stack:
        stack.enter_context(patch.dict('os.environ', SAFE_ENV))
        for owner, name in ((socket.socket, 'connect'), (socket.socket, 'connect_ex'),
                            (socket, 'create_connection'), (socket, 'getaddrinfo')):
            stack.enter_context(patch.object(owner, name, no_network))
        client = stack.enter_context(TestClient(create_app(database, gateway)))

        def post(url, body=None):
            response = client.post(url, json=body, headers=HEADERS)
            if response.status_code not in {200, 201}:
                raise WorkbenchFailure('synthetic_setup_http_failure')
            return response.json()

        def goal(name):
            return post('/api/goals', {'company': 'Synthetic ' + name.title() + ' Shop', 'account_ref': 'synthetic-only',
                                      'stop_scope': ['Marketing emails'],
                                      'preserve_scope': ['Account access', 'Order receipts', 'Security notices'],
                                      'allowed_sources': ['manual_import']})

        def dispatch(base, data):
            plan = post(base + '/outbound', data)
            post(f"{base}/outbound/{plan['id']}/approve", {'payload_sha256': plan['payload_sha256'],
                                                         'authorization_version': plan['authorization_version']})
            job_id = None
            if data['purpose'] == 'analyze':
                queued = post(base + '/jobs', {'plan_id': plan['id']})
                job_id = queued['id']
                finished = JobStore(database).run_once(OutboundStore(database), gateway)
                if finished is None or finished.status != 'succeeded':
                    raise WorkbenchFailure('synthetic_job_failed')
                receipt = client.get(f"{base}/outbound/{plan['id']}").json()
            else:
                receipt = post(f"{base}/outbound/{plan['id']}/execute")
            if receipt['plan']['outcome'] != 'succeeded':
                raise WorkbenchFailure('synthetic_dispatch_failed')
            return plan, job_id

        for scenario, (observation, _) in OBSERVATIONS.items():
            saved_goal = goal(scenario)
            base = f"/api/goals/{saved_goal['id']}"
            clips, evidence_ids = [], []
            for filename, text in (('synthetic-promise.txt', PROMISE), ('synthetic-observation.txt', observation)):
                response = client.post(base + f'/evidence?filename={filename}&provenance=synthetic', content=text.encode(),
                                       headers=HEADERS | {'Content-Type': 'application/octet-stream'})
                if response.status_code != 201:
                    raise WorkbenchFailure('synthetic_import_failed')
                evidence = response.json()['evidence']
                evidence_ids.append(evidence['id'])
                clips.append({'evidence_id': evidence['id'], 'start_line': 1, 'end_line': 1})
            plan, job_id = dispatch(base, {'purpose': 'analyze', 'clips': clips})
            selection = {'plan_id': plan['id'], 'commitment_ref': 'clip-1', 'observation_ref': 'clip-2'}
            unconfirmed = post(base + '/checks', selection)
            confirmed = post(base + '/checks', selection | {'same_account_confirmed': True, 'chronology_confirmed': True})
            row = {'scenario': scenario, 'goal_id': saved_goal['id'], 'evidence_ids': evidence_ids,
                   'plan_id': plan['id'], 'job_id': job_id, 'unconfirmed_check_id': unconfirmed['id'],
                   'check_id': confirmed['id'], 'status': confirmed['status'], 'drafts': []}
            if scenario == 'conflict':
                search, _ = dispatch(base, {'purpose': 'public_company_search', 'public_company': saved_goal['company']})
                contact = post(base + '/contacts/verify', {'search_plan_id': search['id'], 'url': 'https://example.test/privacy',
                                                          'official_domain': 'example.test', 'user_confirmed_official': True})
                row['contact_id'] = contact['id']
                row['search_plan_id'] = search['id']
                for state in ('unknown_recipient', 'draft', 'approved', 'exported'):
                    draft = post(base + '/drafts', {'check_id': confirmed['id'],
                                                   'contact_id': None if state == 'unknown_recipient' else contact['id']})
                    if state in {'approved', 'exported'}:
                        post(f"{base}/drafts/{draft['id']}/approve", {'version': draft['version'],
                                                                    'content_sha256': draft['content_sha256']})
                    if state == 'exported':
                        exported = client.post(f"{base}/drafts/{draft['id']}/export", headers=HEADERS)
                        if exported.status_code != 200 or exported.text != draft['body']:
                            raise WorkbenchFailure('synthetic_export_failed')
                    row['drafts'].append({'scenario': state, 'id': draft['id']})
                revoked = post(base + '/outbound', {'purpose': 'analyze', 'clips': clips})
                post(f"{base}/outbound/{revoked['id']}/approve", {'payload_sha256': revoked['payload_sha256'],
                                                                'authorization_version': revoked['authorization_version']})
                cancelled = post(base + '/jobs', {'plan_id': revoked['id']})
                post(base + '/outbound/revoke-all')
                finished = JobStore(database).run_once(OutboundStore(database), gateway)
                if finished is None or finished.status != 'cancelled':
                    raise WorkbenchFailure('synthetic_revocation_failed')
                row['revoked_job_id'] = cancelled['id']
            rows.append(row)
        empty = goal('empty')
        rows.append({'scenario': 'empty', 'goal_id': empty['id'], 'drafts': []})
    manifest = {'mode': 'synthetic_fixed_response_workbench', 'model_id': 'nvidia/synthetic-test',
                'real_provider_calls': 0, 'fixed_response_calls': len(calls), 'network_attempts': network_attempts,
                'database': str(database.resolve()), 'scenarios': rows,
                'warning': 'Synthetic test records, not live NVIDIA analysis or real contact verification. Nothing was sent.'}
    (directory / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
    return manifest


def serve(manifest):
    # Fresh process, no inherited credentials, relay configuration, local token or preview flags.
    environment = {'PATH': os.environ.get('PATH', ''), 'PYTHONPATH': str(ROOT / 'backend'),
                   'TRACEBACK_DB_PATH': manifest['database'], **SAFE_ENV}
    print('Synthetic API: http://127.0.0.1:8000 — cloud disabled. Start the frontend separately.', flush=True)
    process = subprocess.Popen([sys.executable, '-m', 'uvicorn', 'app.main:app', '--app-dir', str(ROOT / 'backend'),
                                '--host', '127.0.0.1', '--port', '8000', '--no-access-log'], cwd=ROOT, env=environment)
    try:
        return process.wait()
    except KeyboardInterrupt:
        return 130
    finally:
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=5)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--directory', type=Path, help='New directory only; defaults to a unique system temporary path')
    parser.add_argument('--serve', action='store_true', help='Run a loopback synthetic API with cloud disabled')
    args = parser.parse_args()
    directory = args.directory or Path(tempfile.gettempdir()) / ('traceback-workbench-' + uuid4().hex)
    try:
        manifest = seed(directory)
    except (OSError, WorkbenchFailure) as problem:
        print(json.dumps({'error_code': str(problem) if isinstance(problem, WorkbenchFailure) else type(problem).__name__}))
        raise SystemExit(1) from None
    print(json.dumps(manifest, indent=2), flush=True)
    if args.serve:
        raise SystemExit(serve(manifest))
