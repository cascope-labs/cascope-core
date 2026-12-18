#!/usr/bin/env bash
# Put cascope.xyz on HTTPS: certificate, then the nginx site. Run as root after deploy.sh.
# Safe to run again. Other sites on this server are left alone.
set -euo pipefail
D=cascope.xyz; HERE=$(cd "$(dirname "$0")" && pwd); CONF=/etc/nginx/sites-available/$D
IP=$(ip -4 route get 1.1.1.1 | sed -n 's/.* src \([0-9.]*\).*/\1/p')
for h in $D www.$D; do
  got=$(dig +short A "$h" @1.1.1.1 | tail -1)
  [ "$got" = "$IP" ] || { echo "$h does not resolve to $IP yet (got: ${got:-nothing})"; exit 2; }
done
reload() { nginx -t 2>/dev/null && systemctl reload nginx; }
undo() { rm -f /etc/nginx/sites-enabled/$D; reload; echo "failed: nginx site removed again"; }
trap undo ERR
mkdir -p /var/www/$D/acme
if [ ! -e /etc/letsencrypt/live/$D/fullchain.pem ]; then
  # First run: serve only the port 80 block, to answer the certificate check.
  awk '/^server/{n++} n<2' "$HERE/nginx-$D.conf" > "$CONF"
  ln -sfn "$CONF" /etc/nginx/sites-enabled/$D; reload
  certbot certonly --webroot -w /var/www/$D/acme -d $D -d www.$D --non-interactive --agree-tos \
    --keep-until-expiring --deploy-hook "systemctl reload nginx"
fi
install -m 644 "$HERE/nginx-$D.conf" "$CONF"; ln -sfn "$CONF" /etc/nginx/sites-enabled/$D; reload
trap - ERR
echo "live: https://$D"
