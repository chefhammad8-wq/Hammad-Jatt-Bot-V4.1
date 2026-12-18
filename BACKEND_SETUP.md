# Backend Setup — Hammad Jatt Bot V4.1

This document explains requirements, installation, startup, configuration and troubleshooting for the desktop application (Electron desktop shell + Node.js services + SQLite), including the Phase 2 installer and official authentication configuration.

## 1. Requirements

| Item | Requirement |
| --- | --- |
| OS | Windows 10 or Windows 11 (x64) |
| Runtime (bundled) | `runtime\node.exe` (Node.js 22.24.0) and `runtime\electron\electron.exe` (Electron 45.7.0, Node 24) |
| Browser | Google Chrome installed for profile detection/launching (the app still starts without Chrome and reports `chromeAvailable: false`) |
| PowerShell | `powershell.exe` available for the Chrome in-use guard used before deleting application-owned profiles |
| Optional | System Node.js ≥ 22.5 instead of the bundled `runtime\node.exe` (the database uses the built-in `node:sqlite` module) |

`node:sqlite` is built into the bundled runtimes, so there are **no native modules or third-party npm packages** to install. Running `npm install` is not required for the app or tests. (`package.json` lists Electron only as a devDependency mirror of the bundled runtime.)

## 2. Installation

### 2.1 Installed app (recommended for end users)

1. Run `dist\HammadJattBot-V4.1-Setup.exe`. It installs per-user into `%LOCALAPPDATA%\Programs\HammadJattBot` (no administrator rights / UAC prompt), creates Desktop and Start Menu shortcuts, and registers an uninstall entry under `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\HammadJattBotV4`.
2. Silent install/uninstall are supported: `HammadJattBot-V4.1-Setup.exe /S [/D=<folder>]` and `Uninstall.exe /S`.
3. The packaged app stores data in `%APPDATA%\Hammad Jatt Bot V4.1\data` and logs in `%APPDATA%\Hammad Jatt Bot V4.1\logs` (env overrides still apply). Uninstalling removes only the install folder, shortcuts and registry key — user data is preserved.
4. The installer is not code-signed; Windows SmartScreen may show a warning (*More info → Run anyway*).

### 2.2 Project folder / portable run

1. Keep the project folder intact, including `runtime\`, `backend\`, `database\`, `services\`, `chrome\`, `ipc\`, `utils\`, `logs\`, `tests\`, `tools\`, `index.html`, `package.json` and `START_HAMMAD_JATT_BOT.bat`.
2. Nothing else to compile or install.
3. Directories `data\`, `data\backups\`, `data\exports\`, `data\chrome-profiles\` and `data\auth\` are created automatically on first use.

### 2.3 Building the installer from source

Requires NSIS 3.x (`makensis.exe`). The build script uses the `MAKENSIS` environment variable if set, otherwise it searches `%LOCALAPPDATA%\electron-builder\Cache\nsis-*` (this project was built with the cached NSIS 3.0.4.1 compiler).

```bat
:: Build dist\HammadJattBot-V4.1-Setup.exe (prints size and SHA-256)
runtime\node.exe tools\build-installer.js

:: Optional: keep the staged app at build\installer\app
runtime\node.exe tools\build-installer.js --keep-stage

:: End-to-end verification (silent install, file/shortcut/registry checks, packaged app launch with temp data dirs, silent uninstall)
runtime\node.exe tools\test-installer.js
```

`tools\test-installer.js` refuses to run if the HKCU uninstall key already exists, uses temporary folders under `%TEMP%`, and cleans up after itself.

## 3. Startup commands

### 3.1 Electron desktop app (recommended)

```bat
START_HAMMAD_JATT_BOT.bat
```

What it does: runs `runtime\electron\electron.exe "<project root>"`. Electron reads `package.json` → `"main": "backend/main.js"` → `runDesktop()` → `startDesktop()`.

Startup sequence in `backend/desktop.js`:

1. Acquires a single-instance lock; launching again focuses the existing window.
2. Waits for Electron `app.whenReady()`.
3. Creates the backend application (`createApplication`) — opens SQLite, runs migrations, seeds settings/preferences, records startup backup when enabled.
4. Starts the in-process HTTP server on `127.0.0.1` with an **ephemeral port** (the window loads the dashboard from `http://127.0.0.1:<port>/`, which gives the UI a normal secure origin).
5. Registers the single IPC handler `hj:invoke` with a trusted-sender check.
6. Opens a `BrowserWindow` (1440×960, min 1024×700) with:
   - `preload: backend/preload.js`
   - `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, `nodeIntegrationInWorker: false`, `nodeIntegrationInSubFrames: false`
   - `webSecurity: true`, `allowRunningInsecureContent: false`, `webviewTag: false`
   - `setWindowOpenHandler` → deny; `will-navigate` to any other origin → prevented; `will-attach-webview` → prevented; all permission requests/checks → denied.
7. Shows the window (unless `HJBOT_HEADLESS=1`), records `desktop_app_start` activity.

If initialization fails, a native error dialog is shown (non-headless) and the process exits with an error.

### 3.2 Node.js backend server (no Electron window)

```bat
runtime\node.exe backend\server.js
```

- Prints `Dashboard: http://127.0.0.1:<port>/`, the data folder, and opens the default browser unless `HJ_NO_OPEN=1`.
- Default port `47821`; if that port is busy and no explicit port was configured, it tries the next 20 ports.
- Same HTTP API and same SQLite database as the Electron mode. The dashboard detects it because `HJ.backend()` is true on `http:`/`https:` pages.
- Stop with `Ctrl+C`.

