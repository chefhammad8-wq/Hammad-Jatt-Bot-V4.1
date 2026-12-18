# Hammad Jatt Bot V4.1 — Final Integrated Automation

Windows desktop application built on the existing **HAMMAD JATT BOT – CORE AUTOMATION V4.01** dashboard (`index.html`), now with Phase 1 backend and Phase 2 desktop features.

The original dashboard keeps its dark/neon design and existing features (Automation Task dropdown, Add / Edit Service, Cookies Management, Chrome Profiles, Account / Profile List). Underneath it runs a real local backend:

- **Electron desktop shell** (`runtime/electron/electron.exe`, packaged as `HammadJattBot.exe`) with a hardened preload bridge and a single allow-listed IPC channel.
- **Node.js backend services** with one shared operation layer used by both Electron IPC and the local HTTP API.
- **SQLite local database** using Node's built-in `node:sqlite` (`DatabaseSync`) — no native modules to compile.
- **Real Windows integration** for Google Chrome profile detection, launching and safe cleanup.
- **Windows installer** (`dist\HammadJattBot-V4.1-Setup.exe`), built per-user with NSIS (no admin rights required).
- **Phase 2 dashboard features**: Reports Dashboard (no CSV), Database Backup & Restore, Owned Profile Management, and official Facebook account authentication UI.
- **Final Integrated Automation**: restored **Edit Service Data** (Title, Description, Price, Category, Condition, Images, Location) feeding the Auto Listing workflow; a separate **Account Connection** window (official Facebook Login OAuth only, metadata-only Import Cookies section kept at the bottom); a separate **Task in Progress** browser-style window showing account status, current task, progress, completed listings, pending listings, errors and the publish confirmation gate; automatic listing draft preparation from saved Edit Service Data with explicit confirmation before publishing; restored Chrome Profiles **Select All Open, Open Selected, Close Selected, Close All** with delete confirmation.

**CSV scope change:** CSV Import and CSV Export are removed from Phase 2 scope — no CSV controls, tabs or dashboard sections were added. The new Reports Dashboard has no CSV/export controls. Pre-existing Phase 1 backend CSV endpoints (`reports.exportCsv`, `/api/reports/export`, `utils/csv.js`) were left unchanged because existing working backend functionality had to stay intact.

### Final Integrated Automation architecture

| Piece | Where | Behaviour |
| --- | --- | --- |
| Edit Service Data | `index.html` (`#services`), `services/serviceManager.js`, `/api/services*` | Saves all service fields and images in SQLite; saved services appear in Statistics → Auto Listing → Saved Service. |
| Account Connection window | `connection-window.html`, `backend/connectionWindow.js`, `backend/connectionPreload.js` | Separate frameless sandboxed window (`Account Connection`) with frozen `window.hjConnection`; only `auth.status/start/poll/cancel/disconnect` are callable; rejects untrusted senders, raw cookies/session data and Node globals. |
| Task in Progress window | `task-window.html`, `backend/taskWindow.js` | Separate browser-style window with embedded browser, account status, current task, progress, results, pending listings, errors and the confirmation gate. |
| Automatic listing from service | `backend/operations.js` (`workflow.startFromService`), `services/listingWorkflowService.js` | Validates a saved service + authorized official connection, creates/reuses a real draft (title, description, price, category, condition, location, images), opens Task in Progress, stops for user confirmation, refuses unsafe starts (unauthenticated, incomplete service, already published, workflow running). |
| Chrome profile close operations | `chrome/chromeManager.js`, `backend/operations.js` | `chrome.closeSelected` / `chrome.closeAll` only terminate OS processes whose command line uses an application-owned profile folder; personal/other Chrome processes are skipped and failures reported honestly. |

---

## Quick start (Windows 10 / 11)

### Option A — Installed app

1. Run `dist\HammadJattBot-V4.1-Setup.exe` (per-user install to `%LOCALAPPDATA%\Programs\HammadJattBot`, no admin rights needed; the installer is unsigned, so SmartScreen may ask for *More info → Run anyway*).
2. Launch **Hammad Jatt Bot V4.1** from the Desktop or Start Menu shortcut.
3. Installed app data lives in `%APPDATA%\Hammad Jatt Bot V4.1\data` and logs in `...\logs`. Uninstalling removes only the app folder, shortcuts and registry entry; user data is preserved.

### Option B — Project folder / portable run

1. Double-click `START_HAMMAD_JATT_BOT.bat`.
   - It starts the bundled Electron desktop app (`runtime\electron\electron.exe`), which opens the dashboard in a native window.
   - If the bundled Electron runtime is missing, the same `.bat` falls back to `runtime\node.exe backend\server.js` and opens the dashboard in the default browser.
