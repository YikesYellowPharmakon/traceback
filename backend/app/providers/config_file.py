"""Explicit, owner-only provider configuration; never execute dotenv content."""
import os
import stat
from pathlib import Path

from app.providers.transport import ProviderConfig, ProviderFailure


def load_provider_config(path: Path, *, enabled: bool = False) -> ProviderConfig:
    allowed = {'NEBIUS_API_KEY', 'NEBIUS_MODEL', 'TAVILY_API_KEY'}
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, 'rb') as source:
            info = os.fstat(source.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
                raise ValueError
            raw = source.read(8193)
        if len(raw) > 8192:
            raise ValueError
        values = {}
        for line in raw.decode('utf-8').splitlines():
            line = line.strip()
            if not line or line.startswith('#'):
                continue
            name, value = line.split('=', 1)
            name, value = name.strip(), value.strip()
            if name not in allowed or name in values:
                raise ValueError
            if value.startswith(('"', "'")):
                if len(value) < 2 or value[-1] != value[0]:
                    raise ValueError
                value = value[1:-1]
            if any(c.isspace() or ord(c) < 32 or ord(c) > 126 for c in value):
                raise ValueError
            if any(c in value for c in ('$', '`', '\\', '"', "'")):
                raise ValueError
            values[name] = value
        return ProviderConfig(nebius_key=values.get('NEBIUS_API_KEY', ''),
                              tavily_key=values.get('TAVILY_API_KEY', ''),
                              model=values.get('NEBIUS_MODEL', ''), enabled=enabled)
    except (OSError, ValueError, UnicodeError):
        raise ProviderFailure('provider_config_file_invalid') from None
