import pytest
from app.main import create_app
from app.privacy.local_access import COOKIE, LIFETIME, LocalAccess
from app.providers.transport import ProviderConfig, ProviderTransport
from fastapi.testclient import TestClient

TOKEN = 'a1' * 32  # Synthetic credential, never valid outside this test.
GOAL = {'company': 'Synthetic Access Shop', 'account_ref': 'synthetic',
        'stop_scope': ['Marketing emails'], 'preserve_scope': ['Account access'], 'allowed_sources': ['manual_import']}


@pytest.fixture
def protected(tmp_path, monkeypatch):
    token_file = tmp_path / 'synthetic.key'
    token_file.write_text(TOKEN)
    monkeypatch.setenv('TRACEBACK_LOCAL_TOKEN_FILE', str(token_file))
    def app():
        return create_app(tmp_path / 'synthetic.sqlite', ProviderTransport(ProviderConfig()))
    return app


def unlock(client):
    return client.post('/local/unlock', data={'token': TOKEN}, follow_redirects=False)


def test_anonymous_cannot_read_or_write_even_with_old_client_marker(protected):
    with TestClient(protected()) as client:
        assert client.get('/api/health').json() == {'status': 'ok'}
        for url in ('/api/goals', '/api/capabilities', '/docs', '/openapi.json', '/asset.js'):
            response = client.get(url)
            assert response.status_code == 401
            assert response.headers['cache-control'] == 'no-store'
        assert client.post('/api/goals', json=GOAL, headers={'X-Traceback-Client': 'local-ui'}).status_code == 401
        response = client.get('/', follow_redirects=False)
        assert response.status_code == 303
        assert response.headers['location'] == '/local/unlock'
        response = client.get('/local/unlock')
        assert TOKEN not in response.text
        assert "form-action 'self'" in response.headers['content-security-policy']


def test_unlock_cookie_and_csrf_boundary_preserved(protected):
    with TestClient(protected()) as client:
        response = unlock(client)
        assert response.status_code == 303
        cookie = response.headers['set-cookie']
        assert 'HttpOnly' in cookie and 'SameSite=strict' in cookie
        assert TOKEN not in cookie
        assert client.get('/api/goals').status_code == 200
        assert client.post('/api/goals', json=GOAL).status_code == 403
        headers = {'X-Traceback-Client': 'local-ui'}
        assert client.post('/api/goals', json=GOAL, headers=headers).status_code == 201
        assert client.get('/api/goals', headers={'Origin': 'https://attacker.example'}).status_code == 403
        assert client.get('/api/goals', headers={'Sec-Fetch-Site': 'cross-site'}).status_code == 403
        assert client.get('/local/unlock', headers={'Host': 'attacker.example'}).status_code == 400
        assert client.get('/docs').status_code == 404


def test_rejected_unlock_never_echoes_input_and_body_is_bounded(protected):
    with TestClient(protected()) as client:
        for value in ('wrong-synthetic-secret', 'b' * 64, '%C3%A9', TOKEN + '&token=' + TOKEN):
            response = client.post('/local/unlock', content='token=' + value,
                                   headers={'content-type': 'application/x-www-form-urlencoded'})
            assert response.status_code == 401
            assert value not in response.text
            assert 'set-cookie' not in response.headers
        assert client.post('/local/unlock', json={'token': TOKEN}).status_code == 415
        response = client.post('/local/unlock', content='token=' + 'x' * 300,
                               headers={'content-type': 'application/x-www-form-urlencoded'})
        assert response.status_code == 413
        assert client.post('/local/unlock', data={'token': TOKEN}, headers={'Origin': 'https://attacker.example'}).status_code == 403
        for origin in ('null', 'http://[malformed'):
            assert client.post('/local/unlock', data={'token': TOKEN}, headers={'Origin': origin}).status_code == 403


def test_logout_revokes_copied_session_and_restart_invalidates_sessions(protected):
    with TestClient(protected()) as client:
        unlock(client)
        session = client.cookies.get(COOKIE)
        assert client.post('/local/lock', follow_redirects=False).status_code == 303
        client.cookies.set(COOKIE, session)
        assert client.get('/api/goals').status_code == 401
        unlock(client)
        session = client.cookies.get(COOKIE, domain='testserver.local')
    with TestClient(protected()) as client:
        client.cookies.set(COOKIE, session)
        assert client.get('/api/goals').status_code == 401
        assert unlock(client).status_code == 303


def test_session_expiry_and_bounded_session_count(protected, monkeypatch):
    now = [100.0]
    access = LocalAccess(TOKEN, clock=lambda: now[0])
    monkeypatch.setattr(LocalAccess, 'from_env', lambda *args: access)
    with TestClient(protected()) as client:
        unlock(client)
        assert client.get('/api/goals').status_code == 200
        now[0] += LIFETIME
        assert client.get('/api/goals').status_code == 401
        for _ in range(65):
            unlock(client)
        assert len(access._sessions) == 64


def test_bearer_token_allowed_but_never_query_token(protected):
    with TestClient(protected()) as client:
        assert client.get('/api/goals', headers={'Authorization': 'Bearer ' + TOKEN}).status_code == 200
        assert client.get('/api/goals?token=' + TOKEN).status_code == 401
        assert client.get('/api/goals', headers={'Authorization': 'Bearer wrong'}).status_code == 401


def test_invalid_missing_and_preview_config_fail_closed(tmp_path, monkeypatch):
    path = tmp_path / 'not-created.key'
    monkeypatch.setenv('TRACEBACK_LOCAL_TOKEN_FILE', str(path))
    with pytest.raises(RuntimeError, match='unavailable'):
        LocalAccess.from_env()
    path.write_text('weak')
    with pytest.raises(RuntimeError, match='invalid'):
        LocalAccess.from_env()
    path.write_bytes(b'\xff' * 64)
    with pytest.raises(RuntimeError, match='unavailable'):
        LocalAccess.from_env()
    path.write_text(TOKEN)
    path.write_text(TOKEN + '\n' * 10)
    with pytest.raises(RuntimeError, match='invalid'):
        LocalAccess.from_env()
    path.write_text(TOKEN)
    with pytest.raises(RuntimeError, match='incompatible'):
        LocalAccess.from_env(preview=True)


def test_protected_evidence_download_retains_strict_csp(protected, tmp_path, monkeypatch):
    assets = tmp_path / 'assets'
    assets.mkdir()
    (assets / 'index.html').write_text('<title>Synthetic</title>')
    monkeypatch.setenv('TRACEBACK_STATIC_DIR', str(assets))
    with TestClient(protected()) as client:
        unlock(client)
        goal = client.post('/api/goals', json=GOAL, headers={'X-Traceback-Client': 'local-ui'}).json()
        url = f'/api/goals/{goal["id"]}/evidence'
        imported = client.post(url + '?filename=synthetic.txt&provenance=synthetic', content=b'Synthetic evidence only.',
                               headers={'X-Traceback-Client': 'local-ui', 'Content-Type': 'application/octet-stream'})
        evidence = imported.json()['evidence']
        download = client.get(url + '/' + evidence['id'] + '/original')
        assert download.content == b'Synthetic evidence only.'
        assert download.headers['content-security-policy'] == "sandbox; default-src 'none'"
        client.post('/local/lock')
        assert client.get(url + '/' + evidence['id'] + '/original').status_code == 401
