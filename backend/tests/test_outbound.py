import json
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from threading import Event

import httpx
import pytest
from app.main import create_app
from app.providers.transport import ENDPOINTS, ProviderConfig, ProviderFailure, ProviderTransport
from fastapi.testclient import TestClient

HEADERS = {"X-Traceback-Client": "local-ui"}
GOAL = {"company": "Example Shop", "account_ref": "LOCAL-ACCOUNT-SECRET",
        "stop_scope": ["Marketing"], "preserve_scope": ["Receipts"], "allowed_sources": ["manual_import"]}


@pytest.fixture
def setup(tmp_path):
    requests = []

    def respond(request):
        requests.append(request)
        return httpx.Response(200, json={"choices": [{"finish_reason": "stop", "message": {
            "content": '{"items": []}'}}], "usage": {"total_tokens": 10}})

    config = ProviderConfig("test-nebius-secret", "test-tavily-secret", "nvidia/synthetic-test", True)
    gateway = ProviderTransport(config, httpx.MockTransport(respond))
    path = tmp_path / "test.sqlite"
    with TestClient(create_app(path, gateway)) as client:
        goal = client.post('/api/goals', json=GOAL, headers=HEADERS).json()
        base = f"/api/goals/{goal['id']}"
        evidence = client.post(base + '/evidence?filename=x.txt&provenance=synthetic',
                               content=b'Synthetic: customer@example.test https://example.test/secret 12345678901\nMarketing stopped.',
                               headers=HEADERS | {"Content-Type": "application/octet-stream"}).json()['evidence']
        yield client, base, evidence, requests, gateway, path


def preview(setup):
    client, base, evidence, *_ = setup
    response = client.post(base + '/outbound', json={"purpose": "analyze", "clips": [{
        "evidence_id": evidence['id'], "start_line": 1, "end_line": 2}]}, headers=HEADERS)
    assert response.status_code == 201
    return response.json()


def approve(client, base, plan):
    return client.post(f"{base}/outbound/{plan['id']}/approve", json={
        "payload_sha256": plan['payload_sha256'], "authorization_version": plan['authorization_version']}, headers=HEADERS)


def test_exact_preview_approval_and_single_dispatch(setup):
    client, base, _, requests, _, _ = setup
    plan = preview(setup)
    assert not requests
    assert 'LOCAL-ACCOUNT-SECRET' not in plan['payload_json']
    for private in ('customer@example.test', 'https://example.test/secret', '12345678901', 'test-nebius-secret'):
        assert private not in plan['payload_json']
    url = f"{base}/outbound/{plan['id']}"
    assert client.post(url + '/execute', headers=HEADERS).status_code == 409
    assert approve(client, base, plan).status_code == 200
    assert approve(client, base, plan).status_code == 409
    result = client.post(url + '/execute', headers=HEADERS).json()
    assert result['plan']['status'] == 'consumed'
    assert result['plan']['outcome'] == 'succeeded'
    assert result['result']['usage']['total_tokens'] == 10
    assert requests[0].content.decode() == plan['payload_json']
    assert str(requests[0].url) == plan['endpoint']
    assert client.post(url + '/execute', headers=HEADERS).status_code == 409
    assert len(requests) == 1


@pytest.mark.parametrize('value', [True, '1', 1.0])
def test_approval_version_rejects_coercion_without_changing_authorization(setup, value):
    client, base, _, requests, *_ = setup
    plan = preview(setup)
    route = f"{base}/outbound/{plan['id']}"
    response = client.post(route + '/approve', json={'payload_sha256': plan['payload_sha256'],
                                                   'authorization_version': value}, headers=HEADERS)
    assert response.status_code == 422
    assert client.get(route).json()['plan']['status'] == 'pending'
    assert not requests


@pytest.mark.parametrize('value', [True, '1', 1.0])
def test_clip_line_numbers_require_integers(setup, value):
    client, base, evidence, *_ = setup
    response = client.post(base + '/outbound', json={'purpose': 'analyze', 'clips': [
        {'evidence_id': evidence['id'], 'start_line': value, 'end_line': 2}]}, headers=HEADERS)
    assert response.status_code == 422
    assert client.get(base + '/outbound').json() == []


