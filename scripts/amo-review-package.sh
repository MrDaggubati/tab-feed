#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
if ! git diff --quiet HEAD -- extension server Dockerfile Makefile .dockerignore tests scripts LICENSE README.md; then
  echo 'Commit the exact source submitted to Mozilla before exporting.' >&2; exit 1
fi
if [[ -n $(git ls-files --others --exclude-standard -- extension server tests) ]]; then
  echo 'Untracked source files found. Review and commit intended files first.' >&2; exit 1
fi
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
# Only committed source and runtime/test inputs; never export the repository history.
git archive HEAD -- reviewer.mk extension server Dockerfile Makefile .dockerignore tests scripts LICENSE README.md | tar -xf - -C "$stage"
# Reject common credential and generated-state filenames even if accidentally tracked.
if find "$stage" -type f \( -name '.token*' -o -name '.env*' -o -name '*.pem' -o -name '*.key' -o -name '*.xpi' -o -name '.amo-upload-uuid' -o -name 'tabfeed-state.json' -o -name 'local.mk' \) | grep -q .; then
  echo 'Unexpected credential or generated file in export; inspect committed source.' >&2; exit 1
fi
# Source defaults must be the generic loopback configuration, with an empty token.
if ! grep -Eq 'serverUrl: "http://127\.0\.0\.1:8787", token: ""' "$stage/extension/config.js"; then
  echo 'Unexpected extension defaults; inspect extension/config.js.' >&2; exit 1
fi
cp review/REVIEWER.md review/PRIVACY.md "$stage/"
mkdir -p dist
out="$PWD/dist/tab-feed-amo-source.zip"
rm -f "$out"
(cd "$stage" && zip -qr "$out" .)
unzip -tq "$out"
printf 'Review package: %s\nSource commit: %s\n' "$out" "$(git rev-parse HEAD)"
