# Lugger

**Carry text, code, screenshots, notes and files between your computers, end-to-end encrypted.**
Self-hosted, one small container, sign-in through your existing SSO.

You copy something on one computer, press `Ctrl/⌘+V` on Lugger, and it's there on your other
computer a moment later with a Copy button. Code gets a real editor, notes get a quiet notepad,
files go across in encrypted chunks. Everything is encrypted **in the browser** before it leaves,
so the server, its database and its backups only ever hold ciphertext.

![Home, in dark mode](docs/screenshots/home.png)

| | |
|---|---|
| **Clipboard** | Paste text or a screenshot anywhere on the page; it shows up live on every computer you're signed in on, with one-click copy back (images too, in Safari and Firefox as well). Pin, clear, keep for N days. |
| **Code** | Monaco, the editor inside VS Code. Language from the file name (`deploy.yml`) or detected by VS Code's own model; syntax errors flagged for Python, Go, Bash, Rust, Java, C, C++, C#, PHP, Ruby, Lua, YAML, XML, JSON, JavaScript, TypeScript and CSS. Autosaves, and resolves edits made on two computers at once. |
| **Plugins** | 33 built-in text tools: YAML↔JSON, CSV↔JSON, format/minify JSON and XML, JWT decode, Base64, URL and HTML encoding, hashes, timestamps, sort/dedupe lines, case changes. From the Transform menu, right-click, or `Ctrl+Shift+P`. Add your own with one TypeScript file. |
| **Notes** | A notepad for long text with Markdown preview; tick `- [ ]` task boxes right in the preview. |
| **Files** | Drag and drop, encrypted 4 MiB chunks, up to 10 GiB a file (configurable), streamed to disk in Chromium browsers. Folders: make, rename, nest, move (drag onto a folder or the path), delete; search looks in every folder. Preview pictures, text, code, Markdown, audio, video and PDF without downloading (click the name); download folders or a selection as one ZIP. |
| **Share links** | Send one file, clip, snippet or note to someone without an account: a link that works for 1 hour to 30 days, once or a set number of times, optionally with a password. Still end-to-end encrypted: the key is in the link's `#` part, which never reaches the server. Cancel any link in Settings › Shared links. |
| **Search** | `Ctrl/⌘+K` finds anything: clips, snippets, notes (inside them too), files and folders, plus commands like New note or a change of look. Enter copies a clip, opens a snippet or note, previews a file. Decrypted in the browser; press `?` for every shortcut. |
| **API and CLI** | Tokens you can create, scope, rotate and revoke. The same binary is a CLI: `lugger api clip "hi"`, `lugger api upload report.pdf`, `lugger api cat <id>`, still end-to-end encrypted. |
| **People** | Each SSO user gets their own encrypted space and profile; their look follows them between computers. Admins set storage limits per person and in total. |
| **What's new** | Release notes in plain words for every version, with a "New in vX" marker after each upgrade until you've read them. |
| **Looks** | Five skins (Sightline, Midnight, Paper, Terminal, Nord) in light, dark or match-system, seven accents, four editor themes. |

Tested in Chrome/Edge, Firefox and Safari (WebKit). Installs as an app: on iPhone and iPad use Share › **Add to Home Screen**; on Android, Chrome's **Install app** (then share text and links to Lugger from any app); on desktop Chrome or Edge, the install button in the address bar.

<p>
<img src="docs/screenshots/clipboard.png" width="49%" alt="Clipboard: text clips and a pasted screenshot, each with Copy and Share link">
<img src="docs/screenshots/code.png" width="49%" alt="Code editor with a Python syntax error flagged">
</p>
<p>
<img src="docs/screenshots/notes.png" width="49%" alt="A note in Preview with ticked and unticked task boxes">
<img src="docs/screenshots/files-folders.png" width="49%" alt="Files with folders">
</p>
<p>
<img src="docs/screenshots/preview-pdf.png" width="49%" alt="A PDF opened in the file preview, with a word found">
<img src="docs/screenshots/search.png" width="49%" alt="Search everything: a snippet by name and a note by a word inside it">
</p>

### Share links

Make a link from any file, clip, snippet or note; the person you send it to needs no account.
The copy is encrypted under a key that lives only in the link.

<p>
<img src="docs/screenshots/share-dialog.png" width="49%" alt="Share a link: how long it works, how many opens, optional password">
<img src="docs/screenshots/share-page.png" width="49%" alt="What the other person sees: the snippet, decrypted in their browser">
</p>
<p>
<img src="docs/screenshots/shared-links.png" width="49%" alt="Settings › Shared links: downloads, expiry, copy again or cancel">
<img src="docs/screenshots/whatsnew.png" width="49%" alt="What's new: plain-language release notes">
</p>

