"""Inventory locked public dependencies; --query-osv explicitly sends names/versions to OSV."""

import argparse
import hashlib
import json
import re
from datetime import UTC, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ENDPOINT = 'https://api.osv.dev/v1/querybatch'


class AuditFailure(Exception):
    pass


def inventory(root=ROOT):
    names = {}
    hashes = {}
    requirements = root / 'backend/requirements.lock'
    lockfile = root / 'frontend/package-lock.json'
    for path in (requirements, lockfile):
        hashes[str(path.relative_to(root))] = hashlib.sha256(path.read_bytes()).hexdigest()
    for line in requirements.read_text().splitlines():
        if not line.strip() or line.lstrip().startswith('#'):
            continue
        match = re.fullmatch(r'([A-Za-z0-9_.-]+)==([A-Za-z0-9.!+_-]+)', line.strip())
        if not match:
            raise AuditFailure('unsupported_python_lock_entry')
        name, version = match.groups()
        names[('PyPI', re.sub(r'[-_.]+', '-', name).lower(), version)] = True
    lock = json.loads(lockfile.read_text())
    if lock.get('lockfileVersion') != 3 or not isinstance(lock.get('packages'), dict):
        raise AuditFailure('unsupported_npm_lock_format')
    for path, package in lock['packages'].items():
        if not path:
            continue
        name = package.get('name') or path.rsplit('node_modules/', 1)[-1]
        version = package.get('version', '')
        if (not re.fullmatch(r'(?:@[a-z0-9][a-z0-9._-]*/)?[a-z0-9][a-z0-9._-]*', name)
                or not re.fullmatch(r'[A-Za-z0-9.!+_-]+', version)):
            raise AuditFailure('unsupported_npm_lock_entry')
        names[('npm', name, version)] = True
    return [{'ecosystem': ecosystem, 'name': name, 'version': version} for ecosystem, name, version in sorted(names)], hashes


def audit(packages, client):
    import httpx

    rows = [package | {'vulnerability_ids': [], 'status': 'not_checked'} for package in packages]
    pending = [(index, {'package': {'ecosystem': row['ecosystem'], 'name': row['name']}, 'version': row['version']})
               for index, row in enumerate(rows)]
    requests = 0
    try:
        for _ in range(10):
            if not pending:
                break
            batch, remaining = pending[:1000], pending[1000:]
            requests += 1
            with client.stream('POST', ENDPOINT, json={'queries': [query for _, query in batch]}) as response:
                if response.status_code != 200:
                    raise AuditFailure('osv_http_error')
                raw = bytearray()
                for chunk in response.iter_bytes():
                    if len(raw) + len(chunk) > 8 * 1024 * 1024:
                        raise AuditFailure('osv_response_too_large')
                    raw.extend(chunk)
            data = json.loads(raw)
            results = data.get('results') if isinstance(data, dict) else None
            if not isinstance(results, list) or len(results) != len(batch):
                raise AuditFailure('osv_incomplete_response')
            for (index, query), result in zip(batch, results, strict=True):
                if not isinstance(result, dict) or 'error' in result:
                    raise AuditFailure('osv_invalid_result')
                vulnerabilities = result.get('vulns', [])
                if not isinstance(vulnerabilities, list):
                    raise AuditFailure('osv_invalid_result')
                for vulnerability in vulnerabilities:
                    identifier = vulnerability.get('id') if isinstance(vulnerability, dict) else None
                    if not isinstance(identifier, str) or not re.fullmatch(r'[A-Za-z0-9._-]{1,150}', identifier):
                        raise AuditFailure('osv_invalid_identifier')
                    rows[index]['vulnerability_ids'].append(identifier)
                rows[index]['vulnerability_ids'] = sorted(set(rows[index]['vulnerability_ids']))
                token = result.get('next_page_token')
                if token:
                    if not isinstance(token, str) or len(token) > 10000:
                        raise AuditFailure('osv_invalid_pagination')
                    remaining.append((index, query | {'page_token': token}))
                    rows[index]['status'] = 'partial'
                else:
                    rows[index]['status'] = 'checked'
            pending = remaining
        if pending:
            raise AuditFailure('osv_page_limit')
        return {'complete': True, 'requests': requests, 'packages': rows}
    except (AuditFailure, httpx.HTTPError, ValueError) as problem:
        return {'complete': False, 'requests': requests, 'packages': rows,
                'error_code': str(problem) if isinstance(problem, AuditFailure) else type(problem).__name__}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--query-osv', action='store_true')
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    packages, hashes = inventory()
    report = {'generated_at': datetime.now(UTC).isoformat(), 'source': ENDPOINT,
              'lock_sha256': hashes, 'mode': 'osv_known_advisories' if args.query_osv else 'inventory_only',
              'complete': False, 'requests': 0, 'packages': packages,
              'limitations': ['Only matching known OSV advisories at query time; absence is not proof of safety.',
                              'Includes development and optional platform pins; does not establish exploitability.',
                              'Excludes OS/container packages, untracked software and application-specific defects.',
                              'Networked development audit; not an offline product execution.']}
    if args.query_osv:
        import httpx

        with httpx.Client(timeout=30, trust_env=False, follow_redirects=False) as client:
            report.update(audit(packages, client))
    report['matched_packages'] = sum(bool(package.get('vulnerability_ids')) for package in report['packages'])
    report['no_known_matches'] = report['complete'] and report['matched_packages'] == 0
    encoded = json.dumps(report, indent=2) + '\n'
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(encoded)
        print(json.dumps({key: report[key] for key in ('mode', 'complete', 'requests', 'matched_packages', 'no_known_matches')}))
    else:
        print(encoded, end='')
    raise SystemExit(0 if not args.query_osv or report['no_known_matches'] else 1 if report['complete'] else 2)


if __name__ == '__main__':
    main()
