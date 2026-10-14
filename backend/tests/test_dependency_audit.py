import importlib.util
import json
from pathlib import Path

import httpx
import pytest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('dependency_audit_test', ROOT / 'scripts/audit_locked_dependencies.py')
scanner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(scanner)
PACKAGES = [{'ecosystem': 'PyPI', 'name': 'synthetic-package', 'version': '1.0.0'}]


def test_inventory_only_extracts_lock_names_and_versions(tmp_path):
    (tmp_path / 'backend').mkdir()
    (tmp_path / 'frontend').mkdir()
    (tmp_path / 'backend/requirements.lock').write_text('Synthetic_Package==1.0.0\n')
    (tmp_path / 'frontend/package-lock.json').write_text(json.dumps({'lockfileVersion': 3, 'packages': {
        '': {'name': 'synthetic-root', 'version': '1.0.0'},
        'node_modules/@synthetic/example': {'version': '2.0.0', 'resolved': 'not-transmitted', 'integrity': 'not-transmitted'},
        'node_modules/another/node_modules/@synthetic/example': {'version': '2.0.0'},
    }}))
    packages, hashes = scanner.inventory(tmp_path)
    assert packages == PACKAGES + [{'ecosystem': 'npm', 'name': '@synthetic/example', 'version': '2.0.0'}]
    assert set(hashes) == {'backend/requirements.lock', 'frontend/package-lock.json'}
    assert 'not-transmitted' not in json.dumps(packages)


def test_pagination_retains_matches_and_sends_only_package_metadata():
    calls = []
    def handler(request):
        data = json.loads(request.content)
        calls.append(data)
        if len(calls) == 1:
            return httpx.Response(200, json={'results': [{'vulns': [{'id': 'SYNTHETIC-1'}], 'next_page_token': 'synthetic-page'}]})
        return httpx.Response(200, json={'results': [{'vulns': [{'id': 'SYNTHETIC-2'}]}]})
    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        report = scanner.audit(PACKAGES, client)
    assert report['complete'] is True
    assert report['packages'][0]['vulnerability_ids'] == ['SYNTHETIC-1', 'SYNTHETIC-2']
    assert calls[0] == {'queries': [{'package': {'ecosystem': 'PyPI', 'name': 'synthetic-package'}, 'version': '1.0.0'}]}
    assert calls[1]['queries'][0]['page_token'] == 'synthetic-page'


@pytest.mark.parametrize('body', [{'results': []}, {}, {'results': [{'error': 'synthetic error'}]},
                                  {'results': [{'vulns': None}]}, {'results': [{'vulns': [{'id': 'not an identifier'}]}]}])
def test_incomplete_or_malformed_results_are_not_clean(body):
    with httpx.Client(transport=httpx.MockTransport(lambda request: httpx.Response(200, json=body))) as client:
        report = scanner.audit(PACKAGES, client)
    assert report['complete'] is False
    assert report['error_code'].startswith('osv_')


def test_unavailable_service_and_unfinished_pagination_are_not_clean():
    for response, code in ((httpx.Response(503), 'osv_http_error'),
                           (httpx.Response(200, json={'results': [{'next_page_token': 'again'}]}), 'osv_page_limit')):
        with httpx.Client(transport=httpx.MockTransport(lambda request: response)) as client:
            report = scanner.audit(PACKAGES, client)
        assert report['complete'] is False
        assert report['error_code'] == code


def test_empty_success_means_query_complete_not_safety_proof():
    with httpx.Client(transport=httpx.MockTransport(lambda request: httpx.Response(200, json={'results': [{}]}))) as client:
        report = scanner.audit(PACKAGES, client)
    assert report['complete'] is True
    assert report['packages'][0]['status'] == 'checked'
    assert report['packages'][0]['vulnerability_ids'] == []
    assert 'safe' not in report
