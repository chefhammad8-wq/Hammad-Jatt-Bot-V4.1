'use strict';

const fs = require('fs');
const path = require('path');
const { appError } = require('../utils/errors');

const DEFAULT_FACEBOOK_BASE = 'https://www.facebook.com';
const ACCOUNT_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const LOAD_TIMEOUT_MS = 30000;
const MAX_TABS = 8;
const MIN_BOUNDS = 40;

const INSPECT_SCRIPT = `(function () {
  var path = String(location.pathname || '');
  var login = !!(document.querySelector('input[name="pass"], input[type="password"], #login_form, form[action*="/login"], form[action*="login"]')) || /^\\/(login|checkpoint|two_step_verification|recover)/i.test(path);
  var captcha = !!(document.querySelector('iframe[src*="captcha" i], [data-testid*="captcha" i], #captcha'));
  return { url: String(location.href || ''), title: String(document.title || ''), login: login || captcha };
})()`;

function normalizeBaseUrl(value) {
  const raw = String(value || '').trim() || DEFAULT_FACEBOOK_BASE;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch (err) {
    throw new Error('Invalid browser panel base URL.');
  }
  const host = parsed.hostname.toLowerCase();
  const local = host === '127.0.0.1' || host === 'localhost';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && local)) {
    throw new Error('Browser panel base URL must be https://www.facebook.com (or a local http fixture in tests).');
  }
  return parsed.origin;
}

function isFacebookHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === 'facebook.com' || h.endsWith('.facebook.com') || h === 'fb.com' || h.endsWith('.fb.com') || h === 'meta.com' || h.endsWith('.meta.com');
}

function sanitizeAccountKey(accountId) {
  const id = String(accountId || '');
  if (!ACCOUNT_KEY_RE.test(id)) throw appError(400, 'VALIDATION_ERROR', 'A valid account ID is required for the browser panel.');
  return id;
}

