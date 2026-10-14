# API and domain contract · 0.3

T01 implements local Goal creation, listing and reading. T04 adds local synthetic evidence import and retrieval. Offline T05/T06/T08/T09 add outbound plans, checked comparisons, drafts and dispatch jobs. Original T03 fixture types remain available; use the new endpoint response types for integration. Real provider behavior remains unverified.

Authoritative Python types: `backend/app/domain/models.py`. Snapshot: `docs/openapi.json`. Generated TypeScript: `frontend/src/api-schema.d.ts`.
Regenerate from the repository root using `.venv/bin/python scripts/export_contracts.py` and `npm --prefix frontend run generate:types`. Runtime relational invariants for future objects are not enforced merely by these schemas.

## Implemented endpoints

| Method | Path | Result |
|---|---|---|
| GET | /api/health | 200: status=ok, stage=T09_offline, cloud=disabled or enabled_requires_plan; service liveness, not provider readiness |
| POST | /api/goals | GoalCreate → 201 Goal; no cloud call or company contact |
| GET | /api/goals | 200 Goal[], newest first; limit 1–100 (default 50), offset >=0 |
| GET | /api/goals/{uuid} | 200 Goal, 404 absent, 422 malformed identifier |

Goal writes require `Content-Type: application/json`; evidence uploads require `application/octet-stream`. All writes require `X-Traceback-Client: local-ui`. This fixed marker prevents simple cross-origin browser submissions; it is NOT an authentication secret or defense against hostile local processes. Origin/Fetch-Site/Host checks complement it. Vite proxies `/api` to loopback port 8000. No wildcard CORS.

GoalCreate example (synthetic):

```json
{
  "company": "Example Shop",
  "account_ref": "synthetic-account",
  "stop_scope": ["Marketing emails"],
  "preserve_scope": ["Account access", "Order receipts", "Security notices"],
  "allowed_sources": []
}
```

Text values: trim surrounding whitespace, 1–500 characters. Scope arrays: 1–20 entries. Sources: empty or `["manual_import"]`; T04 requires `manual_import` for evidence uploads. No mailbox or cloud authorization is implied. The server does not reinterpret scopes or resolve contradictions. Product interpretation follows in later tasks.

Goal adds UUID `id`, `version: 1` and UTC `created_at`. All request objects forbid extra fields. The client cannot set id/version/timestamp/cloud approval. T01 has no update/delete endpoint; future goal changes must preserve versioned history, not overwrite v1.

422 returns `detail: [{loc, type, msg}]` without submitted values or user-controlled field names. `loc` contains only the request source (`body`, `path`, `query`, `header`, or `cookie`), or is empty; `type` is the framework diagnostic code and `msg` is the fixed `Request validation failed`. Raw validator messages and nested locations are not returned. 403 marks rejected origin/client marker; 404 returns `detail: "Goal not found"`. Invalid Host currently uses the middleware's plain-text 400 response. Errors are not parsed into model results. SQL operations use bound parameters. SQLite lives at `TRACEBACK_DB_PATH` or `data/traceback.sqlite` relative to server cwd.

## Reserved domain types for T03 fixture design

| Type | Semantics and future invariant |
|---|---|
| Evidence | id, goal_id, source (eml/txt), provenance (synthetic/user_provided), locator, content_sha256, observed_at, time_basis, subject_ref. Hash identifies content, not authenticity. Missing or untrusted time stays explicit. |
| Commitment | goal/version, source evidence IDs, scope, effective_at, missing_fields, explicit/partial/unclear. Never fill missing scope with assumptions. |
| Observation | goal, evidence, marketing/service/mixed/unknown, confirmed/candidate/unknown subject match. Cross-account evidence must not determine another account's result. |
| CheckResult | company_confirmed/no_conflict_observed/possible_conflict/cannot_check, reason, evidence IDs, rule_version, model_id. Never present “no conflict observed” as legal compliance. |
| Draft | version, recipient_url or null, body, evidence IDs, draft/approved/exported, approved content hash. No “sent” state without a separate sending-evidence workflow. |
| OutboundPlan | goal/version, purpose, provider, payload hash, authorization version, pending/approved/revoked/consumed. Use OutboundDetail and T05 routes for persisted previews and runtime approval. |
| Job | goal, input version, idempotency key, queued/running/succeeded/failed/cancelled, attempts, lease_until. Use DispatchJob and explicit worker command for the implemented queue. |

