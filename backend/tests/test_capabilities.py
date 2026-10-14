import pytest
from app.main import create_app
from app.providers.transport import ProviderConfig, ProviderTransport
from fastapi.testclient import TestClient


@pytest.mark.parametrize('enabled,expected', [(False, False), (True, True)])
def test_configuration_presence_is_not_live_validation(tmp_path, enabled, expected):
    config = ProviderConfig('SECRET-NEBIUS', 'SECRET-TAVILY', 'nvidia/synthetic-test', enabled)
    with TestClient(create_app(tmp_path / 'cap.sqlite', ProviderTransport(config))) as client:
        response = client.get('/api/capabilities')
        data = response.json()
        assert data['evidence_import'] is True
        assert data['mode'] == 'local_synthetic'
        for provider in data['providers']:
            assert provider['configured'] is True
            assert provider['dispatch_enabled'] is expected
            assert provider['live_validation'] == 'not_recorded'
        assert 'SECRET' not in response.text


def test_missing_model_and_keys_are_clear_without_blocking_local_import(tmp_path):
    with TestClient(create_app(tmp_path / 'cap.sqlite', ProviderTransport(ProviderConfig()))) as client:
        data = client.get('/api/capabilities').json()
        assert data['evidence_import'] is True
        assert data['providers'][0]['preview_available'] is False
        assert data['providers'][1]['preview_available'] is True
        assert all(not x['configured'] and not x['dispatch_enabled'] for x in data['providers'])


def test_preview_caps_hide_runtime_configuration_and_disable_writes(tmp_path, monkeypatch):
    monkeypatch.setenv('TRACEBACK_PREVIEW', '1')
    config = ProviderConfig('SECRET-NEBIUS', 'SECRET-TAVILY', 'nvidia/synthetic-test', True)
    path = tmp_path / 'not-created.sqlite'
    with TestClient(create_app(path, ProviderTransport(config)), base_url='https://demo.vercel.app') as client:
        response = client.get('/api/capabilities')
        data = response.json()
        assert data['mode'] == 'public_synthetic_preview'
        assert not data['evidence_import'] and not data['goal_writes'] and not data['persistent_storage']
        assert not data['cloud_enabled']
        assert all(not x['configured'] and not x['dispatch_enabled'] and not x['preview_available'] for x in data['providers'])
        assert 'SECRET' not in response.text
    assert not path.exists()