`START_HAMMAD_JATT_BOT.bat` automatically falls back to this mode if `runtime\electron\electron.exe` is missing (using `runtime\node.exe`, then `node.exe` on PATH).

### 3.3 npm-style scripts (only if you have `npm` available)

```text
npm start            -> node backend/main.js      (Electron main entry; use under Electron)
npm run start:backend-> node backend/server.js    (Node HTTP server)
npm test             -> node tests/run-all.js
```

Without a system Node/npm, use the `runtime\node.exe` and `runtime\electron\electron.exe` commands above.

## 4. Environment variables

| Variable | Default | Used by | Meaning |
| --- | --- | --- | --- |
| `HJBOT_DATA_DIR` | `<project>\data` (portable) / `%APPDATA%\Hammad Jatt Bot V4.1\data` (packaged) | app (`backend/app.js`, `backend/desktop.js`) | Base folder for SQLite DB, backups, exports, app-owned Chrome profiles and auth vault/config |
| `HJBOT_LOGS_DIR` | `<project>\logs` (portable) / `%APPDATA%\Hammad Jatt Bot V4.1\logs` (packaged) | app (`backend/app.js`, `backend/desktop.js`) | Folder for `app-YYYY-MM-DD.log` JSON-line logs |
| `HJBOT_HEADLESS` | unset | Electron desktop | `1` keeps the window hidden (used by tests/automation) |
| `HJ_NO_OPEN` | unset | Node HTTP CLI | `1` prevents auto-opening the system browser |
| `HJ_PORT` / `PORT` | `47821` | Node HTTP CLI | Fixed port for the standalone backend server (no auto-increment when set) |
| `CHROME_PATH` | unset | Chrome locator | Explicit path to `chrome.exe`; overrides standard install locations |
| `CHROME_USER_DATA_DIR` | `%LOCALAPPDATA%\Google\Chrome\User Data` | Chrome detection | Chrome user-data directory to scan for personal profiles. **Tests set this to temporary fixture folders — do not point tests at your real Chrome data.** |
| `HJ_CHROME_EXTRA_ARGS` | unset | Chrome launcher | Extra arguments appended to every Chrome launch (space-separated). Test suite uses headless flags + `about:blank`. |
| `FACEBOOK_APP_ID` | unset | Official auth | Meta App ID for official Facebook sign-in |
| `FACEBOOK_APP_SECRET` | unset | Official auth | Meta App Secret (server-side only; never returned to the frontend) |
| `FACEBOOK_REDIRECT_URI` | `http://localhost:7788/auth/facebook/callback` | Official auth | Local http://localhost or http://127.0.0.1 callback URI |
| `FACEBOOK_GRAPH_VERSION` | `v23.0` | Official auth | Graph API version (`vNN.N`) |
| `HJBOT_AUTH_CONFIG` | unset | Official auth | Explicit path to a JSON auth config file (checked before `auth\facebook.json`) |

Official auth configuration file: `<dataDir>\auth\facebook.json` (or the project `config.json` for development) — see [SETUP_OFFICIAL_AUTH.md](SETUP_OFFICIAL_AUTH.md). Never ship real secrets inside the installer or a ZIP.

Chrome executable candidate order (`chrome/profileCatalog.js`): `CHROME_PATH`, `%PROGRAMFILES%\Google\Chrome\Application\chrome.exe`, `%PROGRAMFILES(X86)%\...`, `%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe`, `C:\Program Files\...`, `C:\Program Files (x86)\...`.

## 5. Folders created at runtime