2. Keep the window (or console, for the Node-only mode) open while using the dashboard.

Manual start options:

```bat
:: Electron desktop window (native app)
runtime\electron\electron.exe .

:: Node.js backend server + dashboard on http://127.0.0.1:47821/
runtime\node.exe backend\server.js
```

All runtime dependencies are bundled in `runtime\`; `npm install` is **not** required to run or test.

---

## Project structure

```
index.html                  Existing single-file dashboard (Board Pro design kept; wired to backend + Phase 2 UI + Edit Service Data)
task-window.html            Separate Task in Progress browser-style window (browser, progress, results, pending, errors, confirmation)
connection-window.html      Separate Account Connection window (official sign-in, metadata-only Import Cookies section at the bottom)
START_HAMMAD_JATT_BOT.bat   Launcher: Electron desktop app, Node server fallback
package.json                Metadata + npm-style scripts (start, start:backend, test, build:installer)
dist/                       Built Windows installer (HammadJattBot-V4.1-Setup.exe)

backend/
  main.js                   Electron entry point (package.json "main")
  desktop.js                Electron main process: window, local origin, IPC registration, shutdown
  preload.js                Sandboxed preload; exposes frozen window.hjDesktop { invoke, isDesktop, platform }
  taskWindow.js             Task in Progress window controller (own sandboxed window, frozen hjTask bridge, trusted senders)
  taskPreload.js            Sandboxed preload for the Task in Progress window
  connectionWindow.js       Account Connection window controller (official-auth IPC allowlist, trusted senders, window guards)
  connectionPreload.js      Sandboxed preload exposing frozen window.hjConnection
  browserPanel.js           Embedded browser panel controller used by the Task in Progress window
  server.js                 Local HTTP server (127.0.0.1 only), routes, security headers, CLI entry
  operations.js             Single allow-list of backend operations shared by IPC and HTTP
  app.js                    Application composition root (DB, services, managers, auth, startup backup)

database/
  index.js                  DatabaseManager: open, migrations, integrity check, backup, restore, recovery
  migrations.js             Versioned SQL migrations (schema v1 + v2)
  repositories.js           Parameterised data access for every table

services/
  serviceManager.js         Service/draft validation, CRUD, search/filter/sort/stats, operation logs
  settingsService.js        Application settings + user preferences with validators and defaults
  reportService.js          Activity logs, launch logs, error reports, legacy CSV export (safe CSVs)
  officialAuthService.js    Official Facebook Login OAuth flow, loopback callback, session/account registry
  listingWorkflowService.js Browser-connected listing workflow: form fill, review gate, confirmation, honest results

chrome/
  profileCatalog.js         Chrome path detection, personal profile discovery, id validation
  chromeManager.js          List/open/openBatch/closeSelected/closeAll/create/rename/delete/deleteAll/restore, launch tracking
  processGuard.js           Detects whether an application-owned profile folder is in use by Chrome

ipc/
  ipcHandlers.js            IPC allow-list dispatcher + trusted-sender gate + handler registration

utils/
  errors.js                 AppError, error codes, safe public error serialisation
  validation.js             Input sanitisation and strict parsers (text, int, bool, enum, ids, dates)
  fsSafe.js                 Path containment, atomic writes, owned-directory removal with symlink guard
  logger.js                 Daily JSON-lines file logger with redaction of sensitive keys and data URLs
  csv.js                    RFC-style CSV builder (legacy Phase 1 helper; no new CSV features added)
  secureStore.js            AES-256-GCM encrypted vault for official sign-in tokens

tools/
  build-installer.js        Stages the app + compiles the NSIS installer into dist/
  test-installer.js         End-to-end installer verification (install, launch, DB/logs, uninstall)

