# Evaluation evidence

Every file here is a raw record from an actual run, not a target. Failures are kept.

## Agent quality

| File | What it shows |
|---|---|
| [AGENT_EVAL.md](AGENT_EVAL.md) | Method and results. Held-out set 2: 18/20, conflict precision 6/6, against a single-LLM baseline and a keyword baseline. Includes the earlier failure. |
| `agent-eval-holdout2.json` | Final sealed held-out run: per-case statuses, model candidates, tokens and latency. |
| `agent-eval-holdout-v1.json` | First held-out run (12/20), which exposed the opt-out-confirmation defect. Kept as-is. |
| `agent-eval-dev-v1…v5.json` | Development runs while fixing defects. |
| `model-probe-20261012.json` | Why Nemotron 3 Super with reasoning on was chosen for classification. |

## Live system runs

| File | What it shows |
|---|---|
| `agent-live-20261012.json` | First live agent loops with Nemotron and Tavily, including two failed runs and their fixes. |
| `openshell-egress-20261014.json` | The agent inside an NVIDIA OpenShell MicroVM: allowed calls, blocked exfiltration attempts, and the full browser loop in the sandbox. |
| `live-ui-acceptance.json`, `nebius-first-live.json`, `tavily-first-live.json` | Earliest live provider and UI acceptance records (Nano model, before the agent loop). |

## Application rules and robustness (no model)

| File | What it shows |
|---|---|
| `offline-report.json` | Fixed candidates run through the real local API. Rule outcomes match on 12/12 cases. One deliberately wrong category with a valid quote remains a semantic failure: a real quote does not prove a correct category. |
| `worker-recovery.json` | Killed worker processes recover without replaying started calls. |
| `process-isolation-macos.json`, `container-isolation.json` | Earlier OS and container isolation experiments, superseded by the OpenShell evidence. |
| `dependency-audit.json`, `license-inventory.json`, `clean-checkout.json` | Dependency vulnerability audit, license inventory and clean-checkout reproduction. |
