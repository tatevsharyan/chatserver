#!/usr/bin/env bash
# Publishes `main` to the public GitHub mirror.
#
# The internal repo keeps its original commits. The mirror gets a rewritten
# copy of the same history:
#   - author and committer email -> the GitHub noreply address
#   - internal references (a person's name in the requirements credit, the
#     internal GitLab hostname) stripped from the docs of old commits
# The rewrite is deterministic (same input, same hashes), so every run after
# the first is a plain fast-forward push. Nothing is force-pushed.
#
#   scripts/mirror-github.sh            # rewrite, verify, push
#   DRY_RUN=1 scripts/mirror-github.sh  # rewrite and verify only
#
# Bash 3.2 compatible (macOS). Needs git and perl.
set -euo pipefail

GITHUB_URL=${GITHUB_URL:-https://github.com/tatevsharyan/chatserver.git}
MIRROR_EMAIL=${MIRROR_EMAIL:-tatevsharyan@users.noreply.github.com}
# Must never appear in the mirror (checked after the rewrite, extended regex):
# the corporate mail/Git domain and the personal credit in the requirements line.
# The event name itself (an AI Code Jam) is fine.
# Case-sensitive on purpose: "shared by server and web" is fine, a capitalised
# first + last name after "shared by" is not.
FORBIDDEN=${FORBIDDEN:-'[Dd][Aa][Tt][Aa][Aa][Rr][Tt]\.[Cc][Oo][Mm]|shared by [A-Z][a-z]+ [A-Z][a-z]+'}

ROOT=$(git rev-parse --show-toplevel)
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

# Generic patterns on purpose: this script is public too.
cat >"$WORK/sanitize.pl" <<'PERL'
s/ \(shared by [^()\n]*? in the AI Code Jam chat\)/ (shared in the AI Code Jam chat)/g;
s/corporate GitLab \(`gitlab\.[a-z0-9.-]+`\)/corporate GitLab/g;
s/`gitlab\.[a-z0-9-]+\.[a-z]+`/corporate GitLab/g;
s/gitlab\.[a-z0-9-]+\.com/corporate GitLab/g;
PERL

echo "Cloning main into a scratch copy…"
git clone -q --no-local --single-branch --branch main "$ROOT" "$WORK/repo"
cd "$WORK/repo"

echo "Rewriting history for the mirror…"
export MIRROR_EMAIL SANITIZE="$WORK/sanitize.pl"
FILTER_BRANCH_SQUELCH_WARNING=1 git filter-branch -f \
  --env-filter 'export GIT_AUTHOR_EMAIL="$MIRROR_EMAIL" GIT_COMMITTER_EMAIL="$MIRROR_EMAIL"' \
  --tree-filter 'for f in DESIGN.md CLAUDE.md README.md; do if [ -f "$f" ]; then perl -0pi "$SANITIZE" "$f"; fi; done' \
  main >/dev/null

echo "Verifying…"
if git log --format='%an %ae %cn %ce%n%B' main | grep -qE "$FORBIDDEN"; then
  echo "ABORT: forbidden text in commit metadata" >&2
  exit 1
fi
if [ -n "$(git rev-list main | while read -r c; do git grep -lE "$FORBIDDEN" "$c" -- . 2>/dev/null; done)" ]; then
  echo "ABORT: forbidden text in file contents of some commit:" >&2
  git rev-list main | while read -r c; do git grep -lE "$FORBIDDEN" "$c" -- . 2>/dev/null; done | head >&2
  exit 1
fi
SRC_TREE=$(git -C "$ROOT" rev-parse main^{tree})
DST_TREE=$(git rev-parse main^{tree})
if [ "$SRC_TREE" != "$DST_TREE" ]; then
  echo "Note: the latest commit differs from internal main (docs at HEAD still had internal references)."
fi
echo "OK: $(git rev-list --count main) commits, all as $MIRROR_EMAIL, no internal references."

if [ "${DRY_RUN:-}" = "1" ]; then
  echo "Dry run: not pushing. Mirror head would be $(git rev-parse --short main)."
  exit 0
fi
echo "Pushing to ${GITHUB_URL}..."
git push "$GITHUB_URL" main:main
