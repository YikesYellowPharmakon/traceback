"""Kill only owned synthetic worker processes; verify durable recovery without network."""

import argparse
import hashlib
import json
import os
import selectors
import signal
import socket
import sqlite3
import subprocess
import sys
import tempfile
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'backend'))

from app.domain.models import GoalCreate, PlanCreate, PlanDecision  # noqa: E402
from app.evidence_store import EvidenceStore  # noqa: E402
from app.privacy.plans import build_plan  # noqa: E402
from app.privacy.store import OutboundStore  # noqa: E402
from app.providers.transport import ProviderConfig, ProviderTransport  # noqa: E402
from app.store import GoalStore  # noqa: E402
from app.worker.queue import JobStore  # noqa: E402


class ProbeFailure(Exception):
    pass


def prepare(folder):
    folder.mkdir()
    (folder / 'synthetic-probe-marker').write_text('owned temporary synthetic worker probe')
    database = folder / 'synthetic.sqlite'
    goals, evidence, plans, jobs = GoalStore(database), EvidenceStore(database), OutboundStore(database), JobStore(database)
    for store in (goals, evidence, plans, jobs):
        store.initialize()
    goal = goals.create(GoalCreate(company='Synthetic Recovery Shop', account_ref='synthetic',
                                 stop_scope=['Marketing emails'], preserve_scope=['Account access'], allowed_sources=[]))
    plan = plans.create(build_plan(goal, PlanCreate(purpose='public_company_search', public_company=goal.company), evidence, ''))
    plans.decide(goal.id, plan.id, PlanDecision(payload_sha256=plan.payload_sha256,
                                              authorization_version=plan.authorization_version), 'approve')
    job = jobs.enqueue(goal.id, plan.id, plans)
    return goal, plan, job


def child(folder, phase):
    if (folder / 'synthetic-probe-marker').read_text() != 'owned temporary synthetic worker probe':
        raise ProbeFailure('not_synthetic_probe')

    def checkpoint():
        print('synthetic_checkpoint_ready', flush=True)
        if sys.stdin.readline() != 'continue\n':
            raise ProbeFailure('unexpected_checkpoint_input')

    class SyntheticGateway(ProviderTransport):
        def send(self, provider, endpoint, payload_json, *, dispatch_id=None):
            # A durable count models a started provider call; no network or actual provider.
            with (folder / 'calls.txt').open('ab', buffering=0) as output:
                output.write(b'synthetic_call\n')
                os.fsync(output.fileno())
            if phase == 'after_claim':
                checkpoint()
            return {'results': [], 'usage': {}}

    original_dispatch = OutboundStore.dispatch
    original_save = JobStore._save

    def dispatch(store, *args, **kwargs):
        if phase == 'before_claim':
            checkpoint()
        return original_dispatch(store, *args, **kwargs)

    def save(store, connection, job):
        if phase == 'after_receipt' and job.status == 'succeeded':
            checkpoint()
        return original_save(store, connection, job)

    def no_network(*args, **kwargs):
        raise ProbeFailure('unexpected_network_attempt')

    from app.worker import __main__ as worker
    sys.argv = ['synthetic-worker', '--once']
    with patch.object(worker, 'make_gateway', return_value=SyntheticGateway(ProviderConfig(tavily_key='synthetic', enabled=True))), \
            patch.object(OutboundStore, 'dispatch', dispatch), patch.object(JobStore, '_save', save), \
            patch.object(socket.socket, 'connect', no_network), patch.object(socket.socket, 'connect_ex', no_network), \
            patch.object(socket, 'getaddrinfo', no_network):
        worker.main()


def launch(folder, phase='normal'):
    return subprocess.Popen([sys.executable, str(Path(__file__).resolve()), '--synthetic-child', str(folder), '--phase', phase],
                            cwd=ROOT, env={'PATH': os.environ.get('PATH', ''), 'PYTHONPATH': str(ROOT / 'backend'),
                                           'TRACEBACK_DB_PATH': str(folder / 'synthetic.sqlite'),
                                           'TRACEBACK_CLOUD_ENABLED': '0', 'PYTHONDONTWRITEBYTECODE': '1'},
                            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)


def wait_checkpoint(process):
    with selectors.DefaultSelector() as selector:
        selector.register(process.stdout, selectors.EVENT_READ)
        if not selector.select(10) or process.stdout.readline() != b'synthetic_checkpoint_ready\n':
            raise ProbeFailure('worker_checkpoint_missing')


def finish(process):
    try:
        process.communicate(timeout=10)
    except subprocess.TimeoutExpired:
        raise ProbeFailure('worker_timeout') from None
    if process.returncode != 0:
        raise ProbeFailure('worker_failed')


def cleanup(process):
    if process.poll() is None:
        process.kill()
    process.communicate(timeout=5)


