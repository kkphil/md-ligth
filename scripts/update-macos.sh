#!/usr/bin/env bash
# Embedded by the native updater. Build separately from the running editor, then swap
# the application bundle only after that editor has exited.
set -euo pipefail

mode=$1
case "$mode" in
  prepare)
    work=$2
    staged=$3
    installed=$4
    repository=$5
    revision=$6
    export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.cargo/bin:$PATH"
    export GIT_TERMINAL_PROMPT=0
    export CARGO_TARGET_DIR="$work/target"
    command -v npm >/dev/null || { echo 'Node.js and npm are required to build the update.' >&2; exit 1; }
    command -v cargo >/dev/null || { echo 'Rust and Cargo are required to build the update.' >&2; exit 1; }

    source_dir="$work/source"
    /usr/bin/git init -q "$source_dir"
    /usr/bin/git -C "$source_dir" -c http.lowSpeedLimit=1 -c http.lowSpeedTime=20 fetch --no-tags --depth=1 "$repository" "$revision"
    /usr/bin/git -C "$source_dir" checkout -q --detach FETCH_HEAD
    cd "$source_dir"
    npm ci --include=dev --no-audit --no-fund
    npm run app:build -- --bundles app -- --locked
    built="$CARGO_TARGET_DIR/release/bundle/macos/md-light.app"
    if ! bash quicklook/build.sh "$built" && [[ -d "$installed/Contents/PlugIns/MDLightQuickLook.appex" ]]; then
      echo 'Could not build the Quick Look preview for this update.' >&2
      exit 1
    fi
    [[ -x "$built/Contents/MacOS/md-light" && -f "$built/Contents/Info.plist" ]]
    /usr/bin/ditto "$built" "$staged"
    ;;

  install)
    pid=$2
    staged=$3
    installed=$4
    stage_dir=${staged%/*}
    previous="$stage_dir/previous.app"

    for ((i = 0; i < 200; i++)); do
      if ! kill -0 "$pid" 2>/dev/null; then break; fi
      sleep 0.2
    done
    if kill -0 "$pid" 2>/dev/null; then
      echo 'The running app did not exit. No bundle was replaced.' >&2
      exit 1
    fi

    [[ -x "$staged/Contents/MacOS/md-light" && -d "$installed" && ! -e "$previous" ]]
    /bin/mv "$installed" "$previous"
    if ! /bin/mv "$staged" "$installed"; then
      /bin/mv "$previous" "$installed"
      /usr/bin/open "$installed"
      exit 1
    fi

    lsregister=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
    "$lsregister" -f "$installed" >/dev/null 2>&1 || true
    if [[ -d "$installed/Contents/PlugIns/MDLightQuickLook.appex" ]]; then
      /usr/bin/pluginkit -a "$installed/Contents/PlugIns/MDLightQuickLook.appex" >/dev/null 2>&1 || true
    fi
    if ! /usr/bin/open "$installed"; then
      /bin/mv "$installed" "$stage_dir/failed.app"
      /bin/mv "$previous" "$installed"
      /usr/bin/open "$installed"
      exit 1
    fi
    /bin/rm -rf "$previous"
    /bin/rmdir "$stage_dir" || true
    ;;
esac
