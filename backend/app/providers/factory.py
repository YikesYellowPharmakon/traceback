"""Select one runtime transport explicitly. Invalid/unavailable relay never falls back."""

import os
from pathlib import Path

from app.providers.transport import ProviderConfig, ProviderTransport


def make_gateway() -> ProviderTransport:
    mode = os.environ.get('TRACEBACK_TRANSPORT', 'direct')
    if mode == 'direct':
        return ProviderTransport(ProviderConfig.from_env())
    if mode != 'egress':
        raise RuntimeError('invalid_transport_mode')
    from app.providers.relay import RelayTransport, read_secret
    secret_path = os.environ.get('TRACEBACK_EGRESS_SECRET_FILE')
    if not secret_path:
        raise RuntimeError('egress_secret_unavailable')
    return RelayTransport(read_secret(Path(secret_path)), os.environ.get('TRACEBACK_CLOUD_ENABLED') == '1')
