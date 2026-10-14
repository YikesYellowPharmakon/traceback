import importlib.util
import os
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('worker_recovery_probe', ROOT / 'scripts/check_worker_recovery.py')
probe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)


def test_unsupported_worker_probe_never_launches_fallback(monkeypatch):
    monkeypatch.setattr(probe.os, 'name', 'unsupported')
    monkeypatch.setattr(probe, 'launch', lambda *args: pytest.fail('Must not launch on an unsupported platform'))
    report = probe.verify()
    assert report['status'] == 'unsupported_platform'
    assert report['passed'] is False
    assert report['cases'] == []


@pytest.mark.skipif(os.name != 'posix', reason='Requires POSIX signals and pipe selection')
def test_actual_killed_workers_recover_without_replaying_started_calls():
    report = probe.verify()
    assert report['passed'] is True, report
    assert report['temporary_database_deleted'] is True
    assert report['real_provider_calls'] == 0
    cases = {case['id']: case for case in report['cases']}
    assert set(cases) == {'before_claim', 'after_claim', 'after_receipt', 'revoked_before_claim', 'concurrent_workers'}
    assert sum(case['termination'] == 'SIGKILL' for case in cases.values()) == 3
    assert cases['after_claim']['plan_outcome'] == 'started'
    assert cases['after_claim']['job_status'] == 'failed'
    assert cases['after_receipt']['job_status'] == 'succeeded'
    assert cases['revoked_before_claim']['synthetic_started_calls'] == 0
