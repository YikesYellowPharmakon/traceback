"""Offline declared-license inventory; not a legal compatibility or completeness verdict."""
import argparse
import hashlib
import json
import re
import sys
from datetime import UTC, datetime
from importlib import metadata
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(Path(__file__).resolve().parent))
from audit_locked_dependencies import inventory  # noqa: E402


def notice_files(base, candidates):
    files = []
    for name in sorted(set(candidates)):
        path = (base / name).resolve()
        if not path.is_relative_to(base.resolve()) or not path.is_file() or path.stat().st_size > 1024 * 1024:
            continue
        raw = path.read_bytes()
        try:
            text = raw.decode('utf-8')
        except UnicodeError:
            continue
        files.append({'path': str(name), 'sha256': hashlib.sha256(raw).hexdigest(), 'text': text})
    return files


def declared_files(paths):
    return [str(path) for path in paths if re.match(r'(?i)^(license|copying|notice)([.\-_]|$)', Path(path).name)]


def collect(root=ROOT, get_distribution=metadata.distribution):
    packages, hashes = inventory(root)
    lock = json.loads((root / 'frontend/package-lock.json').read_text())
    npm = {}
    for relative, package in lock['packages'].items():
        if relative:
            name = package.get('name') or relative.rsplit('node_modules/', 1)[-1]
            npm.setdefault((name, package['version']), []).append((relative, package))
    rows, runtime_notices, missing = [], [], []
    for package in packages:
        row = package | {'declared_license': None, 'metadata_source': None, 'installed_state': 'not_installed', 'notice_files': []}
        files = []
        if package['ecosystem'] == 'PyPI':
            try:
                dist = get_distribution(package['name'])
            except metadata.PackageNotFoundError:
                dist = None
            if dist is not None:
                row['installed_version'] = dist.version
                row['installed_state'] = 'matches_lock' if dist.version == package['version'] else 'version_mismatch'
                if row['installed_state'] == 'matches_lock':
                    expression = dist.metadata.get('License-Expression')
                    legacy = dist.metadata.get('License')
                    row['declared_license'] = expression or (legacy if legacy and legacy != 'UNKNOWN' else None)
                    row['metadata_source'] = 'installed_distribution_license_expression' if expression else 'installed_distribution_legacy_license'
                    base = Path(dist.locate_file(''))
                    files = notice_files(base, declared_files(dist.files or []))
        else:
            entries = npm[(package['name'], package['version'])]
            declarations = sorted({entry.get('license') for _, entry in entries if isinstance(entry.get('license'), str)})
            row['declared_license'] = declarations[0] if len(declarations) == 1 else None
            row['metadata_source'] = 'npm_lockfile'
            row['lock_license_conflict'] = len(declarations) > 1
            row['development_only'] = all(entry.get('dev', False) for _, entry in entries)
            for relative, entry in entries:
                base = root / 'frontend' / relative
                # Lockfile paths are metadata, never permission to read outside node_modules.
                if not base.resolve().is_relative_to((root / 'frontend/node_modules').resolve()):
                    raise ValueError('package_path_outside_node_modules')
                package_json = base / 'package.json'
                if package_json.is_file():
                    installed = json.loads(package_json.read_text())
                    row['installed_state'] = 'matches_lock' if installed.get('version') == package['version'] else 'version_mismatch'
                    row['installed_version'] = installed.get('version')
                    if row['installed_state'] == 'matches_lock':
                        files = notice_files(base, declared_files(path.name for path in base.iterdir() if path.is_file()))
                    break
            if not row['development_only']:
                if row['installed_state'] != 'matches_lock' or not files:
                    missing.append(f"npm:{package['name']}@{package['version']}")
                else:
                    runtime_notices.append({'component': f"{package['name']} {package['version']}", 'files': files})
        row['notice_files'] = [{key: item[key] for key in ('path', 'sha256')} for item in files]
        rows.append(row)
    fonts = []
    for name in ('space-grotesk', 'space-mono'):
        base = root / 'frontend/src/fonts' / name
        files = notice_files(base, ['OFL.txt'])
        font = {'component': name, 'declared_license': 'SIL Open Font License 1.1',
                'notice_files': [{key: item[key] for key in ('path', 'sha256')} for item in files]}
        fonts.append(font)
        if files:
            runtime_notices.append({'component': name, 'files': files})
        else:
            missing.append(f'font:{name}')
    report = {'format': 'traceback-declared-licenses-1', 'generated_at': datetime.now(UTC).isoformat(),
              'source_hashes': hashes, 'network_requests': 0, 'packages': rows, 'fonts': fonts,
              'browser_notices_ready': not missing, 'browser_missing_notices': missing,
              'unknown_license_count': sum(row['declared_license'] is None for row in rows),
              'limitations': ['Declarations are metadata, not a compatibility or legal compliance determination.',
                              'Optional platform dependencies may be absent locally; lock declarations do not verify installed code.',
                              'Notice file discovery is not a recursive audit of bundled or vendored code.',
                              'Browser notice artifact includes installed npm runtime dependencies and two supplied fonts only.',
                              'No OS packages, containers, model weights, installed browser binary or hosted service terms.']}
    text = 'Traceback browser distribution — third-party notices\n\n'
    text += 'The project MIT license does not replace the licenses of these components.\n'
    for component in runtime_notices:
        text += f"\n===== {component['component']} =====\n"
        for file in component['files']:
            text += f"\n--- {file['path']} ---\n{file['text']}\n"
    return report, text


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path)
    parser.add_argument('--browser-notices', type=Path)
    args = parser.parse_args()
    report, text = collect()
    encoded = json.dumps(report, indent=2) + '\n'
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(encoded)
    if args.browser_notices and report['browser_notices_ready']:
        args.browser_notices.parent.mkdir(parents=True, exist_ok=True)
        args.browser_notices.write_text(text)
    print(json.dumps({'packages': len(report['packages']), 'unknown_license_count': report['unknown_license_count'],
                      'browser_notices_ready': report['browser_notices_ready'], 'browser_missing_notices': report['browser_missing_notices']}))
    return 0 if report['browser_notices_ready'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