function createBrowserPanelController(options = {}) {
  const electron = options.electron || {};
  const WebContentsView = electron.WebContentsView;
  const getWindow = typeof options.getWindow === 'function' ? options.getWindow : () => null;
  const logger = options.logger || null;
  const baseUrl = normalizeBaseUrl(options.baseUrl || process.env.HJBOT_FB_BASE_URL || DEFAULT_FACEBOOK_BASE);
  const baseOrigin = new URL(baseUrl).origin;
  const isDefaultFacebook = baseOrigin === DEFAULT_FACEBOOK_BASE;

  const tabs = new Map();
  let tabSeq = 0;
  let activeTabId = '';
  let driverTabId = '';
  let preferredAccountKey = '';
  let visible = false;
  let closed = false;
  let requestedBounds = null;
  let appliedBounds = null;
  let attachedWindow = null;
  let hookedWindow = null;
  let lastUpdatedAt = new Date().toISOString();

  function log(level, message, details) {
    try {
      if (logger && typeof logger[level] === 'function') logger[level]('browser-panel', message, details || {});
    } catch (err) { /* logging must never break the browser panel */ }
  }

  function touch() {
    lastUpdatedAt = new Date().toISOString();
  }

  function idleState() {
    return {
      status: 'not_started',
      url: '',
      title: '',
      error: '',
      loading: false,
      canGoBack: false,
      canGoForward: false,
      updatedAt: lastUpdatedAt
    };
  }

  function activeTab() {
    return activeTabId ? (tabs.get(activeTabId) || null) : null;
  }

  function driverTab() {
    const bound = driverTabId ? tabs.get(driverTabId) : null;
    if (bound && bound.view && bound.view.webContents && !bound.view.webContents.isDestroyed()) return bound;
    return activeTab();
  }

  function setTabState(tab, patch) {
    if (!tab || !tabs.has(tab.id)) return;
    tab.state = Object.assign({}, tab.state, patch, { updatedAt: new Date().toISOString() });
    touch();
  }

  function tabSummary(tab) {
    return {
      id: tab.id,
      accountId: tab.accountKey,
      title: tab.state.title || '',
      url: tab.state.url || '',
      status: tab.state.status,
      error: tab.state.error || '',
      loading: !!tab.state.loading,
      active: tab.id === activeTabId,
      canGoBack: !!tab.state.canGoBack,
      canGoForward: !!tab.state.canGoForward
    };
  }

  function current() {
    const tab = activeTab();
    const st = tab ? tab.state : idleState();
    return {
      status: st.status,
      state: st.status,
      url: st.url || '',
      title: st.title || '',
      error: st.error || '',
      accountId: tab ? tab.accountKey : (preferredAccountKey || ''),
      loading: !!st.loading,
      visible: visible,
      docked: !!(tab && tab.view && attachedWindow && !attachedWindow.isDestroyed()),
      embedded: true,
      hasView: !!(tab && tab.view && !tab.view.webContents.isDestroyed()),
      canGoBack: !!st.canGoBack,
      canGoForward: !!st.canGoForward,
      baseUrl,
      bounds: appliedBounds ? Object.assign({}, appliedBounds) : { x: 0, y: 0, width: 0, height: 0 },
      tabs: Array.from(tabs.values()).map(tabSummary),
      activeTabId: activeTabId || '',
      tabCount: tabs.size,
      updatedAt: st.updatedAt || lastUpdatedAt
    };
  }

  function allowedUrl(rawUrl) {
    let parsed;
    try {
      parsed = new URL(String(rawUrl || ''));
    } catch (err) {
      return false;
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    if (parsed.origin === baseOrigin) return true;
    if (isDefaultFacebook && parsed.protocol === 'https:' && isFacebookHost(parsed.hostname)) return true;
    return false;
  }

  function resolveAddress(raw) {
    let text = String(raw === undefined || raw === null ? '' : raw).trim();
    if (!text) throw appError(400, 'VALIDATION_ERROR', 'Enter a Facebook address to open.');
    if (text.length > 2000) throw appError(400, 'VALIDATION_ERROR', 'The address is too long.');
    if (text.startsWith('//')) text = 'https:' + text;
    if (text.startsWith('/')) {
      text = baseOrigin + text;
    } else if (!/^[a-z][a-z0-9+.-]*:/i.test(text)) {
      const baseParsed = new URL(baseUrl);
      const baseHost = baseParsed.host.toLowerCase();
      const lower = text.toLowerCase();
      if (lower === baseHost || lower.startsWith(baseHost + '/')) {
        text = baseParsed.protocol + '//' + text;
      } else if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?(\/|$)/i.test(text)) {
        text = 'https://' + text;
      } else {
        text = baseUrl + '/' + text.replace(/^\/+/, '');
      }
    }
    let parsed;
    try { parsed = new URL(text); } catch (err) { parsed = null; }
    if (!parsed) throw appError(400, 'VALIDATION_ERROR', 'Enter a valid web address.');
    if (!allowedUrl(parsed.toString())) {
      throw appError(400, 'BROWSER_URL_BLOCKED', 'Only Facebook/Meta pages are allowed in the embedded browser.');
    }
    return parsed.toString();
  }

  function clampBounds(b, winWidth, winHeight) {
    const x = Math.max(0, Math.min(Math.round(b.x), Math.max(0, winWidth - 1)));
    const y = Math.max(0, Math.min(Math.round(b.y), Math.max(0, winHeight - 1)));
    const width = Math.max(0, Math.min(Math.round(b.width), winWidth - x));
    const height = Math.max(0, Math.min(Math.round(b.height), winHeight - y));
    return { x, y, width, height };
  }

  function hideView(view) {
    if (!view) return;
    try { view.setBounds({ x: 0, y: 0, width: 0, height: 0 }); } catch (err) {}
    try { if (typeof view.setVisible === 'function') view.setVisible(false); } catch (err) {}
  }

  function layout() {
    const win = attachedWindow;
    if (!win || win.isDestroyed()) return;
    let width = 0;
    let height = 0;
    try {
      const size = win.getContentSize();
      width = Number(size[0]) || 0;
      height = Number(size[1]) || 0;
    } catch (err) {
      return;
    }
    let appliedActive = null;
    for (const tab of tabs.values()) {
      const view = tab.view;
      if (!view || !view.webContents || view.webContents.isDestroyed()) continue;
      const isActive = tab.id === activeTabId;
      const candidate = visible && isActive && requestedBounds ? clampBounds(requestedBounds, width, height) : null;
      if (!candidate || candidate.width < MIN_BOUNDS || candidate.height < MIN_BOUNDS) {
        hideView(view);
        continue;
      }
      try {
        if (typeof view.setVisible === 'function') view.setVisible(true);
        view.setBounds(candidate);
        if (isActive) appliedActive = candidate;
      } catch (err) {
        log('warn', 'Could not position the embedded browser view.', { error: err && err.message });
      }
    }
    appliedBounds = appliedActive;
  }

  function onWindowResize() {
    layout();
  }

  function onWindowClosed(win) {
    if (hookedWindow === win) {
      hookedWindow = null;
      attachedWindow = null;
    }
    for (const tab of tabs.values()) {
      tab.win = null;
      tab.view = null;
    }
    tabs.clear();
    activeTabId = '';
    appliedBounds = null;
    visible = false;
  }

  function hookWindow(win) {
    if (hookedWindow === win) return;
    if (hookedWindow && typeof hookedWindow.removeListener === 'function') {
      try { hookedWindow.removeListener('resize', onWindowResize); } catch (err) {}
    }
    hookedWindow = win;
    attachedWindow = win;
    if (typeof win.on === 'function') win.on('resize', onWindowResize);
    if (typeof win.once === 'function') win.once('closed', () => onWindowClosed(win));
  }

  function disposeTab(tab) {
    if (!tab) return;
    tabs.delete(tab.id);
    if (driverTabId === tab.id) driverTabId = '';
    const view = tab.view;
    tab.view = null;
    if (!view) return;
    const win = tab.win;
    try {
      if (win && !win.isDestroyed() && win.contentView && typeof win.contentView.removeChildView === 'function') {
        win.contentView.removeChildView(view);
      }
    } catch (err) {}
    try { if (view.webContents && !view.webContents.isDestroyed()) view.webContents.close(); } catch (err) {}
  }

  function destroyAllTabs() {
    for (const tab of Array.from(tabs.values())) disposeTab(tab);
    activeTabId = '';
    appliedBounds = null;
  }

  function configureSession(session) {
    try {
      if (typeof session.setPermissionRequestHandler === 'function') {
        session.setPermissionRequestHandler((wc, permission, callback) => callback(false));
      }
      if (typeof session.setPermissionCheckHandler === 'function') {
        session.setPermissionCheckHandler(() => false);
      }
    } catch (err) { /* permission handlers may already exist on a shared partition */ }
  }

  function syncNav(tab) {
    if (!tab || !tab.view || !tab.view.webContents || tab.view.webContents.isDestroyed()) return;
    const wc = tab.view.webContents;
    let back = false;
    let forward = false;
    try {
      const nav = wc.navigationHistory;
      back = !!(nav && typeof nav.canGoBack === 'function' ? nav.canGoBack() : (typeof wc.canGoBack === 'function' && wc.canGoBack()));
      forward = !!(nav && typeof nav.canGoForward === 'function' ? nav.canGoForward() : (typeof wc.canGoForward === 'function' && wc.canGoForward()));
    } catch (err) { back = false; forward = false; }
    if (tab.state.canGoBack !== back || tab.state.canGoForward !== forward) {
      setTabState(tab, { canGoBack: back, canGoForward: forward });
    }
  }

  function hookWebContents(tab, wc) {
    const alive = () => tabs.has(tab.id) && tab.view && tab.view.webContents === wc && !wc.isDestroyed();
    wc.setWindowOpenHandler(details => {
      log('info', 'Blocked a popup from the embedded browser.', { url: String(details && details.url || '').slice(0, 300) });
      return { action: 'deny' };
    });
    const blockDisallowed = (event, url, label) => {
      if (allowedUrl(url)) return;
      try { event.preventDefault(); } catch (err) {}
      if (!alive()) return;
      setTabState(tab, { status: 'blocked', loading: false, error: 'Navigation blocked — only Facebook/Meta pages are allowed in the embedded browser.' });
      log('warn', 'Blocked embedded browser navigation.', { kind: label, url: String(url || '').slice(0, 300) });
    };
    wc.on('will-navigate', (event, url) => blockDisallowed(event, url, 'will-navigate'));
    wc.on('will-redirect', (event, url) => blockDisallowed(event, url, 'will-redirect'));
    wc.on('did-start-loading', () => { if (alive()) setTabState(tab, { loading: true }); });
    wc.on('did-stop-loading', () => { if (alive()) { setTabState(tab, { loading: false }); syncNav(tab); } });
    wc.on('did-start-navigation', (event, url, isInPlace, isMainFrame) => {
      if (!isMainFrame || isInPlace || !alive()) return;
      setTabState(tab, { status: 'loading', url: String(url || ''), loading: true, error: '' });
      syncNav(tab);
    });
    wc.on('did-navigate', (event, url) => {
      if (!alive()) return;
      const next = String(url || '');
      if (allowedUrl(next)) setTabState(tab, { url: next });
      syncNav(tab);
    });
    wc.on('did-navigate-in-page', (event, url, isMainFrame) => {
      if (!alive() || !isMainFrame) return;
      const next = String(url || '');
      if (allowedUrl(next)) setTabState(tab, { url: next });
      syncNav(tab);
    });
    wc.on('did-finish-load', () => {
      if (!alive()) return;
      setTabState(tab, { loading: false, url: String(wc.getURL() || tab.state.url), title: String(wc.getTitle() || tab.state.title) });
      syncNav(tab);
      inspectTab(tab).catch(() => {});
    });
    wc.on('did-fail-load', (event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (isMainFrame === false || errorCode === -3 || !alive()) return;
      const desc = String(errorDescription || 'load failed');
      setTabState(tab, { status: 'error', loading: false, url: String(validatedURL || tab.state.url), error: desc + ' (' + errorCode + ')' });
      log('warn', 'Embedded browser failed to load a page.', { errorCode, errorDescription: desc, url: String(validatedURL || '').slice(0, 300) });
    });
    wc.on('page-title-updated', (event, title) => { if (alive()) setTabState(tab, { title: String(title || '') }); });
    wc.on('render-process-gone', (event, details) => {
      if (!alive()) return;
      const reason = details && details.reason ? String(details.reason) : 'unknown';
      setTabState(tab, { status: 'error', loading: false, error: 'Embedded browser renderer exited: ' + reason });
      log('error', 'Embedded browser renderer exited.', { reason });
    });
  }

  function createTabInternal(forAccount, url) {
    if (closed) throw appError(409, 'DESKTOP_REQUIRED', 'The embedded browser has been shut down.');
    if (!WebContentsView) throw appError(409, 'DESKTOP_REQUIRED', 'This Electron runtime does not support WebContentsView.');
    if (tabs.size >= MAX_TABS) throw appError(409, 'TOO_MANY_TABS', 'Close a browser tab before opening another (maximum ' + MAX_TABS + ' tabs).');
    const win = getWindow();
    if (!win || win.isDestroyed()) throw appError(409, 'DESKTOP_REQUIRED', 'The Task in Progress window is not available.');
    hookWindow(win);
    const key = sanitizeAccountKey(forAccount);
    const partition = 'persist:hj-fb-browser-' + key;
    const view = new WebContentsView({
      webPreferences: {
        partition,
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
    const tab = {
      id: 'tab-' + (++tabSeq),
      accountKey: key,
      view,
      win,
      state: {
        status: 'not_started',
        url: String(url || ''),
        title: '',
        error: '',
        loading: false,
        canGoBack: false,
        canGoForward: false,
        updatedAt: new Date().toISOString()
      }
    };
    tabs.set(tab.id, tab);
    try {
      if (typeof view.setBackgroundColor === 'function') view.setBackgroundColor('#ffffff');
    } catch (err) {}
    configureSession(view.webContents.session);
    hookWebContents(tab, view.webContents);
    try { win.contentView.addChildView(view); } catch (err) { log('warn', 'Could not attach the embedded browser view.', { error: err && err.message }); }
    hideView(view);
    log('info', 'Embedded browser tab created.', { tabId: tab.id, accountId: key, partition });
    return tab;
  }

  function selectTabForAccount(forAccount) {
    const key = sanitizeAccountKey(forAccount);
    const active = activeTab();
    if (active && active.accountKey === key) return active;
    for (const tab of tabs.values()) {
      if (tab.accountKey === key) {
        activeTabId = tab.id;
        preferredAccountKey = key;
        layout();
        return tab;
      }
    }
    const tab = createTabInternal(key);
    activeTabId = tab.id;
    preferredAccountKey = key;
    layout();
    return tab;
  }

  function requireTab(tabId) {
    if (tabId === undefined || tabId === null || tabId === '') {
      const active = activeTab();
      if (!active) throw appError(409, 'BROWSER_NOT_OPEN', 'Open a browser tab first.');
      return active;
    }
    const tab = tabs.get(String(tabId));
    if (!tab) throw appError(404, 'BROWSER_TAB_NOT_FOUND', 'Browser tab not found.');
    return tab;
  }

  async function waitForLoad(wc, url) {
    let timer = null;
    const timeout = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(appError(504, 'BROWSER_LOAD_TIMEOUT', 'The embedded browser timed out while loading ' + url + '.')), LOAD_TIMEOUT_MS);
    });
    try {
      await Promise.race([wc.loadURL(url), timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function inspectTab(tab) {
    if (!tab || !tab.view || tab.view.webContents.isDestroyed()) return;
    let info = null;
    try {
      info = await tab.view.webContents.executeJavaScript(INSPECT_SCRIPT, true);
    } catch (err) {
      if (!tabs.has(tab.id)) return;
      setTabState(tab, { status: 'error', error: 'Could not inspect the browser page: ' + ((err && err.message) || 'unknown error'), loading: false });
      return;
    }
    if (!tabs.has(tab.id)) return;
    if (!info || typeof info !== 'object') {
      setTabState(tab, { status: 'error', error: 'The browser page returned no inspection result.', loading: false });
      return;
    }
    const base = { url: String(info.url || ''), title: String(info.title || ''), loading: false };
    if (info.login) setTabState(tab, Object.assign({}, base, { status: 'sign_in_required', error: '' }));
    else setTabState(tab, Object.assign({}, base, { status: 'ready', error: '' }));
    syncNav(tab);
  }

  async function load(tab, url) {
    if (!tab || !tab.view || tab.view.webContents.isDestroyed()) throw appError(409, 'BROWSER_NOT_OPEN', 'The embedded browser is not open yet.');
    const target = String(url || '');
    if (!allowedUrl(target)) throw appError(400, 'BROWSER_URL_BLOCKED', 'Only Facebook/Meta pages are allowed in the embedded browser.');
    setTabState(tab, { status: 'loading', url: target, loading: true, error: '' });
    try {
      await waitForLoad(tab.view.webContents, target);
    } catch (err) {
      if (!tabs.has(tab.id)) throw appError(409, 'BROWSER_NOT_OPEN', 'The browser tab was closed while loading.');
      if (err && err.code === 'BROWSER_LOAD_TIMEOUT') {
        setTabState(tab, { status: 'error', loading: false, error: err.message });
        throw err;
      }
      const msg = (err && err.message) || 'load failed';
      if (tab.state.status !== 'blocked') setTabState(tab, { status: 'error', loading: false, error: msg });
      log('warn', 'Embedded browser could not load a page.', { url: target, error: msg });
      throw appError(502, 'BROWSER_LOAD_FAILED', 'The embedded browser could not load ' + target + ': ' + msg);
    }
    await inspectTab(tab);
    return current();
  }

  async function open(forAccount, url) {
    if (closed) throw appError(409, 'DESKTOP_REQUIRED', 'The embedded browser has been shut down.');
    const tab = selectTabForAccount(forAccount);
    driverTabId = tab.id;
    visible = true;
    layout();
    const target = url || (baseUrl + '/marketplace/create/item');
    return load(tab, target);
  }

  function show(forAccount) {
    if (closed) throw appError(409, 'DESKTOP_REQUIRED', 'The embedded browser has been shut down.');
    if (typeof forAccount === 'string' && forAccount) selectTabForAccount(forAccount);
    visible = true;
    layout();
    return current();
  }

  function hide() {
    visible = false;
    layout();
    return current();
  }

  function setBounds(next) {
    if (closed) return current();
    if (!next || typeof next !== 'object' || Array.isArray(next)) {
      throw appError(400, 'VALIDATION_ERROR', 'Browser bounds must be an object.');
    }
    const x = Number(next.x);
    const y = Number(next.y);
    const width = Number(next.width);
    const height = Number(next.height);
    if (![x, y, width, height].every(Number.isFinite)) {
      throw appError(400, 'VALIDATION_ERROR', 'Browser bounds must be finite numbers.');
    }
    requestedBounds = { x: Math.max(0, x), y: Math.max(0, y), width: Math.max(0, width), height: Math.max(0, height) };
    layout();
    return current();
  }

  async function home(forAccount) {
    if (closed) throw appError(409, 'DESKTOP_REQUIRED', 'The embedded browser has been shut down.');
    const key = forAccount ? sanitizeAccountKey(forAccount) : ((activeTab() && activeTab().accountKey) || preferredAccountKey || 'default');
    const tab = selectTabForAccount(key);
    visible = true;
    preferredAccountKey = key;
    layout();
    return load(tab, baseUrl + '/');
  }

  async function openLogin(forAccount) {
    if (closed) throw appError(409, 'DESKTOP_REQUIRED', 'The embedded browser has been shut down.');
    const key = forAccount ? sanitizeAccountKey(forAccount) : ((activeTab() && activeTab().accountKey) || preferredAccountKey || 'default');
    const tab = selectTabForAccount(key);
    visible = true;
    preferredAccountKey = key;
    layout();
    return load(tab, baseUrl + '/login');
  }

  async function navigate(rawUrl, tabId) {
    if (closed) throw appError(409, 'DESKTOP_REQUIRED', 'The embedded browser has been shut down.');
    let tab;
    if (tabId) tab = requireTab(tabId);
    else {
      tab = activeTab();
      if (!tab) {
        tab = createTabInternal(preferredAccountKey || 'default');
        activeTabId = tab.id;
      }
    }
    visible = true;
    layout();
    const target = resolveAddress(rawUrl);
    return load(tab, target);
  }

  function stepHistory(direction, tabId) {
    if (closed) throw appError(409, 'DESKTOP_REQUIRED', 'The embedded browser has been shut down.');
    const tab = requireTab(tabId);
    const wc = tab.view && tab.view.webContents;
    if (!wc || wc.isDestroyed()) throw appError(409, 'BROWSER_NOT_OPEN', 'The embedded browser has no page to navigate.');
    const nav = wc.navigationHistory;
    try {
      if (direction === 'back') {
        if (nav && typeof nav.canGoBack === 'function' ? nav.canGoBack() : (typeof wc.canGoBack === 'function' && wc.canGoBack())) {
          if (nav && typeof nav.goBack === 'function') nav.goBack(); else wc.goBack();
        }
      } else if (nav && typeof nav.canGoForward === 'function' ? nav.canGoForward() : (typeof wc.canGoForward === 'function' && wc.canGoForward())) {
        if (nav && typeof nav.goForward === 'function') nav.goForward(); else wc.goForward();
      }
    } catch (err) {
      throw appError(502, 'BROWSER_NAVIGATION_FAILED', 'The browser could not navigate: ' + ((err && err.message) || 'unknown error'));
    }
    syncNav(tab);
    return current();
  }

  function back(tabId) {
    return stepHistory('back', tabId);
  }

  function forward(tabId) {
    return stepHistory('forward', tabId);
  }

  async function reload() {
    if (!activeTab()) throw appError(409, 'BROWSER_NOT_OPEN', 'The embedded browser has no page to reload yet.');
    const tab = activeTab();
    const target = tab.state.url && allowedUrl(tab.state.url) ? tab.state.url : baseUrl + '/';
    return load(tab, target);
  }

  async function newTab(forAccount, url) {
    if (closed) throw appError(409, 'DESKTOP_REQUIRED', 'The embedded browser has been shut down.');
    const key = forAccount ? sanitizeAccountKey(forAccount) : ((activeTab() && activeTab().accountKey) || preferredAccountKey || 'default');
    const tab = createTabInternal(key);
    activeTabId = tab.id;
    preferredAccountKey = key;
    visible = true;
    layout();
    let target = baseUrl + '/';
    if (url !== undefined && url !== null && String(url).trim() !== '') target = resolveAddress(url);
    return load(tab, target);
  }

  function activateTab(tabId) {
    if (closed) throw appError(409, 'DESKTOP_REQUIRED', 'The embedded browser has been shut down.');
    const tab = tabs.get(String(tabId || ''));
    if (!tab) throw appError(404, 'BROWSER_TAB_NOT_FOUND', 'Browser tab not found.');
    activeTabId = tab.id;
    preferredAccountKey = tab.accountKey;
    visible = true;
    layout();
    return current();
  }

  function closeTab(tabId) {
    if (closed) return current();
    const tab = tabs.get(String(tabId || ''));
    if (!tab) throw appError(404, 'BROWSER_TAB_NOT_FOUND', 'Browser tab not found.');
    const ids = Array.from(tabs.keys());
    const idx = ids.indexOf(tab.id);
    const wasActive = tab.id === activeTabId;
    disposeTab(tab);
    if (wasActive) {
      const remaining = Array.from(tabs.keys());
      activeTabId = remaining.length ? remaining[Math.min(idx, remaining.length - 1)] : '';
    }
    layout();
    return current();
  }

  async function execute(script) {
    const tab = driverTab();
    if (!tab || !tab.view || tab.view.webContents.isDestroyed()) throw appError(409, 'BROWSER_NOT_OPEN', 'Open the embedded browser before running page actions.');
    if (typeof script !== 'string' || !script.trim()) throw appError(400, 'VALIDATION_ERROR', 'A script is required for the browser panel action.');
    if (script.length > 2 * 1024 * 1024) throw appError(413, 'PAYLOAD_TOO_LARGE', 'The browser panel script is too large.');
    return tab.view.webContents.executeJavaScript(script, true);
  }

  async function setFileInput(selector, files) {
    const tab = driverTab();
    if (!tab || !tab.view || tab.view.webContents.isDestroyed()) throw appError(409, 'BROWSER_NOT_OPEN', 'Open the embedded browser before attaching files.');
    const sel = String(selector || 'input[type="file"]');
    const list = (Array.isArray(files) ? files : []).map(f => path.resolve(String(f || '')));
    if (!list.length) throw appError(400, 'VALIDATION_ERROR', 'At least one picture file is required.');
    for (const file of list) {
      let st;
      try { st = fs.statSync(file); } catch (err) { throw appError(400, 'VALIDATION_ERROR', 'Picture file is not available for upload: ' + path.basename(file)); }
      if (!st.isFile()) throw appError(400, 'VALIDATION_ERROR', 'Picture path is not a file: ' + path.basename(file));
    }
    const wc = tab.view.webContents;
    const dbg = wc.debugger;
    let attachedHere = false;
    try {
      if (!dbg.isAttached()) {
        dbg.attach('1.3');
        attachedHere = true;
      }
      await dbg.sendCommand('DOM.enable');
      const evalRes = await dbg.sendCommand('Runtime.evaluate', {
        expression: 'document.querySelector(' + JSON.stringify(sel) + ')',
        returnByValue: false,
        awaitPromise: false
      });
      const obj = evalRes && evalRes.result;
      if (!obj || !obj.objectId) {
        throw appError(422, 'FILE_INPUT_NOT_FOUND', 'The picture upload field was not found on the page.');
      }
      await dbg.sendCommand('DOM.setFileInputFiles', { files: list, objectId: obj.objectId });
      return { ok: true, count: list.length };
    } catch (err) {
      if (err && err.code) throw err;
      throw appError(502, 'FILE_ATTACH_FAILED', 'The picture files could not be attached in the embedded browser: ' + ((err && err.message) || 'unknown error'));
    } finally {
      if (attachedHere) {
        try { dbg.detach(); } catch (err) {}
      }
    }
  }

  function getView() {
    const tab = activeTab();
    return tab && tab.view && !tab.view.webContents.isDestroyed() ? tab.view : null;
  }

  function getWebContents() {
    const tab = activeTab();
    return tab && tab.view && !tab.view.webContents.isDestroyed() ? tab.view.webContents : null;
  }

  function destroy() {
    if (closed) return;
    closed = true;
    destroyAllTabs();
    visible = false;
    if (hookedWindow && typeof hookedWindow.removeListener === 'function') {
      try { hookedWindow.removeListener('resize', onWindowResize); } catch (err) {}
    }
    hookedWindow = null;
    attachedWindow = null;
  }

  return {
    open,
    load,
    show,
    hide,
    reload,
    openLogin,
    home,
    navigate,
    back,
    forward,
    newTab,
    closeTab,
    activateTab,
    setBounds,
    inspect: () => inspectTab(driverTab()).then(() => current()),
    execute,
    setFileInput,
    current,
    status: current,
    allowedUrl,
    resolveAddress,
    getView,
    getWebContents,
    destroy,
    baseUrl
  };
}

module.exports = {
  DEFAULT_FACEBOOK_BASE,
  normalizeBaseUrl,
  isFacebookHost,
  createBrowserPanelController
};
