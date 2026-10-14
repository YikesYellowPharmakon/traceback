"""Hosted demo: per-browser isolation, no uploads, shared daily budget, grant clamp, cookie and CSP."""

import json
import sqlite3
from contextlib import closing
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from app.hosted import COOKIE, BudgetedTransport, HostedDemo
from app.providers.transport import ProviderConfig
from fastapi.testclient import TestClient

HEADERS = {'X-Traceback-Client': 'local-ui'}
GOAL = {'company': 'Demo Shop', 'account_ref': 'you@account.example', 'stop_scope': ['Marketing emails'],
        'preserve_scope': ['Order receipts'], 'allowed_sources': ['manual_import']}


def respond(request):
    if request.url.host == 'api.tavily.com':
        return httpx.Response(200, json={'results': []})
    user = json.loads(json.loads(request.content)['messages'][1]['content'])
    items = []
    for clip in user['clips']:
        promise = 'will stop' in clip['text']
        line = next(x for x in clip['text'].split('\n') if x.strip())
        items.append({'ref': clip['ref'], 'category': 'service' if promise or 'receipt' in clip['text'] else 'marketing',
                      'commitment': 'explicit' if promise else 'none', 'quotes': [line],
                      'stop_scope_indices': [0] if promise else [], 'message_scope_indices': []})
    return httpx.Response(200, json={'choices': [{'finish_reason': 'stop', 'message': {'content': json.dumps({'items': items})}}]})


@pytest.fixture
def hosted(tmp_path, monkeypatch):
    monkeypatch.setenv('TRACEBACK_HOSTED', '1')
    monkeypatch.setenv('TRACEBACK_PUBLIC_HOSTS', 'demo.example.org')
    for name in ('TRACEBACK_PREVIEW', 'TRACEBACK_LOCAL_TOKEN_FILE', 'TRACEBACK_STATIC_DIR', 'TRACEBACK_AGENT_LOOP'):
        monkeypatch.setenv(name, '0' if name in ('TRACEBACK_PREVIEW', 'TRACEBACK_AGENT_LOOP') else '')
    static = tmp_path / 'static'
    static.mkdir()
    (static / 'index.html').write_text('<!doctype html><title>Traceback</title>')
    gateway = BudgetedTransport(ProviderConfig('k', 'k', 'nvidia/synthetic-test', True), tmp_path / 'budget.sqlite', 2,
                                transport=httpx.MockTransport(respond))
    demo = HostedDemo(tmp_path / 'root', static, gateway, interval=3600)
    return demo, gateway, tmp_path


def client(demo):
    return TestClient(demo, base_url='https://demo.example.org')


def test_each_browser_gets_a_private_workspace(hosted):
    demo, *_ = hosted
    with client(demo) as a, client(demo) as b:
        first = a.get('/')
        assert first.status_code == 200 and COOKIE in a.cookies
        assert 'HttpOnly' in first.headers['set-cookie'] and 'Secure' in first.headers['set-cookie']
        assert 'set-cookie' not in a.get('/').headers  # The cookie is issued once and then reused.
        assert "default-src 'self'" in a.get('/').headers['content-security-policy']
        a.post('/api/goals', json=GOAL, headers=HEADERS | {'Origin': 'https://demo.example.org'})
        assert len(a.get('/api/goals').json()) == 1
        b.get('/')
        assert b.get('/api/goals').json() == []
        caps = a.get('/api/capabilities').json()
        assert caps['mode'] == 'hosted_demo' and caps['evidence_import'] is False
        assert a.post('/api/goals', json=GOAL, headers=HEADERS | {'Origin': 'https://evil.example'}).status_code == 403


def test_uploads_are_blocked_and_goals_and_grants_are_capped(hosted):
    demo, *_ = hosted
    with client(demo) as a:
        a.get('/')
        goal = a.post('/api/goals', json=GOAL, headers=HEADERS).json()
        upload = a.post(f"/api/goals/{goal['id']}/evidence?filename=x.txt&provenance=synthetic", content=b'hello',
                        headers=HEADERS | {'Content-Type': 'application/octet-stream'})
        assert upload.status_code == 403 and upload.json()['detail'] == 'hosted_demo_uses_simulated_inbox'
        grant = a.post(f"/api/goals/{goal['id']}/grants", json={'purposes': ['analyze'], 'daily_limit': 50}, headers=HEADERS)
        assert grant.json()['daily_limit'] == 12
        for _ in range(4):
            a.post('/api/goals', json=GOAL, headers=HEADERS)
        assert a.post('/api/goals', json=GOAL, headers=HEADERS).status_code == 429


