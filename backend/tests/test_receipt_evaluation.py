import importlib.util
import json
import socket
from pathlib import Path
from uuid import UUID

import httpx
import pytest
from app.privacy.plans import PlanProblem
from app.providers.transport import ProviderConfig, ProviderTransport

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('receipt_evaluation', ROOT / 'scripts/evaluate_receipts.py')
evaluation = importlib.util.module_from_spec(spec)
spec.loader.exec_module(evaluation)


@pytest.fixture
def prepared(tmp_path, monkeypatch):
    def forbidden(*args, **kwargs):
        pytest.fail('Offline evaluation preparation/report must not access providers or sockets')
    monkeypatch.setattr(evaluation, 'make_gateway', forbidden)
    monkeypatch.setattr(socket.socket, 'connect', forbidden)
    directory = tmp_path / 'evaluation'
    manifest = evaluation.prepare(directory, 'nvidia/synthetic-test')
    return directory, manifest


def gateway_for(case, mode='correct'):
    calls = []
    candidates = json.loads(json.dumps(case['candidates']))
    if mode == 'wrong':
        candidates['items'][1]['category'] = 'service'
    elif mode == 'rejected':
        candidates['items'][1]['quotes'] = ['Invented synthetic quote absent from source']

    def respond(request):
        calls.append(request)
        if mode == 'failed':
            raise httpx.ReadTimeout('synthetic secret must not reach report')
        if mode == 'uncertain':
            raise KeyboardInterrupt
        return httpx.Response(200, json={'choices': [{'finish_reason': 'stop', 'message': {'content': json.dumps(candidates)}}]})
    config = ProviderConfig(nebius_key='synthetic-not-a-key', model='nvidia/synthetic-test', enabled=True)
    return ProviderTransport(config, httpx.MockTransport(respond)), calls


def test_prepare_is_local_unapproved_and_report_retains_every_pending_case(prepared):
    directory, manifest = prepared
    assert len(manifest['cases']) == 11
    previews = json.loads((directory / 'previews.json').read_text())
    assert all(row['status'] == 'pending_not_sent' for row in previews)
    for row in previews:
        payload = json.loads(row['payload_json'])
        user = json.loads(payload['messages'][1]['content'])
        assert 'candidates' not in user and 'expected' not in user
        assert 'synthetic-evaluation-case-' not in row['payload_json']
        assert all(case['case_id'] not in row['payload_json'] for case in manifest['cases'])
    result = evaluation.report(directory)
    assert result['complete'] is False
    assert result['metrics']['case_states'] == {'not_executed': 11}
    assert result['metrics']['expected_matches'] == {'numerator': 0, 'denominator': 11}
    assert result['model_cost'] is None
    with pytest.raises(FileExistsError):
        evaluation.prepare(directory, 'nvidia/synthetic-test')


@pytest.mark.parametrize('mode,state', [('correct', 'scored'), ('wrong', 'scored'), ('rejected', 'rejected'),
                                       ('failed', 'transport_failed'), ('uncertain', 'uncertain')])
def test_actual_receipt_validation_preserves_errors_and_never_replays(prepared, mode, state):
    directory, manifest = prepared
    row = manifest['cases'][0]
    case = evaluation.dataset()[1][0]
    gateway, calls = gateway_for(case, mode)
    with pytest.raises(PlanProblem, match='stale_preview'):
        evaluation.execute(directory, UUID(row['plan_id']), 'wrong', gateway=gateway)
    assert not calls
    if mode == 'uncertain':
        with pytest.raises(KeyboardInterrupt):
            evaluation.execute(directory, UUID(row['plan_id']), row['payload_sha256'], gateway=gateway)
    else:
        evaluation.execute(directory, UUID(row['plan_id']), row['payload_sha256'], gateway=gateway)
    result = evaluation.report(directory)
    assert result['cases'][0]['state'] == state
    assert result['cases'][0]['matches_expected'] is (mode == 'correct')
    assert result['cases'][0]['usage'] is None
    assert result['metrics']['expected_matches']['denominator'] == 11
    assert result['complete'] is False
    assert evaluation.report(directory)['cases'] == result['cases']
    with pytest.raises(PlanProblem, match='plan_not_approved'):
        evaluation.execute(directory, UUID(row['plan_id']), row['payload_sha256'], gateway=gateway)
    assert len(calls) == 1
    assert 'synthetic secret' not in json.dumps(result)
    assert 'synthetic-not-a-key' not in json.dumps(result)


