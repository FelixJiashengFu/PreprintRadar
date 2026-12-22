#!/bin/bash
# Build on an Apple Silicon Mac using Command Line Tools and Deno.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ "$(uname -s)-$(uname -m)" == Darwin-arm64 ]] || { echo "Requires macOS arm64" >&2; exit 1; }
export COPYFILE_DISABLE=1
stage=$(mktemp -d "${TMPDIR:-/tmp}/PreprintRadar.XXXXXXXX")
trap 'rm -rf "$stage"' EXIT
version=$(sed -n 's/^export const VERSION = "\(.*\)";/\1/p' src/meta.ts)
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
app="$stage/image/PreprintRadar.app"
bin="$app/Contents/MacOS"
mkdir -p "$bin" "$app/Contents/Resources" dist
sed "s/@VERSION@/$version/g" macos/Info.plist > "$app/Contents/Info.plist"
plutil -lint "$app/Contents/Info.plist"

# Include only the intended static resources, even on external volumes with AppleDouble files.
includes=(--include assets/icon.png)
for file in web/[a-z]*; do includes+=(--include "$file"); done
deno compile --frozen --no-prompt --allow-net --allow-read --allow-write --allow-env --allow-sys \
  --allow-run=/usr/bin/open "${includes[@]}" --output "$bin/radar-service" src/main.ts
codesign --force --sign - "$bin/radar-service"

flags=(-target arm64-apple-macos13)
if [[ "${1:-}" == --test ]]; then
  flags+=(-D SMOKE_TEST tests/MacSmoke.swift)
else
  flags+=(-O)
  icons="$stage/Radar.iconset"
  mkdir "$icons"
  for size in 16 32 128 256 512; do
    sips -z "$size" "$size" assets/icon.png --out "$icons/icon_${size}x${size}.png" >/dev/null
    sips -z "$((size*2))" "$((size*2))" assets/icon.png --out "$icons/icon_${size}x${size}@2x.png" >/dev/null
  done
  iconutil -c icns "$icons" -o "$app/Contents/Resources/Radar.icns"
fi
swiftc "${flags[@]}" macos/[A-Za-z]*.swift -o "$bin/PreprintRadar"
codesign --force --sign - "$app"
codesign --verify --deep --strict --verbose=2 "$app"

if [[ "${1:-}" == --test ]]; then
  RADAR_TEST_BINARY="$bin/radar-service" deno test -A tests/macos_test.ts
  export PREPRINT_RADAR_HOME="$stage/Smoke"
  deno run -A tests/seed_mac.ts
  "$bin/PreprintRadar" | tee "$stage/test.log"
  grep -q "Mac smoke passed" "$stage/test.log"
  exit 0
fi

ln -s /Applications "$stage/image/Applications"
dmg=dist/PreprintRadar-macOS-arm64.dmg
hdiutil create -ov -format UDZO -fs HFS+ -volname PreprintRadar -srcfolder "$stage/image" "$dmg"
hdiutil verify "$dmg"
# Keep an unpacked copy for local testing. The image itself was built on the native filesystem.
rm -rf dist/PreprintRadar.app
ditto --norsrc --noextattr "$app" dist/PreprintRadar.app
shasum -a 256 "$dmg"
