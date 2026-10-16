# Traceback: your privacy agent keeps watching

**Track:** Personal AI

**Built with:** NVIDIA Nemotron 3 Super on Nebius Token Factory, NVIDIA OpenShell, Tavily, FastAPI, SQLite, React

## Inspiration

Opting out works on paper. A company replies "marketing emails will stop", and you move on. When a sale email shows up three weeks later, there is no record, no proof and no time to follow up. Request generators help with the first email. Nobody checks whether the answer is kept.

## What it does

Traceback is a private agent that runs in the background. You tell it what to keep and what should stop for each company, for example *keep receipts and security notices, stop marketing*.

From the mail you give it, it:

- **remembers** each company's promise as a cited fact;
- **compares** every later email against that promise;
- **flags** a possible conflict, quoting both emails word for word;
- **leaves** service mail alone;
- **finds** the company's official privacy contact;
- **drafts** a follow-up for you to approve;
- **tracks** the one-month reply window.

The **Today** screen shows what happened while you were away and only the decisions that need you.

## How we built it

- **A background agent loop with five reusable skills.** Every step is claimed at most once, so a restart never replays a call.
- **Nemotron 3 Super on Nebius Token Factory does the semantic work.**
  - Classifies each email against the user's own categories.
  - Extracts promises, including confirmed opt-outs.
  - Picks the official contact page from Tavily results.
  - Writes the follow-up.
  - Every model output is strict JSON-schema structured output.
- **Code does what must not be guessed.** It rejects any quote not found in the email, decides statuses with a deterministic rule, checks domains, fixes recipients and does the date arithmetic.
- **Permission is explicit.** The agent works only under a standing grant you approve: named purposes, a daily call limit, revocable at any time. Every call leaves an immutable, hashed audit record, and nothing is ever sent to a company automatically.
- **The agent runs inside an NVIDIA OpenShell MicroVM sandbox with no network interface.**
  - Only `POST /v1/chat/completions` on Token Factory and `POST /search` on Tavily may leave.
  - The keys stay in OpenShell's credential store, and the agent sees only placeholders.
  - We verified that exfiltration attempts from inside the running sandbox are denied and logged.

## Challenges

Our first held-out evaluation dropped to 12/20. The model did not treat "you have been unsubscribed" as a promise, because our prompt only described future promises. We kept that result, fixed the cause on development data, wrote a new sealed held-out set, and ran it once.

Final result on that set: **Traceback 18/20, with conflict precision 6/6 (no false accusations).** A single direct Nemotron call scored 17/20 but made 2 false accusations; keyword rules scored 8/20. Each decision costs about $0.001.

Running inside OpenShell surfaced one more real bug. The model named a stop-list entry that did not exist, so the per-goal schema now bounds those indices.

## What we're proud of

- An agent that is useful while you are not looking.
- Being as careful with your data as it asks companies to be: local storage, explicit budgets, a ledger of everything that left, and a sandbox that enforces it.

## What's next

- A read-only connector for one mailbox folder.
- More checks, such as corrected data reappearing.
- A study with real users.

## Try it

- **Test build, no install:** open the repository in GitHub Codespaces and enter the API keys from the private testing instructions. On **Today**, type a company name and press **Start the agent**.
- **Container image:** `ghcr.io/yikesyellowpharmakon/traceback:latest`.
- **Method and evidence:** `docs/evaluation/`.
