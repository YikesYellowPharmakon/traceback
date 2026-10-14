# Agent evaluation: does the background agent decide correctly?

Date: 2026-10-12. Model: `nvidia/nemotron-3-super-120b-a12b` on Nebius Token Factory. Runner: `scripts/evaluate_agent.py`. Data: `fixtures/synthetic/agent-eval/` (hand-authored synthetic email pairs, committed before each run).

## What is measured

Each case is an earlier company email, a later email, and the user's stop list. The question is the agent's final status:

- `possible_conflict`: the company explicitly stopped a category, and a later email belongs to it.
- `no_conflict_observed`: the later email is a service message the user wanted to keep.
- `cannot_check`: vague or partial promise, mixed or unclear content, or no promise.

Account and timing confirmations are fixed to true, so only the semantic decision is measured.

There are three arms, all on the same input:

| Arm | What it is |
|---|---|
| keyword | Generic English marketing/service/opt-out lexicons, then the same comparison rule. No model. |
| llm_only | One Nemotron call that answers the status directly, with no quotes, validation or rule. |
| system | Traceback: immutable plan → approval → dispatch → verbatim-quote validation → deterministic rule `comparison-0.2`. |

## Final results (held-out set 2, sealed, run once)

| Arm | Accuracy | Conflict precision | Conflict recall | False alarms on service mail |
|---|---|---|---|---|
| **system** | **18/20** | **6/6** | 6/7 | 0/7 |
| llm_only | 17/20 | 7/9 | 7/7 | 0/7 |
| keyword | 8/20 | 2/3 | 2/7 | 1/7 |

Cost and latency for the system arm: about $0.0012 per case (12.5k prompt and 21.8k completion tokens for 20 cases). Median 6.5 s, maximum 10.8 s per decision, with reasoning on.

The system misses:

- **k14** ("Your workspace has new activity"): read as service, expected unknown.
- **k15** (a Spanish opt-out confirmation): the promise was not recognised, so the result is a safe `cannot_check` rather than an accusation.

The single judge made two false accusations:

- **k08**: a mixed receipt with an offer.
- **k09**: a single-newsletter unsubscribe treated as stopping all marketing.

**Reading:** structure and verification trade one missed conflict for zero false accusations, and every claim the agent makes is backed by a verbatim quote from the user's own mail. For a tool that drafts complaints to companies, a false accusation is the costlier error. Keywords do not generalise beyond the wording they were written for.

## How we got here, including the failures

1. **Dev v1:** system 19/20, llm_only 16/20, keyword 17/20.
2. **Held-out set 1 (run once):** system 12/20, llm_only 17/20, keyword 9/20. Two causes:
   - The prompt only treated *future* promises ("will stop") as commitments, so confirmed opt-outs ("we have removed you", "you're unsubscribed") were ignored.
   - One real quote was rejected because the model dropped a line break.

   This set is spent and was not re-run. Its report is `agent-eval-holdout-v1.json`.
3. **Fixes on dev only**, as dev v2–v5:
   - Confirmed opt-outs count as commitments.
   - Quote validation ignores whitespace but still requires the same characters in order.
   - A service message is reported as kept even with no promise on file.
   - Promise coverage and the message's own category are now two separate schema fields, after the model traded one off against the other in a single field.
   - Any email classified as marketing counts as an instance of a stop entry literally named "Marketing / Promotional / Advertising emails"; other scopes, such as Newsletters, must still be named by the model.

   Dev v5: system 18/20 (7/7 precision, 7/7 recall).
4. **Held-out set 2** was written and committed after the fixes and before any run (`holdout2.json`), then run once: the final results above.

## Changes after evaluation

2026-10-14: running inside OpenShell exposed a model output naming a stop-list index that does not exist. The request schema now bounds indices to each goal's stop list; out-of-range message indices are dropped, while commitment indices are still rejected. No error of this type occurred in the evaluation runs above, and they were not re-run.

## Limitations

- About 60 cases total, all synthetic and written by the developer, so the expected labels are one person's judgement.
- Policy and terms notices proved ambiguous: d07 and d20 are mirror cases with opposite labels, and they were excluded from held-out set 2.
- Temperature 0 with reasoning on is still not fully deterministic; repeated dev runs differed by one or two cases.
- Account and timing are fixed to true here. In the product they come from mail headers or from the user.
- This measures the decision, not the quality of drafts or contact selection.