```
<dataDir>/
  hjbot.sqlite3                 SQLite database (WAL mode; plus -wal / -shm while open)
  hjbot.sqlite3.corrupt-*       Quarantined corrupt database files (only after corruption)
  backups/
    hjbot-backup-<label>-<stamp>.db
  exports/
    hjbot-<type>-<stamp>-<hex>.csv
  chrome-profiles/
    app-<uuid>/
      .hjbot-owned.json         Ownership marker required before physical deletion
  auth/
    facebook.json               Optional Meta app credentials (user-supplied; never shipped)
    accounts.json               Non-secret account metadata (no tokens)
    vault/
      .vault-key                Random 32-byte AES-256-GCM key (created on first signed-in account)
      <sha256>.json             Encrypted access token records
<logsDir>/
  app-YYYY-MM-DD.log            Daily log (UTC date), one JSON object per line
```

Ownership/safety guarantees:

- Personal Chrome profile folders and `Local State` are only read, never written or deleted. Removing a personal profile from the app list sets `chrome_profiles.hidden = 1` in SQLite.
- Application-owned profile folders live only inside `<dataDir>/chrome-profiles`. Deletion requires: `kind = 'app'`, `owned = 1`, path containment inside the owned root, non-symlink directory, caller confirmation token `DELETE_PROFILES`, and the folder not being in use by any `chrome.exe` process (checked via `Get-CimInstance Win32_Process` command-line match).

## 6. Electron ↔ frontend contract

`backend/preload.js` (sandbox-compatible, no local `require`) exposes:

```js
window.hjDesktop = Object.freeze({
  isDesktop: true,
  platform: process.platform,
  invoke(channel, payload) // -> Promise<object>
});
```

- `channel` must be a non-empty string, otherwise the returned promise rejects with `Error('IPC channel is required.')`.
- `payload` must be a plain object (or `undefined`/`null`, treated as `{}`), otherwise it rejects with `Error('IPC payload must be an object.')`.
- The bridge calls `ipcRenderer.invoke('hj:invoke', { channel, payload })`.

Main process (`ipc/ipcHandlers.js`):

- `isTrustedSender(event)`: `event.sender === mainWindow.webContents`, top frame only, frame URL origin equals the local `http://127.0.0.1:<port>` origin. Anything else → `{ ok:false, code:'FORBIDDEN' }` and a warning log.
- Request must be a plain object with a non-empty string `channel` present in the fixed allow-list (`backend/operations.js`), otherwise `VALIDATION_ERROR` / `UNKNOWN_OPERATION`.
- Successful responses: `{ ok: true, ...data }`. Failures: `{ ok: false, error, code, statusCode }`. Invalid channel names such as `__proto__`, `constructor`, `fs.readFile` are rejected.
- Unexpected exceptions are masked: `{ ok:false, code:'INTERNAL_ERROR', statusCode:500, error:'Unexpected desktop error.' }` (HTTP masks with `Unexpected backend error. Details were written to the error log. (Error report #N)`, and the operations layer still writes the error report).

The dashboard's transport helper `HJ` in `index.html` uses `window.hjDesktop.invoke` when available, otherwise `fetch` against the local server on `http(s):`, otherwise a legacy offline IndexedDB/localStorage fallback when `index.html` is opened directly from `file://`.

## 7. Windows compatibility notes

- All paths go through `path.resolve`; owned-folder checks are case-insensitive on Windows (`utils/fsSafe.js`).
- Chrome launch uses `spawn(chromePath, ['--user-data-dir=<dir>', '--profile-directory=<id>', '--new-window', ...extra], { detached: true, stdio: 'ignore' })` and `child.unref()`, so launched Chrome windows survive the dashboard.
- Missing Chrome: `chrome.list` still succeeds with `chromeAvailable: false`; `chrome.open` returns `CHROME_NOT_FOUND` (HTTP 500) and logs the failed launch honestly.
- Permission errors on file operations are mapped through `friendlyFsError` (for owned profile deletion) or surface as structured backend errors; the database layer checks that `dataDir` is a writable directory and runs an integrity check on open.
- App-owned profile delete while Chrome is using it returns a per-item error (`Profile is open in Chrome. Close that Chrome window and try again.`) without deleting files or the DB row.
- Startup recovery: `DatabaseManager.open()` runs an integrity check. On failure it renames the corrupt DB and sidecars to `*.corrupt-<stamp>*`, then tries backups in `backups/` newest-first, verifying each. First valid backup → status `recovered`; none valid → fresh DB → status `reinitialized`; both are logged and recorded in `error_reports` as `startup_recovery`.
- App restart persistence: settings, preferences, services, profiles, logs, backups and exports all live on disk; closing the desktop app or server and starting again restores state.

