import importlib.util
import os
import stat
from pathlib import Path

import pytest
from app.main import create_app
from app.providers.transport import ProviderConfig, ProviderTransport
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('container_setup', ROOT / 'scripts/init_container.py')
setup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(setup)


def test_secret_setup_never_replaces_existing_material(tmp_path):
    assert setup.initialize(tmp_path) == ['gateway', 'local_access', 'nebius', 'tavily']
    folder = tmp_path / 'data/container'
    gateway = (folder / 'gateway.key').read_bytes()  # Test-created bytes only.
    assert len(gateway) == 64
    assert (folder / 'nebius.key').read_bytes() == b''
    assert stat.S_IMODE(folder.stat().st_mode) == 0o700
    assert stat.S_IMODE((folder / 'gateway.key').stat().st_mode) == 0o444
    assert setup.initialize(tmp_path) == []
    assert (folder / 'gateway.key').read_bytes() == gateway


def test_secret_setup_rejects_symlinks_and_public_directory(tmp_path):
    external = tmp_path / 'external'
    external.mkdir()
    (tmp_path / 'data').symlink_to(external, target_is_directory=True)
    with pytest.raises(RuntimeError, match='symlink'):
        setup.initialize(tmp_path)
    (tmp_path / 'data').unlink()
    (tmp_path / 'data/container').mkdir(parents=True)
    os.chmod(tmp_path / 'data/container', 0o755)
    with pytest.raises(RuntimeError, match='0700'):
        setup.initialize(tmp_path)
    assert list((tmp_path / 'data/container').iterdir()) == []


def test_secret_setup_never_accepts_a_symlink_as_a_mounted_secret(tmp_path):
    folder = tmp_path / 'data/container'
    folder.mkdir(parents=True, mode=0o700)
    target = tmp_path / 'synthetic-existing.txt'
    target.write_text('synthetic do not inspect or change')
    (folder / 'gateway.key').symlink_to(target)
    with pytest.raises(RuntimeError, match='regular file'):
        setup.initialize(tmp_path)
    assert target.read_text() == 'synthetic do not inspect or change'


def test_container_checker_reports_missing_engine_without_starting_anything(monkeypatch):
    spec = importlib.util.spec_from_file_location('container_check', ROOT / 'scripts/check_container_isolation.py')
    checker = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(checker)
    monkeypatch.setattr(checker.shutil, 'which', lambda name: None)

    def unexpected(*args, **kwargs):
        raise AssertionError('Missing Docker must not start an alternate runtime')

    monkeypatch.setattr(checker.subprocess, 'run', unexpected)
    report = checker.verify()
    assert report['status'] == 'unsupported_docker_not_found'
    assert report['passed'] is False
    assert report['cases'] == []


def test_container_static_assets_do_not_expose_database_or_override_api(tmp_path, monkeypatch):
    assets = tmp_path / 'assets'
    assets.mkdir()
    (assets / 'index.html').write_text('<!doctype html><title>Synthetic UI</title>')
    (assets / 'synthetic.js').write_text('/* synthetic build asset */')
    monkeypatch.setenv('TRACEBACK_STATIC_DIR', str(assets))
    with TestClient(create_app(tmp_path / 'case.sqlite', ProviderTransport(ProviderConfig()))) as client:
        assert client.get('/').status_code == 200
        assert client.get('/synthetic.js').status_code == 200
        assert client.get('/api/health').json()['status'] == 'ok'
        assert client.get('/api/missing').status_code == 404
        assert client.get('/case.sqlite').status_code == 404
        assert client.get('/%2e%2e/case.sqlite').status_code == 404
        assert client.get('/?ignore=true').headers['X-Content-Type-Options'] == 'nosniff'
        assert "connect-src 'self'" in client.get('/').headers['Content-Security-Policy']
        assert client.get('/docs').status_code == 404
