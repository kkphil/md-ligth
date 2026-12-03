#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ $# == 0 ]]; then exec bash scripts/build.sh --install; fi
app=$1
applications=/Applications
if [[ ! -w "$applications" ]]; then
  applications="$HOME/Applications"
  mkdir -p "$applications"
fi
installed="$applications/md-light.app"
if [[ -e "$installed" ]] && pgrep -x md-light >/dev/null; then
  echo 'Quit md-light after saving any open changes, then run the install again.' >&2
  exit 1
fi

stage=$(mktemp -d "$applications/.md-light-install.XXXXXXXX")
previous="$stage/previous.app"
cleanup() {
  if [[ -d "$previous" && ! -e "$installed" ]]; then
    /bin/mv "$previous" "$installed" || return
  fi
  /bin/rm -rf "$stage"
}
trap cleanup EXIT

/usr/bin/ditto "$app" "$stage/md-light.app"
if [[ -e "$installed" ]]; then /bin/mv "$installed" "$previous"; fi
/bin/mv "$stage/md-light.app" "$installed"

lsregister=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
"$lsregister" -f "$installed" >/dev/null 2>&1 || true
pluginkit -a "$installed/Contents/PlugIns/MDLightQuickLook.appex" >/dev/null 2>&1 || true
pluginkit -e use -i dev.mdlight.app.quicklook >/dev/null 2>&1 || true
qlmanage -r >/dev/null 2>&1 || true
qlmanage -r cache >/dev/null 2>&1 || true
if ! open "$installed"; then
  if [[ -d "$previous" ]]; then
    /bin/mv "$installed" "$stage/md-light.app"
    /bin/mv "$previous" "$installed"
    "$lsregister" -f "$installed" >/dev/null 2>&1 || true
  fi
  exit 1
fi
printf 'md-light is installed at %s\n' "$installed"
