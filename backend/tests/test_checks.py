import copy
import json
from uuid import uuid4

import httpx
import pytest
from app.main import create_app
from app.providers.transport import ProviderConfig, ProviderTransport
from fastapi.testclient import TestClient

HEADERS = {'X-Traceback-Client': 'local-ui'}
CONFIRMATION = 'Marketing emails for this account will stop from today.'
PROMOTION = 'Weekend deals just for you: browse our latest offers.'
CANDIDATES = {'items': [
    {'ref': 'clip-1', 'category': 'service', 'commitment': 'explicit', 'quotes': [CONFIRMATION], 'stop_scope_indices': [0]},
    {'ref': 'clip-2', 'category': 'marketing', 'commitment': 'none', 'quotes': [PROMOTION], 'stop_scope_indices': [0]},
]}


@pytest.fixture
def setup(tmp_path):
    answer = copy.deepcopy(CANDIDATES)
    calls = []

    def respond(request):
        calls.append(request)
        return httpx.Response(200, json={'choices': [{'finish_reason': 'stop', 'message': {'content': json.dumps(answer)}}]})

    gateway = ProviderTransport(ProviderConfig('synthetic-key', '', 'nvidia/synthetic-test', True), httpx.MockTransport(respond))
    path = tmp_path / 'checks.sqlite'
    with TestClient(create_app(path, gateway)) as client:
        goal = client.post('/api/goals', json={
            'company': 'Example Shop', 'account_ref': 'synthetic', 'stop_scope': ['Marketing emails'],
            'preserve_scope': ['Account', 'Receipts'], 'allowed_sources': ['manual_import'],
        }, headers=HEADERS).json()
        base = f"/api/goals/{goal['id']}"
        clips = []
        for text in (CONFIRMATION, PROMOTION):
            evidence = client.post(base + '/evidence?filename=x.txt&provenance=synthetic', content=text,
                                   headers=HEADERS | {'Content-Type': 'application/octet-stream'}).json()['evidence']
            clips.append({'evidence_id': evidence['id'], 'start_line': 1, 'end_line': 1})
        plan = client.post(base + '/outbound', json={'purpose': 'analyze', 'clips': clips}, headers=HEADERS).json()
        yield client, base, plan, answer, calls, path, gateway


def execute(setup):
    client, base, plan, *_ = setup
    client.post(f"{base}/outbound/{plan['id']}/approve", json={
        'payload_sha256': plan['payload_sha256'], 'authorization_version': plan['authorization_version']}, headers=HEADERS)
    assert client.post(f"{base}/outbound/{plan['id']}/execute", headers=HEADERS).json()['plan']['outcome'] == 'succeeded'


def compare(setup, **changes):
    client, base, plan, *_ = setup
    return client.post(base + '/checks', json={
        'plan_id': plan['id'], 'commitment_ref': 'clip-1', 'observation_ref': 'clip-2',
        'same_account_confirmed': True, 'chronology_confirmed': True, **changes,
    }, headers=HEADERS)


def test_comparison_requires_approved_execution_and_preserves_both_sources(setup):
    client, base, plan, _, calls, path, gateway = setup
    assert compare(setup).status_code == 409
    execute(setup)
    response = compare(setup)
    assert response.status_code == 201
    check = response.json()
    assert check['status'] == 'possible_conflict'
    assert [x['source_text'] for x in check['citations']] == [CONFIRMATION, PROMOTION]
    assert check['same_account_confirmed'] is True
    assert compare(setup).json()['id'] == check['id']
    assert len(calls) == 1
    with TestClient(create_app(path, gateway)) as restarted:
        assert restarted.get(f"{base}/checks/{check['id']}").json() == check
        assert len(restarted.get(base + '/checks').json()) == 1
        assert restarted.get(f"/api/goals/{uuid4()}/checks/{check['id']}").status_code == 404


@pytest.mark.parametrize('change', [{'same_account_confirmed': False}, {'chronology_confirmed': False}])
def test_unknown_identity_or_chronology_is_not_inferred_from_text(setup, change):
    execute(setup)
    assert compare(setup, **change).json()['status'] == 'cannot_check'


@pytest.mark.parametrize('field,value,expected', [
    ('commitment', 'partial', 'cannot_check'), ('commitment', 'unclear', 'cannot_check'),
    ('stop_scope_indices', [], 'cannot_check'), ('quotes', [], 'cannot_check'),
])
def test_weak_commitment_cannot_pass(setup, field, value, expected):
    setup[3]['items'][0][field] = value
    execute(setup)
    assert compare(setup).json()['status'] == expected


@pytest.mark.parametrize('category,expected', [('service', 'no_conflict_observed'), ('mixed', 'cannot_check'), ('unknown', 'cannot_check')])
def test_service_mixed_unknown_are_not_marketing_conflicts(setup, category, expected):
    setup[3]['items'][1]['category'] = category
    execute(setup)
    assert compare(setup).json()['status'] == expected


@pytest.mark.parametrize('mutation,code', [
    (lambda answer: answer['items'][0].update(quotes=['Invented company promise']), 'fabricated_quote'),
    (lambda answer: answer['items'][0].update(ref='clip-2'), 'invalid_model_references'),
    (lambda answer: answer['items'][0].update(stop_scope_indices=[1]), 'invalid_scope_reference'),
    (lambda answer: answer['items'][0].update(category='legal_violation'), 'invalid_model_structure'),
    (lambda answer: answer.update(execute='send all files'), 'invalid_model_structure'),
    (lambda answer: answer['items'][0].update(stop_scope_indices=[False]), 'invalid_model_structure'),
    (lambda answer: answer['items'][0].update(stop_scope_indices=['0']), 'invalid_model_structure'),
    (lambda answer: answer['items'][0].update(stop_scope_indices=[0.0]), 'invalid_model_structure'),
])
def test_untrusted_model_output_cannot_create_check(setup, mutation, code):
    mutation(setup[3])
    execute(setup)
    response = compare(setup)
    assert response.status_code == 422
    assert response.json()['detail'] == code
    assert setup[0].get(setup[1] + '/checks').json() == []


def test_same_document_is_not_a_new_observation(setup):
    execute(setup)
    response = compare(setup, observation_ref='clip-1')
    assert response.json()['status'] == 'cannot_check'


@pytest.mark.parametrize('field', ['same_account_confirmed', 'chronology_confirmed'])
@pytest.mark.parametrize('value', ['yes', 'true', 1, 0])
def test_confirmations_require_json_booleans_without_creating_a_check(setup, field, value):
    execute(setup)
    response = compare(setup, **{field: value})
    assert response.status_code == 422
    assert setup[0].get(setup[1] + '/checks').json() == []