@pytest.mark.parametrize('first_wrong', [False, True])
def test_full_fixed_response_run_is_complete_but_does_not_attest_live_provider(prepared, first_wrong, monkeypatch, capsys):
    directory, manifest = prepared
    for row, case in zip(manifest['cases'], evaluation.dataset()[1], strict=True):
        gateway, _ = gateway_for(case, 'wrong' if first_wrong and row == manifest['cases'][0] else 'correct')
        evaluation.execute(directory, UUID(row['plan_id']), row['payload_sha256'], gateway=gateway)
    result = evaluation.report(directory)
    assert result['complete'] is True
    assert result['metrics']['expected_matches'] == {'numerator': 10 if first_wrong else 11, 'denominator': 11}
    assert result['split'] == 'development_not_holdout'
    assert result['transport_provenance'] == 'not_independently_attested'
    monkeypatch.setattr(evaluation.sys, 'argv', ['evaluate_receipts.py', 'report', '--directory', str(directory)])
    assert evaluation.main() == (1 if first_wrong else 0)
    assert json.loads(capsys.readouterr().out)['complete'] is True
    assert result['model_cost'] is None


def test_changed_manifest_is_rejected_instead_of_shrinking_denominator(prepared):
    directory, manifest = prepared
    manifest['cases'].pop()
    (directory / 'manifest.json').write_text(json.dumps(manifest))
    with pytest.raises(PlanProblem, match='evaluation_manifest_mismatch'):
        evaluation.report(directory)


def test_legacy_experiment_without_local_case_bindings_is_rejected(prepared):
    directory, manifest = prepared
    manifest['format'] = 'traceback-receipt-eval-1'
    (directory / 'manifest.json').write_text(json.dumps(manifest))
    with pytest.raises(PlanProblem, match='evaluation_manifest_mismatch'):
        evaluation.report(directory)


@pytest.mark.parametrize('change', ['duplicate', 'swap', 'swap_identical_inputs'])
def test_manifest_cannot_reassign_receipts_between_cases(prepared, change):
    directory, manifest = prepared
    first, second = manifest['cases'][:2]
    if change == 'swap_identical_inputs':
        second = next(row for row in manifest['cases'] if row['case_id'] == 'account_unconfirmed')
        cases = {row['id']: row for row in evaluation.dataset()[1]}
        assert cases[first['case_id']]['documents'] == cases[second['case_id']]['documents']
        assert first['payload_sha256'] == second['payload_sha256']
    reference = {key: first[key] for key in ('goal_id', 'plan_id', 'payload_sha256')}
    if change.startswith('swap'):
        first.update({key: second[key] for key in reference})
    second.update(reference)
    (directory / 'manifest.json').write_text(json.dumps(manifest))
    with pytest.raises(PlanProblem, match='evaluation_binding_mismatch'):
        evaluation.report(directory)
    with pytest.raises(PlanProblem, match='evaluation_binding_mismatch'):
        evaluation.execute(directory, UUID(first['plan_id']), first['payload_sha256'])


def test_manifest_binding_rejects_changed_source_before_reporting(prepared):
    import sqlite3

    directory, manifest = prepared
    # Simulate a mistaken local fixture edit; only synthetic bytes are involved.
    with sqlite3.connect(directory / 'evaluation.sqlite') as connection:
        connection.execute('UPDATE evidence SET original=? WHERE goal_id=?',
                           (b'Different synthetic case text.', manifest['cases'][0]['goal_id']))
    with pytest.raises(PlanProblem, match='evaluation_binding_mismatch'):
        evaluation.report(directory)


def test_stale_preview_does_not_read_credentials(prepared, monkeypatch):
    directory, manifest = prepared
    def forbidden(*args, **kwargs):
        pytest.fail('Credentials must not be loaded before preview validation')
    monkeypatch.setattr(evaluation, 'load_provider_config', forbidden)
    with pytest.raises(PlanProblem, match='stale_preview'):
        evaluation.execute(directory, UUID(manifest['cases'][0]['plan_id']), 'wrong',
                           provider_config=Path('never-read.env'), enable_cloud=True)
