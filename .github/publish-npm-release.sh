#!/usr/bin/env bash
set -euo pipefail

registry=https://registry.npmjs.org
channel=${DIST_TAG:-latest}
script_directory=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
node "$script_directory/release-plan.mjs" validate "$VERSION" "$channel"
other_channel=next
if [[ "$channel" == next ]]; then other_channel=latest; fi
integrity="sha512-$(openssl dgst -sha512 -binary "$ARCHIVE" | openssl base64 -A)"
registry_state() {
  curl --fail --silent --show-error --connect-timeout 10 --max-time 20 \
    --header 'Accept: application/vnd.npm.install-v1+json' "$registry/@anyswarm%2fcore?publish-check=$(date +%s)" |
    jq -ce --arg version "$VERSION" --arg channel "$channel" --arg other "$other_channel" '
      select(.versions | type == "object") | .versions[$version] as $release | {
        latest: ."dist-tags".latest,
        selected: ."dist-tags"[$channel],
        other: ."dist-tags"[$other],
        exists: ($release != null),
        integrity: $release.dist.integrity
      }'
}

state=$(registry_state)
latest=$(jq -r .latest <<< "$state")
selected=$(jq -r '.selected // empty' <<< "$state")
original_other=$(jq -r '.other // empty' <<< "$state")
published_integrity=$(jq -r '.integrity // empty' <<< "$state")
if ! [[ "$latest" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]; then
  echo "::error::Expected npm latest to point to a stable version."
  exit 1
fi
if [[ -n "$selected" ]]; then
  comparison=$(node "$script_directory/release-plan.mjs" compare "$selected" "$VERSION")
  if [[ "$comparison" == 1 ]]; then
    echo "::error::npm $channel is already $selected. Refusing to move it to $VERSION."
    exit 1
  fi
fi
if [[ "$channel" == next && $(node "$script_directory/release-plan.mjs" compare "$latest" "$VERSION") != -1 ]]; then
  echo "::error::The next candidate must be newer than npm latest ($latest)."
  exit 1
fi
if [[ $(jq -r .exists <<< "$state") == false ]]; then
  if [[ "$selected" != "$VERSION" ]]; then
    if ! npm publish "$ARCHIVE" --registry "$registry" --access public --tag "$channel" --ignore-scripts; then
      echo "::warning::npm publish failed or its receipt was lost. Checking the registry before any retry."
    fi
  fi
elif [[ "$published_integrity" != "$integrity" ]]; then
  echo "::error::@anyswarm/core@$VERSION already exists with different bytes."
  exit 1
fi

deadline=$(( SECONDS + 900 ))
for attempt in {1..60}; do
  if state=$(registry_state); then
    if [[ $(jq -r '.other // empty' <<< "$state") != "$original_other" ]]; then
      echo "::error::npm $other_channel changed during $channel publication. Check the registry before retrying."
      exit 1
    fi
    if jq -e --arg version "$VERSION" --arg integrity "$integrity" \
      '.selected == $version and .integrity == $integrity' <<< "$state" > /dev/null; then
      echo "Verified @anyswarm/core@$VERSION as npm $channel with matching archive integrity."
      exit 0
    fi
  fi
  (( SECONDS < deadline )) || break
  sleep 15
done
if jq -e --arg integrity "$integrity" '.integrity == $integrity' <<< "$state" > /dev/null; then
  selected=$(jq -r '.selected // "unset"' <<< "$state")
  echo "::error::@anyswarm/core@$VERSION is published with matching integrity, but npm $channel is $selected. A maintainer must check and update the dist-tag separately."
else
  echo "::error::The npm archive is still unverified after the registry polling window. Check the version's availability before retrying publication."
fi
exit 1
