'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const {
  makeRunner, makeTempDir, removeDir, dataPaths, createApp, createServiceInput
} = require('./helpers');

const { test, run } = makeRunner('Database');

function expectAppError(err, code) {
  assert.ok(err, 'expected an error');
  if (code) assert.equal(err.code, code, 'error code: ' + err.code + ' (' + err.message + ')');
  assert.ok(Number(err.statusCode) >= 400, 'expected HTTP-style statusCode');
}

test('fresh database initializes schema, migrations, WAL and foreign keys', async () => {
  const tmp = makeTempDir('hj-db-init-');
  let app;
  try {
    app = createApp(tmp);
    assert.equal(app.recovery.status, 'ok');
    assert.deepEqual(app.db.migrationsApplied.map(m => m.version), [1, 2, 3, 4]);
    const db = app.db.getDb();
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(r => r.name);
    for (const name of ['app_settings', 'user_preferences', 'chrome_profiles', 'services', 'activity_logs', 'error_reports', 'profile_launch_logs', 'schema_migrations', 'listing_batches', 'listing_queue']) {
      assert.ok(tables.includes(name), 'missing table ' + name);
    }
    const versions = db.prepare('SELECT version, name FROM schema_migrations ORDER BY version').all();
    assert.deepEqual(versions.map(r => ({ version: Number(r.version), name: r.name })), [
      { version: 1, name: 'core_tables' },
      { version: 2, name: 'launch_logs_and_indexes' },
      { version: 3, name: 'listing_queue' },
      { version: 4, name: 'service_price' }
    ]);
    const userVersion = db.prepare('PRAGMA user_version').get();
    assert.equal(Number(Object.values(userVersion)[0]), 4);
    assert.equal(Number(db.prepare('PRAGMA foreign_keys').get().foreign_keys), 1);
    assert.equal(Number(db.prepare('PRAGMA busy_timeout').get().timeout), 5000);
    assert.equal(app.db.integrityCheck().status, 'ok');
    assert.ok(fs.existsSync(path.join(app.dataDir, 'hjbot.sqlite3')));
    assert.ok(fs.existsSync(path.join(app.dataDir, 'backups')));
    assert.ok(fs.existsSync(path.join(app.dataDir, 'exports')));
    assert.ok(fs.existsSync(path.join(app.dataDir, 'chrome-profiles')));
    assert.ok(app.startupBackup && app.startupBackup.fileName, 'startup backup should be created');
    assert.ok(fs.existsSync(path.join(app.dataDir, 'backups', app.startupBackup.fileName)));
    assert.equal(app.startupBackup.integrity, 'ok');
    const activity = app.db.getDb().prepare("SELECT * FROM activity_logs WHERE action='app_start'").all();
    assert.equal(activity.length, 1);
    const details = JSON.parse(activity[0].details);
    assert.equal(details.startupBackup, app.startupBackup.fileName);
    assert.deepEqual(details.migrationsApplied, [1, 2, 3, 4]);
  } finally {
    if (app) app.close();
    removeDir(tmp);
  }
});

