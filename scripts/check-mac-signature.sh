#!/usr/bin/env bash
# Check the signature of the app inside the universal .dmg that was just built,
# the one a user gets. A bundle whose seal is missing or broken is what macOS
# calls "damaged"; without the entitlements the hardened runtime refuses
# WebKit's JIT and the microphone. macOS only. Run from the repository root by
# ci-cd.yml (package-macos) and mac-installs.yml (dmg).
set -euo pipefail

# Only one of these roots exists (rust-cache redirects CARGO_TARGET_DIR to the
# project root), and find exits 1 on the missing one.
dmg="$(find src-tauri/target target -path '*/universal-apple-darwin/release/bundle/dmg/*universal.dmg' -print -quit 2>/dev/null || true)"
[ -n "$dmg" ] || { echo "no universal .dmg was built" >&2; exit 1; }
work="$(mktemp -d)"
mnt="$work/mnt"
mkdir "$mnt"
hdiutil attach "$dmg" -nobrowse -readonly -mountpoint "$mnt"
trap 'hdiutil detach "$mnt" -force' EXIT
app="$(find "$mnt" -maxdepth 1 -name '*.app' -print -quit)"
[ -n "$app" ] || { echo "no .app in $dmg" >&2; exit 1; }
codesign --verify --deep --strict --all-architectures --verbose=2 "$app"
codesign --display --entitlements - --xml "$app" > "$work/entitlements.xml"
for entitlement in com.apple.security.cs.allow-jit com.apple.security.device.audio-input; do
  grep -q "$entitlement" "$work/entitlements.xml" || { echo "the app lacks $entitlement" >&2; exit 1; }
done
echo "signature and entitlements are in place: $dmg"
