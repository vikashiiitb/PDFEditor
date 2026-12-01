#!/usr/bin/env bash
# Builds "PDF Text Editor.app" and a distributable .dmg into dist-app/.
set -euo pipefail

cd "$(dirname "$0")/.."
PROJECT_DIR="$PWD"
BUILD_VENV="$PROJECT_DIR/.venv-build"
APP="dist-app/PDF Text Editor.app"
DMG="dist-app/PDF-Text-Editor.dmg"
STAGE="build-app/dmg"

if [ ! -x "$BUILD_VENV/bin/pyinstaller" ]; then
  echo "==> Creating build venv"
  python3 -m venv "$BUILD_VENV"
  "$BUILD_VENV/bin/pip" install --quiet --upgrade pip
  "$BUILD_VENV/bin/pip" install --quiet "pyinstaller==6.22.3" rumps flask pymupdf
fi

echo "==> Building app bundle"
rm -rf "$APP" "$DMG"
"$BUILD_VENV/bin/pyinstaller" desktop/pdf-editor.spec \
  --noconfirm --distpath dist-app --workpath build-app --log-level WARN

echo "==> Ad-hoc signing (required for arm64 binaries to launch)"
codesign --force --deep --sign - "$APP"
codesign --verify --deep --strict "$APP"

echo "==> Building DMG"
rm -rf "$STAGE"
mkdir -p "$STAGE"
cp -R "$APP" "$STAGE/"
cp desktop/dmg-readme.txt "$STAGE/Install & Run.txt"
ln -s /Applications "$STAGE/Applications"
hdiutil create -volname "PDF Text Editor" -srcfolder "$STAGE" \
  -ov -format UDZO "$DMG" >/dev/null
rm -rf "$STAGE"

echo "==> Done: $DMG ($(du -h "$DMG" | cut -f1))"
