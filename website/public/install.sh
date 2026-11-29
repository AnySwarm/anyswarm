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

main() {
  archive=https://github.com/LuNa-shi/murm/releases/latest/download/luna-shi-murm.tgz
  if [ "$#" -ne 0 ]; then
    if [ "$#" -ne 2 ] || [ "$1" != "--archive" ]; then
      printf '%s\n' 'Usage: sh install.sh [--archive /absolute/path/to/package.tgz]' >&2
      exit 2
    fi
    case "$2" in
      /*.tgz) [ -f "$2" ] && archive=$2 ;;
    esac
    if [ "$archive" != "$2" ]; then
      printf '%s\n' 'Use an existing tarball with an absolute path for --archive.' >&2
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

  checksum=
  if [ "$#" -ne 0 ]; then
    checksum=$(node -e '
      const hash = require("node:crypto").createHash("sha256");
      const stream = require("node:fs").createReadStream(process.argv[1]);
      stream.on("data", chunk => hash.update(chunk));
      stream.on("end", () => console.log(hash.digest("hex")));
    ' "$archive")
  fi

  prefix=$(npm prefix --global)
  modules=$(npm root --global)
  if ! can_write "$prefix/bin" || ! can_write "$modules/@luna-shi"; then
    prefix="$HOME/.local"
  fi
  npm install --global --prefix "$prefix" --ignore-scripts --allow-remote=root "$archive"

  installed="$prefix/bin/murm"
  package_root="$(npm root --global --prefix "$prefix")/@luna-shi/murm"
  # Old releases do not implement --version. Read the installed package metadata.
  version=$(node -e 'console.log(require(process.argv[1]).version)' "$package_root/package.json")
  printf 'Installed murm %s at %s\n' "$version" "$installed"
  printf 'Package root: %s\nInstall source: %s\n' "$package_root" "$archive"
  if [ -n "$checksum" ]; then
    printf 'Archive SHA-256: %s\n' "$checksum"
  fi

  if [ "$(command -v murm || true)" != "$prefix/bin/murm" ]; then
    printf '%s\n' 'To run the installed CLI in this shell, add its bin directory to PATH:' >&2
    if [ "$prefix" = "$HOME/.local" ]; then
      printf '%s\n' '  export PATH="$HOME/.local/bin:$PATH"' >&2
    else
      quoted_bin=$(printf '%s' "$prefix/bin" | sed "s/'/'\\\\''/g")
      printf "  export PATH='%s':\$PATH\n" "$quoted_bin" >&2
    fi
  fi
}

main "$@"
