# API and CLI

Everything the page does, scripts can do too, with the same end-to-end encryption.

## Tokens

Make one in **Settings › API tokens**: a name, read-only or read-and-write, which sections
(Clipboard, Code, Notes, Files) and an expiry. Lugger asks for your passphrase once, because the
token gets its own wrapped copy of your vault key. The token is shown **once**:

```
lgt_<id>_<secret>
```

You can **edit** a token (name, access, sections, expiry), **rotate** it (new secret, same id;
the old secret stops at once) or **revoke** it (stops for good, kept in the list for the record).
Resetting your vault revokes every token. Up to 50 active tokens per person.

### How it stays end-to-end encrypted

The client never sends the secret. From it, HKDF-SHA256 (32 zero bytes of salt) derives:

| info | use |
|---|---|
| `ferry/token-auth/v1` | 32 bytes sent as `Authorization: Bearer lgt_<id>_<base64url(auth)>`; the server stores only its SHA-256 |
| `ferry/token-wrap/v1` | AES-256-GCM key that opens the wrapped vault key the server returns from `GET /api/token` (AAD `ferry/token/v1/<user>/<id>`) |

So the server can tell a token is valid but holds nothing that decrypts your data, and a leaked
database or log can't be turned into a working token.

## CLI

The `lugger` binary is also the client:

```bash
mkdir -p ~/.config/lugger && chmod 700 ~/.config/lugger
echo 'https://clip.example.com' > ~/.config/lugger/url
echo 'lgt_…' > ~/.config/lugger/token && chmod 600 ~/.config/lugger/token
# or LUGGER_URL / LUGGER_TOKEN / LUGGER_TOKEN_FILE

lugger api whoami
lugger api clip "text"            # or pipe: kubectl get pods | lugger api clip
lugger api clip --image shot.png
lugger api code deploy.yaml       # language from the name
lugger api note notes.md
lugger api upload report.pdf big.iso
lugger api ls [clip|code|note|file] [--json]
lugger api cat <id>               # ids can be shortened to a unique prefix
lugger api get <id> [path]
lugger api edit <id> new.yaml
lugger api pin <id> / unpin <id>
lugger api rm <id>...
lugger api watch                  # live changes
```

`internal/client` is the Go package behind it, for your own programs.

## HTTP endpoints a token may call

| Method and path | |
|---|---|
| `GET /api/token` | who the token belongs to, its access, and the wrapped vault key |
| `GET /api/me` | limits and usage |
| `GET /api/items[?kind=]` | items (encrypted meta), newest first; only the token's sections |
| `GET /api/items/{id}` | one item |
| `GET /api/items/{id}/chunks/{n}` | one encrypted chunk (`iv(12) ‖ AES-GCM`, AAD `ferry/chunk/v1/<id>/<n>/<chunks>`) |
| `POST /api/items` | create: `{id, kind, meta, size, chunks, body?}` (body for single-chunk items) |
| `PUT /api/items/{id}/chunks/{n}`, `POST /api/items/{id}/complete` | multi-chunk upload (4 MiB plaintext per chunk) |
| `PUT /api/items/{id}` | replace meta and, for single-chunk items, the body: `{rev, meta, size?, body?}`; 409 if `rev` is stale |
| `PATCH /api/items/{id}` | `{pinned}` |
| `DELETE /api/items/{id}`, `DELETE /api/items?kind=` | delete one / clear unpinned |
| `GET /api/events` | Server-Sent Events: `{op: upsert|delete|resync|limits, id, kind}` |

Meta is `AES-GCM(JSON, AAD "ferry/meta/v1/<id>/<kind>")`. Ids are 26 lowercase base32 characters
the client generates. Tokens can't reach the vault, other tokens, settings, profiles or the page.

Behind Traefik, requests with `Authorization: Bearer lgt_…` are routed past the SSO middleware
(see `deploy/compose.yaml`); Lugger checks the token, its expiry, its sections and read/write.
Failed token attempts are rate-limited per IP.
