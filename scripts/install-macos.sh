#!/usr/bin/env bash
# npm run app:install — builds md-light, adds the Quick Look preview, installs
# it to /Applications and registers it with macOS.
set -euo pipefail
cd "$(dirname "$0")/.."

# ---------------------------------------------------------------- prerequisites
# Rust installed in this session but the terminal not restarted yet: pick it up anyway.
if ! command -v cargo >/dev/null 2>&1 && [ -f "$HOME/.cargo/env" ]; then
  # shellcheck disable=SC1091
  source "$HOME/.cargo/env"
fi

missing=0
if ! xcode-select -p >/dev/null 2>&1; then
  echo "✗ Xcode Command Line Tools are missing. Install them with:"
  echo "    xcode-select --install"
  missing=1
fi
node_major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
if [ "$node_major" -lt 20 ]; then
  echo "✗ Node.js 20 or newer is required (found: $(node -v 2>/dev/null || echo none)). Install it with:"
  echo "    brew install node      (or from https://nodejs.org)"
  missing=1
fi
if ! command -v cargo >/dev/null 2>&1; then
  echo "✗ Rust is missing. Install it with:"
  echo "    curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh"
  echo "    source \"\$HOME/.cargo/env\""
  missing=1
fi
if [ "$missing" -ne 0 ]; then
  echo
  echo "Then run 'npm run app:install' again."
  echo "No developer tools? Download the ready-made app instead:"
  echo "    https://github.com/kkphil/md-ligth/releases/latest/download/md-light.dmg"
  exit 1
fi

npx tauri build --bundles app
APP="src-tauri/target/release/bundle/macos/md-light.app"

if ! bash quicklook/build.sh "$APP"; then
  echo "⚠ The Quick Look preview could not be built (are the Xcode command line tools installed? xcode-select --install)."
  echo "  md-light itself is installed anyway."
fi

echo "▸ Installing to /Applications"
pkill -x md-light 2>/dev/null || true
rm -rf /Applications/md-light.app
cp -R "$APP" /Applications/

LSREGISTER=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
"$LSREGISTER" -f /Applications/md-light.app >/dev/null 2>&1 || true
if [ -d /Applications/md-light.app/Contents/PlugIns/MDLightQuickLook.appex ]; then
  pluginkit -a /Applications/md-light.app/Contents/PlugIns/MDLightQuickLook.appex 2>/dev/null || true
  pluginkit -e use -i dev.mdlight.app.quicklook 2>/dev/null || true
  qlmanage -r >/dev/null 2>&1 || true
  qlmanage -r cache >/dev/null 2>&1 || true
fi

open /Applications/md-light.app
echo "✓ md-light is installed. Press space on a .md file in Finder for the preview."
