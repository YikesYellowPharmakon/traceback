"""Start an authenticated loopback workbench; loading credentials never dispatches a plan."""
import argparse
import os
import secrets
import stat
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'backend'))

from app.providers.config_file import load_provider_config  # noqa: E402
from app.providers.transport import ProviderFailure, ProviderTransport  # noqa: E402


def access_token(directory: Path) -> Path:
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = directory.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise RuntimeError('workbench_directory_must_be_private')
    path = directory / 'local-access.key'
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, 'rb') as source:
            info = os.fstat(source.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
                raise RuntimeError('local_access_file_must_be_private')
            value = source.read(66).strip()
        if len(value) != 64 or any(c not in b'0123456789abcdef' for c in value):
            raise RuntimeError('local_access_file_invalid')
    else:
        with os.fdopen(fd, 'w') as target:
            target.write(secrets.token_hex(32) + '\n')
    return path


def make_app(directory: Path, provider_config: Path, *, enable_cloud: bool = False, model: str | None = None,
             agent_loop: bool = False, daily_limit: int | None = None):
    config = load_provider_config(provider_config, enabled=enable_cloud)
    if model is not None:
        if not model.startswith('nvidia/'):
            raise RuntimeError('model_must_be_nvidia')
        config.model = model
    token = access_token(directory)
    static = ROOT / 'frontend/dist'
    if not (static / 'index.html').is_file():
        raise RuntimeError('frontend_build_required')
    # Explicit values override ambient demo, storage and access settings before importing the app.
    os.environ.update(TRACEBACK_PREVIEW='0', TRACEBACK_CLOUD_ENABLED='0',
                      TRACEBACK_TRANSPORT='direct', TRACEBACK_DB_PATH=str(directory / 'workbench.sqlite'),
                      TRACEBACK_LOCAL_TOKEN_FILE=str(token), TRACEBACK_STATIC_DIR=str(static),
                      TRACEBACK_AGENT_LOOP='1' if agent_loop else '0')
    if daily_limit is not None:
        os.environ['TRACEBACK_GLOBAL_DAILY_LIMIT'] = str(daily_limit)
    from app.main import create_app
    return create_app(db_path=directory / 'workbench.sqlite', gateway=ProviderTransport(config))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--directory', type=Path, required=True, help='Private synthetic workbench directory')
    parser.add_argument('--provider-config', type=Path, required=True)
    parser.add_argument('--enable-cloud', action='store_true', help='Allow explicitly approved single dispatches')
    parser.add_argument('--model', help='Override NEBIUS_MODEL with another nvidia/ model ID')
    parser.add_argument('--agent-loop', action='store_true', help='Run the background agent inside the API process')
    parser.add_argument('--daily-limit', type=int, help='Global cap on grant-approved calls per UTC day')
    args = parser.parse_args()
    try:
        app = make_app(args.directory.absolute(), args.provider_config.absolute(), enable_cloud=args.enable_cloud,
                       model=args.model, agent_loop=args.agent_loop, daily_limit=args.daily_limit)
    except (ProviderFailure, RuntimeError, OSError):
        print('Workbench configuration invalid; check private file permissions and frontend build.', file=sys.stderr)
        return 1
    import uvicorn
    print('Local workbench: http://127.0.0.1:8000; unlock token is in the workbench local-access.key file.', flush=True)
    uvicorn.run(app, host='127.0.0.1', port=8000, access_log=False)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
