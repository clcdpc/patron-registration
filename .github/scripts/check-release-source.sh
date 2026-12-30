#!/usr/bin/env bash
set -euo pipefail

# Run on the checked-out event commit, and again after the environment wait.
expected="$(git rev-parse "${GITHUB_SHA}^{commit}")"
git fetch --force --no-tags origin \
  "refs/tags/${GITHUB_REF_NAME}:refs/remotes/origin/release-tag-check" \
  "+refs/heads/master:refs/remotes/origin/master"
if [[ "$(git rev-parse HEAD)" != "$expected" ||
      "$(git rev-parse 'refs/remotes/origin/release-tag-check^{commit}')" != "$expected" ]]; then
  echo "The checkout or current release tag differs from the event commit." >&2
  exit 1
fi
if ! git merge-base --is-ancestor "$expected" refs/remotes/origin/master; then
  echo "The release commit is outside current origin/master." >&2
  exit 1
fi
