#!/bin/sh
# Export the committed tree for the public repository: English materials only, no internal handoffs.
#   scripts/export_public_tree.sh <empty output directory>
set -eu
OUT=${1:?output directory}
mkdir -p "$OUT"
[ -z "$(ls -A "$OUT")" ] || { echo "output directory must be empty" >&2; exit 1; }
git archive HEAD | tar -x -C "$OUT"
cd "$OUT"
rm -rf docs/tasks docs/usability .cursor AGENTS.md CLAUDE.md scripts/vercel-build.sh \
  docs/submission/RULES_CHECK-2026-09-19.md docs/submission/REVIEWER_GUIDE.md
find . -name '*.zh-CN.md' -delete
if grep -rIlE --exclude=export_public_tree.sh '/Users/|@gmail\.com|nvapi-|tvly-' . ; then echo "sensitive pattern found" >&2; exit 1; fi
echo "exported $(find . -type f | wc -l | tr -d ' ') files to $OUT"
