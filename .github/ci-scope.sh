#!/usr/bin/env bash
# Report which CI jobs the changes since the given commit require.
set -euo pipefail

base=$(git rev-parse --verify --quiet --end-of-options "${1:?expected a base commit}^{commit}" || true)
changes=$(mktemp)
trap 'rm -f -- "$changes"' EXIT

full=true
website=true
if [ -n "$base" ] && git diff --name-only --no-renames --ignore-submodules=none -z "$base" HEAD -- >"$changes"; then
  full=false
  website=false
  while IFS= read -r -d '' path; do
    case "$path" in
      benchmarks/m21/*|scripts/m21-ci.ts|test/m21-*|test/tsconfig.m21.json)
        full=true
        website=true
        ;;
      website/*|docs/en/*.md|docs/zh/*.md|docs/assets/*.svg|docs/assets/*.png|docs/assets/*.jpg|docs/assets/*.jpeg|docs/assets/*.webp|docs/assets/*.gif)
        website=true
        ;;
      README.md|CHANGELOG.md|CONTRIBUTING.md|docs/*.md|docs/architecture/source-map.json)
        ;;
      *)
        full=true
        website=true
        ;;
    esac
  done <"$changes"
fi

printf 'full=%s\nwebsite=%s\n' "$full" "$website"
