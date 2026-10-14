"""Protect the evaluation report from hiding errors or conflating rules with semantics."""

import copy
import importlib.util
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('offline_evaluation', ROOT / 'scripts/evaluate_offline.py')
evaluation = importlib.util.module_from_spec(spec)
spec.loader.exec_module(evaluation)


def test_metrics_keep_abstentions_and_errors_in_the_denominator():
    rows = [
        {'group': 'application_rules', 'expected': {'status': 'possible_conflict'},
         'actual': {'status': 'cannot_check'}, 'passed': False},
        {'group': 'application_rules', 'expected': {'status': 'no_conflict_observed'},
         'actual': {'error': 'setup_failed'}, 'passed': False},
        {'group': 'application_rules', 'expected': {'status': 'cannot_check'},
         'actual': {'status': 'cannot_check'}, 'passed': True},
        {'group': 'semantic_challenge', 'desired_semantic_status': 'no_conflict_observed',
         'actual': {'status': 'possible_conflict'}, 'passed': True},
    ]
    metrics = evaluation.summarize(rows)
    assert metrics['application_rule_matches'] == {'numerator': 1, 'denominator': 3}
    assert metrics['abstentions'] == {'numerator': 2, 'denominator': 3}
    assert metrics['confusion_matrix_expected_to_actual']['no_conflict_observed']['error'] == 1
    assert metrics['semantic_challenge_failures'] == {'numerator': 1, 'denominator': 1}


def test_rule_failure_is_retained_instead_of_being_dropped(tmp_path):
    case = copy.deepcopy(json.loads(evaluation.DATASET.read_text())['cases'][0])
    # Keep the original expectation; corrupt only the supplied provider output.
    case['candidates']['items'][0]['quotes'] = ['An invented promise not present in the source.']
    result = evaluation.run_case(case, tmp_path / 'failed.sqlite')
    assert result['id'] == case['id']
    assert result['passed'] is False
    assert result['actual'] == {'http_status': 422, 'detail': 'fabricated_quote'}
    assert result['stub_dispatches'] == 1


def test_full_report_does_not_claim_model_quality_or_hide_semantic_failure(monkeypatch):
    def unexpected_config():
        raise AssertionError('Evaluation must use an explicit synthetic config')

    monkeypatch.setattr(evaluation.ProviderConfig, 'from_env', unexpected_config)
    report = evaluation.evaluate()
    assert report['application_gate_passed'] is True
    assert len(report['cases']) == 16
    assert report['stub_dispatches'] == 16
    assert report['network_connect_or_dns_attempts'] == 0
    assert report['real_provider_calls'] == 0
    assert report['model_quality_evaluated'] is False
    assert report['os_network_isolation_verified'] is False
    assert report['model_cost'] is None
    assert report['metrics']['semantic_challenge_failures'] == {'numerator': 1, 'denominator': 1}
    assert report['single_llm_baseline'] == 'not_run'
