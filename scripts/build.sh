#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

fail() { printf '%s\n' "$*" >&2; exit 1; }
fetch() { curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' "$@"; }

mac_tools_ready() { xcrun --find clang >/dev/null 2>&1 && xcrun --find swiftc >/dev/null 2>&1; }

setup_macos() {
  if mac_tools_ready; then return; fi
  echo 'Installing the Apple Command Line Tools. Confirm the macOS installer to continue.'
  xcode-select --install || fail 'Could not start the Apple Command Line Tools installer.'
  for ((attempt = 0; attempt < 180; attempt++)); do
    sleep 5
    if mac_tools_ready; then return; fi
  done
  fail 'The Apple Command Line Tools installer is still pending. Finish it and run this build again.'
}

setup_linux() {
  if command -v cc >/dev/null && command -v make >/dev/null && command -v curl >/dev/null &&
      command -v pkg-config >/dev/null && pkg-config --exists gtk+-3.0 webkit2gtk-4.1 openssl; then
    return
  fi
  local admin=()
  if [[ $(id -u) != 0 ]]; then admin=(sudo); fi
  echo 'Installing native Tauri build dependencies through the system package manager.'
  if command -v apt-get >/dev/null; then
    "${admin[@]}" apt-get update
    "${admin[@]}" apt-get install -y build-essential pkg-config curl ca-certificates file \
      libwebkit2gtk-4.1-dev libssl-dev libxdo-dev libayatana-appindicator3-dev librsvg2-dev
  elif command -v dnf >/dev/null; then
    local packages=(gcc gcc-c++ make pkgconf-pkg-config ca-certificates file
      webkit2gtk4.1-devel openssl-devel libxdo-devel libappindicator-gtk3-devel librsvg2-devel)
    if ! command -v curl >/dev/null; then packages+=(curl); fi
    "${admin[@]}" dnf install -y "${packages[@]}"
  elif command -v pacman >/dev/null; then
    "${admin[@]}" pacman -S --needed --noconfirm base-devel curl ca-certificates file \
      webkit2gtk-4.1 openssl xdotool libappindicator-gtk3 librsvg
  else
    fail 'Install a C compiler, pkg-config, curl and the GTK 3, WebKitGTK 4.1 and OpenSSL development packages for this Linux distribution.'
  fi
}

node_ready() {
  command -v npm >/dev/null && node -e '
    const [major, minor] = process.versions.node.split(".").map(Number);
    process.exit(major === 20 && minor >= 19 || major === 22 && minor >= 12 || major > 22 ? 0 : 1);
  ' >/dev/null 2>&1
}

install_node() (
  node_dir=$1
  node_platform=$2
  node_arch=$3
  mkdir -p "$(dirname "$node_dir")"
  work=$(mktemp -d "$(dirname "$node_dir")/download.XXXXXXXX")
  trap 'rm -rf "$work"' EXIT
  cd "$work"
  base=https://nodejs.org/dist/latest-v22.x
  fetch "$base/SHASUMS256.txt" -o SHASUMS256.txt
  archive=$(awk -v suffix="-$node_platform-$node_arch.tar.gz" \
    '$2 ~ /^node-v22\.[0-9]+\.[0-9]+-/ && substr($2, length($2) - length(suffix) + 1) == suffix { print $2; exit }' SHASUMS256.txt)
  [[ -n "$archive" ]] || fail 'Could not find a Node.js release for this platform.'
  echo "Installing ${archive%.tar.gz} in the checkout."
  fetch "$base/$archive" -o "$archive"
  awk -v file="$archive" '$2 == file' SHASUMS256.txt > checksum
  if [[ $node_platform == darwin ]]; then
    shasum -a 256 -c checksum
  else
    sha256sum -c checksum
  fi
  tar -xzf "$archive"
  # Another build may have populated the cache while the archive downloaded.
  if [[ ! -x "$node_dir/bin/node" ]]; then mv "${archive%.tar.gz}" "$node_dir"; fi
)

rust_ready() {
  local version
  cargo --version >/dev/null 2>&1 && version=$(rustc --version 2>/dev/null) &&
    [[ $version =~ ^rustc\ ([0-9]+)\.([0-9]+)\. ]] &&
    (( BASH_REMATCH[1] > 1 || BASH_REMATCH[1] == 1 && BASH_REMATCH[2] >= 90 ))
}

case "$(uname -s)" in
  Darwin) platform=darwin; setup_macos ;;
  Linux) platform=linux; setup_linux ;;
  *) fail 'Use scripts/build.ps1 on Windows.' ;;
esac

install=false
if [[ $# == 1 && $1 == --install ]]; then
  [[ $platform == darwin ]] || fail 'Use the native build command on this platform.'
  install=true
  shift
fi

if ! node_ready; then
  case "$(uname -m)" in
    arm64|aarch64) arch=arm64 ;;
    x86_64) arch=x64 ;;
    *) fail 'Automatic Node.js setup requires an x64 or ARM64 system.' ;;
  esac
  node_dir="$PWD/.build-tools/node-$platform-$arch"
  if [[ ! -x "$node_dir/bin/node" ]]; then install_node "$node_dir" "$platform" "$arch"; fi
  export PATH="$node_dir/bin:$PATH"
  node_ready || fail 'The downloaded Node.js could not run on this system.'
fi

if ! rust_ready; then
  export PATH="${CARGO_HOME:-$HOME/.cargo}/bin:$PATH"
  if ! rust_ready; then
    echo 'Installing the stable Rust toolchain.'
    if command -v rustup >/dev/null; then
      rustup toolchain install stable --profile minimal
    else
      fetch https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain stable --no-modify-path
    fi
    export RUSTUP_TOOLCHAIN=stable
    rust_ready || fail 'Rust and Cargo could not be started after installation.'
  fi
fi

npm ci --include=dev --include=optional --no-audit --no-fund
if [[ $# != 0 ]]; then
  npm run tauri -- build "$@"
elif [[ $platform == darwin ]]; then
  npm run tauri -- build --bundles app -- --locked
  target_dir=$(cd src-tauri && cargo metadata --format-version 1 --no-deps --locked | node -p 'JSON.parse(require("fs").readFileSync(0)).target_directory')
  app="$target_dir/release/bundle/macos/md-light.app"
  QL_ARCHS=$(lipo -archs "$app/Contents/MacOS/md-light") bash quicklook/build.sh "$app"
  printf '\nApp: %s\n' "$app"
  if $install; then bash scripts/install-macos.sh "$app"; fi
else
  npm run tauri -- build --no-bundle -- --locked
fi
