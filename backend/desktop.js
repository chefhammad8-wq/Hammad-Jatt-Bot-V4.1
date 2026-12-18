'use strict';

const path = require('path');
const { createApplication, APP_VERSION, APP_NAME } = require('./app');
const { createHttpServer, HOST } = require('./server');
const { createTaskWindowController } = require('./taskWindow');
const { createConnectionWindowController } = require('./connectionWindow');
const { createBrowserPanelController } = require('./browserPanel');
const { registerIpcHandlers } = require('../ipc/ipcHandlers');

function listenLocal(server) {
  return new Promise((resolve, reject) => {
    const onError = err => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      const address = server.address();
      resolve(address && typeof address === 'object' ? address.port : 0);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(0, HOST);
  });
}

function closeServer(server) {
  return new Promise(resolve => {
    if (!server) return resolve();
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    try { server.close(finish); } catch (e) { finish(); }
    setTimeout(finish, 1500).unref();
  });
}

function isWithinOrigin(url, origin) {
  try { return new URL(url).origin === origin; } catch (e) { return false; }
}

async function startDesktop(options = {}) {
  const electron = options.electron || require('electron');
  const app = electron.app;
  const BrowserWindow = electron.BrowserWindow;
  const ipcMain = electron.ipcMain;
  const dialog = electron.dialog;
  const headless = options.headless === true || process.env.HJBOT_HEADLESS === '1';
  const showWindow = options.showWindow !== false && !headless;

  if (!app.requestSingleInstanceLock()) {
    try { app.quit(); } catch (e) {}
    return null;
  }
  await app.whenReady();

  const projectRoot = path.resolve(options.projectRoot || path.resolve(__dirname, '..'));
  let packaged = false;
  try { packaged = app.isPackaged === true; } catch (e) { packaged = false; }
  const userDataBase = packaged ? app.getPath('userData') : null;
  const dataDir = options.dataDir || process.env.HJBOT_DATA_DIR || (packaged ? path.join(userDataBase, 'data') : undefined);
  const logsDir = options.logsDir || process.env.HJBOT_LOGS_DIR || (packaged ? path.join(userDataBase, 'logs') : undefined);
  const openExternal = url => {
    try {
      if (!/^https:\/\//i.test(String(url || ''))) return Promise.reject(new Error('Only https addresses can be opened externally.'));
      const shell = electron.shell;
      if (!shell || typeof shell.openExternal !== 'function') return Promise.reject(new Error('System browser is not available.'));
      const result = shell.openExternal(String(url));
      return result && typeof result.then === 'function' ? result : Promise.resolve();
    } catch (err) {
      return Promise.reject(err);
    }
  };
  let appCtx;
  try {
    appCtx = createApplication({
      projectRoot,
      dataDir,
      logsDir,
      openExternal,
      authConfigFile: options.authConfigFile,
      authEnv: options.authEnv,
      publishingConfigFile: options.publishingConfigFile,
      publishingEnv: options.publishingEnv,
      aiConfigFile: options.aiConfigFile,
      aiEnv: options.aiEnv,
      fetchImpl: options.fetchImpl,
      browserBaseUrl: options.browserBaseUrl
    });
  } catch (err) {
    const message = err && err.message ? err.message : String(err);
    console.error('HAMMAD JATT BOT desktop could not initialize: ' + message);
    if (!headless && dialog && typeof dialog.showErrorBox === 'function') {
      dialog.showErrorBox(APP_NAME, 'The application backend could not start.\n\n' + message);
    }
    try { app.quit(); } catch (e) {}
    throw err;
  }
  appCtx.isElectron = true;
  const logger = appCtx.logger;

  if (electron.Menu && typeof electron.Menu.setApplicationMenu === 'function') {
    try { electron.Menu.setApplicationMenu(null); } catch (e) {}
  }

  const server = createHttpServer(appCtx, { projectRoot });
  let port;
  try {
    port = await listenLocal(server);
  } catch (err) {
    try { appCtx.close(); } catch (e) {}
    throw err;
  }
  const origin = 'http://' + HOST + ':' + port;
  const preload = path.join(__dirname, 'preload.js');
  const taskPreload = path.join(__dirname, 'taskPreload.js');
  const connectionPreload = path.join(__dirname, 'connectionPreload.js');
  let mainWindow = null;
  let taskWindow = null;
  let connectionWindow = null;
  let ipc = null;
  let shutdownPromise = null;

  function isTrustedSender(event) {
    try {
      if (!mainWindow || mainWindow.isDestroyed()) return false;
      if (!event || event.sender !== mainWindow.webContents) return false;
      const frame = event.senderFrame;
      if (!frame || !frame.url) return false;
      if (!isWithinOrigin(frame.url, origin)) return false;
      if (frame.parent) return false;
      return true;
    } catch (err) {
      return false;
    }
  }

  taskWindow = createTaskWindowController({
    BrowserWindow,
    ipcMain,
    origin,
    preload: taskPreload,
    headless,
    showWindow,
    logger,
    getParentWindow: () => mainWindow,
    invokeOperation: (channel, payload) => appCtx.operations.invoke(channel, payload)
  });
  appCtx.taskWindow = taskWindow;

  connectionWindow = createConnectionWindowController({
    BrowserWindow,
    ipcMain,
    origin,
    preload: connectionPreload,
    headless,
    showWindow,
    logger,
    getParentWindow: () => mainWindow,
    invokeOperation: (channel, payload) => appCtx.operations.invoke(channel, payload)
  });
  appCtx.connectionWindow = connectionWindow;

  // The embedded Marketplace browser lives in the separate Task in Progress window, never in the dashboard.
  const browserPanel = createBrowserPanelController({
    electron,
    getWindow: () => taskWindow.ensureWindow(),
    logger,
    baseUrl: options.browserBaseUrl || process.env.HJBOT_FB_BASE_URL || undefined
  });
  appCtx.browserPanel = browserPanel;
  appCtx.workflow.setDriver(browserPanel);

  ipc = registerIpcHandlers({
    ipcMain,
    operations: appCtx.operations,
    isTrustedSender,
    logger
  });

  function createWindow() {
    const win = new BrowserWindow({
      width: 1440,
      height: 960,
      minWidth: 1024,
      minHeight: 700,
      show: showWindow,
      backgroundColor: '#020b1a',
      title: APP_NAME,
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
    win.setMenuBarVisibility(false);
    try { win.webContents.setWindowOpenHandler(() => ({ action: 'deny' })); } catch (e) {}
    win.webContents.on('will-navigate', (event, url) => {
      if (!isWithinOrigin(url, origin)) event.preventDefault();
    });
    win.webContents.on('will-attach-webview', event => { event.preventDefault(); });
    try {
      win.webContents.session.setPermissionRequestHandler((wc, permission, callback) => callback(false));
      win.webContents.session.setPermissionCheckHandler(() => false);
    } catch (e) {}
    win.webContents.on('render-process-gone', (event, details) => {
      try {
        logger.error('desktop', 'Renderer process exited unexpectedly.', { reason: details && details.reason, exitCode: details && details.exitCode });
        appCtx.reports.recordError({
          source: 'desktop', action: 'renderer_gone',
          message: 'Renderer process exited: ' + (details && details.reason ? details.reason : 'unknown'),
          details: { exitCode: details && details.exitCode }
        });
      } catch (e) {}
    });
    win.on('closed', () => {
      if (mainWindow === win) mainWindow = null;
    });
    return win;
  }

  async function shutdown() {
    if (shutdownPromise) return shutdownPromise;
    shutdownPromise = (async () => {
      try { browserPanel.destroy(); } catch (e) {}
      try { if (connectionWindow) connectionWindow.destroy(); } catch (e) {}
      try { if (taskWindow) taskWindow.destroy(); } catch (e) {}
      try { if (ipc) ipc.unregister(); } catch (e) {}
      try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.destroy(); } catch (e) {}
      mainWindow = null;
      await closeServer(server);
      try { appCtx.close(); } catch (e) {}
    })();
    return shutdownPromise;
  }

  mainWindow = createWindow();
  try {
    await mainWindow.loadURL(origin + '/');
  } catch (err) {
    logger.error('desktop', 'Could not load the dashboard window.', { error: err && err.message });
    await shutdown();
    throw err;
  }
  if (showWindow) {
    try { mainWindow.show(); } catch (e) {}
  }

  app.on('activate', () => {
    if (!mainWindow && !shutdownPromise) {
      mainWindow = createWindow();
      mainWindow.loadURL(origin + '/').catch(() => {});
    }
  });
  let cleanedUp = false;
  const cleanupOnce = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    try { if (ipc) ipc.unregister(); } catch (e) {}
    try { if (appCtx) appCtx.close(); } catch (e) {}
  };
  app.on('before-quit', cleanupOnce);
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  appCtx.reports.record({
    category: 'app', action: 'desktop_app_start', entityType: 'application', entityId: 'electron',
    message: 'Desktop window started (' + APP_VERSION + ').',
    details: { version: APP_VERSION, port, headless }
  });

  return {
    app,
    electron,
    appCtx,
    server,
    origin,
    port,
    getWindow() { return mainWindow; },
    getTaskWindow() { return taskWindow ? taskWindow.getWindow() : null; },
    getConnectionWindow() { return connectionWindow ? connectionWindow.getWindow() : null; },
    getBrowserPanel() { return browserPanel; },
    taskWindow,
    connectionWindow,
    browserPanel,
    shutdown
  };
}

function runDesktop() {
  const electron = require('electron');
  const { app } = electron;
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  let desktop = null;
  app.on('second-instance', () => {
    if (!desktop) return;
    const win = desktop.getWindow();
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  });
  process.on('uncaughtException', err => {
    try { console.error('HAMMAD JATT BOT unexpected error: ' + (err && err.stack ? err.stack : err)); } catch (e) {}
  });
  startDesktop({ electron, projectRoot: path.resolve(__dirname, '..') })
    .then(ctx => { desktop = ctx; })
    .catch(err => {
      try { console.error('HAMMAD JATT BOT desktop failed to start: ' + (err && err.message ? err.message : err)); } catch (e) {}
      try { app.quit(); } catch (e) {}
      process.exitCode = 1;
    });
}

module.exports = {
  startDesktop,
  runDesktop
};
