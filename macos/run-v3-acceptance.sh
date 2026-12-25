#!/bin/zsh
set -eu
cd "${0:A:h}/.."
# Check browser modules in the same strict ESM grammar that WebKit uses.
# Plain node --check file.js may choose script mode before module detection.
if command -v node >/dev/null 2>&1; then
  for module in static/score-v3/**/*.js; do
    if ! node --input-type=module --check < "$module"; then
      print -u2 "V3 browser module syntax error: $module"
      exit 1
    fi
  done
  print "V3 browser module syntax: PASS"
else
  print -u2 "NOTE: Node unavailable; skipping local ESM syntax preflight (WebKit still verifies import)."
fi
root="$PWD/macos/build/v3-acceptance"
app="$root/ScoreV3Acceptance.app"
exe="$app/Contents/MacOS/ScoreV3Acceptance"
mkdir -p "$app/Contents/MacOS" "$root/module-cache"
cat >"$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>ScoreV3Acceptance</string>
<key>CFBundleIdentifier</key><string>local.violin.xianjian.v3.acceptance</string>
<key>CFBundleExecutable</key><string>ScoreV3Acceptance</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSMinimumSystemVersion</key><string>11.0</string>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
PLIST
if [[ ! -x "$exe" || macos/v3-acceptance.swift -nt "$exe" ]]; then
  xcrun swiftc -swift-version 5 -parse-as-library -module-cache-path "$root/module-cache" -framework AppKit -framework WebKit macos/v3-acceptance.swift -o "$exe"
fi
codesign --force --sign - "$app"
if [[ "${1:-}" == "--build-only" ]]; then
  print "Built $exe"
  exit 0
fi
"$exe" normal
uuid=$(uuidgen | tr '[:upper:]' '[:lower:]')
set +e
"$exe" interrupt "$uuid"
result=$?
set -e
if [[ "$result" != 86 ]]; then
  print -u2 "Unexpected interruption exit: $result; test database UUID: $uuid"
  exit 1
fi
"$exe" recover "$uuid"

# Independent process test for the new S3 edit journal.
uuid=$(uuidgen | tr '[:upper:]' '[:lower:]')
set +e
"$exe" history-interrupt "$uuid"
result=$?
set -e
if [[ "$result" != 86 ]]; then
  print -u2 "Unexpected history interruption exit: $result; test database UUID: $uuid"
  exit 1
fi
"$exe" history-recover "$uuid"
