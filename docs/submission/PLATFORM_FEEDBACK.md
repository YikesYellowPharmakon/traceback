# Feedback on Nebius Token Factory and NVIDIA Nemotron

Everything below was observed while building Traceback between 2026-10-11 and 2026-10-16. The evidence files are in `docs/evaluation/`. We report what we saw, not general impressions.

## What worked well

- **The models list API with `verbose=true`** returned per-token prices for all four NVIDIA models available to our account. We used it to pick a model and to compute exact costs in our evaluation reports.
- **Strict JSON-schema structured output** on `nemotron-3-super-120b-a12b` was dependable. Across roughly 200 evaluation and agent calls, every successful response parsed against our schema. The only content-level rejection was one quote that dropped a line break, which our validator now tolerates.
- **Nemotron 3 Super with reasoning on** was the difference between a toy and a usable agent for our task. On a 5-case probe it was 5/5 with reasoning and 2/5 without, for about 5 s and roughly 1k reasoning tokens per call (`model-probe-20261012.json`, `AGENT_EVAL.md`). At $0.30 / $0.90 per million tokens, a full agent decision cost about $0.001.

## Friction we hit, with suggestions

1. **`nvidia/Nemotron-3_5-Lightning` ignored `response_format: json_schema`.** It emitted free-text reasoning until `max_tokens` (`finish_reason: length`) and returned no parseable JSON on the same request that Nano and Super answered correctly (single probe, 2026-10-12). *Suggestion:* indicate per model in the models list whether strict structured output is supported, or reject the request instead of silently ignoring the schema.
2. **Reasoning control is not obvious.** We switched reasoning with `chat_template_kwargs: {"enable_thinking": false}` (the vLLM convention), which worked on Nano and Super. With reasoning on by default, Nano spent about 1.8k completion tokens on a two-sentence classification. Early on, that consumed a 1,500-token budget and produced incomplete responses (`finish_reason` other than `stop`). *Suggestion:* document the reasoning switch next to the structured-output guide, and say how reasoning tokens count against `max_tokens`.
3. **Temperature 0 with reasoning is not fully repeatable.** Re-running the same 20 development cases changed one or two decisions between runs. That is acceptable, but worth stating in the docs for teams building evaluations.
4. **Model ID conventions differ** (`NVIDIA-Nemotron-3-Nano-30B-A3B`, `nemotron-3-super-120b-a12b`, `Nemotron-3_5-Lightning`). Because IDs are case-sensitive, this caused one configuration mismatch for us. A consistent scheme or aliases would help.
5. **One transient HTTP error** occurred in about 200 calls during evaluation. Our agent never auto-retries a started call, because retrying could duplicate an action, so an idempotency key on Chat Completions would let clients retry safely.

## NVIDIA OpenShell 0.1.4 (macOS 27, Apple Silicon, MicroVM driver)

**What worked well.**

- Provider credential placeholders.
- Per-endpoint REST rules.
- OCSF audit lines.

These were exactly what a privacy agent needs. The sandbox never saw our keys. A wrong path on an allowed host returned a precise `policy_denied`, and reusing one provider's key on another host returned `credential_endpoint_mismatch`. Evidence: `docs/evaluation/openshell-egress-20261014.json`.

**Friction, in the order we hit it.**

1. **No compute driver on a Mac without Docker Desktop.** The gateway service started, then failed with "no compute driver configured and auto-detection found no suitable installed driver". The MicroVM driver ships with the Homebrew formula but is never auto-detected. *Suggestion:* the macOS installer could select `vm` when Docker is absent, or print the TOML line to add.
2. **`e2fsprogs` is a hidden dependency.** The first VM sandbox failed at "Formatting root disk" because `mke2fs` was missing. *Suggestion:* declare `e2fsprogs` as a dependency of the Homebrew formula.
3. **The VM driver could not read local Podman images on macOS.** `--from localhost/<image>` tried `https://localhost/v2/` even with `DOCKER_HOST` pointing at the Podman machine socket. Exporting a rootfs tar worked, but required `allow_driver_config = true`. *Suggestion:* document the Podman machine socket path on macOS, or the tar route, next to the MicroVM driver.
4. **Landlock denials are silent.** Reading `/app` (mode 755) failed with a bare `EACCES` until we added `filesystem_policy.read_only: [/app]`. The sandbox log did not name the denied path. *Suggestion:* emit a filesystem denial event with the path, like the network denials.
5. **`openshell forward start -d` keeps the caller's stdout open.** As a result, `run.sh | tail` never returns. *Suggestion:* detach the background forward's standard streams.

## Nebius AI Cloud (console and CLI 0.12.290)

1. **No tenant behind the login.** A GitHub-federated login that already used Token Factory had no AI Cloud tenant. `nebius profile create` asked for a tenant ID without saying where to find it, and console.nebius.com showed "access forbidden" until the tenant appeared later.
2. **Billing is separate from Token Factory.** Creating the first VM returned a bare `PermissionDenied`, without mentioning billing. The cause was that the tenant had no billing details, even though the same person already had a card on file for Token Factory. Asking a Token Factory customer to add a payment method again stopped us from hosting on AI Cloud. *Suggestion:* reuse the existing payment method, or at least name the missing billing step in the error.
3. **Deprecation warnings on routine commands.** `nebius iam tenant list` and `nebius iam project list` print deprecation warnings, and the replacement `iam v2` commands are needed for basic discovery.

## Tavily (bonus partner)

Basic search with the company name returned the official privacy page as a top result for our test company. The `usage` field was absent from basic-search responses, so our per-call cost reports show search usage as unknown.
