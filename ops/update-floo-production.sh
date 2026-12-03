#!/usr/bin/env bash
set -euo pipefail
umask 077
if [[ $(id -un) != flooapp ]]; then
  echo 'Run this script as flooapp, not root.' >&2
  exit 1
fi
state=/home/flooapp/.local/state/floo-production
tools="$state/tools/current"
command -v node >/dev/null || { echo 'Node.js is required.' >&2; exit 1; }
node --check "$tools/cli.mjs" >/dev/null
case "${1:-}" in
  --status|--logs|--backups|--sheets24|--sheets-errors|--verify-backup)
    exec node "$tools/cli.mjs" "$@"
    ;;
esac
exec 9>"$state/deploy.lock"
flock -n 9 || { echo 'Another deployment or recovery is running. No changes made.' >&2; exit 75; }
exec node "$tools/cli.mjs" "$@"
