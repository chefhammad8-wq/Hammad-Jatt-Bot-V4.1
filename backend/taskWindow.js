'use strict';

const TASK_WINDOW_TITLE = 'Task in Progress';
const TASK_WINDOW_PAGE = '/task-window.html';
const TASK_CHANNELS = Object.freeze({
  get: 'hj:task-window:get',
  close: 'hj:task-window:close',
  minimize: 'hj:task-window:minimize',
  invoke: 'hj:task-window:invoke',
  state: 'hj:task-window:state'
});

const TASK_STATUSES = ['idle', 'running', 'paused', 'awaiting_confirmation', 'completed', 'manual', 'error', 'stopped'];
const MAX_LISTINGS = 100000;

// Operations the Task in Progress window may call through hjTask.invoke. Listing editor / queue mutation
// operations are intentionally absent: the task window only drives the embedded browser and the workflow.
const TASK_INVOKE_ALLOWLIST = Object.freeze([
  'browser.status',
  'browser.layout',
  'browser.show',
  'browser.hide',
  'browser.reload',
  'browser.openLogin',
  'browser.navigate',
  'browser.back',
  'browser.forward',
  'browser.home',
  'browser.newTab',
  'browser.closeTab',
  'browser.activateTab',
  'workflow.status',
  'workflow.pause',
  'workflow.resume',
  'workflow.stop',
  'workflow.confirmPublish',
  'workflow.declinePublish',
  'auth.status'
]);

function cleanText(value, max) {
  return String(value === undefined || value === null ? '' : value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ').slice(0, max);
}

function wholeNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function sanitizeTaskState(input) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const taskIn = source.task && typeof source.task === 'object' && !Array.isArray(source.task) ? source.task : {};
  const status = TASK_STATUSES.indexOf(taskIn.status) >= 0 ? taskIn.status : 'idle';
  return {
    updatedAt: new Date().toISOString(),
    task: {
      active: taskIn.active === true,
      name: cleanText(taskIn.name, 120),
      status,
      listingNumber: cleanText(taskIn.listingNumber, 60),
      browserStatus: cleanText(taskIn.browserStatus, 240),
      stage: cleanText(taskIn.stage, 240),
      completed: wholeNumber(taskIn.completed, 0, MAX_LISTINGS, 0),
      pending: wholeNumber(taskIn.pending, 0, MAX_LISTINGS, 0),
      progress: wholeNumber(taskIn.progress, 0, 100, 0),
      detail: cleanText(taskIn.detail, 600),
      error: cleanText(taskIn.error, 600)
    }
  };
}

