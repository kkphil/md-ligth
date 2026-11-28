#!/usr/bin/env bash
# Puts your domain into the website and the server configs.
#   bash deploy/set-domain.sh https://md-light.deine-domain.de
# Run it again with another domain any time: it remembers the last one.
set -euo pipefail
cd "$(dirname "$0")/.."

NEW="${1:-}"
NEW="${NEW%/}"
if [[ ! "$NEW" =~ ^https://[a-z0-9.-]+\.[a-z]{2,}(/[A-Za-z0-9._~/-]*)?$ ]]; then
  echo "Usage: bash deploy/set-domain.sh https://md-light.your-domain.com" >&2
  exit 1
fi

STATE=deploy/.domain
OLD="$(cat "$STATE" 2>/dev/null || echo https://md-light.example.com)"
OLD_HOST="${OLD#https://}"; OLD_HOST="${OLD_HOST%%/*}"
NEW_HOST="${NEW#https://}"; NEW_HOST="${NEW_HOST%%/*}"

FILES=(website/*.html website/robots.txt website/sitemap.xml website/.htaccess deploy/nginx.conf)
# Full URLs first (the site may live in a subfolder), then bare host names (nginx, .htaccess).
OLD="$OLD" NEW="$NEW" perl -pi -e 's/\Q$ENV{OLD}\E/$ENV{NEW}/g' "${FILES[@]}"
OLD="$OLD_HOST" NEW="$NEW_HOST" perl -pi -e 's/\Q$ENV{OLD}\E/$ENV{NEW}/g' "${FILES[@]}"
echo "$NEW" > "$STATE"

# Today's date in the sitemap, so search engines see the update.
perl -pi -e "s#<lastmod>[^<]*</lastmod>#<lastmod>$(date +%F)</lastmod>#" website/sitemap.xml

echo "Done: $OLD -> $NEW"
grep -c "$NEW_HOST" "${FILES[@]}" | sed 's/^/  /'
