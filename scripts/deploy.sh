#!/bin/sh
# Deploys the production branch to Cloudflare Pages and purges the site's cache afterwards.
#
# Why the purge: for a few seconds after a deployment a new hashed file under /assets/ may not
# be available yet. A request for it in that window gets the HTML fallback page, and the
# "immutable, one year" rule for /assets/* (app/public/_headers) makes Cloudflare's cache keep
# that HTML under the script's address. The app then stays on "Cargando…" for whoever is served
# from that cache. Purging once the deployment has finished removes any such entry.
#
# Needs: curl, jq, and these variables
#   CLOUDFLARE_ACCOUNT_ID   the account that owns the Pages project
#   CLOUDFLARE_ZONE_ID      the zone of the site's domain
#   CLOUDFLARE_API_TOKEN    Pages: Edit and Zone > Cache Purge (optional where a proxy adds it)
# Optional: PAGES_PROJECT (default theboringbudget-app), BRANCH (default main),
#           SITE_URL (default https://theboringbudget.app)
set -eu

: "${CLOUDFLARE_ACCOUNT_ID:?set CLOUDFLARE_ACCOUNT_ID}"
: "${CLOUDFLARE_ZONE_ID:?set CLOUDFLARE_ZONE_ID}"
PROJECT=${PAGES_PROJECT:-theboringbudget-app}
BRANCH=${BRANCH:-main}
SITE_URL=${SITE_URL:-https://theboringbudget.app}
API=https://api.cloudflare.com/client/v4
PAGES=$API/accounts/$CLOUDFLARE_ACCOUNT_ID/pages/projects/$PROJECT

cf() {
  if [ -n "${CLOUDFLARE_API_TOKEN:-}" ]; then
    curl -sS -m 60 -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" "$@"
  else
    curl -sS -m 60 "$@"
  fi
}

purge() {
  cf -X POST "$API/zones/$CLOUDFLARE_ZONE_ID/purge_cache" -H 'Content-Type: application/json' \
    -d '{"purge_everything":true}' | jq -e '.success' >/dev/null
}

id=$(cf -X POST "$PAGES/deployments" -F "branch=$BRANCH" | jq -r '.result.id // empty')
[ -n "$id" ] || { echo "could not start the deployment" >&2; exit 1; }
echo "deployment $id started for $BRANCH"

n=0
while :; do
  stage=$(cf "$PAGES/deployments/$id" | jq -r '.result.latest_stage | "\(.name) \(.status)"')
  case $stage in
    "deploy success") break ;;
    *failure*|*canceled*) echo "deployment ended: $stage" >&2; exit 1 ;;
  esac
  n=$((n + 1))
  [ "$n" -lt 90 ] || { echo "still '$stage' after 15 minutes" >&2; exit 1; }
  sleep 10
done
echo "deployed $(cf "$PAGES/deployments/$id" | jq -r '.result.deployment_trigger.metadata.commit_hash' | cut -c1-7)"

# Twice: once now, and once after the new files have had time to reach every location.
purge && echo "cache purged"
sleep 30
purge && echo "cache purged again"

# Every script the page asks for must be a script, not the HTML fallback.
# The page names its entry script; the entry script names the files loaded later.
entry=$(curl -sS -m 30 "$SITE_URL/" | grep -o '/assets/[A-Za-z0-9._-]*\.js' | sort -u)
later=$(for path in $entry; do curl -sS -m 60 "$SITE_URL$path"; done |
  grep -o '[A-Za-z0-9._-]*-[A-Za-z0-9_-]\{8\}\.js' | sort -u | sed 's|^|/assets/|')
bad=0
for path in $(printf '%s\n%s\n' "$entry" "$later" | sort -u); do
  type=$(curl -sS -m 30 -o /dev/null -w '%{content_type}' "$SITE_URL$path")
  case $type in
    *javascript*) ;;
    *) echo "$path is served as '$type'" >&2; bad=1 ;;
  esac
done
[ "$bad" -eq 0 ] || exit 1
echo "scripts check out"
