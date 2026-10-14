"""Authenticated internal relay. No provider credentials or direct-network fallback."""

import hashlib
import hmac
import json
from pathlib import Path
from typing import Literal
from uuid import UUID

import httpx
from pydantic import BaseModel, ConfigDict, Field, StrictBool, ValidationError

from app.privacy.plans import digest
from app.providers.transport import ENDPOINTS, ProviderConfig, ProviderFailure, ProviderTransport, strict_json

EGRESS_URL = 'http://egress:8010'
SIGNATURE_HEADER = 'X-Traceback-Signature'


class RelayRequest(BaseModel):
    model_config = ConfigDict(extra='forbid')
    dispatch_id: UUID
    provider: Literal['nebius', 'tavily']
    payload_json: str = Field(min_length=2, max_length=32000)
    payload_sha256: str = Field(pattern=r'^[0-9a-f]{64}$')


class RelayMetadata(BaseModel):
    model_config = ConfigDict(extra='forbid')
    model: str = Field(max_length=200)
    enabled: StrictBool
    configured: list[Literal['nebius', 'tavily']]


def read_secret(path: Path, *, optional=False) -> bytes:
    try:
        with path.open('rb') as source:
            value = source.read(4097).strip()
    except OSError:
        raise RuntimeError('egress_secret_unavailable') from None
    if len(value) > 4096 or (not optional and len(value) < 32):
        raise RuntimeError('egress_secret_invalid')
    return value


def signature(secret: bytes, request: RelayRequest | None = None) -> str:
    message = 'config' if request is None else (
        f'dispatch\n{request.dispatch_id}\n{request.provider}\n{request.payload_sha256}'
    )
    return hmac.new(secret, message.encode(), hashlib.sha256).hexdigest()


def verify_signature(secret: bytes, supplied: str, request: RelayRequest | None = None) -> bool:
    if len(supplied) != 64 or any(character not in '0123456789abcdef' for character in supplied):
        return False
    return hmac.compare_digest(supplied, signature(secret, request))


def bounded_json(response: httpx.Response, limit=256 * 1024) -> dict:
    if response.headers.get('content-encoding', 'identity').strip().lower() != 'identity':
        raise ProviderFailure('egress_response_encoding_not_allowed')
    raw = bytearray()
    for chunk in response.iter_bytes():
        if len(raw) + len(chunk) > limit:
            raise ProviderFailure('egress_response_too_large')
        raw.extend(chunk)
    try:
        data = strict_json(raw)
        if not isinstance(data, dict):
            raise ValueError
        return data
    except (ValueError, TypeError, RecursionError):
        raise ProviderFailure('egress_invalid_response') from None


class RelayTransport(ProviderTransport):
    def __init__(self, secret: bytes, enabled: bool, transport: httpx.BaseTransport | None = None):
        self._secret = secret
        self.transport = transport
        # An unavailable gateway prevents startup; it never switches to direct transport.
        try:
            with httpx.Client(trust_env=False, transport=transport, timeout=5, follow_redirects=False) as client:
                with client.stream('GET', EGRESS_URL + '/config', headers={SIGNATURE_HEADER: signature(secret), 'Accept-Encoding': 'identity'}) as response:
                    if response.status_code != 200:
                        raise ProviderFailure('egress_configuration_unavailable')
                    metadata = RelayMetadata.model_validate(bounded_json(response, 4096))
        except (httpx.HTTPError, ValidationError):
            raise ProviderFailure('egress_configuration_unavailable') from None
        self.config = ProviderConfig(model=metadata.model, enabled=enabled and metadata.enabled,
                                     remote_configured=frozenset(metadata.configured))

    def send(self, provider: str, endpoint: str, payload_json: str, *, dispatch_id: str | None = None) -> dict:
        if endpoint != ENDPOINTS.get(provider):
            raise ProviderFailure('endpoint_not_allowed')
        self.config.check(provider, json.loads(payload_json))
        try:
            request = RelayRequest(dispatch_id=dispatch_id, provider=provider, payload_json=payload_json,
                                   payload_sha256=digest(endpoint, payload_json))
        except ValidationError:
            raise ProviderFailure('invalid_egress_request') from None
        try:
            with httpx.Client(trust_env=False, transport=self.transport, timeout=httpx.Timeout(30, connect=5),
                              follow_redirects=False) as client:
                with client.stream('POST', EGRESS_URL + '/dispatch', content=request.model_dump_json().encode(),
                                   headers={'Content-Type': 'application/json', 'Accept-Encoding': 'identity',
                                            SIGNATURE_HEADER: signature(self._secret, request)}) as response:
                    if response.status_code != 200:
                        # Never echo service/provider bodies or retry an uncertain dispatch.
                        raise ProviderFailure('egress_dispatch_rejected' if response.status_code < 500 else 'egress_dispatch_failed')
                    return bounded_json(response)
        except httpx.TimeoutException:
            raise ProviderFailure('egress_timeout') from None
        except httpx.HTTPError:
            raise ProviderFailure('egress_network_error') from None
