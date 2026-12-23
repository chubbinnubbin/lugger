# Changelog

## 0.6.0 - Unreleased
Find anything, look inside files, and take folders home as a ZIP.

### New
- Search everything: `Ctrl/⌘+K` (or `Ctrl/⌘+P`, which also works inside the code editor), or the Search button in the header. It finds clips, snippets, notes, files and folders by name, and words *inside* notes, snippets and text clips. Enter copies a clip, opens a snippet or note, previews a file or opens a folder; Shift+Enter shows a clip on the Clipboard or a file in its folder. Commands live there too: go to a section, New snippet, New note, Upload files, switch mode or look, Lock. Everything is decrypted in the browser and forgotten when Lugger locks.
- File previews: click a file's name (or double-click its row) to see pictures, text, code, JSON and Markdown (rendered, with a Source view) without downloading. ← and → move through the folder. Copy, Open in Code and Download from the preview.
- ZIP downloads: a folder's menu has Download as ZIP, and selecting several files or any folder makes the selection's Download one ZIP, folder tree included. Chrome and Edge write it straight to disk as it decrypts (any size, zip64 past 4 GiB); other browsers build it in memory and ask first above 2 GiB.
- Notes: task lists. `- [ ]` and `- [x]` show as checkboxes in Preview, and ticking one ticks it in the note.
- `?` shows the keyboard shortcuts.
- What's new: plain-language release notes for every version (`internal/web/releases.go`, served at `GET /api/releases`), a find box, and a "New in vX" button in the header and New badge in the sidebar until you've opened them. Seen state is kept in the profile, so it follows you between computers. A test keeps the notes in step with this file.

### Fixed
- Clipboard: text typed while the previous one was still sending was wiped when that send finished.
- Previewing or downloading a file uploaded in the same session failed (Chrome) or hung (Safari) if the original file on the computer had since changed or been deleted: the in-memory copy now holds the bytes that were actually sent.
- Settings › Storage: choosing Custom for someone with no allowance started from a negative size instead of 10 GB.

## 0.5.1 - 2026-12-17
### Fixed
- Files: leaving Files for another section and coming back opens the top level again, instead of the folder you were last in (search and selection are cleared too). Reloading the page while in Files still stays in the open folder.

## 0.5.0 - 2026-12-14
Select many files at once.

### New
- Files: a checkbox on every file and folder, and Select all in the header. Shift-click selects a range; Ctrl/⌘-click a row toggles it; Esc clears.
- With anything selected, a bar shows how many and how big, with Download (each selected file), Move to…, Rename (one item) and Delete (says what goes, including files inside folders). Dragging a selected row moves the whole selection.
- Rename files (the new ⋯ menu on each file, or the selection bar). The new name is encrypted in the browser like before.

### Changed
- On phones the per-row Move button lives in the ⋯ menu so the checkbox column fits.

## 0.4.0 - 2026-12-11
Folders in Files.

### New
- Folders: New folder, open by clicking, a path bar to go back up, rename, move (Move button, the folder menu, or drag a file or folder onto a folder or the path bar) and delete (it tells you how many files go with it). Uploads go into the open folder. Search looks in every folder and shows where each match is. Changes show up live on your other computers.
- Folder names are encrypted in the browser like file names; the server only knows which folder holds what.
- API and CLI: `GET/POST /api/folders`, `PATCH`/`DELETE /api/folders/{id}`, `folder` on file create and `PATCH /api/items/{id}`. `lugger api folders | mkdir | mv | mvdir | renamedir | rmdir`, `upload --to <dir>` and `ls --in <dir>`. Tokens need the Files section for folders.

### Changed
- Files sorts by name (folders first) by default; on phones the size moves under the name so every button fits.

## 0.3.1 - 2026-12-08
Android.

### New
- Share to Lugger from any Android app: text and links go straight to your clipboard, encrypted on the phone.
- Richer install prompt on Android (screenshots of the app), a monochrome icon for Android 13+ themed icons, and the keyboard no longer covers the tab bar or text boxes.

## 0.3.0 - 2026-12-08
Install Lugger as an app on your phone or computer.

