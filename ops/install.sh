#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ $(id -un) == flooapp ]] || { echo 'Install as flooapp, not root.' >&2; exit 1; }
source_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
for tool in node npm git tar flock sha256sum curl systemctl ss; do
  command -v "$tool" >/dev/null || { echo "Missing tool: $tool" >&2; exit 1; }
done
node -e 'if(Number(process.versions.node.split(".")[0])<22)process.exit(1)' || { echo 'Node.js 22+ required.' >&2; exit 1; }
for script in "$source_dir"/*.sh; do bash -n "$script"; done
for script in "$source_dir"/*.mjs; do node --check "$script"; done
node --test "$source_dir/test/deployment.test.mjs"
state=/home/flooapp/.local/state/floo-production
mkdir -p "$state/tools"
chmod 700 "$state" "$state/tools"
exec 9>"$state/deploy.lock"
flock -n 9 || { echo 'Deployment/recovery is running.' >&2; exit 75; }
bundle=$(mktemp -d "$state/tools/install-XXXXXXXX")
cp -a "$source_dir/." "$bundle/"
if [[ ! -e "$state/tools/recovery" ]]; then
  mkdir "$state/tools/recovery"
  cp -a "$bundle/." "$state/tools/recovery/"
fi
ln -s "$bundle" "$state/tools/current.next"
mv -Tf "$state/tools/current.next" "$state/tools/current"
for name in update-floo-production.sh recover-floo-production.sh; do
  if [[ -f "/home/flooapp/$name" && ! -e "$state/$name.before-bootstrap" ]]; then
    cp -p "/home/flooapp/$name" "$state/$name.before-bootstrap"
    chmod 600 "$state/$name.before-bootstrap"
  fi
  install -m 700 "$bundle/$name" "/home/flooapp/$name.next"
  mv -f "/home/flooapp/$name.next" "/home/flooapp/$name"
done
echo 'Bootstrap and frozen recovery installed. Production service has not been restarted.'
echo 'Next update: bash ~/update-floo-production.sh'
