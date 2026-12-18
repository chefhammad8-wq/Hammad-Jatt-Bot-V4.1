# API Documentation — Hammad Jutt Bot V4.1 Pro Max

The backend exposes **one shared operation layer** (`backend/operations.js`, 37 operations) through two transports:

1. **Electron IPC** — `window.hjDesktop.invoke(channel, payload)` from the dashboard window. The preload bridge forwards `{ channel, payload }` over the single IPC channel `hj:invoke`; the main process replies with the operation result object.
2. **Local HTTP API** — `http://127.0.0.1:<port>/api/...`, used when the dashboard is served by `backend/server.js` (Node-only mode) or inside the Electron in-process server.

Both transports call the same handlers, validators, database and logger. No operation exposes Node.js, `fs`, `child_process` or arbitrary shell access.

---

## 1. Common conventions

### 1.1 Payloads and validation

- Payloads must be plain JSON objects (not arrays, strings, numbers, booleans, `null`).
- Strings are trimmed and sanitised; objects/booleans are rejected where text is expected.
- Unknown or malformed fields produce `VALIDATION_ERROR` with HTTP status 400 (IPC: `statusCode: 400`).
- Database is SQLite with parameterised statements throughout.

### 1.2 HTTP envelope

Success (HTTP 200, or 201 for `POST /api/services` when a new record was created):

```json
{ "ok": true, "...": "operation-specific fields" }
```

Error (HTTP 4xx/5xx):

```json
{ "ok": false, "error": "Human readable message", "code": "ERROR_CODE" }
```

Stack traces and internal SQL/path details are never returned. Unexpected internal failures are masked as `INTERNAL_ERROR` (HTTP 500, message `Unexpected backend error. Details were written to the error log. (Error report #N)`); the full detail is stored in `error_reports`.

### 1.3 IPC response

```json
{ "ok": true, "...": "operation-specific fields" }
```

or

```json
{ "ok": false, "error": "...", "code": "...", "statusCode": 400 }
```

Preload-level rejections (before reaching the backend):
- `Error('IPC channel is required.')` when `channel` is not a non-empty string.
- `Error('IPC payload must be an object.')` when `payload` is neither a plain object nor `undefined`/`null`.

Untrusted sender (`event.sender` is not the main window, or frame is not the top frame on the local origin):

```json
{ "ok": false, "error": "Request blocked: untrusted sender.", "code": "FORBIDDEN" }
```

### 1.4 Common error codes

| Code | Typical HTTP status | Meaning |
| --- | --- | --- |
| `VALIDATION_ERROR` | 400 | Invalid/missing payload field or query filter |
| `INVALID_JSON` | 400 | Request body is not a JSON object |
| `CONFIRMATION_REQUIRED` | 400 | Destructive operation sent without its confirmation token |
| `UNSUPPORTED_MEDIA_TYPE` | 415 | Body present but `Content-Type` is not `application/json` |
| `PAYLOAD_TOO_LARGE` | 413 | Body exceeds limit (512 KB default; 130 MB for service endpoints) |
| `FORBIDDEN` | 403 / IPC only | Host/Origin check failed (HTTP) or untrusted IPC sender |
| `METHOD_NOT_ALLOWED` | 405 | Known route with wrong method, or `OPTIONS` |
| `NOT_FOUND` | 404 | Missing record/profile/route |
| `CONFLICT` / `PROFILE_NAME_EXISTS` | 409 | Duplicate application-owned profile name |
| `PERMISSION_DENIED` | 403 | Filesystem access denied while handling a request |
| `RESOURCE_BUSY` | 409 | File or folder in use by another process |
| `UNKNOWN_OPERATION` | 404 (IPC only) | Channel name not in the allow-list |
| `UNSAFE_PATH` | 400 | Path containment / symlink refusal |
| `CHROME_NOT_FOUND` | 500 | Google Chrome executable not found on launch |
| `CHROME_LAUNCH_FAILED` | 500 | Spawn error while launching Chrome |
| `BACKUP_INVALID` | 400 | Backup file failed integrity verification during restore |
| `DB_NOT_OPEN` / `DATABASE_UNAVAILABLE` / `DATABASE_OPEN_FAILED` / `DATABASE_RECOVERY_FAILED` / `MIGRATION_FAILED` / `DATA_DIR_INVALID` / `RESTORE_FAILED` | 500 (409 for `DATABASE_OPEN_FAILED` when locked) | Database lifecycle failures |
| `AUTH_NOT_CONFIGURED` | 503 | Official Facebook sign-in has no valid Meta credentials/redirect URI configured on this PC |
| `AUTH_PORT_BUSY` | 409 | The local sign-in callback port is already in use |
| `AUTH_PORT_DENIED` | 403 | Windows denied binding the callback port (use a port above 1024) |
| `AUTH_CALLBACK_FAILED` | 500 | Local sign-in callback listener could not start |
| `AUTH_OPEN_FAILED` | 500 | System browser could not be opened for official sign-in |
| `AUTH_SESSION_NOT_FOUND` | 404 | Unknown or expired official sign-in session id |
| `AUTH_VAULT_ERROR` | 500 | Encrypted sign-in token could not be removed from the vault |
| `INTERNAL_ERROR` | 500 | Unexpected exception (details in `error_reports`) |

