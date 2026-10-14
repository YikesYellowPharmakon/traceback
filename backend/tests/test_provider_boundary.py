import importlib.util
import json
from pathlib import Path

import httpx
import pytest
from app.providers.transport import (
    ENDPOINTS,
    ProviderConfig,
    ProviderFailure,
    ProviderTransport,
    numeric_usage,
)


def gateway_with_response(response):
    calls = []
    def respond(request):
        calls.append(request)
        return httpx.Response(200, content=response)
    return ProviderTransport(ProviderConfig('synthetic-only', '', 'nvidia/synthetic-test', True),
                             httpx.MockTransport(respond)), calls


@pytest.mark.parametrize('response', [
    b'{"choices":["not an object"]}',
    b'{"choices":{"0":{}}}',
    b'{"choices":[{"finish_reason":"stop","message":"not an object"}]}',
    b'{"choices":[{"finish_reason":"stop","message":null}]}',
    b'{"choices":[],"choices":[{}]}',
    b'{"choices":[{"finish_reason":"stop","message":{"content":"{\\"items\\":[],\\"items\\":[1]}"}}]}',
    b'{"choices":[{"finish_reason":"stop","message":{"content":"{\\"value\\":NaN}"}}]}',
    b'{"choices":[],"usage":{"total_tokens":NaN}}',
    b'{"choices":[{"finish_reason":"stop","message":{"content":"{\\"value\\":1e999}"}}]}',
])
def test_malformed_provider_types_and_ambiguous_json_fail_once(response):
    gateway, calls = gateway_with_response(response)
    with pytest.raises(ProviderFailure) as error:
        gateway.send('nebius', ENDPOINTS['nebius'], '{"model":"nvidia/synthetic-test"}')
    assert error.value.code == 'provider_invalid_response'
    assert len(calls) == 1


def test_usage_drops_strings_booleans_negative_overflow_and_nested_text():
    assert numeric_usage('nebius', {'prompt_tokens': True, 'total_tokens': -1, 'completion_tokens': '50',
                                   'private_text': 'synthetic private text'}) == {}
    assert numeric_usage('nebius', {'total_tokens': 10**1000}) == {}
    assert numeric_usage('nebius', None) == {}
    assert numeric_usage('nebius', {'prompt_tokens': 2, 'completion_tokens': 0, 'total_tokens': 2}) == {
        'prompt_tokens': 2, 'completion_tokens': 0, 'total_tokens': 2}
    assert numeric_usage('tavily', {'credits': 0.25, 'echo': 'synthetic private text'}) == {'credits': 0.25}
    for value in (float('nan'), float('inf'), True, -1):
        assert numeric_usage('tavily', {'credits': value}) == {}


def test_transport_returns_only_numeric_usage():
    gateway, _ = gateway_with_response(json.dumps({'choices': [{'finish_reason': 'stop', 'message': {'content': '{"items":[]}'}}],
                                                  'usage': {'total_tokens': 5, 'echo': 'synthetic secret'}}).encode())
    result = gateway.send('nebius', ENDPOINTS['nebius'], '{"model":"nvidia/synthetic-test"}')
    assert result['usage'] == {'total_tokens': 5}
    assert 'synthetic secret' not in json.dumps(result)


@pytest.mark.parametrize('schema_valid', [True, False])
def test_smoke_uses_selected_gateway_and_requires_exact_approval(tmp_path, capsys, monkeypatch, schema_valid):
    spec = importlib.util.spec_from_file_location('provider_smoke_test', Path(__file__).resolve().parents[2] / 'scripts/provider_smoke.py')
    smoke = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(smoke)
    candidates = {'items': [{'ref': 'clip-1', 'category': 'service', 'commitment': 'explicit',
                             'quotes': ['Marketing emails for this account will stop from 2 March 2026.'],
                             'stop_scope_indices': [0]}]}
    if not schema_valid:
        candidates = {'items': []}
    gateway, calls = gateway_with_response(json.dumps({'choices': [{'finish_reason': 'stop',
                                                                  'message': {'content': json.dumps(candidates)}}]}).encode())
    selected = []
    def factory():
        selected.append(True)
        return gateway
    monkeypatch.setattr(smoke, 'make_gateway', factory)
    path = tmp_path / 'synthetic-smoke.sqlite'
    smoke.main(['preview', 'nebius'], db_path=path)
    preview = json.loads(capsys.readouterr().out)
    assert preview['status'] == 'pending_not_sent'
    assert not calls
    with pytest.raises(SystemExit):
        smoke.main(['execute', preview['plan_id'], '--approve-sha256', 'incorrect'], db_path=path)
    assert json.loads(capsys.readouterr().out)['error_code'] == 'stale_preview'
    assert not calls
    args = ['execute', preview['plan_id'], '--approve-sha256', preview['payload_sha256']]
    if schema_valid:
        smoke.main(args, db_path=path)
    else:
        with pytest.raises(SystemExit) as result:
            smoke.main(args, db_path=path)
        assert result.value.code == 1
    report = json.loads(capsys.readouterr().out)
    assert report['outcome'] == 'succeeded'  # Transport success is distinct from schema acceptance.
    assert report['schema_valid'] is schema_valid
    assert len(calls) == 1 and len(selected) == 3
    with pytest.raises(SystemExit):
        smoke.main(['execute', preview['plan_id'], '--approve-sha256', preview['payload_sha256']], db_path=path)
    assert json.loads(capsys.readouterr().out)['error_code'] == 'plan_not_approved'
    assert len(calls) == 1