def expire_lease(database, job_id):
    # Controlled test time advance, not a claim about elapsed production lease duration.
    with sqlite3.connect(database) as connection:
        saved = json.loads(connection.execute('SELECT body FROM dispatch_jobs WHERE id=?', (str(job_id),)).fetchone()[0])
        if saved['status'] != 'running':
            raise ProbeFailure('job_not_running_at_checkpoint')
        saved['lease_until'] = (datetime.now(UTC) - timedelta(seconds=1)).isoformat()
        connection.execute('UPDATE dispatch_jobs SET body=? WHERE id=?', (json.dumps(saved), str(job_id)))


def verify():
    report = {'generated_at': datetime.now(UTC).isoformat(), 'mode': 'synthetic_worker_process_crash_probe',
              'script_sha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
              'passed': False, 'real_provider_calls': 0, 'cases': [], 'lease_wait_simulated': True,
              'limitations': ['Fixed in-process provider, not a live cloud/network timeout test.',
                              'Lease expiry is advanced in the owned temporary database; real 90-second wait is not measured.',
                              'No machine power-loss, disk-failure or operating-system network-isolation claim.']}
    if os.name != 'posix':
        return report | {'status': 'unsupported_platform'}
    with tempfile.TemporaryDirectory(prefix='traceback-worker-recovery-') as temporary:
        for phase in ('before_claim', 'after_claim', 'after_receipt', 'revoked_before_claim', 'concurrent_workers'):
            processes = []
            try:
                folder = Path(temporary) / phase
                goal, plan, job = prepare(folder)
                database = folder / 'synthetic.sqlite'
                if phase == 'concurrent_workers':
                    for _ in range(2):
                        processes.append(launch(folder))
                    for process in processes:
                        finish(process)
                else:
                    process = launch(folder, 'before_claim' if phase == 'revoked_before_claim' else phase)
                    processes.append(process)
                    wait_checkpoint(process)
                    if phase == 'revoked_before_claim':
                        OutboundStore(database).revoke_all(goal.id)
                        process.stdin.write(b'continue\n')
                        process.stdin.flush()
                        finish(process)
                    else:
                        process.kill()
                        process.communicate(timeout=5)
                        if process.returncode != -signal.SIGKILL:
                            raise ProbeFailure('expected_sigkill_not_observed')
                        expire_lease(database, job.id)
                        recovered = launch(folder)
                        processes.append(recovered)
                        finish(recovered)
                # Another fresh process must also leave terminal work alone.
                again = launch(folder)
                processes.append(again)
                finish(again)
                actual_job = JobStore(database).get(goal.id, job.id)
                actual_plan = OutboundStore(database).get(goal.id, plan.id).plan
                calls = len((folder / 'calls.txt').read_bytes().splitlines()) if (folder / 'calls.txt').exists() else 0
                expected = {'after_claim': 'failed', 'revoked_before_claim': 'cancelled'}.get(phase, 'succeeded')
                expected_calls = 0 if phase == 'revoked_before_claim' else 1
                passed = actual_job.status == expected and calls == expected_calls and actual_job.lease_until is None
                if phase == 'after_claim':
                    passed = passed and actual_job.error_code == 'dispatch_uncertain_or_failed' and actual_plan.outcome == 'started'
                report['cases'].append({'id': phase, 'passed': passed, 'job_status': actual_job.status,
                                        'job_error_code': actual_job.error_code, 'plan_outcome': actual_plan.outcome,
                                        'synthetic_started_calls': calls, 'expected_started_calls': expected_calls,
                                        'termination': 'SIGKILL' if phase in {'before_claim', 'after_claim', 'after_receipt'} else 'normal',
                                        'owned_processes': len(processes)})
            except (ProbeFailure, OSError, ValueError, subprocess.SubprocessError) as error:
                report['cases'].append({'id': phase, 'passed': False,
                                        'error_code': str(error) if isinstance(error, ProbeFailure) else type(error).__name__})
            finally:
                for process in processes:
                    cleanup(process)
    report.update(passed=all(case['passed'] for case in report['cases']), temporary_database_deleted=True)
    report['status'] = 'passed' if report['passed'] else 'failed'
    return report


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path)
    parser.add_argument('--synthetic-child', type=Path, help=argparse.SUPPRESS)
    parser.add_argument('--phase', choices=['normal', 'before_claim', 'after_claim', 'after_receipt'], default='normal', help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.synthetic_child:
        child(args.synthetic_child, args.phase)
    else:
        report = verify()
        encoded = json.dumps(report, indent=2) + '\n'
        if args.output:
            args.output.parent.mkdir(parents=True, exist_ok=True)
            args.output.write_text(encoded)
        print(encoded, end='')
        raise SystemExit(0 if report['passed'] else 2 if report['status'].startswith('unsupported') else 1)
