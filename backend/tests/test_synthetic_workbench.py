import importlib.util
import json
from pathlib import Path

import pytest
from app.main import create_app
from app.providers.transport import ProviderConfig, ProviderTransport
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('synthetic_workbench_test', ROOT / 'scripts/synthetic_workbench.py')
workbench = importlib.util.module_from_spec(spec)
spec.loader.exec_module(workbench)


def test_workbench_refuses_existing_directory_without_reading_or_writing(tmp_path):
    existing = tmp_path / 'existing'
    existing.mkdir()
    marker = existing / 'synthetic.sqlite'
    marker.write_bytes(b'Synthetic sentinel; must not be opened as a database')
    with pytest.raises(FileExistsError):
        workbench.seed(existing)
    assert marker.read_bytes() == b'Synthetic sentinel; must not be opened as a database'


def test_seeded_checks_and_drafts_survive_reopen_with_cloud_disabled(tmp_path, monkeypatch):
    monkeypatch.setenv('TRACEBACK_TRANSPORT', 'egress')
    monkeypatch.setenv('TRACEBACK_LOCAL_TOKEN_FILE', str(tmp_path / 'must-not-read.key'))
    folder = tmp_path / 'workbench'
    manifest = workbench.seed(folder)
    assert manifest['network_attempts'] == 0
    assert manifest['real_provider_calls'] == 0
    assert manifest['fixed_response_calls'] == 4
    assert json.loads((folder / 'manifest.json').read_text()) == manifest
    monkeypatch.delenv('TRACEBACK_LOCAL_TOKEN_FILE')
    rows = {row['scenario']: row for row in manifest['scenarios']}
    expected = {'conflict': 'possible_conflict', 'service': 'no_conflict_observed', 'unknown': 'cannot_check'}
    with TestClient(create_app(Path(manifest['database']), ProviderTransport(ProviderConfig()))) as client:
        assert client.get('/api/capabilities').json()['cloud_enabled'] is False
        assert len(client.get('/api/goals').json()) == 4
        for scenario, status in expected.items():
            row = rows[scenario]
            base = f"/api/goals/{row['goal_id']}"
            check = client.get(base + '/checks/' + row['check_id']).json()
            assert check['status'] == status
            assert check['model_id'] == 'nvidia/synthetic-test'
            assert client.get(base + '/checks/' + row['unconfirmed_check_id']).json()['status'] == 'cannot_check'
            assert client.get(base + '/jobs/' + row['job_id']).json()['status'] == 'succeeded'
            assert client.get(base + '/evidence/' + row['evidence_ids'][0] + '/original').text == workbench.PROMISE
        conflict = rows['conflict']
        base = f"/api/goals/{conflict['goal_id']}"
        assert client.get(base + '/jobs/' + conflict['revoked_job_id']).json()['status'] == 'cancelled'
        for item in conflict['drafts']:
            route = base + '/drafts/' + item['id']
            draft = client.get(route).json()
            expected_state = 'draft' if item['scenario'] == 'unknown_recipient' else item['scenario']
            assert draft['status'] == expected_state
            if item['scenario'] == 'unknown_recipient':
                rejected = client.post(route + '/approve', json={'version': draft['version'],
                                                                'content_sha256': draft['content_sha256']}, headers=workbench.HEADERS)
                assert rejected.status_code == 409
                assert rejected.json()['detail'] == 'verified_contact_required'
            if item['scenario'] == 'approved':
                exported = client.post(route + '/export', headers=workbench.HEADERS)
                assert exported.text == draft['body']
                assert client.get(route).json()['status'] == 'exported'
        empty_base = f"/api/goals/{rows['empty']['goal_id']}"
        assert client.get(empty_base + '/checks').json() == []
        assert client.get(empty_base + '/drafts').json() == []
        assert client.get(empty_base + '/checks/' + conflict['check_id']).status_code == 404
        assert client.get(empty_base + '/drafts/' + conflict['drafts'][0]['id']).status_code == 404
