#!/usr/bin/env bash
set -euo pipefail

registry=https://registry.npmjs.org
integrity="sha512-$(openssl dgst -sha512 -binary "$ARCHIVE" | openssl base64 -A)"
registry_state() {
  curl --fail --silent --show-error --connect-timeout 10 --max-time 20 \
    --header 'Accept: application/vnd.npm.install-v1+json' "$registry/@anyswarm%2fcore?publish-check=$(date +%s)" |
    jq -ce --arg version "$VERSION" '
      select(.versions | type == "object") | .versions[$version] as $release | {
        latest: ."dist-tags".latest,
        exists: ($release != null),
        integrity: $release.dist.integrity
      }'
}

state=$(registry_state)
latest=$(jq -r .latest <<< "$state")
published_integrity=$(jq -r '.integrity // empty' <<< "$state")
if ! [[ "$latest" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]; then
  echo "::error::Expected npm latest to point to a stable version."
  exit 1
fi
if [[ "$(printf '%s\n' "$latest" "$VERSION" | sort -V | tail -n 1)" != "$VERSION" ]]; then
  echo "::error::npm latest is already $latest. Refusing to move it to $VERSION."
  exit 1
fi
if [[ $(jq -r .exists <<< "$state") == false ]]; then
  if [[ "$latest" != "$VERSION" ]]; then
    npm publish "$ARCHIVE" --registry "$registry" --access public --tag latest --ignore-scripts
  fi
elif [[ "$published_integrity" != "$integrity" ]]; then
  echo "::error::@anyswarm/core@$VERSION already exists with different bytes."
  exit 1
fi

deadline=$(( SECONDS + 900 ))
for attempt in {1..60}; do
  if state=$(registry_state) && jq -e --arg version "$VERSION" --arg integrity "$integrity" \
    '.latest == $version and .integrity == $integrity' <<< "$state" > /dev/null; then
    echo "Verified @anyswarm/core@$VERSION as npm latest with matching archive integrity."
    exit 0
  fi
  (( SECONDS < deadline )) || break
  sleep 15
done
if jq -e --arg integrity "$integrity" '.integrity == $integrity' <<< "$state" > /dev/null; then
  latest=$(jq -r .latest <<< "$state")
  echo "::error::@anyswarm/core@$VERSION is published with matching integrity, but npm latest is $latest. A maintainer must check and update the dist-tag separately."
else
  echo "::error::The npm archive is still unverified after the registry polling window. Check the version's availability before retrying publication."
fi
exit 1