### 1.5 Confirmation tokens (destructive operations)

| Operation | Required field |
| --- | --- |
| `chrome.delete`, `chrome.deleteAll` | `confirm: "DELETE_PROFILES"` |
| `db.restore` | `confirm: "RESTORE_DATABASE"` |

Missing/invalid token → `CONFIRMATION_REQUIRED`; nothing is changed.

### 1.6 HTTP transport rules

- Binds `127.0.0.1` only (Electron uses port `0`; Node CLI defaults to `47821` and auto-increments up to 20 times when the port is busy and not explicitly configured).
- `Host` header must be `127.0.0.1[:port]` or `localhost[:port]`; otherwise 403 `FORBIDDEN`.
- If an `Origin` header is present it must equal `http://<Host>`; otherwise 403 `FORBIDDEN`. `OPTIONS` → 405 (no CORS preflight support).
- Non-GET requests with a body must send `Content-Type: application/json` (415 otherwise).
- Query parameters are passed as string values; `q` is treated as `search` where supported.
- Response headers on every response: `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cross-Origin-Resource-Policy: same-origin`.
- Static content: `GET /` and `GET /index.html` serve the dashboard HTML; `GET /favicon.ico` returns 204; every other non-`/api/` path returns 404 JSON.

---

## 2. HTTP endpoints

### 2.1 Static

| Method | Path | Description |
| --- | --- | --- |
| GET | `/` or `/index.html` | Existing dashboard HTML (`index.html`) |
| GET | `/favicon.ico` | 204 No Content |

### 2.2 App / Settings / Preferences

| Method | Path | Operation | Body / Query |
| --- | --- | --- | --- |
| GET | `/api/health` | `app.health` | — |
| GET | `/api/app/info` | `app.info` | — |
| GET | `/api/settings` | `settings.get` | optional `?key=<key>` |
| GET | `/api/settings/:key` | `settings.get` | — |
| PUT | `/api/settings` | `settings.set` | `{ "key": "...", "value": ... }` |
| PUT | `/api/settings/:key` | `settings.set` | `{ "value": ... }` (value field required) |
| GET | `/api/preferences` | `preferences.get` | — |
| PUT | `/api/preferences` | `preferences.set` | any subset of preference keys |

### 2.3 Chrome Profiles

