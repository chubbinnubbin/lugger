# Lugger — rules for changes

- The server must never see plaintext. Anything user-made (text, names, languages, file names) is encrypted in `web/src/api.ts` before upload. Only sizes, kinds, timestamps and pinned flags are visible server-side.
- Associated data names exactly what a ciphertext is (`metaAAD`, `chunkAAD` in `web/src/crypto.ts`). Don't change these strings: existing data would stop decrypting.
- Crypto labels keep the `ferry/` prefix from the first release (as do the IndexedDB name `ferry`); they are protocol constants, not branding. Never rename them.
- Token derivation strings (`ferry/token-auth/v1`, `ferry/token-wrap/v1`, `ferry/token/v1/<user>/<id>`) must match in `web/src/crypto.ts` and `internal/client/client.go`; changing them breaks every token.
- New migrations: add `internal/store/migrations/NNNN_name.sql`; never edit a released one.
- CSP: no inline scripts or handlers. Styles need `'unsafe-inline'` (Monaco); scripts need `'wasm-unsafe-eval'` (tree-sitter); `media-src 'self' blob:` plays decrypted audio and video. Nothing else.
- New plugin: add to `web/src/plugins/builtin.ts` or a new file there exporting `plugins`.
- New look: add a skin block in `web/src/styles.css` (light, dark, and system-dark) and an entry in `SKINS` (`web/src/prefs.ts`).
- Test in all three engines before a release: see `docs/operations.md` › Browser test.
- Releases: update CHANGELOG.md and add the version's plain-language notes at the top of `Releases` in `internal/web/releases.go` (shown under What's new; a test checks versions and dates match the CHANGELOG), confirm with the user before tagging, end with install commands.
- Two CI setups: `.forgejo/workflows` (self-hosted Forgejo runner, label vm130; Forgejo ignores .github when .forgejo exists) and `.github/workflows` (GitHub-hosted, public repo so free). A v* tag pushed to GitHub publishes the public release (binaries, GHCR image, SHA256SUMS).
