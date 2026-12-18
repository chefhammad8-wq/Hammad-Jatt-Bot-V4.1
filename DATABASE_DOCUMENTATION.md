# Database Documentation — Hammad Jutt Bot V4.1 Pro Max

The backend stores all persistent application data in a local SQLite database using Node's built-in `node:sqlite` (`DatabaseSync`). No external database server, ORM or native addon is required.

## 1. Location and files

| Path | Description |
| --- | --- |
| `<dataDir>\hjbot.sqlite3` | Main SQLite database file (`dataDir` defaults to `<project>\data` in portable mode; the installed app uses `%APPDATA%\Hammad Jutt Bot V4.1 Pro Max\data`; override with `HJBOT_DATA_DIR`) |
| `<dataDir>\hjbot.sqlite3-wal`, `-shm` | SQLite WAL sidecar files while the database is open |
| `<dataDir>\hjbot.sqlite3.corrupt-<stamp>[-wal/-shm/-journal]` | Quarantined corrupt files created during recovery |
| `<dataDir>\backups\hjbot-backup-<label>-<stamp>[-<rand>].db` | Database backups |
| `<dataDir>\exports\hjbot-<type>-<stamp>-<hex>.csv` | Legacy Phase 1 CSV report exports written through `reports.exportCsv` (unused by the Phase 2 UI) |
| `<dataDir>\chrome-profiles\app-<uuid>\` | Application-owned Chrome profile folders (not stored inside the DB; only metadata is) |
| `<dataDir>\auth\facebook.json` | Optional user-supplied Meta app credentials for official sign-in (not in SQLite) |
| `<dataDir>\auth\accounts.json` | Official sign-in account metadata — no tokens (not in SQLite) |
| `<dataDir>\auth\vault\` | AES-256-GCM encrypted official sign-in tokens + `.vault-key` (not in SQLite) |
| `<logsDir>\app-YYYY-MM-DD.log` | Daily JSON-lines log file (separate from SQLite) |

Connection settings applied on every open (`DatabaseManager.configure`):

```sql
PRAGMA busy_timeout = 5000;
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
```

All timestamps are ISO-8601 UTC strings (`new Date().toISOString()`).

## 2. Schema

Schema version is tracked twice: the `schema_migrations` table records each applied migration (`version`, `name`, `applied_at`) and `PRAGMA user_version` stores the current version number. Current version: **2**.

### 2.1 `app_settings` (Application Settings)

| Column | Type | Notes |
| --- | --- | --- |
| `key` | TEXT PRIMARY KEY NOT NULL | Setting key |
| `value` | TEXT NOT NULL | JSON-encoded value |
| `updated_at` | TEXT NOT NULL | ISO timestamp |

Seeded defaults: `application.name = "Hammad Jutt Bot V4.1 Pro Max"`, `application.autoBackupOnStart = true`, `reports.maxRows = 1000`. Updated through `settings.set` with per-key validation; changes are logged as `update_setting`.

### 2.2 `user_preferences` (User Preferences)

| Column | Type | Notes |
| --- | --- | --- |
| `key` | TEXT PRIMARY KEY NOT NULL | Preference key |
| `value` | TEXT NOT NULL | JSON-encoded value |
| `updated_at` | TEXT NOT NULL | ISO timestamp |

Seeded defaults: `chromeSlowOpenDelayMs = 1500`, `confirmBeforeDelete = true`, `lastSelectedView = ""`. Validated ranges/enums are enforced in `services/settingsService.js`.

### 2.3 `chrome_profiles` (Chrome Profiles)

| Column | Type | Notes |
| --- | --- | --- |
| `profile_id` | TEXT PRIMARY KEY NOT NULL | `Default`, `Profile N`, or `app-<uuid>` |
| `display_name` | TEXT NOT NULL | Profile name (from Chrome or app-owned name) |
| `kind` | TEXT NOT NULL CHECK (`personal`\|`app`) | Profile ownership kind |
| `owned` | INTEGER NOT NULL DEFAULT 0 CHECK (0\|1) | 1 only for profiles created by this app |
| `chrome_profile_dir` | TEXT NOT NULL | Chrome `--profile-directory` value (`Default`, `Profile N`) |
| `user_data_dir` | TEXT | Chrome user-data directory (personal) or owned folder path (app) |
| `status` | TEXT NOT NULL DEFAULT `'Ready'` | `Ready` / `Incomplete` / `Missing` |
| `hidden` | INTEGER NOT NULL DEFAULT 0 CHECK (0\|1) | 1 = personal profile removed from the app list (browser data untouched) |
| `created_at` | TEXT NOT NULL | ISO timestamp |
| `updated_at` | TEXT NOT NULL | ISO timestamp |
| `removed_at` | TEXT | When hidden |
| `last_launched_at` | TEXT | Last launch attempt time |
| `last_launch_status` | TEXT | `Launched` / `Failed` |
| `last_launch_error` | TEXT | Error text of last failed launch |
| `last_pid` | INTEGER | PID reported for the last successful launch |

Rules:

- Detected personal profiles are upserted by `profile_id`; missing folders are marked `Missing`.
- Personal profile rows are never physically deleted by the app. "Delete" sets `hidden = 1`, `removed_at`; `chrome.restore` clears it.
- Application-owned rows are inserted by `chrome.create` and deleted only after the owned folder is verified and removed.

Index: `idx_chrome_profiles_kind_hidden (kind, hidden)`.

### 2.4 `services` (Services)

| Column | Type | Notes |
| --- | --- | --- |
| `id` | TEXT PRIMARY KEY NOT NULL | Pattern `/^[A-Za-z0-9][A-Za-z0-9_-]{2,79}$/` |
| `status` | TEXT NOT NULL CHECK (`draft`\|`service`) | Record type |
| `num_tabs` | INTEGER | Whole number 1–100000 for services; NULL/empty for drafts |
| `condition` | TEXT | `New` / `Old` |
| `category` | TEXT | Household, Tools, Car Parts, Auto Parts, Furniture, Electronics, Other |
| `title` | TEXT | ≤ 200 chars |
| `description` | TEXT | ≤ 5000 chars, multi-line |
| `location_method` | TEXT | Search Location, GPS Location, One by One, Random |
| `location` | TEXT | ≤ 300 chars |
| `images_json` | TEXT NOT NULL DEFAULT `'[]'` | JSON array (≤ 10) of `{ name, type, dataUrl }`; JPG/JPEG/PNG ≤ 8 MB each |
| `created_at` | TEXT NOT NULL | ISO timestamp |
| `updated_at` | TEXT NOT NULL | ISO timestamp |

Indexes: `idx_services_status (status)`, `idx_services_updated_at (updated_at DESC)`.

Notes:

- Validation (types, enums, picture MIME/magic prefix/decoded-size/limit, draft has-content rule) happens in `services/serviceManager.js` before any SQL.
- Search escapes `%`, `_` and `\` in `LIKE` patterns with `ESCAPE '\'`.
- `images_json` is returned as the `images` array in API responses; image data is never written to logs.