class TrackedResponseStream(httpx.SyncByteStream):
    def __init__(self, raw):
        self.raw = raw
        self.reads = 0
        self.closed = False

    def __iter__(self):
        self.reads += 1
        yield self.raw

    def close(self):
        self.closed = True


@pytest.mark.parametrize('encoding', ['gzip', 'br', 'gzip, identity'])
def test_provider_rejects_encoded_response_before_reading_body(encoding):
    import gzip

    raw = json.dumps({'choices': [{'finish_reason': 'stop', 'message': {'content': '{"items":[]}'}}]}).encode()
    stream = TrackedResponseStream(gzip.compress(raw))
    calls = []

    def respond(request):
        calls.append(request)
        return httpx.Response(200, headers={'Content-Encoding': encoding}, stream=stream)

    gateway = ProviderTransport(ProviderConfig('synthetic-only', '', 'nvidia/synthetic-test', True), httpx.MockTransport(respond))
    with pytest.raises(ProviderFailure) as error:
        gateway.send('nebius', ENDPOINTS['nebius'], '{"model":"nvidia/synthetic-test"}')
    assert error.value.code == 'provider_response_encoding_not_allowed'
    assert stream.reads == 0 and stream.closed
    assert len(calls) == 1
    assert calls[0].headers['accept-encoding'] == 'identity'


@pytest.mark.parametrize('phase', ['config', 'dispatch'])
def test_relay_rejects_encoded_response_before_reading_body(phase):
    import gzip
    from uuid import uuid4

    from app.providers.relay import RelayTransport

    metadata = {'model': 'nvidia/synthetic-test', 'enabled': True, 'configured': ['nebius']}
    stream = TrackedResponseStream(gzip.compress(json.dumps(metadata if phase == 'config' else {'content': {}}).encode()))
    calls = []

    def respond(request):
        calls.append(request)
        if request.url.path == '/config' and phase != 'config':
            return httpx.Response(200, json=metadata)
        return httpx.Response(200, headers={'Content-Encoding': 'gzip'}, stream=stream)

    with pytest.raises(ProviderFailure) as error:
        relay = RelayTransport(b'synthetic-secret-for-testing-only', True, httpx.MockTransport(respond))
        relay.send('nebius', ENDPOINTS['nebius'], '{"model":"nvidia/synthetic-test"}', dispatch_id=str(uuid4()))
    assert error.value.code == 'egress_response_encoding_not_allowed'
    assert stream.reads == 0 and stream.closed
    assert [request.url.path for request in calls] == (['/config'] if phase == 'config' else ['/config', '/dispatch'])
    assert all(request.headers['accept-encoding'] == 'identity' for request in calls)


@pytest.mark.parametrize('provider', ['nebius', 'tavily'])
def test_identity_stream_is_accepted_and_oversized_stream_stops_early(provider):
    accepted = ({'choices': [{'finish_reason': 'stop', 'message': {'content': '{"items":[]}'}}]}
                if provider == 'nebius' else {'results': []})
    stream = TrackedResponseStream(json.dumps(accepted).encode())
    calls = []

    def respond(request):
        calls.append(request)
        return httpx.Response(200, headers={'Content-Encoding': 'identity'}, stream=stream)

    config = ProviderConfig('synthetic-only', 'synthetic-only', 'nvidia/synthetic-test', True)
    gateway = ProviderTransport(config, httpx.MockTransport(respond))
    payload = '{"model":"nvidia/synthetic-test"}' if provider == 'nebius' else '{"query":"Synthetic Shop"}'
    expected = {'content': {'items': []}, 'usage': {}} if provider == 'nebius' else {'results': [], 'usage': {}}
    assert gateway.send(provider, ENDPOINTS[provider], payload) == expected
    assert stream.reads == 1 and stream.closed

    class OversizedStream(TrackedResponseStream):
        def __iter__(self):
            self.reads += 1
            yield b'x' * (256 * 1024)
            self.reads += 1
            yield b'x'
            raise AssertionError('The rejected body must not be drained')

    stream = OversizedStream(b'')
    with pytest.raises(ProviderFailure) as error:
        gateway.send(provider, ENDPOINTS[provider], payload)
    assert error.value.code == 'provider_response_too_large'
    assert stream.reads == 2 and stream.closed
    assert len(calls) == 2
    assert all(request.headers['accept-encoding'] == 'identity' for request in calls)
