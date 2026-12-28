#!/usr/bin/env bash
# Drop the symbol table of the release binary before it is bundled (48 MB on
# Linux, 72 MB on a Mac), keeping the unstripped one in <target>/symbols/ for
# scripts/crash-symbolize.sh --exe. Stripping moves no code, so the offsets in a
# user's crash.log fit both.
#
# Run by ci-cd.yml's package jobs as Tauri's beforeBundleCommand: after the build
# (and macOS's lipo), before the bundle is made and signed. Dev builds never run
# it. Windows needs none of it: MSVC keeps symbols in a .pdb.
#
#   scripts/strip-release.sh                                 # <target>/release
#   scripts/strip-release.sh universal-apple-darwin/release  # another profile dir
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
. "$ROOT/scripts/lib/brand.sh"

target="${CARGO_TARGET_DIR:-$ROOT/target}"
bin="$target/${1:-release}/$APP_BIN_NAME"
[ -f "$bin" ] || { echo "no release binary at $bin" >&2; exit 1; }

size() { wc -c < "$1" | tr -d ' '; }

mkdir -p "$target/symbols"
cp "$bin" "$target/symbols/$APP_BIN_NAME"
before="$(size "$bin")"
case "$(uname -s)" in
  # Local symbols only: the ones the loader binds by name stay.
  Darwin) strip -x "$bin" ;;
  *) strip "$bin" ;;
esac
echo "stripped $bin: $before -> $(size "$bin") bytes"
