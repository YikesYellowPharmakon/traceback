"""Create fresh development relay material; never read or print existing secret values."""

import argparse
import os
import secrets
import stat
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def initialize(root=ROOT):
    data = root / 'data'
    if data.is_symlink():
        raise RuntimeError('Refusing a symlink data directory')
    data.mkdir(exist_ok=True)
    folder = data / 'container'
    if folder.is_symlink():
        raise RuntimeError('Refusing a symlink secret directory')
    folder.mkdir(mode=0o700, exist_ok=True)
    info = folder.stat()
    if stat.S_IMODE(info.st_mode) != 0o700 or info.st_uid != os.getuid():
        raise RuntimeError('Secret directory must be owned by this user with mode 0700')
    created = []
    for name in ('gateway', 'local_access', 'nebius', 'tavily'):
        path = folder / f'{name}.key'
        try:
            descriptor = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o400)
        except FileExistsError:
            if path.is_symlink() or not path.is_file():
                raise RuntimeError('Existing secret path must be a regular file') from None
            continue  # Do not open, inspect or overwrite prior credentials.
        try:
            with os.fdopen(descriptor, 'wb') as output:
                output.write(secrets.token_hex(32).encode() if name in {'gateway', 'local_access'} else b'')
                # Compose file-backed secrets preserve mode. Directory 0700 protects host access;
                # the bind-mounted file must be readable by the unprivileged container UID.
                os.fchmod(output.fileno(), 0o444)
        except BaseException:
            path.unlink(missing_ok=True)
            raise
        created.append(name)
    return created


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--runtime-root', type=Path, default=ROOT,
                        help='Existing runtime root; use a directory outside the coding workspace for real credentials')
    args = parser.parse_args()
    created = initialize(args.runtime_root)
    print('Created development secret files: ' + (', '.join(created) or 'none; existing files untouched'))
    print('Provider files are empty placeholders. Cloud remains disabled. No secret values were displayed.')
