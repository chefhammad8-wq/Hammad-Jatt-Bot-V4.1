'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const assert = require('node:assert/strict');
const {
  makeRunner, makeTempDir, removeDir, createApp, setEnv, createChromeFixture,
  createServiceInput, parseCsv, PNG_1X1, ROOT, execFileAsync, wait
} = require('./helpers');
const { createHttpServer } = require('../backend/server');

const { test, run } = makeRunner('HTTP API');

function startServer(app) {
  return new Promise((resolve, reject) => {
    const server = createHttpServer(app, { projectRoot: ROOT });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port });
    });
  });
}

function closeServer(server) {
  return new Promise(resolve => {
    if (!server) return resolve();
    server.close(() => resolve());
  });
}

function request(port, method, urlPath, options = {}) {
  return new Promise((resolve, reject) => {
    const headers = Object.assign({}, options.headers || {});
    let body = options.body;
    if (options.json !== undefined) {
      body = JSON.stringify(options.json);
      const hasType = Object.keys(headers).some(k => k.toLowerCase() === 'content-type');
      if (!hasType) headers['Content-Type'] = 'application/json';
    }
    if (body !== undefined && body !== null) {
      body = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
      const hasLength = Object.keys(headers).some(k => k.toLowerCase() === 'content-length');
      if (!hasLength) headers['Content-Length'] = body.length;
    }
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, method, headers }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        const text = buf.toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (err) {}
        resolve({ status: res.statusCode, headers: res.headers, text, json, buf });
      });
    });
    req.setTimeout(15000, () => req.destroy(new Error('HTTP request timed out')));
    req.on('error', reject);
    if (body !== undefined && body !== null) req.write(body);
    req.end();
  });
}

function assertJsonError(res, status, code) {
  assert.equal(res.status, status, 'status (body: ' + res.text.slice(0, 200) + ')');
  assert.ok(res.json, 'expected JSON error body');
  assert.equal(res.json.ok, false);
  assert.equal(res.json.code, code);
  assert.ok(typeof res.json.error === 'string' && res.json.error.length > 0);
}

