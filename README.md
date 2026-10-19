# Traceback

**A private, always-on agent that checks companies keep their privacy promises.**

*Built for the Nebius × NVIDIA Global AI Hackathon, Personal AI track, with NVIDIA Nemotron on Nebius Token Factory.*

You told a shop: *"Keep my account and receipts, but stop the marketing."* They replied: *"Done, marketing emails will stop from today."* Two weeks later a sale email arrives. Nobody notices, because nobody is keeping track.

Traceback keeps track. It runs in the background on your machine and reads only the mail you choose. It **remembers what each company promised you**, and when a later message contradicts that promise it tells you, quoting both emails word for word. It then finds the company's official privacy contact and drafts a polite follow-up for you to approve. It never sends anything on its own.

![Home: the one decision that needs you, and the two emails that broke the promise, quoted word for word](docs/media/today.png)

## What the agent does

| Step | Skill | Who decides |
|---|---|---|
| New mail arrives (watched folder, or a simulated inbox in the demo) | — | — |
| Reads it against your stop/keep lists and extracts any promise, with exact quotes | `classify_message`: **Nemotron 3 Super**, reasoning on | Model proposes; code rejects any quote not found in the email |
| Remembers the promise as a cited fact in **Memory** | — | You can edit or forget it; forgetting stops comparisons |
| Compares later mail: same account? later date? a category they promised to stop? | `compare_commitment`: deterministic rule | Code. Unknown stays unknown. |
| Finds the official privacy page | `find_official_contact`: **Tavily** search (company name only), then Nemotron picks the result | Code checks the domain; **you** confirm it |
| Writes the follow-up | `draft_followup`: Nemotron writes the prose | Code fixes the recipient and appends verbatim excerpts; **you** approve and export it |
| Tracks the reply window | `response_deadline`: calendar arithmetic | Code |

**Home** shows only the decisions that need you and what the agent did while you were away. **Receipts** shows the company's promise and every email checked against it. **Memory** lists everything the agent remembers. **Agent** is where you turn it on, limit it and turn it off.

| Receipts: the remembered promise and each email checked against it | Draft written by Nemotron; recipient and excerpts added by code |
|---|---|
| ![Receipts](docs/media/case.png) | ![Draft review](docs/media/draft.png) |
| **Agent: permissions you grant and the five skills** | **Memory: everything it remembers, editable and forgettable** |
| ![Agent](docs/media/agent.png) | ![Memory](docs/media/memory.png) |

## Why it can be trusted with your mail

- **Runs on your machine.** Mail, memory and cases stay in a local SQLite file. There is no project server, account or telemetry.
- **Explicit, revocable, budgeted permission.** The agent calls the cloud only under a *standing grant* you approve per goal. The grant covers named purposes, sets a daily call limit, and can be revoked in one click. Without a grant the agent stores mail and does nothing else.
- **Every call is inspectable.** Each call, whether you or a grant approved it, becomes an immutable plan with its exact payload, a SHA-256 hash and an audit trail ("Data that left this device"). A started call is never silently replayed.
- **Nothing is sent to companies.** Drafts are exported as text for you to send yourself.
- **Honest outputs.** "Possible conflict" is a candidate for review, not a legal finding. A vague or partial reply stays "cannot check".

Redaction of emails, links and long numbers before analysis is heuristic: names can remain. Cloud calls disclose the approved payload to Nebius and Tavily.

## Sandboxed with NVIDIA OpenShell