test('settings and preferences seed defaults, validate input and persist across restart', async () => {
  const tmp = makeTempDir('hj-db-settings-');
  let app;
  try {
    app = createApp(tmp, { autoBackupOnStart: false });
    const s = await app.operations.invoke('settings.get', {});
    assert.equal(s.settings['application.name'], 'Hammad Jatt Bot V4.1');
    assert.equal(s.settings['application.autoBackupOnStart'], true);
    assert.equal(s.settings['reports.maxRows'], 1000);
    const one = await app.operations.invoke('settings.get', { key: 'reports.maxRows' });
    assert.equal(one.value, 1000);

    await assert.rejects(app.operations.invoke('settings.get', { key: 'nope.key' }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(app.operations.invoke('settings.set', { key: 'nope.key', value: 1 }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(app.operations.invoke('settings.set', { key: 'application.name', value: '   ' }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(app.operations.invoke('settings.set', { key: 'reports.maxRows', value: 5 }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(app.operations.invoke('settings.set', { key: 'reports.maxRows', value: 99999 }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(app.operations.invoke('settings.set', { key: 'application.autoBackupOnStart', value: 'maybe' }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });

    const updated = await app.operations.invoke('settings.set', { key: 'application.name', value: '  My Custom Bot  ' });
    assert.equal(updated.value, 'My Custom Bot');
    assert.equal(updated.settings['application.name'], 'My Custom Bot');
    await app.operations.invoke('settings.set', { key: 'reports.maxRows', value: 250 });

    const defaults = await app.operations.invoke('preferences.get', {});
    assert.equal(defaults.preferences.chromeSlowOpenDelayMs, 1500);
    assert.equal(defaults.preferences.confirmBeforeDelete, true);
    await assert.rejects(app.operations.invoke('preferences.set', {}), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(app.operations.invoke('preferences.set', { unknownKey: 1 }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(app.operations.invoke('preferences.set', { chromeSlowOpenDelayMs: -1 }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(app.operations.invoke('preferences.set', { chromeSlowOpenDelayMs: 120001 }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(app.operations.invoke('preferences.set', { chromeSlowOpenDelayMs: 1.5 }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(app.operations.invoke('preferences.set', { lastSelectedView: 'evil' }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    const prefs = await app.operations.invoke('preferences.set', { chromeSlowOpenDelayMs: 750, confirmBeforeDelete: false, lastSelectedView: 'profiles' });
    assert.equal(prefs.preferences.chromeSlowOpenDelayMs, 750);
    assert.equal(prefs.preferences.confirmBeforeDelete, false);
    assert.equal(prefs.preferences.lastSelectedView, 'profiles');

    const acts = await app.operations.invoke('reports.activity', { category: 'settings' });
    assert.ok(acts.items.some(a => a.action === 'update_setting' && a.entityId === 'application.name'));
    assert.ok(acts.items.some(a => a.action === 'update_preferences' && a.message.includes('chromeSlowOpenDelayMs')));

    app.close();
    app = createApp(tmp, { autoBackupOnStart: false });
    assert.equal(app.settings.get('application.name'), 'My Custom Bot');
    assert.equal(app.settings.get('reports.maxRows'), 250);
    assert.equal(app.preferences.get('chromeSlowOpenDelayMs'), 750);
    assert.equal(app.preferences.get('confirmBeforeDelete'), false);
    assert.equal(app.preferences.get('lastSelectedView'), 'profiles');
  } finally {
    if (app) app.close();
    removeDir(tmp);
  }
});

test('invalid data folder path is reported safely', async () => {
  const tmp = makeTempDir('hj-db-datadir-');
  try {
    const badPath = path.join(tmp, 'data');
    fs.writeFileSync(badPath, 'this is a file, not a folder', 'utf8');
    assert.throws(() => createApp(tmp), err => {
      assert.equal(err.code, 'DATA_DIR_INVALID');
      assert.equal(err.statusCode, 500);
      return true;
    });
  } finally {
    removeDir(tmp);
  }
});

test('backups validate labels, support skipIfExists, verify integrity and list', async () => {
  const tmp = makeTempDir('hj-db-backup-');
  let app;
  try {
    app = createApp(tmp, { autoBackupOnStart: false });
    await app.operations.invoke('services.save', { record: createServiceInput({ id: 'svc_backup_01', title: 'Backup Item' }) });
    await assert.rejects(app.operations.invoke('db.backup', { label: 'bad label!' }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(app.operations.invoke('db.backup', { label: '../escape' }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    const first = await app.operations.invoke('db.backup', { label: 'manual' });
    assert.equal(first.backup.label, 'manual');
    assert.equal(first.backup.skipped, false);
    assert.equal(first.backup.integrity, 'ok');
    assert.ok(first.backup.sizeBytes > 0);
    assert.equal(first.backup.relativePath, 'backups/' + first.backup.fileName);
    const full = path.join(app.dataDir, 'backups', first.backup.fileName);
    assert.ok(fs.existsSync(full));
    assert.equal(app.db.verifyFile(full).ok, true);

    const again = await app.operations.invoke('db.backup', { label: 'manual' });
    assert.notEqual(again.backup.fileName, first.backup.fileName);
    const skip1 = await app.operations.invoke('db.backup', { label: 'daily', skipIfExists: true });
    assert.equal(skip1.backup.skipped, false);
    const skip2 = await app.operations.invoke('db.backup', { label: 'daily', skipIfExists: true });
    assert.equal(skip2.backup.skipped, true);
    assert.equal(skip2.backup.fileName, skip1.backup.fileName);

    const listed = await app.operations.invoke('db.backups', {});
    const names = listed.backups.map(b => b.fileName);
    for (const b of [first, again, skip1]) assert.ok(names.includes(b.backup.fileName));
    assert.ok(listed.backups.every(b => typeof b.createdAt === 'string' && b.sizeBytes > 0));
    const integrity = await app.operations.invoke('db.integrity', {});
    assert.equal(integrity.integrity.status, 'ok');
    const recovery = await app.operations.invoke('db.recovery', {});
    assert.equal(recovery.recovery.status, 'ok');
  } finally {
    if (app) app.close();
    removeDir(tmp);
  }
});

test('restore requires confirmation, validates backup files and reverts data with safety backup', async () => {
  const tmp = makeTempDir('hj-db-restore-');
  let app;
  try {
    app = createApp(tmp, { autoBackupOnStart: false });
    await app.operations.invoke('services.save', { record: createServiceInput({ id: 'svc_restore_01', title: 'Original Title' }) });
    const backup = (await app.operations.invoke('db.backup', { label: 'manual' })).backup;

    await assert.rejects(app.operations.invoke('db.restore', { fileName: backup.fileName }), err => { expectAppError(err, 'CONFIRMATION_REQUIRED'); return true; });
    await assert.rejects(app.operations.invoke('db.restore', { fileName: '../hjbot.sqlite3', confirm: 'RESTORE_DATABASE' }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(app.operations.invoke('db.restore', { fileName: 'hjbot-backup-missing-20260101.db', confirm: 'RESTORE_DATABASE' }), err => { expectAppError(err, 'NOT_FOUND'); return true; });

    const badBackupName = 'hjbot-backup-corrupt-20260101.db';
    fs.writeFileSync(path.join(app.dataDir, 'backups', badBackupName), Buffer.from('corrupt backup file content'));
    await assert.rejects(app.operations.invoke('db.restore', { fileName: badBackupName, confirm: 'RESTORE_DATABASE' }), err => { expectAppError(err, 'BACKUP_INVALID'); return true; });

    await app.operations.invoke('services.save', { record: Object.assign(createServiceInput({ id: 'svc_restore_01', title: 'Changed Title' })) });
    await app.operations.invoke('services.save', { record: createServiceInput({ id: 'svc_restore_02', title: 'Added After Backup' }) });
    assert.equal((await app.operations.invoke('services.get', { id: 'svc_restore_01' })).service.title, 'Changed Title');

    const restored = await app.operations.invoke('db.restore', { fileName: backup.fileName, confirm: 'RESTORE_DATABASE' });
    assert.equal(restored.restore.restored, true);
    assert.equal(restored.restore.fileName, backup.fileName);
    assert.ok(restored.restore.safetyBackup && fs.existsSync(path.join(app.dataDir, 'backups', restored.restore.safetyBackup)));
    const after = await app.operations.invoke('services.get', { id: 'svc_restore_01' });
    assert.equal(after.service.title, 'Original Title');
    await assert.rejects(app.operations.invoke('services.get', { id: 'svc_restore_02' }), err => { expectAppError(err, 'NOT_FOUND'); return true; });
    assert.equal(app.db.integrityCheck().status, 'ok');
    const backups = (await app.operations.invoke('db.backups', {})).backups.map(b => b.fileName);
    assert.ok(backups.includes(restored.restore.safetyBackup));
    assert.ok(backups.includes(backup.fileName));
  } finally {
    if (app) app.close();
    removeDir(tmp);
  }
});

test('corrupted database is quarantined and recovered from newest valid backup at startup', async () => {
  const tmp = makeTempDir('hj-db-recover-');
  const p = dataPaths(tmp);
  let app;
  try {
    app = createApp(tmp, { autoBackupOnStart: false });
    await app.operations.invoke('services.save', { record: createServiceInput({ id: 'svc_recover_01', title: 'Survives Corruption' }) });
    const backup = (await app.operations.invoke('db.backup', { label: 'manual' })).backup;
    app.close();
    app = null;

    const dbFile = path.join(p.dataDir, 'hjbot.sqlite3');
    fs.writeFileSync(dbFile, Buffer.from('This is not a valid SQLite database. '.repeat(200), 'utf8'));
    for (const suffix of ['-wal', '-shm', '-journal']) {
      try { fs.rmSync(dbFile + suffix, { force: true }); } catch (e) {}
    }

    app = createApp(tmp, { autoBackupOnStart: false });
    assert.equal(app.recovery.status, 'recovered');
    assert.equal(app.recovery.backupUsed, backup.fileName);
    assert.ok(app.recovery.corruptFile && app.recovery.corruptFile.includes('.corrupt-'));
    assert.ok(fs.existsSync(path.join(p.dataDir, app.recovery.corruptFile)));
    assert.equal(app.db.integrityCheck().status, 'ok');
    const rec = await app.operations.invoke('services.get', { id: 'svc_recover_01' });
    assert.equal(rec.service.title, 'Survives Corruption');
    const errors = await app.operations.invoke('reports.errors', { source: 'database' });
    assert.ok(errors.items.some(e => e.action === 'startup_recovery' && e.details && e.details.status === 'recovered'));
  } finally {
    if (app) app.close();
    removeDir(tmp);
  }
});

test('corrupted database without backups is reinitialized and reported', async () => {
  const tmp = makeTempDir('hj-db-reinit-');
  const p = dataPaths(tmp);
  let db = null;
  try {
    fs.mkdirSync(p.dataDir, { recursive: true });
    fs.writeFileSync(path.join(p.dataDir, 'hjbot.sqlite3'), Buffer.from('not a sqlite file at all'.repeat(100), 'utf8'));
    const { DatabaseManager } = require('../database');
    db = new DatabaseManager({ dataDir: p.dataDir });
    const info = db.open();
    assert.equal(info.status, 'reinitialized');
    assert.equal(info.backupUsed, null);
    assert.ok(info.corruptFile && info.corruptFile.includes('.corrupt-'));
    assert.equal(db.integrityCheck().status, 'ok');
    assert.ok(fs.readdirSync(p.dataDir).some(name => name.includes('.corrupt-')));
    const tables = db.getDb().prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
    assert.ok(tables.includes('services'));
  } finally {
    if (db) db.close();
    removeDir(tmp);
  }
});

test('pending migrations create a pre-migration backup and preserve existing data', async () => {
  const tmp = makeTempDir('hj-db-premig-');
  const p = dataPaths(tmp);
  const { DatabaseSync } = require('node:sqlite');
  const { MIGRATIONS } = require('../database/migrations');
  let app;
  try {
    fs.mkdirSync(p.dataDir, { recursive: true });
    const dbFile = path.join(p.dataDir, 'hjbot.sqlite3');
    const v1 = new DatabaseSync(dbFile);
    v1.exec(`CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY NOT NULL, name TEXT NOT NULL, applied_at TEXT NOT NULL);`);
    MIGRATIONS.find(m => m.version === 1).up(v1);
    v1.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (1, ?, ?)').run('core_tables', new Date().toISOString());
    v1.prepare('INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)').run('legacy.marker', JSON.stringify('keep'), new Date().toISOString());
    v1.exec('PRAGMA user_version = 1');
    v1.close();

    app = createApp(tmp, { autoBackupOnStart: false });
    assert.equal(app.recovery.status, 'ok');
    assert.deepEqual(app.db.migrationsApplied.map(m => m.version), [2, 3, 4]);
    const backups = fs.readdirSync(path.join(p.dataDir, 'backups'));
    assert.ok(backups.some(name => /^hjbot-backup-pre-migration-v1-[0-9]{8}-[0-9]+\.db$/.test(name)), 'pre-migration backup missing: ' + backups.join(', '));
    const row = app.db.getDb().prepare('SELECT value FROM app_settings WHERE key = ?').get('legacy.marker');
    assert.equal(row && row.value, JSON.stringify('keep'));
    const tables = app.db.getDb().prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
    assert.ok(tables.includes('profile_launch_logs'));
  } finally {
    if (app) app.close();
    removeDir(tmp);
  }
});

run();