| Method | Path | Operation | Body |
| --- | --- | --- | --- |
| GET | `/api/chrome/profiles` | `chrome.list` | — |
| POST | `/api/chrome/profiles/open` | `chrome.open` | `{ "id": "Default" }` or app id |
| POST | `/api/chrome/profiles/open-batch` | `chrome.openBatch` | `{ "ids": [...], "mode": "fast"\|"slow", "delayMs": 0..120000 }` (`delayMs` used for slow only, default 0) |
| POST | `/api/chrome/profiles/create` | `chrome.create` | `{ "name": "Profile name" }` |
| POST | `/api/chrome/profiles/rename` | `chrome.rename` | `{ "id": "app-...", "name": "New name" }` |
| POST | `/api/chrome/profiles/delete` | `chrome.delete` | `{ "ids": [...], "confirm": "DELETE_PROFILES" }` |
| POST | `/api/chrome/profiles/delete-all` | `chrome.deleteAll` | `{ "confirm": "DELETE_PROFILES" }` |
| POST | `/api/chrome/profiles/restore` | `chrome.restore` | `{ "ids": [...] }` (optional; omit to restore all hidden personal profiles) |

### 2.4 Services

| Method | Path | Operation | Body / Query |
| --- | --- | --- | --- |
| GET | `/api/services` | `services.list` | `?status=&category=&condition=&locationMethod=&search=&sort=&limit=&offset=` |
| GET | `/api/services/search` | `services.search` | same query filters (also returns `filters`) |
| GET | `/api/services/stats` | `services.stats` | — |
| GET | `/api/services/:id` | `services.get` | — |
| POST | `/api/services` | `services.save` | service record object as body; 201 when created, 200 when updated |
| POST | `/api/services/save` | `services.save` | `{ "record": { ...service record... } }` |
| PUT | `/api/services/:id` | `services.update` | service record fields as body (`status`, `numTabs`, ...) |
| DELETE | `/api/services/:id` | `services.delete` | — |

Body limits: 130 MB for `/api/services`, `/api/services/save` and `/api/services/:id` (base64 pictures); 512 KB for all other routes.

### 2.5 Reports, errors, database

| Method | Path | Operation | Body / Query |
| --- | --- | --- | --- |
| GET | `/api/reports/activity` | `reports.activity` | `?level=&category=&action=&entityId=&search=&from=&to=&limit=&offset=` |
| GET | `/api/reports/profile-launches` | `reports.launchLogs` | `?profileId=&kind=&mode=&status=&search=&from=&to=&limit=&offset=` |
| GET | `/api/reports/errors` | `reports.errors` | `?source=&resolved=&search=&from=&to=&limit=&offset=` |
| POST | `/api/reports/errors/:id/resolve` | `reports.resolveError` | `{ "resolved": true\|false }` (default true) |
| GET | `/api/reports/export` | CSV download | `?type=activity\|profile_launches\|service_operations\|errors` + filters of that type. Returns `text/csv` with `Content-Disposition: attachment; filename="hjbot-<type>-<stamp>-<hex>.csv"` and does not write to `data/exports` (records `download_csv` activity) |
| POST | `/api/errors/report` | `errors.report` | `{ source?, action?, entityType?, entityId?, message?, stack?, details? }` |
| GET | `/api/database/integrity` | `db.integrity` | — |
| POST | `/api/database/backup` | `db.backup` | `{ "label"?: "manual", "skipIfExists"?: false }` |
| GET | `/api/database/backups` | `db.backups` | — |
| POST | `/api/database/restore` | `db.restore` | `{ "fileName": "hjbot-backup-...db", "confirm": "RESTORE_DATABASE" }` |
| GET | `/api/database/recovery` | `db.recovery` | — |

`reports.exportCsv` (IPC/channel) writes the same CSV into `data/exports/` and returns metadata (see §3); the HTTP `/api/reports/export` route streams the CSV instead.

**Phase 2 scope note:** CSV Import/Export is out of Phase 2 scope and the Phase 2 Reports Dashboard does not use these CSV endpoints. The endpoints above are pre-existing Phase 1 backend functionality kept unchanged.

### 2.6 Official account authentication

