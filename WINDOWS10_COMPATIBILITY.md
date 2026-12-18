# Windows 10 Compatibility Testing — Hammad Jatt Bot V4.1

Test date: 2026-12-18

## 1. Test machine

| Item | Value |
| --- | --- |
| OS | Microsoft Windows 10 Pro, version 10.0.19045 (22H2), 64-bit (x64) |
| Shell used for tests | Git Bash on Windows (commands also runnable from `cmd.exe`) |
| Bundled Node runtime | `runtime\node.exe` — Node.js v22.24.0, x64, win32 |
| Bundled Electron runtime | `runtime\electron\electron.exe` — Electron 45.7.0 |
| NSIS compiler (build only) | NSIS 3.0.4.1 (`%LOCALAPPDATA%\electron-builder\Cache\nsis-3.0.4.1\nsis-3.0.4.1-1mx3n\Bin\makensis.exe`) |
| Google Chrome | Used headlessly (`--headless=new ... about:blank`) against temporary fixture profiles during tests |

## 2. Automated test results on Windows 10

### 2.1 Full automated test suite

Command: `runtime\node.exe tests\run-all.js`

Result: **11 files, 11 passed, 0 failed**.

| File | Result |
| --- | --- |
| `database.test.js` | PASS |
| `services.test.js` | PASS |
| `chrome-profiles.test.js` | PASS (real headless Chrome launches, fast/slow, owned profile guards) |
| `reports.test.js` | PASS |
| `api.test.js` | PASS (HTTP server, validation, connection-window page route, start-from-service validation, CLI entrypoint) |
| `ipc-operations.test.js` | PASS (operation allow-list, IPC dispatcher, Task in Progress window controller) |
| `auth.test.js` | PASS |
| `listings.test.js` | PASS |
| `workflow.test.js` | PASS |
| `final-integration.test.js` | PASS (Account Connection window controller security, Chrome Close Selected / Close All owned-profile-only process termination, `workflow.startFromService` saved-service draft preparation/reuse/refusals) |
| `electron-smoke.test.js` | PASS (real Electron window, 28 steps: preload isolation, IPC edge cases, dashboard layout with 7 sections, Task in Progress window, Edit Service Data save/edit/delete with price and images, separate Account Connection window/guards/cookie rejection, Chrome Profile panel actions, Account List, Listing Preparation, Auto Listing workflow to awaiting confirmation and publish only after confirmation, cookies management, popups/navigation blocking, reload persistence, reports, owned profiles, Database Backup & Restore UI, personal Chrome fixture untouched) |

`ExperimentalWarning: SQLite is an experimental feature` on stderr is normal Node output for the built-in `node:sqlite` module and not a failure.

### 2.2 Installer end-to-end test

Command: `runtime\node.exe tools\test-installer.js`

Result: **All 67 installer checks passed** (`__INSTALLER_TEST__{"ok":true,"checks":67,...}`).

Verified on Windows 10:

