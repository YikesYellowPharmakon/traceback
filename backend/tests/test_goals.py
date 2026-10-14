from uuid import uuid4

import pytest
from app.main import create_app
from fastapi.testclient import TestClient

HEADERS = {"X-Traceback-Client": "local-ui"}
SAMPLE = {
    "company": "Example Shop",
    "account_ref": "synthetic-account",
    "stop_scope": ["Marketing emails"],
    "preserve_scope": ["Account", "Order receipts"],
    "allowed_sources": ["manual_import"],
}


def test_create_preserves_scope_and_survives_restart(tmp_path):
    path = tmp_path / "goals.sqlite"
    with TestClient(create_app(path)) as client:
        response = client.post("/api/goals", json=SAMPLE, headers=HEADERS)
        assert response.status_code == 201
        goal = response.json()
        assert {key: goal[key] for key in SAMPLE} == SAMPLE
        assert goal["version"] == 1
    with TestClient(create_app(path)) as client:
        assert client.get(f"/api/goals/{goal['id']}").json() == goal
        assert client.get("/api/goals").json() == [goal]
        assert client.get("/api/goals?offset=1").json() == []


@pytest.mark.parametrize(
    "change",
    [
        {"company": "   "},
        {"stop_scope": []},
        {"preserve_scope": []},
        {"allowed_sources": ["whole_mailbox"]},
        {"version": 99},
        {"cloud_approved": True},
    ],
)
def test_rejects_invalid_scope_and_server_fields(tmp_path, change):
    with TestClient(create_app(tmp_path / "goals.sqlite")) as client:
        response = client.post("/api/goals", json=SAMPLE | change, headers=HEADERS)
        assert response.status_code == 422
        assert all("input" not in error for error in response.json()["detail"])
        assert client.get("/api/goals").json() == []


def test_local_boundary(tmp_path):
    with TestClient(create_app(tmp_path / "goals.sqlite")) as client:
        assert client.post("/api/goals", json=SAMPLE).status_code == 403
        assert (
            client.post(
                "/api/goals", json=SAMPLE, headers=HEADERS | {"Origin": "https://evil.example"}
            ).status_code
            == 403
        )
        assert client.get("/api/goals", headers={"Sec-Fetch-Site": "cross-site"}).status_code == 403
        assert client.get("/api/goals", headers={"Host": "evil.example"}).status_code == 400
        assert client.get(f"/api/goals/{uuid4()}").status_code == 404
        assert client.get("/api/goals/not-a-uuid").status_code == 422
        assert client.get("/api/health").json()["cloud"] == "disabled"


def test_preview_allows_same_vercel_host_only(tmp_path, monkeypatch):
    monkeypatch.setenv("TRACEBACK_PREVIEW", "1")
    monkeypatch.setenv("TRACEBACK_CLOUD_ENABLED", "0")
    with TestClient(create_app(tmp_path / "goals.sqlite"), base_url="https://demo.vercel.app") as client:
        assert client.get("/api/health").json()["cloud"] == "disabled"
        assert client.get("/api/goals", headers={"Origin": "https://demo.vercel.app"}).status_code == 200
        created = client.post(
            "/api/goals", json=SAMPLE, headers=HEADERS | {"Origin": "https://demo.vercel.app"}
        )
        assert created.status_code == 403
        assert (
            client.post(
                "/api/goals", json=SAMPLE, headers=HEADERS | {"Origin": "https://other.vercel.app"}
            ).status_code
            == 403
        )
        assert client.get("/api/goals", headers={"Sec-Fetch-Site": "cross-site"}).status_code == 403


def test_preview_host_rejected_when_flag_off(tmp_path):
    with TestClient(create_app(tmp_path / "goals.sqlite"), base_url="https://demo.vercel.app") as client:
        assert client.get("/api/health").status_code == 400


def test_oversized_json_is_rejected_before_validation(tmp_path):
    with TestClient(create_app(tmp_path / 'goals.sqlite')) as client:
        response = client.post('/api/goals', content=iter([b'{"company":"', b'x' * 65536, b'"}']),
                               headers=HEADERS | {'Content-Type': 'application/json'})
        assert response.status_code == 413
        assert len(response.content) < 100
        assert client.get('/api/goals').json() == []


def test_validation_error_does_not_echo_user_controlled_field_names(tmp_path):
    canary = 'synthetic-private-field@example.test'
    with TestClient(create_app(tmp_path / 'goals.sqlite')) as client:
        response = client.post('/api/goals', json=SAMPLE | {canary: 'synthetic value'}, headers=HEADERS)
        assert response.status_code == 422
        assert canary not in response.text
        assert 'synthetic value' not in response.text
        assert response.json()['detail'] == [{
            'loc': ['body'], 'type': 'extra_forbidden', 'msg': 'Request validation failed',
        }]
        assert client.get('/api/goals').json() == []


def test_validation_error_uses_fixed_message_for_invalid_path_and_body(tmp_path):
    with TestClient(create_app(tmp_path / 'goals.sqlite')) as client:
        responses = [
            client.get('/api/goals/invalid-synthetic-identifier'),
            client.get('/api/goals?limit=synthetic-query-value'),
            client.post('/api/goals', content=b'{"synthetic-private-field":',
                        headers=HEADERS | {'Content-Type': 'application/json'}),
        ]
        for response, source in zip(responses, ('path', 'query', 'body'), strict=True):
            assert response.status_code == 422
            assert response.headers['cache-control'] == 'no-store'
            for error in response.json()['detail']:
                assert error['loc'] == [source]
                assert error['msg'] == 'Request validation failed'
                assert set(error) == {'loc', 'type', 'msg'}
        assert client.get('/api/goals').json() == []
