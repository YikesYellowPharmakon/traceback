import json
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import httpx
import pytest
from app.egress.main import create_egress_app
from app.main import create_app
from app.privacy.plans import digest
from app.providers.factory import make_gateway
from app.providers.relay import (
    EGRESS_URL,
    SIGNATURE_HEADER,
    RelayRequest,
    RelayTransport,
    signature,
    verify_signature,
)
from app.providers.transport import ENDPOINTS, ProviderConfig, ProviderFailure, ProviderTransport
from fastapi.testclient import TestClient

SECRET = b'synthetic-relay-secret-with-more-than-thirty-two-bytes'
HEADERS = {'X-Traceback-Client': 'local-ui'}


def envelope(payload='{"query":"Synthetic Shop official privacy contact"}'):
    return RelayRequest(dispatch_id=uuid4(), provider='tavily', payload_json=payload,
                        payload_sha256=digest(ENDPOINTS['tavily'], payload))


def send(client, request, signed=None):
    return client.post('/dispatch', json=request.model_dump(mode='json'),
                       headers={SIGNATURE_HEADER: signature(SECRET, signed or request)})


@pytest.fixture
def service(tmp_path):
    calls = []

    def respond(request):
        calls.append(request)
        return httpx.Response(200, json={'results': [{'url': 'https://example.test/privacy'}]})

    config = ProviderConfig('synthetic-nebius', 'synthetic-tavily', 'nvidia/synthetic-test', True)
    gateway = ProviderTransport(config, httpx.MockTransport(respond))
    ledger = tmp_path / 'relay.sqlite'
    with TestClient(create_egress_app(gateway, SECRET, ledger)) as client:
        yield client, gateway, calls, ledger


def test_signed_bytes_are_forwarded_once_and_ledger_has_no_payload(service):
    client, _, calls, ledger = service
    request = envelope()
    assert send(client, request).status_code == 200
    assert send(client, request).status_code == 409
    assert len(calls) == 1
    assert calls[0].content == request.payload_json.encode()
    assert str(calls[0].url) == ENDPOINTS['tavily']
    with sqlite3.connect(ledger) as connection:
        row = connection.execute('SELECT * FROM claims').fetchone()
    assert row[0] == str(request.dispatch_id)
    assert row[1] == request.payload_sha256
    assert 'Synthetic Shop' not in ledger.read_bytes().decode(errors='ignore')


def test_bad_signature_changed_id_body_hash_and_endpoint_do_not_dispatch(service):
    client, _, calls, _ = service
    request = envelope()
    assert client.post('/dispatch', json=request.model_dump(mode='json')).status_code == 401
    assert send(client, request.model_copy(update={'dispatch_id': uuid4()}), signed=request).status_code == 401
    # The old signature is still valid for the old hash, but the body must match it.
    assert send(client, request.model_copy(update={'payload_json': '{"query":"changed"}'})).status_code == 422
    changed = envelope('{"query":"changed"}')
    assert send(client, changed, signed=request).status_code == 401
    data = request.model_dump(mode='json') | {'endpoint': 'https://example.test/steal'}
    result = client.post('/dispatch', json=data, headers={SIGNATURE_HEADER: signature(SECRET, request)})
    assert result.status_code == 422
    assert 'steal' not in result.text
    assert calls == []
    assert send(client, request).status_code == 200


def test_replay_rejected_after_restart_and_concurrent_claim(service):
    client, gateway, calls, ledger = service
    request = envelope()
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(lambda _: send(client, request).status_code, range(4)))
    assert sorted(results) == [200, 409, 409, 409]
    with TestClient(create_egress_app(gateway, SECRET, ledger)) as restarted:
        assert send(restarted, request).status_code == 409
    assert len(calls) == 1


def test_failed_provider_call_still_burns_id_without_retry(service):
    client, gateway, calls, _ = service

    def timeout(request):
        calls.append(request)
        raise httpx.ReadTimeout('synthetic secret error text')

    gateway.transport = httpx.MockTransport(timeout)
    request = envelope()
    response = send(client, request)
    assert response.status_code == 502
    assert response.json() == {'error': 'provider_dispatch_failed'}
    assert send(client, request).status_code == 409
    assert len(calls) == 1


def test_cloud_disabled_does_not_consume_gateway_ledger(service):
    client, gateway, calls, ledger = service
    gateway.config.enabled = False
    assert send(client, envelope()).status_code == 503
    assert calls == []
    with sqlite3.connect(ledger) as connection:
        assert connection.execute('SELECT COUNT(*) FROM claims').fetchone()[0] == 0