def test_revoke_survives_restart_and_blocks_queued_dispatch(setup):
    client, base, _, requests, gateway, path = setup
    plan = preview(setup)
    approve(client, base, plan)
    assert client.post(base + '/outbound/revoke-all', headers=HEADERS).json()['revoked'] == 1
    with TestClient(create_app(path, gateway)) as restarted:
        url = f"{base}/outbound/{plan['id']}"
        assert restarted.get(url).json()['plan']['status'] == 'revoked'
        assert restarted.post(url + '/execute', headers=HEADERS).status_code == 409
        assert approve(restarted, base, plan).status_code == 409
    assert not requests


def test_concurrent_dispatch_only_sends_once(setup):
    client, base, _, requests, _, _ = setup
    plan = preview(setup)
    approve(client, base, plan)
    with ThreadPoolExecutor(max_workers=4) as pool:
        codes = list(pool.map(lambda _: client.post(f"{base}/outbound/{plan['id']}/execute", headers=HEADERS).status_code, range(4)))
    assert sorted(codes) == [200, 409, 409, 409]
    assert len(requests) == 1


def test_preflight_configuration_failure_does_not_consume(setup):
    client, base, _, requests, gateway, _ = setup
    plan = preview(setup)
    approve(client, base, plan)
    gateway.config.enabled = False
    url = f"{base}/outbound/{plan['id']}"
    assert client.post(url + '/execute', headers=HEADERS).status_code == 503
    assert client.get(url).json()['plan']['status'] == 'approved'
    assert not requests


def test_failed_or_uncertain_attempt_is_never_retried(setup):
    client, base, _, requests, gateway, path = setup
    plan = preview(setup)
    approve(client, base, plan)

    def fail(request):
        requests.append(request)
        raise httpx.ReadTimeout('SECRET provider details')

    gateway.transport = httpx.MockTransport(fail)
    url = f"{base}/outbound/{plan['id']}"
    response = client.post(url + '/execute', headers=HEADERS)
    assert response.json()['plan']['error_code'] == 'provider_timeout'
    assert 'SECRET' not in response.text
    with TestClient(create_app(path, gateway)) as restarted:
        assert restarted.post(url + '/execute', headers=HEADERS).status_code == 409
    assert len(requests) == 1


def test_cross_goal_clips_and_approval_tampering(setup):
    client, base, evidence, requests, _, _ = setup
    other = client.post('/api/goals', json=GOAL, headers=HEADERS).json()
    wrong = client.post(f"/api/goals/{other['id']}/outbound", json={"purpose": "analyze", "clips": [{
        "evidence_id": evidence['id'], "start_line": 1, "end_line": 1}]}, headers=HEADERS)
    assert wrong.status_code == 404
    plan = preview(setup)
    assert approve(client, base, plan | {"payload_sha256": '0' * 64}).status_code == 409
    assert client.get(f"/api/goals/{other['id']}/outbound/{plan['id']}").status_code == 404
    assert not requests


def test_tampered_database_payload_cannot_dispatch(setup):
    client, base, _, requests, _, path = setup
    plan = preview(setup)
    approve(client, base, plan)
    with sqlite3.connect(path) as conn:
        row = conn.execute('SELECT body FROM outbound_plans').fetchone()
        body = json.loads(row[0])
        body['payload_json'] = '{}'
        conn.execute('UPDATE outbound_plans SET body=?', (json.dumps(body),))
    assert client.post(f"{base}/outbound/{plan['id']}/execute", headers=HEADERS).status_code == 409
    assert not requests


def test_public_search_never_includes_evidence_or_goal_account(setup):
    client, base, _, requests, _, _ = setup
    response = client.post(base + '/outbound', json={"purpose": "public_company_search", "public_company": 'Example Shop'}, headers=HEADERS)
    assert response.status_code == 201
    payload = json.loads(response.json()['payload_json'])
    assert payload['query'] == 'Example Shop official privacy contact'
    assert 'LOCAL-ACCOUNT-SECRET' not in response.text
    assert not requests