### New
- Installable app (PWA): on iPhone and iPad, Share › Add to Home Screen; in Chrome and Edge, the install button in the address bar. It opens full screen with its own icon, and the status bar follows your look.
- Phone layout: a tab bar at the bottom, room for the notch and home indicator, bigger touch targets, and text boxes that don't make iOS zoom.
- Clipboard › Paste button: sends what's on the device's clipboard with one tap (phones have no Ctrl+V).

### Changed
- The manifest and app icons are served without sign-in (phones fetch them without the SSO cookie); they contain no data. Update your proxy rule: see `deploy/compose.yaml` (router `lugger-sw`).

### Fixed
- iPhones and iPads were labelled "Mac" as the sending device.

## 0.2.1 - 2026-12-08
Public releases on GitHub.

### New
- Releases on GitHub: `lugger` binaries for Linux, macOS and Windows (amd64 and arm64; the same binary is the server and the `lugger api` CLI), a multi-arch image at `ghcr.io/chubbinnubbin/lugger`, an offline image tarball and SHA256SUMS.

### Changed
- The build file is now `Dockerfile` (was `Containerfile`), so `docker build .` just works. The image builds natively on the builder and cross-compiles for arm64.

## 0.2.0 - 2026-12-08
Ferry is now **Lugger**. Profiles, API tokens and a CLI, plus storage limits you can change from the page.

### Changed
- Renamed to Lugger: binary and image `lugger`, settings `LUGGER_*`, proxy header `X-Lugger-Proxy-Secret`, tokens start `lgt_`. An existing `ferry.db` (and its backups) is renamed on first start; encrypted data, remembered computers and browser settings carry over untouched.

### New
- API tokens (Settings › API tokens): create, edit (name, read or read+write, sections, expiry), rotate, revoke. Each token carries its own wrapped copy of the vault key, so scripts get full end-to-end encryption and the server still can't decrypt anything.
- `lugger api` CLI in the same binary: whoami, ls, cat, get, clip (text or image), code, note, upload, edit, pin, rm, watch. `internal/client` for Go programs. See docs/api.md.
- Profiles: name and email from SSO, an avatar in the sidebar, and your look (skin, mode, accent, editor settings) follows you to every computer.
- Settings › Storage (admins): largest file, default storage per person, personal allowances, a total cap and clipboard retention, applied at once without a restart; remove a person and their data.
- Files shows your usage and refuses uploads that won't fit before encrypting anything.

### Security
- Bearer-token requests skip SSO at the proxy but are checked by Lugger: hashed auth value, expiry, sections, read/write, per-IP limit on failures. Tokens can't reach the vault, other tokens, settings or the page. Resetting a vault revokes its tokens.
- Monaco's bundled DOMPurify pinned to 3.5.1.

## 0.1.0 - 2026-12-08
First release (as Ferry): clipboard, code, notes and files between computers, end-to-end encrypted.

### New
- Clipboard: paste text or screenshots anywhere, live on every signed-in computer, copy back in one click (images too, Safari and Firefox included), pin, clear.
- Code: Monaco editor, language from the file name or auto-detected, syntax errors for 15+ languages, Problems panel, plugins (Transform menu, right-click, Ctrl+Shift+P), autosave with conflict handling between computers.
- Plugins: YAML↔JSON, CSV↔JSON, format/minify/sort JSON, format XML/YAML, Base64, URL, HTML escape, JWT decode, SHA-256/SHA-1, timestamps↔dates, line tools, case tools.
- Notes: notepad with Markdown preview, autosave.
- Files: encrypted chunked upload and download, progress, up to 10 GiB each.
- Home dashboard and Pastefy-style quick paste.
- Looks: Sightline, Midnight, Paper, Terminal, Nord; light, dark or match system; 7 accents; editor themes.
- Security: AES-256-GCM in the browser, PBKDF2 600k passphrase, recovery key, vault token on every API call, Authentik forward-auth + proxy secret.
- Ops: /healthz, /readyz, Settings › About (database, disk, runs-out-in, backups), nightly database backup, hourly metrics, append-only audit log, live log level.
