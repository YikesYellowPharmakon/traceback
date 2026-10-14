import json
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from uuid import UUID

import httpx
import pytest
from app.domain.models import DispatchJob
from app.evidence_store import EvidenceStore
from app.main import create_app
from app.privacy.store import OutboundStore
from app.providers.transport import ProviderConfig, ProviderTransport
from app.store import GoalStore
from app.worker.folder import scan_synthetic_folder
from app.worker.queue import JobStore
from fastapi.testclient import TestClient

HEADERS = {'X-Traceback-Client': 'local-ui'}


@pytest.fixture
def setup(tmp_path):
    calls = []

    def respond(request):
        calls.append(request)
        return httpx.Response(200, json={'results': []})

    gateway = ProviderTransport(ProviderConfig('', 'synthetic-key', '', True), httpx.MockTransport(respond))
    path = tmp_path / 'worker.sqlite'
    with TestClient(create_app(path, gateway)) as client:
        goal = client.post('/api/goals', json={'company': 'Example Shop', 'account_ref': 'synthetic',
                          'stop_scope': ['Marketing emails'], 'preserve_scope': ['Receipts'],
                          'allowed_sources': ['manual_import']}, headers=HEADERS).json()
        base = f"/api/goals/{goal['id']}"
        plan = client.post(base + '/outbound', json={'purpose': 'public_company_search', 'public_company': 'Example Shop'}, headers=HEADERS).json()
        client.post(f"{base}/outbound/{plan['id']}/approve", json={
            'payload_sha256': plan['payload_sha256'], 'authorization_version': 1}, headers=HEADERS)
        job = client.post(base + '/jobs', json={'plan_id': plan['id']}, headers=HEADERS).json()
        yield client, base, plan, job, path, gateway, calls


def test_durable_unique_queue_and_concurrent_workers(setup):
    client, base, plan, job, path, gateway, calls = setup
    again = client.post(base + '/jobs', json={'plan_id': plan['id']}, headers=HEADERS).json()
    assert again['id'] == job['id']
    # New store instances simulate separate worker processes sharing SQLite.
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(lambda _: JobStore(path).run_once(OutboundStore(path), gateway), range(4)))
    assert len(calls) == 1
    assert sum(result is not None for result in results) == 1
    assert client.get(f"{base}/jobs/{job['id']}").json()['status'] == 'succeeded'


def test_revoke_while_queued_cancels_without_network(setup):
    client, base, _, job, path, gateway, calls = setup
    client.post(base + '/outbound/revoke-all', headers=HEADERS)
    result = JobStore(path).run_once(OutboundStore(path), gateway)
    assert result.status == 'cancelled'
    assert calls == []


def expire_job(path, job):
    stale = DispatchJob.model_validate(job)
    stale.status, stale.attempts = 'running', 1
    stale.lease_until = datetime.now(UTC) - timedelta(seconds=1)
    with sqlite3.connect(path) as conn:
        conn.execute('UPDATE dispatch_jobs SET body=? WHERE id=?', (stale.model_dump_json(), str(stale.id)))


def test_restart_recovers_before_dispatch_but_not_uncertain_after_dispatch(setup):
    client, base, plan, job, path, gateway, calls = setup
    expire_job(path, job)
    assert JobStore(path).run_once(OutboundStore(path), gateway).status == 'succeeded'
    assert len(calls) == 1
    expire_job(path, job)
    # Model a crash after dispatch starts but before its result is durably recorded.
    with sqlite3.connect(path) as conn:
        body = json.loads(conn.execute('SELECT body FROM outbound_plans').fetchone()[0])
        body['outcome'] = 'started'
        body['completed_at'] = None
        conn.execute('UPDATE outbound_plans SET body=?, result=NULL', (json.dumps(body),))
    assert JobStore(path).run_once(OutboundStore(path), gateway) is None
    recovered = client.get(f"{base}/jobs/{job['id']}").json()
    assert recovered['status'] == 'failed'
    assert recovered['error_code'] == 'dispatch_uncertain_or_failed'
    assert len(calls) == 1


def test_successful_dispatch_is_recovered_without_resending(setup):
    client, base, plan, job, path, gateway, calls = setup
    assert client.post(f"{base}/outbound/{plan['id']}/execute", headers=HEADERS).status_code == 200
    expire_job(path, job)
    assert JobStore(path).run_once(OutboundStore(path), gateway) is None
    assert client.get(f"{base}/jobs/{job['id']}").json()['status'] == 'succeeded'
    assert len(calls) == 1


def test_scanner_skips_symlinks_and_reimports_without_new_actions(setup, tmp_path):
    client, base, _, _, path, _, calls = setup
    folder = tmp_path / 'synthetic'
    folder.mkdir()
    (folder / 'one.txt').write_text('Synthetic marketing confirmation.')
    (folder / 'bad.eml').write_text('Not an email')
    (folder / 'ignored.zip').write_bytes(b'not a zip')
    (folder / 'link.txt').symlink_to(folder / 'one.txt')
    gid = UUID(base.split('/')[-1])
    goals, evidence = GoalStore(path), EvidenceStore(path)
    assert scan_synthetic_folder(folder, gid, goals, evidence) == {'imported': 1, 'duplicates': 0, 'rejected': 2}
    assert scan_synthetic_folder(folder, gid, goals, evidence) == {'imported': 0, 'duplicates': 1, 'rejected': 2}
    assert len(client.get(base + '/evidence').json()) == 1
    assert calls == []


def test_real_worker_process_recovers_completed_dispatch_without_credentials(setup):
    import subprocess
    import sys
    from pathlib import Path

    client, base, plan, job, path, _, calls = setup
    client.post(f"{base}/outbound/{plan['id']}/execute", headers=HEADERS)
    expire_job(path, job)
    backend = Path(__file__).resolve().parents[1]
    result = subprocess.run([sys.executable, '-m', 'app.worker', '--once'],
                            cwd=backend, env={'PYTHONPATH': str(backend), 'TRACEBACK_DB_PATH': str(path),
                                              'TRACEBACK_CLOUD_ENABLED': '0'},
                            capture_output=True, timeout=10)
    assert result.returncode == 0
    assert client.get(f"{base}/jobs/{job['id']}").json()['status'] == 'succeeded'
    assert len(calls) == 1


def test_queued_job_adopts_success_from_direct_execute_without_another_call(setup):
    client, base, plan, job, path, gateway, calls = setup
    assert client.post(f"{base}/outbound/{plan['id']}/execute", headers=HEADERS).json()['plan']['outcome'] == 'succeeded'
    finished = JobStore(path).run_once(OutboundStore(path), gateway)
    assert finished.status == 'succeeded'
    assert finished.error_code is None
    assert len(calls) == 1
