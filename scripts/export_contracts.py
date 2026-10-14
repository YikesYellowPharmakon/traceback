"""Run from repo root with .venv/bin/python scripts/export_contracts.py."""

import json
import sys
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from app.domain import models  # noqa: E402
from app.providers.transport import ProviderConfig, ProviderTransport  # noqa: E402

# Contract generation must never read local runtime credentials or contact the relay.
with patch.dict('os.environ', {'TRACEBACK_TRANSPORT': 'direct', 'TRACEBACK_STATIC_DIR': '',
                              'TRACEBACK_LOCAL_TOKEN_FILE': '', 'TRACEBACK_PREVIEW': '0'}), \
        patch.object(ProviderConfig, 'from_env', return_value=ProviderConfig()):
    from app.main import create_app
    spec = create_app(gateway=ProviderTransport(ProviderConfig())).openapi()
# Reserve UI contracts without pretending their endpoints exist.
for name in (
    "Evidence",
    "Commitment",
    "Observation",
    "CheckResult",
    "Draft",
    "OutboundPlan",
    "Job",
):
    spec["components"]["schemas"][name] = getattr(models, name).model_json_schema()
(ROOT / "docs/openapi.json").write_text(json.dumps(spec, indent=2) + "\n")
(ROOT / 'docs/case-archive.schema.json').write_text(json.dumps(models.CaseArchiveManifest.model_json_schema(), indent=2) + '\n')