T03 uses these types in clearly labeled synthetic fixtures. Evidence now has T04 routes; the frontend evidence workflow remains a fixture until integration. Controls for unimplemented actions must say “Demo only” or be disabled with explanation. Do not emulate a successful live API call.

## Planned endpoint groups (not callable)

Goal updates/deletion, automatic model-driven identity or legal-time decisions, autonomous sending and runtime process isolation are not implemented. T05/T06/T08/T09 endpoint groups below are callable locally.

## Current security limits

Synthetic development only. Optional local access protection is implemented; encrypted database, complete process network isolation and real-data deletion are not yet implemented. Write bodies are capped at 64 KiB (JSON/other) or 256 KiB (octet-stream), including chunked requests. SQLite file permissions are restricted to the owner but are not encryption. Cloud is disabled unless TRACEBACK_CLOUD_ENABLED=1; approved plans can then dispatch via fixed provider endpoints. Dependency installation is a separate development network activity. Do not publicly deploy this prototype or use it for real personal data.

## T04 evidence API

All evidence routes are scoped to an existing Goal. Unknown goal/evidence: 404; cross-goal reads: 404. No filesystem path is accepted. The SQLite database stores original bytes and extracted text together; files are not extracted onto disk. Existing T01 databases gain an evidence table at startup.

| Method | Path | Result |
|---|---|---|
| POST | /api/goals/{goal_id}/evidence?filename=confirmation.eml&provenance=synthetic | Raw octet-stream body; 201 EvidenceImportResult on first import, 200 with duplicate=true on repeated content |
| GET | /api/goals/{goal_id}/evidence | EvidenceDetail[]; newest first; limit 1–100 (default 50), offset >=0 |
| GET | /api/goals/{goal_id}/evidence/{evidence_id} | EvidenceDetail including extracted text |
| GET | /api/goals/{goal_id}/evidence/{evidence_id}/text | EvidenceExcerpt; optional start_line (default 1), end_line (default last); inclusive, one-based |
| GET | /api/goals/{goal_id}/evidence/{evidence_id}/original | Exact bytes, application/octet-stream, attachment filename generated from evidence UUID |

Import requirements and semantics:

- `allowed_sources` must include `manual_import`, otherwise 403. Goals without permission cannot be updated yet; create a new goal with the intended sources.
- `provenance=synthetic` is required in this development version. Other values are rejected. This is a caller declaration, not verified provenance; never submit real data under this label.
- `filename` is metadata only: basename, 1–120 characters, no slash/backslash/control characters; case-insensitive .eml or .txt suffix. No path is opened, and the supplied filename is never used as a download header.
- Maximum raw body: 256 KiB, enforced while reading the stream even without Content-Length. No compressed request bodies or multipart uploads. This is an import limit, not a global server resource quota.
- TXT: UTF-8 (optional BOM). EML: first non-attachment text/plain body, MIME transfer encoding and declared charset decoded. Missing charset uses ASCII. HTML-only input is rejected (415); HTML alternatives, attachments and nested message/rfc822 content are omitted. The original still contains omitted parts, available only as a download.
- Empty/invalid content or filename: 422; unsupported format/encoding: 415; oversized content or excessive MIME part headers: 413. Errors do not echo file contents. Failed imports create no evidence.
- Duplicate key is `(goal_id, source, SHA-256 of original bytes)`. Reimport preserves the initial ID, filename and import time, including concurrent requests. Different goals or source formats are distinct evidence; similar text is not deduplicated semantically.
- `content_sha256` identifies original bytes, not authenticity. `imported_at` records local import time. `observed_at` comes only from a single parseable Date header with a known timezone and always has `time_basis=unverified_header`; otherwise null/unknown. This is not proof of receipt, identity or effective time.
- From/To/Subject are unverified header strings. Duplicate header values are omitted; display strings are capped at 2,000 characters. `subject_ref` remains null; attaching a document to a goal does not confirm account identity.
- `text` normalizes CRLF/CR to LF. Lines split on LF, including a final empty line when the text ends in LF. Locator `.../text#L2-L3` identifies this extraction, not raw MIME line numbers; clients use start_line/end_line query parameters to request a range. Out-of-range/reversed ranges return 422. `extractor_version=plain-text-0.1` records extraction rules; full original bytes remain independently retrievable.
- JSON text must render as text nodes, never innerHTML. Original download uses nosniff, attachment disposition and a restrictive CSP. Saving the file and opening it in another application is outside this API's rendering boundary.

