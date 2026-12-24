#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP_NAME="DevDock"
APP_VERSION="$(grep -E 'AppVersion\s*=' "${ROOT_DIR}/internal/config/config.go" | sed -E 's/.*"([^"]+)".*/\1/')"
APP_VERSION="${APP_VERSION:-0.2.30}"
BUNDLE_ID="com.devdock.desktop"
ARCH="$(uname -m)"
OUT_DIR="${ROOT_DIR}/bin"
APP_DIR="${OUT_DIR}/${APP_NAME}.app"
DMG_PATH="${OUT_DIR}/${APP_NAME}-macOS-${ARCH}.dmg"
DMG_STAGE="${OUT_DIR}/.dmg_stage"
ICONSET_DIR="${OUT_DIR}/.AppIcon.iconset"

echo "==> [1/4] Building latest DevDock binary..."
cd "${ROOT_DIR}"
make build

echo "==> [2/4] Generating macOS AppIcon.icns..."
rm -rf "${ICONSET_DIR}"
mkdir -p "${ICONSET_DIR}"

# Generate a clean 1024x1024 PNG icon using pure Python stdlib (zlib + struct)
python3 - <<'PY' "${ICONSET_DIR}/icon_1024.png"
import math, struct, sys, zlib

out_path = sys.argv[1]
size = 1024

def chunk(tag, data):
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

def inside_rounded_rect(x, y, x0, y0, x1, y1, r):
    if x < x0 or x > x1 or y < y0 or y > y1:
        return False
    cx = min(max(x, x0 + r), x1 - r)
    cy = min(max(y, y0 + r), y1 - r)
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r

def in_diamond(px, py, cx, cy, hw, hh):
    return (abs(px - cx) / hw + abs(py - cy) / hh) <= 1.0

def in_layer_stroke(px, py, cx, cy, hw, hh, thickness):
    d = abs(px - cx) / hw + abs(py - cy) / hh
    return (1.0 - thickness) <= d <= (1.0 + thickness) and py >= cy - 4

raw = bytearray()
for y in range(size):
    raw.append(0)
    ny = y / (size - 1)
    for x in range(size):
        nx = x / (size - 1)
        if not inside_rounded_rect(x, y, 80, 80, 944, 944, 210):
            raw.extend((0, 0, 0, 0))
            continue

        # Smooth blue gradient matching DevDock accent (#2563eb -> #1d4ed8 -> #0f172a)
        t = (nx * 0.45 + ny * 0.55)
        r = int(59 * (1 - t) + 29 * t)
        g = int(130 * (1 - t) + 78 * t)
        b = int(246 * (1 - t) + 216 * t)

        # Stacked Layers glyph (white)
        white = False
        if in_diamond(x, y, 512, 370, 250, 128):
            white = True
        elif in_layer_stroke(x, y, 512, 488, 250, 128, 0.14):
            white = True
        elif in_layer_stroke(x, y, 512, 606, 250, 128, 0.14):
            white = True

        if white:
            raw.extend((248, 250, 252, 255))
        else:
            raw.extend((r, g, b, 255))

png = b"\x89PNG\r\n\x1a\n"
png += chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
png += chunk(b"IDAT", zlib.compress(bytes(raw), 6))
png += chunk(b"IEND", b"")
with open(out_path, "wb") as f:
    f.write(png)
PY

for px in 16 32 128 256 512; do
  sips -z "${px}" "${px}" "${ICONSET_DIR}/icon_1024.png" --out "${ICONSET_DIR}/icon_${px}x${px}.png" >/dev/null
  px2=$((px * 2))
  sips -z "${px2}" "${px2}" "${ICONSET_DIR}/icon_1024.png" --out "${ICONSET_DIR}/icon_${px}x${px}@2x.png" >/dev/null
done
rm -f "${ICONSET_DIR}/icon_1024.png"

echo "==> [3/4] Compiling native WKWebView shell & assembling ${APP_NAME}.app..."
rm -rf "${APP_DIR}"
mkdir -p "${APP_DIR}/Contents/MacOS" "${APP_DIR}/Contents/Resources"

iconutil -c icns "${ICONSET_DIR}" -o "${APP_DIR}/Contents/Resources/AppIcon.icns"
rm -rf "${ICONSET_DIR}"

cp "${OUT_DIR}/devdock" "${APP_DIR}/Contents/Resources/devdock"
chmod +x "${APP_DIR}/Contents/Resources/devdock"

swiftc -O \
  -framework Cocoa \
  -framework WebKit \
  "${ROOT_DIR}/scripts/macos/DevDockApp.swift" \
  -o "${APP_DIR}/Contents/MacOS/${APP_NAME}"
chmod +x "${APP_DIR}/Contents/MacOS/${APP_NAME}"

cat > "${APP_DIR}/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>${APP_NAME}</string>
  <key>CFBundleDisplayName</key>
  <string>${APP_NAME}</string>
  <key>CFBundleIdentifier</key>
  <string>${BUNDLE_ID}</string>
  <key>CFBundleVersion</key>
  <string>${APP_VERSION}</string>
  <key>CFBundleShortVersionString</key>
  <string>${APP_VERSION}</string>
  <key>CFBundleExecutable</key>
  <string>${APP_NAME}</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>CFBundleDocumentTypes</key>
  <array>
    <dict>
      <key>CFBundleTypeName</key>
      <string>Markdown &amp; Text Documents</string>
      <key>CFBundleTypeRole</key>
      <string>Editor</string>
      <key>LSHandlerRank</key>
      <string>Alternate</string>
      <key>LSItemContentTypes</key>
      <array>
        <string>net.daringfireball.markdown</string>
        <string>public.plain-text</string>
        <string>public.text</string>
        <string>public.source-code</string>
        <string>public.json</string>
        <string>public.yaml</string>
        <string>public.xml</string>
        <string>public.shell-script</string>
        <string>public.comma-separated-values-text</string>
      </array>
      <key>CFBundleTypeExtensions</key>
      <array>
        <string>md</string>
        <string>markdown</string>
        <string>txt</string>
        <string>log</string>
        <string>json</string>
        <string>yaml</string>
        <string>yml</string>
        <string>sql</string>
        <string>conf</string>
        <string>ini</string>
        <string>env</string>
        <string>sh</string>
        <string>go</string>
        <string>ts</string>
        <string>tsx</string>
        <string>js</string>
        <string>jsx</string>
        <string>py</string>
        <string>xml</string>
        <string>html</string>
        <string>css</string>
        <string>csv</string>
      </array>
    </dict>
  </array>
</dict>
</plist>
PLIST

# Ad-hoc sign so macOS Gatekeeper handles it smoothly locally
codesign --force --deep --sign - "${APP_DIR}" >/dev/null 2>&1 || true

echo "==> [4/4] Packaging ${DMG_PATH}..."
rm -rf "${DMG_STAGE}" "${DMG_PATH}"
mkdir -p "${DMG_STAGE}"
cp -R "${APP_DIR}" "${DMG_STAGE}/"
ln -s /Applications "${DMG_STAGE}/Applications"

hdiutil create -volname "${APP_NAME}" -srcfolder "${DMG_STAGE}" -ov -format UDZO "${DMG_PATH}" >/dev/null
rm -rf "${DMG_STAGE}"

echo "Done!"
ls -lh "${APP_DIR}" "${DMG_PATH}"
