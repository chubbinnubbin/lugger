# Browser test

Runs against a local Lugger (`LUGGER_DEV_USER=dev LUGGER_LISTEN=127.0.0.1:8099 bin/lugger`). Each run uses a fresh
user via the `X-authentik-username` header, so runs don't interfere.

```bash
cd web/e2e && npm i playwright && npx playwright install chromium firefox webkit
for e in chromium firefox webkit; do node e2e.mjs $e && node features.mjs $e && node shares.mjs $e && node media.mjs $e; done
# features: search, previews, ZIP, tasks; shares: links opened by a visitor; media: audio, video and PDF previews
node seed.mjs   # vault for user ada, used by the scripts below
cp ../../bin/lugger lugger-cli && node tokens.mjs && node storage.mjs && node android.mjs && node phone.mjs   # phone.mjs expects the clip android.mjs shares
```

README screenshots (dark mode, Chromium): `node screenshots.mjs` writes them into `docs/screenshots`. Rerun it
after a release that changes how things look.
