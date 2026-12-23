# Security review

## What is protected, from whom

| Threat | Control |
|---|---|
| Someone reads the server's disk, a backup or the database | Every item body and its metadata (titles, file names, languages, folder names) is AES-256-GCM ciphertext made in the browser. The folder tree's shape (which folder is inside which, and which folder holds which file) is visible, not its names. The server never receives the passphrase or key. |
| Someone with a stolen SSO session (cookie) | Every item API call also needs the **vault token**, which is derived from the vault key (HKDF) and only exists in a browser that unlocked it. The server keeps only its SHA-256. A session alone can't list, read, change or delete anything. It can call "start over" (delete everything), which is audited. |
| Another container on the `proxy` Docker network forges the user header | Lugger refuses any request without `X-Lugger-Proxy-Secret`, which only Traefik adds (constant-time compare). The container publishes no port. |
| Server swaps, reorders or truncates encrypted pieces | AES-GCM associated data binds each ciphertext to its item id, kind, chunk number and chunk count. |
| Weak passphrase brute-forced offline from a stolen vault | PBKDF2-SHA256 with 600,000 rounds (OWASP 2023+), 10-character minimum. |
| Lost passphrase | Recovery key (the 256-bit master secret, shown once). Without either, data is unrecoverable by design. |
| CSRF | State-changing calls need `X-Requested-With: fetch`; `Sec-Fetch-Site: cross-site` is refused. |
| XSS | Strict CSP (`script-src 'self' 'wasm-unsafe-eval'`, no inline scripts, `default-src 'none'`). All text is set with `textContent`; Markdown goes through DOMPurify. |
| Path traversal via ids | Item ids must be exactly 26 base32 characters; chunk numbers are integers checked against the item. |
| Disk filling | Per-file limit, optional per-person quota, uploads refused below 5% free, abandoned uploads removed after a day. |
| Abuse | Per-user token bucket rate limit (429 + Retry-After), 32 live streams per user, body size limits. |

## API tokens
A token `lgt_<id>_<secret>` never travels whole. The client derives `auth = HKDF(secret, "ferry/token-auth/v1")`
(sent as the Bearer value; the server stores SHA-256) and `wrap = HKDF(secret, "ferry/token-wrap/v1")`, which opens
the vault key the browser wrapped for this token (AAD binds user and token id). A copy of the database, the logs, or
the proxy's traffic gives an attacker neither the secret nor the vault key. Creating or rotating a token needs the
passphrase. Tokens are scoped (read or read+write; any of clip/code/note/file), expire if set, and are refused for
vault, token, settings, profile and admin endpoints. Requests with a Bearer token bypass the SSO middleware at Traefik
but still need the proxy secret; failed attempts are rate-limited per client IP.

## Share links
A link is `/s/<id>#<secret>`. The browser decrypts the item and encrypts a fresh copy under
`HKDF(secret ‖ PBKDF2-600k(password, "ferry/share-pass/v1/<id>"), info "ferry/share/v1")` (the password part only when
one is set), with associated data `ferry/share-meta/v1/<id>/<kind>` and `ferry/share-chunk/v1/<id>/<n>/<total>`. The
`#` part never leaves the browser, so the server, its logs and the proxy only see the id. The owner's copy of the secret
is encrypted under their own key (`owner_meta`, AAD `ferry/meta/v1/<id>/share`) and never sent to visitors.

| Threat | Control |
|---|---|
| Someone guesses links | Ids are 130 random bits; without the 256-bit secret the copy is unreadable anyway. Public endpoints are rate-limited per client IP (CF-Connecting-IP). |
| A leaked link | Expiry (30 days at most), download limit, optional password (sent separately), and Cancel in Settings. A password is checked only by decryption: the server can't, so it can't leak it either; it can be guessed offline only by someone who has both the link and the ciphertext, at PBKDF2-600k cost per guess. |
| Link previews or other sites using up a one-time link | Opening the page counts nothing. A download is counted by `POST /api/s/<id>/open`, which needs `X-Requested-With: fetch` and refuses `Sec-Fetch-Site: cross-site`, after a click on Show or Download. |
| A download cut off when the limit is reached | Opening hands out a ticket (6 hours) for that download's chunks; the copy is kept 6 hours after it's used up. Cancelling deletes it and its tickets at once. |
| Making links with a stolen token or session | Creating, listing and cancelling need the vault token; API tokens are refused. |
| Visitors reaching the app | The share router (`/s/`, `/api/s/`, `/assets/`) skips SSO; Lugger still needs the proxy secret there. `/assets/` serves only the page's built script, style and font files (no data). The share page has the same CSP, `no-store` and `noindex`. |

## Device key storage
"Remember on this computer" keeps the AES key in IndexedDB as a **non-extractable** CryptoKey (script can use it, not read it) plus the vault token. Lock removes both. Anyone with access to that unlocked browser profile can use Lugger as you, as with any password manager's "stay unlocked".

## Exceptions to the app standard
- `style-src 'unsafe-inline'`: Monaco injects `<style>` elements. Scripts stay strict.
- `media-src 'self' blob:`: decrypted audio and video play from in-memory blob URLs.
- `script-src 'wasm-unsafe-eval'`: tree-sitter's syntax checker is WebAssembly (as are PDF.js's image decoders). `'unsafe-eval'` is **not** allowed (a test enforces it).
- SQLite instead of PostgreSQL: one container, small data (only metadata), nightly `VACUUM INTO` backup.
- Sign-in is Authentik forward-auth, not Entra OIDC: this is a home-lab app behind the existing Traefik + Authentik.
- No email alerts for disk space: warnings go to the log and the About page.

## Audit log
`audit_log` is append-only (triggers refuse UPDATE and DELETE; a test checks it). Every create, update, pin, delete, clear, vault change and log-level change is recorded with user and time, and also logged as JSON to stdout.