No cloud inference, classification, sending, automatic account matching, deletion or worker job is triggered by import. Parser tests prohibit socket connection attempts on the tested path; process-level outbound isolation is still T10.

## T05 outbound plans

Base: `/api/goals/{goal_id}/outbound`. All writes require the local client header. Creation/approval/revocation are local operations; only execute/worker dispatch calls the network, with an approved plan and enabled configured provider.

| Method | Suffix | Input / output |
|---|---|---|
| POST | empty | PlanCreate → 201 OutboundDetail |
| GET | empty | paginated OutboundDetail[], limit 1–100, offset >=0 |
| GET | /{plan_id} | OutboundReceipt with plan and bounded provider result or null |
| POST | /{plan_id}/approve | PlanDecision → updated OutboundDetail |
| POST | /{plan_id}/revoke | PlanDecision → updated OutboundDetail |
| POST | /revoke-all | revoke all pending/approved plans for this goal; returns revoked count and started_calls_recalled=false |
| POST | /{plan_id}/execute | OutboundReceipt; succeeded means transport/JSON response, NOT a validated comparison |

PlanCreate: purpose=analyze and 1–6 clips (`evidence_id`, `start_line`, `end_line`), or purpose=public_company_search and public_company with no clips. Public company must match the goal's company (case-insensitive); never include account names in that field. Each clip is nonempty, <=4,000 characters, belongs to this goal; total JSON <=32,000 UTF-8 bytes. Search sends only the explicit public company plus a fixed query suffix, basic depth, up to 3 results, no generated answer/raw page text.

Analysis sends selected text plus stop/preserve scopes, a fixed system prompt/schema and configured NVIDIA model. It omits account_ref, email headers, filenames, internal IDs, timestamps and unselected text. Email/URL/long-number replacements are HEURISTIC; names, addresses and unusual identifiers may remain. Review the entire payload_json. No anonymization guarantee. Local clip mapping stays in SQLite for citations.

Hash = SHA-256(endpoint + newline + exact payload_json UTF-8). This covers model, system prompt, schema and request parameters; authentication and transport headers are not included in the body preview. The same body bytes are dispatched. Plans cannot be edited. Changes require a new plan and approval. PlanDecision requires the exact payload_sha256 and authorization_version from the latest preview. Approval/revocation/claim each increment that version. Conflicts return 409; nonexistent/cross-goal plans return 404; missing configuration returns 503 without consuming the plan.

Pending → approved → consumed OR pending/approved → revoked. A consumed plan has outcome started/succeeded/failed. Atomic SQLite claim is the dispatch boundary: a revoke that wins before claim blocks the call; after claim, revocation cannot promise cancellation or recall, even if the transport has not yet put bytes on the wire. No automatic retries after claim, including timeout, crash or lost response. An uncertain call can remain started; creating a new plan to retry is a new user decision and may incur another charge.

Provider endpoints are fixed: Nebius https://api.tokenfactory.nebius.com/v1/chat/completions and Tavily https://api.tavily.com/search. Runtime credentials come from process environment; the evaluation CLI also supports an explicitly selected owner-only provider file after preview verification (see EVALUATE_RECEIPTS.zh-CN.md). TRACEBACK_CLOUD_ENABLED defaults off; NEBIUS_MODEL must be explicitly selected from the user's NVIDIA models. No redirects, environment proxies, provider fallback or automatic retry. Connect timeout 5s, per-I/O timeout 20s, elapsed checks while receiving, decoded response <=256 KiB. These are application controls, not OS-enforced egress isolation or a hard process-wide deadline.

## T06 checked comparisons

Base: `/api/goals/{goal_id}/checks`. POST CheckCreate → 201 AnalysisCheck; GET base lists paginated checks; GET /{check_id} reads a single check. A repeated identical comparison request returns the same stored check ID (still HTTP 201). No additional cloud call occurs during comparison.

CheckCreate selects a succeeded analysis plan, commitment_ref and observation_ref (`clip-1` through `clip-6`). same_account_confirmed and chronology_confirmed default false. These are explicit user attestations, NOT model-derived identity/time facts. A different attestation request produces a new immutable check.

Model output must validate as AnalysisCandidates: exactly one item per clip, supported category/commitment enums, valid goal stop-scope indices, and quotes that are nonblank exact substrings of the previewed text. Invalid structure/reference/quote returns fixed 422 errors and saves no check. Referenced source text must still match the redacted snapshot. Citations preserve local original text and previewed text separately; a redacted model quote is not presented as a verbatim original quote.

