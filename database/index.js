'use strict';

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { MIGRATIONS } = require('./migrations');
const { ensureDir, isPathInside } = require('../utils/fsSafe');
const { AppError, appError, badRequest, notFound } = require('../utils/errors');

const DB_FILENAME = 'hjbot.sqlite3';
const BACKUP_RE = /^hjbot-backup-[a-z0-9][a-z0-9._-]{0,90}\.db$/i;
const RESTORE_CONFIRM_TOKEN = 'RESTORE_DATABASE';

function stampForFile(date = new Date()) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z').replace('T', '-').replace('Z', '');
}

function parseLabel(label) {
  const m = /^hjbot-backup-([a-z0-9][a-z0-9-]{0,40})-/i.exec(label);
  return m ? m[1] : 'manual';
}

class DatabaseManager {
  constructor(options = {}) {
    this.dataDir = path.resolve(options.dataDir || path.join(process.cwd(), 'data'));
    this.logger = options.logger || null;
    this.dbFile = path.join(this.dataDir, DB_FILENAME);
    this.backupsDir = path.join(this.dataDir, 'backups');
    this.exportsDir = path.join(this.dataDir, 'exports');
    this.db = null;
    this.recoveryInfo = null;
    this.migrationsApplied = [];
  }

  log(level, message, details) {
    if (this.logger && typeof this.logger[level] === 'function') this.logger[level]('database', message, details);
  }

  getDb() {
    if (!this.db) throw appError(503, 'DATABASE_UNAVAILABLE', 'The local database is not available.');
    return this.db;
  }

  configure() {
    this.db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
    try { this.db.exec('PRAGMA journal_mode = WAL;'); } catch (e) { this.log('warn', 'Could not enable WAL journal mode.', { error: e.message }); }
    try { this.db.exec('PRAGMA synchronous = NORMAL;'); } catch (e) {}
  }

  rawIntegrityCheck(db) {
    const rows = db.prepare('PRAGMA integrity_check').all();
    const values = rows.map(r => r && r.integrity_check !== undefined ? String(r.integrity_check) : '');
    return { ok: values.length === 1 && values[0].toLowerCase() === 'ok', result: values.join('; ') || 'unknown' };
  }

  integrityCheck() {
    const result = this.rawIntegrityCheck(this.getDb());
    return { status: result.ok ? 'ok' : 'failed', result: result.result };
  }

  verifyFile(file) {
    let db = null;
    try {
      db = new DatabaseSync(file);
      const result = this.rawIntegrityCheck(db);
      return result;
    } catch (err) {
      return { ok: false, result: err && err.message ? err.message : String(err) };
    } finally {
      if (db) { try { db.close(); } catch (e) {} }
    }
  }

  checkAccess() {
    if (!fs.existsSync(this.dbFile)) return null;
    try {
      if (!fs.statSync(this.dbFile).isFile()) return 'Database path is not a file.';
      fs.accessSync(this.dbFile, fs.constants.R_OK | fs.constants.W_OK);
      fs.accessSync(this.dataDir, fs.constants.R_OK | fs.constants.W_OK);
      return null;
    } catch (err) {
      if (err && err.code === 'ENOENT') return null;
      return 'Permission denied while opening the local database. Close other app instances or fix folder permissions.';
    }
  }

  sidecarPaths() {
    return [this.dbFile + '-wal', this.dbFile + '-shm', this.dbFile + '-journal'];
  }

  quarantineCorruptDatabase() {
    const stamp = stampForFile(new Date());
    let corruptMain = null;
    const quarantine = (file, suffix) => {
      try {
        if (!fs.existsSync(file)) return;
        const target = file + '.corrupt-' + stamp + suffix;
        fs.renameSync(file, target);
        if (!corruptMain) corruptMain = target;
      } catch (err) {
        this.log('warn', 'Could not quarantine database file.', { file: path.basename(file), error: err.message });
        try { fs.rmSync(file, { force: true }); } catch (e) {}
      }
    };
    quarantine(this.dbFile, '');
    quarantine(this.dbFile + '-wal', '-wal');
    quarantine(this.dbFile + '-shm', '-shm');
    quarantine(this.dbFile + '-journal', '-journal');
    return corruptMain;
  }

