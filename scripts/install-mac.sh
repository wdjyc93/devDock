#!/usr/bin/env bash
set -euo pipefail

# DevDock macOS 一键安装 / 升级脚本（自动清除 Gatekeeper 隔离属性，避免“无法验证开发者/已损坏”拦截）
# 用法：
#   curl -fsSL https://raw.githubusercontent.com/wdjyc93/devDock/main/scripts/install-mac.sh | bash
# 指定版本：
#   curl -fsSL https://raw.githubusercontent.com/wdjyc93/devDock/main/scripts/install-mac.sh | bash -s -- v0.2.43

REPO="wdjyc93/devDock"
APP_NAME="DevDock"
TARGET_APP="/Applications/${APP_NAME}.app"
VERSION="${1:-latest}"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "错误：此脚本仅适用于 macOS。" >&2
  exit 1
fi

# 若用户终端未设置代理，尝试自动读取 macOS 系统 HTTP/HTTPS 代理，避免 GitHub 下载过慢
if [[ -z "${HTTPS_PROXY:-}" && -z "${https_proxy:-}" && -z "${ALL_PROXY:-}" ]]; then
  if command -v scutil >/dev/null 2>&1; then
    PROXY_INFO="$(scutil --proxy 2>/dev/null || true)"
    HTTPS_EN="$(printf '%s\n' "$PROXY_INFO" | awk '/HTTPSEnable/{print $3; exit}')"
    HTTPS_HOST="$(printf '%s\n' "$PROXY_INFO" | awk '/HTTPSProxy/{print $3; exit}')"
    HTTPS_PORT="$(printf '%s\n' "$PROXY_INFO" | awk '/HTTPSPort/{print $3; exit}')"
    if [[ "$HTTPS_EN" == "1" && -n "$HTTPS_HOST" && -n "$HTTPS_PORT" ]]; then
      export HTTPS_PROXY="http://${HTTPS_HOST}:${HTTPS_PORT}"
      export HTTP_PROXY="http://${HTTPS_HOST}:${HTTPS_PORT}"
    fi
  fi
fi

API_URL="https://api.github.com/repos/${REPO}/releases/latest"
if [[ "$VERSION" != "latest" ]]; then
  [[ "$VERSION" == v* ]] || VERSION="v${VERSION}"
  API_URL="https://api.github.com/repos/${REPO}/releases/tags/${VERSION}"
fi

echo "==> [1/4] 正在获取 DevDock (${VERSION}) 发布信息..."
RELEASE_JSON="$(curl -fsSL -H "Accept: application/vnd.github+json" -H "User-Agent: DevDock-Installer" "$API_URL")"

read -r TAG_NAME DMG_URL DMG_NAME < <(python3 -c '
import json, sys
data = json.loads(sys.stdin.read())
tag = data.get("tag_name", "")
assets = data.get("assets", [])
dmg = next((a for a in assets if str(a.get("name", "")).lower().endswith(".dmg")), None)
if not dmg:
    sys.exit(1)
print(tag, dmg["browser_download_url"], dmg["name"])
' <<<"$RELEASE_JSON")

if [[ -z "${DMG_URL:-}" ]]; then
  echo "错误：未在该版本找到 macOS DMG 安装包。" >&2
  exit 1
fi

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/devdock-install-XXXXXX")"
DMG_FILE="${TMP_DIR}/${DMG_NAME}"
MNT_DIR="${TMP_DIR}/mnt"
mkdir -p "$MNT_DIR"

cleanup() {
  hdiutil detach "$MNT_DIR" -quiet 2>/dev/null || hdiutil detach "$MNT_DIR" -force -quiet 2>/dev/null || true
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

echo "==> [2/4] 正在下载 ${TAG_NAME} (${DMG_NAME})..."
curl -fL --progress-bar "$DMG_URL" -o "$DMG_FILE"

echo "==> [3/4] 正在安装到 ${TARGET_APP}..."
hdiutil attach "$DMG_FILE" -nobrowse -readonly -mountpoint "$MNT_DIR" -quiet
if [[ ! -d "${MNT_DIR}/${APP_NAME}.app" ]]; then
  echo "错误：DMG 中未找到 ${APP_NAME}.app" >&2
  exit 1
fi

# 若旧版 DevDock 正在运行，先温和退出
osascript -e 'tell application "DevDock" to quit' >/dev/null 2>&1 || true
sleep 1

rm -rf "$TARGET_APP"
ditto "${MNT_DIR}/${APP_NAME}.app" "$TARGET_APP"

echo "==> [4/4] 正在清除 macOS 隔离标记并完成本地签名..."
xattr -cr "$TARGET_APP" 2>/dev/null || true
codesign --force --deep --sign - "$TARGET_APP" >/dev/null 2>&1 || true

echo ""
echo "✓ DevDock ${TAG_NAME} 安装完成！正在为你启动..."
open "$TARGET_APP"