The agent can run inside an [NVIDIA OpenShell](https://github.com/NVIDIA/OpenShell) MicroVM sandbox, which has no network interface of its own; every byte leaves through OpenShell's policy proxy. The policy and provider profiles are in [`deploy/openshell/`](deploy/openshell), and the launcher is `deploy/openshell/run-agent.sh`.

- **Default deny.** The only traffic allowed out is `POST /v1/chat/completions` on Nebius Token Factory and `POST /search` on Tavily, and only from the Python interpreter.
- **Keys stay outside.** The API keys are held by OpenShell. The agent process sees placeholders, and OpenShell substitutes the real key only on the bound endpoint.
- **Measured on 2026-10-14** ([evidence](docs/evaluation/openshell-egress-20261014.json)):
  - The full browser loop ran in the sandbox, from simulated mail to the exported draft, in 53 s.
  - OpenShell logged exactly 5 Nemotron calls and 1 Tavily call as allowed.
  - From inside the running agent sandbox, sending case data to another host was refused and logged as `DENIED`.
  - Calling another path on the allowed Nebius host returned `policy_denied`.
  - Using the Nebius key against the Tavily host returned `credential_endpoint_mismatch`.

## Evaluation

The evaluation is a sealed held-out set of 20 synthetic email pairs, run once. Full method and failures: [docs/evaluation/AGENT_EVAL.md](docs/evaluation/AGENT_EVAL.md).

| | Accuracy | Conflict precision | Conflict recall |
|---|---|---|---|
| **Traceback** (Nemotron + verified quotes + rule) | **18/20** | **6/6** | 6/7 |
| Single Nemotron call answering directly | 17/20 | 7/9 | 7/7 |
| Keyword rules | 8/20 | 2/3 | 2/7 |

The structured agent makes no false accusations. The direct LLM judge accused companies twice where the promise was partial or the email was mixed. The cost is about $0.001 per decision, with a median of 6.5 s. An earlier held-out set exposed a real defect: confirmed opt-outs were not recognised as promises. That set is reported as-is and was not re-run.

## How NVIDIA and Nebius are used

- **Model:** `nvidia/nemotron-3-super-120b-a12b` through the Nebius Token Factory Chat Completions API, with strict JSON-schema structured output.
  - Classification and commitment extraction run with reasoning on; it scored 5/5 against 2/5 with reasoning off in our probe.
  - Drafting and contact selection run with reasoning off.
  - The model choice is documented in [model-probe-20261012.json](docs/evaluation/model-probe-20261012.json).
- **Runtime:** every agent decision in the demo is a live Token Factory call made by the background loop. No responses are cached or replayed.
- **Hosting:** the public demo container ([deploy/hosted](deploy/hosted)) is designed for a Nebius AI Cloud VM.
- **Feedback:** [docs/submission/PLATFORM_FEEDBACK.md](docs/submission/PLATFORM_FEEDBACK.md).

## Try it

**Test build, no installation:** [Open in GitHub Codespaces](https://codespaces.new/YikesYellowPharmakon/traceback).
1. When prompted, enter `NEBIUS_API_KEY` and `TAVILY_API_KEY`. Judges can use the keys in the private testing instructions.
2. Wait for the Traceback tab to open.
3. On **Home**, type a company name and press **Start watching**. Three simulated emails arrive over about 45 seconds, and the agent reads them live with Nemotron.

Each browser session gets a private synthetic workspace, and file uploads are disabled in this mode.

**Container image:**

```sh
docker run --rm -p 8000:8000 -e NEBIUS_API_KEY -e TAVILY_API_KEY -e TRACEBACK_CLOUD_ENABLED=1 \
  -e NEBIUS_MODEL=nvidia/nemotron-3-super-120b-a12b ghcr.io/yikesyellowpharmakon/traceback:latest
```

Then open http://127.0.0.1:8000.

**Run locally** (verified on macOS, Python 3.14, Node 24):

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r backend/requirements.lock
npm --prefix frontend ci && npm --prefix frontend run build
```

Put provider keys in a private file outside the repository, with permissions `0600`:

```
NEBIUS_API_KEY=...
NEBIUS_MODEL=nvidia/nemotron-3-super-120b-a12b
TAVILY_API_KEY=...
```

Start the agent:

```sh
.venv/bin/python scripts/live_local.py --directory ~/.local/share/traceback/demo \
  --provider-config ~/.config/traceback/providers.env --enable-cloud --agent-loop --daily-limit 50
```

Open http://127.0.0.1:8000 and unlock with the token stored in the directory's `local-access.key`. On **Home**, enter a company name to start the simulated inbox. Without keys or `--enable-cloud`, the app runs fully offline: the agent stores mail but makes no calls.

To feed it your own synthetic `.eml`/`.txt` files, start a folder watcher next to it. It only imports files; the running app does the reading:

```sh
PYTHONPATH=backend TRACEBACK_DB_PATH=~/.local/share/traceback/demo/workbench.sqlite \
  .venv/bin/python -m app.worker --synthetic-folder ~/TracebackInbox --goal-id <goal id>
```

## Verify

```sh
.venv/bin/python -m pytest -c backend/pyproject.toml backend/tests -q   # 262 tests
.venv/bin/ruff check --config ruff.toml backend scripts
npm --prefix frontend run test:e2e                                       # 55 browser tests, synthetic data, no cloud
.venv/bin/python scripts/evaluate_agent.py holdout2 --provider-config <file> --enable-cloud --output report.json
```

## Architecture

![Traceback architecture: the agent runs inside an NVIDIA OpenShell sandbox and may only call Nemotron on Nebius Token Factory and Tavily search](docs/media/architecture.svg)

Backend: FastAPI, Pydantic and SQLite. Frontend: React and TypeScript. Contracts: [docs/contracts.md](docs/contracts.md).

## Limits

- **Inputs.** It reads text from `.eml`/`.txt` files you place in a folder. There is no mailbox connection, and HTML-only email is rejected.
- **Account and timing.** These come from email headers, which can be wrong; when they are uncertain, the agent asks you.
- **Evaluation.** The data is synthetic and hand-labelled; see the limitations section of the evaluation.

MIT licence. Use synthetic data in development; never commit real mail or keys.