### 2.5 `activity_logs` (Activity Logs / Service Operation Logs)

| Column | Type | Notes |
| --- | --- | --- |
| `id` | INTEGER PRIMARY KEY AUTOINCREMENT | Report id |
| `created_at` | TEXT NOT NULL | ISO timestamp |
| `level` | TEXT NOT NULL CHECK (`info`\|`warn`\|`error`) | Severity |
| `category` | TEXT NOT NULL | `app`, `chrome_profile`, `service`, `database`, `settings`, `report`, `http`, `ipc`, `backend`, `error`, `auth` |
| `action` | TEXT NOT NULL | e.g. `app_start`, `desktop_app_start`, `create_service`, `update_service`, `delete_service`, `create_draft`, `update_draft`, `delete_draft`, `launch_profile`, `launch_failed`, `launch_batch`, `create_owned_profile`, `rename_owned_profile`, `delete_owned_profile`, `remove_personal_from_list`, `restore_personal_profile`, `update_setting`, `update_preferences`, `resolve_error`, `reopen_error`, `export_csv`, `download_csv`, `official_login_started`, `official_login_completed`, `official_login_failed`, `official_login_denied`, `official_login_disconnected` |
| `entity_type` | TEXT | e.g. `service`, `chrome_profile`, `application`, `preferences`, `error_report`, `report`, `account` |
| `entity_id` | TEXT | Related record id |
| `message` | TEXT NOT NULL | Human-readable message |
| `details` | TEXT | JSON object (sensitive keys redacted, data URLs omitted) or NULL |
| `duration_ms` | INTEGER | Optional operation duration |