| Method | Path | Operation | Body |
| --- | --- | --- | --- |
| GET | `/api/auth/status` | `auth.status` | — |
| POST | `/api/auth/start` | `auth.start` | `{ "accountId": "ACC-...", "accountName"?: "...", "username"?: "..." }` |
| POST | `/api/auth/poll` | `auth.poll` | `{ "sessionId": "<uuid>" }` |
| POST | `/api/auth/cancel` | `auth.cancel` | `{ "sessionId": "<uuid>" }` |
| POST | `/api/auth/disconnect` | `auth.disconnect` | `{ "accountId": "ACC-..." }` |

The OAuth callback itself is handled by a temporary loopback listener on the configured redirect URI (default `http://localhost:7788/auth/facebook/callback`, bound to `127.0.0.1`), not by the main API server. See [SETUP_OFFICIAL_AUTH.md](SETUP_OFFICIAL_AUTH.md).

---

## 3. Operations reference (IPC channels and HTTP-backed operations)

Channel names are the exact strings accepted by `window.hjDesktop.invoke(channel, payload)` and listed by `operations.listChannels()`.

### App

| Channel | Payload | Returns |
| --- | --- | --- |
| `app.info` | `{}` | `{ info: { name, version, backend: "node", database: "sqlite", electron: boolean } }` |
| `app.health` | `{}` | `{ status: "ready", version: "4.1.0", database: "ok" }` |

### Settings / Preferences

| Channel | Payload | Returns |
| --- | --- | --- |
| `settings.get` | `{}` or `{ key }` | `{ settings: {...} }` or `{ key, value }` |
| `settings.set` | `{ key, value }` | `{ key, value }` (validated & trimmed; logs `update_setting`) |
| `preferences.get` | `{}` | `{ preferences: { chromeSlowOpenDelayMs, confirmBeforeDelete, lastSelectedView } }` |
| `preferences.set` | subset of `{ chromeSlowOpenDelayMs, confirmBeforeDelete, lastSelectedView }` | `{ preferences }` (logs `update_preferences`) |

- Settings keys: `application.name` (text ≤ 100, required), `application.autoBackupOnStart` (boolean), `reports.maxRows` (integer 10–5000). Unknown key → `VALIDATION_ERROR`.
- Preferences: `chromeSlowOpenDelayMs` integer 0–120000 (default 1500); `confirmBeforeDelete` boolean (default true); `lastSelectedView` one of `'' | dashboard | services | vip | profiles | images | videos | reports`.

### Chrome Profiles

| Channel | Payload | Returns |
| --- | --- | --- |
| `chrome.list` | `{}` | `{ chromeAvailable: boolean, profiles: [{ id, name, status, kind, owned, canDelete, canRemoveFromList, lastLaunch }] }` |
| `chrome.open` | `{ id }` | `{ id, name, pid, kind, owned, launchedAt }` |
| `chrome.openBatch` | `{ ids, mode: "fast"\|"slow", delayMs? }` | `{ mode, delayMs, total, succeeded, failed, results: [{ id, name, ok, pid?, kind?, owned?, error? }] }` |
| `chrome.create` | `{ name }` | `{ profile }` |
| `chrome.rename` | `{ id, name }` | `{ profile }` |
| `chrome.delete` | `{ ids, confirm: "DELETE_PROFILES" }` | `{ results, warning, summary }` |
| `chrome.deleteAll` | `{ confirm: "DELETE_PROFILES" }` | `{ results, warning, summary }` |
| `chrome.restore` | `{ ids? }` | `{ restored: ["Default", ...] }` |

Profile fields:

- `id`: personal `"Default"` or `"Profile N"`; app-owned `"app-<uuid>"`.
- `name`: display name from Chrome `Local State`/`Preferences` (falls back to id) or the app-owned profile name.
- `status`: `"Ready"` (folder exists and has `Preferences`, or app-owned folder exists), `"Incomplete"` (folder exists without `Preferences`), `"Missing"` (listed in `Local State`/DB but folder missing).
- `kind`: `"personal"` or `"app"`; `owned`: true only for app-owned; `canDelete`: `kind==="app" && owned`; `canRemoveFromList`: `kind==="personal"`.
- `lastLaunch`: `null` or `{ status: "Launched"|"Failed", at, error, pid }`.

