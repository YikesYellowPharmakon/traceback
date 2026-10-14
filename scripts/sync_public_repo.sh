#!/bin/sh
# Re-export the public tree into an existing clone of the public repository and commit the difference.
#   scripts/sync_public_repo.sh <public clone> "<commit message>"
set -eu
DEST=${1:?public repository clone}
MSG=${2:?commit message}
TMP=$(mktemp -d)
scripts/export_public_tree.sh "$TMP/tree" >/dev/null
find "$DEST" -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf {} +
cp -R "$TMP/tree/." "$DEST/"
rm -rf "$TMP"
cd "$DEST"
git add -A
git diff --cached --quiet && { echo "public repository already up to date"; exit 0; }
git -c user.name="Ye" -c user.email="304930083+YikesYellowPharmakon@users.noreply.github.com" commit -q -m "$MSG"
git push -q
echo "pushed: $(git log --oneline -1)"
