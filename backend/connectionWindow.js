'use strict';

const CONNECTION_WINDOW_TITLE = 'Account Connection';
const CONNECTION_WINDOW_PAGE = '/connection-window.html';
const CONNECTION_CHANNELS = Object.freeze({
  get: 'hj:connection-window:get',
  close: 'hj:connection-window:close',
  minimize: 'hj:connection-window:minimize',
  invoke: 'hj:connection-window:invoke',
  state: 'hj:connection-window:state'
});

// The Account Connection window may only drive the official sign-in service. Cookie import, listing
// editing, file access and browser-session operations are intentionally absent from this allowlist.
const CONNECTION_INVOKE_ALLOWLIST = Object.freeze([
  'auth.status',
  'auth.start',
  'auth.poll',
  'auth.cancel',
  'auth.disconnect'
]);

function cleanText(value, max) {
  return String(value === undefined || value === null ? '' : value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ').slice(0, max);
}

function sanitizeConnectionState(input) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  return {
    updatedAt: new Date().toISOString(),
    accountId: cleanText(source.accountId, 64)
  };
}

function createConnectionWindowController(options = {}) {
  const BrowserWindow = options.BrowserWindow;
  const ipcMain = options.ipcMain;
  const origin = options.origin;
  const preload = options.preload;
  const headless = options.headless === true;
  const showWindow = options.showWindow === true && !headless;
  const logger = options.logger || null;
  const getParentWindow = typeof options.getParentWindow === 'function' ? options.getParentWindow : () => null;
  const invokeOperation = typeof options.invokeOperation === 'function' ? options.invokeOperation : null;

  if (!BrowserWindow) throw new Error('BrowserWindow is required for the connection window controller.');
  if (!ipcMain || typeof ipcMain.handle !== 'function') throw new Error('ipcMain.handle is required for the connection window controller.');
  if (!origin) throw new Error('Local origin is required for the connection window controller.');
  if (!preload) throw new Error('Connection window preload path is required.');

  let connectionWindow = null;
  let loadPromise = null;
  let state = sanitizeConnectionState({});
  let destroyed = false;
  const pageUrl = origin + CONNECTION_WINDOW_PAGE;

  function log(level, message, details) {
    try { if (logger && typeof logger[level] === 'function') logger[level]('connection-window', message, details || {}); } catch (e) {}
  }

  function withinPage(url) {
    try {
      const parsed = new URL(url);
      return parsed.origin === origin && parsed.pathname === CONNECTION_WINDOW_PAGE;
    } catch (e) {
      return false;
    }
  }

  function isWindowSender(event) {
    try {
      if (!connectionWindow || connectionWindow.isDestroyed()) return false;
      if (!event || event.sender !== connectionWindow.webContents) return false;
      const frame = event.senderFrame;
      if (!frame || !frame.url || frame.parent) return false;
      return withinPage(frame.url);
    } catch (e) {
      return false;
    }
  }

  function sendState() {
    if (!connectionWindow || connectionWindow.isDestroyed()) return;
    try { connectionWindow.webContents.send(CONNECTION_CHANNELS.state, state); } catch (e) {}
  }

  function opened() {
    return !!(connectionWindow && !connectionWindow.isDestroyed());
  }

  function status() {
    return { opened: opened(), state };
  }

  function createWindow() {
    const parent = getParentWindow();
    const win = new BrowserWindow({
      width: 880,
      height: 800,
      minWidth: 640,
      minHeight: 560,
      show: false,
      frame: false,
      resizable: true,
      movable: true,
      minimizable: true,
      maximizable: true,
      fullscreenable: false,
      parent: parent && typeof parent.isDestroyed === 'function' && !parent.isDestroyed() ? parent : undefined,
      backgroundColor: '#020b1a',
      title: CONNECTION_WINDOW_TITLE,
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
        spellcheck: false
      }
    });
    connectionWindow = win;
    try { win.setMenuBarVisibility(false); } catch (e) {}
    try { win.webContents.setWindowOpenHandler(() => ({ action: 'deny' })); } catch (e) {}
    win.webContents.on('will-navigate', (event, url) => {
      if (!withinPage(url)) event.preventDefault();
    });
    win.webContents.on('will-attach-webview', event => { event.preventDefault(); });
    try {
      win.webContents.session.setPermissionRequestHandler((wc, permission, callback) => callback(false));
      win.webContents.session.setPermissionCheckHandler(() => false);
    } catch (e) {}
    win.once('ready-to-show', () => {
      if (!showWindow || !connectionWindow || connectionWindow !== win || win.isDestroyed()) return;
      try { win.show(); win.focus(); } catch (e) {}
    });
    win.webContents.on('did-finish-load', () => {
      if (connectionWindow === win) sendState();
    });
    win.webContents.on('render-process-gone', (event, details) => {
      log('error', 'Connection window renderer exited unexpectedly.', { reason: details && details.reason });
    });
    win.on('closed', () => {
      if (connectionWindow === win) {
        connectionWindow = null;
        loadPromise = null;
      }
    });
    loadPromise = win.loadURL(pageUrl).catch(err => {
      log('error', 'Could not load the connection window.', { error: err && err.message });
      try { if (!win.isDestroyed()) win.destroy(); } catch (e) {}
      if (connectionWindow === win) {
        connectionWindow = null;
        loadPromise = null;
      }
      throw err;
    });
    return win;
  }

  async function open(nextState) {
    if (destroyed) throw new Error('Connection window controller has been shut down.');
    if (nextState !== undefined) state = sanitizeConnectionState(nextState);
    if (opened()) {
      if (showWindow) {
        try {
          if (connectionWindow.isMinimized()) connectionWindow.restore();
          connectionWindow.show();
          connectionWindow.focus();
        } catch (e) {}
      }
      sendState();
      return { opened: true, reused: true, visible: connectionWindow.isVisible(), state };
    }
    const win = createWindow();
    try {
      await loadPromise;
    } catch (err) {
      throw err;
    }
    if (connectionWindow === win && !win.isDestroyed()) sendState();
    return { opened: opened(), reused: false, visible: opened() ? win.isVisible() : false, state };
  }

  function close() {
    if (!opened()) return { closed: false };
    try { connectionWindow.destroy(); } catch (e) {}
    connectionWindow = null;
    loadPromise = null;
    return { closed: true };
  }

  function blocked(label) {
    log('warn', 'Blocked ' + label + ' request from an untrusted sender.');
    return { ok: false, error: 'Request blocked: untrusted sender.', code: 'FORBIDDEN', statusCode: 403 };
  }

  async function handleInvoke(event, request) {
    if (!isWindowSender(event)) return blocked('connection window operation');
    const body = request && typeof request === 'object' && !Array.isArray(request) ? request : {};
    const channel = typeof body.channel === 'string' ? body.channel : '';
    if (!channel || CONNECTION_INVOKE_ALLOWLIST.indexOf(channel) < 0) {
      log('warn', 'Blocked an Account Connection window operation.', { channel: String(channel).slice(0, 80) });
      return { ok: false, error: 'This operation is not available from the Account Connection window.', code: 'FORBIDDEN', statusCode: 403 };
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
      log('error', 'Unexpected Account Connection window operation error.', { channel, error: err && err.message ? String(err.message) : String(err) });
      return { ok: false, error: 'Unexpected backend error. Details were written to the error log.', code: 'INTERNAL_ERROR', statusCode: 500 };
    }
  }

  ipcMain.handle(CONNECTION_CHANNELS.get, event => {
    if (!isWindowSender(event)) return blocked('connection window state');
    return { ok: true, state };
  });
  ipcMain.handle(CONNECTION_CHANNELS.close, event => {
    if (!isWindowSender(event)) return blocked('connection window close');
    close();
    return { ok: true };
  });
  ipcMain.handle(CONNECTION_CHANNELS.minimize, event => {
    if (!isWindowSender(event)) return blocked('connection window minimize');
    if (opened()) {
      try { connectionWindow.minimize(); } catch (e) {}
    }
    return { ok: true };
  });
  ipcMain.handle(CONNECTION_CHANNELS.invoke, handleInvoke);

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    for (const channel of [CONNECTION_CHANNELS.get, CONNECTION_CHANNELS.close, CONNECTION_CHANNELS.minimize, CONNECTION_CHANNELS.invoke]) {
      try { ipcMain.removeHandler(channel); } catch (e) {}
    }
    close();
  }

  return {
    open,
    status,
    close,
    destroy,
    getWindow() { return opened() ? connectionWindow : null; },
    normalizeState: sanitizeConnectionState,
    channels: CONNECTION_CHANNELS
  };
}

module.exports = {
  CONNECTION_WINDOW_TITLE,
  CONNECTION_WINDOW_PAGE,
  CONNECTION_CHANNELS,
  CONNECTION_INVOKE_ALLOWLIST,
  sanitizeConnectionState,
  createConnectionWindowController
};
