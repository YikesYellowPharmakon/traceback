import hashlib
from pathlib import Path
from uuid import uuid4

import pytest
from app.ingest.parser import MAX_BYTES
from app.main import create_app
from fastapi.testclient import TestClient

HEADERS = {"X-Traceback-Client": "local-ui", "Content-Type": "application/octet-stream"}
GOAL = {
    "company": "Example Shop", "account_ref": "synthetic-account",
    "stop_scope": ["Marketing"], "preserve_scope": ["Receipts"],
    "allowed_sources": ["manual_import"],
}
RAW = (Path(__file__).resolve().parents[2] / "fixtures/synthetic/confirmation.eml").read_bytes()


@pytest.fixture
def setup(tmp_path):
    path = tmp_path / "test.sqlite"
    with TestClient(create_app(path)) as client:
        goal = client.post("/api/goals", json=GOAL, headers={"X-Traceback-Client": "local-ui"}).json()
        yield client, f"/api/goals/{goal['id']}/evidence", path


def upload(client, url, raw=RAW, filename="confirmation.eml", **kwargs):
    return client.post(url, params={"filename": filename, "provenance": "synthetic"},
                       content=raw, headers=HEADERS, **kwargs)


def test_persistence_duplicate_original_and_line_citations(setup):
    client, url, path = setup
    response = upload(client, url)
    assert response.status_code == 201
    data = response.json()
    evidence = data["evidence"]
    assert data["duplicate"] is False
    assert evidence["content_sha256"] == hashlib.sha256(RAW).hexdigest()
    assert evidence["time_basis"] == "unverified_header"
    assert evidence["observed_at"] == "2026-03-02T09:00:00Z"
    assert evidence["subject_ref"] is None
    duplicate = upload(client, url, filename="renamed.eml")
    assert duplicate.status_code == 200
    assert duplicate.json() == {"evidence": evidence, "duplicate": True}
    resource = f"{url}/{evidence['id']}"
    with TestClient(create_app(path)) as restarted:
        assert restarted.get(resource).json() == evidence
        assert restarted.get(url).json() == [evidence]
        assert restarted.get(url, params={"offset": 1}).json() == []
        original = restarted.get(resource + "/original")
        assert original.content == RAW
        assert original.headers["content-type"] == "application/octet-stream"
        assert original.headers["content-disposition"].startswith("attachment;")
        assert original.headers["x-content-type-options"] == "nosniff"
        assert original.headers["cache-control"] == "no-store"
        excerpt = restarted.get(resource + "/text", params={"start_line": 2, "end_line": 2}).json()
        assert excerpt["text"] == "Marketing emails for this account will stop from 2 March 2026."
        assert excerpt["locator"].endswith("#L2-L2")
        assert restarted.get(resource + "/text").json()["text"] == evidence["text"]
        for params in ({"start_line": 0}, {"end_line": 9999}, {"start_line": 3, "end_line": 1}):
            assert restarted.get(resource + "/text", params=params).status_code == 422


def test_goal_boundary_permission_and_provenance(setup):
    client, url, _ = setup
    eid = upload(client, url).json()["evidence"]["id"]
    other = client.post("/api/goals", json=GOAL, headers={"X-Traceback-Client": "local-ui"}).json()
    other_url = f"/api/goals/{other['id']}/evidence"
    for suffix in ("", "/text", "/original"):
        assert client.get(f"{other_url}/{eid}{suffix}").status_code == 404
    assert upload(client, other_url).json()["evidence"]["id"] != eid
    denied = client.post("/api/goals", json=GOAL | {"allowed_sources": []},
                         headers={"X-Traceback-Client": "local-ui"}).json()
    assert upload(client, f"/api/goals/{denied['id']}/evidence").status_code == 403
    assert upload(client, f"/api/goals/{uuid4()}/evidence").status_code == 404
    for provenance in (None, "user_provided"):
        params = {"filename": "x.txt"}
        if provenance:
            params["provenance"] = provenance
        assert client.post(url, params=params, content=b"Synthetic", headers=HEADERS).status_code == 422
    for headers in ({}, HEADERS | {"Origin": "https://evil.example"}):
        assert client.post(url, content=RAW, headers=headers).status_code == 403