Rule comparison-0.1 supports only the exact stop scope `Marketing emails` (case-insensitive); other goals yield cannot_check. It requires two distinct documents, both user confirmations, explicit commitment covering the stop scope, and quotes on both sides. A later marketing candidate → possible_conflict; service → no_conflict_observed; mixed/unknown or weak commitment → cannot_check. This verifies provenance and application rules, not semantic truth or legality. No dates/identity are inferred from unverified email headers. Model quality is not established by fixed-response tests.

## T08 contact review and drafts

Under `/api/goals/{goal_id}`:

- POST /contacts/verify: ContactVerify (`search_plan_id`, exact result `url`, `official_domain`, `user_confirmed_official=true`) → 201 VerifiedContact. Requires a succeeded search in this goal, exact URL in results, HTTPS and matching domain (or www), explicit ASCII/punycode DNS labels, no userinfo/backslash/control characters or numeric/hexadecimal final labels, and only the canonical absent port or :443. Unicode hosts are not silently IDNA-mapped. This is structural validation, not DNS resolution or ownership proof. Basis is user_confirmed_search_result, NOT automated proof that the company owns the domain. No page is fetched by this operation. GET /contacts/{contact_id} retrieves the record.
- POST /drafts: DraftCreate (`check_id`, optional `contact_id`) → 201 DraftDetail. Requires possible_conflict. Without a reviewed contact it remains readable but cannot be approved/exported. Template preserves actual goal scopes and includes only the two selected source excerpts. No model-generated recipient or legal allegation.
- GET /drafts and GET /drafts/{draft_id}: paginated list/read.
- POST /drafts/{draft_id}/approve: DraftApproval (`version`, `content_sha256`) → approved DraftDetail. Hash binds recipient_url + newline + exact body. No body edit endpoint; rebuilding creates a new immutable draft with its own ID/approval. Version is 1 until an explicit versioned editing workflow exists.
- POST /drafts/{draft_id}/export: approved text/plain attachment; repeated exports return the same bytes. Status exported is NEVER sent. User is responsible for reviewing and sharing downloaded text. No mail/network call occurs on draft create/approve/export.

## T09 dispatch queue and synthetic folder scanner

POST `/api/goals/{goal_id}/jobs` with JobCreate (`plan_id`) queues an approved plan. Returns 201 DispatchJob; same plan returns the same job. GET base lists paginated jobs; GET /{job_id} retrieves one. No automatic dispatch in the API process.

Run separately: `PYTHONPATH=backend .venv/bin/python -m app.worker --once` or omit --once for a 5-second poll loop. The worker uses TRACEBACK_DB_PATH and the same provider environment. Each claim has a 90-second lease; stale jobs that never claimed outbound may be requeued up to 3 attempts. A consumed plan is never resent. Recovery recognizes recorded success; uncertain/failed dispatch becomes failed. Revoked queued work becomes cancelled. Configuration failure becomes failed, not success. There is no manual retry endpoint; inspect plans before deciding whether a new authorized plan is needed.

Optional scanner: add `--synthetic-folder /absolute/synthetic/path --goal-id UUID`. This explicit runtime option authorizes only synthetic import into a manual_import goal. Scans non-recursively via a held directory descriptor, refuses directory/file symlinks, ignores unsupported suffixes and non-regular files, bounds reads, and rejects files changed during read. Use atomic rename into the folder for completed files; the scanner cannot know an unfinished but temporarily stable file is incomplete. Content hashes prevent repeated imports. Logs contain counts/job IDs/error codes, not filenames or file contents. Scanning never grants cloud permission or triggers new analyses on its own. This is not a personal mailbox connector or a service running while the computer is off.

## Runtime capabilities and public preview

GET `/api/capabilities` → RuntimeCapabilities, no network request and no credential values. mode is local_synthetic or public_synthetic_preview. goal_writes/evidence_import/persistent_storage control local features. Each provider reports configured, preview_available, dispatch_enabled and live_validation=not_recorded. Configuration presence is not proof of API key validity, model availability or model quality. Missing model configuration prevents a Nebius preview; a public-company search preview can be built while cloud is disabled. Every eventual dispatch still requires its own approved plan.

