'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const {
  makeRunner, makeTempDir, removeDir, createApp, setEnv, createChromeFixture,
  createServiceInput, PNG_1X1, wait
} = require('./helpers');
const {
  createConnectionWindowController,
  sanitizeConnectionState,
  CONNECTION_INVOKE_ALLOWLIST,
  CONNECTION_WINDOW_PAGE,
  CONNECTION_WINDOW_TITLE,
  CONNECTION_CHANNELS
} = require('../backend/connectionWindow');

const { test, run } = makeRunner('Final integrated features');

function createFakeElectron(origin) {
  const instances = [];
  class FakeWebContents extends EventEmitter {
    constructor(win) {
      super();
      this.win = win;
      this.sent = [];
      this.openHandler = null;
      this.session = {
        permRequest: null,
        permCheck: null,
        setPermissionRequestHandler: fn => { this.session.permRequest = fn; },
        setPermissionCheckHandler: fn => { this.session.permCheck = fn; }
      };
    }
    send(channel, data) { this.sent.push({ channel, data }); }
    setWindowOpenHandler(fn) { this.openHandler = fn; }
    setPermissionRequestHandler(fn) { this.permRequest = fn; }
    setPermissionCheckHandler(fn) { this.permCheck = fn; }
  }
  class FakeBrowserWindow extends EventEmitter {
    constructor(opts) {
      super();
      this.opts = opts;
      this.destroyed = false;
      this.visible = false;
      this.minimized = false;
      this.loadedUrl = '';
      this.webContents = new FakeWebContents(this);
      instances.push(this);
    }
    isDestroyed() { return this.destroyed; }
    loadURL(url) { this.loadedUrl = url; return Promise.resolve(); }
    setMenuBarVisibility() {}
    show() { this.visible = true; }
    focus() { this.focused = true; }
    isVisible() { return this.visible; }
    isMinimized() { return this.minimized; }
    minimize() { this.minimized = true; }
    destroy() {
      if (this.destroyed) return;
      this.destroyed = true;
      this.emit('closed');
    }
  }
  function trustedEvent(win, overrides) {
    return Object.assign({
      sender: win.webContents,
      senderFrame: { url: origin + CONNECTION_WINDOW_PAGE, parent: null }
    }, overrides || {});
  }
  return { FakeBrowserWindow, instances, trustedEvent };
}