Behaviour:

- `chrome.list` syncs detected personal profiles into SQLite and hides profiles removed from the app list (`hidden = 1`). Hidden personal profiles are not returned and cannot be opened until restored.
- `chrome.open` validates the id (`Default`, `Profile N`, or `app-<uuid>`). Personal profiles are read from `CHROME_USER_DATA_DIR` / default Chrome location; app-owned profiles use `<dataDir>/chrome-profiles/<id>` with `--profile-directory=Default`. Missing Chrome → `CHROME_NOT_FOUND`; unknown profile → `NOT_FOUND`. Every attempt is recorded in `profile_launch_logs` and `activity_logs` (`launch_profile` / `launch_failed`).
- `chrome.openBatch`: `ids` 1–100 unique profile ids; `mode` `fast` launches all in parallel, `slow` launches sequentially waiting `delayMs` (0–120000, default 0) between launches. Unknown id → `NOT_FOUND` before launching anything. Logs `launch_batch`.
- `chrome.create`: name 1–60 chars, unique case-insensitively among app-owned profiles (`PROFILE_NAME_EXISTS`), creates folder + `.hjbot-owned.json` marker + DB row.
- `chrome.rename`: app-owned only; same validation/uniqueness as create.
- `chrome.delete` / `chrome.deleteAll`:
  - Personal ids → DB `hidden = 1` only. Result item: `{ id, name, ok: true, action: "removed-from-list", permanent: false, message }`.
  - App-owned ids → folder deleted and DB row removed only if owned, inside owned root, not a symlink, not in use by Chrome. Result item: `{ id, name, ok: true, action: "deleted-owned", permanent: true, message }` or `{ ok: false, action: "none", error }` (e.g. `Profile is open in Chrome. Close that Chrome window and try again.`).
  - `summary`: `{ total, deletedOwned, removedPersonal, failed }`.
- `chrome.restore`: restores hidden personal profiles (all when `ids` omitted). `ids` may contain only personal profile ids (max 500).

### Services

| Channel | Payload | Returns |
| --- | --- | --- |
| `services.list` | filters (below) | `{ services: [...], total, limit, offset }` |
| `services.search` | filters (below) | `{ services, total, limit, offset, filters: { search, category, condition, status, locationMethod, sort } }` |
| `services.get` | `{ id }` | `{ service }` |
| `services.save` | `{ record }` | `{ service, created: boolean }` |
| `services.update` | `{ id, record }` (or `{ id, service }`) | `{ service }` |
| `services.delete` | `{ id }` | `{ id, deleted: true }` |
| `services.stats` | `{}` | `{ stats: { total, services, drafts, byCategory: {...} } }` |

Filters: `search` (or `q`, ≤ 100 chars, SQL LIKE wildcards escaped), `category` (Household, Tools, Car Parts, Auto Parts, Furniture, Electronics, Other), `condition` (New, Old), `status` (draft, service), `locationMethod` (Search Location, GPS Location, One by One, Random), `sort` (`updated_desc` default, `updated_asc`, `created_desc`, `title_asc`), `limit` (default 200, max 1000), `offset` (≥ 0).

Service record validation (`services.save` / `services.update`):

