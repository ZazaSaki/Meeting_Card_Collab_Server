# Meeting Card Collab Server

A self-hosted sync server for the **Meeting Composer** Obsidian plugin ([Meeting_Card_Collab_Obsidian_Plugin](https://github.com/ZazaSaki/Meeting_Card_Collab_Obsidian_Plugin)). It provides:

- **Accounts and workspaces.** Users, workspaces and roles (`owner` / `editor` / `viewer`). Invites are one-time codes.
- **Live collaboration.** Every synced file is a Yjs document, served by Hocuspocus over WebSocket. Each Obsidian editor is bound to it with `y-codemirror.next`, so people see each other's letters and cursors as they type.
- **A read-only web viewer.** It shows the cards (with their recall history) and the `.orgboard` board views. It is parsed with the plugin's own pure modules, vendored in [`shared/`](shared/README.md).

```
Obsidian (plugin) ──WebSocket /collab (Yjs/Hocuspocus, JWT)──┐
Obsidian (plugin) ───────────────────────────────────────────┤──► server (Node 20, one port)
Browser (web UI) ──── REST (JWT) + static files ─────────────┘     ├─ REST: auth, workspaces, invites, members, snapshot
                                                                    ├─ Hocuspocus: 1 Y.Doc per file + 1 tree doc per workspace
                                                                    ├─ SQLite: users, members, invites, refresh tokens, Yjs state
                                                                    └─ markdown mirror DATA_DIR/workspaces/<id>/files/… → shared/core
```

## Quick start (development)

```bash
npm install
cp .env.example .env          # for local dev set HOST=127.0.0.1
npm test                      # vitest: auth, roles, two clients converging, snapshot
npm run build                 # typecheck + dist/index.js + web/dist
npm start                     # node dist/index.js
```

The first account registers without an invite and becomes the admin. Use it to create a workspace (from the plugin settings, or with `POST /workspaces`). Anyone else needs an invite code from the workspace owner.

To deploy on a Linux machine (a systemd user unit and nightly backups, or Docker), see [deploy/DEPLOY.md](deploy/DEPLOY.md).

### Accounts

- **First account:** `deploy/install.sh` writes a random `SETUP_CODE` into the env file. Type it in the plugin's *Invite code* field when you create the first account; that account is the admin.
- **Everyone else:** a workspace owner clicks *Invite someone* in the plugin settings (or calls `POST /workspaces/:id/invites`) and shares the one-time code. The new person creates their account in their own plugin settings with that code.
- `OPEN_REGISTRATION=true` lets anyone who can reach the server register without a code. Leave it off unless the server is private.

### Security notes

- Passwords are hashed with argon2id; access tokens are short-lived JWTs, refresh tokens rotate on every use.
- Login and register are rate-limited, and an account locks for 15 minutes after 5 failed logins.
- Plain HTTP is only acceptable on a private network (for example a VPN such as Tailscale). Put TLS in front (Caddy, Tailscale Funnel, …) before exposing the server to the internet.

## API

| Method | Path | Who | What |
|---|---|---|---|
| GET | `/health` | anyone | `{ ok, documents, connections, uptimeSeconds }` |
| GET | `/auth/status` | anyone | `{ hasUsers, openRegistration }` |
| POST | `/auth/register` | anyone (rate-limited) | `{ email, password, name, inviteCode? }`. This needs an invite unless it is the first user. It returns the tokens. |
| POST | `/auth/login` | anyone (rate-limited, lockout) | `{ email, password }` → `{ user, accessToken, refreshToken, … }` |
| POST | `/auth/refresh` | anyone | `{ refreshToken }` → a new pair. Refresh tokens are single-use (rotation). |
| POST | `/auth/logout` | anyone | `{ refreshToken }` revokes the token. |
| GET | `/me` | user | the user plus their workspaces and roles |
| POST | `/workspaces` | user | `{ name }`: creates a workspace, with the caller as owner |
| GET | `/workspaces/:id` | member | the workspace and your role |
| GET | `/workspaces/:id/members` | member | the members, plus pending invites (shown only to the owner) |
| PATCH / DELETE | `/workspaces/:id/members/:userId` | owner | change a role (`editor` / `viewer`) or remove a member |
| POST | `/workspaces/:id/invites` | owner | `{ role: "editor" \| "viewer", expiresInDays? }` → `{ code }` (one-time) |
| POST | `/invites/:code/accept` | user | join a workspace with a code |
| GET | `/workspaces/:id/snapshot` | member | parsed cards, duplicates, boards and file dates. It supports ETag / 304. |
| GET | `/workspaces/:id/file?path=` | member | the raw mirrored file |
| WS | `/collab` | member | the Hocuspocus endpoint. The provider token is the access JWT. |

Document names:

- `ws:<workspaceId>/<vault-relative path>` is a file. Its content is the `Y.Text` named `content`.
- `ws:<workspaceId>::tree` is the file tree: a `Y.Map` named `files`, mapping each path to `{ deleted?, renamedTo?, updatedAt, by }`.

## Architecture decisions (ADRs)

### ADR-1: Yjs with Hocuspocus for live editing
- **Decision.** Use the Yjs CRDT with one `Y.Doc` per vault file. Hocuspocus 3 serves the docs (it multiplexes many docs over one WebSocket). The plugin binds open editors with `y-codemirror.next` and uses Yjs *awareness* for cursors.
- **Why.** A CRDT merges concurrent edits character by character without a central lock. Offline edits also merge on reconnect. y-codemirror.next works directly with Obsidian's CodeMirror 6.
- **Alternatives.** Operational transform (`@codemirror/collab`) needs a central authority and no offline queue. Automerge is heavier, and there's no CM6 binding of the same quality. A plain file sync (Nextcloud, Obsidian Sync) can't do live typing and creates conflicts.
- **Versions.** Hocuspocus 3.4.4. Version 4 needs Node 22, and this PC runs Node 20.

### ADR-2: SQLite for all state
- **Decision.** One SQLite file (better-sqlite3, WAL) holds the users, workspaces, members, invites, refresh tokens, login-failure counters and the binary Yjs state of every document (the `documents` table). After each debounced store, the server also writes a **markdown mirror** of each document to disk.
- **Why.** It's a single file, so backups are easy (`sqlite3 .backup`). It needs no extra service and stays light on a small home server. The mirror makes the notes readable without Yjs, for the web viewer, backups and emergency recovery.
- **Note.** The plan named `@hocuspocus/extension-sqlite`. That package uses the `sqlite3` driver, so the server uses `@hocuspocus/extension-database` on top of the same better-sqlite3 connection instead. That leaves one native SQLite driver and one database.

### ADR-3: Short-lived JWTs and rotating refresh tokens
- **Decision.** Passwords are hashed with argon2id. Access tokens are HS256 JWTs that last 15 minutes. Refresh tokens are 256-bit random strings that last 30 days. Only their SHA-256 is stored, and each one works once: refreshing rotates it.
- **WebSocket.** The access JWT is the Hocuspocus provider token. The server checks it in `onAuthenticate`, and workspace membership is checked for each document. **Viewers get read-only connections**: the server drops their updates.
- **Hardening.** Auth routes are limited to 20 requests a minute per IP. After 5 failed logins in 15 minutes, the account is locked for 15 minutes. Request bodies are capped at 64 kB, WebSocket messages at 8 MB, and mirrored docs at 5 MB. CORS is allowed only for the origins in `CORS_ORIGINS`; the web UI is same-origin, and Obsidian uses `requestUrl`. Security headers include a strict CSP.
- **Registration.** Invite-code registration is the default: only the very first account can register freely. Setting `OPEN_REGISTRATION=true` opens registration to anyone.

### ADR-4: Folder scope — only the minutes and the boards
- **Decision.** The plugin syncs `*.md` files under the synced folders (setting *Synced folders*, one per line; by default the minutes folder) and every `*.orgboard` file in the vault. Dot-folders (`.obsidian`, `.trash`) and conflict copies are never synced.
- **Why.** The rest of a personal vault stays private, and the server stores less.
- **Conflict copies.** These are files named `name (conflict YYYY-MM-DD HH-mm).md`, created only on the first sync when both sides differ. They stay **local**: they aren't uploaded, and the card index skips them, because their `^card-` ids would show up as duplicates.

### ADR-5: Reconcile rules
- **First sync of a vault.** Files only on the server are downloaded, and files only on the vault are uploaded. When both exist and differ, the **server version wins**, and the local text is kept as a conflict copy. The first sync never deletes anything.
- **After the first sync.** Deletes and renames are propagated through the tree doc. Deleted files go to the vault's `.trash` folder, so they can be recovered. A file that's missing locally while Obsidian was closed is restored, not deleted, which is the safe default.
- **Offline edits** are kept in IndexedDB (`y-indexeddb`) and merge on reconnect. A file edited on disk while Obsidian was closed is compared with the last synced text and merged in. A conflict copy is only made if the same region was also changed remotely.

### ADR-6: The web viewer reuses the plugin's core modules (`shared/`)
- **Decision.** The server parses the mirror with `cardParser` and `cardIndex`, and `boardFile` validates the boards. The browser renders board columns with `boardEngine` and `pendingTopics`. Both import the plugin's own TypeScript files (esbuild and Vite bundle them), so the behaviour is identical and nothing is copied.
- **Phase 1 is read-only.** Later, editing can apply `shared/core/mutations.ts` to the document's `Y.Text` on the server (`openDirectConnection`). Clients would then receive the edit like any other remote change.