function createTaskWindowController(options = {}) {
  const BrowserWindow = options.BrowserWindow;
  const ipcMain = options.ipcMain;
  const origin = options.origin;
  const preload = options.preload;
  const headless = options.headless === true;
  const showWindow = options.showWindow === true && !headless;
  const logger = options.logger || null;
  const getParentWindow = typeof options.getParentWindow === 'function' ? options.getParentWindow : () => null;
  const invokeOperation = typeof options.invokeOperation === 'function' ? options.invokeOperation : null;

  if (!BrowserWindow) throw new Error('BrowserWindow is required for the task window controller.');
  if (!ipcMain || typeof ipcMain.handle !== 'function') throw new Error('ipcMain.handle is required for the task window controller.');
  if (!origin) throw new Error('Local origin is required for the task window controller.');
  if (!preload) throw new Error('Task window preload path is required.');

  let taskWindow = null;
  let loadPromise = null;
  let state = sanitizeTaskState({});
  let destroyed = false;
  const taskUrl = origin + TASK_WINDOW_PAGE;

  function log(level, message, details) {
    try { if (logger && typeof logger[level] === 'function') logger[level]('task-window', message, details || {}); } catch (e) {}
  }

  function withinTaskPage(url) {
    try {
      const parsed = new URL(url);
      return parsed.origin === origin && parsed.pathname === TASK_WINDOW_PAGE;
    } catch (e) {
      return false;
    }
  }

  function isTaskSender(event) {
    try {
      if (!taskWindow || taskWindow.isDestroyed()) return false;
      if (!event || event.sender !== taskWindow.webContents) return false;
      const frame = event.senderFrame;
      if (!frame || !frame.url || frame.parent) return false;
      return withinTaskPage(frame.url);
    } catch (e) {
      return false;
    }
  }

  function sendState() {
    if (!taskWindow || taskWindow.isDestroyed()) return;
    try { taskWindow.webContents.send(TASK_CHANNELS.state, state); } catch (e) {}
  }

  function opened() {
    return !!(taskWindow && !taskWindow.isDestroyed());
  }

  function status() {
    return { opened: opened(), state };
  }

  function update(nextState) {
    state = sanitizeTaskState(nextState);
    if (opened()) sendState();
    return { opened: opened(), state };
  }

  function createWindow() {
    const parent = getParentWindow();
    const win = new BrowserWindow({
      width: 1320,
      height: 880,
      minWidth: 960,
      minHeight: 640,
      show: false,
      frame: false,
      resizable: true,
      movable: true,
      minimizable: true,
      maximizable: true,
      fullscreenable: false,
      parent: parent && typeof parent.isDestroyed === 'function' && !parent.isDestroyed() ? parent : undefined,
      backgroundColor: '#020b1a',
      title: TASK_WINDOW_TITLE,
      autoHideMenuBar: true,
      webPreferences: {
        preload,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        nodeIntegrationInSubFrames: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
        spellcheck: false,
        backgroundThrottling: false
      }
    });
    taskWindow = win;
    try { win.setMenuBarVisibility(false); } catch (e) {}
    try { win.webContents.setWindowOpenHandler(() => ({ action: 'deny' })); } catch (e) {}
    win.webContents.on('will-navigate', (event, url) => {
      if (!withinTaskPage(url)) event.preventDefault();
    });
    win.webContents.on('will-attach-webview', event => { event.preventDefault(); });
    try {
      win.webContents.session.setPermissionRequestHandler((wc, permission, callback) => callback(false));
      win.webContents.session.setPermissionCheckHandler(() => false);
    } catch (e) {}
    win.once('ready-to-show', () => {
      if (!showWindow || !taskWindow || taskWindow !== win || win.isDestroyed()) return;
      try { win.show(); win.focus(); } catch (e) {}
    });
    win.webContents.on('did-finish-load', () => {
      if (taskWindow === win) sendState();
    });
    win.webContents.on('render-process-gone', (event, details) => {
      log('error', 'Task window renderer exited unexpectedly.', { reason: details && details.reason });
    });
    win.on('closed', () => {
      if (taskWindow === win) {
        taskWindow = null;
        loadPromise = null;
      }
    });
    loadPromise = win.loadURL(taskUrl).catch(err => {
      log('error', 'Could not load the task window.', { error: err && err.message });
      try { if (!win.isDestroyed()) win.destroy(); } catch (e) {}
      if (taskWindow === win) {
        taskWindow = null;
        loadPromise = null;
      }
      throw err;
    });
    return win;
  }

  // Synchronous: returns the live task window, creating it (and starting the page load) when needed.
  // Used by the embedded browser host so browser operations never depend on the dashboard window.
  function ensureWindow() {
    if (destroyed) return null;
    if (opened()) return taskWindow;
    return createWindow();
  }

  async function open(nextState) {
    if (destroyed) throw new Error('Task window controller has been shut down.');
    if (nextState !== undefined) state = sanitizeTaskState(nextState);
    if (opened()) {
      if (showWindow) {
        try {
          if (taskWindow.isMinimized()) taskWindow.restore();
          taskWindow.show();
          taskWindow.focus();
        } catch (e) {}
      }
      sendState();
      return { opened: true, reused: true, visible: taskWindow.isVisible(), state };
    }
    const win = createWindow();
    const pending = loadPromise;
    try {
      await pending;
    } catch (err) {
      throw err;
    }
    if (taskWindow === win && !win.isDestroyed()) sendState();
    return { opened: opened(), reused: false, visible: opened() ? win.isVisible() : false, state };
  }

  function close() {
    if (!opened()) return { closed: false };
    try { taskWindow.destroy(); } catch (e) {}
    taskWindow = null;
    loadPromise = null;
    return { closed: true };
  }

  function blocked(event, label) {
    log('warn', 'Blocked ' + label + ' request from an untrusted sender.');
    return { ok: false, error: 'Request blocked: untrusted sender.', code: 'FORBIDDEN', statusCode: 403 };
  }

  async function handleInvoke(event, request) {
    if (!isTaskSender(event)) return blocked(event, 'task window operation');
    const body = request && typeof request === 'object' && !Array.isArray(request) ? request : {};
    const channel = typeof body.channel === 'string' ? body.channel : '';
    if (!channel || TASK_INVOKE_ALLOWLIST.indexOf(channel) < 0) {
      log('warn', 'Blocked a Task in Progress window operation.', { channel: String(channel).slice(0, 80) });
      return { ok: false, error: 'This operation is not available from the Task in Progress window.', code: 'FORBIDDEN', statusCode: 403 };
    }
    if (body.payload !== undefined && body.payload !== null && (typeof body.payload !== 'object' || Array.isArray(body.payload))) {
      return { ok: false, error: 'Request payload must be an object.', code: 'VALIDATION_ERROR', statusCode: 400 };
    }
    if (!invokeOperation) {
      return { ok: false, error: 'Backend operations are not available.', code: 'INTERNAL_ERROR', statusCode: 500 };
    }
    const payload = body.payload === undefined || body.payload === null ? {} : body.payload;
    try {
      const data = await invokeOperation(channel, payload);
      return Object.assign({ ok: true }, data && typeof data === 'object' && !Array.isArray(data) ? data : {});
    } catch (err) {
      if (err && typeof err.statusCode === 'number' && err.code) {
        return { ok: false, error: String(err.message || 'Operation failed.'), code: String(err.code), statusCode: err.statusCode };
      }
      log('error', 'Unexpected Task in Progress window operation error.', { channel, error: err && err.message ? String(err.message) : String(err) });
      return { ok: false, error: 'Unexpected backend error. Details were written to the error log.', code: 'INTERNAL_ERROR', statusCode: 500 };
    }
  }

  ipcMain.handle(TASK_CHANNELS.get, event => {
    if (!isTaskSender(event)) return blocked(event, 'task window state');
    return { ok: true, state };
  });
  ipcMain.handle(TASK_CHANNELS.close, event => {
    if (!isTaskSender(event)) return blocked(event, 'task window close');
    close();
    return { ok: true };
  });
  ipcMain.handle(TASK_CHANNELS.minimize, event => {
    if (!isTaskSender(event)) return blocked(event, 'task window minimize');
    if (opened()) {
      try { taskWindow.minimize(); } catch (e) {}
    }
    return { ok: true };
  });
  ipcMain.handle(TASK_CHANNELS.invoke, handleInvoke);

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    for (const channel of [TASK_CHANNELS.get, TASK_CHANNELS.close, TASK_CHANNELS.minimize, TASK_CHANNELS.invoke]) {
      try { ipcMain.removeHandler(channel); } catch (e) {}
    }
    close();
  }

  return {
    open,
    ensureWindow,
    update,
    status,
    close,
    destroy,
    getWindow() { return opened() ? taskWindow : null; },
    normalizeState: sanitizeTaskState,
    channels: TASK_CHANNELS
  };
}

module.exports = {
  TASK_WINDOW_TITLE,
  TASK_WINDOW_PAGE,
  TASK_CHANNELS,
  TASK_INVOKE_ALLOWLIST,
  sanitizeTaskState,
  createTaskWindowController
};
