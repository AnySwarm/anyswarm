#!/bin/sh
set -eu

can_write() {
  directory=$1
  while [ ! -e "$directory" ] && [ ! -L "$directory" ]; do
    directory=${directory%/*}
    directory=${directory:-/}
  done
  [ -d "$directory" ] && [ -w "$directory" ] && [ -x "$directory" ]
}

cleanup() {
  if [ -n "$download" ]; then rm -rf -- "$download"; fi
  if [ -n "$stage" ]; then
    # A signal after activation must leave the active generation intact.
    if [ "$(readlink "$prefix/lib/anyswarm/current" || true)" != "versions/${stage##*/}" ]; then
      rm -rf -- "$stage"
    fi
  fi
}

main() {
  if [ "$#" -ne 0 ]; then
    if [ "$#" -ne 2 ] || [ "$1" != "--archive" ]; then
      printf '%s\n' 'Usage: sh install.sh [--archive /absolute/path/to/package.tgz]' >&2
      exit 2
    fi
    case "$2" in
      /*.tgz) [ -f "$2" ] && archive=$2 ;;
    esac
    if [ "${archive:-}" != "$2" ]; then
      printf '%s\n' 'Use an existing tarball with an absolute path ending .tgz for --archive.' >&2
      exit 2
    fi
  fi
  if ! command -v npm >/dev/null 2>&1 || ! node -e '
    const [major, minor] = process.versions.node.split(".").map(Number);
    process.exit(major > 22 || (major === 22 && minor >= 19) ? 0 : 1);
  ' >/dev/null 2>&1; then
    printf '%s\n' 'Install Node.js 22.19 or later with npm, then run this installer again.' >&2
    printf '%s\n' 'https://nodejs.org/en/download' >&2
    exit 1
  fi

  prefix=$(npm prefix --global)
  if ! can_write "$prefix/bin" || ! can_write "$prefix/lib/anyswarm"; then
    prefix="$HOME/.local"
  fi
  download=
  stage=
  trap cleanup EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM

  version=
  if [ "$#" -eq 0 ]; then
    download=$(mktemp -d)
    curl -fsSL --max-time 30 https://api.github.com/repos/AnySwarm/anyswarm/releases/latest > "$download/release.json"
    version=$(node -e '
      const { tag_name, draft, prerelease } = require(process.argv[1]);
      if (!/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag_name) || draft || prerelease) process.exit(1);
      console.log(tag_name.slice(1));
    ' "$download/release.json")
    filename="luna-shi-anyswarm-$version.tgz"
    release_url="https://github.com/AnySwarm/anyswarm/releases/download/v$version"
    source="$release_url/$filename"
    archive="$download/$filename"
    curl -fsSL --max-time 120 "$source" > "$archive"
    curl -fsSL --max-time 30 "$release_url/SHA256SUMS" > "$download/SHA256SUMS"
    digest=$(awk -v file="$filename" '$2 == file { print $1 }' "$download/SHA256SUMS")
    case "$digest" in
      *[!0-9a-f]*) digest= ;;
    esac
    if [ "${#digest}" -ne 64 ]; then
      printf '%s\n' 'GitHub Release is missing a valid package checksum.' >&2
      exit 1
    fi
  else
    source=$archive
    download=$(mktemp -d)
    archive="$download/candidate.tgz"
    cp -- "$source" "$archive"
    digest=
  fi
  actual=$(node -e '
    const hash = require("node:crypto").createHash("sha256");
    const input = require("node:fs").createReadStream(process.argv[1]);
    input.on("data", chunk => hash.update(chunk));
    input.on("end", () => console.log(hash.digest("hex")));
  ' "$archive")
  if [ -n "$digest" ] && [ "$actual" != "$digest" ]; then
    printf '%s\n' 'The archive SHA-256 does not match the release checksum.' >&2
    exit 1
  fi
  digest=$actual

  mkdir -p -- "$prefix/lib/anyswarm/versions"
  prefix=$(cd "$prefix" && pwd -P)
  stage=$(mktemp -d "$prefix/lib/anyswarm/versions/release-XXXXXXXX")
  npm install --prefix "$stage" --omit=dev --prefer-offline --ignore-scripts --no-audit --no-fund "$archive"
  entry="$stage/node_modules/@anyswarm/core/dist/scripts/anyswarm-installation.js"
  if [ ! -f "$entry" ]; then
    entry="$stage/node_modules/@anyswarm/anyswarm/dist/scripts/anyswarm-installation.js"
  fi
  if [ ! -f "$entry" ]; then
    if [ "$version" = 0.4.0 ] && [ -d "$stage/node_modules/@luna-shi/anyswarm" ] &&
       [ ! -L "$prefix/lib/anyswarm/current" ]; then
      # Pages can publish before the first managed-install release is available.
      npm install --global --prefix "$prefix" --ignore-scripts --no-audit --no-fund "$archive"
      printf 'Installed AnySwarm 0.4.0 at %s/bin/anyswarm\n' "$prefix"
      return
    fi
    printf '%s\n' 'This archive predates the managed installer. Use its versioned installation guide.' >&2
    exit 1
  fi
  host_bins="$stage/node_modules/.bin"
  if [ -x "$host_bins/anyswarm" ] && [ ! -e "$host_bins/anys" ] && [ ! -L "$host_bins/anys" ]; then
    # Keep existing managed prefixes with a short link into .bin usable after rollback.
    ln -s anyswarm "$host_bins/anys"
  fi
  # The published v0.5.0 activator shipped with a GNU flock invocation.
  # Supply the equivalent persistent lock only for that verified archive.
  if [ "$(uname -s)" = Darwin ] && [ "$digest" = 566fa05a3190486a65fb680d566275b1873537f94c9e6d697629383847a45fc9 ]; then
    mkdir "$download/bin"
    cat > "$download/bin/flock" <<'SH'
#!/bin/sh
set -eu
[ "$#" -ge 5 ] && [ "$1" = --exclusive ] && [ "$2" = --timeout ] && [ "$3" = 15 ] || exit 2
shift 3
exec /usr/bin/lockf -k -t 15 "$@"
SH
    chmod 0700 "$download/bin/flock"
    PATH="$download/bin:$PATH" node "$entry" "$prefix" "$stage" "$source" "$digest" "$version"
  else
    node "$entry" "$prefix" "$stage" "$source" "$digest" "$version"
  fi
  stage=
}

main "$@"
