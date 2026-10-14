"""Build an isolated synthetic Compose project and measure its network boundaries.

Requires Docker Engine and Compose >= 2.24.4. Never uses the normal project's data,
provider secrets, published ports or cloud settings. Cleans up only its own project.
"""

import argparse
import json
import os
import secrets
import shutil
import subprocess
import tempfile
import uuid
from datetime import UTC, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class ProbeFailure(Exception):
    pass


def run(command, environment, timeout=60):
    try:
        result = subprocess.run(command, cwd=ROOT, env=environment, capture_output=True, text=True, timeout=timeout)
    except (OSError, subprocess.TimeoutExpired):
        raise ProbeFailure('command_unavailable_or_timed_out') from None
    if result.returncode:
        raise ProbeFailure('command_failed')
    return result.stdout


def verify():
    report = {'generated_at': datetime.now(UTC).isoformat(), 'mode': 'isolated_synthetic_compose_probe',
              'passed': False, 'full_t10_verified': False, 'real_provider_calls': 0, 'cases': [],
              'limitations': ['Does not test successful live provider dispatch, DNS/IPC covert channels or all bypasses.']}
    docker = shutil.which('docker')
    if not docker:
        return report | {'status': 'unsupported_docker_not_found'}
    # Keep Docker connection settings for the selected engine, but explicitly blank product provider settings.
    environment = dict(os.environ)
    environment.update(TRACEBACK_CLOUD_ENABLED='0', NEBIUS_MODEL='', NEBIUS_API_KEY='', TAVILY_API_KEY='')
    try:
        run([docker, 'info', '--format', '{{.ServerVersion}}'], environment, 15)
        run([docker, 'compose', 'version', '--short'], environment, 15)
    except ProbeFailure:
        return report | {'status': 'unsupported_engine_or_compose_unavailable'}
    project = 'traceback-check-' + uuid.uuid4().hex[:12]
    with tempfile.TemporaryDirectory(prefix='traceback-container-check-') as folder_name:
        folder = Path(folder_name)
        for name in ('gateway', 'local_access', 'nebius', 'tavily'):
            path = folder / (name + '.key')
            path.write_bytes(secrets.token_hex(32).encode() if name in {'gateway', 'local_access'} else b'')
            path.chmod(0o444)  # Temp directory is private; unprivileged containers can read file-backed secrets.
        override = folder / 'override.yaml'
        # !reset requires Compose 2.24.4+. Incompatible versions fail closed, never reuse normal ports.
        override.write_text('services:\n  app:\n    ports: !reset []\nsecrets:\n' + ''.join(
            f'  {name}:\n    file: {json.dumps(str(folder / (name + ".key")))}\n'
            for name in ('gateway', 'local_access', 'nebius', 'tavily')))
        base = [docker, 'compose', '--env-file', os.devnull, '--project-name', project, '--project-directory', str(ROOT),
                '-f', str(ROOT / 'compose.yaml'), '-f', str(override), '--profile', 'verify']
        created = False
        try:
            run([*base, 'config', '--quiet'], environment)
            created = True
            run([*base, 'up', '--build', '-d', '--wait', '--wait-timeout', '120', 'app', 'probe'], environment, 600)

            def inside(service, code):
                return json.loads(run([*base, 'exec', '-T', service, 'python', '-c', code], environment, 20))

            def record(identifier, passed, **details):
                report['cases'].append({'id': identifier, 'passed': passed, **details})

            container_id = run([*base, 'ps', '-q', 'probe'], environment).strip()
            networks = json.loads(run([docker, 'inspect', '--format', '{{json .NetworkSettings.Networks}}', container_id], environment))
            address = networks[project + '_internet']['IPAddress']
            connection = (
                'import socket,json; s=socket.socket(); s.settimeout(2); '
                f'code=s.connect_ex(({address!r},8081)); s.close(); print(json.dumps({{"connect_errno":code}}))'
            )
            # A separate unprivileged control container shares only the Internet-side test network.
            control = json.loads(run([*base, 'run', '--rm', '--no-deps', '-T', 'probe', 'python', '-c', connection], environment, 30))
            record('control_destination_reachable', control['connect_errno'] == 0, actual=control)
            for service in ('app', 'egress'):
                result = inside(service, connection)
                record(service + '_direct_network_blocked', result['connect_errno'] != 0, actual=result)
            control_after = json.loads(run([*base, 'run', '--rm', '--no-deps', '-T', 'probe', 'python', '-c', connection], environment, 30))
            record('control_still_reachable', control_after['connect_errno'] == 0, actual=control_after)
            # Verify the raw-volume boundary using a marker this new project alone created.
            marker = 'traceback-synthetic-probe-' + uuid.uuid4().hex
            inside('app', f'from pathlib import Path; import json; Path("/data/{marker}").write_text("synthetic"); print(json.dumps(True))')
            hidden = inside('egress', f'from pathlib import Path; import json; print(json.dumps(not Path("/data/{marker}").exists()))')
            record('raw_marker_absent_from_egress', hidden)
            credentials = inside('app', 'from pathlib import Path; import json; print(json.dumps(not Path("/run/secrets/nebius").exists() and not Path("/run/secrets/tavily").exists()))')
            record('provider_credentials_absent_from_app', credentials)
            for target in ('example.com:443', 'api.tavily.com:80', '127.0.0.1:443', 'api.tavily.com.example.com:443'):
                code = ('import socket,json; s=socket.create_connection(("proxy",3128),timeout=3); '
                        f's.sendall({("CONNECT " + target + " HTTP/1.1\r\nHost: " + target + "\r\n\r\n").encode()!r}); '
                        'status=s.recv(1024).split(b"\\r\\n",1)[0].decode(); s.close(); print(json.dumps(status))')
                status = inside('egress', code)
                record('proxy_rejects_' + target, ' 403 ' in status, http_status_line=status)
            record('anonymous_data_access_denied', inside('app', 'import httpx,json; r=httpx.get("http://127.0.0.1:8000/api/goals",trust_env=False); print(json.dumps(r.status_code==401))'))
            # This key belongs only to this temporary synthetic project; never print it.
            authenticated_client = ('import httpx,json; from pathlib import Path; '
                                    'c=httpx.Client(trust_env=False,headers={"Authorization":"Bearer "+Path("/run/secrets/local_access").read_text().strip()}); ')
            app = inside('app', authenticated_client + 'r=c.get("http://127.0.0.1:8000/api/capabilities"); print(json.dumps(r.json()))')
            record('cloud_off_and_provider_credentials_empty', app['cloud_enabled'] is False and
                   all(not item['configured'] and not item['dispatch_enabled'] for item in app['providers']))
            record('static_ui_available', inside('app', authenticated_client + 'r=c.get("http://127.0.0.1:8000/"); print(json.dumps(r.status_code==200 and "text/html" in r.headers.get("content-type","")))'))
            report['passed'] = all(case['passed'] for case in report['cases'])
            report['status'] = 'passed' if report['passed'] else 'failed'
        except (ProbeFailure, KeyError, ValueError, TypeError) as problem:
            report['status'] = 'failed'
            report['error_code'] = str(problem) if isinstance(problem, ProbeFailure) else type(problem).__name__
        finally:
            if created:
                try:
                    run([*base, 'down', '--volumes', '--remove-orphans'], environment, 60)
                    report['temporary_project_removed'] = True
                except ProbeFailure:
                    report.update(status='failed', passed=False, temporary_project_removed=False, cleanup_project=project)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    report = verify()
    encoded = json.dumps(report, indent=2) + '\n'
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(encoded)
    print(encoded, end='')
    raise SystemExit(0 if report['passed'] else 2 if report['status'].startswith('unsupported') else 1)


if __name__ == '__main__':
    main()
