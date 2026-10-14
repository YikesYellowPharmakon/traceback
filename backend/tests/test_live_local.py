import importlib.util
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('live_local', ROOT / 'scripts/live_local.py')
live = importlib.util.module_from_spec(spec)
spec.loader.exec_module(live)


def test_access_token_reused_private_and_symlinks_rejected(tmp_path):
    directory = tmp_path / 'workbench'
    token = live.access_token(directory)
    original = token.read_bytes()
    assert len(original.strip()) == 64
    assert token.stat().st_mode & 0o077 == 0
    assert live.access_token(directory).read_bytes() == original
    token.chmod(0o644)
    with pytest.raises(RuntimeError):
        live.access_token(directory)
    token.unlink()
    token.symlink_to(tmp_path / 'elsewhere')
    with pytest.raises(OSError):
        live.access_token(directory)


def test_cloud_off_by_default_and_api_locked(tmp_path, monkeypatch):
    # Use a tiny static fixture; no build dependency or real provider credentials.
    (tmp_path / 'frontend/dist').mkdir(parents=True)
    (tmp_path / 'frontend/dist/index.html').write_text('synthetic')
    monkeypatch.setattr(live, 'ROOT', tmp_path)
    for name in ['TRACEBACK_PREVIEW', 'TRACEBACK_CLOUD_ENABLED', 'TRACEBACK_TRANSPORT',
                 'TRACEBACK_DB_PATH', 'TRACEBACK_LOCAL_TOKEN_FILE', 'TRACEBACK_STATIC_DIR']:
        monkeypatch.setenv(name, 'unused')
    config = tmp_path / 'providers.env'
    config.write_text('NEBIUS_API_KEY=synthetic-test\nNEBIUS_MODEL=nvidia/test\n')
    config.chmod(0o600)
    directory = tmp_path / 'workbench'
    with TestClient(live.make_app(directory, config)) as client:
        assert client.get('/api/goals').status_code == 401
        token = (directory / 'local-access.key').read_text().strip()
        response = client.get('/api/capabilities', headers={'Authorization': f'Bearer {token}'})
        assert response.status_code == 200
        assert response.json()['cloud_enabled'] is False