logs/                       Daily file logs (app-YYYY-MM-DD.log) in project/portable mode
data/                       Created at runtime (SQLite DB, backups/, exports/, chrome-profiles/, auth/)
tests/                      Backend, API, IPC, auth, listings, workflow, final-integration and Electron smoke tests (real dependencies, no mocks)
```

Legacy file `chrome_profiles_backend.js` in the project root is kept for reference and is superseded by `chrome/` + `backend/`.

---

## What the application provides

### Reports Dashboard (no CSV)

Dedicated dashboard view (existing theme) with real backend data:

- **Activity Log** (category incl. `auth`, level, search, date range), **Chrome Launch Logs** (mode, status, search, date range), **Service Operations** (`category=service`), **Error Reports** (open/resolved filter, Resolve/Reopen action).
- Summary line, paging limit selector (50/100/250), Refresh, responsive tables rendered safely via `textContent`.
- No CSV, export or download controls.

### Database Backup and Restore

Dashboard panel backed by `db.integrity`, `db.recovery`, `db.backup`, `db.backups`, `db.restore`:

- Shows SQLite integrity status and startup recovery status.
- **Backup Now** with validated label (lowercase letters, digits, hyphens, max 40; blank → `manual`), size, integrity verification and refreshable backups table.
- **Restore** requires a strong confirmation, creates a `pre-restore` safety backup first, rolls back on failure, and reloads the dashboard; personal Chrome data is never touched.

### Chrome Profiles (with Owned Profile Management)

- Detects existing personal Chrome profiles from `Local State` + per-profile folders, with names and statuses `Ready` / `Incomplete` / `Missing`.
- Lists profiles with `kind` (`personal` / `app`), `owned`, `canDelete`, `canRemoveFromList` and last launch status; rows show an **App-owned** / **Personal** badge.
- **Owned Profile Management UI**: create application-owned profiles (`＋ Create Owned Profile`), rename and delete them (with confirmation). Owned folders live under `<dataDir>/chrome-profiles/app-<uuid>` with a `.hjbot-owned.json` marker.
- Individual open (`chrome.open`) and batch open (`chrome.openBatch`) in `fast` (parallel) or `slow` (sequential with configurable `delayMs`, 0–120000 ms) mode using real installed `chrome.exe`.
- **Safety rule:** personal Chrome profiles, their folders, passwords, cookies and history are never deleted or modified by the app. Deleting a personal profile only hides it from the app list (`chrome.delete` / `chrome.deleteAll` → DB `hidden = 1`); `chrome.restore` puts it back. Only application-owned profiles can be physically deleted (requires `DELETE_PROFILES`, refuses symlinks/paths outside owned storage and profiles in use by Chrome).
- Every launch attempt (success or failure) is written to `profile_launch_logs` and `activity_logs`. Missing Chrome and invalid ids return honest structured errors.

### Cookies Management and Official Account Authentication

- Existing three tabs preserved: **Import Cookies**, **Batch Cookies**, **Authentication Account**, plus the Imported Accounts List. Raw cookies/passwords/tokens are rejected and never stored or displayed; Cookie Status stays **Not Stored**.
- **Official Login** uses the official Facebook Login OAuth flow (authorization code + local loopback callback + server-side exchange). Tokens are stored only in an AES-256-GCM encrypted vault on this PC and never returned to the frontend; the dashboard only shows Authenticated / Not Authenticated.
- When Meta app credentials are not configured (default), the backend returns an honest `AUTH_NOT_CONFIGURED` state and no account is ever marked Authenticated. Setup is documented in [SETUP_OFFICIAL_AUTH.md](SETUP_OFFICIAL_AUTH.md).

### Services

- Add / edit / delete service records and drafts with full validation (tabs, condition, category, title, description, location method, location, up to 10 JPG/JPEG/PNG pictures ≤ 8 MB each stored as data URLs).
- List, search and filter by status, category, condition, location method, text and sort order, with limit/offset paging and stats.
- Every create/update/delete is written to `activity_logs` (image data is never logged).

### Settings and Preferences

- Settings: `application.name`, `application.autoBackupOnStart`, `reports.maxRows` (10–5000).
- Preferences: `chromeSlowOpenDelayMs` (0–120000, default 1500), `confirmBeforeDelete` (default true), `lastSelectedView`.

### Database

- SQLite database `<dataDir>/hjbot.sqlite3` in WAL mode with foreign keys and versioned migrations.
- Tables: `app_settings`, `user_preferences`, `chrome_profiles`, `services`, `activity_logs`, `error_reports`, `profile_launch_logs`, `schema_migrations`.
- Startup runs integrity checks; a corrupted database is quarantined and recovered from the newest valid backup, or reinitialised if none is valid. Both outcomes are recorded in error reports / activity logs.
- Vacuum-based backups (`db.backup`), listing (`db.backups`), and restore (`db.restore` requiring `RESTORE_DATABASE`) with a pre-restore safety backup and rollback on failure.
- Startup auto-backup once per day when `application.autoBackupOnStart` is true.

### Reports and logs

- Application activity log, Chrome profile launch log, service operation log, error reports with resolve/reopen lifecycle; filters: category, level, action, entity, status, kind, mode, profile, text search, date bounds (`from`/`to`), paging.
- Daily JSON-lines application log in `logs/app-YYYY-MM-DD.log`.
- Legacy Phase 1 CSV export backend (`reports.exportCsv`, `/api/reports/export`) still exists unchanged for backward compatibility but is not part of Phase 2 scope and has no Phase 2 dashboard controls.

### Communication and security

- **Electron:** `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, no webviews, permissions denied, `window.open` denied, external navigation blocked. The renderer only gets a frozen `window.hjDesktop` bridge that forwards `{channel, payload}` over the single IPC channel `hj:invoke`. Main-process IPC verifies the sender is the main window's top frame on the local origin.
- **HTTP:** binds `127.0.0.1` only, validates `Host` and same-origin, requires `application/json` for bodies, enforces body limits (512 KB default; 130 MB for service pictures), serves only `/`, `/index.html`, `/task-window.html` and `/connection-window.html` as static content, and returns JSON errors `{ ok: false, error, code }` without stack traces.
- **Operations allow-list:** only the 37 named operations in `backend/operations.js` can be called; arbitrary filesystem, process or shell access is not exposed to the frontend.
- Unexpected internal errors are masked as `INTERNAL_ERROR` with an error-report id written to `error_reports`.
- Logs, error details and legacy CSV exports redact keys matching password/cookie/token/secret/authorization/session and omit `data:` URLs. Official auth tokens are encrypted at rest and never logged or returned.

