import json
from uuid import uuid4

import httpx
import pytest
from app.main import create_app
from app.privacy.plans import PlanProblem
from app.providers.transport import ProviderConfig, ProviderTransport
from app.services.drafts import validate_contact_url
from fastapi.testclient import TestClient

HEADERS = {'X-Traceback-Client': 'local-ui'}


@pytest.fixture
def setup(tmp_path):
    calls = []

    def respond(request):
        calls.append(request)
        if request.url.host == 'api.tavily.com':
            return httpx.Response(200, json={'results': [{'url': 'https://example.test/privacy', 'title': 'Example privacy'}]})
        payload = json.loads(json.loads(request.content)['messages'][1]['content'])
        items = []
        for i, clip in enumerate(payload['clips']):
            items.append({'ref': clip['ref'], 'category': 'service' if i == 0 else 'marketing',
                          'commitment': 'explicit' if i == 0 else 'none', 'quotes': [clip['text']],
                          'stop_scope_indices': [0]})
        return httpx.Response(200, json={'choices': [{'finish_reason': 'stop', 'message': {'content': json.dumps({'items': items})}}]})

    gateway = ProviderTransport(ProviderConfig('synthetic', 'synthetic', 'nvidia/synthetic-test', True), httpx.MockTransport(respond))
    path = tmp_path / 'drafts.sqlite'
    with TestClient(create_app(path, gateway)) as client:
        goal = client.post('/api/goals', json={'company': 'Example Shop', 'account_ref': 'synthetic',
                          'stop_scope': ['Marketing emails'], 'preserve_scope': ['Order receipts'],
                          'allowed_sources': ['manual_import']}, headers=HEADERS).json()
        base = f"/api/goals/{goal['id']}"
        clips = []
        for text in ('Marketing emails will stop.', 'Browse weekend offers.'):
            eid = client.post(base + '/evidence?filename=x.txt&provenance=synthetic', content=text,
                              headers=HEADERS | {'Content-Type': 'application/octet-stream'}).json()['evidence']['id']
            clips.append({'evidence_id': eid, 'start_line': 1, 'end_line': 1})

        def dispatch(data):
            plan = client.post(base + '/outbound', json=data, headers=HEADERS).json()
            url = f"{base}/outbound/{plan['id']}"
            client.post(url + '/approve', json={'payload_sha256': plan['payload_sha256'], 'authorization_version': 1}, headers=HEADERS)
            assert client.post(url + '/execute', headers=HEADERS).json()['plan']['outcome'] == 'succeeded'
            return plan

        plan = dispatch({'purpose': 'analyze', 'clips': clips})
        check = client.post(base + '/checks', json={'plan_id': plan['id'], 'commitment_ref': 'clip-1',
                            'observation_ref': 'clip-2', 'same_account_confirmed': True,
                            'chronology_confirmed': True}, headers=HEADERS).json()
        search = dispatch({'purpose': 'public_company_search', 'public_company': 'Example Shop'})
        yield client, base, check, search, calls, path, gateway


def verify(setup, **changes):
    client, base, _, search, *_ = setup
    return client.post(base + '/contacts/verify', json={'search_plan_id': search['id'],
                       'url': 'https://example.test/privacy', 'official_domain': 'example.test',
                       'user_confirmed_official': True, **changes}, headers=HEADERS)


def test_search_result_is_not_automatically_verified_and_unverified_draft_cannot_export(setup):
    client, base, check, _, calls, *_ = setup
    draft = client.post(base + '/drafts', json={'check_id': check['id']}, headers=HEADERS).json()
    assert draft['recipient_url'] is None
    assert client.post(f"{base}/drafts/{draft['id']}/approve", json={
        'version': 1, 'content_sha256': draft['content_sha256']}, headers=HEADERS).status_code == 409
    assert client.post(f"{base}/drafts/{draft['id']}/export", headers=HEADERS).status_code == 409
    assert len(calls) == 2
    assert verify(setup, user_confirmed_official=False).status_code == 422
    assert verify(setup, url='https://example.test/guessed').status_code == 422
    assert verify(setup, official_domain='different.test').status_code == 422


@pytest.mark.parametrize('value', [1, 1.0, 'true', 'yes'])
def test_official_confirmation_requires_literal_json_true(setup, value):
    import sqlite3

    assert verify(setup, user_confirmed_official=value).status_code == 422
    with sqlite3.connect(setup[5]) as connection:
        assert connection.execute('SELECT COUNT(*) FROM verified_contacts').fetchone()[0] == 0