<p><img src="docs/screenshots/skins.png" alt="The five looks in light and dark"></p>
<p><img src="docs/screenshots/phone.png" alt="Installed on an iPhone: unlock, home, clipboard, code, notes, files, settings"></p>

## Run it

Lugger expects a reverse proxy that signs people in and passes the username in a header. The
example uses Traefik with Authentik forward-auth; anything that sets a trusted header works.

```bash
docker pull ghcr.io/chubbinnubbin/lugger:latest      # or build it: git clone … && make image
mkdir -p /opt/stacks/lugger && cp deploy/compose.yaml deploy/install.sh /opt/stacks/lugger/
cp deploy/.env.example /opt/stacks/lugger/.env && chmod 600 /opt/stacks/lugger/.env
# edit .env: LUGGER_HOST, LUGGER_PROXY_SECRET (openssl rand -hex 32), LUGGER_ADMINS,
# and LUGGER_IMAGE=ghcr.io/chubbinnubbin/lugger if you pulled from GHCR
cd /opt/stacks/lugger && docker compose up -d
```

Open the site, sign in, choose a passphrase, and save the recovery key it shows you.

The CLI for your other computers is on the [releases page](https://github.com/chubbinnubbin/lugger/releases) (Linux, macOS, Windows).

For local development: `make dev` serves it at http://127.0.0.1:8099 signed in as `dev`, no proxy needed.

### Settings

| Variable | Default | |
|---|---|---|
| `LUGGER_PROXY_SECRET` / `_FILE` | required | The proxy adds it as `X-Lugger-Proxy-Secret`; requests without it are refused |
| `LUGGER_USER_HEADER` | `X-authentik-username` | Header with the signed-in user |
| `LUGGER_NAME_HEADER` / `LUGGER_EMAIL_HEADER` | `X-authentik-name` / `X-authentik-email` | Profile name and email |
| `LUGGER_ADMINS` | everyone | Usernames that can open Settings › Storage and About |
| `LUGGER_MAX_FILE_MB` | 10240 | Largest file (default; admins change it live in Settings › Storage) |
| `LUGGER_USER_QUOTA_MB` | 0 = none | Default storage per person (same) |
| `LUGGER_CLIP_RETAIN_DAYS` | 0 = keep | Delete unpinned clipboard items after N days (same) |
| `LUGGER_MIN_FREE_PERCENT` | 5 | Refuse uploads that would leave less disk free |
| `LUGGER_LISTEN` / `LUGGER_DATA_DIR` | `:8080` / `/data` | |

## How the encryption works

- Your **passphrase** unlocks a random 256-bit master key (PBKDF2-SHA256, 600,000 rounds). The
  **recovery key** is that master key, shown once.
- HKDF derives an **AES-256-GCM** key for your data and a **vault token** the server checks on every
  call (it stores only a hash), so a stolen SSO session alone can't read or delete anything.
- Every item's contents and metadata (names, titles, languages) are encrypted with associated data
  binding them to the item id, kind and chunk position.
- **Share links** encrypt a fresh copy under a key that only the link carries, after the `#`, which
  browsers never send; an optional password is mixed in with PBKDF2. The server stores ciphertext and counts downloads.
- **API tokens** carry their own wrapped copy of the master key; the server never receives the token
  secret. See [docs/api.md](docs/api.md).

What the server can see: who you are (from SSO), how many items of each kind you have, their sizes
and timestamps, and which folder each file is in (folder names are encrypted). For share links: their size, expiry, download limit and count, whether they have a password, and the IP addresses that open them (in the rate limiter, not stored). Details in [SECURITY-REVIEW.md](SECURITY-REVIEW.md).

## Repo layout

```
cmd/lugger         serve | healthcheck | version | api (the CLI)
internal/web       HTTP: auth, API, tokens, share links, live updates (SSE), page, health, storage limits, jobs
internal/store     SQLite (pure Go), numbered migrations, append-only audit log
internal/blobs     encrypted chunks on disk
internal/client    Go client used by the CLI
web/               the page and the share page: TypeScript, no framework; Monaco, tree-sitter, PDF.js, plugins, Playwright tests
deploy/            compose file, .env example, install script
docs/              operations and API
```

## License

MIT, see [LICENSE](LICENSE). Bundled third-party components and their licenses are listed in
[THIRD_PARTY.md](THIRD_PARTY.md).