---

## Building the installer

Requires a local NSIS 3.x compiler (`makensis.exe`). The build script looks for it in `MAKENSIS` env var or the electron-builder cache under `%LOCALAPPDATA%\electron-builder\Cache\nsis-*` (the compiler already used for this build: `%LOCALAPPDATA%\electron-builder\Cache\nsis-3.0.4.1\nsis-3.0.4.1-1mx3n\Bin\makensis.exe`).

```bat
runtime\node.exe tools\build-installer.js
```

- Stages `runtime\electron` + app files into `build\installer\app` (staging is removed unless `--keep-stage` is passed) and compiles `dist\HammadJattBot-V4.1-Setup.exe`.
- Prints installer size and SHA-256.
- Docs listed in `DOC_FILES` are copied into `resources\app`; rebuild after editing documentation if you want the updated docs inside the installer.

Verify the built installer end to end (requires no existing Hammad Jatt Bot installation under the same HKCU registry key):

```bat
runtime\node.exe tools\test-installer.js
```

It performs a silent install into a temp folder, checks files/shortcuts/registry, launches the installed app headless with isolated temp data/log folders, verifies the real SQLite database, log file, `desktop_app_start` activity and startup backup, then launches the installed app visibly and drives the real dashboard (Edit Service Data save/delete, separate Account Connection window, separate Task in Progress window, Auto Listing workflow against a local Facebook Marketplace fixture with no publish before confirmation, publish after confirmation), closes the app, silently uninstalls, and verifies cleanup with user data preserved. All 67 installer checks pass.

---

## Testing

All tests run through the bundled Node runtime and exercise real components (real SQLite files, real local HTTP server, real Electron process, real headless Chrome for launch tests). Personal Chrome data is never touched: tests use temporary fixture folders via `CHROME_USER_DATA_DIR` and pass `--headless=new ... about:blank` through `HJ_CHROME_EXTRA_ARGS`.

```bat
:: Run everything (11 test files)
runtime\node.exe tests\run-all.js

:: Run one file
runtime\node.exe tests\database.test.js
runtime\node.exe tests\services.test.js
runtime\node.exe tests\chrome-profiles.test.js
runtime\node.exe tests\reports.test.js
runtime\node.exe tests\api.test.js
runtime\node.exe tests\ipc-operations.test.js
runtime\node.exe tests\auth.test.js
runtime\node.exe tests\listings.test.js
runtime\node.exe tests\workflow.test.js
runtime\node.exe tests\final-integration.test.js
runtime\node.exe tests\electron-smoke.test.js
```

`tests/run-all.js` accepts optional substrings to filter files, e.g. `runtime\node.exe tests\run-all.js api electron`.

What each file covers:

