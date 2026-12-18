'use strict';

const assert = require('node:assert/strict');
const { makeRunner, makeTempDir, removeDir, createApp, createServiceInput } = require('./helpers');
const { IPC_CHANNEL, createIpcDispatcher, registerIpcHandlers } = require('../ipc/ipcHandlers');

const { test, run } = makeRunner('IPC / Operations');

const EXPECTED_CHANNELS = [
  'app.info', 'app.health',
  'settings.get', 'settings.set',
  'preferences.get', 'preferences.set',
  'chrome.list', 'chrome.open', 'chrome.openBatch', 'chrome.create', 'chrome.rename', 'chrome.delete', 'chrome.deleteAll', 'chrome.closeAll', 'chrome.closeSelected', 'chrome.restore',
  'services.list', 'services.search', 'services.get', 'services.save', 'services.update', 'services.delete', 'services.stats',
  'reports.activity', 'reports.launchLogs', 'reports.errors', 'reports.resolveError', 'reports.exportCsv',
  'errors.report',
  'db.integrity', 'db.backup', 'db.backups', 'db.restore', 'db.recovery',
  'auth.status', 'auth.start', 'auth.poll', 'auth.cancel', 'auth.disconnect',
  'publishing.status', 'publishing.publish',
  'ai.status',
  'listings.queue', 'listings.create', 'listings.enqueue', 'listings.batch', 'listings.start', 'listings.cancel', 'listings.update', 'listings.retry', 'listings.markPublishedManual', 'listings.openMarketplace', 'listings.delete',
  'task.windowOpen', 'task.windowUpdate', 'task.windowStatus', 'connection.windowOpen', 'connection.windowStatus',
  'workflow.status', 'workflow.start', 'workflow.startFromQueue', 'workflow.startFromService', 'workflow.pause', 'workflow.resume', 'workflow.stop', 'workflow.confirmPublish', 'workflow.declinePublish',
  'browser.status', 'browser.show', 'browser.hide', 'browser.reload', 'browser.openLogin',
  'browser.layout', 'browser.navigate', 'browser.back', 'browser.forward', 'browser.home', 'browser.newTab', 'browser.closeTab', 'browser.activateTab'
];