GET `/api/goals/{goal_id}/outbound/audit` returns paginated OutboundAudit records (default 50, limit 1–100). Events: created, approved, revoked, dispatch_started, dispatch_succeeded, dispatch_failed. It stores timestamp, plan/goal ID, authorization version, payload hash and fixed error code, not payload text or secrets. Local SQLite audit is inspectable, not tamper-proof.

`TRACEBACK_PREVIEW=1` is a fixed read-only public fixture mode. It does not initialize or read the configured SQLite database, even if that path contains local data. Only health, capabilities, fixed goal list and fixed goal detail API reads are allowed; all API writes return 403 and other reads return 404. Provider dispatch stays inaccessible regardless of provider configuration. OpenAPI/interactive docs are disabled in preview. Static frontend routes remain available through the deployment entry. This is a source-code boundary, not proof that any deployed URL has received this version. No public deployment was performed in this task.

Frontend integration uses runtime capabilities, not only build-time flags. T07A now disables read-only controls and explains unavailable actions; its separate synthetic demo is not a live model workflow.

## Development-only process isolation experiment

`scripts/check_process_isolation.py` verifies a macOS deny-network policy with real socket attempts and the offline synthetic walkthrough. The policy applies only to its child processes; normal API/worker launches and runtime capabilities are unchanged. This does not establish container isolation, filesystem separation or a provider allowlist. Raw results are in `docs/evaluation/process-isolation-macos.json`. Runtime isolation is now provided by the OpenShell sandbox (`deploy/openshell/`).

## T10B internal relay (review)

`TRACEBACK_TRANSPORT=egress` selects the authenticated fixed internal relay; unavailable configuration fails startup without a direct fallback. The relay verifies the exact endpoint/payload digest and consumes each dispatch UUID once in a separate persistent ledger, including failed provider attempts. It has no raw-data volume. App-side immutable-plan approval remains authoritative; possession of the shared signing key is trusted. No public API schema changes. Optional `TRACEBACK_STATIC_DIR` serves built assets with same-origin CSP and disables interactive API docs. Existing stricter evidence-download CSP is preserved. Container topology has passed static Compose validation only; engine/network behavior remains unverified. See `CONTAINERS.zh-CN.md`.

## T10C loopback access gate (review)

`TRACEBACK_LOCAL_TOKEN_FILE` enables a separate 64-character lowercase hex token; the container app always sets this path. Missing/invalid configured files fail startup. It cannot be combined with public synthetic preview. When enabled, all business reads/writes and static assets require a session or `Authorization: Bearer <token>`; the root page redirects to `/local/unlock`. GET `/api/health` only returns `{"status":"ok"}` without authentication. Interactive schema/docs are disabled. The default direct synthetic development runtime remains unauthenticated unless configured.

GET `/local/unlock` serves the backend access form; POST accepts only a bounded URL-encoded token, sets a random HttpOnly / SameSite=Strict session cookie, then redirects to `/`. POST `/local/lock` revokes that browser session and clears its cookie. Vite proxies `/local` as well as `/api`, preserving same-origin development recovery links and form submissions. Sessions expire after eight hours, are limited to 64, and disappear on process restart. These routes are middleware handled and do not change the generated business schemas. Origin/Host/Fetch-Site checks apply before the gate. Normal writes still need the fixed client marker and all outbound dispatches still need immutable plan approval.

This is a single-process loopback HTTP boundary, not multi-user identity or encryption. Cookies are host-scoped, not port-scoped. Same-user processes, hostile local services and administrators remain outside its protection. Tokens never belong in URLs, frontend storage or logs. See `LOCAL_ACCESS.zh-CN.md` for operation and limitations.

## Provider response acceptance

Nebius response choices/messages must have the expected container types. Requests explicitly ask for identity content encoding; compressed provider and relay responses are rejected before body iteration (`provider_response_encoding_not_allowed` or `egress_response_encoding_not_allowed`). Decoded responses remain bounded at 256 KiB. Provider and model JSON reject duplicate keys, non-finite constants and float overflow; failures persist as `provider_invalid_response` after a dispatch claim and cannot be retried under that plan. Usage retains only finite nonnegative numeric fields: Nebius prompt_tokens/completion_tokens/total_tokens integers, Tavily credits numbers. Missing values stay absent, never become zero cost. Synthetic provider smoke uses the selected runtime transport and exits nonzero on model schema rejection even when transport succeeded. None of these checks establish model semantic accuracy.

## Strict confirmation and index types

