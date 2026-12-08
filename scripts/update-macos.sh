#!/usr/bin/env bash
# Embedded by the native updater. Install only after the editor has exited.
set -euo pipefail

case "$1" in
  prepare)
    archive=$2
    stage_dir=$3
    version=$4
    staged="$stage_dir/md-light.app"
    /usr/bin/ditto -x -k "$archive" "$stage_dir"
    plist="$staged/Contents/Info.plist"
    if [[ ! -x "$staged/Contents/MacOS/md-light" ||
          $(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$plist") != dev.mdlight.app ||
          $(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$plist") != "$version" ]]; then
      echo 'The update archive does not contain the expected md-light app version.' >&2
      exit 1
    fi
    /usr/bin/codesign --verify --deep --strict "$staged"
    ;;

  install)
    pid=$2
    staged=$3
    installed=$4
    installed_version=$5
    mode=${6:-restart}
    stage_dir=${staged%/*}
    previous="$stage_dir/previous.app"
    lock="$installed.update-lock"

    for ((i = 0; i < 200; i++)); do
      if ! kill -0 "$pid" 2>/dev/null; then break; fi
      sleep 0.2
    done
    if kill -0 "$pid" 2>/dev/null; then
      echo 'The running app did not exit. No bundle was replaced.' >&2
      exit 1
    fi

    if ! /bin/mkdir "$lock"; then
      echo 'Another update is using this installation.' >&2
      exit 1
    fi
    trap '/bin/rmdir "$lock"' EXIT
    if [[ ! -x "$staged/Contents/MacOS/md-light" || -e "$previous" ||
          $(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$installed/Contents/Info.plist") != "$installed_version" ]]; then
      echo 'The installed app changed before the update could be applied.' >&2
      exit 1
    fi

    register() {
      local app=$1
      /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$app" >/dev/null 2>&1 || true
      if [[ -d "$app/Contents/PlugIns/MDLightQuickLook.appex" ]]; then
        /usr/bin/pluginkit -a "$app/Contents/PlugIns/MDLightQuickLook.appex" >/dev/null 2>&1 || true
      fi
    }

    /bin/mv "$installed" "$previous"
    if /bin/mv "$staged" "$installed"; then
      register "$installed"
      if [[ $mode == deferred ]] || /usr/bin/open -n "$installed"; then
        /bin/rm -rf "$previous"
        /bin/rmdir "$stage_dir" || true
        exit 0
      fi
      /bin/mv "$installed" "$stage_dir/failed.app"
    fi
    /bin/mv "$previous" "$installed"
    register "$installed"
    echo 'Could not launch the updated app. The previous version was restored.' >&2
    if [[ $mode == restart ]]; then /usr/bin/open -n "$installed" || true; fi
    exit 1
    ;;
esac