@pytest.mark.parametrize('value', [True, 1.0, '1'])
def test_draft_version_rejects_coercion_without_approving(setup, value):
    client, base, check, *_ = setup
    contact = verify(setup).json()
    draft = client.post(base + '/drafts', json={'check_id': check['id'], 'contact_id': contact['id']}, headers=HEADERS).json()
    route = f"{base}/drafts/{draft['id']}"
    assert client.post(route + '/approve', json={'version': value, 'content_sha256': draft['content_sha256']}, headers=HEADERS).status_code == 422
    assert client.get(route).json()['status'] == 'draft'


def test_review_approve_export_preserves_scopes_and_never_sends(setup):
    client, base, check, _, calls, path, gateway = setup
    contact = verify(setup).json()
    draft = client.post(base + '/drafts', json={'check_id': check['id'], 'contact_id': contact['id']}, headers=HEADERS).json()
    assert 'security notices' not in draft['body']
    assert 'Order receipts' in draft['body']
    url = f"{base}/drafts/{draft['id']}"
    assert client.post(url + '/approve', json={'version': 2, 'content_sha256': draft['content_sha256']}, headers=HEADERS).status_code == 409
    assert client.post(url + '/approve', json={'version': 1, 'content_sha256': draft['content_sha256']}, headers=HEADERS).status_code == 200
    response = client.post(url + '/export', headers=HEADERS)
    assert response.text == draft['body']
    assert response.headers['content-disposition'].startswith('attachment;')
    assert client.get(url).json()['status'] == 'exported'
    assert len(calls) == 2
    with TestClient(create_app(path, gateway)) as restarted:
        assert restarted.post(url + '/export', headers=HEADERS).text == draft['body']
        assert restarted.get(f"/api/goals/{uuid4()}/drafts/{draft['id']}").status_code == 404


@pytest.mark.parametrize('url,domain', [
    ('http://example.test/privacy', 'example.test'), ('https://example.test@evil.test/', 'evil.test'),
    ('https://127.0.0.1/', '127.0.0.1'), ('https://example.test:999/', 'example.test'),
    ('javascript:alert(1)', 'example.test'),
    ('https://0x7f.0.0.1/privacy', '0x7f.0.0.1'),
    ('https://0x7f.0.0.0x1/privacy', '0x7f.0.0.0x1'),
    ('https://127.0.0.0x/privacy', '127.0.0.0x'),
    ('https://example.test\\other/privacy', 'example.test\\other'),
    ('https://example.test/privacy\\other', 'example.test'),
    ('https://example.test:/privacy', 'example.test'),
    ('https://@example.test/privacy', 'example.test'),
    ('https://bad_label.test/privacy', 'bad_label.test'),
    ('https://-bad.test/privacy', '-bad.test'),
    ('https://bücher.test/privacy', 'bücher.test'),
    ('https://example.test/privacy\x7f', 'example.test'),
])
def test_contact_urls_reject_unsafe_or_nonofficial_shapes(url, domain):
    with pytest.raises(PlanProblem):
        validate_contact_url(url, domain)


@pytest.mark.parametrize('url,domain', [
    ('https://example.test/privacy', 'example.test'),
    ('https://www.example.test:443/privacy#contact', 'EXAMPLE.TEST'),
    ('https://xn--bcher-kva.test/privacy', 'xn--bcher-kva.test'),
    ('https://privacy.example.test/request?source=public', 'privacy.example.test'),
])
def test_explicit_ascii_contact_hosts_remain_supported(url, domain):
    validate_contact_url(url, domain)


def test_browser_numeric_host_candidate_is_rejected_before_contact_storage(setup):
    import sqlite3

    client, base, _, search, _, path, _ = setup
    # Replace only this test's synthetic provider result, as if search had returned it.
    with sqlite3.connect(path) as connection:
        connection.execute('UPDATE outbound_plans SET result=? WHERE id=?',
                           (json.dumps({'results': [{'url': 'https://0x7f.0.0.1/privacy'}]}), search['id']))
    response = verify(setup, url='https://0x7f.0.0.1/privacy', official_domain='0x7f.0.0.1')
    assert response.status_code == 422
    assert response.json()['detail'] == 'invalid_official_contact_url'
    with sqlite3.connect(path) as connection:
        assert connection.execute('SELECT COUNT(*) FROM verified_contacts').fetchone()[0] == 0
