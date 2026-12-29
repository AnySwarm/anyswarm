#!/usr/bin/env bash
# Usage: bash verify.sh /absolute/path/to/trusted-6468b065 /absolute/path/to/new-output
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
ref=${1:?require a trusted checkout}
out=${2:?require a new output directory}
case "$out" in /*) ;; *) echo "Use an absolute output path" >&2; exit 2 ;; esac
node "$here/materialize.mjs" "$ref" "$out"
# One private build tool installation. No postinstall hooks or model traffic.
if [[ -z "${M21_TOOLS:-}" ]]; then
  M21_TOOLS="$out"
  printf '%s\n' '{"private":true}' > "$out/package.json"
  npm install --prefix "$out" --ignore-scripts --no-audit --no-fund --save-exact \
    typescript@7.0.2 @types/node@26.6.5 prettier@3.6.2
fi
[[ "$M21_TOOLS" = /* ]] || exit 2
for side in before direct after; do
  (
    cd "$out/$side"
    if [[ "$M21_TOOLS" != "$out" ]]; then ln -s "$M21_TOOLS/node_modules" node_modules; fi
    "$M21_TOOLS/node_modules/.bin/tsc" -p slice.json
    node --test dist/test/cutover/fidelity/*.test.js
  )
done
node "$here/compare.mjs" "$out"
node "$here/count.mjs" "$out" "$M21_TOOLS" --json > "$out/counts.json"
node "$here/count.mjs" "$out" "$M21_TOOLS"