Indexes: `idx_activity_created_at (created_at DESC)`, `idx_activity_category_created (category, created_at DESC)`, `idx_activity_level_created (level, created_at DESC)`.

Service operation logs are simply activity rows with `category = 'service'` (used by the `service_operations` CSV export); Chrome launch logs are also mirrored into activity logs (`category = 'chrome_profile'`).

### 2.6 `error_reports` (Error Reports)

| Column | Type | Notes |
| --- | --- | --- |
| `id` | INTEGER PRIMARY KEY AUTOINCREMENT | Report id |
| `created_at` | TEXT NOT NULL | ISO timestamp |
| `source` | TEXT NOT NULL | `frontend`, `desktop`, `backend`, `http`, `database`, `worker`, custom |
| `action` | TEXT | Failed operation name, e.g. `services.stats`, `ui_crash` |
| `entity_type` | TEXT | Optional |
| `entity_id` | TEXT | Optional |
| `message` | TEXT NOT NULL | Error message |
| `stack` | TEXT | Optional stack trace |
| `details` | TEXT | JSON object with sensitive keys replaced by `"[REDACTED]"` |
| `resolved` | INTEGER NOT NULL DEFAULT 0 CHECK (0\|1) | Resolution flag |
| `resolved_at` | TEXT | ISO timestamp when resolved, NULL when open |

Indexes: `idx_error_reports_created (created_at DESC)`, `idx_error_reports_resolved (resolved, created_at DESC)`.

Sources of error reports: frontend `errors.report`, Electron renderer crash (`source: desktop`, `action: renderer_gone`), HTTP/ops unexpected failures, startup database recovery (`source: database`, `action: startup_recovery`).

### 2.7 `profile_launch_logs` (Chrome Profile Launch Logs)

| Column | Type | Notes |
| --- | --- | --- |
| `id` | INTEGER PRIMARY KEY AUTOINCREMENT | Log id |
| `created_at` | TEXT NOT NULL | ISO timestamp |
| `profile_id` | TEXT NOT NULL | Profile id |
| `profile_name` | TEXT | Display name at launch time |
| `kind` | TEXT | `personal` / `app` |
| `mode` | TEXT | `single` / `fast` / `slow` |
| `status` | TEXT NOT NULL | `Launched` / `Failed` |
| `error` | TEXT | Failure reason |
| `pid` | INTEGER | Chrome PID on success |
| `delay_ms` | INTEGER NOT NULL DEFAULT 0 | Slow Open delay used |
| `duration_ms` | INTEGER | Spawn duration |

Indexes: `idx_launch_logs_created (created_at DESC)`, `idx_launch_logs_profile (profile_id, created_at DESC)`.

### 2.8 `schema_migrations`

| Column | Type | Notes |
| --- | --- | --- |
| `version` | INTEGER PRIMARY KEY NOT NULL | Migration version |
| `name` | TEXT NOT NULL | Migration name |
| `applied_at` | TEXT NOT NULL | ISO timestamp |