test('serves the existing dashboard and enforces host, origin, method and routing rules', async () => {
  const tmp = makeTempDir('hj-api-static-');
  const fixture = createChromeFixture([{ id: 'Default', name: 'Main Person' }]);
  const restoreEnv = setEnv('CHROME_USER_DATA_DIR', fixture.dir);
  let app;
  let server;
  try {
    app = createApp(tmp, { autoBackupOnStart: false, chromeLocator: () => null });
    const started = await startServer(app);
    server = started.server;
    const port = started.port;

    const index = await request(port, 'GET', '/');
    assert.equal(index.status, 200);
    assert.match(index.headers['content-type'], /^text\/html/);
    assert.equal(index.headers['x-content-type-options'], 'nosniff');
    assert.equal(index.headers['x-frame-options'], 'DENY');
    assert.equal(index.headers['referrer-policy'], 'no-referrer');
    assert.equal(index.headers['cross-origin-resource-policy'], 'same-origin');
    assert.equal(index.headers['cache-control'], 'no-store');
    assert.ok(index.text.includes('Hammad Jutt Bot'));
    assert.ok(index.text.includes('Cookies Management'));
    assert.equal(Number(index.headers['content-length']), fs.statSync(path.join(ROOT, 'index.html')).size);
    const index2 = await request(port, 'GET', '/index.html');
    assert.equal(index2.status, 200);
    assert.equal(index2.text, index.text);

    const taskPage = await request(port, 'GET', '/task-window.html');
    assert.equal(taskPage.status, 200);
    assert.match(taskPage.headers['content-type'], /^text\/html/);
    assert.ok(taskPage.text.includes('<title>Task in Progress</title>'));
    assert.ok(taskPage.text.includes('id="twHeading">Task in Progress</h1>'));
    assert.ok(taskPage.text.includes('<section class="task-container" id="twTaskContainer" aria-live="polite"></section>'));
    assert.ok(taskPage.text.includes('hjTask'));
    assert.equal(taskPage.headers['x-frame-options'], 'DENY');
    assert.equal(Number(taskPage.headers['content-length']), fs.statSync(path.join(ROOT, 'task-window.html')).size);

    const favicon = await request(port, 'GET', '/favicon.ico');
    assert.equal(favicon.status, 204);

    const health = await request(port, 'GET', '/api/health');
    assert.equal(health.status, 200);
    assert.deepEqual(health.json, { ok: true, status: 'ready', version: '4.1.0', database: 'ok' });
    assert.equal(health.headers['x-content-type-options'], 'nosniff');
    const taskStatusHttp = await request(port, 'GET', '/api/task/window/status');
    assertJsonError(taskStatusHttp, 409, 'DESKTOP_REQUIRED');
    const browserStatusHttp = await request(port, 'GET', '/api/browser/status');
    assertJsonError(browserStatusHttp, 409, 'DESKTOP_REQUIRED');
    const workflowStatusHttp = await request(port, 'GET', '/api/workflow/status');
    assert.equal(workflowStatusHttp.status, 200);
    assert.equal(workflowStatusHttp.json.workflow.active, false);
    assert.equal(workflowStatusHttp.json.workflow.status, 'idle');
    assert.equal(workflowStatusHttp.json.workflow.taskName, 'Browser-Connected Listing Workflow');
    const workflowStartHttp = await request(port, 'POST', '/api/workflow/start', {});
    assertJsonError(workflowStartHttp, 409, 'DESKTOP_REQUIRED');
    const connPage = await request(port, 'GET', '/connection-window.html');
    assert.equal(connPage.status, 200);
    assert.match(connPage.headers['content-type'], /^text\/html/);
    assert.match(connPage.text, /<title>Account Connection<\/title>/);
    assert.match(connPage.text, /id="cwImportCookies"/);
    assert.match(connPage.text, /window\.hjConnection/);
    assert.ok(!/require\s*\(/.test(connPage.text), 'connection window page must not call Node require');
    const connOpenHttp = await request(port, 'POST', '/api/connection/window/open', {});
    assertJsonError(connOpenHttp, 409, 'DESKTOP_REQUIRED');
    const connStatusHttp = await request(port, 'GET', '/api/connection/window/status');
    assertJsonError(connStatusHttp, 409, 'DESKTOP_REQUIRED');
    const startFromServiceHttp = await request(port, 'POST', '/api/workflow/start-from-service', {});
    assertJsonError(startFromServiceHttp, 400, 'VALIDATION_ERROR');
    const workflowPauseHttp = await request(port, 'POST', '/api/workflow/pause', {});
    assertJsonError(workflowPauseHttp, 409, 'WORKFLOW_NOT_RUNNING');
    assert.match(health.headers['content-type'], /^application\/json/);

    const info = await request(port, 'GET', '/api/app/info');
    assert.equal(info.status, 200);
    assert.deepEqual(info.json, {
      ok: true,
      info: { name: 'Hammad Jatt Bot V4.1', version: '4.1.0', backend: 'node', database: 'sqlite', electron: false }
    });

    // Host header must be loopback only
    assertJsonError(await request(port, 'GET', '/api/health', { headers: { Host: 'evil.example:47821' } }), 403, 'FORBIDDEN');
    assertJsonError(await request(port, 'GET', '/api/health', { headers: { Host: '127.0.0.1.evil.example' } }), 403, 'FORBIDDEN');
    const localhostHost = await request(port, 'GET', '/api/health', { headers: { Host: 'localhost:' + port } });
    assert.equal(localhostHost.status, 200);

    // Cross-origin requests rejected, same-origin accepted
    assertJsonError(await request(port, 'GET', '/api/health', { headers: { Origin: 'http://evil.example' } }), 403, 'FORBIDDEN');
    assertJsonError(await request(port, 'GET', '/api/health', { headers: { Origin: 'http://127.0.0.1:1' } }), 403, 'FORBIDDEN');
    const sameOrigin = await request(port, 'GET', '/api/health', { headers: { Origin: 'http://127.0.0.1:' + port } });
    assert.equal(sameOrigin.status, 200);
    const localhostOrigin = await request(port, 'GET', '/api/health', { headers: { Host: 'localhost:' + port, Origin: 'http://localhost:' + port } });
    assert.equal(localhostOrigin.status, 200);

    assertJsonError(await request(port, 'OPTIONS', '/api/health', { headers: { Origin: 'http://127.0.0.1:' + port } }), 405, 'METHOD_NOT_ALLOWED');
    assertJsonError(await request(port, 'GET', '/api/unknown'), 404, 'NOT_FOUND');
    assertJsonError(await request(port, 'GET', '/unknown.html'), 404, 'NOT_FOUND');
    assertJsonError(await request(port, 'POST', '/api/health', { json: {} }), 405, 'METHOD_NOT_ALLOWED');
    assertJsonError(await request(port, 'DELETE', '/api/health'), 405, 'METHOD_NOT_ALLOWED');
    assertJsonError(await request(port, 'GET', '/api/services/stats', { headers: { Origin: 'http://evil.example' } }), 403, 'FORBIDDEN');
    assertJsonError(await request(port, 'POST', '/api/services/stats', { json: {} }), 405, 'METHOD_NOT_ALLOWED');
    assertJsonError(await request(port, 'GET', '/api/chrome/profiles/open'), 405, 'METHOD_NOT_ALLOWED');
    assertJsonError(await request(port, 'POST', '/api/reports/export', { json: {} }), 405, 'METHOD_NOT_ALLOWED');
    assertJsonError(await request(port, 'GET', '/api/services/%2e%2e%2fetc'), 400, 'VALIDATION_ERROR');
  } finally {
    await closeServer(server);
    if (app) app.close();
    restoreEnv();
    removeDir(fixture.dir);
    removeDir(tmp);
  }
});

test('settings, preferences and services HTTP endpoints parse and validate requests', async () => {
  const tmp = makeTempDir('hj-api-svc-');
  let app;
  let server;
  try {
    app = createApp(tmp, { autoBackupOnStart: false });
    const started = await startServer(app);
    server = started.server;
    const port = started.port;

    // Settings
    const settings = await request(port, 'GET', '/api/settings');
    assert.equal(settings.status, 200);
    assert.equal(settings.json.settings['application.name'], 'Hammad Jatt Bot V4.1');
    const setting = await request(port, 'GET', '/api/settings/application.name');
    assert.deepEqual(setting.json, { ok: true, key: 'application.name', value: 'Hammad Jatt Bot V4.1' });
    assertJsonError(await request(port, 'GET', '/api/settings/nope.key'), 400, 'VALIDATION_ERROR');
    const setKey = await request(port, 'PUT', '/api/settings/application.name', { json: { value: '  API Bot  ' } });
    assert.equal(setKey.status, 200);
    assert.equal(setKey.json.value, 'API Bot');
    assertJsonError(await request(port, 'PUT', '/api/settings/application.name', { json: {} }), 400, 'VALIDATION_ERROR');
    assertJsonError(await request(port, 'PUT', '/api/settings/application.name', { json: { value: '   ' } }), 400, 'VALIDATION_ERROR');
    const setBody = await request(port, 'PUT', '/api/settings', { json: { key: 'reports.maxRows', value: 321 } });
    assert.equal(setBody.status, 200);
    assert.equal(setBody.json.value, 321);
    assert.equal(setBody.json.settings['reports.maxRows'], 321);
    assertJsonError(await request(port, 'PUT', '/api/settings', { json: { key: 'reports.maxRows', value: 5 } }), 400, 'VALIDATION_ERROR');
    assertJsonError(await request(port, 'PUT', '/api/settings', { json: { value: 1 } }), 400, 'VALIDATION_ERROR');

    // Body parsing rules
    assertJsonError(await request(port, 'PUT', '/api/settings/application.name', { body: '{"value":"x"}', headers: { 'Content-Type': 'text/plain' } }), 415, 'UNSUPPORTED_MEDIA_TYPE');
    assertJsonError(await request(port, 'PUT', '/api/settings/application.name', { body: '{"value":"x"}' }), 415, 'UNSUPPORTED_MEDIA_TYPE');
    assertJsonError(await request(port, 'PUT', '/api/settings/application.name', { body: '{"value":', headers: { 'Content-Type': 'application/json' } }), 400, 'INVALID_JSON');
    assertJsonError(await request(port, 'PUT', '/api/settings/application.name', { body: '[1,2,3]', headers: { 'Content-Type': 'application/json' } }), 400, 'INVALID_JSON');
    assertJsonError(await request(port, 'PUT', '/api/settings/application.name', { body: '"text"', headers: { 'Content-Type': 'application/json' } }), 400, 'INVALID_JSON');
    assertJsonError(await request(port, 'PUT', '/api/settings', { body: '', headers: { 'Content-Type': 'application/json' } }), 400, 'VALIDATION_ERROR');

    // Preferences
    const prefs = await request(port, 'GET', '/api/preferences');
    assert.equal(prefs.status, 200);
    assert.equal(prefs.json.preferences.chromeSlowOpenDelayMs, 1500);
    const setPrefs = await request(port, 'PUT', '/api/preferences', { json: { chromeSlowOpenDelayMs: 800, confirmBeforeDelete: false } });
    assert.equal(setPrefs.status, 200);
    assert.equal(setPrefs.json.preferences.chromeSlowOpenDelayMs, 800);
    assert.equal(setPrefs.json.preferences.confirmBeforeDelete, false);
    assertJsonError(await request(port, 'PUT', '/api/preferences', { json: { chromeSlowOpenDelayMs: -1 } }), 400, 'VALIDATION_ERROR');
    assertJsonError(await request(port, 'PUT', '/api/preferences', { json: { unknownKey: true } }), 400, 'VALIDATION_ERROR');
    assertJsonError(await request(port, 'PUT', '/api/preferences', { json: {} }), 400, 'VALIDATION_ERROR');

    // Services: create returns 201, save returns 200
    const created = await request(port, 'POST', '/api/services', { json: createServiceInput({ id: 'svc_api_1', title: 'Cordless Drill', images: [{ name: 'tiny.png', type: 'image/png', dataUrl: PNG_1X1 }] }) });
    assert.equal(created.status, 201);
    assert.equal(created.json.ok, true);
    assert.equal(created.json.created, true);
    assert.equal(created.json.service.id, 'svc_api_1');
    assert.equal(created.json.service.images.length, 1);

    const created2 = await request(port, 'POST', '/api/services/save', { json: createServiceInput({ id: 'svc_api_2', title: '100% Cotton Shirt', category: 'Household' }) });
    assert.equal(created2.status, 200);
    assert.equal(created2.json.created, true);
    assert.equal(created2.json.service.category, 'Household');
    assertJsonError(await request(port, 'POST', '/api/services', { json: { status: 'draft' } }), 400, 'VALIDATION_ERROR');
    assertJsonError(await request(port, 'POST', '/api/services', { json: { record: createServiceInput({}) } }), 400, 'VALIDATION_ERROR');

    const list = await request(port, 'GET', '/api/services?limit=10&offset=0');
    assert.equal(list.status, 200);
    assert.equal(list.json.total, 2);
    assert.equal(list.json.services.length, 2);
    assert.equal(list.json.limit, 10);
    assertJsonError(await request(port, 'GET', '/api/services?limit=0'), 400, 'VALIDATION_ERROR');

    const searchTitle = await request(port, 'GET', '/api/services/search?search=drill');
    assert.deepEqual(searchTitle.json.services.map(s => s.id), ['svc_api_1']);
    const searchQ = await request(port, 'GET', '/api/services/search?q=%25');
    assert.deepEqual(searchQ.json.services.map(s => s.id), ['svc_api_2']);
    const searchCategory = await request(port, 'GET', '/api/services/search?category=Household&sort=title_asc');
    assert.deepEqual(searchCategory.json.services.map(s => s.id), ['svc_api_2']);
    assertJsonError(await request(port, 'GET', '/api/services/search?category=Nope'), 400, 'VALIDATION_ERROR');
    const stats = await request(port, 'GET', '/api/services/stats');
    assert.equal(stats.json.stats.total, 2);
    assert.equal(stats.json.stats.byCategory.Tools, 1);
    assert.equal(stats.json.stats.byCategory.Household, 1);

    const got = await request(port, 'GET', '/api/services/svc_api_1');
    assert.equal(got.status, 200);
    assert.equal(got.json.service.title, 'Cordless Drill');
    assert.equal(got.json.service.images[0].dataUrl, PNG_1X1);
    assertJsonError(await request(port, 'GET', '/api/services/svc_missing'), 404, 'NOT_FOUND');

    const updated = await request(port, 'PUT', '/api/services/svc_api_1', { json: createServiceInput({ id: 'svc_api_1', title: 'Drill Updated', status: 'draft', condition: '', category: '', locationMethod: '', description: '', numTabs: '' }) });
    assert.equal(updated.status, 200);
    assert.equal(updated.json.service.title, 'Drill Updated');
    assert.equal(updated.json.service.status, 'draft');
    assertJsonError(await request(port, 'PUT', '/api/services/svc_api_1', { json: { status: 'published' } }), 400, 'VALIDATION_ERROR');

    const deleted = await request(port, 'DELETE', '/api/services/svc_api_2');
    assert.equal(deleted.status, 200);
    assert.deepEqual(deleted.json, { ok: true, id: 'svc_api_2', deleted: true });
    assertJsonError(await request(port, 'GET', '/api/services/svc_api_2'), 404, 'NOT_FOUND');
    assertJsonError(await request(port, 'DELETE', '/api/services/svc_api_2'), 404, 'NOT_FOUND');

    // Generic body limit is 512 KB, service routes allow larger picture payloads
    const hugeMessage = 'x'.repeat(520 * 1024);
    assertJsonError(await request(port, 'POST', '/api/errors/report', { json: { source: 'api', message: hugeMessage } }), 413, 'PAYLOAD_TOO_LARGE');
    const bigImage = { name: 'large.png', type: 'image/png', dataUrl: 'data:image/png;base64,' + 'A'.repeat(700 * 1024) };
    const bigRecord = createServiceInput({ id: 'svc_api_big', title: 'Big Picture', images: [bigImage] });
    assert.ok(JSON.stringify(bigRecord).length > 512 * 1024);
    const bigCreated = await request(port, 'POST', '/api/services', { json: bigRecord });
    assert.equal(bigCreated.status, 201);
    assert.equal(bigCreated.json.created, true);
    assert.equal(bigCreated.json.service.images[0].dataUrl.length, bigImage.dataUrl.length);
    assert.equal((await request(port, 'DELETE', '/api/services/svc_api_big')).status, 200);
  } finally {
    await closeServer(server);
    if (app) app.close();
    removeDir(tmp);
  }
});

test('chrome profile, report, export and database HTTP endpoints work end to end', async () => {
  const tmp = makeTempDir('hj-api-full-');
  const fixture = createChromeFixture([
    { id: 'Default', name: 'Main Person' },
    { id: 'Profile 2', name: 'Work' }
  ]);
  const restoreEnv = setEnv('CHROME_USER_DATA_DIR', fixture.dir);
  let app;
  let server;
  try {
    app = createApp(tmp, { autoBackupOnStart: false, chromeLocator: () => null });
    const started = await startServer(app);
    server = started.server;
    const port = started.port;

    await request(port, 'POST', '/api/services', { json: createServiceInput({ id: 'svc_api_keep', title: 'Kept Service' }) });

    // Chrome profiles
    const profiles = await request(port, 'GET', '/api/chrome/profiles');
    assert.equal(profiles.status, 200);
    assert.equal(profiles.json.chromeAvailable, false);
    assert.deepEqual(profiles.json.profiles.map(p => p.id), ['Default', 'Profile 2']);

    const ownedA = await request(port, 'POST', '/api/chrome/profiles/create', { json: { name: 'API Owned A' } });
    assert.equal(ownedA.status, 200);
    assert.equal(ownedA.json.profile.kind, 'app');
    assert.equal(ownedA.json.profile.owned, true);
    assert.equal(ownedA.json.profile.canDelete, true);
    const ownedB = await request(port, 'POST', '/api/chrome/profiles/create', { json: { name: 'API Owned B' } });
    assert.equal(ownedB.status, 200);
    assertJsonError(await request(port, 'POST', '/api/chrome/profiles/create', { json: { name: 'api owned a' } }), 409, 'PROFILE_NAME_EXISTS');
    assertJsonError(await request(port, 'POST', '/api/chrome/profiles/create', { json: { name: '' } }), 400, 'VALIDATION_ERROR');
    const renamed = await request(port, 'POST', '/api/chrome/profiles/rename', { json: { id: ownedB.json.profile.id, name: 'API Renamed B' } });
    assert.equal(renamed.status, 200);
    assert.equal(renamed.json.profile.name, 'API Renamed B');
    assertJsonError(await request(port, 'POST', '/api/chrome/profiles/rename', { json: { id: '../Default', name: 'Bad' } }), 400, 'VALIDATION_ERROR');

    const openNoChrome = await request(port, 'POST', '/api/chrome/profiles/open', { json: { id: 'Default' } });
    assertJsonError(openNoChrome, 500, 'CHROME_NOT_FOUND');
    const batchFast = await request(port, 'POST', '/api/chrome/profiles/open-batch', { json: { ids: ['Default', 'Profile 2'], mode: 'fast' } });
    assert.equal(batchFast.status, 200);
    assert.equal(batchFast.json.total, 2);
    assert.equal(batchFast.json.succeeded, 0);
    assert.equal(batchFast.json.failed, 2);
    assert.ok(batchFast.json.results.every(r => !r.ok && /Chrome was not found/i.test(r.error)));
    assertJsonError(await request(port, 'POST', '/api/chrome/profiles/open-batch', { json: { ids: ['Default'], mode: 'slow', delayMs: 120001 } }), 400, 'VALIDATION_ERROR');
    assertJsonError(await request(port, 'POST', '/api/chrome/profiles/open-batch', { json: { ids: ['Default'], mode: 'turbo' } }), 400, 'VALIDATION_ERROR');

    assertJsonError(await request(port, 'POST', '/api/chrome/profiles/delete', { json: { ids: ['Default'] } }), 400, 'CONFIRMATION_REQUIRED');
    const removedPersonal = await request(port, 'POST', '/api/chrome/profiles/delete', { json: { ids: ['Default'], confirm: 'DELETE_PROFILES' } });
    assert.equal(removedPersonal.status, 200);
    assert.deepEqual(removedPersonal.json.summary, { total: 1, deletedOwned: 0, removedPersonal: 1, failed: 0 });
    assert.equal(removedPersonal.json.results[0].permanent, false);
    assert.ok(fs.existsSync(path.join(fixture.dir, 'Default', 'Preferences')));
    assertJsonError(await request(port, 'POST', '/api/chrome/profiles/restore', { json: { ids: ['../x'] } }), 400, 'VALIDATION_ERROR');
    const restored = await request(port, 'POST', '/api/chrome/profiles/restore', { json: { ids: ['Default'] } });
    assert.deepEqual(restored.json.restored, ['Default']);

    assertJsonError(await request(port, 'POST', '/api/chrome/profiles/delete-all', { json: {} }), 400, 'CONFIRMATION_REQUIRED');
    const deleteAll = await request(port, 'POST', '/api/chrome/profiles/delete-all', { json: { confirm: 'DELETE_PROFILES' } });
    assert.equal(deleteAll.status, 200);
    assert.deepEqual(deleteAll.json.summary, { total: 4, deletedOwned: 2, removedPersonal: 2, failed: 0 });
    assert.equal(fs.existsSync(path.join(app.dataDir, 'chrome-profiles', ownedA.json.profile.id)), false);
    assert.equal(fs.existsSync(path.join(app.dataDir, 'chrome-profiles', ownedB.json.profile.id)), false);
    assert.ok(fs.existsSync(path.join(fixture.dir, 'Profile 2', 'Preferences')));
    assertJsonError(await request(port, 'POST', '/api/chrome/profiles/delete-all', { json: { confirm: 'DELETE_PROFILES' } }), 400, 'VALIDATION_ERROR');
    const restoredAll = await request(port, 'POST', '/api/chrome/profiles/restore', { json: {} });
    assert.deepEqual(restoredAll.json.restored.slice().sort(), ['Default', 'Profile 2']);

    // Reports
    const launches = await request(port, 'GET', '/api/reports/profile-launches?status=Failed');
    assert.equal(launches.status, 200);
    assert.equal(launches.json.total, 3);
    assert.ok(launches.json.items.some(l => l.mode === 'single' && l.profileId === 'Default'));
    assert.ok(launches.json.items.every(l => l.status === 'Failed'));
    assertJsonError(await request(port, 'GET', '/api/reports/profile-launches?status=Nope'), 400, 'VALIDATION_ERROR');

    const errReport = await request(port, 'POST', '/api/errors/report', { json: { source: 'http-test', action: 'manual', message: 'API error =1, "q"' } });
    assert.equal(errReport.status, 200);
    assert.ok(Number.isInteger(errReport.json.id) && errReport.json.id > 0);
    const errorId = errReport.json.id;
    const errors = await request(port, 'GET', '/api/reports/errors?source=http-test&resolved=false');
    assert.equal(errors.status, 200);
    assert.equal(errors.json.total, 1);
    assert.equal(errors.json.items[0].id, errorId);

    const resolved = await request(port, 'POST', '/api/reports/errors/' + errorId + '/resolve', { json: {} });
    assert.equal(resolved.status, 200);
    assert.equal(resolved.json.error.resolved, true);
    assert.equal((await request(port, 'GET', '/api/reports/errors?source=http-test&resolved=true')).json.total, 1);
    const reopened = await request(port, 'POST', '/api/reports/errors/' + errorId + '/resolve', { json: { resolved: false } });
    assert.equal(reopened.json.error.resolved, false);
    assert.equal(reopened.json.error.resolvedAt, null);
    assertJsonError(await request(port, 'POST', '/api/reports/errors/abc/resolve', { json: {} }), 400, 'VALIDATION_ERROR');
    assertJsonError(await request(port, 'POST', '/api/reports/errors/999999/resolve', { json: {} }), 404, 'NOT_FOUND');

    const activity = await request(port, 'GET', '/api/reports/activity?category=service');
    assert.equal(activity.status, 200);
    assert.equal(activity.json.total, 1);
    assert.equal(activity.json.items[0].action, 'create_service');
    assert.ok(activity.json.items[0].message.includes('Kept Service'));

    const csv = await request(port, 'GET', '/api/reports/export?type=errors');
    assert.equal(csv.status, 200);
    assert.match(csv.headers['content-type'], /^text\/csv/);
    assert.match(csv.headers['content-disposition'], /^attachment; filename="hjbot-errors-[0-9A-Za-z-]+\.csv"$/);
    assert.ok(csv.text.startsWith('\uFEFF'));
    const rows = parseCsv(csv.text);
    assert.equal(rows[0][0], 'ID');
    assert.equal(rows[1][0], String(errorId));
    assert.equal(rows[1][6], 'API error =1, "q"');
    assert.ok(csv.text.includes('API error'));
    assertJsonError(await request(port, 'GET', '/api/reports/export?type=nope'), 400, 'VALIDATION_ERROR');
    assertJsonError(await request(port, 'GET', '/api/reports/export'), 400, 'VALIDATION_ERROR');
    const csvSvc = await request(port, 'GET', '/api/reports/export?type=service-operations');
    assert.equal(csvSvc.status, 200);
    assert.equal(parseCsv(csvSvc.text).length, 2);
    const downloads = await request(port, 'GET', '/api/reports/activity?action=download_csv');
    assert.equal(downloads.json.total, 2);

    // Database routes
    const integrity = await request(port, 'GET', '/api/database/integrity');
    assert.equal(integrity.status, 200);
    assert.equal(integrity.json.integrity.status, 'ok');
    const recovery = await request(port, 'GET', '/api/database/recovery');
    assert.equal(recovery.status, 200);
    assert.equal(recovery.json.recovery.status, 'ok');
    const backup = await request(port, 'POST', '/api/database/backup', { json: { label: 'api' } });
    assert.equal(backup.status, 200);
    assert.equal(backup.json.backup.label, 'api');
    assert.equal(backup.json.backup.integrity, 'ok');
    const backupFile = backup.json.backup.fileName;
    assert.ok(fs.existsSync(path.join(app.dataDir, 'backups', backupFile)));
    assertJsonError(await request(port, 'POST', '/api/database/backup', { json: { label: 'bad label!' } }), 400, 'VALIDATION_ERROR');
    const backups = await request(port, 'GET', '/api/database/backups');
    assert.ok(backups.json.backups.some(b => b.fileName === backupFile));

    const after = await request(port, 'POST', '/api/services', { json: createServiceInput({ id: 'svc_api_after_backup', title: 'Added Later' }) });
    assert.equal(after.status, 201);
    assertJsonError(await request(port, 'POST', '/api/database/restore', { json: { fileName: backupFile } }), 400, 'CONFIRMATION_REQUIRED');
    const restoredDb = await request(port, 'POST', '/api/database/restore', { json: { fileName: backupFile, confirm: 'RESTORE_DATABASE' } });
    assert.equal(restoredDb.status, 200);
    assert.equal(restoredDb.json.restore.restored, true);
    assert.equal(restoredDb.json.restore.fileName, backupFile);
    assert.ok(restoredDb.json.restore.safetyBackup);
    assertJsonError(await request(port, 'GET', '/api/services/svc_api_after_backup'), 404, 'NOT_FOUND');
    const kept = await request(port, 'GET', '/api/services/svc_api_keep');
    assert.equal(kept.status, 200);
    assert.equal(kept.json.service.title, 'Kept Service');
    assert.equal((await request(port, 'GET', '/api/database/integrity')).json.integrity.status, 'ok');
  } finally {
    await closeServer(server);
    if (app) app.close();
    restoreEnv();
    removeDir(fixture.dir);
    removeDir(tmp);
  }
});

test('CLI entrypoint starts the local backend server, prints its URL and serves health and dashboard', async () => {
  const tmp = makeTempDir('hj-api-cli-');
  const port = 48000 + Math.floor(Math.random() * 15000);
  const env = Object.assign({}, process.env, {
    HJBOT_DATA_DIR: path.join(tmp, 'data'),
    HJBOT_LOGS_DIR: path.join(tmp, 'logs'),
    HJ_NO_OPEN: '1',
    HJ_PORT: String(port)
  });
  let child = null;
  let stdout = '';
  let stderr = '';
  try {
    child = spawn(process.execPath, [path.join(ROOT, 'backend', 'server.js')], {
      cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
    });
    child.stdout.on('data', d => { stdout += String(d); });
    child.stderr.on('data', d => { stderr += String(d); });
    let health = null;
    for (let i = 0; i < 40 && !health; i++) {
      await wait(150);
      if (child.exitCode !== null) break;
      try { health = await request(port, 'GET', '/api/health'); } catch (err) {}
    }
    assert.ok(health, 'CLI server did not answer /api/health (exit=' + child.exitCode + ', stderr=' + stderr.slice(0, 300) + ')');
    assert.equal(health.status, 200);
    assert.deepEqual(health.json, { ok: true, status: 'ready', version: '4.1.0', database: 'ok' });
    const page = await request(port, 'GET', '/');
    assert.equal(page.status, 200);
    assert.ok(page.text.includes('Hammad Jutt Bot'));
    assert.match(stdout, new RegExp('Dashboard: http://127\\.0\\.0\\.1:' + port + '/'));
    assert.equal(fs.existsSync(path.join(tmp, 'data', 'hjbot.sqlite3')), true);
    assert.equal(fs.existsSync(path.join(tmp, 'logs')) && fs.readdirSync(path.join(tmp, 'logs')).some(n => /^app-\d{4}-\d{2}-\d{2}\.log$/.test(n)), true);
  } finally {
    if (child && child.exitCode === null) {
      if (process.platform === 'win32') await execFileAsync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { timeout: 8000 });
      else try { child.kill('SIGTERM'); } catch (err) {}
      await wait(400);
    }
    removeDir(tmp);
  }
});

run();
