"""Create the OpenShell providers for Traceback from the private provider file.

Keys are passed to `openshell provider create` through the child environment only (never argv or output).
"""
import argparse
import os
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'backend'))
from app.providers.config_file import load_provider_config  # noqa: E402


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--provider-config', type=Path, required=True)
    args = parser.parse_args()
    config = load_provider_config(args.provider_config)
    for name, kind, env, value in (('traceback-nebius', 'nebius-token-factory', 'NEBIUS_API_KEY', config.nebius_key),
                                   ('traceback-tavily', 'tavily-search', 'TAVILY_API_KEY', config.tavily_key)):
        if not value:
            raise SystemExit(f'{env} missing in provider file')
        subprocess.run(['openshell', 'provider', 'delete', name], capture_output=True)
        result = subprocess.run(['openshell', 'provider', 'create', '--name', name, '--type', kind, '--credential', env],
                                env={**os.environ, env: value}, capture_output=True, text=True)
        print(name, 'created' if result.returncode == 0 else 'failed: ' + result.stderr.strip().splitlines()[-1][:200])


if __name__ == '__main__':
    main()
