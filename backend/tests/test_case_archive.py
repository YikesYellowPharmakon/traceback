import hashlib
import importlib.util
import io
import json
import sqlite3
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Event
from uuid import uuid4

import pytest
from app.domain.models import CaseArchiveManifest
from app.main import create_app
from app.privacy import archive as archive_module
from app.providers.transport import ProviderConfig, ProviderTransport
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('archive_workbench', ROOT / 'scripts/synthetic_workbench.py')
workbench = importlib.util.module_from_spec(spec)
spec.loader.exec_module(workbench)
HEADERS = {'X-Traceback-Client': 'local-ui'}


@pytest.fixture
def setup(tmp_path):
    manifest = workbench.seed(tmp_path / 'archive-synthetic')
    rows = {row['scenario']: row for row in manifest['scenarios']}
    database = Path(manifest['database'])
    with TestClient(create_app(database, ProviderTransport(ProviderConfig()))) as client:
        yield client, rows, database


def test_archive_contains_only_selected_case_with_exact_bytes_and_hashes(setup):
    client, rows, _ = setup
    goal = rows['conflict']['goal_id']
    base = f'/api/goals/{goal}'
    before = {name: client.get(base + '/' + name).json() for name in ('outbound', 'outbound/audit', 'jobs', 'drafts', 'checks')}
    response = client.post(base + '/archive', headers=HEADERS)
    assert response.status_code == 200
    assert response.headers['content-type'] == 'application/zip'
    assert response.headers['content-disposition'] == f'attachment; filename="traceback-case-{goal}.zip"'
    assert response.headers['content-security-policy'] == "sandbox; default-src 'none'"
    assert response.headers['cache-control'] == 'no-store'
    with zipfile.ZipFile(io.BytesIO(response.content)) as zipped:
        manifest = CaseArchiveManifest.model_validate_json(zipped.read('manifest.json'))
        assert str(manifest.goal_id) == goal
        assert manifest.encrypted is False
        assert manifest.record_counts['goals'] == 1
        assert manifest.record_counts['drafts'] == 4
        assert manifest.record_counts['analysis_checks'] == 2
        assert manifest.record_counts['evidence'] == 2
        assert set(zipped.namelist()) == {'manifest.json', *(member.path for member in manifest.members)}
        for member in manifest.members:
            data = zipped.read(member.path)
            assert len(data) == member.bytes
            assert hashlib.sha256(data).hexdigest() == member.sha256
            assert '..' not in member.path and not member.path.startswith('/')
        metadata = json.loads(zipped.read('metadata.json'))
        for evidence in metadata['evidence']:
            original = client.get(base + '/evidence/' + evidence['record']['id'] + '/original').content
            assert zipped.read(evidence['original_member']) == original
        assert metadata['goal']['id'] == goal
        assert {draft['status'] for draft in metadata['drafts']} == {'draft', 'approved', 'exported'}
        assert {job['status'] for job in metadata['dispatch_jobs']} == {'succeeded', 'cancelled'}
        encoded = zipped.read('metadata.json').decode()
        for name in ('service', 'unknown', 'empty'):
            assert rows[name]['goal_id'] not in encoded
        assert 'synthetic-not-a-key' not in encoded
    after = {name: client.get(base + '/' + name).json() for name in before}
    assert after == before  # Export does not dispatch, approve, revoke or change draft/job state.


def test_empty_case_and_unknown_case_are_distinct(setup):
    client, rows, _ = setup
    response = client.post(f"/api/goals/{rows['empty']['goal_id']}/archive", headers=HEADERS)
    assert response.status_code == 200
    with zipfile.ZipFile(io.BytesIO(response.content)) as zipped:
        metadata = json.loads(zipped.read('metadata.json'))
        assert all(not value for name, value in metadata.items() if name != 'goal')
    assert client.post(f'/api/goals/{uuid4()}/archive', headers=HEADERS).status_code == 404


