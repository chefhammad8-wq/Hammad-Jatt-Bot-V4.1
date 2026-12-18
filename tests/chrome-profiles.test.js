'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const {
  makeRunner, makeTempDir, removeDir, createApp, setEnv, createChromeFixture,
  snapshotTree, wait, HEADLESS_ARGS, killChromeUsingDir
} = require('./helpers');
const { findChrome } = require('../chrome/profileCatalog');

const { test, run } = makeRunner('Chrome Profiles');

function expectAppError(err, code) {
  assert.ok(err, 'expected an error');
  if (code) assert.equal(err.code, code, 'error code: ' + err.code + ' (' + err.message + ')');
  assert.ok(Number(err.statusCode) >= 400, 'expected HTTP-style statusCode');
}

function addLocalStateProfile(fixture, id, name) {
  const file = path.join(fixture.dir, 'Local State');
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  json.profile.info_cache[id] = { name };
  fs.writeFileSync(file, JSON.stringify(json), 'utf8');
}

test('detects personal Chrome profiles with names, statuses and safe metadata', async () => {
  const tmp = makeTempDir('hj-cp-detect-');
  const fixture = createChromeFixture([
    { id: 'Default', name: 'Main Person' },
    { id: 'Profile 2', name: 'Work' },
    { id: 'Profile 7', name: 'No Prefs' }
  ]);
  fs.rmSync(path.join(fixture.dir, 'Profile 7', 'Preferences'), { force: true });
  addLocalStateProfile(fixture, 'Profile 9', 'Ghost');
  fs.mkdirSync(path.join(fixture.dir, 'Crashpad'), { recursive: true });
  fs.mkdirSync(path.join(fixture.dir, 'Profile notes'), { recursive: true });
  const restoreEnv = setEnv('CHROME_USER_DATA_DIR', fixture.dir);
  let app;
  try {
    app = createApp(tmp, { autoBackupOnStart: false });
    assert.equal(app.recovery.status, 'ok');
    const listed = await app.operations.invoke('chrome.list', {});
    assert.equal(listed.chromeAvailable, !!findChrome());
    const ids = listed.profiles.map(p => p.id);
    assert.deepEqual(ids, ['Default', 'Profile 2', 'Profile 7', 'Profile 9']);
    const byId = Object.fromEntries(listed.profiles.map(p => [p.id, p]));
    assert.equal(byId.Default.name, 'Main Person');
    assert.equal(byId.Default.status, 'Ready');
    assert.equal(byId['Profile 2'].name, 'Work');
    assert.equal(byId['Profile 2'].status, 'Ready');
    assert.equal(byId['Profile 7'].status, 'Incomplete');
    assert.equal(byId['Profile 9'].status, 'Missing');
    for (const p of listed.profiles) {
      assert.equal(p.kind, 'personal');
      assert.equal(p.owned, false);
      assert.equal(p.canDelete, false);
      assert.equal(p.canRemoveFromList, true);
      assert.equal(p.lastLaunch, null);
    }
    const row = app.db.getDb().prepare("SELECT * FROM chrome_profiles WHERE profile_id='Default'").get();
    assert.equal(row.kind, 'personal');
    assert.equal(row.owned, 0);
    assert.equal(row.hidden, 0);
    assert.ok(app.db.getDb().prepare("SELECT * FROM chrome_profiles WHERE profile_id='Profile 9'").get());
  } finally {
    if (app) app.close();
    restoreEnv();
    removeDir(fixture.dir);
    removeDir(tmp);
  }
});

