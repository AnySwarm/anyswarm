#!/bin/sh
set -eu

package='@anyswarm/core@latest'
archive=''
if [ "$#" -ne 0 ]; then
  if [ "$#" -ne 2 ] || [ "$1" != '--archive' ]; then
    printf '%s\n' 'Usage: sh install.sh [--archive /absolute/path/to/package.tgz]' >&2
    exit 2
  fi
  case "$2" in
    /*.tgz) archive=$2 ;;
  esac
  if [ ! -f "$archive" ]; then
    printf '%s\n' 'Use an existing tarball with an absolute path ending .tgz for --archive.' >&2
    exit 2
  fi
fi

if ! command -v npm >/dev/null 2>&1 || ! node -e '
  const [major, minor] = process.versions.node.split(".").map(Number);
  process.exit(major > 22 || (major === 22 && minor >= 19) ? 0 : 1);
' >/dev/null 2>&1; then
  printf '%s\n' 'Install Node.js 22.19 or later with npm, then run this installer again.' >&2
  exit 1
fi

if [ -n "$archive" ] && ! tar -xOf "$archive" package/package.json | node -e '
  const manifest = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  process.exit(manifest.name === "@anyswarm/core" ? 0 : 1);
' 2>/dev/null; then
  printf '%s\n' 'The archive must contain the @anyswarm/core package.' >&2
  exit 2
fi

prefix=$(npm prefix -g)
npm install -g --prefix "$prefix" --ignore-scripts --no-audit --no-fund "${archive:-$package}"

entry="$prefix/bin/anyswarm"
version=$("$entry" --version)
printf 'Installed AnySwarm %s at %s\n' "$version" "$entry"
if [ "$(command -v anyswarm || true)" != "$entry" ]; then
  printf 'Run %s or put %s/bin first on PATH.\n' "$entry" "$prefix" >&2
fi
