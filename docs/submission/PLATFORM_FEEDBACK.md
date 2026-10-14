# Feedback on Nebius Token Factory and NVIDIA Nemotron

Everything below was observed while building Traceback between 2026-10-11 and 2026-10-12. The evidence files are in `docs/evaluation/`. We report what we saw, not general impressions.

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

## Tavily (bonus partner)

Basic search with the company name returned the official privacy page as a top result for our test company. The `usage` field was absent from basic-search responses, so our per-call cost reports show search usage as unknown.
