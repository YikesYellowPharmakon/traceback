import importlib.util
import json
import socket
from importlib import metadata
from pathlib import Path
from types import SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('license_inventory_test', ROOT / 'scripts/inventory_licenses.py')
licenses = importlib.util.module_from_spec(spec)
spec.loader.exec_module(licenses)


@pytest.fixture
def workspace(tmp_path, monkeypatch):
    def forbidden(*args, **kwargs):
        pytest.fail('License inventory must not make network requests')
    monkeypatch.setattr(socket.socket, 'connect', forbidden)
    (tmp_path / 'backend').mkdir()
    (tmp_path / 'backend/requirements.lock').write_text('synthetic-python==1.0\n')
    (tmp_path / 'frontend').mkdir()
    lock = {'lockfileVersion': 3, 'packages': {'': {}, 'node_modules/synthetic-js': {'version': '1.0', 'license': 'MIT'}}}
    (tmp_path / 'frontend/package-lock.json').write_text(json.dumps(lock))
    package = tmp_path / 'frontend/node_modules/synthetic-js'
    package.mkdir(parents=True)
    (package / 'package.json').write_text(json.dumps({'name': 'synthetic-js', 'version': '1.0'}))
    (package / 'LICENSE').write_text('Synthetic JavaScript license text\n')
    for name in ('space-mono', 'space-grotesk'):
        font = tmp_path / 'frontend/src/fonts' / name
        font.mkdir(parents=True)
        (font / 'OFL.txt').write_text('Synthetic font license text\n')
    dist_dir = tmp_path / 'synthetic-site-packages'
    dist_dir.mkdir()
    (dist_dir / 'LICENSE').write_text('Synthetic Python license text\n')
    dist = SimpleNamespace(version='1.0', metadata={'License-Expression': 'MIT'}, files=['LICENSE'],
                           locate_file=lambda relative: dist_dir / relative)
    return tmp_path, dist


def test_license_metadata_and_browser_notices_have_separate_scopes(workspace):
    root, dist = workspace
    report, text = licenses.collect(root, lambda name: dist)
    assert report['unknown_license_count'] == 0
    assert report['browser_notices_ready'] is True
    assert report['network_requests'] == 0
    assert all(row['installed_state'] == 'matches_lock' for row in report['packages'])
    assert all(row['notice_files'] for row in report['packages'])
    assert 'Synthetic JavaScript license text' in text and 'Synthetic font license text' in text
    assert 'Synthetic Python license text' not in text
    assert str(root) not in json.dumps(report)


@pytest.mark.parametrize('mode', ['missing', 'mismatch', 'no_declaration'])
def test_python_unknown_does_not_inherit_project_mit(workspace, mode):
    root, dist = workspace
    def get_dist(name):
        if mode == 'missing':
            raise metadata.PackageNotFoundError(name)
        if mode == 'mismatch':
            dist.version = '2.0'
        if mode == 'no_declaration':
            dist.metadata = {}
        return dist
    report, _ = licenses.collect(root, get_dist)
    row = next(row for row in report['packages'] if row['ecosystem'] == 'PyPI')
    assert row['declared_license'] is None
    assert report['unknown_license_count'] == 1


@pytest.mark.parametrize('mode', ['missing_notice', 'wrong_version'])
def test_browser_artifact_is_not_ready_when_runtime_sources_are_incomplete(workspace, mode):
    root, dist = workspace
    package = root / 'frontend/node_modules/synthetic-js'
    if mode == 'missing_notice':
        (package / 'LICENSE').unlink()
    else:
        (package / 'package.json').write_text('{"version":"2.0"}')
    report, _ = licenses.collect(root, lambda name: dist)
    assert report['browser_notices_ready'] is False
    assert report['browser_missing_notices'] == ['npm:synthetic-js@1.0']


def test_notice_symlink_cannot_read_outside_package(workspace):
    root, _ = workspace
    package = root / 'frontend/node_modules/synthetic-js'
    outside = root / 'synthetic-outside.txt'
    outside.write_text('Synthetic outside package')
    (package / 'LICENSE').unlink()
    (package / 'LICENSE').symlink_to(outside)
    assert licenses.notice_files(package, ['LICENSE', '../../synthetic-outside.txt']) == []