@pytest.mark.parametrize('limit', ['MAX_ARCHIVE_BYTES', 'MAX_ARCHIVE_RECORDS'])
def test_over_limit_archive_returns_error_without_partial_download(setup, monkeypatch, limit):
    client, rows, _ = setup
    monkeypatch.setattr(archive_module, limit, 1)
    response = client.post(f"/api/goals/{rows['conflict']['goal_id']}/archive", headers=HEADERS)
    assert response.status_code == 413
    assert response.json()['detail'] == 'case_archive_too_large'
    assert 'content-disposition' not in response.headers


def test_archive_does_not_use_stored_filename_or_invalid_source_as_member_path(setup):
    client, rows, database = setup
    row = rows['conflict']
    with sqlite3.connect(database) as connection:
        connection.execute('UPDATE evidence SET source=? WHERE id=?', ('../../synthetic.txt', row['evidence_ids'][0]))
    response = client.post(f"/api/goals/{row['goal_id']}/archive", headers=HEADERS)
    assert response.status_code == 409
    assert response.json()['detail'] == 'case_archive_invalid_record'


def test_archive_respects_local_auth_and_public_preview(setup, tmp_path, monkeypatch):
    client, rows, database = setup
    route = f"/api/goals/{rows['conflict']['goal_id']}/archive"
    assert client.post(route).status_code == 403
    token = tmp_path / 'synthetic-access.key'
    token.write_text('a1' * 32)
    monkeypatch.setenv('TRACEBACK_LOCAL_TOKEN_FILE', str(token))
    with TestClient(create_app(database, ProviderTransport(ProviderConfig()))) as protected:
        assert protected.post(route, headers=HEADERS).status_code == 401
        assert protected.post(route, headers=HEADERS | {'Authorization': 'Bearer ' + 'a1' * 32}).status_code == 200
    monkeypatch.delenv('TRACEBACK_LOCAL_TOKEN_FILE')
    monkeypatch.setenv('TRACEBACK_PREVIEW', '1')
    before = database.read_bytes()
    with TestClient(create_app(database), base_url='https://demo.vercel.app') as public:
        assert public.post(route, headers=HEADERS).status_code == 403
    assert database.read_bytes() == before


def test_archive_uses_one_snapshot_while_another_connection_commits(setup, monkeypatch):
    client, rows, database = setup
    row = rows['conflict']
    original_connect = sqlite3.connect
    with original_connect(database) as connection:
        connection.execute('PRAGMA journal_mode=WAL')
        old_goal = json.loads(connection.execute('SELECT body FROM goals WHERE id=?', (row['goal_id'],)).fetchone()[0])
        old_draft = json.loads(connection.execute('SELECT body FROM drafts WHERE id=?', (row['drafts'][0]['id'],)).fetchone()[0])
    read_started, writer_committed = Event(), Event()

    class PausedReader(sqlite3.Connection):
        def execute(self, sql, parameters=()):
            cursor = super().execute(sql, parameters)
            if sql == 'SELECT body FROM goals WHERE id=?':
                read_started.set()
                assert writer_committed.wait(5)
            return cursor

    monkeypatch.setattr(archive_module.sqlite3, 'connect', lambda *args, **kwargs: original_connect(*args, factory=PausedReader, **kwargs))
    with ThreadPoolExecutor() as pool:
        export = pool.submit(client.post, f"/api/goals/{row['goal_id']}/archive", headers=HEADERS)
        assert read_started.wait(5)
        try:
            with original_connect(database) as connection:
                connection.execute('UPDATE goals SET body=? WHERE id=?',
                                   (json.dumps(old_goal | {'company': 'Synthetic changed during export'}), row['goal_id']))
                connection.execute('UPDATE drafts SET body=? WHERE id=?',
                                   (json.dumps(old_draft | {'body': 'Synthetic changed draft'}), old_draft['id']))
        finally:
            writer_committed.set()
        response = export.result(timeout=5)
    assert response.status_code == 200
    with zipfile.ZipFile(io.BytesIO(response.content)) as zipped:
        metadata = json.loads(zipped.read('metadata.json'))
        assert metadata['goal'] == old_goal
        assert next(draft for draft in metadata['drafts'] if draft['id'] == old_draft['id']) == old_draft
    with original_connect(database) as connection:
        assert 'Synthetic changed during export' in connection.execute('SELECT body FROM goals WHERE id=?', (row['goal_id'],)).fetchone()[0]