def test_global_budget_stops_calls_across_visitors(hosted):
    demo, gateway, _ = hosted
    with client(demo) as a:
        a.get('/')
        goal = a.post('/api/goals', json=GOAL, headers=HEADERS).json()
        base = f"/api/goals/{goal['id']}"
        a.post(base + '/grants', json={'purposes': ['analyze'], 'daily_limit': 12}, headers=HEADERS)
        a.post(base + '/simulator', json={'interval_seconds': 60}, headers=HEADERS)
        session = next(iter(demo.sessions.values()))
        with closing(sqlite3.connect(session.directory / 'demo.sqlite')) as conn, conn:
            conn.execute('UPDATE simulated_inbox SET deliver_at=?', ((datetime.now(UTC) - timedelta(seconds=1)).isoformat(),))
        events = a.post(base + '/agent/run', headers=HEADERS).json()
        assert [e['kind'] for e in events] == ['message', 'commitment', 'message', 'no_conflict', 'error']
        assert events[-1]['data']['code'] == 'global_daily_limit_reached'  # Third call refused by the shared budget.
        assert gateway.used_today() == 2
        assert a.get('/api/demo/budget').json() == {'used_today': 2, 'daily_limit': 2}


def test_public_search_results_are_cached_across_visitors(tmp_path):
    calls = []

    def search(request):
        calls.append(request)
        return httpx.Response(200, json={'results': [{'url': 'https://example.org/privacy', 'title': 'Privacy'}]})
    gateway = BudgetedTransport(ProviderConfig('k', 'k', 'nvidia/synthetic-test', True), tmp_path / 'budget.sqlite', 5,
                                transport=httpx.MockTransport(search))
    payload = json.dumps({'query': 'Demo Shop official privacy contact'})
    first = gateway.send('tavily', 'https://api.tavily.com/search', payload)
    second = gateway.send('tavily', 'https://api.tavily.com/search', payload)
    assert len(calls) == 1 and gateway.used_today() == 1
    assert 'cache' not in first and second['cache'] == 'hit' and second['results'] == first['results']


def test_wildcard_public_host_for_codespaces(tmp_path, monkeypatch):
    monkeypatch.setenv('TRACEBACK_HOSTED', '1')
    monkeypatch.setenv('TRACEBACK_PUBLIC_HOSTS', '*.app.github.dev')
    for name in ('TRACEBACK_LOCAL_TOKEN_FILE', 'TRACEBACK_STATIC_DIR'):
        monkeypatch.setenv(name, '')
    monkeypatch.setenv('TRACEBACK_PREVIEW', '0')
    from app.main import create_app
    gateway = BudgetedTransport(ProviderConfig('k', 'k', 'nvidia/synthetic-test', True), tmp_path / 'b.sqlite', 2)
    host = 'judge-abc-8000.app.github.dev'
    with TestClient(create_app(tmp_path / 'x.sqlite', gateway), base_url=f'https://{host}') as c:
        assert c.post('/api/goals', json=GOAL, headers=HEADERS | {'Origin': f'https://{host}'}).status_code == 201
        assert c.post('/api/goals', json=GOAL, headers=HEADERS | {'Origin': 'https://evil.example'}).status_code == 403
    with TestClient(create_app(tmp_path / 'z.sqlite', gateway), base_url='http://localhost:8000') as c:  # Host rewritten
        assert c.post('/api/goals', json=GOAL, headers=HEADERS | {'Origin': f'https://{host}'}).status_code == 201
        assert c.post('/api/goals', json=GOAL, headers=HEADERS | {'Origin': 'https://evil.example'}).status_code == 403
    with TestClient(create_app(tmp_path / 'y.sqlite', gateway), base_url='https://evil.example') as c:
        assert c.get('/api/goals').status_code == 400
