'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const {
  makeRunner, makeTempDir, removeDir, createApp, setEnv, createChromeFixture,
  createServiceInput, parseCsv
} = require('./helpers');

const { test, run } = makeRunner('Reports');

function expectAppError(err, code) {
  assert.ok(err, 'expected an error');
  if (code) assert.equal(err.code, code, 'error code: ' + err.code + ' (' + err.message + ')');
  assert.ok(Number(err.statusCode) >= 400, 'expected HTTP-style statusCode');
}

test('activity logs record real operations and support filters, search, paging and date bounds', async () => {
  const tmp = makeTempDir('hj-rep-act-');
  let app;
  try {
    app = createApp(tmp, { autoBackupOnStart: false });
    const ops = app.operations;
    await ops.invoke('settings.set', { key: 'application.name', value: 'Report Bot' });
    await ops.invoke('services.save', { record: createServiceInput({ id: 'svc_report_1', title: 'Report Drill' }) });
    const err1 = await ops.invoke('errors.report', {
      source: 'frontend',
      action: 'ui_crash',
      message: 'Boom =SUM(A1) happened',
      stack: 'Error: boom\n    at render (index.html:1:1)',
      details: { password: 'hunter2', note: 'keep', nested: { cookie: 'session=abc', ok: true } }
    });
    assert.ok(Number.isInteger(err1.id) && err1.id > 0);
    const err2 = await ops.invoke('errors.report', { source: 'worker', action: 'job_fail', message: 'Worker died' });
    assert.ok(Number.isInteger(err2.id) && err2.id > 0);
    await ops.invoke('services.delete', { id: 'svc_report_1' });

    const all = await ops.invoke('reports.activity', {});
    assert.equal(all.limit, 100);
    assert.equal(all.offset, 0);
    assert.ok(all.total >= 6, 'expected startup + settings + service + error rows, got ' + all.total);
    assert.equal(all.items.length, all.total);
    assert.ok(all.items.every(i => typeof i.createdAt === 'string' && !Number.isNaN(Date.parse(i.createdAt))));
    assert.ok(all.items.every(i => i.id > 0));

    const serviceRows = await ops.invoke('reports.activity', { category: 'service' });
    assert.deepEqual(serviceRows.items.map(i => i.action).sort(), ['create_service', 'delete_service']);
    const settingsRows = await ops.invoke('reports.activity', { category: 'settings' });
    assert.ok(settingsRows.items.some(i => i.action === 'update_setting' && i.entityId === 'application.name'));
    assert.ok(settingsRows.items.every(i => i.category === 'settings'));

    const createOnly = await ops.invoke('reports.activity', { action: 'create_service', entityId: 'svc_report_1' });
    assert.equal(createOnly.total, 1);
    assert.equal(createOnly.items[0].details.imageCount, 0);
    assert.equal(createOnly.items[0].details.status, 'service');

    const errorLevel = await ops.invoke('reports.activity', { level: 'error' });
    assert.ok(errorLevel.items.length >= 2);
    assert.ok(errorLevel.items.every(i => i.level === 'error'));
    assert.ok(errorLevel.items.some(i => i.action === 'ui_crash' && i.category === 'error' && i.message.includes('[frontend] Boom')));
    assert.ok(errorLevel.items.some(i => i.action === 'job_fail' && i.message.includes('[worker] Worker died')));

    const found = await ops.invoke('reports.activity', { search: 'Boom' });
    assert.ok(found.items.length >= 1);
    assert.ok(found.items.every(i => i.message.includes('Boom') || JSON.stringify(i.details || {}).includes('Boom')));
    assert.equal((await ops.invoke('reports.activity', { q: 'no-such-log-entry-xyz' })).total, 0);
    const wildcard = await ops.invoke('reports.activity', { search: '%' });
    assert.ok(wildcard.items.every(i => i.message.includes('%') || JSON.stringify(i.details || {}).includes('%')));

    const page1 = await ops.invoke('reports.activity', { limit: 2, offset: 0 });
    const page2 = await ops.invoke('reports.activity', { limit: 2, offset: 2 });
    assert.equal(page1.items.length, 2);
    assert.equal(page2.items.length, 2);
    assert.equal(page1.total, all.total);
    assert.notDeepEqual(page1.items.map(i => i.id), page2.items.map(i => i.id));

    const today = new Date().toISOString().slice(0, 10);
    assert.ok((await ops.invoke('reports.activity', { from: today, to: today })).total >= 6);
    assert.equal((await ops.invoke('reports.activity', { from: '2999-01-01' })).total, 0);
    assert.equal((await ops.invoke('reports.activity', { to: '2000-01-01' })).total, 0);

    for (const bad of [
      { level: 'fatal' },
      { from: 'not-a-date' },
      { to: '2026-13-45' },
      { from: 12345 },
      { limit: 0 },
      { limit: 1001 },
      { offset: -1 },
      { category: { bad: true } }
    ]) {
      await assert.rejects(ops.invoke('reports.activity', bad), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    }

    const errs = await ops.invoke('reports.errors', { source: 'frontend' });
    assert.equal(errs.total, 1);
    const report = errs.items[0];
    assert.equal(report.action, 'ui_crash');
    assert.equal(report.stack, 'Error: boom\n    at render (index.html:1:1)');
    assert.deepEqual(report.details, { password: '[REDACTED]', note: 'keep', nested: { cookie: '[REDACTED]', ok: true } });
    assert.equal(report.resolved, false);
    assert.equal(report.resolvedAt, null);
    assert.equal(report.message, 'Boom =SUM(A1) happened');

    // Error details are not stored raw anywhere in activity rows or on disk
    const rawActivity = JSON.stringify(app.db.getDb().prepare('SELECT * FROM activity_logs').all());
    assert.ok(!rawActivity.includes('hunter2'));
    assert.ok(!rawActivity.includes('session=abc'));
  } finally {
    if (app) app.close();
    removeDir(tmp);
  }
});

test('profile launch logs, error report resolution and filters work through real operations', async () => {
  const tmp = makeTempDir('hj-rep-launch-');
  const tmp2 = makeTempDir('hj-rep-nochrome-');
  const fixture = createChromeFixture([{ id: 'Default', name: 'Main Person' }]);
  const restoreEnv = setEnv('CHROME_USER_DATA_DIR', fixture.dir);
  let app;
  let appNoChrome;
  try {
    app = createApp(tmp, { autoBackupOnStart: false });
    await assert.rejects(app.operations.invoke('chrome.open', { id: 'Profile 404' }), err => { expectAppError(err, 'NOT_FOUND'); return true; });

    appNoChrome = createApp(tmp2, { autoBackupOnStart: false, chromeLocator: () => null });
    await assert.rejects(appNoChrome.operations.invoke('chrome.open', { id: 'Default' }), err => { expectAppError(err, 'CHROME_NOT_FOUND'); return true; });
    const batch = await appNoChrome.operations.invoke('chrome.openBatch', { ids: ['Default'], mode: 'fast' });
    assert.equal(batch.failed, 1);
    assert.equal(batch.succeeded, 0);
    assert.equal(batch.results[0].ok, false);
    assert.match(batch.results[0].error, /Chrome was not found/i);

    const allLogs = await appNoChrome.operations.invoke('reports.launchLogs', {});
    assert.equal(allLogs.total, 2);
    assert.ok(allLogs.items.every(l => l.status === 'Failed' && l.kind === 'personal' && l.profileId === 'Default'));
    const singleMode = await appNoChrome.operations.invoke('reports.launchLogs', { mode: 'single' });
    assert.equal(singleMode.total, 1);
    assert.equal(singleMode.items[0].mode, 'single');
    const fastMode = await appNoChrome.operations.invoke('reports.launchLogs', { mode: 'fast' });
    assert.equal(fastMode.total, 1);
    assert.equal(fastMode.items[0].mode, 'fast');
    const searched = await appNoChrome.operations.invoke('reports.launchLogs', { search: 'Chrome was not found' });
    assert.equal(searched.total, 2);
    const byName = await appNoChrome.operations.invoke('reports.launchLogs', { search: 'Main Person' });
    assert.equal(byName.total, 2);
    assert.equal((await appNoChrome.operations.invoke('reports.launchLogs', { profileId: 'Profile 404' })).total, 0);
    assert.equal((await appNoChrome.operations.invoke('reports.launchLogs', { kind: 'app' })).total, 0);
    const page = await appNoChrome.operations.invoke('reports.launchLogs', { limit: 1, offset: 1 });
    assert.equal(page.items.length, 1);
    assert.equal(page.total, 2);
    for (const bad of [{ status: 'Ok' }, { mode: 'turbo' }, { kind: 'other' }, { limit: 0 }, { offset: -1 }, { from: 'bad-date' }]) {
      await assert.rejects(appNoChrome.operations.invoke('reports.launchLogs', bad), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    }
    const acts = await appNoChrome.operations.invoke('reports.activity', { action: 'launch_failed' });
    assert.equal(acts.total, 2);
    assert.ok(acts.items.some(i => i.details.mode === 'single'));
    assert.ok(acts.items.some(i => i.details.mode === 'fast'));

    // Error report lifecycle on the first app
    const ops = app.operations;
    const created = await ops.invoke('errors.report', { source: 'test', action: 'resolve_me', message: 'Resolve this =SUM(A1)' });
    const other = await ops.invoke('errors.report', { source: 'other', message: 'Leave this open' });
    let listed = await ops.invoke('reports.errors', { source: 'test' });
    assert.equal(listed.total, 1);
    assert.equal(listed.items[0].id, created.id);
    assert.equal(listed.items[0].resolved, false);
    assert.equal((await ops.invoke('reports.errors', { resolved: 'false' })).total, 2);
    assert.equal((await ops.invoke('reports.errors', { resolved: true })).total, 0);
    assert.equal((await ops.invoke('reports.errors', { search: '=SUM(A1)' })).total, 1);

    const resolved = await ops.invoke('reports.resolveError', { id: created.id });
    assert.equal(resolved.error.resolved, true);
    assert.ok(resolved.error.resolvedAt && !Number.isNaN(Date.parse(resolved.error.resolvedAt)));
    assert.equal((await ops.invoke('reports.errors', { resolved: true })).total, 1);
    assert.equal((await ops.invoke('reports.errors', { resolved: 'false' })).total, 1);
    const resolveActs = await ops.invoke('reports.activity', { action: 'resolve_error', entityId: String(created.id) });
    assert.equal(resolveActs.total, 1);

    const reopened = await ops.invoke('reports.resolveError', { id: created.id, resolved: false });
    assert.equal(reopened.error.resolved, false);
    assert.equal(reopened.error.resolvedAt, null);
    const reopenActs = await ops.invoke('reports.activity', { action: 'reopen_error', entityId: String(created.id) });
    assert.equal(reopenActs.total, 1);
    assert.equal((await ops.invoke('reports.errors', { source: 'other' })).items[0].id, other.id);

    await assert.rejects(ops.invoke('reports.resolveError', { id: 999999 }), err => { expectAppError(err, 'NOT_FOUND'); return true; });
    for (const bad of [{ id: 'abc' }, { id: 0 }, { id: 1, resolved: 'maybe' }, { id: 1, resolved: {} }]) {
      await assert.rejects(ops.invoke('reports.resolveError', bad), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    }
    for (const bad of [{ resolved: 'maybe' }, { limit: 0 }, { offset: -2 }, { from: 'nope' }]) {
      await assert.rejects(ops.invoke('reports.errors', bad), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    }
  } finally {
    if (app) app.close();
    if (appNoChrome) appNoChrome.close();
    restoreEnv();
    removeDir(fixture.dir);
    removeDir(tmp);
    removeDir(tmp2);
  }
});

test('CSV export writes safe, filtered, timestamped reports for all report types', async () => {
  const tmp = makeTempDir('hj-rep-csv-');
  const fixture = createChromeFixture([{ id: 'Default', name: 'Main Person' }]);
  const restoreEnv = setEnv('CHROME_USER_DATA_DIR', fixture.dir);
  let app;
  try {
    app = createApp(tmp, { autoBackupOnStart: false });
    const ops = app.operations;
    const exportsDir = path.join(app.dataDir, 'exports');
    await ops.invoke('services.save', { record: createServiceInput({ id: 'svc_csv_1', title: '=CMD|calc, "Cordless" Drill' }) });
    const err = await ops.invoke('errors.report', {
      source: 'qa',
      action: 'formula_check',
      message: '=HYPERLINK("http://example.com/x"), "quoted" second line',
      details: { token: 'super-secret-token', number: 42 }
    });
    await assert.rejects(ops.invoke('chrome.open', { id: 'Profile 404' }), e => { expectAppError(e, 'NOT_FOUND'); return true; });

    for (const bad of [{}, { type: 'nope' }, { type: { bad: true } }, { type: 'activity', limit: 0 }, { type: 'errors', from: 'bad' }]) {
      await assert.rejects(ops.invoke('reports.exportCsv', bad), e => { expectAppError(e, 'VALIDATION_ERROR'); return true; });
    }
    assert.deepEqual(fs.readdirSync(exportsDir), []);

    const activity = await ops.invoke('reports.exportCsv', { type: 'activity' });
    assert.equal(activity.type, 'activity');
    assert.match(activity.fileName, /^hjbot-activity-[0-9A-Za-z-]+\.csv$/);
    assert.equal(activity.relativePath, 'exports/' + activity.fileName);
    assert.ok(activity.rowCount >= 4);
    assert.equal(activity.totalMatches, activity.rowCount);
    assert.ok(activity.sizeBytes > 0);
    assert.ok(!Number.isNaN(Date.parse(activity.createdAt)));
    const activityFile = path.join(exportsDir, activity.fileName);
    assert.ok(fs.existsSync(activityFile));
    const activityText = fs.readFileSync(activityFile, 'utf8');
    assert.ok(activityText.startsWith('\uFEFF'), 'CSV should contain a UTF-8 BOM');
    assert.ok(activityText.includes('\r\n'));
    const activityRows = parseCsv(activityText);
    assert.deepEqual(activityRows[0], ['ID', 'Timestamp', 'Level', 'Category', 'Action', 'Entity Type', 'Entity ID', 'Message', 'Duration (ms)', 'Details']);
    assert.equal(activityRows.length - 1, activity.rowCount);
    const serviceRow = activityRows.find(r => r[4] === 'create_service');
    assert.ok(serviceRow);
    assert.ok(serviceRow[7].includes('=CMD|calc, "Cordless" Drill'));
    assert.equal(serviceRow[8], '');

    const filteredExport = await ops.invoke('reports.exportCsv', { type: 'activity', category: 'service' });
    assert.notEqual(filteredExport.fileName, activity.fileName);
    const filteredRows = parseCsv(fs.readFileSync(path.join(exportsDir, filteredExport.fileName), 'utf8'));
    assert.equal(filteredRows.length - 1, filteredExport.rowCount);
    assert.ok(filteredRows.slice(1).every(r => r[3] === 'service'));

    const serviceOps = await ops.invoke('reports.exportCsv', { type: 'service-operations' });
    assert.equal(serviceOps.type, 'service_operations');
    assert.match(serviceOps.fileName, /^hjbot-service_operations-[0-9A-Za-z-]+\.csv$/);
    assert.equal(serviceOps.rowCount, 1);
    const serviceRows = parseCsv(fs.readFileSync(path.join(exportsDir, serviceOps.fileName), 'utf8'));
    assert.equal(serviceRows[1][3], 'service');
    assert.equal(serviceRows[1][4], 'create_service');

    const launches = await ops.invoke('reports.exportCsv', { type: 'profile_launches' });
    assert.equal(launches.type, 'profile_launches');
    assert.equal(launches.rowCount, 1);
    const launchRows = parseCsv(fs.readFileSync(path.join(exportsDir, launches.fileName), 'utf8'));
    assert.deepEqual(launchRows[0], ['ID', 'Timestamp', 'Profile ID', 'Profile Name', 'Kind', 'Mode', 'Status', 'PID', 'Delay (ms)', 'Duration (ms)', 'Error']);
    assert.equal(launchRows[1][2], 'Profile 404');
    assert.equal(launchRows[1][6], 'Failed');
    assert.match(launchRows[1][10], /not found/i);

    const errors = await ops.invoke('reports.exportCsv', { type: 'errors' });
    assert.equal(errors.type, 'errors');
    assert.equal(errors.rowCount, 1);
    const errorsText = fs.readFileSync(path.join(exportsDir, errors.fileName), 'utf8');
    assert.ok(!errorsText.includes('super-secret-token'), 'sensitive details must stay redacted in CSV exports');
    const errorRows = parseCsv(errorsText);
    assert.deepEqual(errorRows[0], ['ID', 'Timestamp', 'Source', 'Action', 'Entity Type', 'Entity ID', 'Message', 'Stack', 'Resolved', 'Resolved At', 'Details']);
    assert.equal(errorRows.length, 2);
    const row = errorRows[1];
    assert.equal(row[0], String(err.id));
    assert.equal(row[2], 'qa');
    assert.equal(row[3], 'formula_check');
    assert.equal(row[6], '\'=HYPERLINK("http://example.com/x"), "quoted" second line', 'formula-like cells must be neutralised and quotes preserved');
    assert.equal(row[8], 'No');
    assert.equal(row[9], '');
    assert.ok(row[10].includes('[REDACTED]'));
    assert.ok(!row[10].includes('super-secret-token'));

    const exportActs = await ops.invoke('reports.activity', { action: 'export_csv' });
    assert.equal(exportActs.total, 5);
    assert.ok(exportActs.items.every(i => i.category === 'report' && i.details.type));
    const files = fs.readdirSync(exportsDir).sort();
    assert.deepEqual(files, [
      activity.fileName, filteredExport.fileName, launches.fileName, serviceOps.fileName, errors.fileName
    ].sort());
  } finally {
    if (app) app.close();
    restoreEnv();
    removeDir(fixture.dir);
    removeDir(tmp);
  }
});

run();