test('launch validation, missing Chrome handling and input errors are reported honestly', async () => {
  const tmp = makeTempDir('hj-cp-fail-');
  const fixture = createChromeFixture([
    { id: 'Default', name: 'Main Person' },
    { id: 'Profile 2', name: 'Work' }
  ]);
  const restoreEnv = setEnv('CHROME_USER_DATA_DIR', fixture.dir);
  let app;
  const tmpNoChrome = makeTempDir('hj-cp-nochrome-');
  let appNoChrome;
  try {
    app = createApp(tmp, { autoBackupOnStart: false });
    const ops = app.operations;

    await assert.rejects(ops.invoke('chrome.open', {}), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(ops.invoke('chrome.open', { id: '../Default' }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(ops.invoke('chrome.open', { id: 'app-not-a-real-uuid' }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(ops.invoke('chrome.open', { id: 'Profile 404' }), err => { expectAppError(err, 'NOT_FOUND'); return true; });

    const failedLogs = await ops.invoke('reports.launchLogs', { profileId: 'Profile 404' });
    assert.equal(failedLogs.items.length, 1);
    assert.equal(failedLogs.items[0].status, 'Failed');
    assert.match(failedLogs.items[0].error, /not found/i);
    const failedActs = await ops.invoke('reports.activity', { action: 'launch_failed', entityId: 'Profile 404' });
    assert.ok(failedActs.items.length >= 1);

    const badBatch = [
      {},
      { ids: [], mode: 'fast' },
      { ids: ['Default'], mode: 'turbo' },
      { ids: ['Default'], mode: 'slow', delayMs: -1 },
      { ids: ['Default'], mode: 'slow', delayMs: 120001 },
      { ids: ['Default'], mode: 'slow', delayMs: 1.5 },
      { ids: ['Default'], mode: 'slow', delayMs: 'abc' },
      { ids: ['../Default'], mode: 'fast' },
      { ids: Array.from({ length: 101 }, () => 'Default'), mode: 'fast' }
    ];
    for (const payload of badBatch) {
      await assert.rejects(ops.invoke('chrome.openBatch', payload), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    }
    await assert.rejects(ops.invoke('chrome.openBatch', { ids: ['Default', 'Profile 404'], mode: 'fast' }), err => { expectAppError(err, 'NOT_FOUND'); return true; });

    // Owned profile validation
    await assert.rejects(ops.invoke('chrome.create', { name: '' }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(ops.invoke('chrome.create', { name: 'x'.repeat(61) }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(ops.invoke('chrome.create', { name: { bad: true } }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(ops.invoke('chrome.rename', { id: '../Default', name: 'Nope' }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(ops.invoke('chrome.rename', { id: 'app-00000000-0000-0000-0000-000000000000', name: 'Nope' }), err => { expectAppError(err, 'NOT_FOUND'); return true; });
    await assert.rejects(ops.invoke('chrome.delete', { ids: ['Default'] }), err => { expectAppError(err, 'CONFIRMATION_REQUIRED'); return true; });
    await assert.rejects(ops.invoke('chrome.delete', { ids: ['Default'], confirm: 'yes' }), err => { expectAppError(err, 'CONFIRMATION_REQUIRED'); return true; });
    await assert.rejects(ops.invoke('chrome.delete', { ids: ['../Default'], confirm: 'DELETE_PROFILES' }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(ops.invoke('chrome.delete', { ids: ['Profile 404'], confirm: 'DELETE_PROFILES' }), err => { expectAppError(err, 'NOT_FOUND'); return true; });
    await assert.rejects(ops.invoke('chrome.deleteAll', {}), err => { expectAppError(err, 'CONFIRMATION_REQUIRED'); return true; });
    await assert.rejects(ops.invoke('chrome.restore', { ids: ['../x'] }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(ops.invoke('chrome.restore', { ids: ['Profile 999'] }), err => { expectAppError(err, 'NOT_FOUND'); return true; });

    // Personal profiles must still be listed and untouched after all rejected calls
    const still = await ops.invoke('chrome.list', {});
    assert.deepEqual(still.profiles.map(p => p.id), ['Default', 'Profile 2']);

    // Missing Chrome installation is handled cleanly and logged
    appNoChrome = createApp(tmpNoChrome, { autoBackupOnStart: false, chromeLocator: () => null });
    const noList = await appNoChrome.operations.invoke('chrome.list', {});
    assert.equal(noList.chromeAvailable, false);
    await assert.rejects(appNoChrome.operations.invoke('chrome.open', { id: 'Default' }), err => { expectAppError(err, 'CHROME_NOT_FOUND'); assert.equal(err.statusCode, 500); assert.match(err.message, /Chrome was not found/i); return true; });
    const noLogs = await appNoChrome.operations.invoke('reports.launchLogs', { status: 'Failed' });
    assert.equal(noLogs.items.length, 1);
    assert.equal(noLogs.items[0].profileId, 'Default');
    assert.match(noLogs.items[0].error, /Chrome was not found/i);
    const last = (await appNoChrome.operations.invoke('chrome.list', {})).profiles.find(p => p.id === 'Default');
    assert.equal(last.lastLaunch.status, 'Failed');
    assert.match(last.lastLaunch.error, /Chrome was not found/i);
  } finally {
    if (app) app.close();
    if (appNoChrome) appNoChrome.close();
    restoreEnv();
    removeDir(fixture.dir);
    removeDir(tmp);
    removeDir(tmpNoChrome);
  }
});

test('real Chrome launches work for individual, fast and slow opens with launch logs', async () => {
  const tmp = makeTempDir('hj-cp-launch-');
  const fixture = createChromeFixture([
    { id: 'Default', name: 'Main Person' },
    { id: 'Profile 2', name: 'Work' }
  ]);
  const restoreDir = setEnv('CHROME_USER_DATA_DIR', fixture.dir);
  const restoreArgs = setEnv('HJ_CHROME_EXTRA_ARGS', HEADLESS_ARGS);
  let app;
  try {
    const chromePath = findChrome();
    assert.ok(chromePath, 'Google Chrome must be installed for real launch tests');
    app = createApp(tmp, { autoBackupOnStart: false });
    const ops = app.operations;
    const owned = (await ops.invoke('chrome.create', { name: 'Launch Owned' })).profile;
    assert.ok(owned.id.startsWith('app-'));

    const single = await ops.invoke('chrome.open', { id: 'Default' });
    assert.equal(single.id, 'Default');
    assert.equal(single.kind, 'personal');
    assert.equal(single.owned, false);
    assert.ok(Number.isInteger(single.pid) && single.pid > 0);

    const afterSingle = await ops.invoke('chrome.list', {});
    const defProfile = afterSingle.profiles.find(p => p.id === 'Default');
    assert.equal(defProfile.lastLaunch.status, 'Launched');
    assert.ok(defProfile.lastLaunch.at);
    const singleLogs = await ops.invoke('reports.launchLogs', { profileId: 'Default' });
    assert.equal(singleLogs.items.length, 1);
    assert.equal(singleLogs.items[0].mode, 'single');
    assert.equal(singleLogs.items[0].status, 'Launched');
    assert.ok(Number(singleLogs.items[0].pid) > 0);
    assert.equal(singleLogs.items[0].kind, 'personal');

    const fastStart = Date.now();
    const fast = await ops.invoke('chrome.openBatch', { ids: ['Default', 'Profile 2', owned.id], mode: 'fast' });
    const fastElapsed = Date.now() - fastStart;
    assert.equal(fast.mode, 'fast');
    assert.equal(fast.delayMs, 0);
    assert.equal(fast.total, 3);
    assert.equal(fast.succeeded, 3);
    assert.equal(fast.failed, 0);
    assert.deepEqual(fast.results.map(r => r.id), ['Default', 'Profile 2', owned.id]);
    assert.ok(fast.results.every(r => r.ok && Number(r.pid) > 0));
    assert.equal(fast.results[2].kind, 'app');
    assert.equal(fast.results[2].owned, true);
    assert.ok(fastElapsed < 5000, 'fast open should not wait between launches');

    const slowStart = Date.now();
    const slow = await ops.invoke('chrome.openBatch', { ids: ['Default', 'Profile 2'], mode: 'slow', delayMs: 600 });
    const slowElapsed = Date.now() - slowStart;
    assert.equal(slow.mode, 'slow');
    assert.equal(slow.delayMs, 600);
    assert.equal(slow.total, 2);
    assert.equal(slow.succeeded, 2);
    assert.equal(slow.failed, 0);
    assert.ok(slowElapsed >= 580, 'slow open should wait the configured delay between launches (elapsed ' + slowElapsed + 'ms)');

    const slowLogs = await ops.invoke('reports.launchLogs', { mode: 'slow' });
    assert.equal(slowLogs.items.length, 2);
    assert.ok(slowLogs.items.every(l => l.status === 'Launched' && Number(l.delayMs) === 600 && Number(l.durationMs) >= 0));
    const batchActs = await ops.invoke('reports.activity', { action: 'launch_batch' });
    assert.equal(batchActs.items.length, 2);
    const modes = batchActs.items.map(a => a.details.mode).sort();
    assert.deepEqual(modes, ['fast', 'slow']);

    const ownedLogs = await ops.invoke('reports.launchLogs', { kind: 'app' });
    assert.equal(ownedLogs.items.length, 1);
    assert.equal(ownedLogs.items[0].profileId, owned.id);
  } finally {
    await killChromeUsingDir(fixture.dir);
    if (app) {
      try { await killChromeUsingDir(path.join(app.dataDir, 'chrome-profiles')); } catch (e) {}
      app.close();
    }
    restoreArgs();
    restoreDir();
    removeDir(fixture.dir);
    removeDir(tmp);
  }
});

test('owned profile lifecycle and personal profile safety on delete and restore', async () => {
  const tmp = makeTempDir('hj-cp-safety-');
  const fixture = createChromeFixture([
    { id: 'Default', name: 'Main Person' },
    { id: 'Profile 2', name: 'Work' }
  ]);
  const restoreEnv = setEnv('CHROME_USER_DATA_DIR', fixture.dir);
  const beforeTree = snapshotTree(fixture.dir);
  const restoreDirBefore = fs.readFileSync(path.join(fixture.dir, 'Local State'));
  let app;
  try {
    app = createApp(tmp, { autoBackupOnStart: false });
    const ops = app.operations;
    const ownedRoot = path.join(app.dataDir, 'chrome-profiles');

    const createdA = (await ops.invoke('chrome.create', { name: 'Sales Bot' })).profile;
    assert.match(createdA.id, /^app-[0-9a-f-]{36}$/);
    assert.equal(createdA.name, 'Sales Bot');
    assert.equal(createdA.kind, 'app');
    assert.equal(createdA.owned, true);
    assert.equal(createdA.canDelete, true);
    assert.equal(createdA.canRemoveFromList, false);
    assert.equal(createdA.status, 'Ready');
    const ownedDir = path.join(ownedRoot, createdA.id);
    assert.ok(fs.existsSync(path.join(ownedDir, '.hjbot-owned.json')));
    await assert.rejects(ops.invoke('chrome.create', { name: 'sales bot' }), err => { expectAppError(err, 'PROFILE_NAME_EXISTS'); return true; });
    const createdB = (await ops.invoke('chrome.create', { name: 'Support Bot' })).profile;
    await assert.rejects(ops.invoke('chrome.rename', { id: createdB.id, name: 'SALES BOT' }), err => { expectAppError(err, 'PROFILE_NAME_EXISTS'); return true; });
    const renamed = (await ops.invoke('chrome.rename', { id: createdB.id, name: 'Support Desk' })).profile;
    assert.equal(renamed.name, 'Support Desk');
    assert.equal(renamed.id, createdB.id);

    // Remove a personal profile from the app list only
    const removed = await ops.invoke('chrome.delete', { ids: ['Default'], confirm: 'DELETE_PROFILES' });
    assert.deepEqual(removed.summary, { total: 1, deletedOwned: 0, removedPersonal: 1, failed: 0 });
    assert.equal(removed.results[0].action, 'removed-from-list');
    assert.equal(removed.results[0].permanent, false);
    assert.match(removed.results[0].message, /not touched/i);
    assert.deepEqual(snapshotTree(fixture.dir), beforeTree, 'personal Chrome profile files must remain byte-identical');
    assert.ok(fs.readFileSync(path.join(fixture.dir, 'Local State')).equals(restoreDirBefore), 'Local State must not be modified');
    assert.equal(app.db.getDb().prepare("SELECT hidden FROM chrome_profiles WHERE profile_id='Default'").get().hidden, 1);
    let listed = await ops.invoke('chrome.list', {});
    assert.deepEqual(listed.profiles.map(p => p.id), ['Profile 2', createdA.id, createdB.id]);
    await assert.rejects(ops.invoke('chrome.open', { id: 'Default' }), err => { expectAppError(err, 'NOT_FOUND'); assert.match(err.message, /removed from the app list/i); return true; });

    // Restore the personal profile to the app list
    const restored = await ops.invoke('chrome.restore', { ids: ['Default'] });
    assert.deepEqual(restored.restored, ['Default']);
    listed = await ops.invoke('chrome.list', {});
    assert.deepEqual(listed.profiles.map(p => p.id), ['Default', 'Profile 2', createdA.id, createdB.id]);
    assert.equal(app.db.getDb().prepare("SELECT hidden FROM chrome_profiles WHERE profile_id='Default'").get().hidden, 0);

    // Mixed delete: application-owned is permanently removed, personal is only hidden
    const mixed = await ops.invoke('chrome.delete', { ids: [createdA.id, 'Profile 2'], confirm: 'DELETE_PROFILES' });
    assert.deepEqual(mixed.summary, { total: 2, deletedOwned: 1, removedPersonal: 1, failed: 0 });
    assert.equal(fs.existsSync(ownedDir), false, 'application-owned profile folder should be deleted');
    assert.equal(app.db.getDb().prepare('SELECT * FROM chrome_profiles WHERE profile_id=?').get(createdA.id), undefined);
    assert.ok(fs.existsSync(path.join(fixture.dir, 'Profile 2')), 'personal profile folder must still exist');
    assert.deepEqual(snapshotTree(fixture.dir), beforeTree, 'personal Chrome profile files must remain byte-identical after mixed delete');
    const mixedActs = await ops.invoke('reports.activity', { category: 'chrome_profile', limit: 100 });
    const actions = mixedActs.items.map(a => a.action);
    for (const expected of ['create_owned_profile', 'rename_owned_profile', 'remove_personal_from_list', 'restore_personal_profile', 'delete_owned_profile']) {
      assert.ok(actions.includes(expected), 'missing chrome profile activity ' + expected);
    }

    // ALL DELETE processes every visible profile: owned folders deleted, personal only hidden
    const all = await ops.invoke('chrome.deleteAll', { confirm: 'DELETE_PROFILES' });
    assert.equal(all.summary.total, 2);
    assert.equal(all.summary.failed, 0);
    assert.ok(all.summary.removedPersonal >= 1);
    assert.ok(all.summary.deletedOwned >= 1);
    assert.equal(fs.existsSync(path.join(ownedRoot, createdB.id)), false);
    assert.deepEqual((await ops.invoke('chrome.list', {})).profiles, []);
    assert.deepEqual(snapshotTree(fixture.dir), beforeTree, 'ALL DELETE must never modify personal Chrome profile files');
    await assert.rejects(ops.invoke('chrome.deleteAll', { confirm: 'DELETE_PROFILES' }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    const allRestored = await ops.invoke('chrome.restore', {});
    assert.deepEqual(allRestored.restored.slice().sort(), ['Default', 'Profile 2']);
    assert.deepEqual((await ops.invoke('chrome.list', {})).profiles.map(p => p.id), ['Default', 'Profile 2']);

    // Owned folder missing on disk is reported as Missing
    const createdC = (await ops.invoke('chrome.create', { name: 'Disposable' })).profile;
    fs.rmSync(path.join(ownedRoot, createdC.id), { recursive: true, force: true });
    const afterMissing = (await ops.invoke('chrome.list', {})).profiles.find(p => p.id === createdC.id);
    assert.equal(afterMissing.status, 'Missing');
    const cleanup = await ops.invoke('chrome.delete', { ids: [createdC.id], confirm: 'DELETE_PROFILES' });
    assert.equal(cleanup.summary.failed, 0);
    assert.equal(cleanup.results[0].ok, true);
  } finally {
    if (app) app.close();
    restoreEnv();
    removeDir(fixture.dir);
    removeDir(tmp);
  }
});

test('application-owned profile that is open in Chrome is not deleted until closed', async () => {
  const tmp = makeTempDir('hj-cp-busy-');
  const fixture = createChromeFixture([{ id: 'Default', name: 'Main Person' }]);
  const restoreDir = setEnv('CHROME_USER_DATA_DIR', fixture.dir);
  const restoreArgs = setEnv('HJ_CHROME_EXTRA_ARGS', HEADLESS_ARGS);
  let app;
  let ownedRoot = null;
  try {
    assert.ok(findChrome(), 'Google Chrome must be installed for real launch tests');
    app = createApp(tmp, { autoBackupOnStart: false });
    ownedRoot = path.join(app.dataDir, 'chrome-profiles');
    const ops = app.operations;
    const owned = (await ops.invoke('chrome.create', { name: 'Busy Bot' })).profile;
    const launched = await ops.invoke('chrome.open', { id: owned.id });
    assert.equal(launched.kind, 'app');
    assert.ok(launched.pid > 0);
    await wait(1200);

    const blocked = await ops.invoke('chrome.delete', { ids: [owned.id], confirm: 'DELETE_PROFILES' });
    assert.equal(blocked.summary.deletedOwned, 0);
    assert.equal(blocked.summary.failed, 1);
    assert.equal(blocked.results[0].ok, false);
    assert.match(blocked.results[0].error, /open in Chrome/i);
    assert.ok(fs.existsSync(path.join(ownedRoot, owned.id)), 'profile folder must remain while Chrome is using it');
    assert.ok(app.db.getDb().prepare('SELECT * FROM chrome_profiles WHERE profile_id=?').get(owned.id));

    await killChromeUsingDir(ownedRoot);
    await wait(400);
    const deleted = await ops.invoke('chrome.delete', { ids: [owned.id], confirm: 'DELETE_PROFILES' });
    assert.equal(deleted.summary.deletedOwned, 1);
    assert.equal(deleted.summary.failed, 0);
    assert.equal(fs.existsSync(path.join(ownedRoot, owned.id)), false);
  } finally {
    if (ownedRoot) { try { await killChromeUsingDir(ownedRoot); } catch (e) {} }
    if (app) app.close();
    restoreArgs();
    restoreDir();
    removeDir(fixture.dir);
    removeDir(tmp);
  }
});

run();
