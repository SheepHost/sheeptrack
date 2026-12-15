#!/usr/bin/env bash
# Which parts of the repository a pull request touches, for the ci workflow.
# Writes server=true|false and android=true|false to $GITHUB_OUTPUT.
# - server: the server e2e shards are needed (everything except Android, docs, Markdown and dashboard-only changes).
# - android: the Android tests are needed (the SDK, the shared test vectors, this CI).
# Any event other than pull_request, or a failure to list the files, runs everything.
set -u
out="${GITHUB_OUTPUT:-/dev/stdout}"
all() { printf 'server=true\nandroid=true\n' >> "$out"; exit 0; }

[ "${EVENT:-}" = pull_request ] || all
files=$(git diff --name-only HEAD^1 HEAD) || { echo "cannot list the changed files: running everything"; all; }
[ -n "$files" ] || { echo "no changed file listed: running everything"; all; }

ci='^\.github/(workflows/ci\.yml|scripts/ci-scope\.sh)$'
server=false; android=false
if printf '%s\n' "$files" | grep -Eq "$ci"; then server=true; android=true; fi
# One file outside these paths is enough to need the e2e shards.
if printf '%s\n' "$files" | grep -Evq '^(sdks/android/|docs/|apps/dashboard/)|\.md$'; then server=true; fi
if printf '%s\n' "$files" | grep -Eq '^(sdks/android/|packages/protocol/test-vectors/)'; then android=true; fi

echo "server e2e: $server, Android tests: $android" | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
printf 'server=%s\nandroid=%s\n' "$server" "$android" >> "$out"
