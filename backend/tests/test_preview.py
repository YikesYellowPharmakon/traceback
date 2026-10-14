import pytest
from app.main import create_app
from app.providers.transport import ProviderConfig, ProviderTransport
from fastapi.testclient import TestClient


@pytest.mark.parametrize('suffix', ['', '/evidence', '/outbound', '/jobs', '/drafts', '/checks'])
def test_preview_cannot_expose_existing_local_data_or_accept_writes(tmp_path, monkeypatch, suffix):
    path = tmp_path / 'private.sqlite'
    headers = {'X-Traceback-Client': 'local-ui'}
    with TestClient(create_app(path)) as local:
        goal = local.post('/api/goals', json={'company': 'SYNTHETIC LOCAL ONLY', 'account_ref': 'synthetic',
                          'stop_scope': ['Marketing emails'], 'preserve_scope': ['Receipts'],
                          'allowed_sources': ['manual_import']}, headers=headers).json()
    before = path.read_bytes()
    monkeypatch.setenv('TRACEBACK_PREVIEW', '1')
    with TestClient(create_app(path), base_url='https://demo.vercel.app') as public:
        assert 'SYNTHETIC LOCAL ONLY' not in public.get('/api/goals').text
        url = f"/api/goals/{goal['id']}{suffix}"
        assert public.get(url).status_code == 404
        assert public.post(url, json={}, headers=headers).status_code == 403
        assert public.get('/openapi.json').status_code == 404
    assert path.read_bytes() == before


def test_preview_does_not_initialize_database_or_dispatch_even_if_cloud_configured(tmp_path, monkeypatch):
    import httpx

    def forbidden(request):
        pytest.fail('Public preview dispatched a provider request')

    monkeypatch.setenv('TRACEBACK_PREVIEW', '1')
    gateway = ProviderTransport(ProviderConfig('synthetic', 'synthetic', 'nvidia/synthetic-test', True), httpx.MockTransport(forbidden))
    path = tmp_path / 'must-not-exist.sqlite'
    with TestClient(create_app(path, gateway), base_url='https://demo.vercel.app') as public:
        assert public.get('/api/health').json()['cloud'] == 'disabled'
        fixture = public.get('/api/goals').json()[0]
        assert fixture['allowed_sources'] == []
        assert public.post(f"/api/goals/{fixture['id']}/outbound/anything/execute",
                           headers={'X-Traceback-Client': 'local-ui'}).status_code == 403
        assert public.post(f"/api/goals/{fixture['id']}/evidence?filename=x.txt&provenance=synthetic", content=b'SYNTHETIC',
                           headers={'X-Traceback-Client': 'local-ui', 'Content-Type': 'application/octet-stream'}).status_code == 403
    assert not path.exists()


@pytest.mark.parametrize('transport', ['direct', 'egress', 'invalid-synthetic-mode'])
def test_preview_startup_never_constructs_runtime_transport(tmp_path, monkeypatch, transport):
    import app.main as main

    def forbidden(*args, **kwargs):
        pytest.fail('Public preview must not read provider configuration or construct a runtime transport')

    monkeypatch.setenv('TRACEBACK_PREVIEW', '1')
    monkeypatch.setenv('TRACEBACK_TRANSPORT', transport)
    monkeypatch.setenv('TRACEBACK_CLOUD_ENABLED', '1')
    monkeypatch.setenv('TRACEBACK_EGRESS_SECRET_FILE', str(tmp_path / 'must-not-read.key'))
    monkeypatch.setattr(main, 'make_gateway', forbidden)
    monkeypatch.setattr(ProviderConfig, 'from_env', forbidden)
    path = tmp_path / 'must-not-create.sqlite'
    with TestClient(create_app(path), base_url='https://demo.vercel.app') as client:
        capabilities = client.get('/api/capabilities').json()
        assert capabilities['mode'] == 'public_synthetic_preview'
        assert capabilities['cloud_enabled'] is False
        assert all(not provider['configured'] for provider in capabilities['providers'])
        assert client.get('/api/goals').status_code == 200
    assert not path.exists()
