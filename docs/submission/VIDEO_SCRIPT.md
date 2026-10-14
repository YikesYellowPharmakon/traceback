# Demo video script (target 2:50)

Record against the hosted demo or `live_local.py --agent-loop` with real calls. Never cut in cached responses.

| Time | Screen | Voice-over |
|---|---|---|
| 0:00–0:15 | Title card, then the problem: an opt-out reply and a later sale email | "You asked a shop to stop the marketing. They said 'done'. Three weeks later, a sale email. Who notices? Traceback does." |
| 0:15–0:35 | Today screen, empty. Type a company and press **Start the agent**. Agent page shows the permission. | "Traceback is a private agent that runs in the background. I tell it what to keep and what to stop, and I grant it a limited, revocable permission: what it may send, to whom, and how many calls a day." |
| 0:35–1:05 | Activity fills in: promise remembered (quote), receipt kept, sale flagged as a possible conflict | "As mail arrives, NVIDIA Nemotron on Nebius reads each message against my own categories. It remembers the company's promise, with the exact words. The receipt is kept. The sale email contradicts the promise, so it is flagged, quoting both emails." |
| 1:05–1:25 | Needs-you card: official contact found; press **This is their official page** | "It searches the web for the company's official privacy page using only the company name, and Nemotron picks the right result. I confirm it; the agent never guesses a recipient." |
| 1:25–1:50 | Review draft modal, then approve and export | "Nemotron writes the follow-up. The recipient and the evidence excerpts are added by code, not the model. I approve and export. Nothing is ever sent automatically." |
| 1:50–2:10 | Case timeline and Memory; forget the promise | "The case keeps the full timeline. Memory shows everything the agent remembers. I can edit or forget any of it, and forgetting really deletes." |
| 2:10–2:30 | Agent page, then the ledger with payload, hash and audit | "Every call it made is here: the exact payload, a hash, and who approved it, me or my permission. Revoke, and it stops." |
| 2:30–2:50 | Evaluation table and architecture | "On a sealed held-out set, Traceback scored 18 out of 20 with zero false accusations. A single LLM call made two. Each decision costs about a tenth of a cent on Nemotron 3 Super. Traceback: your privacy agent keeps watching, and you approve what leaves." |

Only claim, on screen or in the voice-over, what was shown working in that recording.

## Reproducible draft cut

`scripts/video/` regenerates the cut:

- `narrate.sh` renders the narration from `narration.json` with a macOS voice (draft; a human take replaces it).
- `record.mjs` drives the real UI against a running agent with live calls. It renders the OpenShell card from live `openshell logs` and the evaluation card from `agent-eval-holdout2.json`.
- `assemble.py` cuts scenes and speeds up the waiting scene, which carries an on-screen disclosure.

Draft of 2026-10-14: 2:00, recorded against the agent inside the local OpenShell MicroVM sandbox.