## 3. Migrations

Migrations are defined in `database/migrations.js` as an ordered array of `{ version, name, up(db) }`.

| Version | Name | Summary |
| --- | --- | --- |
| 1 | `core_tables` | Creates `app_settings`, `user_preferences`, `chrome_profiles`, `services`, `activity_logs`, `error_reports` |
| 2 | `launch_logs_and_indexes` | Creates `profile_launch_logs` and all indexes listed above |

How they run (`DatabaseManager.migrate` on every open):

1. `CREATE TABLE IF NOT EXISTS schema_migrations` and read applied versions + `PRAGMA user_version`.
2. Select migrations with `version > user_version` and not yet in `schema_migrations`.
3. If the DB is not fresh (`user_version > 0`), a vacuum backup `hjbot-backup-pre-migration-v<old>-<stamp>.db` is taken first (failure is logged as a warning, not fatal).
4. Each migration runs in its own `BEGIN IMMEDIATE ... COMMIT` transaction together with the `schema_migrations` insert and `PRAGMA user_version` update. A failure rolls back and raises `MIGRATION_FAILED` (HTTP 500).

To add a migration: append a new `{ version: N+1, name, up(db) }` entry; never edit an already-shipped migration. All statements should use `IF NOT EXISTS` where possible so partially-migrated file copies stay safe.

## 4. Startup lifecycle

`createApplication()` → `new DatabaseManager({ dataDir, logger })` → `open()`:

1. If `dataDir` exists as a file instead of a directory → `DATA_DIR_INVALID` (HTTP 500), app does not start.
2. Ensure `dataDir`, `backups/`, `exports/` exist (created recursively).
3. Open `hjbot.sqlite3`, apply connection PRAGMAs, run integrity check (`PRAGMA integrity_check`).
4. On success: run migrations; `recoveryInfo = { status: "ok", backupUsed: null, corruptFile: null, reason: null }`.
5. On failure: recovery (see §6).
6. `createRepositories(dbManager)`, then seed settings/preferences defaults.
7. When `application.autoBackupOnStart` is true: `backup({ label: 'startup-YYYYMMDD', skipIfExists: true })` (one backup per day).
8. Record `app_start` (or `desktop_app_start` for Electron) activity with version, recovery status, migrations applied, startup backup name.
9. If `recoveryInfo.status !== 'ok'`, also record an `error_reports` entry (`source: 'database'`, `action: 'startup_recovery'`).

`app.close()` / `DatabaseManager.close()` checkpoints the WAL (`PRAGMA wal_checkpoint(TRUNCATE)`) and closes the connection cleanly on Electron quit or `Ctrl+C`.

## 5. Backup and restore

### 5.1 Backup (`db.backup` / `POST /api/database/backup`)

- Label validation: lowercase `[a-z0-9]` first character then `[a-z0-9-]`, max 41 chars; default `manual`.
- File name: `hjbot-backup-<label>-<YYYYMMDD-HHMMSSmmm>-<4 hex>.db` (`skipIfExists` uses only the date part, e.g. startup daily backups).
- Implemented with SQLite `VACUUM INTO '<file>'` (consistent snapshot even with WAL open), written inside `backups/` with path containment checks, then verified with `PRAGMA integrity_check` before reporting `integrity: "ok"`.
- Returns `{ fileName, label, skipped, sizeBytes, relativePath, integrity, createdAt }`.
- `db.backups` lists files matching `/^hjbot-backup-[a-z0-9][a-z0-9._-]{0,90}\.db$/i` sorted newest first.

### 5.2 Restore (`db.restore` / `POST /api/database/restore`)

