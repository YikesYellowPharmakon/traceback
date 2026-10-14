"""Exercise the real local APIs with explicitly synthetic, in-memory provider replies.

Run from repo root: .venv/bin/python scripts/offline_walkthrough.py
No external sockets, credentials, persistent personal data, or model-quality claims.
"""

import json
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'backend'))

import httpx  # noqa: E402
from app.privacy.store import OutboundStore  # noqa: E402
from app.providers.transport import ProviderConfig, ProviderTransport  # noqa: E402
from app.worker.queue import JobStore  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

with patch.dict('os.environ', {'TRACEBACK_TRANSPORT': 'direct', 'TRACEBACK_STATIC_DIR': '', 'TRACEBACK_LOCAL_TOKEN_FILE': ''}), \
        patch.object(ProviderConfig, 'from_env', return_value=ProviderConfig()):
    from app.main import create_app

HEADERS = {'X-Traceback-Client': 'local-ui'}


def main():
    dispatches = []

    def synthetic_provider(request):
        dispatches.append(request.url.host)
        if request.url.host == 'api.tavily.com':
            return httpx.Response(200, json={'results': [{'url': 'https://example.test/privacy', 'title': 'Synthetic official contact'}]})
        data = json.loads(json.loads(request.content)['messages'][1]['content'])
        items = []
        for index, clip in enumerate(data['clips']):
            # Fixed test oracle. This is deliberately NOT an AI classifier.
            items.append({'ref': clip['ref'], 'category': 'service' if index == 0 else 'marketing',
                          'commitment': 'explicit' if index == 0 else 'none',
                          'quotes': [clip['text']], 'stop_scope_indices': [0]})
        return httpx.Response(200, json={'choices': [{'finish_reason': 'stop', 'message': {'content': json.dumps({'items': items})}}],
                                       'usage': {'total_tokens': 0}})

    gateway = ProviderTransport(ProviderConfig('synthetic-not-a-key', 'synthetic-not-a-key', 'nvidia/synthetic-test', True),
                                httpx.MockTransport(synthetic_provider))
    with TemporaryDirectory(prefix='traceback-offline-') as folder, \
            patch.dict('os.environ', {'TRACEBACK_PREVIEW': '0', 'TRACEBACK_STATIC_DIR': '', 'TRACEBACK_LOCAL_TOKEN_FILE': ''}):
        path = Path(folder) / 'demo.sqlite'
        with TestClient(create_app(path, gateway)) as client:
            def post(url, data=None):
                response = client.post(url, json=data, headers=HEADERS)
                if response.status_code not in {200, 201}:
                    raise RuntimeError(f'Unexpected local response: {response.status_code}')
                return response.json()

            goal = post('/api/goals', json.loads((ROOT / 'fixtures/synthetic/goal.json').read_text()))
            base = f"/api/goals/{goal['id']}"
            clips = []
            for name, start, end in [('confirmation.eml', 2, 2), ('later-message.txt', 2, 2)]:
                response = client.post(base + f'/evidence?filename={name}&provenance=synthetic',
                                       content=(ROOT / 'fixtures/synthetic' / name).read_bytes(),
                                       headers=HEADERS | {'Content-Type': 'application/octet-stream'})
                if response.status_code != 201:
                    raise RuntimeError('Synthetic import failed')
                evidence = response.json()['evidence']
                clips.append({'evidence_id': evidence['id'], 'start_line': start, 'end_line': end})

            def approved_plan(data):
                plan = post(base + '/outbound', data)
                post(f"{base}/outbound/{plan['id']}/approve", {'payload_sha256': plan['payload_sha256'], 'authorization_version': 1})
                return plan

            analysis = approved_plan({'purpose': 'analyze', 'clips': clips})
            post(base + '/jobs', {'plan_id': analysis['id']})
            job = JobStore(path).run_once(OutboundStore(path), gateway)
            if job is None or job.status != 'succeeded':
                raise RuntimeError('Synthetic worker failed')
            comparison = {'plan_id': analysis['id'], 'commitment_ref': 'clip-1', 'observation_ref': 'clip-2'}
            unknown = post(base + '/checks', comparison)
            checked = post(base + '/checks', comparison | {'same_account_confirmed': True, 'chronology_confirmed': True})
            search = approved_plan({'purpose': 'public_company_search', 'public_company': 'Example Shop'})
            post(f"{base}/outbound/{search['id']}/execute")
            contact = post(base + '/contacts/verify', {'search_plan_id': search['id'], 'url': 'https://example.test/privacy',
                                                     'official_domain': 'example.test', 'user_confirmed_official': True})
            draft = post(base + '/drafts', {'check_id': checked['id'], 'contact_id': contact['id']})
            post(f"{base}/drafts/{draft['id']}/approve", {'version': 1, 'content_sha256': draft['content_sha256']})
            export = client.post(f"{base}/drafts/{draft['id']}/export", headers=HEADERS)
            if export.status_code != 200 or export.text != draft['body']:
                raise RuntimeError('Synthetic export failed')
            revoked = approved_plan({'purpose': 'analyze', 'clips': clips})
            post(base + '/jobs', {'plan_id': revoked['id']})
            post(base + '/outbound/revoke-all')
            cancelled = JobStore(path).run_once(OutboundStore(path), gateway)
            if unknown['status'] != 'cannot_check' or checked['status'] != 'possible_conflict' or cancelled.status != 'cancelled':
                raise RuntimeError('Synthetic guardrail failed')
            print(json.dumps({
                'mode': 'offline_synthetic_provider_stub', 'real_cloud_calls': 0,
                'mock_dispatches': len(dispatches), 'without_user_assumptions': unknown['status'],
                'with_user_assumptions': checked['status'], 'worker': job.status,
                'draft': 'exported_not_sent', 'revoked_job': cancelled.status,
                'model_quality_evaluated': False, 'database': 'temporary_deleted_on_exit',
            }, indent=2))


if __name__ == '__main__':
    main()
