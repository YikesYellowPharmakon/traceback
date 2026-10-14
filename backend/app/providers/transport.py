"""Bounded provider transport. Invoked only after the outbound store claims a plan."""

import json
import math
import os
import time
from dataclasses import dataclass, field

import httpx

ENDPOINTS = {
    "nebius": "https://api.tokenfactory.nebius.com/v1/chat/completions",
    "tavily": "https://api.tavily.com/search",
}


class ProviderFailure(Exception):
    def __init__(self, code: str):
        self.code = code


def strict_json(raw):
    def reject_constant(value):
        raise ValueError('Non-finite JSON constant')

    def unique_object(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError('Duplicate JSON field')
            result[key] = value
        return result

    def finite_float(value):
        number = float(value)
        if not math.isfinite(number):
            raise ValueError('Non-finite JSON number')
        return number

    return json.loads(raw, parse_constant=reject_constant, parse_float=finite_float, object_pairs_hook=unique_object)


def numeric_usage(provider, value):
    """Provider metadata is untrusted; never persist/log arbitrary usage text."""
    if not isinstance(value, dict):
        return {}
    keys = ('prompt_tokens', 'completion_tokens', 'total_tokens') if provider == 'nebius' else ('credits',)
    clean = {}
    for key in keys:
        number = value.get(key)
        allowed_types = (int,) if provider == 'nebius' else (int, float)
        if type(number) in allowed_types and 0 <= number <= 10**12 and math.isfinite(number):
            clean[key] = number
    return clean


@dataclass
class ProviderConfig:
    nebius_key: str = field(default="", repr=False)
    tavily_key: str = field(default="", repr=False)
    model: str = ""
    enabled: bool = False
    # Authenticated startup snapshot from an independent egress service, not credentials.
    remote_configured: frozenset[str] | None = field(default=None, repr=False)

    def is_configured(self, provider: str) -> bool:
        if self.remote_configured is not None:
            return provider in self.remote_configured
        return bool(self.nebius_key if provider == 'nebius' else self.tavily_key)

    @classmethod
    def from_env(cls):
        return cls(
            nebius_key=os.environ.get("NEBIUS_API_KEY", ""),
            tavily_key=os.environ.get("TAVILY_API_KEY", ""),
            model=os.environ.get("NEBIUS_MODEL", ""),
            enabled=os.environ.get("TRACEBACK_CLOUD_ENABLED") == "1",
        )

    def check(self, provider: str, payload: dict) -> None:
        if not self.enabled:
            raise ProviderFailure("cloud_disabled")
        if not self.is_configured(provider):
            raise ProviderFailure("provider_not_configured")
        if provider == "nebius" and (not self.model.startswith("nvidia/") or payload.get("model") != self.model):
            raise ProviderFailure("model_configuration_changed")


class ProviderTransport:
    def __init__(self, config: ProviderConfig, transport: httpx.BaseTransport | None = None, *, proxy: str | None = None):
        self.config = config
        self.transport = transport  # Dependency injection for offline tests, never a request parameter.
        self.proxy = proxy  # Explicit trusted runtime setting; never an environment proxy or request field.
        # Operator-set CA bundle, e.g. an OpenShell sandbox whose egress proxy terminates TLS. Never a request field.
        self.verify = os.environ.get('TRACEBACK_CA_BUNDLE') or True

    def send(self, provider: str, endpoint: str, payload_json: str, *, dispatch_id: str | None = None) -> dict:
        if endpoint != ENDPOINTS.get(provider):
            raise ProviderFailure("endpoint_not_allowed")
        payload = json.loads(payload_json)
        self.config.check(provider, payload)
        key = self.config.nebius_key if provider == "nebius" else self.config.tavily_key
        started = time.monotonic()
        try:
            with httpx.Client(timeout=httpx.Timeout(50, connect=5), follow_redirects=False,
                              trust_env=False, transport=self.transport, proxy=self.proxy, verify=self.verify) as client:
                with client.stream("POST", endpoint, content=payload_json.encode(), headers={
                    "Authorization": f"Bearer {key}", "Content-Type": "application/json", "Accept-Encoding": "identity",
                }) as response:
                    if response.status_code != 200:
                        raise ProviderFailure("provider_http_error")
                    # iter_bytes decodes content before yielding; reject compression before it can allocate.
                    if response.headers.get('content-encoding', 'identity').strip().lower() != 'identity':
                        raise ProviderFailure('provider_response_encoding_not_allowed')
                    raw = bytearray()
                    for chunk in response.iter_bytes():
                        if time.monotonic() - started > 55:
                            raise ProviderFailure("provider_timeout")
                        if len(raw) + len(chunk) > 256 * 1024:
                            raise ProviderFailure("provider_response_too_large")
                        raw.extend(chunk)
            data = strict_json(raw)
            if not isinstance(data, dict):
                raise ProviderFailure("provider_invalid_response")
            if provider == "nebius":
                choices = data.get('choices')
                if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
                    raise ProviderFailure('provider_invalid_response')
                choice = choices[0]
                if not isinstance(choice.get('message'), dict):
                    raise ProviderFailure('provider_invalid_response')
                if choice.get("finish_reason") != "stop" or choice["message"].get("refusal"):
                    raise ProviderFailure("provider_incomplete_or_refused")
                content = strict_json(choice["message"]["content"])
                if not isinstance(content, dict):
                    raise ProviderFailure("provider_invalid_response")
                return {"content": content, "usage": numeric_usage(provider, data.get('usage'))}
            results = data.get("results")
            if not isinstance(results, list):
                raise ProviderFailure("provider_invalid_response")
            return {"results": results[:3], "usage": numeric_usage(provider, data.get('usage'))}
        except ProviderFailure:
            raise
        except httpx.TimeoutException:
            raise ProviderFailure("provider_timeout") from None
        except httpx.HTTPError:
            raise ProviderFailure("provider_network_error") from None
        except (ValueError, TypeError, KeyError, IndexError, RecursionError):
            raise ProviderFailure("provider_invalid_response") from None