test('Account Connection window controller enforces official-auth-only operations and trusted senders', async () => {
  const origin = 'http://127.0.0.1:45678';
  const { FakeBrowserWindow, instances, trustedEvent } = createFakeElectron(origin);
  const handlers = new Map();
  const ipcMain = {
    handle(channel, fn) { handlers.set(channel, fn); },
    removeHandler(channel) { handlers.delete(channel); },
    invoke(channel, event, req) {
      const fn = handlers.get(channel);
      if (!fn) throw new Error('No handler for ' + channel);
      return fn(event, req);
    }
  };
  const calls = [];
  const parentWin = { isDestroyed: () => false };
  const controller = createConnectionWindowController({
    BrowserWindow: FakeBrowserWindow,
    ipcMain,
    origin,
    preload: 'C:/app/backend/connectionPreload.js',
    headless: true,
    showWindow: false,
    getParentWindow: () => parentWin,
    invokeOperation: async (channel, payload) => {
      calls.push({ channel, payload });
      if (channel === 'auth.status') return { accounts: [{ accountId: 'ACC-1001' }] };
      if (channel === 'auth.start') {
        const err = new Error('Official Facebook login is not configured on this PC.');
        err.code = 'AUTH_NOT_CONFIGURED';
        err.statusCode = 409;
        throw err;
      }
      if (channel === 'auth.poll') throw new Error('raw internal detail');
      return { ok: true };
    }
  });

  assert.deepEqual(CONNECTION_INVOKE_ALLOWLIST, ['auth.status', 'auth.start', 'auth.poll', 'auth.cancel', 'auth.disconnect']);
  assert.equal(CONNECTION_WINDOW_TITLE, 'Account Connection');
  assert.equal(CONNECTION_WINDOW_PAGE, '/connection-window.html');
  assert.equal(Object.keys(CONNECTION_CHANNELS).length, 5);
  assert.equal(controller.status().opened, false);
  const sanitized = sanitizeConnectionState({ accountId: 'x'.repeat(80) + '\u0001' });
  assert.equal(sanitized.accountId.length, 64);
  assert.ok(!/[\u0000-\u001f]/.test(sanitized.accountId));
  assert.equal(sanitizeConnectionState(null).accountId, '');
  assert.equal(sanitizeConnectionState('bad').accountId, '');

  const opened = await controller.open({ accountId: 'ACC-1001', cookie: 'secret-should-be-dropped', token: 'nope' });
  assert.equal(opened.opened, true);
  assert.equal(opened.reused, false);
  assert.equal(opened.visible, false);
  assert.deepEqual(Object.keys(opened.state).sort(), ['accountId', 'updatedAt']);
  assert.equal(opened.state.accountId, 'ACC-1001');
  assert.equal(instances.length, 1);
  const win = instances[0];
  assert.equal(win.loadedUrl, origin + '/connection-window.html');
  assert.equal(win.opts.title, 'Account Connection');
  assert.equal(win.opts.frame, false);
  assert.equal(win.opts.parent, parentWin);
  assert.equal(win.opts.webPreferences.preload, 'C:/app/backend/connectionPreload.js');
  assert.equal(win.opts.webPreferences.sandbox, true);
  assert.equal(win.opts.webPreferences.contextIsolation, true);
  assert.equal(win.opts.webPreferences.nodeIntegration, false);
  assert.equal(win.opts.webPreferences.nodeIntegrationInSubFrames, false);
  assert.equal(win.opts.webPreferences.webviewTag, false);
  assert.equal(win.webContents.openHandler({ url: 'https://www.facebook.com' }).action, 'deny');
  let permResult = true;
  win.webContents.session.permRequest(null, 'cookies', value => { permResult = value; });
  assert.equal(permResult, false);
  assert.equal(win.webContents.session.permCheck(), false);
  let navBlocked = false;
  const navEvent = { preventDefault() { navBlocked = true; } };
  win.webContents.emit('will-navigate', navEvent, 'https://www.facebook.com/');
  assert.equal(navBlocked, true);
  let attachBlocked = false;
  win.webContents.emit('will-attach-webview', { preventDefault() { attachBlocked = true; } });
  assert.equal(attachBlocked, true);
  assert.equal(win.webContents.sent.filter(s => s.channel === CONNECTION_CHANNELS.state).length, 1);

  const reopened = await controller.open({ accountId: 'ACC-1002' });
  assert.equal(reopened.opened, true);
  assert.equal(reopened.reused, true);
  assert.equal(instances.length, 1, 'connection window must be reused when already open');
  assert.equal(controller.status().state.accountId, 'ACC-1002');

  const trusted = trustedEvent(win);
  const untrusted = [
    {},
    trustedEvent(win, { sender: {} }),
    trustedEvent(win, { senderFrame: { url: origin + '/index.html', parent: null } }),
    trustedEvent(win, { senderFrame: { url: 'https://evil.example/connection-window.html', parent: null } }),
    trustedEvent(win, { senderFrame: { url: origin + CONNECTION_WINDOW_PAGE, parent: {} } }),
    trustedEvent(win, { senderFrame: null })
  ];
  for (const ev of untrusted) {
    assert.deepEqual(await ipcMain.invoke(CONNECTION_CHANNELS.get, ev, {}), { ok: false, error: 'Request blocked: untrusted sender.', code: 'FORBIDDEN', statusCode: 403 });
    assert.deepEqual(await ipcMain.invoke(CONNECTION_CHANNELS.invoke, ev, { channel: 'auth.status', payload: {} }), { ok: false, error: 'Request blocked: untrusted sender.', code: 'FORBIDDEN', statusCode: 403 });
    assert.deepEqual(await ipcMain.invoke(CONNECTION_CHANNELS.close, ev, {}), { ok: false, error: 'Request blocked: untrusted sender.', code: 'FORBIDDEN', statusCode: 403 });
    assert.deepEqual(await ipcMain.invoke(CONNECTION_CHANNELS.minimize, ev, {}), { ok: false, error: 'Request blocked: untrusted sender.', code: 'FORBIDDEN', statusCode: 403 });
  }
  assert.equal(controller.status().opened, true);

  const got = await ipcMain.invoke(CONNECTION_CHANNELS.get, trusted, {});
  assert.equal(got.ok, true);
  assert.equal(got.state.accountId, 'ACC-1002');

  for (const channel of ['listings.create', 'listings.delete', 'services.save', 'chrome.closeAll', 'workflow.startFromService', 'browser.navigate', 'auth.status.evil', 'fs.readFile', '']) {
    const res = await ipcMain.invoke(CONNECTION_CHANNELS.invoke, trusted, { channel, payload: {} });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'FORBIDDEN', 'channel must be blocked: ' + channel);
    assert.equal(res.statusCode, 403);
  }
  const badPayload = await ipcMain.invoke(CONNECTION_CHANNELS.invoke, trusted, { channel: 'auth.status', payload: 'nope' });
  assert.equal(badPayload.ok, false);
  assert.equal(badPayload.code, 'VALIDATION_ERROR');
  assert.equal(calls.length, 0, 'blocked calls must never reach backend operations');

  const statusRes = await ipcMain.invoke(CONNECTION_CHANNELS.invoke, trusted, { channel: 'auth.status', payload: { refresh: true } });
  assert.deepEqual(statusRes, { ok: true, accounts: [{ accountId: 'ACC-1001' }] });
  assert.deepEqual(calls[0], { channel: 'auth.status', payload: { refresh: true } });
  const defaultPayload = await ipcMain.invoke(CONNECTION_CHANNELS.invoke, trusted, { channel: 'auth.disconnect', payload: null });
  assert.equal(defaultPayload.ok, true);
  assert.deepEqual(calls[1], { channel: 'auth.disconnect', payload: {} });

  const startRes = await ipcMain.invoke(CONNECTION_CHANNELS.invoke, trusted, { channel: 'auth.start', payload: {} });
  assert.deepEqual(startRes, { ok: false, error: 'Official Facebook login is not configured on this PC.', code: 'AUTH_NOT_CONFIGURED', statusCode: 409 });
  const pollRes = await ipcMain.invoke(CONNECTION_CHANNELS.invoke, trusted, { channel: 'auth.poll', payload: {} });
  assert.equal(pollRes.ok, false);
  assert.equal(pollRes.code, 'INTERNAL_ERROR');
  assert.equal(pollRes.statusCode, 500);
  assert.ok(!pollRes.error.includes('raw internal detail'), 'unexpected errors must not leak details');

  const minRes = await ipcMain.invoke(CONNECTION_CHANNELS.minimize, trusted, {});
  assert.equal(minRes.ok, true);
  assert.equal(win.minimized, true);
  const closeRes = await ipcMain.invoke(CONNECTION_CHANNELS.close, trusted, {});
  assert.equal(closeRes.ok, true);
  assert.equal(win.isDestroyed(), true);
  assert.equal(controller.status().opened, false);

  const preloadSrc = fs.readFileSync(path.join(__dirname, '..', 'backend', 'connectionPreload.js'), 'utf8');
  assert.match(preloadSrc, /contextBridge\.exposeInMainWorld\('hjConnection', connectionApi\)/);
  assert.match(preloadSrc, /Object\.freeze\(/);
  assert.ok(!/require\(['"](?:fs|child_process|http|https|net|path)['"]\)/.test(preloadSrc));

  controller.destroy();
  assert.equal(handlers.size, 0, 'all connection window IPC handlers must be removed on destroy');
});

test('Chrome Close Selected and Close All only terminate app-owned profile processes and report failures honestly', async () => {
  const tmp = makeTempDir('hj-final-close-');
  const fixture = createChromeFixture([
    { id: 'Default', name: 'Main Person' },
    { id: 'Profile 2', name: 'Work' }
  ]);
  const restoreEnv = setEnv('CHROME_USER_DATA_DIR', fixture.dir);
  const state = { procs: [], failList: false, stuckPids: new Set() };
  const terminated = [];
  let app;
  try {
    app = createApp(tmp, {
      autoBackupOnStart: false,
      chromeLocator: () => null,
      chromeListProcesses: async () => (state.failList ? null : state.procs.map(p => Object.assign({}, p))),
      chromeTerminatePid: async pid => {
        terminated.push(pid);
        if (!state.stuckPids.has(pid)) state.procs = state.procs.filter(p => p.pid !== pid);
        return { ok: true };
      }
    });
    const ops = app.operations;
    const ownedRoot = path.join(app.dataDir, 'chrome-profiles');
    const ownedA = (await ops.invoke('chrome.create', { name: 'Close Bot A' })).profile;
    const ownedB = (await ops.invoke('chrome.create', { name: 'Close Bot B' })).profile;
    const dirA = path.join(ownedRoot, ownedA.id);
    const dirB = path.join(ownedRoot, ownedB.id);
    const personalDir = path.join(fixture.dir, 'Default');
    state.procs = [
      { pid: 101, commandLine: '"C:\\Chrome\\chrome.exe" --user-data-dir="' + dirA + '" --profile-directory=Default' },
      { pid: 102, commandLine: '"C:\\Chrome\\chrome.exe" --user-data-dir="' + dirA + '" --type=renderer' },
      { pid: 201, commandLine: '"C:\\Chrome\\chrome.exe" --user-data-dir="' + dirB + '"' },
      { pid: 301, commandLine: '"C:\\Chrome\\chrome.exe" --user-data-dir="' + personalDir + '"' },
      { pid: 401, commandLine: '"C:\\Chrome\\chrome.exe" --user-data-dir="C:\\Other\\Chrome"' }
    ];

    await assert.rejects(ops.invoke('chrome.closeSelected', {}), err => { assert.equal(err.code, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(ops.invoke('chrome.closeSelected', { ids: [] }), err => { assert.equal(err.code, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(ops.invoke('chrome.closeSelected', { ids: ['../Default'] }), err => { assert.equal(err.code, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(ops.invoke('chrome.closeSelected', { ids: ['Profile 404'] }), err => { assert.equal(err.code, 'NOT_FOUND'); return true; });
    await assert.rejects(ops.invoke('chrome.closeAll', 'bad'), err => { assert.equal(err.code, 'VALIDATION_ERROR'); return true; });

    const selected = await ops.invoke('chrome.closeSelected', { ids: [ownedA.id, 'Default'] });
    assert.deepEqual(selected.summary, { total: 2, closedProfiles: 1, closedProcesses: 2, skipped: 1, failed: 0 });
    assert.equal(selected.results[0].id, ownedA.id);
    assert.equal(selected.results[0].ok, true);
    assert.equal(selected.results[0].closedProcesses, 2);
    assert.match(selected.results[0].message, /^Closed 2 Chrome processes\.$/);
    assert.equal(selected.results[1].id, 'Default');
    assert.equal(selected.results[1].skipped, true);
    assert.match(selected.results[1].message, /Personal Chrome profiles are not closed by the app/);
    assert.deepEqual(terminated, [101, 102], 'only app-owned processes of the selected profile may be terminated');
    assert.deepEqual(state.procs.map(p => p.pid), [201, 301, 401]);

    const all = await ops.invoke('chrome.closeAll', {});
    assert.equal(all.summary.total, 4, 'personal Default, personal Profile 2, owned A, owned B are listed');
    assert.equal(all.summary.closedProfiles, 1);
    assert.equal(all.summary.closedProcesses, 1);
    assert.equal(all.summary.failed, 0);
    assert.equal(all.summary.skipped, 2);
    assert.deepEqual(terminated, [101, 102, 201], 'personal and unrelated Chrome processes must never be terminated');
    assert.deepEqual(state.procs.map(p => p.pid), [301, 401]);
    const personalResult = all.results.find(x => x.id === 'Default');
    assert.equal(personalResult.skipped, true);
    const ownedBResult = all.results.find(x => x.id === ownedB.id);
    assert.equal(ownedBResult.ok, true);
    assert.match(ownedBResult.message, /^Closed 1 Chrome process\.$/);

    // Stuck process: terminate reports ok but the process is still listed afterwards -> honest failure.
    state.stuckPids.add(202);
    state.procs.push({ pid: 202, commandLine: '"C:\\Chrome\\chrome.exe" --user-data-dir="' + dirB + '"' });
    const stuck = await ops.invoke('chrome.closeSelected', { ids: [ownedB.id] });
    assert.deepEqual(stuck.summary, { total: 1, closedProfiles: 0, closedProcesses: 0, skipped: 0, failed: 1 });
    assert.equal(stuck.results[0].ok, false);
    assert.equal(stuck.results[0].remainingProcesses, 1);
    assert.match(stuck.results[0].error, /still running/i);

    // Process list unavailable -> hard failure, not a fake success.
    state.failList = true;
    await assert.rejects(ops.invoke('chrome.closeAll', {}), err => { assert.equal(err.code, 'PROCESS_LIST_FAILED'); assert.equal(err.statusCode, 500); return true; });
    state.failList = false;

    const acts = await ops.invoke('reports.activity', { category: 'chrome_profile', limit: 100 });
    const actions = acts.items.map(a => a.action);
    assert.ok(actions.includes('close_selected'), 'close_selected activity should be recorded');
    assert.ok(actions.includes('close_all'), 'close_all activity should be recorded');
  } finally {
    if (app) app.close();
    restoreEnv();
    removeDir(fixture.dir);
    removeDir(tmp);
  }
});

class FailingDriver {
  async open() { throw new Error('fixture navigation failure'); }
  async current() {
    return { status: 'error', state: 'error', error: 'fixture navigation failure', url: '', title: '', accountId: '', baseUrl: 'https://www.facebook.com' };
  }
  async setFileInput() { return { ok: false, error: 'fixture' }; }
  async execute() { return { ok: false, reason: 'fixture' }; }
}

async function waitWorkflowIdle(app, timeoutMs) {
  const start = Date.now();
  for (;;) {
    const snap = app.workflow.snapshot();
    if (!snap.active || ['error', 'stopped', 'completed', 'idle'].includes(snap.status)) return snap;
    if (Date.now() - start > (timeoutMs || 5000)) throw new Error('Workflow did not become idle: ' + JSON.stringify({ status: snap.status, stage: snap.stage, error: snap.error }));
    await wait(25);
  }
}

test('workflow.startFromService retrieves saved Edit Service Data, prepares a real draft, reuses duplicates and refuses unsafe starts', async () => {
  const tmp = makeTempDir('hj-final-svc-wf-');
  let app;
  try {
    app = createApp(tmp, { autoBackupOnStart: false, workflowDriver: new FailingDriver() });
    const ops = app.operations;
    const taskWindow = { opened: 0, open: async () => { taskWindow.opened += 1; return { opened: true, reused: false, visible: false }; } };
    app.taskWindow = taskWindow;
    const authorized = { 'ACC-1001': { accountId: 'ACC-1001', name: 'Smoke Store', username: 'smoke_store' } };
    let authOverride = id => authorized[id] || null;
    app.auth.getAuthorizedConnection = id => authOverride(id);

    const saved = await ops.invoke('services.save', {
      record: createServiceInput({
        id: 'svc_final_1',
        title: 'Service Impact Drill',
        description: 'Saved Edit Service Data description for the listing workflow.',
        price: '79.99',
        category: 'Tools',
        condition: 'Old',
        location: 'Lahore',
        images: [{ name: 'photo.png', type: 'image/png', dataUrl: PNG_1X1 }]
      })
    });
    assert.equal(saved.service.status, 'service');
    assert.equal(saved.service.price, '79.99');
    await ops.invoke('services.save', {
      record: createServiceInput({ id: 'svc_final_draft', status: 'draft', title: 'Half Finished', images: [] })
    });

    await assert.rejects(ops.invoke('workflow.startFromService', {}), err => { assert.equal(err.code, 'VALIDATION_ERROR'); assert.equal(err.statusCode, 400); return true; });
    await assert.rejects(ops.invoke('workflow.startFromService', { serviceId: 'svc_final_1' }), err => { assert.equal(err.code, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(ops.invoke('workflow.startFromService', { serviceId: 'svc_missing', accountId: 'ACC-1001' }), err => { assert.equal(err.code, 'NOT_FOUND'); return true; });
    await assert.rejects(ops.invoke('workflow.startFromService', { serviceId: 'svc_final_draft', accountId: 'ACC-1001' }), err => { assert.equal(err.code, 'SERVICE_INCOMPLETE'); assert.equal(err.statusCode, 409); return true; });

    const queueBefore = (await ops.invoke('listings.queue', { limit: 200 })).summary.total;
    assert.equal(queueBefore, 0);

    // Desktop task window required
    app.taskWindow = undefined;
    await assert.rejects(ops.invoke('workflow.startFromService', { serviceId: 'svc_final_1', accountId: 'ACC-1001' }), err => { assert.equal(err.code, 'DESKTOP_REQUIRED'); return true; });
    app.taskWindow = taskWindow;

    // Authorized official connection required; failures must not create stray drafts
    authOverride = () => null;
    await assert.rejects(ops.invoke('workflow.startFromService', { serviceId: 'svc_final_1', accountId: 'ACC-1001' }), err => { assert.equal(err.code, 'ACCOUNT_NOT_AUTHENTICATED'); assert.equal(err.statusCode, 409); return true; });
    authOverride = id => authorized[id] || null;
    assert.equal((await ops.invoke('listings.queue', { limit: 200 })).summary.total, 0, 'failed preflight must not create drafts');

    const started = await ops.invoke('workflow.startFromService', { accountId: 'ACC-1001', serviceId: 'svc_final_1' });
    assert.equal(started.serviceId, 'svc_final_1');
    assert.equal(started.draftReused, false);
    assert.equal(started.draft.title, 'Service Impact Drill');
    assert.equal(started.draft.description, 'Saved Edit Service Data description for the listing workflow.');
    assert.equal(started.draft.price, '79.99');
    assert.equal(started.draft.category, 'Tools');
    assert.equal(started.draft.condition, 'Used - Good');
    assert.equal(started.draft.location, 'Lahore');
    assert.equal(started.draft.images.length, 1);
    assert.equal(started.draft.status, 'draft');
    assert.equal(started.workflow.active, true);
    assert.equal(started.workflow.accountId, 'ACC-1001');
    assert.equal(started.workflow.listingTotal, 1);
    assert.equal(taskWindow.opened, 1, 'Task in Progress window must be opened for the workflow');
    const queueAfter = await ops.invoke('listings.queue', { limit: 200 });
    assert.equal(queueAfter.summary.total, 1);
    assert.equal(queueAfter.items[0].id, started.draft.id);
    assert.equal(queueAfter.items[0].title, 'Service Impact Drill');

    const errored = await waitWorkflowIdle(app);
    assert.equal(errored.status, 'error');
    assert.match(errored.error, /fixture navigation failure/);
    assert.equal(errored.currentListing.title, 'Service Impact Drill');
    assert.equal(errored.currentListing.imagesCount, 1);

    // Same saved service again -> existing non-published draft is reused, not duplicated.
    const reused = await ops.invoke('workflow.startFromService', { accountId: 'ACC-1001', serviceId: 'svc_final_1' });
    assert.equal(reused.draftReused, true);
    assert.equal(reused.draft.id, started.draft.id);
    assert.equal((await ops.invoke('listings.queue', { limit: 200 })).summary.total, 1);
    await waitWorkflowIdle(app);

    // Once a matching listing is published, the saved service must not create or reset another listing.
    const row = app.repos.listingQueue.get(started.draft.id);
    assert.ok(row, 'draft row must exist');
    app.repos.listingQueue.update(Object.assign({}, row, { status: 'published', updatedAt: new Date().toISOString() }));
    await assert.rejects(ops.invoke('workflow.startFromService', { accountId: 'ACC-1001', serviceId: 'svc_final_1' }), err => {
      assert.equal(err.code, 'LISTING_ALREADY_PUBLISHED');
      assert.equal(err.statusCode, 409);
      return true;
    });
    assert.equal((await ops.invoke('listings.queue', { limit: 200 })).summary.total, 1);
    assert.equal(taskWindow.opened, 2, 'no task window should open for a rejected start');
  } finally {
    if (app) {
      try { if (app.workflow.snapshot().active) app.workflow.stop(); } catch (err) {}
      app.close();
    }
    removeDir(tmp);
  }
});

run();