- `id`: optional on save (generated `svc_<20 hex>` when missing); pattern `/^[A-Za-z0-9][A-Za-z0-9_-]{2,79}$/`.
- `status`: required, `"draft"` or `"service"`.
- `numTabs`: whole number 1–100000 (required for `service`; may be empty/null for drafts).
- `condition`: `New` | `Old` (required for `service`).
- `category`: one of the 7 categories (required for `service`).
- `title`: text ≤ 200 (required for `service`, trimmed).
- `description`: multi-line text ≤ 5000 (required for `service`).
- `locationMethod`: one of the 4 methods (required for `service`).
- `location`: text ≤ 300 (optional).
- `images`: array ≤ 10 pictures, each `{ name (required, ≤ 255), type: "image/jpeg"|"image/jpg"|"image/png", dataUrl: "data:image/(jpeg|png);base64,..." }`, type must match data, ≤ 8 MB decoded bytes, dataUrl ≤ 12 MB. Extra fields (e.g. `createdAt`, `updatedAt`, `imageCount`) are ignored/overwritten.
- A draft with no existing record must contain at least one non-empty field or picture (rejected with `VALIDATION_ERROR`). A draft may have empty optional fields.
- Logs: `create_service`, `update_service`, `create_draft`, `update_draft`, `delete_service`, `delete_draft` in category `service` (image data is never written to logs).

`service` object fields: `id, status, numTabs, condition, category, title, description, locationMethod, location, images, createdAt, updatedAt`.

### Reports

| Channel | Payload | Returns |
| --- | --- | --- |
| `reports.activity` | `{ level?, category?, action?, entityId?, search?/q?, from?, to?, limit?, offset? }` | `{ items, total, limit, offset }` |
| `reports.launchLogs` | `{ profileId?, kind?, mode?, status?, search?/q?, from?, to?, limit?, offset? }` | `{ items, total, limit, offset }` |
| `reports.errors` | `{ source?, resolved?, search?/q?, from?, to?, limit?, offset? }` | `{ items, total, limit, offset }` |
| `reports.resolveError` | `{ id, resolved?: boolean }` | `{ error }` (set `resolved:false` to reopen) |
| `reports.exportCsv` | `{ type, ...filters of that type }` | `{ type, fileName, relativePath, rowCount, totalMatches, sizeBytes, createdAt }` |
| `errors.report` | `{ source?, action?, entityType?, entityId?, message?, stack?, details? }` | `{ id }` |

Filters:

- `activity`: `level` ∈ info/warn/error; `category` ∈ app, chrome_profile, service, database, settings, report, http, ipc, backend, error, auth; `action` and `entityId` text; `search` matches message/details; `from`/`to` accept `YYYY-MM-DD` or full ISO timestamps (`from` start of day, `to` end of day). `limit` default 100, max 1000.
- `launchLogs`: `profileId`; `kind` ∈ personal/app; `mode` ∈ single/fast/slow; `status` ∈ Launched/Failed; `search` matches profile name/id/error.
- `errors`: `source`; `resolved` boolean (`true`/`false`/`1`/`0`); `search` matches message/action/source.
- Paging: default `limit` 100, max 1000 for list operations (5000 for exports); default export limit = `reports.maxRows` (default 1000, min 10, max 5000). Invalid filters → `VALIDATION_ERROR`.
- Item shapes:
  - Activity: `{ id, createdAt, level, category, action, entityType, entityId, message, details, durationMs }`.
  - Launch log: `{ id, createdAt, profileId, profileName, kind, mode, status, error, pid, delayMs, durationMs }`.
  - Error report: `{ id, createdAt, source, action, entityType, entityId, message, stack, details, resolved, resolvedAt }`.
- `errors.report` source defaults to `frontend`, message to `Frontend reported an error`. Sensitive keys in `details` (password, cookie, token, secret, authorization, session, case-insensitive) are stored as `"[REDACTED]"`; data URLs are omitted.
- `resolveError`: `id` positive integer; unknown → `NOT_FOUND`. Logs `resolve_error` / `reopen_error`.
- `reports.exportCsv` types (alias `service-operations` accepted, normalised to `service_operations`):
  - `activity`: all activity logs (filters as `reports.activity`).
  - `service_operations`: activity logs filtered to `category: "service"` (other activity filters still apply).
  - `profile_launches`: launch logs (filters as `reports.launchLogs`).
  - `errors`: error reports (filters as `reports.errors`).
  - Output: UTF-8 BOM + CRLF rows, cells starting with `= + - @` prefixed with `'`, quotes doubled, size/row limits from settings. File name `hjbot-<type>-<stamp>-<4 hex>.csv` written under `<dataDir>/exports/` (unique). Logs `export_csv`.
  - Legacy Phase 1 behaviour, retained unchanged. CSV Import/Export is not part of Phase 2 scope and the Phase 2 Reports Dashboard exposes no CSV/export/download controls.