## 8. Testing

See [README.md](README.md#testing). Quick reference:

```bat
runtime\node.exe tests\run-all.js
```

- Tests create temporary data/log folders under the OS temp directory and clean them up.
- Chrome-profile tests create a temporary Chrome user-data fixture and set `CHROME_USER_DATA_DIR`; real `chrome.exe` is launched only with `--headless=new ... about:blank` and temp `--user-data-dir`; processes are killed afterwards. The real user Chrome profiles are never opened or modified.
- The Electron smoke test runs `runtime\electron\electron.exe tests\electron-smoke-main.js` with `HJBOT_HEADLESS=1`, a temp `userData`, temp data/logs and a temp Chrome fixture, and fails if any fixture file hash changes. It covers the Phase 2 UI: official auth not-configured state, Owned Profile Management, Reports Dashboard (asserts no CSV controls), and Database Backup & Restore including a real restore + reload. It also covers the Cookies Management tabs (Import Cookies, Batch Cookies, Authentication Account, Imported Accounts List view/edit/delete, raw-cookie rejection) and the Ultra Listing 100 Max task (hard 100-listing limit, Start Service notifications).
- `tests\auth.test.js` covers the official OAuth flow against an injected local fake Graph endpoint (no real Meta credentials or internet access required).
- Full suite result on Windows 10: 8 files, 31 tests, all passing (the 27 Phase 1 tests plus 4 official-auth tests added in Phase 2). Installer verification: `runtime\node.exe tools\test-installer.js` — 27 checks passing.

## 9. Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| `Node.js runtime was not found` from the `.bat` | Keep `runtime\node.exe` next to the `.bat` or install Node.js ≥ 22.5 on PATH |
| Windows SmartScreen warns when running the installer | The installer is unsigned; choose *More info → Run anyway* or sign the build with your own certificate |
| Installer build fails: NSIS compiler not found | Install NSIS 3.x or set `MAKENSIS` to the full path of `makensis.exe` |
| Installer test refuses to start: existing uninstall registry key | Uninstall the existing Hammad Jatt Bot installation first (`Uninstall.exe`), or delete `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\HammadJattBotV4` if it is stale |
| Window opens but Chrome Profile panel says Chrome not detected | Chrome not installed in a standard location; set `CHROME_PATH` to `chrome.exe` |
| `Google Chrome was not found on this PC` on launch | Same as above; launch is recorded as Failed in launch logs |
| Delete of app-owned profile fails with "open in Chrome" | Close the Chrome window using that profile, then retry |
| `Official Facebook sign-in is not configured on this PC` (`AUTH_NOT_CONFIGURED`) | Add Meta credentials to `<dataDir>\auth\facebook.json` or `FACEBOOK_APP_ID` / `FACEBOOK_APP_SECRET`; see [SETUP_OFFICIAL_AUTH.md](SETUP_OFFICIAL_AUTH.md) |
| `The sign-in callback port 7788 is already in use` (`AUTH_PORT_BUSY`) | Close the program using port 7788 or change `redirectUri` in the auth config and in the Meta app settings |
| Restore/Backup failure | Check the backup file name, confirmation token, free disk space and folder permissions; see `DATABASE_DOCUMENTATION.md` §5–6 |
| `DATA_DIR_INVALID` / database init failure | `HJBOT_DATA_DIR` points to a file or a non-writable folder; choose a writable folder |
| Startup log shows recovery status `recovered` / `reinitialized` | The database was corrupt; inspect `error_reports` (source `database`, action `startup_recovery`) and `data\*.corrupt-*` |
| HTTP 403 on `/api/...` | Request Host/Origin were not `127.0.0.1:<port>` / `localhost:<port>`; the server only accepts same-origin local requests |
| Port 47821 busy (Node CLI mode) | It auto-increments unless `HJ_PORT`/`PORT` is set; unset it or pick a free port |

## 10. Phase 2 packaging and scope notes

- Windows installer is implemented (`tools\build-installer.js`, `tools\test-installer.js`, output `dist\HammadJattBot-V4.1-Setup.exe`); code signing, auto-update and publishing are not configured.
- CSV Import and CSV Export are removed from Phase 2 scope — no CSV controls were added. The Phase 1 CSV backend (`reports.exportCsv`, `/api/reports/export`, `utils/csv.js`) is retained unchanged for backward compatibility.
- See [PHASE2_REPORT.md](PHASE2_REPORT.md) and [WINDOWS10_COMPATIBILITY.md](WINDOWS10_COMPATIBILITY.md).
