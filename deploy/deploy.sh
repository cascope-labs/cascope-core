#!/usr/bin/env bash
# Build and (re)start CAScope on this server from the committed code. Run as root.
#   deploy/deploy.sh            deploy HEAD of cascope-core and ../cascope-web
#   deploy/deploy.sh rollback   go back to the previous release
# Keys go in $KEYS (see deploy/README.md). Only localhost ports are opened; go-live.sh adds nginx.
set -euo pipefail
CORE=$(cd "$(dirname "$0")/.." && pwd); WEB=${WEB:-$CORE/../cascope-web}
KEYS=${KEYS:-$CORE/../secrets/cascope.env}
NODE_SRC=${NODE_SRC:-/root/.local/share/node22}
ROOT=/opt/cascope
SVC=(cascope-indexer cascope-api cascope-web)

point() { # release dir -> live
  ln -sfn "$1/core" $ROOT/core; ln -sfn "$1/web" $ROOT/web
  systemctl restart "${SVC[@]}"
  for _ in $(seq 40); do
    if curl -fsS -m 2 http://127.0.0.1:8787/v1/health >/dev/null 2>&1 &&
       curl -fsS -m 3 http://127.0.0.1:3002/ >/dev/null 2>&1; then echo "healthy: $1"; return 0; fi
    sleep 0.5
  done
  echo "NOT healthy: $1"; return 1
}

live=$(dirname "$(readlink -f $ROOT/core 2>/dev/null || echo /none/x)")
if [ "${1:-}" = rollback ]; then
  prev=$(cat $ROOT/previous); [ -d "$prev" ] || { echo "no previous release"; exit 1; }
  echo "$live" > $ROOT/previous; point "$prev"; exit
fi

for r in "$CORE" "$WEB"; do
  [ -z "$(git -C "$r" status --porcelain)" ] || { echo "uncommitted changes in $r"; exit 1; }
done
id cascope >/dev/null 2>&1 || useradd --system --home /var/lib/cascope --shell /usr/sbin/nologin cascope
install -d -m 755 $ROOT $ROOT/releases; install -d -m 700 /etc/cascope
[ -d $ROOT/node ] || cp -aL "$NODE_SRC" $ROOT/node
if [ ! -e "$KEYS" ]; then install -m 600 "$CORE/deploy/keys.env.example" "$KEYS"; fi
chmod 600 "$KEYS"; ln -sfn "$(realpath "$KEYS")" /etc/cascope/keys.env
[ -s /etc/cascope/internal.env ] ||
  (umask 077; echo "WEB_PROXY_SECRET=$(openssl rand -hex 24)" > /etc/cascope/internal.env)

rel=$ROOT/releases/$(git -C "$CORE" rev-parse --short HEAD)-$(git -C "$WEB" rev-parse --short HEAD)
if [ ! -e "$rel/built" ]; then
  mkdir -p "$rel/core" "$rel/web"
  git -C "$CORE" archive HEAD | tar x -C "$rel/core"; git -C "$WEB" archive HEAD | tar x -C "$rel/web"
  export PATH=$ROOT/node/bin:$PATH NEXT_TELEMETRY_DISABLED=1
  (cd "$rel/core" && pnpm install --frozen-lockfile --silent && pnpm build >/dev/null)
  (cd "$rel/web" && pnpm install --frozen-lockfile --silent && pnpm build >/dev/null)
  chmod -R a+rX "$rel"; touch "$rel/built"
fi
install -m 644 "$CORE"/deploy/cascope-*.service /etc/systemd/system/
systemctl daemon-reload; systemctl enable -q "${SVC[@]}"
if ! point "$rel"; then
  [ -d "$live/core" ] && [ "$live" != "$rel" ] && { echo "going back to $live"; point "$live"; }
  exit 1
fi
[ "$live" = "$rel" ] || [ ! -d "$live" ] || echo "$live" > $ROOT/previous
# Keep the live and previous releases only.
for d in $ROOT/releases/*/; do
  d=${d%/}; [ "$d" = "$rel" ] || [ "$d" = "$(cat $ROOT/previous 2>/dev/null)" ] || rm -rf -- "$d"
done