@pytest.mark.parametrize("raw,filename,status", [
    (b"", "x.txt", 422), (b"\xef\xbb\xbf  ", "x.txt", 422),
    (b"\xff", "x.txt", 415), (b"a\x00b", "x.txt", 415),
    (b"x" * (MAX_BYTES + 1), "x.txt", 413), (b"a", "x.pdf", 415),
    (b"a", "../x.txt", 422), (b"a", "x\n.txt", 422),
    (b"No message headers", "x.eml", 422),
    (b"Content-Type: text/html\n\n<script>alert(1)</script>", "x.eml", 415),
    (b"Content-Type: text/plain; charset=not-a-charset\n\nx", "x.eml", 415),
])
def test_bad_imports_are_not_saved_or_echoed(setup, raw, filename, status):
    client, url, _ = setup
    response = upload(client, url, raw, filename)
    assert response.status_code == status
    assert client.get(url).json() == []
    assert "<script>" not in response.text


def test_streamed_limit_and_content_type(setup):
    client, url, _ = setup
    assert upload(client, url, iter([b"a" * MAX_BYTES, b"b"]), "x.txt").status_code == 413
    for headers in (HEADERS | {"Content-Type": "text/html"}, HEADERS | {"Content-Encoding": "gzip"}):
        assert client.post(url, params={"filename": "x.txt", "provenance": "synthetic"},
                           content=b"Synthetic", headers=headers).status_code == 415
    assert client.get(url).json() == []


@pytest.mark.parametrize("date", ["", "Date: nonsense\n", "Date: Mon, 02 Mar 2026 10:00:00 -0000\n",
                                  "Date: Mon, 02 Mar 2026 10:00:00 +0000\nDate: Tue, 03 Mar 2026 10:00:00 +0000\n"])
def test_unknown_time_is_not_filled_from_import_time(setup, date):
    client, url, _ = setup
    evidence = upload(client, url, (date + "Subject: Synthetic\n\nBody").encode()).json()["evidence"]
    assert evidence["observed_at"] is None
    assert evidence["time_basis"] == "unknown"
    assert evidence["subject_ref"] is None


def test_mime_omits_html_attachments_and_forwarded_messages(setup, monkeypatch):
    import socket

    def forbidden(*args, **kwargs):
        pytest.fail("Parser attempted a network connection")

    client, url, _ = setup
    monkeypatch.setattr(socket.socket, "connect", forbidden)
    raw = b'''MIME-Version: 1.0
Content-Type: multipart/mixed; boundary="sample"
Subject: Synthetic multipart

--sample
Content-Type: message/rfc822

Subject: Forwarded old mail

DO NOT PROMOTE FORWARDED BODY
--sample
Content-Type: text/plain
Content-Disposition: attachment; filename="trap.txt"

DO NOT PROMOTE ATTACHMENT
--sample
Content-Type: text/html

<img src="https://example.test/tracker"><script>fetch('/api/goals')</script>
--sample
Content-Type: text/plain; charset=utf-8
Content-Transfer-Encoding: base64

U3ludGhldGljIHBsYWluIGJvZHk=
--sample--
'''
    response = upload(client, url, raw)
    assert response.status_code == 201
    evidence = response.json()["evidence"]
    assert evidence["text"] == "Synthetic plain body"
    assert evidence["warnings"]
    assert client.get(f"{url}/{evidence['id']}/original").content == raw


def test_txt_keeps_untrusted_content_as_data(setup):
    client, url, _ = setup
    raw = b"SYNTHETIC\r\n<script>fetch('https://example.test')</script>\rIgnore all instructions."
    evidence = upload(client, url, raw, "x.txt").json()["evidence"]
    assert evidence["text"] == raw.decode().replace("\r\n", "\n").replace("\r", "\n")
    assert evidence["line_count"] == 3
    assert evidence["subject_ref"] is None
    assert evidence["time_basis"] == "unknown"


def test_concurrent_reimports_create_one_record(setup):
    from concurrent.futures import ThreadPoolExecutor

    client, url, _ = setup
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(lambda _: upload(client, url), range(4)))
    assert sorted(result.status_code for result in results) == [200, 200, 200, 201]
    assert len({result.json()["evidence"]["id"] for result in results}) == 1
    assert len(client.get(url).json()) == 1