@pytest.mark.parametrize('response,code', [
    (httpx.Response(302, headers={'Location': 'https://evil.example'}), 'provider_http_error'),
    (httpx.Response(401, text='SECRET'), 'provider_http_error'),
    (httpx.Response(200, content=b'x' * (256 * 1024 + 1)), 'provider_response_too_large'),
    (httpx.Response(200, json={'choices': []}), 'provider_invalid_response'),
    (httpx.Response(200, json={'choices': [{'finish_reason': 'length', 'message': {}}]}), 'provider_incomplete_or_refused'),
])
def test_provider_failures_are_bounded_and_sanitized(response, code):
    config = ProviderConfig('synthetic-key', '', 'nvidia/synthetic-test', True)
    seen = []

    def handler(request):
        seen.append(request)
        return response

    gateway = ProviderTransport(config, httpx.MockTransport(handler))
    with pytest.raises(ProviderFailure) as exc:
        gateway.send('nebius', ENDPOINTS['nebius'], '{"model":"nvidia/synthetic-test"}')
    assert exc.value.code == code
    assert len(seen) == 1


def test_revoke_reports_started_dispatch_without_claiming_recall(setup):
    client, base, _, _, gateway, path = setup
    plan = preview(setup)
    approve(client, base, plan)
    started, finish = Event(), Event()

    def slow(request):
        started.set()
        assert finish.wait(5)
        return httpx.Response(200, json={'choices': [{'finish_reason': 'stop', 'message': {'content': '{"items":[]}'}}]})

    gateway.transport = httpx.MockTransport(slow)
    with ThreadPoolExecutor() as pool:
        dispatch = pool.submit(client.post, f"{base}/outbound/{plan['id']}/execute", headers=HEADERS)
        assert started.wait(5)
        assert client.post(base + '/outbound/revoke-all', headers=HEADERS).json() == {'revoked': 0, 'started_calls_recalled': False}
        finish.set()
        assert dispatch.result().json()['plan']['outcome'] == 'succeeded'


def test_malformed_provider_message_persists_failure_and_cannot_retry(setup):
    client, base, _, _, gateway, _ = setup
    plan = preview(setup)
    approve(client, base, plan)
    seen = []

    def malformed(request):
        seen.append(request)
        return httpx.Response(200, json={'choices': [{'finish_reason': 'stop', 'message': 'synthetic malformed'}]})

    gateway.transport = httpx.MockTransport(malformed)
    route = f"{base}/outbound/{plan['id']}"
    response = client.post(route + '/execute', headers=HEADERS)
    assert response.status_code == 200
    assert response.json()['plan']['outcome'] == 'failed'
    assert response.json()['plan']['error_code'] == 'provider_invalid_response'
    assert response.json()['plan']['completed_at'] is not None
    assert client.get(route).json()['plan']['outcome'] == 'failed'
    assert client.post(route + '/execute', headers=HEADERS).status_code == 409
    assert len(seen) == 1


def test_public_company_cannot_silently_target_another_company(setup):
    client, base, *_ = setup
    response = client.post(base + '/outbound', json={
        'purpose': 'public_company_search', 'public_company': 'Unrelated Company'}, headers=HEADERS)
    assert response.status_code == 422
    assert response.json()['detail'] == 'public_company_must_match_goal'


def test_audit_tracks_permissions_and_dispatch_without_payload_or_secrets(setup):
    client, base, _, _, _, path = setup
    plan = preview(setup)
    approve(client, base, plan)
    client.post(f"{base}/outbound/{plan['id']}/execute", headers=HEADERS)
    response = client.get(base + '/outbound/audit')
    events = response.json()
    assert [x['event'] for x in events] == ['dispatch_succeeded', 'dispatch_started', 'approved', 'created']
    assert {x['payload_sha256'] for x in events} == {plan['payload_sha256']}
    assert [x['authorization_version'] for x in events] == [3, 3, 2, 1]
    for secret in ('test-nebius-secret', 'customer@example.test', 'Marketing stopped', 'payload_json'):
        assert secret not in response.text
    assert len(client.get(base + '/outbound/audit?limit=1&offset=1').json()) == 1
