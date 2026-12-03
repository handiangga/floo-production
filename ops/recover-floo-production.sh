#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ $(id -un) == flooapp ]] || { echo 'Run recovery as flooapp, not root.' >&2; exit 1; }
state=/home/flooapp/.local/state/floo-production
tools="$state/tools/recovery"
node --check "$tools/cli.mjs" >/dev/null
if [[ ${1:-} == --status || ${1:-} == --verify-backup ]]; then exec node "$tools/cli.mjs" "$@"; fi
exec 9>"$state/deploy.lock"
flock -n 9 || { echo 'Deployment/recovery lock is held.' >&2; exit 75; }
case "${1:-}" in
  --rollback|--restore) exec node "$tools/cli.mjs" "$@" ;;
  *) echo 'Usage: bash ~/recover-floo-production.sh --status | --rollback | --restore /home/flooapp/backups/NAME.tar.gz' >&2; exit 2 ;;
esac