### Official account authentication

| Channel | Payload | Returns |
| --- | --- | --- |
| `auth.status` | `{}` | `{ provider: "facebook", configured, missing, issues, configSource, redirectUri, graphVersion, scopes: ["public_profile"], setupFile, accounts: [...] }` — never contains secrets or tokens |
| `auth.start` | `{ accountId, accountName?, username? }` | `{ sessionId, authUrl, expiresAt, opened: true }`; opens the system browser. `AUTH_NOT_CONFIGURED` (503) when Meta credentials/redirect URI are missing or invalid |
| `auth.poll` | `{ sessionId }` | `{ session: { sessionId, provider, accountId, status, createdAt, expiresAt, connectedAt?, tokenExpiresAt?, profile?: { providerUserId, name }, error? } }` |
| `auth.cancel` | `{ sessionId }` | `{ session }` (pending → cancelled) |
| `auth.disconnect` | `{ accountId }` | `{ disconnected: boolean, accountId }` (removes the encrypted token record and backend account metadata) |

Details:

- `accountId`: `/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/`. `accountName` / `username`: optional text ≤ 80 chars; rejected if they contain `=` or `;` (credential-like data).
- `sessionId`: UUID v4 format (`8-4-4-4-12` hex). Unknown session → `AUTH_SESSION_NOT_FOUND` (404).
- Session statuses: `pending` → `exchanging` → `completed` | `failed` | `cancelled`. Sessions expire after 10 minutes; `auth.poll` triggers cleanup of expired sessions.
- On `completed`, the access token is encrypted with AES-256-GCM and written to `<dataDir>/auth/vault/<sha256>.json`; account metadata (provider, provider user id, name, username, status `Authenticated`, timestamps, token expiry — **no token**) is written to `<dataDir>/auth/accounts.json`. Activity actions: `official_login_started`, `official_login_completed`, `official_login_failed`, `official_login_denied`, `official_login_disconnected` (category `auth`).
- Errors from the provider are redacted (`token=`, `access_token=`, `secret=`, `code=`, `state=` values replaced) and never include tokens or app secret.
- Configuration is server-side only: `<dataDir>/auth/facebook.json`, project `config.json`, `HJBOT_AUTH_CONFIG`, or `FACEBOOK_APP_ID` / `FACEBOOK_APP_SECRET` / `FACEBOOK_REDIRECT_URI` / `FACEBOOK_GRAPH_VERSION` env vars. See [SETUP_OFFICIAL_AUTH.md](SETUP_OFFICIAL_AUTH.md).

### Database

| Channel | Payload | Returns |
| --- | --- | --- |
| `db.integrity` | `{}` | `{ integrity: { status: "ok"\|"failed", result } }` |
| `db.backup` | `{ label?, skipIfExists? }` | `{ backup: { fileName, label, skipped, sizeBytes, relativePath, integrity: "ok", createdAt } }` |
| `db.backups` | `{}` | `{ backups: [{ fileName, label, sizeBytes, createdAt, relativePath }] }` (newest first) |
| `db.restore` | `{ fileName, confirm: "RESTORE_DATABASE" }` | `{ restore: { restored: true, fileName, safetyBackup, migrationsApplied } }` |
| `db.recovery` | `{}` | `{ recovery: { status: "ok"\|"recovered"\|"reinitialized", backupUsed, corruptFile, reason, rejectedBackups? } }` |