Account/chronology confirmations require JSON booleans; official-contact confirmation requires the literal JSON true. Numeric 1 and text such as "yes" are rejected. Model scope indices, selected line numbers, and plan/draft approval versions require JSON integers, excluding booleans, strings and floats. These constraints now match the existing generated boolean/integer schemas; UUID strings remain supported. Invalid input does not create a comparison/contact or change approval state.

## T10D local case archive

POST `/api/goals/{goal_id}/archive` → 200 application/zip attachment. It uses the existing client-marker, origin and optional authentication boundaries; public preview refuses it. A single read transaction includes only this goal, its original evidence bytes and metadata, plans/results/audit, comparisons, contacts, drafts and jobs. It changes no state and makes no provider calls. Unknown goal is 404; record/byte overflow is 413 `case_archive_too_large`; invalid archive record is 409 `case_archive_invalid_record`. Limits: 1,000 records and 20 MiB including ZIP output, with no partial download.

Archive members have server-generated names. `manifest.json` follows CaseArchiveManifest from models.py and the generated `case-archive.schema.json`; its member hashes exclude itself. Metadata is a stored snapshot, not a live view or authenticated proof. This unencrypted ZIP contains original content and is neither sending, revocation, deletion nor a restorable system backup. See `CASE_ARCHIVE.zh-CN.md`. The frontend download control requires explicit confirmation and cancels an in-flight download on goal change; this does not cancel other work or recall any dispatch.

## T15 case-first local review UI

Local Follow-up now opens the latest saved comparison without a write or new attestation. It presents reviewed excerpts before history and draft decisions; full source locators, method metadata, approval metadata and case download remain available through disclosures. A default selection is not a new analysis or approval. All account/timing/contact confirmations, operation locks, immutable draft approvals and export semantics remain unchanged. Local Follow-up has no separate illustrative demo switch; public preview and the Evidence illustration retain their existing boundaries. No API or generated schema changes.

## Agent API (Personal AI plan W1–W3, 2026-10-12)

Source of truth: `backend/app/domain/models.py` (StandingGrant*, AgentEvent, Memory*, SkillInfo, SimulatorStart, DraftText, ContactChoice). Code: `backend/app/agent/`.

- `POST /api/goals/{id}/grants` `{purposes[], daily_limit}` creates the single active standing grant (replaces the previous one). `GET …/grants`, `POST …/grants/{gid}/revoke`. `POST …/outbound/revoke-all` also revokes grants.
- Under a grant the agent creates normal immutable plans and approves them with audit event `approved_by_grant` (`approved_by: standing_grant`, `grant_id`). Daily limit = grant-approved plans per goal per UTC day; optional global cap `TRACEBACK_GLOBAL_DAILY_LIMIT`. A refused approval revokes the unsent plan and emits a `paused` event.
- Purposes: `analyze` (Nemotron, thinking on), `public_company_search` (Tavily), `select_contact` and `draft_followup` (Nemotron, thinking off). Recipients, dates, statuses and excerpts are decided by code.
- `GET /api/activity`, `GET /api/goals/{id}/activity?open_only=`; `POST …/activity/{eid}/resolve`. Events needing the user carry `needs_action=true` and resolve automatically when the user acts (contact verified, draft approved, account/timing confirmed via `POST …/checks`).
- `POST /api/goals/{id}/agent/run` delivers due simulated mail and runs one tick for that goal. `POST …/agent/retry {claim}` releases a failed/interrupted step; the retry creates a new plan, never replays the old one.
- `GET/POST /api/memory`, `PATCH/DELETE /api/memory/{id}`. Users create `preference`/`open_question`; the agent writes `company_fact` (commitments, used as the comparison anchor — deleting it stops comparisons) and `open_question`.
- `GET /api/skills` lists the five skills. `GET /api/goals/{id}/contacts` lists verified contacts.
- `POST /api/goals/{id}/simulator {interval_seconds}` schedules the labelled synthetic scenario `stop_marketing`; requires `manual_import`.
- Comparison rule `comparison-0.2`: possible_conflict only if the earlier clip is an explicit commitment covering scope S, the later clip is marketing and the model names S for it, both confirmations hold (by user or `header_rule`: same To address and later Date header). Partial promises and unnamed scopes stay `cannot_check`.
- Background: `TRACEBACK_AGENT_LOOP=1` runs the loop in the API process (interval `TRACEBACK_AGENT_INTERVAL`, default 3 s); the separate worker also ticks.
