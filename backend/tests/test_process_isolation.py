import errno
import importlib.util
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('process_isolation', ROOT / 'scripts/check_process_isolation.py')
isolation = importlib.util.module_from_spec(spec)
spec.loader.exec_module(isolation)


def test_only_os_permission_denial_counts_as_network_blocking():
    assert isolation.permission_denied({'status': 'os_error', 'errno': errno.EPERM})
    assert isolation.permission_denied({'status': 'os_error', 'errno': errno.EACCES})
    for result in (
        {'status': 'os_error', 'errno': errno.ECONNREFUSED},
        {'status': 'os_error', 'errno': errno.ETIMEDOUT},
        {'status': 'os_error', 'errno': None},
        {'status': 'os_error', 'errno': True},
        {'status': 'process_timeout'},
        {'status': 'process_failed', 'returncode': 1},
        {'status': 'sent'},
    ):
        assert isolation.permission_denied(result) is False


def test_unsupported_platform_does_not_run_an_unsandboxed_fallback(monkeypatch):
    monkeypatch.setattr(isolation.sys, 'platform', 'unsupported-test-platform')

    def unexpected_process(*args, **kwargs):
        raise AssertionError('Unsupported platforms must not launch a probe or workflow')

    monkeypatch.setattr(isolation.subprocess, 'run', unexpected_process)
    report = isolation.verify()
    assert report['status'] == 'unsupported_no_fallback'
    assert report['passed'] is False
    assert report['cases'] == []
    assert report['full_t10_verified'] is False


@pytest.mark.skipif(sys.platform != 'darwin' or not isolation.SANDBOX.is_file(), reason='Requires macOS sandbox-exec')
def test_os_policy_denies_real_socket_probes_and_preserves_offline_workflow():
    report = isolation.verify()
    assert report['passed'] is True, report
    assert report['checks'] == {'numerator': 7, 'denominator': 7}
    assert report['full_t10_verified'] is False
