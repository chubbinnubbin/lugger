# Operations

## Where it runs
One container behind a reverse proxy that signs people in and passes the username in a header
(the example uses Traefik + Authentik forward-auth). Data lives in the `data` folder next to the
compose file (owned by uid 65532): `lugger.db` (SQLite), `blobs/` (encrypted chunks), `backups/`
(nightly database copies, 14 kept).

## Install or upgrade
```bash
cd /opt/stacks/lugger
./install.sh v0.2.0 ./lugger-v0.2.0-image.tar.gz   # or build it yourself: make image
```
First time: copy `compose.yaml`, `.env.example` → `.env` (chmod 600, fill `LUGGER_PROXY_SECRET` with `openssl rand -hex 32`)
and `install.sh` from the release into `/opt/stacks/lugger`.

With Authentik's embedded outpost, the host also needs its `/outpost.goauthentik.io/` path routed to
the outpost, and an Authentik proxy provider (forward auth) for the host name.

## Installing on phones
The manifest and icons (`/manifest.webmanifest`, `/apple-touch-icon.png`, `/icon-*.png`, `/icon.svg`) must be
reachable without sign-in: iOS fetches them without the SSO cookie. `deploy/compose.yaml` routes them (with the old
service-worker paths) past the SSO middleware. An installed iPhone app keeps its own cookies and storage, so sign in
and unlock once inside it.

## Share links
Share links (`/s/<id>`, `/api/s/…`, and the page's `/assets/`) must be reachable without sign-in: the person opening
one has no account. `deploy/compose.yaml` has a `lugger-share` router for them that keeps the `lugger-proxy`
middleware (the proxy secret) but not Authentik. When upgrading from 0.6 or older, copy the new `compose.yaml` into the
stack and `docker compose up -d`. Check from a private window: a link should open the Lugger share page, not Authentik.

## Roll back
Set `LUGGER_VERSION` in `.env` to the previous version (its image is still loaded) and `docker compose up -d`.
Migrations only add; an older version runs on a newer database unless the release notes say otherwise.

## Check it
```bash
docker exec lugger /usr/local/bin/lugger healthcheck && echo ok
docker logs --since 1h lugger | grep -v '"level":"INFO"'
```
Settings › About shows version, database size, disk free, "runs out in", and the last backup.

## Backups
Lugger writes `data/backups/lugger-<time>.db` nightly (consistent `VACUUM INTO`) and `last-backup.json`; `/readyz`
fails `backup` when it's over 36 hours old. Blobs are already encrypted: include the whole `data` folder in your
host backups. **Without the users' passphrases or recovery keys a backup can't be read — that is the point.**

Restore: stop the container, copy a `lugger-*.db` over `data/lugger.db`, remove `data/lugger.db-wal` and `-shm`, start.
Items whose blobs are newer than the backup simply won't be listed; blob folders without a row are removed after a day.

## Browser test (before each release)
Playwright drives setup, live sync between two "computers", language detection, syntax errors, YAML→JSON,
autosave, a 9 MB file round trip and lock/unlock in Chromium, Firefox and WebKit; also search, previews (PDF,
audio, video), ZIP, and share links opened by a visitor with no account. See `web/e2e/README.md`.

## Troubleshooting
| Symptom | Cause |
|---|---|
| 403 "forbidden" on every page | Traefik isn't adding `X-Lugger-Proxy-Secret`, or the value differs from `.env` |
| 401 "not signed in" | The Authentik middleware isn't on the router, or the header name differs (`LUGGER_USER_HEADER`) |
| "Lugger is locked" right after unlocking | Vault token mismatch: passphrase was reset elsewhere; unlock again |
| Live dot red | The event stream can't stay open: check Cloudflare/Traefik buffering; it reconnects with backoff |
| Uploads fail with "disk almost full" | Free space under `LUGGER_MIN_FREE_PERCENT` |
