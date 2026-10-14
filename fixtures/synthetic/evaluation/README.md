# Synthetic development evaluation cases

All documents and labels in `cases.json` were authored for this project. No real emails, accounts, companies or personal exports were used. The fixtures are covered by the repository license.

The 12 `application_rules` cases supply fixed extraction candidates and expected application decisions. Three `output_integrity` cases deliberately supply invalid candidates. One `semantic_challenge` deliberately supplies a wrong category with a valid quote; its desired semantic result differs from the current application behavior. Do not count it as solved because its behavior is reproducible.

This is a development set, not a held-out model benchmark. Candidate annotations are inputs to a stub, not model predictions. Expected decisions are read only by the scorer. Run `scripts/evaluate_offline.py` from the repository root; see `docs/evaluation/README.md` for denominators, limitations and the current report.
