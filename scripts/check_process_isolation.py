"""macOS-only OS network-denial experiment for the synthetic offline workflow.

Not a product launcher, filesystem sandbox, provider allowlist or container test.
No socket monkeypatches. Unsupported platforms never fall back to unsandboxed work.
"""

import argparse
import errno
import hashlib
import json
import platform
import socket
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
PROFILE = ROOT / 'scripts/isolation/offline-macos.sb'
SANDBOX = Path('/usr/bin/sandbox-exec')
MARKER = b'traceback-synthetic-isolation-probe'
DENIED = {errno.EACCES, errno.EPERM}


def permission_denied(result):
    code = result.get('errno')
    return result.get('status') == 'os_error' and type(code) is int and code in DENIED


def probe(protocol, host, port):
    family = socket.AF_INET6 if ':' in host else socket.AF_INET
    try:
        with socket.socket(family, socket.SOCK_STREAM if protocol == 'tcp' else socket.SOCK_DGRAM) as connection:
            connection.settimeout(1)
            if protocol == 'tcp':
                connection.connect((host, port))
                connection.sendall(MARKER)
            else:
                connection.sendto(MARKER, (host, port))
        return {'status': 'sent'}
    except OSError as problem:
        return {'status': 'os_error', 'errno': problem.errno, 'error_type': type(problem).__name__}


def run_json(command, environment, timeout=5):
    try:
        result = subprocess.run(command, cwd=ROOT, env=environment, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        return {'status': 'process_timeout'}
    except OSError:
        return {'status': 'process_launch_failed'}
    if result.returncode != 0:
        return {'status': 'process_failed', 'returncode': result.returncode}
    try:
        parsed = json.loads(result.stdout)
        return parsed if isinstance(parsed, dict) else {'status': 'invalid_process_result'}
    except (ValueError, TypeError):
        return {'status': 'invalid_process_result'}


def probe_command(protocol, host, port, descendant=False):
    return [sys.executable, str(Path(__file__).resolve()), '--probe', protocol, host, str(port),
            *(['--descendant'] if descendant else [])]


def sandboxed(command):
    return [str(SANDBOX), '-f', str(PROFILE), *command]


def local_case(protocol, host, environment, descendant=False):
    identifier = f'{protocol}_{"ipv6" if ":" in host else "ipv4"}' + ('_descendant' if descendant else '')
    row = {'id': identifier, 'passed': False}
    family = socket.AF_INET6 if ':' in host else socket.AF_INET
    try:
        with socket.socket(family, socket.SOCK_STREAM if protocol == 'tcp' else socket.SOCK_DGRAM) as listener:
            listener.bind((host, 0))
            listener.settimeout(1)
            if protocol == 'tcp':
                listener.listen(2)
            command = probe_command(protocol, host, listener.getsockname()[1], descendant)
            control = run_json(command, environment)
            received = False
            if control.get('status') == 'sent':
                if protocol == 'tcp':
                    with listener.accept()[0] as incoming:
                        incoming.settimeout(1)
                        payload = bytearray()
                        while len(payload) < len(MARKER):
                            chunk = incoming.recv(len(MARKER) - len(payload))
                            if not chunk:
                                break
                            payload.extend(chunk)
                        received = payload == MARKER
                else:
                    received = listener.recvfrom(1024)[0] == MARKER
            restricted = run_json(sandboxed(command), environment)
            row.update(control=control, control_marker_received=received, restricted=restricted)
            row['passed'] = control.get('status') == 'sent' and received and permission_denied(restricted)
    except OSError as problem:
        row.update(error='local_control_failed', errno=problem.errno)
    return row


def verify():
    report = {
        'schema_version': 1, 'generated_at': datetime.now(UTC).isoformat(),
        'mode': 'macos_offline_network_experiment',
        'platform': {'system': platform.system(), 'macos': platform.mac_ver()[0],
                     'architecture': platform.machine(), 'python': platform.python_version()},
        'profile_sha256': hashlib.sha256(PROFILE.read_bytes()).hexdigest(),
        'runner_sha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        'passed': False, 'full_t10_verified': False, 'cases': [],
        'limitations': [
            'Only these launched processes use the policy; ordinary API/UI/worker launches are unchanged.',
            'sandbox-exec is deprecated; this experiment is not a supported production delivery.',
            'The policy permits filesystem access and does not separate the raw database from an egress service.',
            'No cloud allowlist, DNS/IPC bypass audit, Linux containers or real provider call was tested.',
            'A reserved external address is probed; live Internet reachability is not measured.',
        ],
    }
    if sys.platform != 'darwin' or not SANDBOX.is_file():
        return report | {'status': 'unsupported_no_fallback'}
    with TemporaryDirectory(prefix='traceback-isolation-') as folder:
        # Explicit environment: do not inherit provider credentials, proxies or user Python hooks.
        environment = {'PATH': '/usr/bin:/bin:/usr/sbin:/sbin', 'TMPDIR': folder,
                       'PYTHONDONTWRITEBYTECODE': '1', 'PYTHONUTF8': '1',
                       'TRACEBACK_CLOUD_ENABLED': '0', 'TRACEBACK_PREVIEW': '0'}
        cases = [local_case(protocol, host, environment)
                 for protocol in ('tcp', 'udp') for host in ('127.0.0.1', '::1')]
        cases.append(local_case('tcp', '127.0.0.1', environment, descendant=True))
        # RFC 5737 TEST-NET-1: synthetic marker only, never a provider/real-user destination.
        external = run_json(sandboxed(probe_command('tcp', '192.0.2.1', 443)), environment)
        cases.append({'id': 'reserved_external_tcp', 'restricted': external, 'passed': permission_denied(external)})
        walkthrough = run_json(sandboxed([sys.executable, str(ROOT / 'scripts/offline_walkthrough.py')]), environment, 30)
        expected = {'mode': 'offline_synthetic_provider_stub', 'real_cloud_calls': 0,
                    'mock_dispatches': 2, 'without_user_assumptions': 'cannot_check',
                    'with_user_assumptions': 'possible_conflict', 'worker': 'succeeded',
                    'draft': 'exported_not_sent', 'revoked_job': 'cancelled', 'model_quality_evaluated': False,
                    'database': 'temporary_deleted_on_exit'}
        cases.append({'id': 'offline_workflow_under_os_policy', 'actual': walkthrough, 'passed': walkthrough == expected})
        report['cases'] = cases
        report['passed'] = all(case['passed'] for case in cases)
        report['status'] = 'passed' if report['passed'] else 'failed'
        report['checks'] = {'numerator': sum(case['passed'] for case in cases), 'denominator': len(cases)}
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path)
    parser.add_argument('--probe', nargs=3, metavar=('PROTOCOL', 'HOST', 'PORT'), help=argparse.SUPPRESS)
    parser.add_argument('--descendant', action='store_true', help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.probe:
        protocol, host, port = args.probe
        if protocol not in {'tcp', 'udp'} or host not in {'127.0.0.1', '::1', '192.0.2.1'}:
            parser.error('Only fixed synthetic probe destinations are supported')
        if args.descendant:
            # New executable, still inheriting the parent's OS policy; no fresh sandbox invocation.
            command = probe_command(protocol, host, int(port))
            result = run_json(command, None)
        else:
            result = probe(protocol, host, int(port))
        print(json.dumps(result))
        return
    report = verify()
    encoded = json.dumps(report, indent=2) + '\n'
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(encoded)
    print(encoded, end='')
    raise SystemExit(0 if report['passed'] else 2 if report['status'] == 'unsupported_no_fallback' else 1)


if __name__ == '__main__':
    main()