| File | Covers |
| --- | --- |
| `database.test.js` | Schema/migrations (incl. pre-migration backup), WAL, seeding, settings/preferences persistence, backup/restore, corruption quarantine + recovery |
| `services.test.js` | Draft/service lifecycle, validation rules, image limits, search/filter/paging/stats, restart persistence |
| `chrome-profiles.test.js` | Personal detection, statuses, input validation, missing Chrome handling, real individual/fast/slow launches, owned profile lifecycle, personal data byte-identical checks, in-use delete guard |
| `reports.test.js` | Activity/launch/error filters, redaction, resolve/reopen, legacy CSV exports |
| `api.test.js` | Static dashboard, host/origin/method/path rules, all HTTP endpoints end to end, CLI entry point startup |
| `ipc-operations.test.js` | Operation allow-list, validation, error masking/reporting, dispatcher sender gate, handler registration, Task in Progress window controller |
| `auth.test.js` | Official auth unconfigured honesty + 503, full OAuth flow against a local fake Graph endpoint, encrypted vault round-trip/tamper rejection, denied/cancel/port-busy handling |
| `listings.test.js` | AI listing engine status, listing queue helpers, draft preparation, configured publishing integration, inventory manager |
| `workflow.test.js` | Browser panel URL guards, authentication/field validation, full create-listing form flow, pause/resume/stop, multiple listings, honest failure/error paths, browser status mapping |
| `final-integration.test.js` | Account Connection window controller (official-auth-only allowlist, trusted sender gate, sandboxed window, preload hardening), Chrome Close Selected / Close All owned-profile-only process termination, `workflow.startFromService` saved-service draft preparation/reuse/refusals |
| `electron-smoke.test.js` | Real Electron window on a local origin: preload isolation, IPC edge cases, dashboard layout (7 sections), Task in Progress window, Edit Service Data restore/save/update/delete with price and images, Account Connection separate window/guards/cookie rejection, Chrome Profile panel actions, Account List, Listing Preparation, Auto Listing workflow to confirmation and publish, cookies management, popups/navigation blocking, reload persistence, reports, owned profiles, Database Backup & Restore UI |

---

## Runtime data locations

| Path (project / portable mode) | Installed app | Purpose |
| --- | --- | --- |
| `data\hjbot.sqlite3` (+ `-wal`, `-shm`) | `%APPDATA%\Hammad Jatt Bot V4.1\data\hjbot.sqlite3` | SQLite database |
| `data\backups\hjbot-backup-<label>-<stamp>.db` | `...\data\backups\` | Database backups |
| `data\exports\hjbot-<type>-<stamp>-<hex>.csv` | `...\data\exports\` | Legacy CSV report exports (not used by Phase 2 UI) |
| `data\chrome-profiles\app-<uuid>\` | `...\data\chrome-profiles\` | Application-owned Chrome profiles |
| `data\auth\facebook.json` (optional), `auth\accounts.json`, `auth\vault\` | `...\data\auth\` | Official auth config, account metadata, encrypted token vault |
| `logs\app-YYYY-MM-DD.log` | `%APPDATA%\Hammad Jatt Bot V4.1\logs\` | Daily backend log (UTC date, JSON lines) |

Override with environment variables — see [BACKEND_SETUP.md](BACKEND_SETUP.md).

---

## Documentation

- [BACKEND_SETUP.md](BACKEND_SETUP.md) — requirements, installation, startup commands, environment variables, paths, installer build/test, troubleshooting.
- [API_DOCUMENTATION.md](API_DOCUMENTATION.md) — every IPC channel / HTTP endpoint, payloads, responses, error codes, confirmation tokens.
- [DATABASE_DOCUMENTATION.md](DATABASE_DOCUMENTATION.md) — schema, migrations, backup, restore, recovery, retention notes.
- [SETUP_OFFICIAL_AUTH.md](SETUP_OFFICIAL_AUTH.md) — configuring Meta app credentials and how the secure official sign-in flow works.
- [PHASE2_REPORT.md](PHASE2_REPORT.md) — Phase 2 tasks, CSV scope change, installer build/test results and file change list.
- [WINDOWS10_COMPATIBILITY.md](WINDOWS10_COMPATIBILITY.md) — Windows 10 test results and compatibility notes.
- [BACKEND_AUDIT_REPORT.md](BACKEND_AUDIT_REPORT.md) — Phase 1 backend audit.

---

## Status and known limits

Completed: Phase 1 backend (Electron shell + secure IPC, HTTP API, SQLite database, Chrome Profiles, Services, Reports/Logs, tests, docs) and Phase 2 (Windows installer, Reports Dashboard without CSV, Database Backup & Restore, Owned Profile Management, Secure official account authentication, Windows 10 compatibility testing).

Known limits:

- Installer is not code-signed (SmartScreen warning may appear).
- Live Facebook sign-in requires you to add your own Meta app credentials (`SETUP_OFFICIAL_AUTH.md`); without them the app reports an honest not-configured state.
- Automated Electron/installer tests run the window hidden (`HJBOT_HEADLESS=1`); manual confirmation with a visible window is still recommended.
- Chrome launching tests run real Chrome in headless mode against temporary fixture folders.