  listBackupFilesForRecovery() {
    try {
      return fs.readdirSync(this.backupsDir, { withFileTypes: true })
        .filter(e => e.isFile() && BACKUP_RE.test(e.name))
        .map(e => {
          const full = path.join(this.backupsDir, e.name);
          let mtime = 0;
          try { mtime = fs.statSync(full).mtimeMs; } catch (err) {}
          return { name: e.name, path: full, mtime };
        })
        .sort((a, b) => b.mtime - a.mtime);
    } catch (err) {
      return [];
    }
  }

  recoverFromBackup(reason) {
    const corruptFile = this.quarantineCorruptDatabase();
    const candidates = this.listBackupFilesForRecovery();
    const tried = [];
    for (const cand of candidates) {
      const check = this.verifyFile(cand.path);
      if (!check.ok) {
        tried.push({ name: cand.name, error: check.result });
        continue;
      }
      try {
        for (const file of this.sidecarPaths()) { try { fs.rmSync(file, { force: true }); } catch (e) {} }
        fs.copyFileSync(cand.path, this.dbFile);
        this.db = new DatabaseSync(this.dbFile);
        this.configure();
        const check2 = this.rawIntegrityCheck(this.db);
        if (!check2.ok) throw new Error('Restored backup failed integrity check: ' + check2.result);
        this.migrate();
        const info = {
          status: 'recovered',
          backupUsed: cand.name,
          corruptFile: corruptFile ? path.basename(corruptFile) : null,
          reason: String(reason && reason.message ? reason.message : reason || 'Database integrity failure'),
          rejectedBackups: tried
        };
        this.recoveryInfo = info;
        this.log('warn', 'Database recovered from backup.', info);
        return true;
      } catch (err) {
        tried.push({ name: cand.name, error: err.message });
        try { if (this.db) this.db.close(); } catch (e) {}
        this.db = null;
        try { fs.rmSync(this.dbFile, { force: true }); } catch (e) {}
        for (const file of this.sidecarPaths()) { try { fs.rmSync(file, { force: true }); } catch (e) {} }
      }
    }
    try {
      this.db = new DatabaseSync(this.dbFile);
      this.configure();
      this.migrate();
    } catch (err) {
      try { if (this.db) this.db.close(); } catch (e) {}
      this.db = null;
      this.log('error', 'Could not initialize a fresh database after recovery failure.', { error: err.message });
      throw appError(500, 'DATABASE_RECOVERY_FAILED', 'The local database could not be opened or recovered. Check folder permissions and disk space.');
    }
    const info = {
      status: 'reinitialized',
      backupUsed: null,
      corruptFile: corruptFile ? path.basename(corruptFile) : null,
      reason: String(reason && reason.message ? reason.message : reason || 'Database integrity failure'),
      rejectedBackups: tried
    };
    this.recoveryInfo = info;
    this.log('warn', 'Database could not be restored from a backup; a fresh database was initialized.', info);
    return true;
  }

  open() {
    try {
      if (fs.existsSync(this.dataDir) && !fs.statSync(this.dataDir).isDirectory()) {
        throw appError(500, 'DATA_DIR_INVALID', 'The configured data path is not a folder.');
      }
      ensureDir(this.dataDir);
      ensureDir(this.backupsDir);
      ensureDir(this.exportsDir);
    } catch (err) {
      if (err instanceof AppError) throw err;
      this.log('error', 'Could not prepare the data folder.', { error: err && err.message, code: err && err.code });
      throw appError(500, 'DATABASE_OPEN_FAILED', 'Could not create the local data folder. Check folder permissions and disk space.');
    }

    const accessProblem = this.checkAccess();
    if (accessProblem) {
      this.log('error', 'Database access check failed.', { error: accessProblem });
      throw appError(500, 'DATABASE_OPEN_FAILED', accessProblem);
    }

    this.recoveryInfo = { status: 'ok', backupUsed: null, corruptFile: null, reason: null };
    this.migrationsApplied = [];
    try {
      this.db = new DatabaseSync(this.dbFile);
      this.configure();
      const check = this.rawIntegrityCheck(this.db);
      if (!check.ok) throw new Error('SQLite integrity check failed: ' + check.result);
      this.migrate();
    } catch (err) {
      try { if (this.db) this.db.close(); } catch (e) {}
      this.db = null;
      if (err instanceof AppError) throw err;
      if (err && ['EACCES', 'EPERM', 'EBUSY'].includes(err.code)) {
        this.log('error', 'Database file is locked or not accessible.', { error: err.message, code: err.code });
        throw appError(err.code === 'EBUSY' ? 409 : 500, 'DATABASE_OPEN_FAILED', 'Could not open the local database. Close other app instances and check folder permissions.');
      }
      this.log('error', 'Database open or integrity check failed; attempting recovery.', { error: err.message });
      if (!fs.existsSync(this.dbFile) && !fs.existsSync(this.backupsDir)) {
        throw appError(500, 'DATABASE_OPEN_FAILED', 'Could not create the local database. Check folder permissions and disk space.');
      }
      this.recoverFromBackup(err);
    }
    return this.recoveryInfo;
  }

