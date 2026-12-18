# Deploying cascope.xyz

One server, three systemd services behind nginx. They listen on localhost only and run as the `cascope` user.

| Service | Port | What it does |
|---|---|---|
| `cascope-indexer` | none | watches launches, writes `/var/lib/cascope/radar.db` |
| `cascope-api` | 127.0.0.1:8787 | `https://cascope.xyz/v1/…` |
| `cascope-web` | 127.0.0.1:3002 | the website |

- **Deploy:** commit, then `deploy/deploy.sh`. It builds HEAD of this repo and `../cascope-web`, checks both are healthy, and goes back to the previous release if not.
- **Roll back:** `deploy/deploy.sh rollback`.
- **First time:** point the DNS at the server, then run `deploy/go-live.sh` (certificate and nginx).
- **Keys:** `../secrets/cascope.env` (mode 600, outside every repo; template: `keys.env.example`). Restart the services after a change.
- **Logs:** `journalctl -u cascope-indexer -f`.

nginx must stay the only proxy in front: the API trusts the visitor IP it sets. If a CDN is added, configure nginx's `real_ip` for it first.