- Silent per-user installation `/S /D=<folder>` without administrator rights or UAC prompt.
- Installed layout: `HammadJattBot.exe` (renamed from `electron.exe`), Electron runtime files, no `resources\default_app.asar`, backend/database/services/chrome/ipc/utils + `index.html` + `task-window.html` + `connection-window.html` + docs under `resources\app`, embedded `package.json` with `main: backend/main.js`, version `4.1.0`, product name `Hammad Jatt Bot V4.1`.
- No `tests`, `tools`, `runtime`, `data` or `logs` folders shipped inside `resources\app`; all 35 packaged app source files match project source byte-for-byte.
- Desktop shortcut `Hammad Jatt Bot V4.1.lnk` and Start Menu shortcut under `Programs\Hammad Jatt Bot V4.1\`.
- HKCU uninstall entry `Software\Microsoft\Windows\CurrentVersion\Uninstall\HammadJattBotV4` with `DisplayName`, `DisplayVersion`, publisher, icon, install location, uninstall strings, `NoModify`, `NoRepair`, `EstimatedSize`.
- Installed `HammadJattBot.exe` starts headless with isolated `HJBOT_DATA_DIR` / `HJBOT_LOGS_DIR`: creates a real SQLite database, writes the daily log file, records `desktop_app_start` in `activity_logs`, performs the startup database backup, and writes nothing into the install or resources folders.
- Visible installed app run with remote debugging against a local Facebook Marketplace fixture verified:
  - dashboard with 7 restored sections: Dashboard, Edit Service Data, Cookies Management, Account List, Statistics, Settings, About (no legacy embedded browser panel, no duplicate listing forms, no CSV controls);
  - Edit Service Data saves Title, Description, Price, Category, Condition, Images (PNG data URL) and Location through the real backend, exposes the saved service to Auto Listing (`Installed Service Cordless Drill · $89.99 · Tools · 1 picture`) and deletes it after confirmation;
  - Account Connection opens as a separate visible native window attached to the still-open main window, is isolated from Node globals, offers official sign-in, blocks dashboard-only IPC operations (`FORBIDDEN`), keeps the metadata-only Import Cookies section separate at the bottom, rejects raw cookie/session data without storing it, and closes cleanly;
  - Task in Progress opens as a separate visible native window attached to the still-open dashboard, loads the live fixture Facebook home page in its embedded browser, is isolated from Node globals, and exposes pending/error panels and the confirmation gate;
  - Auto Listing starts from the connected account (`ACC-1001`, seeded official OAuth token stored only as AES-256-GCM vault ciphertext), fills the fixture Marketplace create-listing page, stops at awaiting confirmation with no publish event, publishes exactly once through the fixture after the user confirms in Task in Progress, and records the real published result in queue/activity/statistics;
  - main window minimize/restore/maximize/restore work natively.
- Silent uninstall (`Uninstall.exe /S`) removes the install directory, both shortcuts and the HKCU registry key, while preserving user data and logs outside the install folder.

### 2.3 Windows-specific behaviour found and fixed during testing

- **File lock right after closing the app**: on Windows, the large `HammadJattBot.exe` can remain briefly locked by the OS/antivirus right after the process is terminated, so the NSIS uninstaller's first `RMDir /r` pass removed every other file but skipped the executable. The uninstaller sets its working directory to `$TEMP` and retries `RMDir /r "$INSTDIR"` up to 15 times (1 s apart).
- **Silent uninstaller temp copy**: NSIS uninstallers relaunch themselves from `%TEMP%`; the test spawns `Uninstall.exe /S` asynchronously and polls for removal rather than expecting the outer process to finish the work synchronously.
- **Closing a separate window over CDP**: clicking the Account Connection close button destroys the window before the CDP `Runtime.evaluate` response can return, so the installer test fires the close click without awaiting a response and then polls for the window/target to disappear.

## 3. Compatibility design points relevant to Windows 10

| Area | Behaviour |
| --- | --- |
| Install location | Per-user `%LOCALAPPDATA%\Programs\HammadJattBot` (no admin required); overridable with `/D=<dir>` |
| Installed app data | `%APPDATA%\Hammad Jatt Bot V4.1\data` (SQLite, backups, exports, app-owned Chrome profiles, auth vault) and `...\logs`; Electron user-data in `%APPDATA%\Hammad Jatt Bot V4.1` |
| Env overrides | `HJBOT_DATA_DIR`, `HJBOT_LOGS_DIR`, `HJBOT_HEADLESS`, `HJ_NO_OPEN`, `HJ_PORT`/`PORT`, `CHROME_PATH`, `CHROME_USER_DATA_DIR`, `HJ_CHROME_EXTRA_ARGS`, `FACEBOOK_*`, `HJBOT_AUTH_CONFIG` work the same in the packaged app |
| Paths | All paths resolved with `path.resolve`; containment comparisons are case-insensitive on Windows; owned-profile folders must stay inside `<dataDir>\chrome-profiles` |
| Database | Built-in `node:sqlite` (`DatabaseSync`), WAL mode, `PRAGMA busy_timeout=5000`; no native modules to compile per Windows build |
| Chrome detection | `CHROME_PATH`, `%PROGRAMFILES%`, `%PROGRAMFILES(X86)%`, `%LOCALAPPDATA%` standard install paths; missing Chrome is reported honestly (`chromeAvailable:false`, `CHROME_NOT_FOUND` on launch) |
| Chrome close operations | `chrome.closeSelected` / `chrome.closeAll` enumerate OS processes (PowerShell `Get-CimInstance Win32_Process`) and terminate only processes whose command line uses an application-owned `--user-data-dir`; personal/other Chrome processes are skipped; remaining processes are re-listed and reported honestly |
| Owned-profile in-use guard | Uses `powershell.exe` (`Get-CimInstance Win32_Process`) to detect Chrome using an owned folder; requires PowerShell (present on Windows 10) |
| Personal Chrome data | Only read; never modified or deleted (verified byte-identical in smoke tests) |
| Local network | HTTP server binds `127.0.0.1` only with Host/Origin checks; OAuth callback listens on `127.0.0.1:<port>` |
| Desktop shell windows | Main window, Task in Progress window and Account Connection window all use `contextIsolation` + `sandbox`, no `nodeIntegration`, no webviews, popups/new windows denied, external navigation blocked and permissions denied; each auxiliary window has its own frozen preload bridge and trusted-sender check |
| Uninstall | Removes only the install folder, shortcuts and HKCU uninstall key; user data under `%APPDATA%` and dedicated `HJBOT_DATA_DIR`/`HJBOT_LOGS_DIR` folders are preserved |

## 4. Known notes and limits

- **Unsigned installer**: `HammadJattBot-V4.1-Setup.exe` is not code-signed (no certificate is configured in this project). Windows SmartScreen may show "Windows protected your PC" on another PC; choose *More info → Run anyway*. Code signing was not part of the requested scope.
- **Live Facebook publishing not tested**: no real Meta app credentials or Facebook account were configured in this environment. Official sign-in flows were tested against a local fake Graph/OAuth endpoint and the browser-connected listing workflow was tested end to end against a local Facebook Marketplace fixture. Real Facebook sign-in must still be configured with your own Meta app credentials (`auth/facebook.json`) and verified manually on a real account. The app reports an honest "not configured" state until then and never simulates listing success.
- **Large first launch / AV scan**: the installed executable is ~250 MB (Electron runtime); Windows Defender may scan it briefly on first launch.
- **Manual visual check recommended**: automated Electron smoke runs the main window hidden (`HJBOT_HEADLESS=1`); the installer test launches the installed app visibly and verifies real native windows via remote debugging, but a manual walkthrough on Windows 10 is still recommended before distributing the installer.
- **Tested only on Windows 10 22H2 (19045) x64**: other Windows 10 builds, Windows 11 and 32-bit Windows were not available for testing in this run.
- **Chrome close operations**: verified with injected process-list/termination fixtures in `final-integration.test.js`; on a machine without Chrome running, Close Selected / Close All report zero terminated processes honestly.