  migrate() {
    const db = this.getDb();
    db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      );
    `);
    const appliedRows = db.prepare('SELECT version FROM schema_migrations').all();
    const applied = new Set(appliedRows.map(r => Number(r.version)));
    const versionRow = db.prepare('PRAGMA user_version').get();
    const currentVersion = Number(versionRow && (versionRow.user_version !== undefined ? versionRow.user_version : Object.values(versionRow)[0])) || 0;
    const pending = MIGRATIONS.filter(m => m.version > currentVersion && !applied.has(m.version)).sort((a, b) => a.version - b.version);
    if (!pending.length) return [];

    if (currentVersion > 0) {
      try { this._vacuumBackup('hjbot-backup-pre-migration-v' + currentVersion + '-' + stampForFile(new Date())); }
      catch (err) { this.log('warn', 'Pre-migration backup failed.', { error: err.message }); }
    }

    const done = [];
    for (const migration of pending) {
      db.exec('BEGIN IMMEDIATE');
      try {
        migration.up(db);
        db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(migration.version, migration.name, new Date().toISOString());
        db.exec('PRAGMA user_version = ' + Number(migration.version));
        db.exec('COMMIT');
        done.push({ version: migration.version, name: migration.name });
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch (e) {}
        this.log('error', 'Database migration failed.', { version: migration.version, name: migration.name, error: err.message });
        throw appError(500, 'MIGRATION_FAILED', 'Local database migration failed. Restore a backup or contact support.');
      }
    }
    this.migrationsApplied = done;
    return done;
  }

  _vacuumBackup(fileName) {
    const safeName = String(fileName).toLowerCase().endsWith('.db') ? String(fileName) : String(fileName) + '.db';
    if (!BACKUP_RE.test(safeName)) throw badRequest('Invalid backup file name.', 'VALIDATION_ERROR');
    const target = path.join(this.backupsDir, safeName);
    if (!isPathInside(this.backupsDir, target)) throw badRequest('Invalid backup path.', 'UNSAFE_PATH');
    if (fs.existsSync(target)) return { skipped: true, fileName: safeName, target };
    const tmp = target + '.tmp-' + process.pid + '-' + Date.now();
    try {
      this.getDb().exec("VACUUM INTO '" + tmp.replace(/'/g, "''") + "'");
      const check = this.verifyFile(tmp);
      if (!check.ok) throw new Error('Backup integrity check failed: ' + check.result);
      fs.renameSync(tmp, target);
      return { skipped: false, fileName: safeName, target };
    } catch (err) {
      try { fs.rmSync(tmp, { force: true }); } catch (e) {}
      throw err;
    }
  }

  backup(options = {}) {
    const rawLabel = options.label === undefined || options.label === null || options.label === '' ? 'manual' : String(options.label).toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(rawLabel)) {
      throw badRequest('Backup label may contain lowercase letters, numbers and hyphens only (maximum 40 characters).', 'VALIDATION_ERROR', { field: 'label' });
    }
    const skipIfExists = !!options.skipIfExists;
    const stamp = stampForFile(new Date());
    const fileName = skipIfExists ? 'hjbot-backup-' + rawLabel + '-' + stamp.slice(0, 8) + '.db' : 'hjbot-backup-' + rawLabel + '-' + stamp + '-' + Math.random().toString(36).slice(2, 6) + '.db';
    const result = this._vacuumBackup(fileName);
    const full = path.join(this.backupsDir, result.fileName);
    let sizeBytes = 0;
    try { sizeBytes = fs.statSync(full).size; } catch (e) {}
    return {
      fileName: result.fileName,
      label: rawLabel,
      skipped: result.skipped,
      sizeBytes,
      relativePath: 'backups/' + result.fileName,
      integrity: 'ok',
      createdAt: fs.existsSync(full) ? fs.statSync(full).mtime.toISOString() : new Date().toISOString()
    };
  }

  listBackups() {
    try {
      return fs.readdirSync(this.backupsDir, { withFileTypes: true })
        .filter(e => e.isFile() && BACKUP_RE.test(e.name))
        .map(e => {
          const full = path.join(this.backupsDir, e.name);
          let stat = null;
          try { stat = fs.statSync(full); } catch (err) {}
          return {
            fileName: e.name,
            label: parseLabel(e.name),
            sizeBytes: stat ? stat.size : 0,
            createdAt: stat ? stat.mtime.toISOString() : null,
            relativePath: 'backups/' + e.name
          };
        })
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')) || b.fileName.localeCompare(a.fileName));
    } catch (err) {
      return [];
    }
  }

  restore(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw badRequest('Restore request must be an object.');
    if (payload.confirm !== RESTORE_CONFIRM_TOKEN) {
      throw badRequest('Database restore requires explicit confirmation token ' + RESTORE_CONFIRM_TOKEN + '.', 'CONFIRMATION_REQUIRED');
    }
    const fileName = payload.fileName;
    if (typeof fileName !== 'string' || !BACKUP_RE.test(fileName)) {
      throw badRequest('Invalid backup file name.', 'VALIDATION_ERROR', { field: 'fileName' });
    }
    const backupPath = path.resolve(this.backupsDir, fileName);
    if (!isPathInside(this.backupsDir, backupPath)) throw badRequest('Invalid backup path.', 'UNSAFE_PATH');
    if (!fs.existsSync(backupPath)) throw notFound('Backup file not found.');

    const check = this.verifyFile(backupPath);
    if (!check.ok) throw badRequest('Backup file failed integrity check: ' + check.result, 'BACKUP_INVALID');

    const safety = this.backup({ label: 'pre-restore' });
    const safetyPath = path.join(this.backupsDir, safety.fileName);
    let oldClosed = false;
    try {
      this.getDb().exec('PRAGMA wal_checkpoint(TRUNCATE);');
      this.db.close();
      oldClosed = true;
      this.db = null;
      for (const file of this.sidecarPaths()) { try { fs.rmSync(file, { force: true }); } catch (e) {} }
      const tmp = this.dbFile + '.restore-' + process.pid + '-' + Date.now();
      fs.copyFileSync(backupPath, tmp);
      fs.renameSync(tmp, this.dbFile);
      this.db = new DatabaseSync(this.dbFile);
      this.configure();
      const post = this.rawIntegrityCheck(this.db);
      if (!post.ok) throw new Error('Restored database failed integrity check: ' + post.result);
      this.migrationsApplied = this.migrate();
      return { restored: true, fileName, safetyBackup: safety.fileName, migrationsApplied: this.migrationsApplied };
    } catch (err) {
      this.log('error', 'Database restore failed; rolling back to safety backup.', { error: err.message });
      try { if (this.db) this.db.close(); } catch (e) {}
      this.db = null;
      try {
        for (const file of this.sidecarPaths()) { try { fs.rmSync(file, { force: true }); } catch (e) {} }
        if (fs.existsSync(safetyPath)) {
          fs.copyFileSync(safetyPath, this.dbFile);
          this.db = new DatabaseSync(this.dbFile);
          this.configure();
        }
      } catch (rollbackErr) {
        this.log('error', 'Safety rollback failed.', { error: rollbackErr.message });
      }
      throw appError(500, 'RESTORE_FAILED', 'Restoring the backup failed. The previous database was kept when possible: ' + err.message);
    }
  }

  transaction(fn) {
    const db = this.getDb();
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn(db);
      db.exec('COMMIT');
      return result;
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch (e) {}
      throw err;
    }
  }

  close() {
    if (this.db) {
      try { this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } catch (e) {}
      try { this.db.close(); } catch (e) {}
      this.db = null;
    }
  }
}

module.exports = {
  DatabaseManager,
  DB_FILENAME,
  BACKUP_RE,
  RESTORE_CONFIRM_TOKEN
};