1. Requires `confirm === "RESTORE_DATABASE"` → otherwise `CONFIRMATION_REQUIRED`.
2. `fileName` must match the backup pattern, exist in `backups/` and resolve inside it.
3. Backup file is opened read-only and checked with `PRAGMA integrity_check`; failure → `BACKUP_INVALID`.
4. A safety backup `hjbot-backup-pre-restore-<stamp>-<hex>.db` is created.
5. WAL is checkpointed, the current connection is closed, sidecar files are removed, and the backup file is copied to a temp path then atomically renamed over `hjbot.sqlite3`.
6. The restored DB is reopened, PRAGMAs reapplied, integrity-checked and migrated to the latest schema.
7. On any failure: the safety backup is copied back, connection reopened, and `RESTORE_FAILED` (HTTP 500) is returned.
8. Success returns `{ restored: true, fileName, safetyBackup, migrationsApplied }`.

Backup files are never deleted automatically; users manage retention in `data\backups\`.

## 6. Integrity, corruption recovery and error handling

- `db.integrity` runs `PRAGMA integrity_check` and returns `{ integrity: { status: "ok" | "failed", result } }`.
- `db.recovery` returns the startup `recoveryInfo`:
  - `status: "ok"` — normal startup.
  - `status: "recovered"` — corrupt files quarantined as `hjbot.sqlite3.corrupt-<stamp>` (and sidecars), newest valid backup copied into place, verified, migrated. `backupUsed` names the file; `rejectedBackups` lists invalid candidates tried before it.
  - `status: "reinitialized"` — corrupt files quarantined but no valid backup was found; a fresh empty database was created and migrated. `rejectedBackups` lists failures.
  - `reason` — integrity error that triggered recovery.
- If `dataDir` is not writable (`EACCES`/`EPERM`) or the database path is not a file, initialization throws a clear error (`DATA_DIR_INVALID`, `PERMISSION_DENIED`, or `DATABASE_RECOVERY_FAILED`).
- If opening/migrating a fresh database fails after quarantine, `DATABASE_RECOVERY_FAILED` is raised and the desktop shell shows an error dialog instead of starting with a broken DB.

Recommended manual recovery steps if needed:

1. Close the app.
2. Inspect `data\hjbot.sqlite3.corrupt-*` and `logs\app-*.log`.
3. Copy a known-good `data\backups\hjbot-backup-....db` over `data\hjbot.sqlite3` (delete `-wal`/`-shm`), or use `db.restore` once the backend is running.

## 7. Data integrity and security notes

- All repository SQL uses prepared statements with bound parameters; filters are validated against fixed enums/patterns before reaching SQL.
- Timestamps come from the backend clock (`new Date().toISOString()`), never from the client.
- Error/activity `details` pass through `sanitizeValue` before being stored by the report service: keys matching `/pass(word)?|cookie|token|secret|authorization|session/i` become `"[REDACTED]"`, `data:` URLs become `"[data-url omitted]"`, long strings are truncated, arrays/objects are depth/size limited.
- Cookies Management account data stays in the dashboard's local IndexedDB (`hammad_jatt_bot_v41`) for metadata; raw cookie/session/password values are never stored in SQLite and the app rejects raw cookie/session/token input on the Cookies Management tabs.
- No secrets are stored in SQLite by the backend. Official sign-in access tokens are kept only in the encrypted AES-256-GCM vault under `<dataDir>\auth\vault` (outside SQLite); account metadata in `<dataDir>\auth\accounts.json` contains no token. Meta app credentials live only in the user-supplied config file/env and are never written to SQLite, logs or API responses.
- Phase 2 features (Reports Dashboard, Backup & Restore, Owned Profile Management, official auth) did not change the SQLite schema; `PRAGMA user_version` remains **2**. The Backup & Restore UI operates on the existing database through `db.backup` / `db.restore` and creates a `pre-restore` safety backup before replacing the database.
- Database files are local to the machine in the app data folder; no network database access exists. Uninstalling the installed app removes only the install folder, shortcuts and registry entry — data under `%APPDATA%\Hammad Jutt Bot V4.1 Pro Max` is preserved.