test('operations expose a fixed allowlist and validate payloads and unexpected failures', async () => {
  const tmp = makeTempDir('hj-ops-');
  let app;
  try {
    app = createApp(tmp, { autoBackupOnStart: false });
    const ops = app.operations;
    const channels = ops.listChannels();
    assert.deepEqual(channels.slice().sort(), EXPECTED_CHANNELS.slice().sort());
    for (const ch of channels) assert.equal(ops.hasChannel(ch), true);
    for (const bad of ['', 'fs.readFile', 'child_process.exec', 'process.exit', 'shell.open', 'services.__proto__', 'constructor', '__proto__', 'toString']) {
      assert.equal(ops.hasChannel(bad), false, 'channel should not exist: ' + bad);
    }
    await assert.rejects(ops.invoke('fs.readFile', { path: 'C:/Windows/win.ini' }), err => { assert.equal(err.code, 'UNKNOWN_OPERATION'); assert.equal(err.statusCode, 404); return true; });
    for (const badPayload of ['text', 42, true, [1, 2, 3]]) {
      await assert.rejects(ops.invoke('app.health', badPayload), err => { assert.equal(err.code, 'VALIDATION_ERROR'); return true; });
    }
    const health = await ops.invoke('app.health', null);
    assert.equal(health.status, 'ready');
    assert.equal(health.database, 'ok');
    assert.equal((await ops.invoke('app.info')).info.name, 'Hammad Jatt Bot V4.1');
    for (const ch of ['task.windowOpen', 'task.windowUpdate', 'task.windowStatus']) {
      await assert.rejects(ops.invoke(ch, { state: {} }), err => { assert.equal(err.code, 'DESKTOP_REQUIRED'); assert.equal(err.statusCode, 409); return true; });
    }
    for (const ch of ['browser.status', 'browser.show', 'browser.hide', 'browser.reload', 'browser.openLogin', 'browser.layout', 'browser.navigate', 'browser.back', 'browser.forward', 'browser.home', 'browser.newTab', 'browser.closeTab', 'browser.activateTab']) {
      await assert.rejects(ops.invoke(ch, {}), err => { assert.equal(err.code, 'DESKTOP_REQUIRED'); assert.equal(err.statusCode, 409); return true; });
    }
    await assert.rejects(ops.invoke('workflow.start', { accountId: 'ACC-1', listing: { title: 'x' } }), err => { assert.equal(err.code, 'DESKTOP_REQUIRED'); assert.equal(err.statusCode, 409); return true; });
    const workflowStatus = await ops.invoke('workflow.status', {});
    assert.equal(workflowStatus.workflow.active, false);
    assert.equal(workflowStatus.workflow.status, 'idle');
    assert.equal(workflowStatus.workflow.taskName, 'Browser-Connected Listing Workflow');
    assert.equal((await ops.invoke('app.health', undefined)).status, 'ready');

    // Unexpected internal failures are reported generically and recorded as error reports
    const originalStats = app.services.stats.bind(app.services);
    app.services.stats = () => { throw new Error('internal secret detail'); };
    let failure = null;
    try {
      await ops.invoke('services.stats', {});
    } catch (err) {
      failure = err;
    }
    app.services.stats = originalStats;
    assert.ok(failure);
    assert.equal(failure.code, 'INTERNAL_ERROR');
    assert.equal(failure.statusCode, 500);
    assert.match(failure.message, /^Unexpected backend error\. Details were written to the error log\. \(Error report #\d+\)$/);
    assert.ok(!failure.message.includes('internal secret detail'), 'internal error details must not leak');
    const reportId = Number(failure.message.match(/#(\d+)/)[1]);
    const report = (await ops.invoke('reports.errors', { source: 'backend', search: 'internal secret detail' })).items.find(e => e.id === reportId);
    assert.ok(report, 'unexpected error should be written to error_reports');
    assert.equal(report.action, 'services.stats');
    assert.equal(report.resolved, false);
  } finally {
    if (app) app.close();
    removeDir(tmp);
  }
});

test('IPC dispatcher blocks untrusted senders and handles trusted requests safely', async () => {
  const tmp = makeTempDir('hj-ipc-');
  let app;
  try {
    app = createApp(tmp, { autoBackupOnStart: false });
    const logged = [];
    const logger = {
      info: (...args) => logged.push(['info', ...args]),
      warn: (...args) => logged.push(['warn', ...args]),
      error: (...args) => logged.push(['error', ...args])
    };
    const dispatch = createIpcDispatcher({
      operations: app.operations,
      isTrustedSender: event => !!(event && event.trusted === true),
      logger
    });

    const untrustedEvents = [undefined, null, {}, { trusted: false }, { trusted: 'yes' }, { trusted: 1 }];
    for (const event of untrustedEvents) {
      const res = await dispatch(event, { channel: 'settings.set', payload: { key: 'application.name', value: 'Hacked' } });
      assert.deepEqual(res, { ok: false, error: 'Request blocked: untrusted sender.', code: 'FORBIDDEN' });
    }
    assert.equal((await app.operations.invoke('settings.get', { key: 'application.name' })).value, 'Hammad Jatt Bot V4.1');
    assert.ok(logged.some(l => l[0] === 'warn' && l[1] === 'ipc'));

    const trusted = { trusted: true };
    for (const bad of [null, undefined, 'text', 42, [1, 2], true]) {
      const res = await dispatch(trusted, bad);
      assert.equal(res.ok, false);
      assert.equal(res.code, 'VALIDATION_ERROR');
    }
    for (const req of [{}, { channel: '' }, { channel: 123 }, { channel: null }]) {
      const res = await dispatch(trusted, req);
      assert.equal(res.ok, false);
      assert.equal(res.code, 'VALIDATION_ERROR');
    }
    for (const channel of ['nope', 'fs.readFile', '__proto__', 'constructor', 'hasOwnProperty', 'services.__proto__']) {
      const res = await dispatch(trusted, { channel });
      assert.equal(res.ok, false);
      assert.equal(res.code, 'UNKNOWN_OPERATION');
      assert.equal(res.statusCode, 404);
    }
    for (const payload of ['text', 42, true, [1, 2, 3]]) {
      const res = await dispatch(trusted, { channel: 'app.health', payload });
      assert.equal(res.ok, false);
      assert.equal(res.code, 'VALIDATION_ERROR');
      assert.equal(res.statusCode, 400);
    }

    const health = await dispatch(trusted, { channel: 'app.health', payload: null });
    assert.equal(health.ok, true);
    assert.equal(health.status, 'ready');
    const healthNoPayload = await dispatch(trusted, { channel: 'app.health' });
    assert.equal(healthNoPayload.ok, true);

    const set = await dispatch(trusted, { channel: 'settings.set', payload: { key: 'application.name', value: '  IPC Bot  ' } });
    assert.equal(set.ok, true);
    assert.equal(set.value, 'IPC Bot');
    assert.equal((await dispatch(trusted, { channel: 'settings.get', payload: { key: 'application.name' } })).value, 'IPC Bot');

    const saved = await dispatch(trusted, { channel: 'services.save', payload: { record: createServiceInput({ id: 'svc_ipc_1', title: 'IPC Drill' }) } });
    assert.equal(saved.ok, true);
    assert.equal(saved.created, true);
    assert.equal(saved.service.id, 'svc_ipc_1');
    const listed = await dispatch(trusted, { channel: 'services.list', payload: { limit: 10 } });
    assert.equal(listed.ok, true);
    assert.equal(listed.total, 1);
    assert.deepEqual(listed.services.map(s => s.id), ['svc_ipc_1']);

    const missingRecord = await dispatch(trusted, { channel: 'services.save', payload: {} });
    assert.equal(missingRecord.ok, false);
    assert.equal(missingRecord.code, 'VALIDATION_ERROR');
    assert.equal(missingRecord.statusCode, 400);
    assert.ok(!('stack' in missingRecord));

    const badId = await dispatch(trusted, { channel: 'services.delete', payload: { id: '../etc' } });
    assert.equal(badId.ok, false);
    assert.equal(badId.code, 'VALIDATION_ERROR');
    assert.equal(badId.statusCode, 400);

    const confirm = await dispatch(trusted, { channel: 'chrome.delete', payload: { ids: ['Default'] } });
    assert.equal(confirm.ok, false);
    assert.equal(confirm.code, 'CONFIRMATION_REQUIRED');
    assert.equal(confirm.statusCode, 400);

    const backup = await dispatch(trusted, { channel: 'db.backup', payload: { label: 'ipc' } });
    assert.equal(backup.ok, true);
    assert.equal(backup.backup.label, 'ipc');
    assert.equal(backup.backup.integrity, 'ok');

    // Default (no isTrustedSender) denies everything
    const denyAll = createIpcDispatcher({ operations: app.operations });
    assert.equal((await denyAll({}, { channel: 'app.health' })).code, 'FORBIDDEN');
    // Missing operations are rejected safely
    const noOps = createIpcDispatcher({ operations: null, isTrustedSender: () => true });
    assert.equal((await noOps({}, { channel: 'app.health' })).code, 'UNKNOWN_OPERATION');
  } finally {
    if (app) app.close();
    removeDir(tmp);
  }
});

test('registerIpcHandlers registers the single invoke channel and unregisters cleanly', async () => {
  const tmp = makeTempDir('hj-ipc-reg-');
  let app;
  try {
    app = createApp(tmp, { autoBackupOnStart: false });
    const handlers = new Map();
    const fakeIpcMain = {
      handle(channel, fn) { handlers.set(channel, fn); },
      removeHandler(channel) { handlers.delete(channel); }
    };
    const registration = registerIpcHandlers({
      ipcMain: fakeIpcMain,
      operations: app.operations,
      isTrustedSender: event => !!(event && event.trusted === true)
    });
    assert.equal(registration.channel, IPC_CHANNEL);
    assert.equal(IPC_CHANNEL, 'hj:invoke');
    assert.equal(handlers.size, 1);
    assert.equal(typeof handlers.get('hj:invoke'), 'function');
    const handler = handlers.get('hj:invoke');

    const blocked = await handler({ trusted: false }, { channel: 'services.list', payload: {} });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, 'FORBIDDEN');

    const info = await handler({ trusted: true }, { channel: 'app.info', payload: {} });
    assert.equal(info.ok, true);
    assert.equal(info.info.backend, 'node');
    assert.equal(info.info.electron, false);

    const unknown = await handler({ trusted: true }, { channel: 'nope', payload: {} });
    assert.equal(unknown.code, 'UNKNOWN_OPERATION');

    registration.unregister();
    assert.equal(handlers.size, 0);
    registration.unregister();

    assert.throws(() => registerIpcHandlers({ ipcMain: null, operations: app.operations }), /ipcMain\.handle is required/);
    assert.throws(() => registerIpcHandlers({ operations: app.operations }), /ipcMain\.handle is required/);

    const custom = registerIpcHandlers({
      ipcMain: fakeIpcMain,
      channel: 'custom:channel',
      operations: app.operations,
      isTrustedSender: () => true
    });
    assert.equal(custom.channel, 'custom:channel');
    assert.ok(handlers.has('custom:channel'));
    assert.equal((await handlers.get('custom:channel')({}, { channel: 'app.health' })).status, 'ready');
    custom.unregister();
    assert.equal(handlers.size, 0);
  } finally {
    if (app) app.close();
    removeDir(tmp);
  }
});

test('task window controller opens a separate secure window, restores it when minimized, closes and reopens it', async () => {
  const { createTaskWindowController, TASK_WINDOW_TITLE, TASK_CHANNELS, TASK_INVOKE_ALLOWLIST } = require('../backend/taskWindow');
  for (const ch of ['browser.status', 'browser.layout', 'browser.home', 'browser.openLogin', 'workflow.status', 'workflow.pause', 'workflow.resume', 'workflow.stop', 'workflow.confirmPublish', 'workflow.declinePublish', 'auth.status']) {
    assert.ok(TASK_INVOKE_ALLOWLIST.includes(ch), 'allowlist should include ' + ch);
  }
  for (const ch of ['listings.create', 'listings.delete', 'listings.update', 'settings.set', 'chrome.delete', 'db.restore', 'services.save']) {
    assert.ok(!TASK_INVOKE_ALLOWLIST.includes(ch), 'allowlist must not include ' + ch);
  }
  const handlers = new Map();
  const ipcMain = {
    handle(channel, fn) { handlers.set(channel, fn); },
    removeHandler(channel) { handlers.delete(channel); }
  };
  const windows = [];
  class FakeWebContents {
    constructor() {
      this.sent = [];
      this.events = {};
      this.session = { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} };
    }
    send(channel, state) { this.sent.push({ channel, state }); }
    setWindowOpenHandler() {}
    on(event, fn) { (this.events[event] = this.events[event] || []).push(fn); }
    emit(event, ...args) { (this.events[event] || []).forEach(fn => fn(...args)); }
  }
  class FakeBrowserWindow {
    constructor(options) {
      this.options = options;
      this.webContents = new FakeWebContents();
      this.destroyed = false;
      this.minimized = false;
      this.visible = false;
      this.focused = false;
      this.shown = 0;
      this.restored = 0;
      this.events = {};
      windows.push(this);
    }
    isDestroyed() { return this.destroyed; }
    isMinimized() { return this.minimized; }
    isVisible() { return this.visible; }
    minimize() { this.minimized = true; }
    restore() { this.minimized = false; this.restored++; }
    show() { this.visible = true; this.shown++; }
    focus() { this.focused = true; }
    setMenuBarVisibility() {}
    on(event, fn) {
      if (event === 'closed') this.events.closed = fn;
    }
    once(event, fn) {
      if (event === 'ready-to-show') this.events.readyToShow = fn;
    }
    async loadURL(url) {
      this.url = url;
      if (this.events.readyToShow) this.events.readyToShow();
      this.webContents.emit('did-finish-load');
    }
    destroy() {
      this.destroyed = true;
      if (this.events.closed) this.events.closed();
    }
  }
  const origin = 'http://127.0.0.1:5555';
  const parent = { isDestroyed: () => false };
  const invoked = [];
  const invokeOperation = async (channel, payload) => {
    invoked.push({ channel, payload });
    if (channel === 'workflow.status') return { workflow: { active: false, status: 'idle' }, browser: { status: 'not_started' } };
    if (channel === 'browser.layout') throw Object.assign(new Error('Browser panel is not available.'), { code: 'DESKTOP_REQUIRED', statusCode: 409 });
    if (channel === 'auth.status') throw new Error('secret internal detail');
    return { ok: true };
  };
  const controller = createTaskWindowController({
    BrowserWindow: FakeBrowserWindow,
    ipcMain,
    origin,
    preload: 'C:/fake/taskPreload.js',
    headless: false,
    showWindow: true,
    logger: { info() {}, warn() {}, error() {} },
    getParentWindow: () => parent,
    invokeOperation
  });
  try {
    assert.equal(handlers.size, 4);
    assert.equal(typeof handlers.get(TASK_CHANNELS.invoke), 'function');
    const initial = {
      accounts: { total: 1, authenticated: 0, officialAuthConfigured: false, officialAuthLabel: 'Not configured', items: [{ id: 'ACC-1001', name: 'Alpha', username: 'alpha', connection: 'Not Authenticated' }] },
      activity: [{ time: '10:00:00', level: 'info', message: 'Import Accounts clicked.' }],
      task: { active: true, name: 'Browser-Connected Listing Workflow', status: 'running', listingNumber: '1 of 2', browserStatus: 'Connected — live page loaded', stage: 'Enter Title', completed: 0, pending: 2, progress: 30, detail: 'Entering the title…', error: '' }
    };
    const opened = await controller.open(initial);
    assert.equal(opened.opened, true);
    assert.equal(opened.reused, false);
    assert.equal(opened.visible, true);
    assert.equal(windows.length, 1);
    const win = controller.getWindow();
    assert.ok(win instanceof FakeBrowserWindow);
    assert.equal(win.options.title, TASK_WINDOW_TITLE);
    assert.equal(TASK_WINDOW_TITLE, 'Task in Progress');
    assert.equal(win.options.resizable, true);
    assert.equal(win.options.movable, true);
    assert.equal(win.options.minimizable, true);
    assert.equal(win.options.maximizable, true);
    assert.equal(win.options.parent, parent);
    assert.equal(win.options.webPreferences.sandbox, true);
    assert.equal(win.options.webPreferences.contextIsolation, true);
    assert.equal(win.options.webPreferences.nodeIntegration, false);
    assert.equal(win.options.webPreferences.webviewTag, false);
    assert.equal(win.options.webPreferences.backgroundThrottling, false);
    assert.equal(win.url, origin + '/task-window.html');
    assert.equal(win.visible, true);
    assert.equal(win.focused, true);
    const firstSent = win.webContents.sent[win.webContents.sent.length - 1].state;
    assert.equal(firstSent.task.name, 'Browser-Connected Listing Workflow');
    assert.equal(firstSent.task.listingNumber, '1 of 2');
    assert.equal(firstSent.task.browserStatus, 'Connected — live page loaded');
    assert.equal(firstSent.task.stage, 'Enter Title');
    assert.equal(firstSent.task.completed, 0);
    assert.equal(firstSent.task.pending, 2);
    assert.equal(firstSent.accounts, undefined, 'task state must not carry placeholder account sections');
    assert.equal(firstSent.activity, undefined, 'task state must not carry placeholder activity');

    controller.update({
      task: { active: true, name: 'Browser-Connected Listing Workflow', status: 'error', listingNumber: '1 of 2', browserStatus: 'Browser error', stage: 'Error', completed: 0, pending: 2, progress: 10, detail: 'Unsupported listing file type.', error: 'Unsupported file type.' },
      accounts: initial.accounts,
      activity: []
    });
    const pushed = win.webContents.sent[win.webContents.sent.length - 1];
    assert.equal(pushed.channel, TASK_CHANNELS.state);
    assert.equal(pushed.state.task.status, 'error');
    assert.equal(pushed.state.task.progress, 10);
    assert.equal(pushed.state.task.error, 'Unsupported file type.');

    const getState = handlers.get(TASK_CHANNELS.get);
    const blockedGet = getState({ sender: {}, senderFrame: { url: origin + '/task-window.html', parent: null } });
    assert.equal(blockedGet.code, 'FORBIDDEN');
    const trustedEvent = { sender: win.webContents, senderFrame: { url: origin + '/task-window.html', parent: null } };
    const got = getState(trustedEvent);
    assert.equal(got.ok, true);
    assert.equal(got.state.task.name, 'Browser-Connected Listing Workflow');
    assert.equal(got.state.task.status, 'error');

    const minimizeRes = handlers.get(TASK_CHANNELS.minimize)(trustedEvent);
    assert.equal(minimizeRes.ok, true);
    assert.equal(win.isMinimized(), true);

    const invokeHandler = handlers.get(TASK_CHANNELS.invoke);
    assert.equal((await invokeHandler({ sender: {}, senderFrame: { url: origin + '/task-window.html', parent: null } }, { channel: 'workflow.status', payload: {} })).code, 'FORBIDDEN');
    assert.equal((await invokeHandler({ sender: win.webContents, senderFrame: { url: origin + '/index.html', parent: null } }, { channel: 'workflow.status', payload: {} })).code, 'FORBIDDEN');
    for (const channel of ['listings.delete', 'listings.create', 'settings.set', 'nope', '', null]) {
      const denied = await invokeHandler(trustedEvent, { channel, payload: {} });
      assert.equal(denied.ok, false);
      assert.equal(denied.code, 'FORBIDDEN');
      assert.equal(denied.statusCode, 403);
    }
    for (const payload of ['text', 42, true, [1, 2]]) {
      const bad = await invokeHandler(trustedEvent, { channel: 'workflow.status', payload });
      assert.equal(bad.ok, false);
      assert.equal(bad.code, 'VALIDATION_ERROR');
      assert.equal(bad.statusCode, 400);
    }
    assert.equal(invoked.length, 0, 'blocked invokes must never reach backend operations');
    const wf = await invokeHandler(trustedEvent, { channel: 'workflow.status', payload: {} });
    assert.equal(wf.ok, true);
    assert.equal(wf.workflow.status, 'idle');
    assert.equal(invoked[invoked.length - 1].channel, 'workflow.status');
    const layoutErr = await invokeHandler(trustedEvent, { channel: 'browser.layout', payload: { x: 0, y: 0, width: 100, height: 100 } });
    assert.equal(layoutErr.ok, false);
    assert.equal(layoutErr.code, 'DESKTOP_REQUIRED');
    assert.equal(layoutErr.statusCode, 409);
    const internal = await invokeHandler(trustedEvent, { channel: 'auth.status', payload: {} });
    assert.equal(internal.ok, false);
    assert.equal(internal.code, 'INTERNAL_ERROR');
    assert.ok(!internal.error.includes('secret internal detail'), 'internal error details must not leak to the task window');

    const reopenedState = {
      task: { active: true, name: 'Browser-Connected Listing Workflow', status: 'completed', listingNumber: '2 of 2', browserStatus: 'Connected', stage: 'Completed', completed: 2, pending: 0, progress: 100, detail: 'Published 2 of 2 listing(s).', error: '' }
    };
    const restored = await controller.open(reopenedState);
    assert.equal(restored.opened, true);
    assert.equal(restored.reused, true);
    assert.equal(restored.visible, true);
    assert.equal(windows.length, 1, 'minimized task window must be reused, not duplicated');
    assert.equal(win.isMinimized(), false);
    assert.equal(win.restored, 1);
    assert.equal(win.visible, true);
    assert.equal(win.focused, true);
    assert.equal(win.webContents.sent[win.webContents.sent.length - 1].state.task.status, 'completed');
    assert.equal(win.webContents.sent[win.webContents.sent.length - 1].state.task.completed, 2);

    const blockedClose = handlers.get(TASK_CHANNELS.close)({ sender: {}, senderFrame: { url: origin + '/elsewhere.html', parent: null } });
    assert.equal(blockedClose.code, 'FORBIDDEN');
    assert.equal(controller.getWindow(), win);
    const closed = handlers.get(TASK_CHANNELS.close)(trustedEvent);
    assert.equal(closed.ok, true);
    assert.equal(controller.getWindow(), null);
    assert.equal(win.isDestroyed(), true);

    const reopened = await controller.open(reopenedState);
    assert.equal(reopened.opened, true);
    assert.equal(reopened.reused, false);
    assert.equal(windows.length, 2, 'reopening after close must create a fresh task window');
    assert.notEqual(controller.getWindow(), win);
    assert.equal(controller.getWindow().visible, true);
  } finally {
    controller.destroy();
  }
  assert.equal(controller.getWindow(), null);
  assert.equal(handlers.size, 0);
});

run();