- Backup `label` (optional, default `manual`): lowercase letters, digits and hyphens, 1–41 chars matching `/^[a-z0-9][a-z0-9-]{0,40}$/`. Invalid → `VALIDATION_ERROR`.
- Backups are created with SQLite `VACUUM INTO` into `<dataDir>/backups/hjbot-backup-<label>-<stamp>[-<rand>].db` and verified with `PRAGMA integrity_check`.
- Restore requires `RESTORE_DATABASE`; the file name must match the backup pattern and exist in `backups/` (`NOT_FOUND` otherwise); the backup is integrity-verified (`BACKUP_INVALID`); a `pre-restore` safety backup is created first; on any failure the safety backup is restored (`RESTORE_FAILED`).

---

## 4. Example calls (IPC)

```js
// Read profiles
const list = await window.hjDesktop.invoke('chrome.list', {});
// { ok: true, chromeAvailable: true, profiles: [...] }

// Fast open two profiles
const batch = await window.hjDesktop.invoke('chrome.openBatch', { ids: ['Default', 'Profile 1'], mode: 'fast' });
// { ok: true, mode: 'fast', delayMs: 0, total: 2, succeeded: 2, failed: 0, results: [...] }

// Delete requires confirmation token (normally sent by the dashboard after window.confirm)
const del = await window.hjDesktop.invoke('chrome.delete', { ids: ['Default'], confirm: 'DELETE_PROFILES' });
// { ok: true, results: [{ id: 'Default', action: 'removed-from-list', permanent: false, ... }], warning: null, summary: {...} }

// Save a service
const saved = await window.hjDesktop.invoke('services.save', { record: {
  status: 'service', numTabs: 4, condition: 'New', category: 'Tools',
  title: 'Cordless Drill', description: 'Good condition', locationMethod: 'Search Location',
  location: 'Lahore', images: []
}});
// { ok: true, service: { id: 'svc_...', ... }, created: true }

// Export error reports to CSV (legacy Phase 1 backend channel; not used by the Phase 2 UI)
const exp = await window.hjDesktop.invoke('reports.exportCsv', { type: 'errors' });
// { ok: true, type: 'errors', fileName: 'hjbot-errors-....csv', relativePath: 'exports/...', rowCount, ... }

// Official auth status (honest not-configured state when no Meta credentials are configured)
const auth = await window.hjDesktop.invoke('auth.status', {});
// { ok: true, provider: 'facebook', configured: false, missing: ['appId', 'appSecret'], accounts: [], ... }
```

## 5. Example calls (HTTP)

```bat
curl http://127.0.0.1:47821/api/health
curl http://127.0.0.1:47821/api/chrome/profiles
curl -X POST -H "Content-Type: application/json" -d "{\"ids\":[\"Default\"],\"mode\":\"fast\"}" http://127.0.0.1:47821/api/chrome/profiles/open-batch
curl -X POST -H "Content-Type: application/json" -d "{\"label\":\"manual\"}" http://127.0.0.1:47821/api/database/backup
curl -o errors.csv "http://127.0.0.1:47821/api/reports/export?type=errors"
```

## 6. Operation allow-list

Only these 37 channels exist; any other name (including `__proto__`, `constructor`, `hasOwnProperty`, `fs.readFile`, `child_process.exec`, `process.exit`, `shell.open`) is rejected with `UNKNOWN_OPERATION` (HTTP `/api/...` unknown routes → 404 `NOT_FOUND`):

`app.info`, `app.health`, `settings.get`, `settings.set`, `preferences.get`, `preferences.set`, `chrome.list`, `chrome.open`, `chrome.openBatch`, `chrome.create`, `chrome.rename`, `chrome.delete`, `chrome.deleteAll`, `chrome.restore`, `services.list`, `services.search`, `services.get`, `services.save`, `services.update`, `services.delete`, `services.stats`, `reports.activity`, `reports.launchLogs`, `reports.errors`, `reports.resolveError`, `reports.exportCsv`, `errors.report`, `db.integrity`, `db.backup`, `db.backups`, `db.restore`, `db.recovery`, `auth.status`, `auth.start`, `auth.poll`, `auth.cancel`, `auth.disconnect`.