def relay_for(client, enabled=True):
    def forward(request):
        assert str(request.url).startswith(EGRESS_URL + '/')
        response = client.request(request.method, request.url.path, content=request.content, headers=dict(request.headers))
        return httpx.Response(response.status_code, content=response.content)

    return RelayTransport(SECRET, enabled, httpx.MockTransport(forward))


def test_application_still_requires_approval_and_revocation_wins_before_relay(service, tmp_path):
    client, _, calls, _ = service
    relay = relay_for(client)
    assert relay.config.nebius_key == relay.config.tavily_key == ''
    with TestClient(create_app(tmp_path / 'raw.sqlite', relay)) as app:
        goal = app.post('/api/goals', headers=HEADERS, json={
            'company': 'Synthetic Shop', 'account_ref': 'synthetic', 'stop_scope': ['Marketing emails'],
            'preserve_scope': ['Receipts'], 'allowed_sources': [],
        }).json()
        base = f"/api/goals/{goal['id']}/outbound"
        plan = app.post(base, headers=HEADERS, json={'purpose': 'public_company_search', 'public_company': goal['company']}).json()
        assert app.post(f"{base}/{plan['id']}/execute", headers=HEADERS).status_code == 409
        approved = app.post(f"{base}/{plan['id']}/approve", headers=HEADERS, json={
            'payload_sha256': plan['payload_sha256'], 'authorization_version': plan['authorization_version'],
        }).json()
        assert app.post(f"{base}/{plan['id']}/revoke", headers=HEADERS, json={
            'payload_sha256': approved['payload_sha256'], 'authorization_version': approved['authorization_version'],
        }).status_code == 200
        assert app.post(f"{base}/{plan['id']}/execute", headers=HEADERS).status_code == 409
        assert calls == []
        other = app.post(base, headers=HEADERS, json={'purpose': 'public_company_search', 'public_company': goal['company']}).json()
        app.post(f"{base}/{other['id']}/approve", headers=HEADERS, json={
            'payload_sha256': other['payload_sha256'], 'authorization_version': other['authorization_version'],
        })
        receipt = app.post(f"{base}/{other['id']}/execute", headers=HEADERS).json()
        assert receipt['plan']['outcome'] == 'succeeded'
        assert len(calls) == 1
        assert calls[0].content.decode() == other['payload_json']
        assert app.post(f"{base}/{other['id']}/execute", headers=HEADERS).status_code == 409


def test_relay_failure_does_not_retry_or_use_direct_provider(service):
    relay = relay_for(service[0])
    destinations = []

    def unavailable(request):
        destinations.append(str(request.url))
        raise httpx.ConnectError('synthetic unreachable gateway')

    relay.transport = httpx.MockTransport(unavailable)
    request = envelope()
    with pytest.raises(ProviderFailure, match='egress_network_error'):
        relay.send('tavily', ENDPOINTS['tavily'], request.payload_json, dispatch_id=str(request.dispatch_id))
    assert destinations == [EGRESS_URL + '/dispatch']
    with pytest.raises(ProviderFailure, match='egress_configuration_unavailable'):
        RelayTransport(SECRET, True, httpx.MockTransport(unavailable))
    assert destinations[-1] == EGRESS_URL + '/config'
    assert service[2] == []


def test_metadata_requires_signature_and_does_not_expose_credentials(service):
    client, _, _, _ = service
    assert client.get('/config').status_code == 401
    response = client.get('/config', headers={SIGNATURE_HEADER: signature(SECRET)})
    assert response.status_code == 200
    assert response.json()['configured'] == ['nebius', 'tavily']
    assert 'synthetic-nebius' not in response.text
    assert 'synthetic-tavily' not in response.text
    assert relay_for(client, enabled=False).config.enabled is False
    assert verify_signature(SECRET, 'é' * 64) is False


def test_unknown_transport_and_missing_secret_do_not_fall_back(monkeypatch):
    monkeypatch.setenv('TRACEBACK_TRANSPORT', 'unexpected')
    with pytest.raises(RuntimeError, match='invalid_transport_mode'):
        make_gateway()
    monkeypatch.setenv('TRACEBACK_TRANSPORT', 'egress')
    monkeypatch.delenv('TRACEBACK_EGRESS_SECRET_FILE', raising=False)
    with pytest.raises(RuntimeError, match='egress_secret_unavailable'):
        make_gateway()


def test_byte_limit_precedes_any_provider_dispatch(service):
    client, _, calls, _ = service
    request = envelope(json.dumps({'query': '界' * 11000}, ensure_ascii=False))
    assert send(client, request).status_code == 422
    assert calls == []
    response = client.post('/dispatch', content=b'x' * 65537, headers={'Content-Type': 'application/json'})
    assert response.status_code == 413
