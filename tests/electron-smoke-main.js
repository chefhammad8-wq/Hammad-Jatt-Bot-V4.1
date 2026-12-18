'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');
const assert = require('node:assert/strict');
const { app, BrowserWindow } = require('electron');
const { snapshotTree } = require('./helpers');
const { STEPS: WF_STEPS, TASK_NAME: WF_TASK_NAME, CONDITION_OPTIONS: WF_CONDITIONS } = require('../services/listingWorkflowService');

const WF_FIXTURE_IMAGE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/l3N2AAAAAElFTkSuQmCC';
const WF_CATEGORIES = ['Electronics', 'Furniture', 'Household', 'Tools', 'Car Parts', 'Auto Parts', 'Clothing', 'Other'];

function createWorkflowFixture() {
  const state = { mode: 'normal', createDelayMs: 0, createLoads: 0, loginLoads: 0, homeLoads: 0, marketplaceLoads: 0, events: [] };
  const loginHtml = '<!doctype html><html><head><meta charset="utf-8"><title>Log in to Facebook</title></head><body><h1>Log in to Facebook</h1><form action="/login" method="post"><label for="email">Email</label><input id="email" name="email" type="email"><label for="pass">Password</label><input id="pass" name="pass" type="password"><button type="submit">Log in</button></form></body></html>';
  const homeHtml = '<!doctype html><html><head><meta charset="utf-8"><title>Facebook Home</title></head><body><h1>Facebook Home</h1><nav><a id="homeMarketplaceLink" href="/marketplace">Marketplace</a></nav><div id="feed">Home feed fixture</div></body></html>';
  const marketplaceHtml = '<!doctype html><html><head><meta charset="utf-8"><title>Marketplace</title></head><body><h1>Marketplace</h1><nav><a id="marketplaceHomeLink" href="/">Home</a></nav><div id="marketplaceItems"><a id="marketplaceCreateLink" href="/marketplace/create/item">Create listing</a></div></body></html>';
  const options = list => list.map(v => '<option value="' + v + '">' + v + '</option>').join('');
  const createHtml = `<!doctype html>
<html><head><meta charset="utf-8"><title>Create listing</title>
<style>
*{box-sizing:border-box}body{font-family:Arial,sans-serif;background:#f0f2f5;margin:0;padding:18px;color:#1c1e21}
[hidden]{display:none !important}
form{max-width:640px;margin:0 auto;background:#fff;border-radius:10px;padding:18px;box-shadow:0 1px 4px rgba(0,0,0,.2)}
label{display:block;font-weight:700;margin:10px 0 4px}
input[type="text"],textarea,select{width:100%;padding:9px;border:1px solid #ccd0d5;border-radius:7px;font-size:14px}
textarea{min-height:70px}
button{margin-top:12px;margin-right:8px;padding:10px 16px;border:0;border-radius:7px;background:#1877f2;color:#fff;font-weight:700;cursor:pointer}
button:disabled{opacity:.6}
section{margin-top:16px;padding-top:12px;border-top:1px solid #e4e6eb}
.status{font-weight:700;margin-top:10px;color:#444}
</style></head>
<body>
<h1>Create listing</h1>
<form id="createForm" novalidate>
<label for="title">Title</label>
<input id="title" name="title" type="text" aria-label="Title">
<label for="description">Description</label>
<textarea id="description" name="description" aria-label="Description"></textarea>
<label for="price">Price</label>
<input id="price" name="price" type="text" aria-label="Price">
<label for="category">Category</label>
<select id="category" name="category" aria-label="Category"><option value="">Select category</option>${options(WF_CATEGORIES)}</select>
<label for="condition">Condition</label>
<select id="condition" name="condition" aria-label="Condition"><option value="">Select condition</option>${options(WF_CONDITIONS)}</select>
<label for="pictures">Pictures</label>
<input id="pictures" name="pictures" type="file" accept="image/*" multiple>
<div>
<button type="button" id="saveDraftBtn">Save Draft</button>
<button type="button" id="continueBtn">Continue</button>
</div>
<div class="status" id="draftStatus" data-testid="draft-status" data-state="none">Not saved yet</div>
<section id="locationSection" hidden>
<label for="location">Location</label>
<input id="location" name="location" type="text" aria-label="Location">
</section>
<section id="reviewSection" hidden>
<h2>Review your listing</h2>
<div class="status" id="publishStatus" data-testid="publish-status" data-state="none">Not published</div>
<button type="button" id="publishListing" data-testid="publish-listing">Publish Listing</button>
</section>
</form>
<script>
(function(){
  var draft = document.getElementById('draftStatus');
  var publish = document.getElementById('publishStatus');
  document.getElementById('saveDraftBtn').addEventListener('click', function(){
    draft.setAttribute('data-state', 'saving');
    draft.textContent = 'Saving draft...';
    setTimeout(function(){ draft.setAttribute('data-state', 'saved'); draft.textContent = 'Draft saved'; }, 120);
  });
  document.getElementById('continueBtn').addEventListener('click', function(){
    document.getElementById('locationSection').hidden = false;
    document.getElementById('reviewSection').hidden = false;
  });
  document.getElementById('publishListing').addEventListener('click', function(){
    var btn = this;
    btn.disabled = true;
    publish.setAttribute('data-state', 'publishing');
    publish.textContent = 'Publishing...';
    var files = document.getElementById('pictures').files || [];
    var payload = {
      title: document.getElementById('title').value,
      description: document.getElementById('description').value,
      price: document.getElementById('price').value,
      category: document.getElementById('category').value,
      condition: document.getElementById('condition').value,
      location: document.getElementById('location').value,
      draftState: draft.getAttribute('data-state'),
      files: Array.prototype.slice.call(files).map(function(f){ return f.name; }),
      pageUrl: location.href
    };
    fetch('/fixture-event', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
      .then(function(r){ if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function(){ publish.setAttribute('data-state', 'published'); publish.textContent = 'Listing published successfully'; })
      .catch(function(e){ publish.setAttribute('data-state', 'error'); publish.textContent = "Couldn't publish listing: " + e.message; btn.disabled = false; });
  });
})();
</script>
</body></html>`;
  const server = http.createServer((req, res) => {
    let chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      let pathname = '/';
      try { pathname = new URL(req.url, 'http://127.0.0.1').pathname; } catch (e) {}
      if (req.method === 'GET' && pathname === '/') {
        state.homeLoads += 1;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(homeHtml);
        return;
      }
      if (req.method === 'GET' && pathname === '/marketplace') {
        state.marketplaceLoads += 1;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(marketplaceHtml);
        return;
      }
      if (req.method === 'GET' && pathname === '/login') {
        state.loginLoads += 1;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(loginHtml);
        return;
      }
      if (req.method === 'GET' && pathname === '/marketplace/create/item') {
        state.createLoads += 1;
        if (state.mode === 'login') {
          res.writeHead(302, { Location: '/login' });
          res.end();
          return;
        }
        const send = () => {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(createHtml);
        };
        if (state.createDelayMs > 0) setTimeout(send, state.createDelayMs); else send();
        return;
      }
      if (req.method === 'POST' && pathname === '/fixture-event') {
        let data = null;
        try { data = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch (e) { data = { parseError: true }; }
        state.events.push(data);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, count: state.events.length }));
        return;
      }
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
    });
  });
  return {
    state,
    server,
    origin: null,
    listen() {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
          this.origin = 'http://127.0.0.1:' + server.address().port;
          resolve(this.origin);
        });
      });
    },
    close() {
      return new Promise(resolve => {
        try { if (typeof server.closeAllConnections === 'function') server.closeAllConnections(); } catch (e) {}
        try { server.close(() => resolve()); } catch (e) { resolve(); }
      });
    }
  };
}

const ROOT = path.resolve(__dirname, '..');
const tmp = process.env.HJBOT_SMOKE_TMP;
const dataDir = path.join(tmp, 'data');
const logsDir = path.join(tmp, 'logs');
const fixtureDir = process.env.CHROME_USER_DATA_DIR;

app.setPath('userData', path.join(tmp, 'electron-user-data'));
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu');

const steps = [];
let desktop = null;
let workflowFixture = null;

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function log(...args) {
  try { console.log.apply(console, ['[electron-smoke]'].concat(args)); } catch (e) {}
}

async function evalJs(win, code) {
  return win.webContents.executeJavaScript(code, true);
}

async function waitFor(win, expr, label, timeout = 20000) {
  const start = Date.now();
  let lastErr = null;
  while (Date.now() - start < timeout) {
    try {
      const ok = await evalJs(win, '(function(){try{return !!(' + expr + ')}catch(e){return false}})()');
      if (ok) return;
    } catch (err) {
      lastErr = err;
    }
    await wait(100);
  }
  throw new Error('Timed out waiting for: ' + label + (lastErr ? ' (' + lastErr.message + ')' : ''));
}

async function step(name, fn) {
  const value = await fn();
  steps.push(name);
  log('PASS', name);
  return value;
}

async function installErrorCollector(win) {
  await evalJs(win, `(function(){
    window.__smokeErrors = [];
    window.addEventListener('error', function(e){ window.__smokeErrors.push('error: ' + String((e && e.message) || e)); });
    window.addEventListener('unhandledrejection', function(e){ window.__smokeErrors.push('unhandledrejection: ' + String((e && e.reason && e.reason.message) || (e && e.reason) || e)); });
    return true;
  })()`);
}

async function readyCheck(win, opts) {
  const parts = [
    "document.readyState==='complete'",
    "typeof HJ==='object'",
    "!!window.hjDesktop",
    "cpState.online===true",
    'cpState.profiles.length===' + opts.profiles,
    "document.querySelectorAll('#cpRows tr[data-id]').length===" + opts.profiles,
    "typeof ckAccounts==='object' && typeof lqState==='object' && !!lqState.summary",
    "alEl('alListing').options.length===1 && document.getElementById('leStatusLabel').textContent.indexOf('IDLE')>=0",
    "cpEl('cpDelay').value==='750'"
  ];
  if (opts.rowsSelector) parts.push(opts.rowsSelector);
  const expr = parts.join('&&');
  await waitFor(win, expr, 'dashboard ready ' + JSON.stringify(opts));
}

async function run() {
  for (const k of ['HJBOT_AI_URL', 'HJBOT_AI_KEY', 'HJBOT_AI_MODEL', 'HJBOT_PUBLISHING_URL', 'HJBOT_PUBLISHING_TOKEN', 'HJBOT_PUBLISHING_INTEGRATION']) delete process.env[k];
  const beforeFixture = snapshotTree(fixtureDir);
  const electron = require('electron');
  const { startDesktop } = require('../backend/desktop');
  workflowFixture = createWorkflowFixture();
  const fixtureOrigin = await workflowFixture.listen();
  desktop = await startDesktop({ electron, headless: true, projectRoot: ROOT, dataDir, logsDir, authEnv: {}, browserBaseUrl: fixtureOrigin });
  assert.ok(desktop, 'startDesktop should return a desktop context');
  const win = desktop.getWindow();
  assert.ok(win && !win.isDestroyed(), 'main window should exist');

  await step('hidden desktop window loads dashboard from local origin', async () => {
    const url = win.webContents.getURL();
    assert.ok(url.startsWith(desktop.origin + '/'), 'unexpected window URL: ' + url);
    assert.equal(win.isVisible(), false, 'headless smoke window should stay hidden');
    assert.equal(BrowserWindow.getAllWindows().length, 1);
    const urlOrigin = new URL(url).origin;
    assert.equal(urlOrigin, desktop.origin);
    return url;
  });

  await waitFor(win, "document.readyState==='complete' && typeof HJ==='object' && !!window.hjDesktop && cpState.online===true && cpState.profiles.length===2 && document.querySelectorAll('#cpRows tr[data-id]').length===2 && typeof ckAccounts==='object' && typeof lqState==='object' && !!lqState.summary && alEl('alListing').options.length===1 && alEl('alListing').options[0].textContent.trim().indexOf('No prepared listing drafts yet')===0 && alEl('alAccount').options.length===1 && alEl('alAccount').options[0].textContent.trim().indexOf('No accounts yet')===0 && document.getElementById('leStatusLabel').textContent.indexOf('IDLE')>=0", 'initial dashboard load');
  await installErrorCollector(win);
  const waitUntil = async (fn, label, timeout = 20000, interval = 100) => {
    const start = Date.now();
    let lastErr = null;
    while (Date.now() - start < timeout) {
      try {
        const value = await fn();
        if (value) return value;
      } catch (err) { lastErr = err; }
      await wait(interval);
    }
    throw new Error('Timed out waiting for: ' + label + (lastErr ? ' (' + lastErr.message + ')' : ''));
  };
  const workflowNow = async () => (await desktop.appCtx.workflow.status()).workflow;
  const waitWorkflow = async (pred, label, timeout = 25000) => {
    let last = null;
    try {
      return await waitUntil(async () => {
        const w = await workflowNow();
        last = w;
        return pred(w) ? w : false;
      }, label, timeout, 120);
    } catch (err) {
      const brief = last ? { runId: last.runId, status: last.status, stage: last.stage, error: last.error, detail: last.detail } : null;
      throw new Error(err.message + ' — last workflow state: ' + JSON.stringify(brief));
    }
  };
  const queueNow = async () => desktop.appCtx.listings.queue({ limit: 200 });
  const queueItem = async id => {
    const q = await queueNow();
    return q.items.find(it => it.id === id) || null;
  };
  const getTw = async () => waitUntil(() => {
    const t = desktop.getTaskWindow();
    if (t && !t.isDestroyed() && !t.webContents.isLoading()) return t;
    return false;
  }, 'Task in Progress window to be ready', 15000, 100);
  const evalTw = async code => {
    const t = desktop.getTaskWindow();
    if (!t || t.isDestroyed()) throw new Error('Task in Progress window is not open');
    return t.webContents.executeJavaScript(code, true);
  };
  const waitForTw = async (expr, label, timeout = 15000) => {
    const start = Date.now();
    let lastErr = null;
    while (Date.now() - start < timeout) {
      try {
        const ok = await evalTw('(function(){try{return !!(' + expr + ')}catch(e){return false}})()');
        if (ok) return true;
      } catch (err) { lastErr = err; }
      await wait(120);
    }
    throw new Error('Timed out waiting for Task in Progress window: ' + label + (lastErr ? ' (' + lastErr.message + ')' : ''));
  };
  const waitDash = (expr, label, timeout = 15000) => waitFor(win, expr, 'dashboard: ' + label, timeout);
  const closeTaskWindow = async () => {
    await evalTw("(function(){ var b = document.getElementById('twCloseBtn'); if (b) b.click(); return true; })()").catch(() => {});
    await waitUntil(() => desktop.getTaskWindow() === null && BrowserWindow.getAllWindows().length === 1, 'Task in Progress window to close', 8000, 100);
    await evalJs(win, '(function(){ twOpened = false; return true; })()');
  };

  await step('renderer is isolated from Node.js and only receives the frozen preload bridge', async () => {
    const surface = await evalJs(win, `(function(){
      var forbidden = ['require','process','module','exports','ipcRenderer','Buffer','global'].filter(function(k){ return k in window; });
      return {
        hasDesktop: !!window.hjDesktop,
        frozen: Object.isFrozen(window.hjDesktop),
        isDesktop: window.hjDesktop.isDesktop,
        platform: window.hjDesktop.platform,
        invokeType: typeof window.hjDesktop.invoke,
        keys: Object.keys(window.hjDesktop).sort(),
        forbidden: forbidden,
        hjIsDesktop: HJ.isDesktop === true,
        hjBackend: HJ.backend() === true,
        protocol: location.protocol,
        origin: location.origin
      };
    })()`);
    assert.equal(surface.hasDesktop, true);
    assert.equal(surface.frozen, true, 'preload bridge must be frozen');
    assert.equal(surface.isDesktop, true);
    assert.equal(surface.platform, process.platform);
    assert.equal(surface.invokeType, 'function');
    assert.deepEqual(surface.keys, ['invoke', 'isDesktop', 'platform']);
    assert.deepEqual(surface.forbidden, [], 'Node globals must not be exposed to the renderer');
    assert.equal(surface.hjIsDesktop, true);
    assert.equal(surface.hjBackend, true);
    assert.equal(surface.protocol, 'http:');
    assert.equal(surface.origin, desktop.origin);
    return surface;
  });

  await step('preload bridge rejects invalid requests and backend returns structured errors', async () => {
    const edge = await evalJs(win, `(async function(){
      var out = {};
      out.unknown = await window.hjDesktop.invoke('nope', {});
      out.proto = await window.hjDesktop.invoke('__proto__', {});
      out.emptyChannel = await window.hjDesktop.invoke('', {}).then(function(){ return 'resolved'; }, function(e){ return 'rejected:' + e.message; });
      out.badPayload = await window.hjDesktop.invoke('app.health', 'text').then(function(){ return 'resolved'; }, function(e){ return 'rejected:' + e.message; });
      out.arrayPayload = await window.hjDesktop.invoke('settings.set', [1, 2]).then(function(){ return 'resolved'; }, function(e){ return 'rejected:' + e.message; });
      out.noPayloadHealth = await window.hjDesktop.invoke('app.health').then(function(r){ return r; }, function(e){ return { rejected: e.message }; });
      out.hjInvalid = await HJ.invoke('fs.readFile', { path: 'C:/Windows/win.ini' }).then(function(){ return 'resolved'; }, function(e){ return { code: e.code, statusCode: e.statusCode, message: e.message }; });
      out.hjConfirm = await HJ.invoke('chrome.delete', { ids: ['Default'] }).then(function(){ return 'resolved'; }, function(e){ return { code: e.code, message: e.message }; });
      return out;
    })()`);
    assert.deepEqual(edge.unknown, { ok: false, error: 'Unknown backend operation.', code: 'UNKNOWN_OPERATION', statusCode: 404 });
    assert.equal(edge.proto.code, 'UNKNOWN_OPERATION');
    assert.equal(edge.emptyChannel, 'rejected:IPC channel is required.');
    assert.equal(edge.badPayload, 'rejected:IPC payload must be an object.');
    assert.equal(edge.arrayPayload, 'rejected:IPC payload must be an object.');
    assert.equal(edge.noPayloadHealth.ok, true);
    assert.equal(edge.noPayloadHealth.status, 'ready');
    assert.equal(edge.hjInvalid.code, 'UNKNOWN_OPERATION');
    assert.equal(edge.hjInvalid.statusCode, 404);
    assert.equal(edge.hjConfirm.code, 'CONFIRMATION_REQUIRED');
    return edge;
  });

  await step('real IPC operations run through the shared backend', async () => {
    const result = await evalJs(win, `(async function(){
      var info = await HJ.invoke('app.info', {});
      var set = await HJ.invoke('settings.set', { key: 'application.name', value: '  Electron Smoke Bot  ' });
      var got = await HJ.invoke('settings.get', { key: 'application.name' });
      var prefs0 = await HJ.invoke('preferences.get', {});
      var prefsSet = await HJ.invoke('preferences.set', { lastSelectedView: 'profiles' });
      var badSetting = await HJ.invoke('settings.set', { key: 'reports.maxRows', value: 5 }).then(function(){ return 'resolved'; }, function(e){ return { code: e.code }; });
      var badService = await HJ.invoke('services.save', { record: { status: 'published' } }).then(function(){ return 'resolved'; }, function(e){ return { code: e.code }; });
      return { info: info.info, set: set.value, got: got.value, prefs0: prefs0.preferences, prefsSet: prefsSet.preferences, badSetting: badSetting, badService: badService };
    })()`);
    assert.equal(result.info.electron, true);
    assert.equal(result.info.backend, 'node');
    assert.equal(result.info.database, 'sqlite');
    assert.equal(result.info.version, '4.1.0');
    assert.equal(result.set, 'Electron Smoke Bot');
    assert.equal(result.got, 'Electron Smoke Bot');
    assert.equal(result.prefs0.chromeSlowOpenDelayMs, 1500);
    assert.equal(result.prefs0.confirmBeforeDelete, true);
    assert.equal(result.prefsSet.lastSelectedView, 'profiles');
    assert.equal(result.badSetting.code, 'VALIDATION_ERROR');
    assert.equal(result.badService.code, 'VALIDATION_ERROR');
    return result;
  });

  await step('dashboard layout exposes the six sections, Task in Progress panel and Auto Listing controls without legacy duplicate panels', async () => {
    await waitFor(win, "typeof lqState==='object' && lqState.summary && lqEl('lqSummary').textContent.indexOf('Inventory: 0 listing(s)')===0 && alEl('alListing').options.length===1 && alEl('alListing').options[0].textContent.trim().indexOf('No prepared listing drafts yet')===0 && alEl('alAccount').options.length===1 && alEl('alAccount').options[0].textContent.trim().indexOf('No accounts yet')===0 && document.getElementById('statBreakdown').textContent.indexOf('Drafts:')===0 && document.getElementById('alPauseBtn').disabled===true && document.getElementById('startListingBtn').disabled===false && document.getElementById('leStatusLabel').textContent.indexOf('IDLE')>=0", 'dashboard layout ready', 15000);
    const layout = await evalJs(win, `(function(){
      var txt = function(sel){ var el = document.querySelector(sel); return el ? el.textContent.replace(/\\s+/g, ' ').trim() : null; };
      var opt = function(sel){ var el = document.querySelector(sel); return el ? Array.from(el.options).map(function(o){ return o.textContent.trim(); }) : null; };
      var btn = function(id){ var b = document.getElementById(id); return b ? { present: true, disabled: b.disabled === true, text: b.textContent.trim() } : { present: false }; };
      return {
        title: txt('.top h1'),
        brand: txt('.sidebar .brand'),
        navs: Array.from(document.querySelectorAll('.nav[data-view]')).map(function(b){ return b.dataset.view; }),
        activeNav: (document.querySelector('.nav.active') || { dataset: {} }).dataset.view,
        views: Array.from(document.querySelectorAll('.view')).map(function(v){ return v.id; }),
        activeView: (document.querySelector('.view.active') || {}).id,
        parts: ['taskInProgressPanel','openTaskWindowBtn','taskHint','tipContainer','listingQueue','lqRows','lqEditor','lqEditPreview','autoListingPanel','alResults','accountListPanel','rows','statistics','about'].filter(function(id){ return !document.getElementById(id); }),
        taskOptions: opt('#task'),
        kpis: ['dashStatTotal','dashStatSuccess','dashStatProgress','dashStatFailed','statTotal','statSuccess','statProgress','statFailed'].map(function(id){ return id + '=' + document.getElementById(id).textContent.trim(); }).join(','),
        tipChildren: document.getElementById('tipContainer').childElementCount,
        lqSummary: document.getElementById('lqSummary').textContent,
        lqEmpty: (function(){ var td = document.querySelector('#lqRows td.rp-empty'); return td ? { colSpan: td.colSpan, text: td.textContent } : null; })(),
        buttons: { openTaskWindowBtn: btn('openTaskWindowBtn'), startListingBtn: btn('startListingBtn'), alPauseBtn: btn('alPauseBtn'), alResumeBtn: btn('alResumeBtn'), alStopBtn: btn('alStopBtn'), alOpenTaskBtn: btn('alOpenTaskBtn'), lqNewBtn: btn('lqNewBtn'), lqRefreshBtn: btn('lqRefreshBtn') },
        alAccount: opt('#alAccount'),
        alListing: opt('#alListing'),
        alResults: document.getElementById('alResults').textContent,
        leStatus: document.getElementById('leStatusLabel').textContent,
        forbidden: ['lqManual','listingfile','hbViewport','reports','hpListingTable','alOps','serviceForm'].filter(function(id){ return !!document.getElementById(id); }),
        reportsNav: !!document.querySelector('.nav[data-view="reports"]'),
        aboutText: txt('#about'),
        legacyGlobals: [typeof svcRecords, typeof lqRenderManual, typeof lqManual].join(',')
      };
    })()`);
    assert.equal(layout.title, 'Hammad Jatt Bot V4.1');
    assert.match(layout.brand, /HAMMAD JUTT/);
    assert.match(layout.brand, /BOT/);
    assert.deepEqual(layout.navs, ['dashboard', 'services', 'cookies', 'accounts', 'statistics', 'settings', 'about']);
    assert.equal(layout.activeNav, 'dashboard');
    assert.deepEqual(layout.views, ['dashboard', 'cookies', 'accounts', 'services', 'statistics', 'settings', 'about']);
    assert.equal(layout.activeView, 'dashboard');
    assert.deepEqual(layout.parts, [], 'required dashboard panels must exist');
    assert.deepEqual(layout.taskOptions, ['Prepare Listing Drafts', 'Ultra Listing 100 Max']);
    assert.equal(layout.kpis, 'dashStatTotal=0,dashStatSuccess=0,dashStatProgress=0,dashStatFailed=0,statTotal=0,statSuccess=0,statProgress=0,statFailed=0');
    assert.equal(layout.tipChildren, 0);
    assert.equal(layout.lqSummary, 'Inventory: 0 listing(s) — 0 draft(s) · 0 published · 0 in progress · 0 failed.');
    assert.deepEqual(layout.lqEmpty, { colSpan: 9, text: 'No listing drafts yet. Click "＋ New Draft" to prepare a listing, then start it from the Statistics section.' });
    assert.equal(layout.buttons.openTaskWindowBtn.present, true);
    assert.equal(layout.buttons.openTaskWindowBtn.disabled, false);
    assert.equal(layout.buttons.alOpenTaskBtn.disabled, false);
    assert.equal(layout.buttons.startListingBtn.disabled, false);
    assert.equal(layout.buttons.alPauseBtn.disabled, true);
    assert.equal(layout.buttons.alResumeBtn.disabled, true);
    assert.equal(layout.buttons.alStopBtn.disabled, true);
    assert.equal(layout.buttons.lqNewBtn.disabled, false);
    assert.equal(layout.buttons.lqRefreshBtn.disabled, false);
    assert.deepEqual(layout.alAccount, ['No accounts yet — add one in Account List']);
    assert.deepEqual(layout.alListing, ['No prepared listing drafts yet — create one in Listing Preparation on the Dashboard']);
    assert.equal(layout.alResults, 'No workflow results yet. Start Auto Listing to begin.');
    assert.ok(layout.leStatus.indexOf('IDLE') >= 0, 'idle status label: ' + layout.leStatus);
    assert.deepEqual(layout.forbidden, [], 'legacy duplicate panels must be removed');
    assert.equal(layout.reportsNav, false);
    assert.match(layout.aboutText, /no CSV import or export exists by design/);
    assert.equal(layout.legacyGlobals, 'object,undefined,undefined');
    return layout;
  });

  await step('Task in Progress window opens as a separate window with an idle task card, progress panel and embedded browser, and closes cleanly', async () => {
    const opened = await evalJs(win, `(async function(){
      await openTaskWindow();
      return { opened: twOpened };
    })()`);
    assert.equal(opened.opened, true, 'task window should open through openTaskWindow()');
    const tw = await getTw();
    assert.equal(tw.getTitle(), 'Task in Progress');
    assert.equal(tw.isVisible(), false, 'headless task window stays hidden');
    assert.equal(BrowserWindow.getAllWindows().length, 2);
    const twUrl = tw.webContents.getURL();
    assert.ok(twUrl.startsWith(desktop.origin + '/task-window.html'), 'unexpected task window URL: ' + twUrl);
    await waitForTw("document.readyState==='complete' && !!document.getElementById('twTaskContainer') && typeof window.hjTask==='object'", 'task window DOM ready');
    const bp = await waitUntil(async () => {
      const b = desktop.appCtx.browserPanel.current();
      return b && b.status === 'ready' && b.tabCount === 1 ? b : false;
    }, 'embedded browser ready on the fixture home page', 20000, 150);
    assert.equal(bp.url, fixtureOrigin + '/');
    assert.equal(bp.title, 'Facebook Home');
    assert.equal(bp.accountId, 'default');
    assert.equal(bp.embedded, true);
    assert.equal(bp.hasView, true);
    assert.equal(bp.tabs[0].status, 'ready');
    assert.equal(bp.tabs[0].accountId, 'default');
    assert.equal(bp.tabs[0].active, true);
    const bridge = await evalTw(`(function(){
      var forbidden = ['require','process','module','exports','ipcRenderer','Buffer','global'].filter(function(k){ return k in window; });
      return {
        frozen: Object.isFrozen(window.hjTask),
        isTaskWindow: window.hjTask.isTaskWindow,
        keys: Object.keys(window.hjTask).sort(),
        forbidden: forbidden,
        hasDesktop: typeof window.hjDesktop !== 'undefined',
        hasHJ: typeof HJ !== 'undefined',
        title: document.title
      };
    })()`);
    assert.equal(bridge.frozen, true, 'task window bridge must be frozen');
    assert.equal(bridge.isTaskWindow, true);
    assert.deepEqual(bridge.keys, ['close', 'getState', 'invoke', 'isTaskWindow', 'minimize', 'onState', 'platform']);
    assert.deepEqual(bridge.forbidden, [], 'Node globals must not be exposed to the task window');
    assert.equal(bridge.hasDesktop, false);
    assert.equal(bridge.hasHJ, false);
    assert.equal(bridge.title, 'Task in Progress');
    await waitForTw("document.getElementById('twTaskContainer').getAttribute('data-status')==='idle' && document.getElementById('hbStatusBadge').getAttribute('data-status')==='ready' && document.getElementById('hbTabs').querySelectorAll('.hb-tab').length===1", 'idle task card and ready browser badge');
    const idle = await evalTw(`(function(){
      var t = function(id){ var el = document.getElementById(id); return el ? el.textContent.trim() : null; };
      return {
        heading: t('twHeading'),
        taskName: t('twTaskName'),
        taskStatus: t('twTaskStatus'),
        taskStatusAttr: document.getElementById('twTaskStatus').getAttribute('data-status'),
        taskStatusValue: t('twTaskStatusValue'),
        listingNumber: t('twListingNumber'),
        completed: t('twCompleted'),
        pending: t('twPending'),
        stage: t('twWorkflowStage'),
        detail: t('twTaskDetail'),
        confirmHidden: document.getElementById('hbConfirmBox').hidden,
        confirmDisabled: document.getElementById('hbConfirmBtn').disabled,
        declineDisabled: document.getElementById('hbDeclineBtn').disabled,
        results: t('twResults'),
        badge: t('hbStatusBadge'),
        badgeAttr: document.getElementById('hbStatusBadge').getAttribute('data-status'),
        url: t('hbUrl'),
        tabs: document.querySelectorAll('#hbTabs .hb-tab').length,
        accountName: t('twAccountName'),
        accountId: t('twAccountId'),
        accountAuth: t('twAccountAuth'),
        accountBrowser: t('twAccountBrowser'),
        pauseDisabled: document.getElementById('twPauseBtn').disabled,
        resumeDisabled: document.getElementById('twResumeBtn').disabled,
        stopDisabled: document.getElementById('twStopBtn').disabled,
        editorControls: document.querySelectorAll('#twTaskContainer input, #twTaskContainer textarea, #twTaskContainer select, #lqEditor, #lqEditTitle, #lqEditDesc, #lqEditPrice, #lqRows').length,
        progressLabel: t('twProgressLabel'),
        progressPct: t('twProgressPct')
      };
    })()`);
    assert.equal(idle.heading, 'Task in Progress');
    assert.equal(idle.taskName, 'Browser-Connected Listing Workflow');
    assert.equal(idle.taskStatus, 'IDLE');
    assert.equal(idle.taskStatusAttr, 'idle');
    assert.equal(idle.taskStatusValue, 'IDLE');
    assert.equal(idle.listingNumber, '—');
    assert.equal(idle.completed, '0');
    assert.equal(idle.pending, '0');
    assert.equal(idle.stage, 'Waiting for a listing task — start Auto Listing from the dashboard Statistics section.');
    assert.equal(idle.detail, 'Sign in manually with Official Facebook Login above, then start the workflow from the dashboard.');
    assert.equal(idle.editorControls, 0, 'Task in Progress window must not contain listing editor forms');
    assert.equal(idle.confirmHidden, true);
    assert.equal(idle.confirmDisabled, true);
    assert.equal(idle.declineDisabled, true);
    assert.equal(idle.results, 'No listing results yet in this run.');
    assert.equal(idle.badge, 'READY');
    assert.equal(idle.badgeAttr, 'ready');
    assert.equal(idle.url, fixtureOrigin + '/');
    assert.equal(idle.tabs, 1);
    assert.equal(idle.accountName, 'No account selected');
    assert.equal(idle.accountId, '—');
    assert.equal(idle.accountAuth, '—');
    assert.equal(idle.accountBrowser, 'default');
    assert.equal(idle.pauseDisabled, true);
    assert.equal(idle.resumeDisabled, true);
    assert.equal(idle.stopDisabled, true);
    assert.ok(idle.progressLabel.indexOf('IDLE') >= 0, 'idle progress label: ' + idle.progressLabel);
    assert.equal(idle.progressPct, '0%');
    const guards = await evalTw(`(async function(){
      var forbidden = await window.hjTask.invoke('listings.delete', { id: 'x' });
      var blocked = await window.hjTask.invoke('browser.navigate', { url: 'https://example.com/' });
      var empty = await window.hjTask.invoke('', {});
      var status = await window.hjTask.invoke('workflow.status', {});
      return { forbidden: forbidden, blocked: blocked, empty: empty, statusOk: status && status.ok === true && typeof status.workflow === 'object' };
    })()`);
    assert.deepEqual(guards.forbidden, { ok: false, error: 'This operation is not available from the Task in Progress window.', code: 'FORBIDDEN', statusCode: 403 });
    assert.equal(guards.blocked.ok, false);
    assert.equal(guards.blocked.code, 'BROWSER_URL_BLOCKED');
    assert.deepEqual(guards.empty, { ok: false, error: 'IPC channel is required.', code: 'VALIDATION_ERROR', statusCode: 400 });
    assert.equal(guards.statusOk, true);
    await closeTaskWindow();
    const afterClose = desktop.appCtx.browserPanel.current();
    assert.equal(afterClose.status, 'not_started');
    assert.equal(afterClose.tabCount, 0);
    assert.equal(afterClose.hasView, false);
    assert.equal(afterClose.docked, false);
    return { idle, guards, afterClose: { status: afterClose.status, tabCount: afterClose.tabCount } };
  });
  await step('Edit Service Data restores all fields with price, saves to the backend and publishes the saved service to Auto Listing', async () => {
    const fixtureB64 = WF_FIXTURE_IMAGE.split('base64,')[1];
    const res = await evalJs(win, `(async function(){
      var el = function(id){ return document.getElementById(id); };
      document.querySelector('.nav[data-view="services"]').click();
      await new Promise(function(r){ setTimeout(r, 150); });
      var out = {
        active: el('services').classList.contains('active'),
        hasTitle: !!el('svcTitle'), hasDescription: !!el('svcDescription'), hasPrice: !!el('svcPrice'),
        hasCategory: !!el('svcCategory'), hasCondition: !!el('svcCondition'), hasLocation: !!el('svcLocation'),
        locationMethods: Array.from(document.querySelectorAll('input[name="svcLoc"]')).map(function(r){ return r.value; }),
        tableHeads: Array.from(document.querySelectorAll('#services table thead th')).map(function(th){ return th.textContent.trim(); }),
        emptyGrid: el('svcPicGrid').textContent.trim(),
        count0: el('svcRecordCount').textContent
      };
      svcResetForm();
      await svcSaveService();
      out.blankMsg = el('svcMsg').textContent;
      el('svcTabs').value = '5';
      el('svcCondition').value = 'Old';
      el('svcCategory').value = 'Tools';
      el('svcPrice').value = 'abc';
      el('svcTitle').value = 'Smoke Service Drill';
      el('svcDescription').value = 'Service description saved from Edit Service Data.';
      el('svcLocation').value = 'Lahore';
      document.querySelectorAll('input[name="svcLoc"]').forEach(function(r){ r.checked = (r.value === 'Search Location'); });
      await svcSaveService();
      out.badPriceMsg = el('svcMsg').textContent;
      out.recordsAfterBad = svcRecords.length;
      var bytes = atob('${fixtureB64}');
      var arr = new Uint8Array(bytes.length);
      for (var i = 0; i < bytes.length; i++) arr[i] = bytes.charCodeAt(i);
      var file = new File([arr], 'drill.png', { type: 'image/png' });
      var dt = new DataTransfer();
      dt.items.add(file);
      el('svcPicsInput').files = dt.files;
      await svcHandlePics(el('svcPicsInput').files);
      out.picMsg = el('svcMsg').textContent;
      out.picCount = el('svcPicCount').textContent;
      out.picThumbs = document.querySelectorAll('#svcPicGrid .pic-card img').length;
      el('svcPrice').value = '79.99';
      await svcSaveService();
      await new Promise(function(r){ setTimeout(r, 200); });
      out.savedMsg = el('svcMsg').textContent;
      out.records = svcRecords.length;
      var rec = svcRecords[0] || {};
      out.rec = {
        id: rec.id, status: rec.status, title: rec.title, price: rec.price, category: rec.category,
        condition: rec.condition, numTabs: rec.numTabs, locationMethod: rec.locationMethod, location: rec.location,
        imageCount: (rec.images || []).length,
        imageType: rec.images && rec.images[0] ? rec.images[0].type : '',
        imagePrefix: rec.images && rec.images[0] ? String(rec.images[0].dataUrl || '').slice(0, 22) : ''
      };
      out.rows = Array.from(document.querySelectorAll('#svcRows tr')).map(function(tr){ return Array.from(tr.children).map(function(td){ return td.textContent.trim(); }); });
      out.recordCount = el('svcRecordCount').textContent;
      out.selectText = Array.from(el('svcSelect').options).map(function(o){ return o.textContent; });
      out.alService = Array.from(el('alService').options).map(function(o){ return { value: o.value, text: o.textContent }; });
      var backendList = await HJ.invoke('services.list', {}, 'GET', '/api/services?limit=100&sort=updated_desc');
      out.backendCount = backendList.services.length;
      out.backendFirst = backendList.services[0] ? { title: backendList.services[0].title, price: backendList.services[0].price, category: backendList.services[0].category, condition: backendList.services[0].condition, images: backendList.services[0].images.length } : null;

      el('svcSelect').value = rec.id;
      svcEditService();
      out.loaded = {
        msg: el('svcMsg').textContent, price: el('svcPrice').value, title: el('svcTitle').value, tabs: el('svcTabs').value,
        cond: el('svcCondition').value, cat: el('svcCategory').value, loc: el('svcLocation').value,
        locMethod: (document.querySelector('input[name="svcLoc"]:checked') || {}).value, pics: svcPics.length
      };
      el('svcTitle').value = 'Smoke Service Drill Updated';
      el('svcPrice').value = '85.50';
      el('svcCategory').value = 'Electronics';
      await svcUpdateService();
      await new Promise(function(r){ setTimeout(r, 200); });
      out.updatedMsg = el('svcMsg').textContent;
      out.recordsAfterUpdate = svcRecords.length;
      out.updatedRec = svcRecords[0] ? { id: svcRecords[0].id, title: svcRecords[0].title, price: svcRecords[0].price, category: svcRecords[0].category, imageCount: (svcRecords[0].images || []).length } : null;
      out.alServiceAfterUpdate = Array.from(el('alService').options).map(function(o){ return o.textContent; });

      var confirms = [], orig = window.confirm;
      window.confirm = function(m){ confirms.push(String(m)); return false; };
      try { await svcDeleteService(); } finally { window.confirm = orig; }
      out.cancelDelete = { confirms: confirms.slice(), records: svcRecords.length };
      confirms = [];
      window.confirm = function(m){ confirms.push(String(m)); return true; };
      try { await svcDeleteService(); } finally { window.confirm = orig; }
      await new Promise(function(r){ setTimeout(r, 200); });
      out.deletedMsg = el('svcMsg').textContent;
      out.afterDelete = {
        confirms: confirms.slice(), records: svcRecords.length, rows: el('svcRows').textContent.trim(),
        recordCount: el('svcRecordCount').textContent,
        alService: Array.from(el('alService').options).map(function(o){ return o.textContent; })
      };
      return out;
    })()`);
    assert.equal(res.active, true);
    assert.equal(res.hasTitle, true);
    assert.equal(res.hasDescription, true);
    assert.equal(res.hasPrice, true);
    assert.equal(res.hasCategory, true);
    assert.equal(res.hasCondition, true);
    assert.equal(res.hasLocation, true);
    assert.deepEqual(res.locationMethods, ['Search Location', 'GPS Location', 'One by One', 'Random']);
    assert.deepEqual(res.tableHeads, ['Type', 'Title', 'Price', 'Category', 'Condition', 'Tabs', 'Pictures', 'Updated']);
    assert.equal(res.emptyGrid, 'No pictures uploaded yet.');
    assert.equal(res.count0, '0 records');
    assert.equal(res.blankMsg, 'Number of Tabs must be a whole number of 1 or more.');
    assert.equal(res.badPriceMsg, 'Please enter a valid Price (a positive amount like 79.99).');
    assert.equal(res.recordsAfterBad, 0);
    assert.equal(res.picMsg, 'Added 1 picture.');
    assert.equal(res.picCount, '1 / 10 pictures');
    assert.equal(res.picThumbs, 1);
    assert.equal(res.savedMsg, 'Service saved: Smoke Service Drill. It is now available to the Auto Listing workflow in Statistics.');
    assert.equal(res.records, 1);
    assert.match(res.rec.id, /^svc_/);
    assert.equal(res.rec.status, 'service');
    assert.equal(res.rec.title, 'Smoke Service Drill');
    assert.equal(res.rec.price, '79.99');
    assert.equal(res.rec.category, 'Tools');
    assert.equal(res.rec.condition, 'Old');
    assert.equal(res.rec.numTabs, 5);
    assert.equal(res.rec.locationMethod, 'Search Location');
    assert.equal(res.rec.location, 'Lahore');
    assert.equal(res.rec.imageCount, 1);
    assert.equal(res.rec.imageType, 'image/png');
    assert.equal(res.rec.imagePrefix, 'data:image/png;base64,');
    assert.equal(res.rows.length, 1);
    assert.deepEqual(res.rows[0].slice(0, 7), ['Service', 'Smoke Service Drill', '79.99', 'Tools', 'Old', '5', '1']);
    assert.equal(res.recordCount, '1 record');
    assert.deepEqual(res.selectText, ['— Select a saved service or draft —', '[Service] Smoke Service Drill']);
    assert.deepEqual(res.alService, [
      { value: '', text: 'No saved service — use prepared listing draft below' },
      { value: res.rec.id, text: 'Smoke Service Drill · $79.99 · Tools · 1 picture' }
    ]);
    assert.equal(res.backendCount, 1);
    assert.deepEqual(res.backendFirst, { title: 'Smoke Service Drill', price: '79.99', category: 'Tools', condition: 'Old', images: 1 });
    assert.equal(res.loaded.msg, 'Loaded service for editing: Smoke Service Drill.');
    assert.equal(res.loaded.price, '79.99');
    assert.equal(res.loaded.title, 'Smoke Service Drill');
    assert.equal(res.loaded.tabs, '5');
    assert.equal(res.loaded.cond, 'Old');
    assert.equal(res.loaded.cat, 'Tools');
    assert.equal(res.loaded.loc, 'Lahore');
    assert.equal(res.loaded.locMethod, 'Search Location');
    assert.equal(res.loaded.pics, 1);
    assert.equal(res.updatedMsg, 'Service updated: Smoke Service Drill Updated. It is now available to the Auto Listing workflow in Statistics.');
    assert.equal(res.recordsAfterUpdate, 1);
    assert.deepEqual(res.updatedRec, { id: res.rec.id, title: 'Smoke Service Drill Updated', price: '85.50', category: 'Electronics', imageCount: 1 });
    assert.deepEqual(res.alServiceAfterUpdate, ['No saved service — use prepared listing draft below', 'Smoke Service Drill Updated · $85.50 · Electronics · 1 picture']);
    assert.deepEqual(res.cancelDelete.confirms, ['Delete "Smoke Service Drill Updated" permanently? This cannot be undone.']);
    assert.equal(res.cancelDelete.records, 1);
    assert.deepEqual(res.afterDelete.confirms, ['Delete "Smoke Service Drill Updated" permanently? This cannot be undone.']);
    assert.equal(res.deletedMsg, 'Deleted: Smoke Service Drill Updated.');
    assert.equal(res.afterDelete.records, 0);
    assert.equal(res.afterDelete.rows, 'No services or drafts saved yet');
    assert.equal(res.afterDelete.recordCount, '0 records');
    assert.deepEqual(res.afterDelete.alService, ['No saved services yet — add one in Edit Service Data']);
    await evalJs(win, `(function(){ document.querySelector('.nav[data-view="dashboard"]').click(); return true; })()`);
    return { serviceId: res.rec.id, alService: res.alServiceAfterUpdate[0] };
  });

  await step('Account Connection window opens as a separate window with official sign-in only and closes cleanly', async () => {
    const openedVia = await evalJs(win, `(async function(){
      await openConnectionWindow();
      return { toast: document.getElementById('toast').textContent, hasButton: !!document.getElementById('openConnectionWindowBtn') };
    })()`);
    assert.equal(openedVia.hasButton, true);
    assert.equal(openedVia.toast, 'Account Connection window opened.');
    const cw = await waitUntil(() => {
      const w = desktop.getConnectionWindow();
      return w && !w.isDestroyed() && !w.webContents.isLoading() ? w : false;
    }, 'Account Connection window to be ready', 15000, 100);
    assert.equal(cw.getTitle(), 'Account Connection');
    assert.equal(cw.isVisible(), false, 'headless Account Connection window stays hidden');
    assert.equal(BrowserWindow.getAllWindows().length, 2);
    assert.ok(cw.webContents.getURL().startsWith(desktop.origin + '/connection-window.html'), 'unexpected connection window URL: ' + cw.webContents.getURL());
    const evalCw = code => cw.webContents.executeJavaScript(code, true);
    const waitCw = async (expr, label, timeout = 15000) => {
      const start = Date.now();
      let lastErr = null;
      while (Date.now() - start < timeout) {
        try {
          const ok = await evalCw('(function(){try{return !!(' + expr + ')}catch(e){return false}})()');
          if (ok) return true;
        } catch (err) { lastErr = err; }
        await wait(120);
      }
      throw new Error('Timed out waiting for Account Connection window: ' + label + (lastErr ? ' (' + lastErr.message + ')' : ''));
    };
    await waitCw("document.readyState==='complete' && typeof window.hjConnection==='object' && !!document.getElementById('cwRows') && !!document.getElementById('cwImportCookies')", 'connection window DOM ready');
    const info = await evalCw(`(function(){
      var forbidden = ['require','process','module','exports','ipcRenderer','Buffer','global'].filter(function(k){ return k in window; });
      var body = document.querySelector('.cw-body');
      var kids = body ? Array.from(body.children) : [];
      return {
        frozen: Object.isFrozen(window.hjConnection),
        isConnectionWindow: window.hjConnection.isConnectionWindow,
        keys: Object.keys(window.hjConnection).sort(),
        forbidden: forbidden,
        hasDesktop: typeof window.hjDesktop !== 'undefined',
        hasHJ: typeof window.HJ !== 'undefined',
        title: document.title,
        heading: (document.querySelector('.tb-sub') || {}).textContent,
        importExists: !!document.getElementById('cwImportCookies'),
        importPanelHead: (document.querySelector('#cwImportCookies .panelhead') || {}).textContent,
        importNote: (document.querySelector('#cwImportCookies .cw-cookie-note') || {}).textContent,
        importIsLastPanel: kids.length ? kids[kids.length - 1].id === 'cwImportCookies' || kids[kids.length - 2].id === 'cwImportCookies' : false,
        importAfterConnections: !!(document.getElementById('cwRows').compareDocumentPosition(document.getElementById('cwImportCookies')) & Node.DOCUMENT_POSITION_FOLLOWING),
        emptyRows: document.getElementById('cwRows').textContent.trim(),
        serverStatus: document.getElementById('cwServerStatus').textContent,
        addBtnText: document.getElementById('cwAddBtn').textContent
      };
    })()`);
    assert.equal(info.frozen, true, 'connection window bridge must be frozen');
    assert.equal(info.isConnectionWindow, true);
    assert.deepEqual(info.keys, ['close', 'getState', 'invoke', 'isConnectionWindow', 'minimize', 'onState', 'platform']);
    assert.deepEqual(info.forbidden, [], 'Node globals must not be exposed to the Account Connection window');
    assert.equal(info.hasDesktop, false);
    assert.equal(info.hasHJ, false);
    assert.equal(info.title, 'Account Connection');
    assert.match(info.heading, /ACCOUNT CONNECTION/);
    assert.equal(info.importExists, true);
    assert.match(info.importPanelHead, /IMPORT COOKIES — SUPPORTED SECURE INTEGRATIONS \(OPTIONAL\)/);
    assert.match(info.importNote, /kept separate at the bottom for supported secure integrations only/);
    assert.match(info.importNote, /Raw cookies, session tokens, passwords, OTPs/);
    assert.match(info.importNote, /rejected and never stored/);
    assert.match(info.importNote, /does not bypass authentication or reuse unauthorized session cookies/);
    assert.equal(info.importAfterConnections, true, 'Import Cookies section must sit below the account connection panel');
    assert.equal(info.importIsLastPanel, true, 'Import Cookies section must be the last panel at the bottom');
    assert.equal(info.emptyRows, 'No account metadata yet. Add an account above to begin.');
    assert.match(info.serverStatus, /Official (Facebook )?sign-in is not configured|configuration/i);
    assert.equal(info.addBtnText, 'Add Account');

    const guards = await evalCw(`(async function(){
      var forbidden = await window.hjConnection.invoke('listings.create', { title: 'x' });
      var blockedWorkflow = await window.hjConnection.invoke('workflow.startFromService', {});
      var blockedFs = await window.hjConnection.invoke('fs.readFile', { path: 'C:/Windows/win.ini' });
      var empty = await window.hjConnection.invoke('', {});
      var badPayload = await window.hjConnection.invoke('auth.status', 'nope');
      var state = await window.hjConnection.getState();
      var textEl = document.getElementById('cwImportText');
      textEl.value = 'c_user=123; xs=abc';
      document.getElementById('cwImportBtn').click();
      await new Promise(function(r){ setTimeout(r, 80); });
      var importMsg = document.getElementById('cwImportMsg').textContent;
      var rowsAfterReject = document.getElementById('cwRows').textContent.trim();
      return { forbidden: forbidden, blockedWorkflow: blockedWorkflow, blockedFs: blockedFs, empty: empty, badPayload: badPayload, state: state, importMsg: importMsg, rowsAfterReject: rowsAfterReject };
    })()`);
    assert.deepEqual(guards.forbidden, { ok: false, error: 'This operation is not available from the Account Connection window.', code: 'FORBIDDEN', statusCode: 403 });
    assert.deepEqual(guards.blockedWorkflow, { ok: false, error: 'This operation is not available from the Account Connection window.', code: 'FORBIDDEN', statusCode: 403 });
    assert.deepEqual(guards.blockedFs, { ok: false, error: 'This operation is not available from the Account Connection window.', code: 'FORBIDDEN', statusCode: 403 });
    assert.deepEqual(guards.empty, { ok: false, error: 'IPC channel is required.', code: 'VALIDATION_ERROR', statusCode: 400 });
    assert.deepEqual(guards.badPayload, { ok: false, error: 'IPC payload must be an object.', code: 'VALIDATION_ERROR', statusCode: 400 });
    assert.equal(guards.state.ok, true);
    assert.equal(guards.state.state.accountId, '');
    assert.equal(guards.importMsg, 'Raw cookie, session or token data was rejected and not stored. This section only accepts account name/username metadata for supported secure integrations — cookie reuse is not supported.');
    assert.equal(guards.rowsAfterReject, 'No account metadata yet. Add an account above to begin.');

    await evalCw("(function(){ document.getElementById('cwCloseBtn').click(); return true; })()");
    await waitUntil(() => desktop.getConnectionWindow() === null && BrowserWindow.getAllWindows().length === 1, 'Account Connection window to close', 8000, 100);
    assert.equal(desktop.connectionWindow.status().opened, false);
    return { bridgeKeys: info.keys, importAfterConnections: info.importAfterConnections };
  });


  await step('Chrome Profiles panel lists real detected profiles and supports Select All / Deselect All', async () => {
    const initial = await evalJs(win, `(function(){
      return {
        rows: Array.from(document.querySelectorAll('#cpRows tr[data-id]')).map(function(tr){
          return { id: tr.dataset.id, name: tr.querySelector('.cp-name').textContent, title: tr.querySelector('.cp-name').title, folder: tr.querySelector('.cp-folder').textContent, status: tr.querySelector('.cp-badge').textContent };
        }),
        total: cpEl('cpTotalCount').textContent,
        selected: cpEl('cpSelectedCount').textContent,
        backendText: cpEl('cpBackendText').textContent
      };
    })()`);
    assert.deepEqual(initial.rows.map(r => r.id), ['Default', 'Profile 2']);
    assert.deepEqual(initial.rows.map(r => r.name), ['Main Person', 'Work']);
    assert.deepEqual(initial.rows.map(r => r.folder), ['Default', 'Profile 2']);
    assert.ok(initial.rows.every(r => r.status === 'Ready'));
    assert.ok(initial.rows.every(r => /Personal Chrome profile \(browser data is never deleted\)/.test(r.title)));
    assert.equal(initial.total, '2');
    assert.equal(initial.selected, '0');
    assert.match(initial.backendText, /Chrome Profile service connected — Chrome detected · 2 profiles found/);

    const all = await evalJs(win, `(function(){
      cpEl('cpSelectAll').checked = true;
      cpEl('cpSelectAll').dispatchEvent(new Event('change', { bubbles: true }));
      return {
        selectedCount: cpEl('cpSelectedCount').textContent,
        ids: cpSelectedIds().slice().sort(),
        allChecked: cpEl('cpSelectAll').checked,
        allDisabled: cpEl('cpSelectAll').disabled,
        actionsDisabled: Array.from(document.querySelectorAll('[data-cp-action],.cp-open-btn')).some(function(b){ return b.disabled; })
      };
    })()`);
    assert.equal(all.selectedCount, '2');
    assert.deepEqual(all.ids, ['Default', 'Profile 2']);
    assert.equal(all.allChecked, true);
    assert.equal(all.allDisabled, false);
    assert.equal(all.actionsDisabled, false);

    const none = await evalJs(win, `(function(){
      cpEl('cpSelectAll').checked = false;
      cpEl('cpSelectAll').dispatchEvent(new Event('change', { bubbles: true }));
      return { selectedCount: cpEl('cpSelectedCount').textContent, ids: cpSelectedIds(), allChecked: cpEl('cpSelectAll').checked };
    })()`);
    assert.equal(none.selectedCount, '0');
    assert.deepEqual(none.ids, []);
    assert.equal(none.allChecked, false);
    return initial;
  });

  const owned = await step('application-owned Chrome profile can be created, renamed and duplicate names rejected via IPC', async () => {
    const created = await evalJs(win, `HJ.invoke('chrome.create', { name: 'Electron Owned' }).then(function(r){ return r.profile; })`);
    assert.match(created.id, /^app-[0-9a-f-]{36}$/);
    assert.equal(created.kind, 'app');
    assert.equal(created.owned, true);
    assert.equal(created.canDelete, true);
    assert.equal(created.canRemoveFromList, false);
    assert.equal(created.status, 'Ready');
    assert.ok(fs.existsSync(path.join(dataDir, 'chrome-profiles', created.id, '.hjbot-owned.json')));
    const renamed = await evalJs(win, `HJ.invoke('chrome.rename', { id: '${created.id}', name: 'Electron Owned Renamed' }).then(function(r){ return r.profile; })`);
    assert.equal(renamed.id, created.id);
    assert.equal(renamed.name, 'Electron Owned Renamed');
    const dup = await evalJs(win, `HJ.invoke('chrome.create', { name: 'electron owned renamed' }).then(function(){ return 'resolved'; }, function(e){ return { code: e.code, message: e.message }; })`);
    assert.equal(dup.code, 'PROFILE_NAME_EXISTS');
    await evalJs(win, `(async function(){ await cpLoadProfiles(true); return true; })()`);
    await waitFor(win, "cpState.profiles.length===3 && document.querySelectorAll('#cpRows tr[data-id]').length===3", 'owned profile visible in panel');
    const row = await evalJs(win, `(function(){ var tr=Array.from(document.querySelectorAll('#cpRows tr[data-id]')).find(function(x){return x.dataset.id==='${created.id}'}); return { name: tr.querySelector('.cp-name').textContent, title: tr.querySelector('.cp-name').title, status: tr.querySelector('.cp-badge').textContent }; })()`);
    assert.equal(row.name, 'Electron Owned Renamed');
    assert.match(row.title, /Application-owned Chrome profile \(created by this app\)/);
    assert.equal(row.status, 'Ready');
    return created;
  });

  await step('Delete Selected on a personal profile only removes it from the app list (browser data untouched)', async () => {
    const res = await evalJs(win, `(async function(){
      var confirms = [];
      var orig = window.confirm;
      window.confirm = function(m){ confirms.push(String(m)); return true; };
      try {
        var cb = Array.from(document.querySelectorAll('.cp-check')).find(function(c){ return c.value === 'Default'; });
        if (!cb) throw new Error('Default checkbox not found');
        cb.checked = true;
        cpSyncUi();
        await cpDeleteSelected();
        await cpLoadProfiles(true);
        return { confirms: confirms, msg: cpEl('cpMsg').textContent, ids: cpState.profiles.map(function(p){ return p.id; }), selected: cpState.selected.size, rows: document.querySelectorAll('#cpRows tr[data-id]').length };
      } finally {
        window.confirm = orig;
      }
    })()`);
    assert.equal(res.confirms.length, 1);
    assert.match(res.confirms[0], /REMOVE 1 personal Chrome profile from the app list/);
    assert.match(res.confirms[0], /will NOT be deleted or changed/);
    assert.ok(!/PERMANENTLY DELETE/.test(res.confirms[0]), 'personal-only removal must not threaten permanent deletion');
    assert.match(res.msg, /1 personal profile removed from app list \(Chrome browser data untouched\)/);
    assert.ok(!res.ids.includes('Default'));
    assert.ok(res.ids.includes('Profile 2'));
    assert.ok(res.ids.includes(owned.id));
    assert.equal(res.selected, 0);
    assert.equal(res.rows, 2);
    assert.ok(fs.existsSync(path.join(fixtureDir, 'Default', 'Preferences')), 'personal profile folder must still exist');
    const treeNow = snapshotTree(fixtureDir);
    assert.deepEqual(treeNow, snapshotTree(fixtureDir), 'fixture tree sanity');
    return res;
  });

  await step('personal profile can be restored to the app list without touching Chrome data', async () => {
    const restored = await evalJs(win, `HJ.invoke('chrome.restore', { ids: ['Default'] }).then(function(r){ return cpLoadProfiles(true).then(function(){ return r.restored; }); })`);
    assert.deepEqual(restored, ['Default']);
    await waitFor(win, "cpState.profiles.length===3 && document.querySelectorAll('#cpRows tr[data-id]').length===3", 'personal profile restored in panel');
    const ids = await evalJs(win, `cpState.profiles.map(function(p){ return p.id; })`);
    assert.deepEqual(ids.slice().sort(), ['Default', 'Profile 2', owned.id].sort());
    const treeNow = snapshotTree(fixtureDir);
    assert.deepEqual(treeNow, beforeFixture, 'restore must not modify Chrome profile files');
    return restored;
  });

  await step('Delete Selected on an application-owned profile warns and permanently deletes its folder', async () => {
    const res = await evalJs(win, `(async function(){
      var confirms = [];
      var orig = window.confirm;
      window.confirm = function(m){ confirms.push(String(m)); return true; };
      try {
        var cb = Array.from(document.querySelectorAll('.cp-check')).find(function(c){ return c.value === '${owned.id}'; });
        if (!cb) throw new Error('Owned checkbox not found');
        cb.checked = true;
        cpSyncUi();
        await cpDeleteSelected();
        await cpLoadProfiles(true);
        return { confirms: confirms, msg: cpEl('cpMsg').textContent, ids: cpState.profiles.map(function(p){ return p.id; }), selected: cpState.selected.size };
      } finally {
        window.confirm = orig;
      }
    })()`);
    assert.equal(res.confirms.length, 1);
    assert.match(res.confirms[0], /PERMANENTLY DELETE 1 application-owned Chrome profile created by this app/);
    assert.match(res.confirms[0], /THIS CANNOT BE UNDONE/);
    assert.ok(!/REMOVE 1 personal/.test(res.confirms[0]));
    assert.match(res.msg, /1 app-owned profile permanently deleted/);
    assert.ok(!res.ids.includes(owned.id));
    assert.deepEqual(res.ids.slice().sort(), ['Default', 'Profile 2']);
    assert.equal(fs.existsSync(path.join(dataDir, 'chrome-profiles', owned.id)), false, 'app-owned folder must be deleted');
    return res;
  });

  await step('ALL DELETE asks for confirmation, honours cancel, and only hides personal profiles', async () => {
    const cancelled = await evalJs(win, `(async function(){
      var confirms = [];
      var orig = window.confirm;
      window.confirm = function(m){ confirms.push(String(m)); return false; };
      try {
        await cpDeleteAll();
        return { confirms: confirms, msg: cpEl('cpMsg').textContent, count: cpState.profiles.length };
      } finally {
        window.confirm = orig;
      }
    })()`);
    assert.equal(cancelled.confirms.length, 1);
    assert.match(cancelled.confirms[0], /REMOVE 2 personal Chrome profiles from the app list/);
    assert.ok(!/PERMANENTLY DELETE/.test(cancelled.confirms[0]));
    assert.match(cancelled.msg, /ALL DELETE cancelled/);
    assert.equal(cancelled.count, 2);

    const done = await evalJs(win, `(async function(){
      var confirms = [];
      var orig = window.confirm;
      window.confirm = function(m){ confirms.push(String(m)); return true; };
      try {
        await cpDeleteAll();
        await cpLoadProfiles(true);
        return { confirms: confirms, msg: cpEl('cpMsg').textContent, count: cpState.profiles.length, emptyText: (document.querySelector('#cpRows .cp-empty') || {}).textContent || '' };
      } finally {
        window.confirm = orig;
      }
    })()`);
    assert.equal(done.confirms.length, 1);
    assert.match(done.confirms[0], /REMOVE 2 personal Chrome profiles from the app list/);
    assert.match(done.confirms[0], /will NOT be deleted or changed/);
    assert.match(done.msg, /2 personal profiles removed from app list \(Chrome browser data untouched\)/);
    assert.equal(done.count, 0);
    assert.match(done.emptyText, /No Chrome profile found|No Chrome profiles found/i);
    assert.ok(fs.existsSync(path.join(fixtureDir, 'Default', 'Preferences')));
    assert.ok(fs.existsSync(path.join(fixtureDir, 'Profile 2', 'Preferences')));
    const treeAfter = snapshotTree(fixtureDir);
    assert.deepEqual(treeAfter, beforeFixture, 'ALL DELETE must never modify personal Chrome profile files');

    const restored = await evalJs(win, `HJ.invoke('chrome.restore', {}).then(function(r){ return cpLoadProfiles(true).then(function(){ return r.restored; }); })`);
    assert.deepEqual(restored.slice().sort(), ['Default', 'Profile 2']);
    await waitFor(win, "cpState.profiles.length===2 && document.querySelectorAll('#cpRows tr[data-id]').length===2", 'profiles restored after ALL DELETE');
    return { cancelled, done };
  });

  await step('Slow Open delay preference saves through the preferences API and is shown in the panel', async () => {
    const prefs = await evalJs(win, `(async function(){
      var i = cpEl('cpDelay');
      i.value = '750';
      i.dispatchEvent(new Event('input', { bubbles: true }));
      i.dispatchEvent(new Event('change', { bubbles: true }));
      await cpSleep(300);
      return HJ.invoke('preferences.get', {});
    })()`);
    assert.equal(prefs.preferences.chromeSlowOpenDelayMs, 750);
    assert.equal(prefs.preferences.lastSelectedView, 'profiles');
    return prefs.preferences;
  });

  await step('Account List adds accounts with validation, shows secure status badges, refreshes and deletes with confirmation', async () => {
    const res = await evalJs(win, `(async function(){
      document.querySelector('.nav[data-view="accounts"]').click();
      await new Promise(function(r){ setTimeout(r, 120); });
      var viewActive = document.getElementById('accounts').classList.contains('active');
      var heads = Array.from(document.querySelectorAll('#accountListPanel table thead th')).map(function(th){ return th.textContent.trim(); });
      var emptyText = document.getElementById('rows').textContent;
      function rowInfo(){
        return Array.from(document.querySelectorAll('#rows tr')).map(function(tr){
          return {
            cells: Array.from(tr.children).map(function(td){ return td.textContent.trim(); }),
            buttons: Array.from(tr.querySelectorAll('button')).map(function(b){ return b.textContent.trim(); })
          };
        });
      }
      function setInputs(n, u){ document.getElementById('acctName').value = n; document.getElementById('acctUser').value = u; }
      function snap(){
        return {
          msg: document.getElementById('acctMsg').textContent,
          cls: document.getElementById('acctMsg').className,
          rows: rowInfo(),
          count: ckAccounts.length
        };
      }
      setInputs('Smoke Account', 'smoke_user');
      await accountListAdd();
      var added = snap();
      added.inputsCleared = document.getElementById('acctName').value === '' && document.getElementById('acctUser').value === '';
      added.stored = ckAccounts.map(function(a){ return { id: a.id, name: a.name, username: a.username, cookieStatus: a.cookieStatus, authStatus: a.authStatus }; });

      var errCases = [];
      var cases = [['Smoke Account 2', 'SMOKE_USER'], ['Bad=Name', 'good_user'], ['Valid Name', 'x'], ['c_user=123; xs=abc', 'good_user'], ['', 'good_user']];
      for (var i = 0; i < cases.length; i++) {
        setInputs(cases[i][0], cases[i][1]);
        await accountListAdd();
        errCases.push(snap());
      }
      setInputs('', '');

      await accountListRefresh();
      var refreshed = { toast: document.getElementById('toast').textContent, statConnected: document.getElementById('statConnected').textContent };

      var confirms = [], origConfirm = window.confirm;
      window.confirm = function(m){ confirms.push(String(m)); return false; };
      try { await ckDelete('ACC-1001'); } finally { window.confirm = origConfirm; }
      var cancelDelete = { confirms: confirms.slice(), count: ckAccounts.length, rows: document.querySelectorAll('#rows tr').length, hasActions: !!document.querySelector('#rows .ck-actions') };

      confirms = [];
      window.confirm = function(m){ confirms.push(String(m)); return true; };
      try { await ckDelete('ACC-1001'); } finally { window.confirm = origConfirm; }
      var confirmedDelete = { confirms: confirms.slice(), count: ckAccounts.length, emptyText: document.getElementById('rows').textContent, statConnected: document.getElementById('statConnected').textContent, toast: document.getElementById('toast').textContent, hasActions: !!document.querySelector('#rows .ck-actions') };

      document.querySelector('.nav[data-view="cookies"]').click();
      return { viewActive: viewActive, heads: heads, emptyText: emptyText, added: added, errCases: errCases, refreshed: refreshed, cancelDelete: cancelDelete, confirmedDelete: confirmedDelete };
    })()`);
    assert.equal(res.viewActive, true);
    assert.deepEqual(res.heads, ['Account ID', 'Account Name', 'Username', 'Status', 'Authentication', 'Cookie Status', 'Workflow Step', 'Actions']);
    assert.equal(res.emptyText, 'No accounts added yet. Add an account above and connect it with Official Login.');
    assert.equal(res.added.msg, 'Account added: ACC-1001 — Smoke Account (@smoke_user). Click Official Login to connect it with the official Facebook sign-in.');
    assert.equal(res.added.cls, 'message ok');
    assert.equal(res.added.inputsCleared, true);
    assert.equal(res.added.count, 1);
    assert.deepEqual(res.added.stored, [{ id: 'ACC-1001', name: 'Smoke Account', username: 'smoke_user', cookieStatus: 'Not Stored', authStatus: 'Not Authenticated' }]);
    assert.equal(res.added.rows.length, 1);
    assert.deepEqual(res.added.rows[0].cells, ['ACC-1001', 'Smoke Account', '@smoke_user', 'Not Connected', 'Not Authenticated', 'Not Stored', 'Official Login required', 'Official LoginCheck StatusDelete']);
    assert.deepEqual(res.added.rows[0].buttons, ['Official Login', 'Check Status', 'Delete']);

    const expectedErrors = [
      'Cannot add account: username is already saved.',
      'Cannot add account: Credential-like data is not accepted.',
      'Cannot add account: Username must be 2–64 characters (letters, numbers, . _ @ -).',
      'Cannot add account: Credential-like data is not accepted.',
      'Cannot add account: Missing Account Name.'
    ];
    assert.equal(res.errCases.length, expectedErrors.length);
    res.errCases.forEach((c, i) => {
      assert.equal(c.msg, expectedErrors[i], 'validation case ' + i);
      assert.equal(c.cls, 'message err', 'validation case class ' + i);
      assert.equal(c.count, 1, 'validation case must not add an account');
      assert.equal(c.rows.length, 1);
    });

    assert.equal(res.refreshed.toast, 'Account List refreshed: 1 account(s), 0 authenticated.');
    assert.equal(res.refreshed.statConnected, '0');

    assert.deepEqual(res.cancelDelete.confirms, ['Delete account ACC-1001 — Smoke Account (@smoke_user)? This cannot be undone.']);
    assert.equal(res.cancelDelete.count, 1);
    assert.equal(res.cancelDelete.rows, 1);
    assert.equal(res.cancelDelete.hasActions, true);

    assert.deepEqual(res.confirmedDelete.confirms, ['Delete account ACC-1001 — Smoke Account (@smoke_user)? This cannot be undone.']);
    assert.equal(res.confirmedDelete.count, 0);
    assert.equal(res.confirmedDelete.emptyText, 'No accounts added yet. Add an account above and connect it with Official Login.');
    assert.equal(res.confirmedDelete.statConnected, '0');
    assert.match(res.confirmedDelete.toast, /Deleted account ACC-1001 — Smoke Account \(@smoke_user\)\./);
    assert.equal(res.confirmedDelete.hasActions, false);
    return { added: res.added.rows[0].cells, errors: res.errCases.length };
  });

  let lampId = '';
  let run1 = '';
  let run3 = '';
  let kettleId = '';
  let fanId = '';
  const fixtureUrl = WF_FIXTURE_IMAGE;
  const fixtureB64 = WF_FIXTURE_IMAGE.split('base64,')[1];
  const ACCOUNT_ID = 'ACC-1001';

  await step('Listing Preparation validates drafts, previews images, detects duplicates, saves, edits and deletes drafts through the real backend', async () => {
    const first = await evalJs(win, `(async function(){
      twState = twBlankState(); tipRender();
      document.querySelector('.nav[data-view="dashboard"]').click();
      lqNewDraft();
      var chips = function(){ return Array.from(document.querySelectorAll('#lqEditCheck .lq-chip')).map(function(c){ return c.textContent; }); };
      var note = function(){ var n = document.querySelector('#lqEditCard .lq-preview-note'); return { text: n.textContent, cls: n.className }; };
      var fresh = {
        editorHidden: lqEl('lqEditor').hidden,
        head: lqEl('lqEditHead').textContent,
        meta: lqEl('lqEditMeta').textContent,
        saveLabel: lqEl('lqSaveBtn').textContent,
        msg: lqEl('lqEditMsg').textContent,
        msgCls: lqEl('lqEditMsg').className,
        chips: chips(),
        note: note(),
        previewTitle: (document.querySelector('#lqEditCard .lq-preview-title') || {}).textContent,
        previewMeta: (document.querySelector('#lqEditCard .lq-preview-meta') || {}).textContent,
        previewDesc: (document.querySelector('#lqEditCard .lq-preview-desc') || {}).textContent,
        invalidCount: document.querySelectorAll('#lqEditor .lq-invalid').length
      };
      await lqSaveEdit();
      var attempted = {
        msg: lqEl('lqEditMsg').textContent,
        cls: lqEl('lqEditMsg').className,
        items: lqState.items.length,
        invalidCount: document.querySelectorAll('#lqEditor .lq-invalid').length,
        editorHidden: lqEl('lqEditor').hidden
      };
      var set = function(id, v){ lqEl(id).value = v; };
      set('lqEditTitle', 'Smoke Lamp'); set('lqEditDesc', 'Warm desk lamp in great condition.'); set('lqEditPrice', '25');
      set('lqEditCategory', 'Electronics'); set('lqEditCondition', 'New'); set('lqEditLocation', 'Lahore');
      set('lqEditImages', 'not a url');
      lqRenderPreview();
      var badImage = { chips: chips(), note: note(), invalidImages: lqEl('lqEditImages').classList.contains('lq-invalid') };
      set('lqEditImages', '');
      lqRenderPreview();
      var bytes = atob('${fixtureB64}');
      var arr = new Uint8Array(bytes.length);
      for (var i = 0; i < bytes.length; i++) arr[i] = bytes.charCodeAt(i);
      var file = new File([arr], 'lamp.png', { type: 'image/png' });
      var dt = new DataTransfer();
      dt.items.add(file);
      lqEl('lqEditImageFile').files = dt.files;
      await lqAddImages();
      var afterAdd = {
        msg: lqEl('lqEditMsg').textContent,
        cls: lqEl('lqEditMsg').className,
        imgInfo: lqEl('lqEditImgInfo').textContent,
        imgInfoThumbs: document.querySelectorAll('#lqEditImgInfo img.lq-thumb').length,
        previewThumbs: document.querySelectorAll('#lqEditCard .lq-preview-imgs img.lq-thumb').length,
        chips: chips(),
        note: note(),
        invalidCount: document.querySelectorAll('#lqEditor .lq-invalid').length,
        editingImages: lqState.editingImages.length
      };
      await lqSaveEdit();
      var savedId = lqState.selectedId;
      var item = lqState.items.find(function(x){ return x.id === savedId; }) || null;
      var saved = {
        msg: lqEl('lqEditMsg').textContent,
        cls: lqEl('lqEditMsg').className,
        head: lqEl('lqEditHead').textContent,
        meta: lqEl('lqEditMeta').textContent,
        saveLabel: lqEl('lqSaveBtn').textContent,
        items: lqState.items.length,
        summary: lqEl('lqSummary').textContent,
        editorHidden: lqEl('lqEditor').hidden,
        id: savedId,
        item: item ? { position: item.position, status: item.status, title: item.title, price: item.price, category: item.category, condition: item.condition, location: item.location, imageCount: item.images.length, firstImagePrefix: String(item.images[0] || '').slice(0, 22), duplicateOf: item.duplicateOf, batchPrefix: String(item.batchId || '').slice(0, 3) } : null
      };
      return { fresh: fresh, attempted: attempted, badImage: badImage, afterAdd: afterAdd, saved: saved };
    })()`);
    assert.equal(first.fresh.editorHidden, false);
    assert.equal(first.fresh.head, '＋ New Listing Draft');
    assert.equal(first.fresh.meta, 'not saved yet — new draft');
    assert.equal(first.fresh.saveLabel, '＋ Save Draft');
    assert.equal(first.fresh.msg, 'New listing draft — fill in the title, description, price, category, condition, location and images, then click Save Draft. Validation runs before saving, and duplicate drafts are blocked unless you tick "Allow duplicate draft".');
    assert.equal(first.fresh.msgCls, 'message');
    assert.deepEqual(first.fresh.chips, ['✗ Title', '✗ Description', '✗ Price', '✗ Category', '✗ Condition', '✗ Location', 'Images: 0 of 10 — add one for the browser workflow', '✗ Not ready for the browser workflow yet']);
    assert.deepEqual(first.fresh.note, { text: 'Validation: 6 problem(s) — Title is required.', cls: 'lq-preview-note' });
    assert.equal(first.fresh.previewTitle, '(no title yet)');
    assert.equal(first.fresh.previewMeta, 'Price: not set  ·  Category: not set  ·  Condition: not set  ·  Location: not set');
    assert.equal(first.fresh.previewDesc, '(no description yet)');
    assert.equal(first.fresh.invalidCount, 6);
    assert.equal(first.attempted.msg, 'Draft not saved: Title is required.');
    assert.equal(first.attempted.cls, 'message err');
    assert.equal(first.attempted.items, 0);
    assert.equal(first.attempted.invalidCount, 6);
    assert.equal(first.attempted.editorHidden, false);

    assert.deepEqual(first.badImage.chips, ['✓ Title', '✓ Description', '✓ Price', '✓ Category', '✓ Condition', '✓ Location', '✗ Images: 1 of 10', '✗ Not ready for the browser workflow yet']);
    assert.deepEqual(first.badImage.note, { text: 'Validation: 1 problem(s) — Each image must be an http(s) URL or a PNG, JPEG or WEBP image.', cls: 'lq-preview-note' });
    assert.equal(first.badImage.invalidImages, true);

    assert.equal(first.afterAdd.msg, 'Added 1 image(s) to the draft. Click Save Draft to store them.');
    assert.equal(first.afterAdd.cls, 'message');
    assert.match(first.afterAdd.imgInfo, /^Uploaded image files in this draft: 1 of 10\./);
    assert.equal(first.afterAdd.imgInfoThumbs, 1);
    assert.equal(first.afterAdd.previewThumbs, 1);
    assert.deepEqual(first.afterAdd.chips, ['✓ Title', '✓ Description', '✓ Price', '✓ Category', '✓ Condition', '✓ Location', 'Images: 1 of 10', '✓ Ready for the Task in Progress browser workflow']);
    assert.deepEqual(first.afterAdd.note, { text: 'Validation passed. Drafts are stored locally — nothing is published until you review and confirm inside Task in Progress.', cls: 'lq-preview-note ok' });
    assert.equal(first.afterAdd.invalidCount, 0);
    assert.equal(first.afterAdd.editingImages, 1);

    assert.equal(first.saved.msg, 'Draft created: "Smoke Lamp" (1 image(s), price $25, category Electronics, location Lahore). Stored in the inventory — nothing was published.');
    assert.equal(first.saved.cls, 'message ok');
    assert.equal(first.saved.head, '✎ Edit Listing Draft');
    assert.match(first.saved.meta, /^#1 · Draft · batch lb_/);
    assert.equal(first.saved.saveLabel, 'Save Changes');
    assert.equal(first.saved.items, 1);
    assert.equal(first.saved.summary, 'Inventory: 1 listing(s) — 1 draft(s) · 0 published · 0 in progress · 0 failed.');
    assert.equal(first.saved.editorHidden, false);
    assert.ok(first.saved.item);
    assert.equal(first.saved.item.position, 1);
    assert.equal(first.saved.item.status, 'draft');
    assert.equal(first.saved.item.title, 'Smoke Lamp');
    assert.equal(first.saved.item.price, '25');
    assert.equal(first.saved.item.category, 'Electronics');
    assert.equal(first.saved.item.condition, 'New');
    assert.equal(first.saved.item.location, 'Lahore');
    assert.equal(first.saved.item.imageCount, 1);
    assert.equal(first.saved.item.firstImagePrefix, 'data:image/png;base64,');
    assert.equal(first.saved.item.duplicateOf, null);
    assert.equal(first.saved.item.batchPrefix, 'lb_');
    lampId = first.saved.id;
    assert.match(lampId, /^lq_/);

    const second = await evalJs(win, `(async function(){
      var set = function(id, v){ lqEl(id).value = v; };
      var chips = function(){ return Array.from(document.querySelectorAll('#lqEditCheck .lq-chip')).map(function(c){ return c.textContent; }); };
      var note = function(){ var n = document.querySelector('#lqEditCard .lq-preview-note'); return { text: n.textContent, cls: n.className }; };
      var msg = function(){ return { msg: lqEl('lqEditMsg').textContent, cls: lqEl('lqEditMsg').className }; };
      var fill = function(d){ set('lqEditTitle', d.title); set('lqEditDesc', d.desc); set('lqEditPrice', d.price); set('lqEditCategory', d.cat); set('lqEditCondition', d.cond); set('lqEditLocation', d.loc); set('lqEditImages', d.img || ''); lqRenderPreview(); };
      var out = {};
      lqNewDraft();
      fill({ title: 'Smoke Lamp', desc: 'Second lamp with identical fields.', price: '25', cat: 'Electronics', cond: 'New', loc: 'Lahore', img: ${JSON.stringify(fixtureUrl)} });
      out.dupPreview = { chips: chips(), note: note(), invalidTitle: lqEl('lqEditTitle').classList.contains('lq-invalid') };
      await lqSaveEdit();
      out.blocked = Object.assign(msg(), { items: lqState.items.length, invalidTitle: lqEl('lqEditTitle').classList.contains('lq-invalid'), editorHidden: lqEl('lqEditor').hidden });
      lqEl('lqEditAllowDup').checked = true;
      await lqSaveEdit();
      var dupItem = lqState.items.find(function(x){ return x.id === lqState.selectedId; }) || null;
      out.allowed = Object.assign(msg(), {
        items: lqState.items.length,
        summary: lqEl('lqSummary').textContent,
        id: dupItem ? dupItem.id : '',
        position: dupItem ? dupItem.position : 0,
        duplicateOf: dupItem ? dupItem.duplicateOf : '',
        dupBadge: (function(){ var tr = dupItem ? document.querySelector('#lqRows tr[data-id="' + dupItem.id + '"]') : null; var b = tr ? tr.querySelector('.rp-badge.warn') : null; return b ? b.textContent : null; })()
      });
      var confirms = [], origConfirm = window.confirm;
      window.confirm = function(m){ confirms.push(String(m)); return true; };
      try { await lqDelete(out.allowed.id); } finally { window.confirm = origConfirm; }
      var lampAfter = lqState.items.find(function(x){ return x.title === 'Smoke Lamp'; }) || {};
      out.afterDupDelete = { confirms: confirms.slice(), msg: lqEl('lqMsg').textContent, cls: lqEl('lqMsg').className, items: lqState.items.length, summary: lqEl('lqSummary').textContent, lampDuplicateOf: lampAfter.duplicateOf === undefined ? 'missing' : lampAfter.duplicateOf };

      lqNewDraft();
      fill({ title: 'Smoke Kettle', desc: 'Electric kettle, lightly used.', price: '40', cat: 'Household', cond: 'Used - Good', loc: 'Karachi', img: ${JSON.stringify(fixtureUrl)} });
      await lqSaveEdit();
      out.kettle = Object.assign(msg(), { id: lqState.selectedId, items: lqState.items.length });

      lqNewDraft();
      fill({ title: 'Smoke Fan', desc: 'Standing fan with three speeds.', price: '60', cat: 'Household', cond: 'Used - Good', loc: 'Islamabad', img: ${JSON.stringify(fixtureUrl)} });
      await lqSaveEdit();
      out.fan = Object.assign(msg(), { id: lqState.selectedId, items: lqState.items.length });

      lqNewDraft();
      fill({ title: 'Smoke Temp', desc: 'Temporary draft for delete test.', price: '5', cat: 'Other', cond: 'Used - Fair', loc: 'Multan', img: ${JSON.stringify(fixtureUrl)} });
      await lqSaveEdit();
      var tempItem = lqState.items.find(function(x){ return x.id === lqState.selectedId; }) || null;
      out.temp = Object.assign(msg(), { id: tempItem ? tempItem.id : '', position: tempItem ? tempItem.position : 0, items: lqState.items.length });
      out.summaryBeforeTempDelete = lqEl('lqSummary').textContent;

      confirms = [];
      window.confirm = function(m){ confirms.push(String(m)); return false; };
      try { await lqDelete(out.temp.id); } finally { window.confirm = origConfirm; }
      out.tempCancel = { confirms: confirms.slice(), items: lqState.items.length };
      confirms = [];
      window.confirm = function(m){ confirms.push(String(m)); return true; };
      try { await lqDelete(out.temp.id); } finally { window.confirm = origConfirm; }
      out.tempDelete = { confirms: confirms.slice(), msg: lqEl('lqMsg').textContent, cls: lqEl('lqMsg').className, items: lqState.items.length, summary: lqEl('lqSummary').textContent, editorHidden: lqEl('lqEditor').hidden, rows: document.querySelectorAll('#lqRows tr[data-id]').length };
      return out;
    })()`);
    assert.deepEqual(second.dupPreview.chips, ['✓ Title', '✓ Description', '✓ Price', '✓ Category', '✓ Condition', '✓ Location', 'Images: 1 of 10', '⚠ Duplicate of #1 "Smoke Lamp"', '⚠ Duplicate — tick "Allow duplicate draft" or change the fields']);
    assert.deepEqual(second.dupPreview.note, { text: 'Duplicate warning: #1 "Smoke Lamp" has the same title, price, category, condition and location. Tick "Allow duplicate draft" to save it anyway.', cls: 'lq-preview-note' });
    assert.equal(second.dupPreview.invalidTitle, false);
    assert.equal(second.blocked.msg, 'Draft not saved: A duplicate draft already exists — #1 "Smoke Lamp" has the same title, price, category, condition and location. Change one of those fields or tick "Allow duplicate draft" to save anyway.');
    assert.equal(second.blocked.cls, 'message err');
    assert.equal(second.blocked.items, 1);
    assert.equal(second.blocked.invalidTitle, true);
    assert.equal(second.blocked.editorHidden, false);
    assert.match(second.allowed.msg, /^Draft created: "Smoke Lamp" \(1 image\(s\), price \$25, category Electronics, location Lahore\)\. Stored in the inventory — nothing was published\.$/);
    assert.equal(second.allowed.cls, 'message ok');
    assert.equal(second.allowed.items, 2);
    assert.equal(second.allowed.summary, 'Inventory: 2 listing(s) — 2 draft(s) · 0 published · 0 in progress · 0 failed · 2 duplicate(s) flagged.');
    assert.equal(second.allowed.position, 2);
    assert.equal(second.allowed.duplicateOf, lampId);
    assert.equal(second.allowed.dupBadge, 'Duplicate of #1');
    assert.deepEqual(second.afterDupDelete.confirms, ['Delete listing draft #2 "Smoke Lamp" from the listing queue?']);
    assert.equal(second.afterDupDelete.msg, 'Deleted listing draft #2 "Smoke Lamp" from the queue.');
    assert.equal(second.afterDupDelete.cls, 'message');
    assert.equal(second.afterDupDelete.items, 1);
    assert.equal(second.afterDupDelete.summary, 'Inventory: 1 listing(s) — 1 draft(s) · 0 published · 0 in progress · 0 failed.');
    assert.equal(second.afterDupDelete.lampDuplicateOf, null);

    assert.equal(second.kettle.msg, 'Draft created: "Smoke Kettle" (1 image(s), price $40, category Household, location Karachi). Stored in the inventory — nothing was published.');
    assert.equal(second.kettle.cls, 'message ok');
    assert.equal(second.kettle.items, 2);
    assert.equal(second.fan.msg, 'Draft created: "Smoke Fan" (1 image(s), price $60, category Household, location Islamabad). Stored in the inventory — nothing was published.');
    assert.equal(second.fan.cls, 'message ok');
    assert.equal(second.fan.items, 3);
    assert.equal(second.temp.msg, 'Draft created: "Smoke Temp" (1 image(s), price $5, category Other, location Multan). Stored in the inventory — nothing was published.');
    assert.equal(second.temp.items, 4);
    assert.equal(second.temp.position, 4);
    assert.equal(second.summaryBeforeTempDelete, 'Inventory: 4 listing(s) — 4 draft(s) · 0 published · 0 in progress · 0 failed.');
    assert.deepEqual(second.tempCancel.confirms, ['Delete listing draft #4 "Smoke Temp" from the listing queue?']);
    assert.equal(second.tempCancel.items, 4);
    assert.deepEqual(second.tempDelete.confirms, ['Delete listing draft #4 "Smoke Temp" from the listing queue?']);
    assert.equal(second.tempDelete.msg, 'Deleted listing draft #4 "Smoke Temp" from the queue.');
    assert.equal(second.tempDelete.cls, 'message');
    assert.equal(second.tempDelete.items, 3);
    assert.equal(second.tempDelete.summary, 'Inventory: 3 listing(s) — 3 draft(s) · 0 published · 0 in progress · 0 failed.');
    assert.equal(second.tempDelete.editorHidden, true);
    assert.equal(second.tempDelete.rows, 3);
    kettleId = second.kettle.id;
    fanId = second.fan.id;
    assert.match(kettleId, /^lq_/);
    assert.match(fanId, /^lq_/);

    const fin = await evalJs(win, `(async function(){
      var lampId = ${JSON.stringify(lampId)};
      var set = function(id, v){ lqEl(id).value = v; };
      var out = {};
      lqOpenEditor(lampId);
      out.opened = { head: lqEl('lqEditHead').textContent, hidden: lqEl('lqEditor').hidden, title: lqEl('lqEditTitle').value, price: lqEl('lqEditPrice').value, saveLabel: lqEl('lqSaveBtn').textContent, meta: lqEl('lqEditMeta').textContent, imgInfo: lqEl('lqEditImgInfo').textContent, editMsg: lqEl('lqEditMsg').textContent };
      set('lqEditPrice', '26'); lqRenderPreview();
      await lqSaveEdit();
      out.edited = { msg: lqEl('lqEditMsg').textContent, cls: lqEl('lqEditMsg').className, price: (lqState.items.find(function(x){ return x.id === lampId; }) || {}).price };
      set('lqEditPrice', '25'); lqRenderPreview();
      await lqSaveEdit();
      out.reverted = { msg: lqEl('lqEditMsg').textContent, cls: lqEl('lqEditMsg').className, price: (lqState.items.find(function(x){ return x.id === lampId; }) || {}).price };
      lqCloseEditor();
      out.closed = { hidden: lqEl('lqEditor').hidden, editMsg: lqEl('lqEditMsg').textContent };
      await lqRefresh();
      out.refreshed = { msg: lqEl('lqMsg').textContent, cls: lqEl('lqMsg').className };
      var tr = document.querySelector('#lqRows tr[data-id="' + lampId + '"]');
      if (tr) {
        var cells = Array.from(tr.children);
        out.lampRow = { cells: cells.map(function(td){ return td.textContent.trim(); }), resCls: cells[7] ? cells[7].className : '', buttons: Array.from(tr.querySelectorAll('button')).map(function(b){ return b.textContent.trim(); }) };
      } else { out.lampRow = null; }
      out.rows = document.querySelectorAll('#lqRows tr[data-id]').length;
      var t = function(id){ var el = document.getElementById(id); return el ? el.textContent.trim() : null; };
      out.kpis = { statTotal: t('statTotal'), statSuccess: t('statSuccess'), statProgress: t('statProgress'), statFailed: t('statFailed'), dashStatTotal: t('dashStatTotal'), dashStatSuccess: t('dashStatSuccess'), dashStatProgress: t('dashStatProgress'), dashStatFailed: t('dashStatFailed') };
      out.summary = lqEl('lqSummary').textContent;
      out.breakdown = t('statBreakdown');
      out.alListing = Array.from(lqEl('alListing').options).map(function(o){ return o.textContent.trim(); });
      return out;
    })()`);
    assert.deepEqual(fin.opened, {
      head: '✎ Edit Listing Draft', hidden: false, title: 'Smoke Lamp', price: '25', saveLabel: 'Save Changes',
      meta: fin.opened.meta, imgInfo: fin.opened.imgInfo,
      editMsg: 'Edit the draft fields, then click Save Changes. Changes are stored in the local listing queue.'
    });
    assert.match(fin.opened.meta, /^#1 · Draft · batch lb_/);
    assert.match(fin.opened.imgInfo, /^Uploaded image files in this draft: 1 of 10\./);
    assert.equal(fin.edited.msg, 'Draft saved: "Smoke Lamp" (1 image(s), price $26, category Electronics, location Lahore).');
    assert.equal(fin.edited.cls, 'message ok');
    assert.equal(fin.edited.price, '26');
    assert.equal(fin.reverted.msg, 'Draft saved: "Smoke Lamp" (1 image(s), price $25, category Electronics, location Lahore).');
    assert.equal(fin.reverted.cls, 'message ok');
    assert.equal(fin.reverted.price, '25');
    assert.deepEqual(fin.closed, { hidden: true, editMsg: '' });
    assert.deepEqual(fin.refreshed, { msg: 'Queue refreshed from the backend: 3 listing(s).', cls: 'message' });
    assert.ok(fin.lampRow, 'lamp row should be rendered');
    assert.deepEqual(fin.lampRow.cells, ['1', 'Smoke LampWarm desk lamp in great condition. · 1 image(s)', 'Draft', 'New', '$25', 'Electronics', 'Lahore', 'Saved draft — not published. Start it from Statistics → Auto Listing when the account is connected.', 'Edit Delete']);
    assert.equal(fin.lampRow.resCls, 'lq-sub');
    assert.deepEqual(fin.lampRow.buttons, ['Edit', 'Delete']);
    assert.equal(fin.rows, 3);
    assert.deepEqual(fin.kpis, { statTotal: '3', statSuccess: '0', statProgress: '0', statFailed: '0', dashStatTotal: '3', dashStatSuccess: '0', dashStatProgress: '0', dashStatFailed: '0' });
    assert.equal(fin.summary, 'Inventory: 3 listing(s) — 3 draft(s) · 0 published · 0 in progress · 0 failed.');
    assert.equal(fin.breakdown, 'Drafts: 3 · In progress (queued/processing): 0 · Published: 0 · Published manually: 0 · Manual required: 0 · Failed: 0 · Cancelled: 0');
    assert.deepEqual(fin.alListing.slice().sort(), ['#1 Smoke Lamp · Draft · 1 picture', '#2 Smoke Kettle · Draft · 1 picture', '#3 Smoke Fan · Draft · 1 picture']);
    return { lampId, kettleId, fanId };
  });

  await step('Auto Listing runs the real browser-connected workflow to awaiting confirmation and publishes only after confirmation in the Task in Progress window', async () => {
    const authSvc = desktop.appCtx.auth;
    const nowIso = new Date().toISOString();
    authSvc.vault.writeRecord(authSvc._tokenFileName(ACCOUNT_ID), { provider: 'facebook', accountId: ACCOUNT_ID, accessToken: 'smoke-fixture-token-not-real', tokenType: 'bearer', expiresAt: null, connectedAt: nowIso });
    const accountMap = authSvc._loadAccountsMap();
    accountMap[ACCOUNT_ID] = { accountId: ACCOUNT_ID, provider: 'facebook', providerUserId: 'smoke-1', name: 'Smoke Official Store', username: 'smoke_official', status: 'Authenticated', connectedAt: nowIso, lastCheckedAt: nowIso, tokenExpiresAt: null };
    authSvc._saveAccountsMap(accountMap);
    assert.ok(authSvc.getAuthorizedConnection(ACCOUNT_ID), 'fixture official connection must be authorized');

    const prep = await evalJs(win, `(async function(){
      twState = twBlankState(); tipRender();
      document.querySelector('.nav[data-view="accounts"]').click();
      await new Promise(function(r){ setTimeout(r, 100); });
      document.getElementById('acctName').value = 'Smoke Official Store';
      document.getElementById('acctUser').value = 'smoke_official';
      await accountListAdd();
      await accountListRefresh();
      var addMsg = document.getElementById('acctMsg').textContent;
      var tr = document.querySelector('#rows tr');
      var row = tr ? { cells: Array.from(tr.children).map(function(td){ return td.textContent.trim(); }), buttons: Array.from(tr.querySelectorAll('button')).map(function(b){ return b.textContent.trim(); }) } : null;
      var statConnected = document.getElementById('statConnected').textContent;
      document.querySelector('.nav[data-view="statistics"]').click();
      await new Promise(function(r){ setTimeout(r, 250); });
      var opt = function(id){ return Array.from(document.getElementById(id).options).map(function(o){ return { value: o.value, text: o.textContent.trim() }; }); };
      return {
        addMsg: addMsg, row: row, statConnected: statConnected,
        viewActive: document.getElementById('statistics').classList.contains('active'),
        alAccount: opt('alAccount'), alListing: opt('alListing'),
        alAccountValue: document.getElementById('alAccount').value
      };
    })()`);
    assert.equal(prep.addMsg, 'Account added: ACC-1001 — Smoke Official Store (@smoke_official). Click Official Login to connect it with the official Facebook sign-in.');
    assert.deepEqual(prep.row.cells, ['ACC-1001', 'Smoke Official Store', '@smoke_official', 'Connected', 'Authenticated', 'Not Stored', 'Ready for auto listing', 'DisconnectCheck StatusDelete']);
    assert.deepEqual(prep.row.buttons, ['Disconnect', 'Check Status', 'Delete']);
    assert.equal(prep.statConnected, '1');
    assert.equal(prep.viewActive, true);
    assert.deepEqual(prep.alAccount, [{ value: 'ACC-1001', text: 'Smoke Official Store (@smoke_official) · ACC-1001 — Authenticated' }]);
    assert.equal(prep.alAccountValue, 'ACC-1001');
    assert.deepEqual(prep.alListing.map(o => o.text).sort(), ['#1 Smoke Lamp · Draft · 1 picture', '#2 Smoke Kettle · Draft · 1 picture', '#3 Smoke Fan · Draft · 1 picture']);

    await evalJs(win, `(async function(){ await openTaskWindow(); return true; })()`);
    await getTw();
    const bpHome = await waitUntil(async () => {
      const b = desktop.appCtx.browserPanel.current();
      return b && b.status === 'ready' && b.tabCount === 1 ? b : false;
    }, 'embedded browser ready on the fixture home page for the account', 20000, 150);
    assert.equal(bpHome.url, fixtureOrigin + '/');
    assert.equal(bpHome.accountId, ACCOUNT_ID);
    await waitForTw("document.getElementById('twTaskContainer').getAttribute('data-status')==='idle' && document.getElementById('hbStatusBadge').getAttribute('data-status')==='ready'", 'task window idle before starting');

    const started = await evalJs(win, `(async function(){
      document.getElementById('alAccount').value = ${JSON.stringify(ACCOUNT_ID)};
      document.getElementById('alListing').value = ${JSON.stringify(lampId)};
      await alStart();
      return { msg: document.getElementById('leMsg').textContent };
    })()`);
    assert.ok(!/^Could not start/.test(started.msg), 'auto listing should start: ' + started.msg);

    const awaiting1 = await waitWorkflow(w => !!w.runId && w.status === 'awaiting_confirmation', 'workflow awaiting confirmation for Smoke Lamp', 30000);
    run1 = awaiting1.runId;
    assert.equal(awaiting1.taskName, WF_TASK_NAME);
    assert.equal(awaiting1.accountId, ACCOUNT_ID);
    assert.equal(awaiting1.accountName, 'Smoke Official Store');
    assert.equal(awaiting1.listingNumber, 1);
    assert.equal(awaiting1.listingTotal, 1);
    assert.ok(awaiting1.progress < 100, 'progress must stay below 100 while awaiting confirmation');
    assert.deepEqual(awaiting1.results, []);
    assert.equal(awaiting1.stage, WF_STEPS[9].label);
    assert.equal(awaiting1.stageId, 'review-confirm');
    const c1 = awaiting1.confirmation;
    assert.ok(c1 && typeof c1.token === 'string' && c1.token.length >= 16, 'confirmation token expected');
    assert.equal(c1.listingNumber, 1);
    assert.equal(c1.title, 'Smoke Lamp');
    assert.equal(c1.description, 'Warm desk lamp in great condition.');
    assert.equal(c1.price, '25');
    assert.equal(c1.category, 'Electronics');
    assert.equal(c1.condition, 'New');
    assert.equal(c1.location, 'Lahore');
    assert.equal(c1.imagesCount, 1);
    assert.equal(c1.reviewUrl, fixtureOrigin + '/marketplace/create/item');
    assert.equal(workflowFixture.state.events.length, 0, 'nothing may be published before confirmation');
    assert.ok(workflowFixture.state.createLoads >= 1, 'the create-listing page must have been loaded');
    assert.equal((await queueItem(lampId)).status, 'processing');

    await waitDash("document.getElementById('leStatusLabel').textContent.indexOf('AWAITING CONFIRMATION')>=0 && document.getElementById('statProgress').textContent==='1' && document.getElementById('statSuccess').textContent==='0' && document.getElementById('startListingBtn').disabled===true && document.getElementById('alStopBtn').disabled===false && document.getElementById('alAccount').disabled===true && document.getElementById('alListing').disabled===true && document.getElementById('alPauseBtn').disabled===true && document.getElementById('alResumeBtn').disabled===true && !!document.getElementById('tipStatus') && document.getElementById('tipStatus').getAttribute('data-status')==='awaiting_confirmation' && document.getElementById('tipListingNumber').textContent==='1 of 1' && document.getElementById('alAccountStatus').textContent.indexOf('Workflow account: Smoke Official Store (ACC-1001)')===0", 'dashboard awaiting confirmation state');
    const dashAwait = await evalJs(win, `(function(){
      var lampRow = document.querySelector('#lqRows tr[data-id="${lampId}"]');
      return {
        lampResult: lampRow && lampRow.children[7] ? { text: lampRow.children[7].textContent, cls: lampRow.children[7].className } : null,
        progressPct: document.getElementById('leProgressPct').textContent,
        tipText: document.getElementById('tipContainer').textContent,
        tipCls: document.getElementById('tipContainer').className
      };
    })()`);
    assert.equal(dashAwait.lampResult.text, 'In the Task in Progress browser workflow — not published yet.');
    assert.equal(dashAwait.lampResult.cls, 'lq-sub');
    assert.match(dashAwait.progressPct, /^\d+%$/);
    assert.ok(dashAwait.tipText.indexOf('AWAITING CONFIRMATION') >= 0, 'dashboard tip must show awaiting confirmation');

    await waitForTw("document.getElementById('hbConfirmBox').hidden===false && document.getElementById('hbConfirmBtn').disabled===false && document.getElementById('hbDeclineBtn').disabled===false && document.getElementById('twTaskStatus').getAttribute('data-status')==='awaiting_confirmation' && document.getElementById('twWorkflowStage').textContent.indexOf('Request user review and confirmation before publishing')>=0", 'task window confirmation box visible');
    const twAwait = await evalTw(`(function(){
      var t = function(id){ var el = document.getElementById(id); return el ? el.textContent.trim() : null; };
      return {
        summary: document.getElementById('hbConfirmSummary').textContent,
        confirmHidden: document.getElementById('hbConfirmBox').hidden,
        confirmDisabled: document.getElementById('hbConfirmBtn').disabled,
        declineDisabled: document.getElementById('hbDeclineBtn').disabled,
        taskName: t('twTaskName'),
        taskStatus: t('twTaskStatus'),
        taskStatusAttr: document.getElementById('twTaskStatus').getAttribute('data-status'),
        progressLabel: t('twProgressLabel'),
        listingNumber: t('twListingNumber'),
        stage: t('twWorkflowStage'),
        detail: t('twTaskDetail'),
        accountName: t('twAccountName'),
        accountId: t('twAccountId'),
        accountAuth: t('twAccountAuth'),
        accountBrowser: t('twAccountBrowser'),
        badge: t('hbStatusBadge'),
        badgeAttr: document.getElementById('hbStatusBadge').getAttribute('data-status'),
        url: t('hbUrl'),
        tabs: document.querySelectorAll('#hbTabs .hb-tab').length,
        pauseDisabled: document.getElementById('twPauseBtn').disabled,
        resumeDisabled: document.getElementById('twResumeBtn').disabled,
        stopDisabled: document.getElementById('twStopBtn').disabled,
        editorControls: document.querySelectorAll('#twTaskContainer input, #twTaskContainer textarea, #twTaskContainer select, #lqEditor, #lqEditTitle, #lqRows').length
      };
    })()`);
    assert.equal(twAwait.confirmHidden, false);
    assert.equal(twAwait.confirmDisabled, false);
    assert.equal(twAwait.declineDisabled, false);
    assert.equal(twAwait.taskName, WF_TASK_NAME);
    assert.equal(twAwait.taskStatus, 'AWAITING CONFIRMATION');
    assert.equal(twAwait.taskStatusAttr, 'awaiting_confirmation');
    assert.ok(twAwait.progressLabel.indexOf('AWAITING CONFIRMATION') >= 0);
    assert.equal(twAwait.listingNumber, '1 of 1');
    assert.equal(twAwait.stage, WF_STEPS[9].label);
    assert.equal(twAwait.detail, 'Review listing 1 of 1 in the browser panel, then click Confirm & Publish or Decline.');
    assert.equal(twAwait.accountName, 'Smoke Official Store');
    assert.equal(twAwait.accountId, ACCOUNT_ID);
    assert.equal(twAwait.accountAuth, 'Authenticated');
    assert.equal(twAwait.accountBrowser, ACCOUNT_ID);
    assert.equal(twAwait.badge, 'READY');
    assert.equal(twAwait.badgeAttr, 'ready');
    assert.equal(twAwait.url, fixtureOrigin + '/marketplace/create/item');
    assert.ok(twAwait.tabs >= 1);
    assert.equal(twAwait.pauseDisabled, true);
    assert.equal(twAwait.resumeDisabled, true);
    assert.equal(twAwait.stopDisabled, false);
    assert.equal(twAwait.editorControls, 0);
    assert.ok(twAwait.summary.startsWith('Listing 1 of 1\nTitle: Smoke Lamp\nPrice: $25\nCategory: Electronics\nCondition: New\nLocation: Lahore\nPictures: 1\n\nReview it in the browser above'), 'unexpected confirmation summary: ' + twAwait.summary);
    const bpAwait = desktop.appCtx.browserPanel.current();
    assert.equal(bpAwait.status, 'ready');
    assert.equal(bpAwait.url, fixtureOrigin + '/marketplace/create/item');
    assert.equal(bpAwait.title, 'Create listing');
    assert.equal(bpAwait.accountId, ACCOUNT_ID);
    assert.equal(bpAwait.tabCount, 1);
    assert.equal(bpAwait.tabs[0].status, 'ready');
    assert.equal(bpAwait.tabs[0].active, true);

    await evalTw(`(function(){
      window.__confirmMsgs = [];
      window.confirm = function(m){ window.__confirmMsgs.push(String(m)); return true; };
      document.getElementById('hbConfirmBtn').click();
      return true;
    })()`);
    const completed1 = await waitWorkflow(w => w.runId === run1 && w.status === 'completed', 'workflow completed after confirmation', 30000);
    const confirmMsgs = await evalTw('window.__confirmMsgs || []');
    assert.deepEqual(confirmMsgs, ['Publish "Smoke Lamp" on Facebook Marketplace now?\n\nOnly confirm after you reviewed the listing in the embedded browser.']);
    const expectedUrl = fixtureOrigin + '/marketplace/create/item';
    assert.equal(completed1.progress, 100);
    assert.equal(completed1.completedTasks, 1);
    assert.equal(completed1.pendingTasks, 0);
    assert.equal(completed1.completedSteps, WF_STEPS.length);
    assert.equal(completed1.stage, 'Completed');
    assert.equal(completed1.confirmation, null);
    assert.equal(completed1.error, '');
    assert.equal(completed1.detail, 'Published 1 of 1 listing(s) on Facebook Marketplace and confirmed by Facebook.');
    assert.deepEqual(completed1.results, [{ listingNumber: 1, title: 'Smoke Lamp', status: 'published', message: 'Listing published successfully', url: expectedUrl }]);
    const lp = completed1.lastPublished;
    assert.ok(lp && lp.status === 'published');
    assert.equal(lp.listingNumber, 1);
    assert.equal(lp.title, 'Smoke Lamp');
    assert.equal(lp.price, '25');
    assert.equal(lp.category, 'Electronics');
    assert.equal(lp.condition, 'New');
    assert.equal(lp.location, 'Lahore');
    assert.equal(lp.imagesCount, 1);
    assert.equal(lp.message, 'Listing published successfully');
    assert.equal(lp.url, expectedUrl);
    assert.ok(!Number.isNaN(Date.parse(lp.publishedAt)), 'publishedAt must be an ISO timestamp');
    assert.equal(workflowFixture.state.events.length, 1, 'exactly one fixture publish event expected');
    const ev = workflowFixture.state.events[0];
    assert.deepEqual({ title: ev.title, description: ev.description, price: ev.price, category: ev.category, condition: ev.condition, location: ev.location, draftState: ev.draftState, files: ev.files, pageUrl: ev.pageUrl }, { title: 'Smoke Lamp', description: 'Warm desk lamp in great condition.', price: '25', category: 'Electronics', condition: 'New', location: 'Lahore', draftState: 'saved', files: ['listing-1-picture-1.png'], pageUrl: expectedUrl });
    const lampItem = await queueItem(lampId);
    assert.equal(lampItem.status, 'published');
    assert.equal(lampItem.manualUrl, expectedUrl);
    assert.ok(lampItem.publishedAt, 'publishedAt must be recorded on the queue item');

    await waitDash("document.getElementById('statSuccess').textContent==='1' && document.getElementById('statTotal').textContent==='3' && document.getElementById('statFailed').textContent==='0' && document.getElementById('statProgress').textContent==='0' && document.getElementById('dashStatSuccess').textContent==='1' && document.getElementById('leStatusLabel').textContent.indexOf('COMPLETED')>=0 && document.getElementById('leProgressPct').textContent==='100%' && document.getElementById('startListingBtn').disabled===false && document.getElementById('alStopBtn').disabled===true", 'dashboard completed state');
    const dashDone = await evalJs(win, `(function(){
      var items = Array.from(document.querySelectorAll('#alResults .al-res-item')).map(function(d){ return { text: d.textContent, cls: d.className }; });
      var lampRow = document.querySelector('#lqRows tr[data-id="${lampId}"]');
      var cells = lampRow ? Array.from(lampRow.children) : [];
      return {
        items: items,
        lampResult: cells[7] ? { cls: cells[7].className, text: cells[7].textContent } : null,
        accountStatus: document.getElementById('alAccountStatus').textContent,
        leMsg: document.getElementById('leMsg').textContent,
        leCls: document.getElementById('leMsg').className
      };
    })()`);
    assert.equal(dashDone.items[0].text, '✓ Published #1 — Smoke Lamp — Listing published successfully — ' + expectedUrl);
    assert.ok(dashDone.items[0].cls.indexOf('ok') >= 0);
    assert.ok(dashDone.items.some(it => it.text === 'Last published listing: Smoke Lamp — ' + expectedUrl));
    assert.equal(dashDone.lampResult.text, 'Published on Facebook Marketplace — ' + expectedUrl);
    assert.ok(dashDone.lampResult.cls.indexOf('lq-ok') >= 0);
    assert.ok(dashDone.accountStatus.indexOf('Workflow account: Smoke Official Store (ACC-1001)') >= 0);
    assert.equal(dashDone.leMsg, 'Published 1 of 1 listing(s) on Facebook Marketplace and confirmed by Facebook.');
    assert.ok(dashDone.leCls.indexOf('ok') >= 0);

    await waitForTw("document.getElementById('hbConfirmBox').hidden===true && document.getElementById('twTaskStatus').getAttribute('data-status')==='completed' && document.getElementById('twProgressLabel').textContent.indexOf('COMPLETED')>=0 && document.getElementById('twProgressPct').textContent==='100%' && document.querySelector('#twResults .res-item.ok')!==null", 'task window completed state');
    const twDone = await evalTw(`(function(){
      return {
        confirmHidden: document.getElementById('hbConfirmBox').hidden,
        resultsText: document.getElementById('twResults').textContent,
        okCount: document.querySelectorAll('#twResults .res-item.ok').length,
        firstBold: (document.querySelector('#twResults .res-item b') || {}).textContent || '',
        detail: document.getElementById('twTaskDetail').textContent,
        progressLabel: document.getElementById('twProgressLabel').textContent,
        badge: document.getElementById('twTaskStatus').textContent
      };
    })()`);
    assert.equal(twDone.confirmHidden, true);
    assert.equal(twDone.firstBold, '✓ Published #1 — Smoke Lamp');
    assert.ok(twDone.resultsText.indexOf('Listing published successfully') >= 0);
    assert.ok(twDone.resultsText.indexOf('Last published listing') >= 0);
    assert.ok(twDone.resultsText.indexOf(expectedUrl) >= 0);
    assert.equal(twDone.okCount, 2);
    assert.equal(twDone.detail, 'Published 1 of 1 listing(s) on Facebook Marketplace and confirmed by Facebook.');
    assert.equal(twDone.badge, 'COMPLETED');
    return { runId: run1, results: completed1.results, events: workflowFixture.state.events.length };
  });

  await step('Declining publishing, pausing, resuming and stopping are honoured by the workflow and reflected in both windows', async () => {
    const startedDecline = await evalJs(win, `(async function(){
      document.getElementById('alAccount').value = ${JSON.stringify(ACCOUNT_ID)};
      var selEl=document.getElementById('alListing');
      selEl.value = ${JSON.stringify(kettleId)};
      var preVal=selEl.value;
      await alStart();
      return { listingValue: preVal, msg: document.getElementById('leMsg').textContent };
    })()`);
    assert.equal(startedDecline.listingValue, kettleId);
    const awaiting2 = await waitWorkflow(w => !!w.runId && w.runId !== run1 && w.status === 'awaiting_confirmation', 'workflow awaiting confirmation for Smoke Kettle', 30000);
    const run2 = awaiting2.runId;
    assert.equal(awaiting2.confirmation.title, 'Smoke Kettle');
    assert.equal(workflowFixture.state.events.length, 1);
    await waitForTw("document.getElementById('hbConfirmBox').hidden===false && document.getElementById('hbConfirmBtn').disabled===false && document.getElementById('hbConfirmSummary').textContent.indexOf('Title: Smoke Kettle')>=0 && document.getElementById('twTaskStatus').getAttribute('data-status')==='awaiting_confirmation'", 'task window confirmation box for Smoke Kettle');
    await evalTw("(function(){ document.getElementById('hbDeclineBtn').click(); return true; })()");
    const stopped2 = await waitWorkflow(w => w.runId === run2 && w.status === 'stopped', 'workflow stopped after decline', 15000);
    assert.deepEqual(stopped2.results, [{ listingNumber: 1, title: 'Smoke Kettle', status: 'declined', message: 'Publishing declined by user after review.' }]);
    assert.equal(stopped2.stage, 'Publishing declined by user');
    assert.equal(stopped2.detail, 'Publishing declined by the user after review — nothing was published.');
    assert.equal(stopped2.error, '');
    assert.equal(stopped2.confirmation, null);
    assert.equal(workflowFixture.state.events.length, 1);
    assert.equal((await queueItem(kettleId)).status, 'draft');
    await waitDash("document.getElementById('alResults').textContent.indexOf('⊘ Declined #1 — Smoke Kettle — Publishing declined by user after review.')>=0 && document.getElementById('leStatusLabel').textContent.indexOf('STOPPED')>=0 && document.getElementById('statSuccess').textContent==='1' && document.getElementById('statTotal').textContent==='3' && document.getElementById('statFailed').textContent==='0' && document.getElementById('statProgress').textContent==='0' && document.getElementById('startListingBtn').disabled===false", 'dashboard declined state');
    await waitForTw("document.getElementById('hbConfirmBox').hidden===true && document.getElementById('twTaskStatus').getAttribute('data-status')==='stopped' && document.getElementById('twProgressLabel').textContent.indexOf('STOPPED')>=0 && document.getElementById('twResults').textContent.indexOf('⊘ Declined #1 — Smoke Kettle')>=0", 'task window declined state');

    await waitDash("document.getElementById('alResults').textContent.indexOf('⊘ Declined #1 — Smoke Kettle')>=0", 'declined result rendered before pause test');
    workflowFixture.state.createDelayMs = 4000;
    const started3 = await evalJs(win, `(async function(){
      document.getElementById('alAccount').value = ${JSON.stringify(ACCOUNT_ID)};
      var selEl=document.getElementById('alListing');
      selEl.value = ${JSON.stringify(fanId)};
      var preVal=selEl.value;
      await alStart();
      return { listingValue: preVal };
    })()`);
    assert.equal(started3.listingValue, fanId);
    const running3 = await waitWorkflow(w => !!w.runId && w.runId !== run2 && w.status === 'running', 'workflow running for Smoke Fan', 15000);
    run3 = running3.runId;
    await waitForTw("document.getElementById('twPauseBtn').disabled===false && document.getElementById('twTaskStatus').getAttribute('data-status')==='running' && document.getElementById('twProgressLabel').textContent.indexOf('RUNNING')>=0 && document.getElementById('twListingNumber').textContent==='1 of 1'", 'task window running with pause enabled', 8000);
    await evalTw("(function(){ document.getElementById('twPauseBtn').click(); return true; })()");
    const paused = await waitWorkflow(w => w.runId === run3 && w.status === 'paused', 'workflow paused', 10000);
    assert.equal(paused.detail, 'Paused by user — click Resume to continue or Stop to cancel.');
    await wait(700);
    const stillPaused = await workflowNow();
    assert.equal(stillPaused.status, 'paused', 'workflow must stay paused until resumed');
    assert.equal(workflowFixture.state.events.length, 1);
    await waitDash("document.getElementById('leStatusLabel').textContent.indexOf('PAUSED')>=0 && document.getElementById('alPauseBtn').disabled===true && document.getElementById('alResumeBtn').disabled===false && document.getElementById('alStopBtn').disabled===false && document.getElementById('startListingBtn').disabled===true && document.getElementById('alAccount').disabled===true && document.getElementById('alListing').disabled===true", 'dashboard paused state');
    await waitForTw("document.getElementById('twProgressLabel').textContent.indexOf('PAUSED')>=0 && document.getElementById('twPauseBtn').disabled===true && document.getElementById('twResumeBtn').disabled===false && document.getElementById('twStopBtn').disabled===false && document.getElementById('twTaskStatus').getAttribute('data-status')==='paused'", 'task window paused state');
    await evalTw("(function(){ document.getElementById('twResumeBtn').click(); return true; })()");
    const awaiting3 = await waitWorkflow(w => w.runId === run3 && w.status === 'awaiting_confirmation', 'workflow awaiting confirmation after resume', 30000);
    assert.equal(awaiting3.confirmation.title, 'Smoke Fan');
    await waitForTw("document.getElementById('hbConfirmBox').hidden===false && document.getElementById('hbConfirmBtn').disabled===false && document.getElementById('hbConfirmSummary').textContent.indexOf('Title: Smoke Fan')>=0", 'task window confirmation box for Smoke Fan');
    await evalTw("(function(){ document.getElementById('twStopBtn').click(); return true; })()");
    const stopped3 = await waitWorkflow(w => w.runId === run3 && w.status === 'stopped', 'workflow stopped at confirmation gate', 10000);
    assert.equal(stopped3.stage, 'Stopped by user');
    assert.equal(stopped3.detail, 'Automation stopped by user.');
    assert.equal(stopped3.error, '');
    assert.deepEqual(stopped3.results, []);
    assert.equal(stopped3.confirmation, null);
    assert.equal(workflowFixture.state.events.length, 1);
    assert.equal((await queueItem(fanId)).status, 'draft');
    workflowFixture.state.createDelayMs = 0;
    await waitDash("document.getElementById('leStatusLabel').textContent.indexOf('STOPPED')>=0 && document.getElementById('statProgress').textContent==='0' && document.getElementById('statFailed').textContent==='0' && document.getElementById('statSuccess').textContent==='1' && document.getElementById('alResults').textContent==='No workflow results yet. Start Auto Listing to begin.' && document.getElementById('startListingBtn').disabled===false", 'dashboard stopped state after resume and stop');
    await waitForTw("document.getElementById('hbConfirmBox').hidden===true && document.getElementById('twTaskStatus').getAttribute('data-status')==='stopped' && document.getElementById('twResults').textContent==='No listing results yet in this run.'", 'task window stopped state');
    return { declinedRun: run2, pausedRun: run3, events: workflowFixture.state.events.length };
  });

  await step('a sign-in page produces an honest error without any fake success, then cleanup leaves the dashboard empty and consistent', async () => {
    workflowFixture.state.mode = 'login';
    const startedErr = await evalJs(win, `(async function(){
      document.getElementById('alAccount').value = ${JSON.stringify(ACCOUNT_ID)};
      var selEl=document.getElementById('alListing');
      selEl.value = ${JSON.stringify(fanId)};
      var preVal=selEl.value;
      await alStart();
      return { listingValue: preVal };
    })()`);
    assert.equal(startedErr.listingValue, fanId);
    const errWf = await waitWorkflow(w => !!w.runId && w.runId !== run3 && w.status === 'error', 'workflow sign-in required error', 30000);
    const expectedSignIn = 'Facebook sign-in is required in the browser panel for account ACC-1001. Sign in there through the official Facebook login page, then start the automation again.';
    assert.equal(errWf.error, expectedSignIn);
    assert.equal(errWf.detail, expectedSignIn);
    assert.equal(errWf.stage, 'Error');
    assert.equal(errWf.confirmation, null);
    assert.deepEqual(errWf.results, []);
    assert.equal(workflowFixture.state.events.length, 1, 'no publish event may be recorded on an error');
    const failedFan = await queueItem(fanId);
    assert.equal(failedFan.status, 'failed');
    assert.equal(failedFan.errorCode, 'SIGN_IN_REQUIRED');
    assert.equal(failedFan.errorMessage, expectedSignIn);
    const bpErr = desktop.appCtx.browserPanel.current();
    assert.equal(bpErr.status, 'sign_in_required');
    assert.equal(bpErr.url, fixtureOrigin + '/login');
    const fanRowSel = '#lqRows tr[data-id="' + fanId + '"]';
    await waitDash("document.getElementById('statFailed').textContent==='1' && document.getElementById('statSuccess').textContent==='1' && document.getElementById('statProgress').textContent==='0' && document.getElementById('leStatusLabel').textContent.indexOf('ERROR')>=0 && document.getElementById('leMsg').textContent===" + JSON.stringify(expectedSignIn) + " && document.getElementById('leMsg').className.indexOf('err')>=0 && !!document.querySelector(" + JSON.stringify(fanRowSel) + ") && document.querySelector(" + JSON.stringify(fanRowSel) + ").children[7].className.indexOf('lq-err')>=0 && document.getElementById('alResults').textContent==='No workflow results yet. Start Auto Listing to begin.'", 'dashboard sign-in error state');
    const dashErr = await evalJs(win, `(function(){
      var row = document.querySelector(${JSON.stringify(fanRowSel)});
      var er = row ? row.children[7] : null;
      return { fanResult: er ? { text: er.textContent, cls: er.className } : null, leMsg: document.getElementById('leMsg').textContent, leCls: document.getElementById('leMsg').className };
    })()`);
    assert.equal(dashErr.fanResult.text, 'Not published [SIGN_IN_REQUIRED]: ' + expectedSignIn);
    assert.equal(dashErr.fanResult.cls, 'lq-err');
    assert.equal(dashErr.leMsg, expectedSignIn);
    assert.equal(dashErr.leCls, 'message err');

    await waitForTw("document.getElementById('twTaskStatus').getAttribute('data-status')==='error' && document.getElementById('twTaskError')!==null && document.getElementById('twProgressLabel').textContent.indexOf('ERROR')>=0 && document.getElementById('hbStatusBadge').getAttribute('data-status')==='sign_in_required'", 'task window error state');
    const twErr = await evalTw(`(function(){
      return {
        errorText: document.getElementById('twTaskError').textContent,
        badge: document.getElementById('hbStatusBadge').textContent,
        results: document.getElementById('twResults').textContent,
        confirmHidden: document.getElementById('hbConfirmBox').hidden,
        detail: document.getElementById('twTaskDetail').textContent,
        statusText: document.getElementById('twTaskStatus').textContent
      };
    })()`);
    assert.equal(twErr.errorText, expectedSignIn);
    assert.equal(twErr.badge, 'SIGN IN REQUIRED');
    assert.equal(twErr.results, 'No listing results yet in this run.');
    assert.equal(twErr.confirmHidden, true);
    assert.equal(twErr.detail, expectedSignIn);
    assert.equal(twErr.statusText, 'ERROR');

    const cleanup = await evalJs(win, `(async function(){
      var origConfirm = window.confirm;
      window.confirm = function(){ return true; };
      try {
        var ids = lqState.items.map(function(it){ return it.id; });
        for (var i = 0; i < ids.length; i++) await lqDelete(ids[i]);
        await lqRefresh(true);
        await ckDel('${ACCOUNT_ID}');
        await ckRefresh();
      } finally { window.confirm = origConfirm; }
      return { items: lqState.items.length, accounts: ckAccounts.length };
    })()`);
    assert.equal(cleanup.items, 0);
    assert.equal(cleanup.accounts, 0);
    const authSvc = desktop.appCtx.auth;
    authSvc._saveAccountsMap({});
    authSvc.vault.deleteRecord(authSvc._tokenFileName(ACCOUNT_ID));
    assert.equal(authSvc.getAuthorizedConnection(ACCOUNT_ID), null);

    const cleanState = await evalJs(win, `(async function(){
      await ckLoadAuthServerStatus();
      await ckRefresh();
      await lqRefresh(true);
      renderAccountList();
      var t = function(id){ var el = document.getElementById(id); return el ? el.textContent.trim() : null; };
      return {
        lqSummary: t('lqSummary'),
        lqRows: document.getElementById('lqRows').textContent,
        rows: document.getElementById('rows').textContent,
        statConnected: t('statConnected'),
        kpis: ['statTotal','statSuccess','statProgress','statFailed','dashStatTotal','dashStatSuccess','dashStatProgress','dashStatFailed'].map(function(id){ return t(id); }),
        alAccount: Array.from(document.getElementById('alAccount').options).map(function(o){ return o.textContent.trim(); }),
        alListing: Array.from(document.getElementById('alListing').options).map(function(o){ return o.textContent.trim(); }),
        alResults: t('alResults'),
        ckAccounts: ckAccounts.length
      };
    })()`);
    assert.equal(cleanState.lqSummary, 'Inventory: 0 listing(s) — 0 draft(s) · 0 published · 0 in progress · 0 failed.');
    assert.match(cleanState.lqRows, /^No listing drafts yet\. Click "＋ New Draft" to prepare a listing/);
    assert.match(cleanState.rows, /No accounts added yet\. Add an account above and connect it with Official Login\./);
    assert.equal(cleanState.statConnected, '0');
    assert.deepEqual(cleanState.kpis, ['0', '0', '0', '0', '0', '0', '0', '0']);
    assert.deepEqual(cleanState.alAccount, ['No accounts yet — add one in Account List']);
    assert.deepEqual(cleanState.alListing, ['No prepared listing drafts yet — create one in Listing Preparation on the Dashboard']);
    assert.equal(cleanState.alResults, 'No workflow results yet. Start Auto Listing to begin.');
    assert.equal(cleanState.ckAccounts, 0);

    await closeTaskWindow();
    const afterClose = desktop.appCtx.browserPanel.current();
    assert.equal(afterClose.status, 'not_started');
    assert.equal(afterClose.tabCount, 0);
    assert.equal(afterClose.hasView, false);
    assert.equal(afterClose.docked, false);
    return { error: errWf.error, cleanup: cleanup };
  });

  await step('Cookies Management tabs import, validate, batch, edit and delete accounts and reject raw cookie data', async () => {
    const res = await evalJs(win, `(async function(){
      document.querySelector('.ck-tab[data-cktab="import"]').click();
      ckEl('ckImportInput').value = 'Smoke Store, smoke_store';
      ckValidateInput('ckImportInput', 'ckImportMsg');
      var validateMsg = ckEl('ckImportMsg').textContent;
      await ckImportSingle();
      var importMsg = ckEl('ckImportMsg').textContent;
      var inputAfterImport = ckEl('ckImportInput').value;
      var first = ckAccounts[0] ? { id: ckAccounts[0].id, name: ckAccounts[0].name, username: ckAccounts[0].username, cookieStatus: ckAccounts[0].cookieStatus, authStatus: ckAccounts[0].authStatus } : null;

      ckEl('ckImportInput').value = 'c_user=12345; xs=secret99; datr=abc';
      ckValidateInput('ckImportInput', 'ckImportMsg');
      var rawValidateMsg = ckEl('ckImportMsg').textContent;
      await ckImportSingle();
      var rawImportMsg = ckEl('ckImportMsg').textContent;
      var afterBlocked = ckAccounts.length;
      ckClearImport();
      var clearedImportValue = ckEl('ckImportInput').value;

      document.querySelector('.ck-tab[data-cktab="batch"]').click();
      ckEl('ckBatchInput').value = 'Second Store, second_store\\nThird Store, bad username!\\nFourth Store, fourth.store\\nDuplicate Store, second_store';
      ckValidateInput('ckBatchInput', 'ckBatchMsg');
      var batchValidate = ckEl('ckBatchMsg').textContent;
      await ckImportBatch();
      var batchMsg = ckEl('ckBatchMsg').textContent;
      var batch = {
        okCount: ckEl('ckBatchOkCount').textContent,
        failCount: ckEl('ckBatchFailCount').textContent,
        okList: ckEl('ckBatchOkList').textContent,
        failList: ckEl('ckBatchFailList').textContent,
        stats: ckEl('ckBatchStats').textContent,
        total: ckEl('ckTotalAccounts').textContent,
        inputKept: ckEl('ckBatchInput').value.length > 0,
        accounts: ckAccounts.map(function(a){ return { id: a.id, name: a.name, username: a.username, cookieStatus: a.cookieStatus, authStatus: a.authStatus }; }).sort(function(x, y){ return x.id.localeCompare(y.id); })
      };
      ckClearBatch();
      var batchCleared = { input: ckEl('ckBatchInput').value, okCount: ckEl('ckBatchOkCount').textContent, failCount: ckEl('ckBatchFailCount').textContent, total: ckEl('ckTotalAccounts').textContent, accounts: ckAccounts.length };

      document.querySelector('.ck-tab[data-cktab="auth"]').click();
      var table = ckEl('ckAuthRows').closest('table');
      var headers = Array.from(table.querySelectorAll('thead th')).map(function(th){ return th.textContent.trim(); });
      var rowsBefore = Array.from(document.querySelectorAll('#ckAuthRows tr')).map(function(tr){
        return { text: tr.textContent, buttons: Array.from(tr.querySelectorAll('button')).map(function(b){ return b.textContent; }) };
      });
      var listCount = Array.from(document.querySelectorAll('#rows tr')).map(function(tr){ return Array.from(tr.children).map(function(td){ return td.textContent.trim(); }).join(' | '); }).join(' || ');
      var acctRowsBefore = document.querySelectorAll('#rows tr').length;

      ckView('ACC-1001');
      var detail = { hidden: ckEl('ckDetail').hidden, text: ckEl('ckDetail').textContent, msg: ckEl('ckAuthMsg').textContent };

      ckStartEdit('ACC-1001');
      var editBox = { hidden: ckEl('ckEditBox').hidden, id: ckEl('ckEditId').textContent, name: ckEl('ckEditName').value, user: ckEl('ckEditUser').value };
      ckEl('ckEditName').value = 'Smoke Store Renamed';
      await ckSaveEdit();
      await ckRefresh();
      var afterEdit = { hidden: ckEl('ckEditBox').hidden, name: (ckAccounts.find(function(a){ return a.id === 'ACC-1001'; }) || {}).name, msg: ckEl('ckAuthMsg').textContent };
      var acctListAfterEdit = Array.from(document.querySelectorAll('#rows tr')).map(function(tr){ return Array.from(tr.children).map(function(td){ return td.textContent.trim(); }).join(' | '); }).join(' || ');

      var other = ckAccounts.find(function(a){ return a.id === 'ACC-1002'; });
      ckStartEdit('ACC-1002');
      ckEl('ckEditName').value = 'Second Store';
      ckEl('ckEditUser').value = 'smoke_store';
      await ckSaveEdit();
      var dupEditMsg = ckEl('ckEditMsg').textContent;
      ckEl('ckEditUser').value = other.username;
      ckEl('ckEditName').value = 'Bad=Value';
      await ckSaveEdit();
      var badEditMsg = ckEl('ckEditMsg').textContent;
      ckCancelEdit();
      var cancelledEdit = { hidden: ckEl('ckEditBox').hidden, name: (ckAccounts.find(function(a){ return a.id === 'ACC-1002'; }) || {}).name };

      var origConfirm = window.confirm;
      window.confirm = function(){ return true; };
      try {
        await ckDelete('ACC-1001');
        var afterDelete = { count: ckAccounts.length, msg: ckEl('ckAuthMsg').textContent, detailHidden: ckEl('ckDetail').hidden, rows: document.querySelectorAll('#ckAuthRows tr').length };
        var authView = {
          yes: ckEl('ckAuthYesCount').textContent,
          no: ckEl('ckAuthNoCount').textContent,
          rows: document.querySelectorAll('#ckAuthRows tr').length,
          loginButtons: Array.from(document.querySelectorAll('#ckAuthRows .ck-mini')).filter(function(b){ return b.textContent === 'Official Login'; }).length,
          disconnectButtons: Array.from(document.querySelectorAll('#ckAuthRows .ck-mini')).filter(function(b){ return b.textContent === 'Disconnect'; }).length,
          rowText: Array.from(document.querySelectorAll('#ckAuthRows tr')).map(function(tr){ return tr.textContent; }).join('|'),
          yesList: ckEl('ckAuthYesList').textContent,
          noList: ckEl('ckAuthNoList').textContent
        };
        await ckOfficialLogin('ACC-1002');
        await new Promise(function(r){ setTimeout(r, 200); });
        var loginAttempt = { msg: ckEl('ckAuthMsg').textContent, authStatus: (ckAccounts.find(function(a){ return a.id === 'ACC-1002'; }) || {}).authStatus, hasTimer: !!ckAuthFlow.timer };

        var ids = ckAccounts.map(function(a){ return a.id; });
        for (var i = 0; i < ids.length; i++) await ckDelete(ids[i]);
        await ckRefresh();
      } finally { window.confirm = origConfirm; }
      var finalState = { accounts: ckAccounts.length, total: ckEl('ckTotalAccounts').textContent, acctListText: document.getElementById('rows').textContent, authNo: ckEl('ckAuthNoCount').textContent, detailHidden: ckEl('ckDetail').hidden, editHidden: ckEl('ckEditBox').hidden, emptyRow: ckEl('ckAuthRows').textContent, statConnected: document.getElementById('statConnected').textContent };
      return {
        validateMsg: validateMsg, importMsg: importMsg, inputAfterImport: inputAfterImport, first: first,
        rawValidateMsg: rawValidateMsg, rawImportMsg: rawImportMsg, afterBlocked: afterBlocked, clearedImportValue: clearedImportValue,
        batchValidate: batchValidate, batchMsg: batchMsg, batch: batch, batchCleared: batchCleared,
        headers: headers, rowsBefore: rowsBefore, listCount: listCount, acctRowsBefore: acctRowsBefore, acctListAfterEdit: acctListAfterEdit,
        detail: detail, editBox: editBox, afterEdit: afterEdit, dupEditMsg: dupEditMsg, badEditMsg: badEditMsg, cancelledEdit: cancelledEdit,
        afterDelete: afterDelete, authView: authView, loginAttempt: loginAttempt, finalState: finalState
      };
    })()`);
    assert.match(res.validateMsg, /Validation passed: 1 valid account record\. Ready to import\./);
    assert.match(res.importMsg, /Imported 1 account: ACC-1001 — Smoke Store \(smoke_store\)\./);
    assert.equal(res.inputAfterImport, '');
    assert.deepEqual(res.first, { id: 'ACC-1001', name: 'Smoke Store', username: 'smoke_store', cookieStatus: 'Not Stored', authStatus: 'Not Authenticated' });
    assert.match(res.rawValidateMsg, /Raw cookie, session or token data was rejected and not stored/);
    assert.match(res.rawImportMsg, /Raw cookie, session or token data was rejected and not stored/);
    assert.equal(res.afterBlocked, 1);
    assert.equal(res.clearedImportValue, '');
    assert.match(res.batchValidate, /Validation: 2 valid, 2 failed/);
    assert.match(res.batchMsg, /Batch import complete: 2 account\(s\) imported, 2 failed\. Total imported accounts: 3\./);
    assert.equal(res.batch.okCount, '2');
    assert.equal(res.batch.failCount, '2');
    assert.match(res.batch.okList, /ACC-1002 — Second Store \(@second_store\)/);
    assert.match(res.batch.okList, /ACC-1003 — Fourth Store \(@fourth\.store\)/);
    assert.match(res.batch.failList, /Line 2 — Username must be 2–64 characters/);
    assert.match(res.batch.failList, /Duplicate username/);
    assert.match(res.batch.stats, /This batch: 2 successful, 2 failed/);
    assert.equal(res.batch.total, '3');
    assert.equal(res.batch.inputKept, true);
    assert.equal(res.batch.accounts.length, 3);
    assert.deepEqual(res.batch.accounts.map(a => a.username), ['smoke_store', 'second_store', 'fourth.store']);
    assert.ok(res.batch.accounts.every(a => a.cookieStatus === 'Not Stored' && a.authStatus === 'Not Authenticated'));
    assert.equal(res.batchCleared.input, '');
    assert.equal(res.batchCleared.okCount, '0');
    assert.equal(res.batchCleared.failCount, '0');
    assert.equal(res.batchCleared.total, '3');
    assert.equal(res.batchCleared.accounts, 3);
    assert.deepEqual(res.headers, ['Account ID', 'Account Name', 'Username', 'Authentication Status', 'Cookie Status', 'Last Checked', 'Account Actions']);
    assert.equal(res.rowsBefore.length, 3);
    assert.ok(res.rowsBefore.every(r => /Official Login/.test(r.buttons.join(',')) && /Check Status/.test(r.buttons.join(',')) && /Edit/.test(r.buttons.join(',')) && /Delete/.test(r.buttons.join(','))));
    assert.ok(res.rowsBefore.every(r => r.text.includes('Not Stored') && r.text.includes('Not Authenticated')));
    assert.equal(res.acctRowsBefore, 3);
    assert.match(res.listCount, /ACC-1001 \| Smoke Store \| @smoke_store \| Not Connected \| Not Authenticated \| Not Stored \| Official Login required/);
    assert.match(res.listCount, /ACC-1002 \| Second Store \| @second_store/);
    assert.match(res.listCount, /ACC-1003 \| Fourth Store \| @fourth\.store/);
    assert.match(res.listCount, /Not Authenticated/);
    assert.match(res.listCount, /Official Login required/);
    assert.match(res.acctListAfterEdit, /ACC-1001 \| Smoke Store Renamed \| @smoke_store/);
    assert.equal(res.detail.hidden, false);
    assert.match(res.detail.text, /Account Details — ACC-1001/);
    assert.match(res.detail.text, /Cookie StatusNot Stored/);
    assert.match(res.detail.text, /Authentication StatusNot Authenticated/);
    assert.match(res.detail.msg, /Viewing ACC-1001 — Smoke Store \(@smoke_store\)\. No authentication secrets are stored or displayed\./);
    assert.equal(res.editBox.hidden, false);
    assert.equal(res.editBox.id, '— ACC-1001');
    assert.equal(res.editBox.name, 'Smoke Store');
    assert.equal(res.editBox.user, 'smoke_store');
    assert.equal(res.afterEdit.hidden, true);
    assert.equal(res.afterEdit.name, 'Smoke Store Renamed');
    assert.match(res.afterEdit.msg, /Account ACC-1001 updated: Smoke Store Renamed \(@smoke_store\)\./);
    assert.match(res.dupEditMsg, /Cannot save: Duplicate username \(already saved\)\./);
    assert.match(res.badEditMsg, /Cannot save: Credential-like data is not accepted\./);
    assert.equal(res.cancelledEdit.hidden, true);
    assert.equal(res.cancelledEdit.name, 'Second Store');
    assert.equal(res.afterDelete.count, 2);
    assert.match(res.afterDelete.msg, /Deleted account ACC-1001 — Smoke Store Renamed \(@smoke_store\)\./);
    assert.equal(res.afterDelete.detailHidden, true);
    assert.equal(res.afterDelete.rows, 2);
    assert.equal(res.authView.yes, '0');
    assert.equal(res.authView.no, '2');
    assert.equal(res.authView.rows, 2);
    assert.equal(res.authView.loginButtons, 2);
    assert.equal(res.authView.disconnectButtons, 0);
    assert.match(res.authView.rowText, /Not Authenticated/);
    assert.match(res.authView.rowText, /Not Stored/);
    assert.match(res.authView.yesList, /No authenticated accounts yet\./);
    assert.match(res.authView.noList, /ACC-1002 — Second Store \(@second_store\) · Not Authenticated/);
    assert.match(res.loginAttempt.msg, /could not start/);
    assert.match(res.loginAttempt.msg, /not configured on this PC/);
    assert.match(res.loginAttempt.msg, /Authentication status stays “Not Authenticated”/);
    assert.equal(res.loginAttempt.authStatus, 'Not Authenticated');
    assert.equal(res.loginAttempt.hasTimer, false);
    assert.equal(res.finalState.accounts, 0);
    assert.equal(res.finalState.total, '0');
    assert.match(res.finalState.acctListText, /No accounts added yet\. Add an account above and connect it with Official Login\./);
    assert.equal(res.finalState.authNo, '0');
    assert.equal(res.finalState.statConnected, '0');
    assert.equal(res.finalState.detailHidden, true);
    assert.equal(res.finalState.editHidden, true);
    assert.match(res.finalState.emptyRow, /No accounts added yet/);
    return { imported: 3, batchOk: 2, batchFailed: 2, remaining: 0 };
  });

  await step('popups and external navigation are blocked in the desktop window', async () => {
    const popup = await evalJs(win, `(function(){ var w = window.open('https://example.com/'); return String(w); })()`);
    await wait(300);
    assert.equal(popup, 'null');
    assert.equal(BrowserWindow.getAllWindows().length, 1);
    await evalJs(win, `(function(){ var a = document.createElement('a'); a.href = 'https://example.com/blocked'; a.textContent = 'external'; document.body.appendChild(a); a.click(); a.remove(); return true; })()`);
    await wait(700);
    const url = win.webContents.getURL();
    assert.ok(url.startsWith(desktop.origin + '/'), 'external navigation must be blocked, window is at: ' + url);
    assert.equal(new URL(url).origin, desktop.origin);
    return { popup, url };
  });

  await step('page reload restores saved profiles, preferences and settings from SQLite with an empty listing inventory', async () => {
    await win.loadURL(desktop.origin + '/');
    await waitFor(win, "document.readyState==='complete' && typeof HJ==='object' && !!window.hjDesktop && cpState.online===true && cpState.profiles.length===2 && document.querySelectorAll('#cpRows tr[data-id]').length===2 && cpEl('cpDelay').value==='750' && typeof ckAccounts==='object' && typeof lqState==='object' && !!lqState.summary && lqEl('lqSummary').textContent.indexOf('Inventory: 0 listing(s)')===0 && alEl('alListing').options.length===1 && alEl('alListing').options[0].textContent.trim().indexOf('No prepared listing drafts yet')===0 && alEl('alAccount').options.length===1 && alEl('alAccount').options[0].textContent.trim().indexOf('No accounts yet')===0 && document.getElementById('leStatusLabel').textContent.indexOf('IDLE')>=0", 'dashboard after reload', 25000);
    await installErrorCollector(win);
    const after = await evalJs(win, `(async function(){
      var prefs = await HJ.invoke('preferences.get', {});
      var name = await HJ.invoke('settings.get', { key: 'application.name' });
      var t = function(id){ var el = document.getElementById(id); return el ? el.textContent.trim() : null; };
      var opt = function(id){ return Array.from(document.getElementById(id).options).map(function(o){ return o.textContent.trim(); }); };
      return {
        delay: cpEl('cpDelay').value,
        cpRows: document.querySelectorAll('#cpRows tr[data-id]').length,
        cpIds: cpState.profiles.map(function(p){ return p.id; }),
        prefs: prefs.preferences,
        appName: name.value,
        taskOptions: opt('task'),
        navs: Array.from(document.querySelectorAll('.nav[data-view]')).map(function(b){ return b.dataset.view; }),
        activeNav: (document.querySelector('.nav.active') || { dataset: {} }).dataset.view,
        activeView: (document.querySelector('.view.active') || {}).id,
        statTotal: t('statTotal'),
        dashStatTotal: t('dashStatTotal'),
        lqSummary: t('lqSummary'),
        lqRows: document.getElementById('lqRows').textContent,
        rows: document.getElementById('rows').textContent,
        accounts: ckAccounts.length,
        alAccount: opt('alAccount'),
        alListing: opt('alListing'),
        alResults: t('alResults'),
        leStatus: t('leStatusLabel')
      };
    })()`);
    assert.equal(after.delay, '750');
    assert.equal(after.cpRows, 2);
    assert.deepEqual(after.cpIds, ['Default', 'Profile 2']);
    assert.equal(after.prefs.chromeSlowOpenDelayMs, 750);
    assert.equal(after.prefs.lastSelectedView, 'profiles');
    assert.equal(after.appName, 'Electron Smoke Bot');
    assert.deepEqual(after.taskOptions, ['Prepare Listing Drafts', 'Ultra Listing 100 Max']);
    assert.deepEqual(after.navs, ['dashboard', 'services', 'cookies', 'accounts', 'statistics', 'settings', 'about']);
    assert.equal(after.activeNav, 'dashboard');
    assert.equal(after.activeView, 'dashboard');
    assert.equal(after.statTotal, '0');
    assert.equal(after.dashStatTotal, '0');
    assert.equal(after.lqSummary, 'Inventory: 0 listing(s) — 0 draft(s) · 0 published · 0 in progress · 0 failed.');
    assert.match(after.lqRows, /^No listing drafts yet\. Click "＋ New Draft" to prepare a listing/);
    assert.match(after.rows, /No accounts added yet\. Add an account above and connect it with Official Login\./);
    assert.equal(after.accounts, 0);
    assert.deepEqual(after.alAccount, ['No accounts yet — add one in Account List']);
    assert.deepEqual(after.alListing, ['No prepared listing drafts yet — create one in Listing Preparation on the Dashboard']);
    assert.equal(after.alResults, 'No workflow results yet. Start Auto Listing to begin.');
    assert.ok(after.leStatus.indexOf('IDLE') >= 0, 'idle status after reload: ' + after.leStatus);
    return after;
  });

  await step('reports and database maintenance work through Electron IPC and record the real workflow activity', async () => {
    const result = await evalJs(win, `(async function(){
      var created = await HJ.invoke('errors.report', { source: 'electron-smoke', action: 'smoke_error', message: 'Electron smoke =1, "quoted"' });
      var listed = await HJ.invoke('reports.errors', { source: 'electron-smoke' });
      var resolved = await HJ.invoke('reports.resolveError', { id: created.id });
      var backup = await HJ.invoke('db.backup', { label: 'electron-smoke' });
      var backups = await HJ.invoke('db.backups', {});
      var integrity = await HJ.invoke('db.integrity', {});
      var recovery = await HJ.invoke('db.recovery', {});
      var activity = await HJ.invoke('reports.activity', { category: 'workflow', limit: 250 });
      var launches = await HJ.invoke('reports.launchLogs', { status: 'Failed' });
      var desktopActs = await HJ.invoke('reports.activity', { action: 'desktop_app_start' });
      var csvControls = Array.from(document.querySelectorAll('button, a, input, .nav')).filter(function(el){
        var txt = (el.textContent || '') + ' ' + (el.id || '') + ' ' + (el.className && typeof el.className === 'string' ? el.className : '');
        return /\bcsv\b|export|download/i.test(txt);
      }).length;
      return {
        created: created,
        listed: listed.items,
        resolved: resolved.error,
        backup: backup.backup,
        backupNames: backups.backups.map(function(b){ return b.fileName; }),
        integrity: integrity.integrity,
        recovery: recovery.recovery,
        workflowActs: activity.items.map(function(i){ return i.action; }),
        workflowCategories: Array.from(new Set(activity.items.map(function(i){ return i.category; }))),
        launchLogsShape: { total: launches.total, itemsIsArray: Array.isArray(launches.items) },
        desktopActs: desktopActs.total,
        csvControls: csvControls
      };
    })()`);
    assert.ok(Number.isInteger(result.created.id) && result.created.id > 0);
    assert.equal(result.listed.length, 1);
    assert.equal(result.listed[0].id, result.created.id);
    assert.equal(result.resolved.resolved, true);
    assert.ok(result.resolved.resolvedAt);
    assert.equal(result.backup.label, 'electron-smoke');
    assert.equal(result.backup.integrity, 'ok');
    assert.ok(result.backupNames.includes(result.backup.fileName));
    assert.ok(fs.existsSync(path.join(dataDir, 'backups', result.backup.fileName)));
    assert.equal(result.integrity.status, 'ok');
    assert.equal(result.recovery.status, 'ok');
    assert.deepEqual(result.workflowCategories, ['workflow']);
    for (const action of ['workflow_started', 'workflow_awaiting_confirmation', 'workflow_listing_published', 'workflow_publish_declined', 'workflow_stopped']) {
      assert.ok(result.workflowActs.includes(action), 'workflow activity must include ' + action + ' (got ' + result.workflowActs.join(',') + ')');
    }
    assert.ok(result.workflowActs.includes('workflow_completed'), 'workflow activity must include workflow_completed');
    assert.equal(result.launchLogsShape.itemsIsArray, true);
    assert.equal(typeof result.launchLogsShape.total, 'number');
    assert.equal(result.desktopActs, 1);
    assert.equal(result.csvControls, 0, 'dashboard must not expose any CSV/export/download controls');
    return { created: result.created.id, workflowActs: result.workflowActs.length, backup: result.backup.fileName };
  });

  await step('Owned Profile Management UI creates, renames and deletes application-owned profiles with confirmation', async () => {
    const created = await evalJs(win, `(async function(){
      cpEl('cpNewName').value = 'UI Owned Profile';
      await cpCreateOwned();
      await cpLoadProfiles(true);
      var p = cpState.profiles.find(function(x){ return x.name === 'UI Owned Profile'; });
      var tr = p && Array.from(document.querySelectorAll('#cpRows tr[data-id]')).find(function(x){ return x.dataset.id === p.id; });
      return {
        profile: p || null,
        msg: cpEl('cpMsg').textContent,
        inputCleared: cpEl('cpNewName').value === '',
        kindBadge: tr ? (tr.querySelector('.cp-kind') || {}).textContent : null,
        hasRename: !!(tr && Array.from(tr.querySelectorAll('.cp-owned-btn')).some(function(b){ return b.textContent === 'Rename'; })),
        hasDelete: !!(tr && Array.from(tr.querySelectorAll('.cp-owned-btn')).some(function(b){ return b.textContent === 'Delete'; })),
        personalHasOwnedBtns: Array.from(document.querySelectorAll('#cpRows tr[data-id]')).filter(function(x){ return x.dataset.id !== (p && p.id); }).some(function(x){ return !!x.querySelector('.cp-owned-btn'); })
      };
    })()`);
    assert.ok(created.profile, 'owned profile should be listed in the UI');
    assert.match(created.profile.id, /^app-[0-9a-f-]{36}$/);
    assert.equal(created.profile.kind, 'app');
    assert.equal(created.profile.owned, true);
    assert.match(created.msg, /Created application-owned Chrome profile "UI Owned Profile"/);
    assert.equal(created.inputCleared, true);
    assert.equal(created.kindBadge, 'App-owned');
    assert.equal(created.hasRename, true);
    assert.equal(created.hasDelete, true);
    assert.equal(created.personalHasOwnedBtns, false);
    const id = created.profile.id;
    assert.ok(fs.existsSync(path.join(dataDir, 'chrome-profiles', id, '.hjbot-owned.json')));

    const renamed = await evalJs(win, `(async function(){
      var orig = window.prompt;
      window.prompt = function(){ return 'UI Owned Renamed'; };
      try {
        await cpRenameOwned('${id}');
        await cpLoadProfiles(true);
        var p = cpState.profiles.find(function(x){ return x.id === '${id}'; });
        var tr = Array.from(document.querySelectorAll('#cpRows tr[data-id]')).find(function(x){ return x.dataset.id === '${id}'; });
        return { name: p && p.name, msg: cpEl('cpMsg').textContent, rowName: tr ? tr.querySelector('.cp-name').textContent : null };
      } finally { window.prompt = orig; }
    })()`);
    assert.equal(renamed.name, 'UI Owned Renamed');
    assert.equal(renamed.rowName, 'UI Owned Renamed');
    assert.match(renamed.msg, /Renamed application-owned Chrome profile to "UI Owned Renamed"/);

    const deleted = await evalJs(win, `(async function(){
      var confirms = [], orig = window.confirm;
      window.confirm = function(m){ confirms.push(String(m)); return true; };
      try {
        await cpDeleteOwned('${id}');
        await cpLoadProfiles(true);
        return { confirms: confirms, msg: cpEl('cpMsg').textContent, ids: cpState.profiles.map(function(p){ return p.id; }), rows: document.querySelectorAll('#cpRows tr[data-id]').length };
      } finally { window.confirm = orig; }
    })()`);
    assert.equal(deleted.confirms.length, 1);
    assert.match(deleted.confirms[0], /PERMANENTLY DELETE 1 application-owned Chrome profile/);
    assert.match(deleted.confirms[0], /UI Owned Renamed/);
    assert.match(deleted.msg, /1 app-owned profile permanently deleted/);
    assert.ok(!deleted.ids.includes(id));
    assert.deepEqual(deleted.ids.slice().sort(), ['Default', 'Profile 2']);
    assert.equal(deleted.rows, 2);
    assert.equal(fs.existsSync(path.join(dataDir, 'chrome-profiles', id)), false, 'owned profile folder must be deleted');
    return { id, created, renamed, deleted };
  });

  await step('Settings reports dashboard loads real activity, launch and error data from the backend without any CSV controls', async () => {
    const initial = await evalJs(win, `(async function(){
      document.querySelector('.nav[data-view="settings"]').click();
      var start = Date.now();
      while (Date.now() - start < 8000) {
        if (rpState.loaded && !rpState.loading && rpEl('rpSummary').textContent.indexOf('Showing') === 0) break;
        await new Promise(function(r){ setTimeout(r, 100); });
      }
      return {
        tabs: Array.from(document.querySelectorAll('.rp-tab')).map(function(b){ return b.dataset.rptab; }),
        activeTab: (document.querySelector('.rp-tab.active') || { dataset: {} }).dataset.rptab,
        controls: Array.from(document.querySelectorAll('#settings button, #settings .rp-tab, #settings label, #settings .panelhead, #settings .notice')).map(function(el){ return el.textContent; }).join(' | '),
        buttonCount: document.querySelectorAll('#settings button').length,
        fileInputs: document.querySelectorAll('#settings input[type="file"]').length,
        summary: rpEl('rpSummary').textContent,
        head: Array.from(document.querySelectorAll('#rpHead th')).map(function(t){ return t.textContent; }),
        rows: document.querySelectorAll('#rpBody tr').length,
        hasLog: !!rpEl('log'),
        logText: rpEl('log').textContent,
        viewActive: document.getElementById('settings').classList.contains('active')
      };
    })()`);
    assert.deepEqual(initial.tabs, ['activity', 'launches', 'services', 'errors']);
    assert.equal(initial.activeTab, 'activity');
    assert.equal(initial.viewActive, true);
    assert.ok(initial.buttonCount >= 5, 'reports tabs, refresh and backup buttons should exist');
    assert.equal(initial.fileInputs, 0, 'settings reports must not accept files');
    assert.ok(!/\bcsv\b|export|download/i.test(initial.controls), 'no CSV/export/download controls allowed in the dashboard: ' + initial.controls);
    assert.deepEqual(initial.head, ['Time', 'Level', 'Category', 'Action', 'Message', 'Entity', 'Duration (ms)']);
    assert.match(initial.summary, /^Showing \d+ of \d+ activity log record/);
    assert.ok(initial.rows >= 1);
    assert.equal(initial.hasLog, true);
    assert.ok(initial.logText.length > 0);

    const servicesTab = await evalJs(win, `(async function(){
      rpSetTab('services');
      var start = Date.now();
      while (Date.now() - start < 8000) {
        if (rpState.tab === 'services' && !rpState.loading && rpEl('rpSummary').textContent.indexOf('Showing') === 0) break;
        await new Promise(function(r){ setTimeout(r, 100); });
      }
      return {
        head: Array.from(document.querySelectorAll('#rpHead th')).map(function(t){ return t.textContent; }),
        summary: rpEl('rpSummary').textContent,
        rows: document.querySelectorAll('#rpBody tr').length,
        activityFilterHidden: document.querySelector('.rp-filters [data-rp-for="activity"]').classList.contains('rp-hidden')
      };
    })()`);
    assert.deepEqual(servicesTab.head, ['Time', 'Level', 'Action', 'Service ID', 'Message', 'Duration (ms)']);
    assert.match(servicesTab.summary, /^Showing \d+ of \d+ service operation record/);
    assert.equal(servicesTab.activityFilterHidden, true);

    const launchesTab = await evalJs(win, `(async function(){
      rpSetTab('launches');
      var start = Date.now();
      while (Date.now() - start < 8000) {
        if (rpState.tab === 'launches' && !rpState.loading && rpEl('rpSummary').textContent.indexOf('Showing') === 0) break;
        await new Promise(function(r){ setTimeout(r, 100); });
      }
      return {
        head: Array.from(document.querySelectorAll('#rpHead th')).map(function(t){ return t.textContent; }),
        summary: rpEl('rpSummary').textContent,
        rows: document.querySelectorAll('#rpBody tr').length,
        modeFilterHidden: document.querySelector('.rp-filters [data-rp-for="launches"]').classList.contains('rp-hidden'),
        errorFilterHidden: document.querySelector('.rp-filters [data-rp-for="errors"]').classList.contains('rp-hidden')
      };
    })()`);
    assert.deepEqual(launchesTab.head, ['Time', 'Profile', 'Mode', 'Status', 'Delay (ms)', 'Duration (ms)', 'Error']);
    assert.match(launchesTab.summary, /^Showing \d+ of \d+ Chrome launch log record/);
    assert.equal(launchesTab.modeFilterHidden, false);
    assert.equal(launchesTab.errorFilterHidden, true);

    const errorsTab = await evalJs(win, `(async function(){
      rpSetTab('errors');
      var start = Date.now();
      while (Date.now() - start < 8000) {
        if (rpState.tab === 'errors' && !rpState.loading && rpEl('rpSummary').textContent.indexOf('Showing') === 0) break;
        await new Promise(function(r){ setTimeout(r, 100); });
      }
      function findSmokeRow(){
        return Array.from(document.querySelectorAll('#rpBody tr')).find(function(tr){ return tr.textContent.indexOf('Electron smoke') >= 0; });
      }
      var row = findSmokeRow();
      if (!row) throw new Error('smoke error report not found in Error Reports tab');
      var before = { text: row.textContent, button: (row.querySelector('button') || {}).textContent, badge: (row.querySelector('.rp-badge') || {}).textContent };
      row.querySelector('button').click();
      var start2 = Date.now();
      while (Date.now() - start2 < 8000) {
        var r2 = findSmokeRow();
        if (r2 && r2.querySelector('button') && r2.querySelector('button').textContent === 'Resolve' && !rpState.loading) break;
        await new Promise(function(r){ setTimeout(r, 100); });
      }
      var row2 = findSmokeRow();
      var backendErr = await HJ.invoke('reports.errors', { source: 'electron-smoke' });
      var afterReopen = { text: row2 ? row2.textContent : '', button: (row2.querySelector('button') || {}).textContent, badge: (row2.querySelector('.rp-badge') || {}).textContent, resolved: backendErr.items[0] && backendErr.items[0].resolved };

      rpEl('rpResolved').value = '0';
      rpEl('rpResolved').dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(function(r){ setTimeout(r, 50); });
      var start3 = Date.now();
      while (Date.now() - start3 < 8000) {
        if (!rpState.loading && rpEl('rpSummary').textContent.indexOf('Showing') === 0) break;
        await new Promise(function(r){ setTimeout(r, 100); });
      }
      var openFilter = { summary: rpEl('rpSummary').textContent, foundOpen: !!findSmokeRow() };
      rpEl('rpResolved').value = '';
      rpEl('rpResolved').dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(function(r){ setTimeout(r, 50); });
      var start4 = Date.now();
      while (Date.now() - start4 < 8000) {
        if (!rpState.loading && rpEl('rpSummary').textContent.indexOf('Showing') === 0) break;
        await new Promise(function(r){ setTimeout(r, 100); });
      }
      return {
        head: Array.from(document.querySelectorAll('#rpHead th')).map(function(t){ return t.textContent; }),
        before: before, afterReopen: afterReopen, openFilter: openFilter, allSummary: rpEl('rpSummary').textContent,
        resolvedFilterHidden: document.querySelector('.rp-filters [data-rp-for="errors"]').classList.contains('rp-hidden')
      };
    })()`);
    assert.deepEqual(errorsTab.head, ['Time', 'Source / Action', 'Message', 'Entity', 'State', 'Resolved At', 'Action']);
    assert.equal(errorsTab.before.badge, 'Resolved');
    assert.equal(errorsTab.before.button, 'Reopen');
    assert.equal(errorsTab.afterReopen.badge, 'Open');
    assert.equal(errorsTab.afterReopen.button, 'Resolve');
    assert.equal(errorsTab.afterReopen.resolved, false);
    assert.match(errorsTab.openFilter.summary, /^Showing \d+ of \d+ error report/);
    assert.equal(errorsTab.openFilter.foundOpen, true);
    assert.equal(errorsTab.resolvedFilterHidden, false);
    assert.match(errorsTab.allSummary, /^Showing \d+ of \d+ error report/);
    return { tabs: initial.tabs, activityRows: initial.rows, errorsHead: errorsTab.head };
  });

  await step('Database Backup & Restore UI validates labels, creates backups, cancels safely and restores after confirmation', async () => {
    const status = await evalJs(win, `(async function(){
      await bkRefresh();
      return {
        integrity: bkEl('bkIntegrity').textContent,
        recovery: bkEl('bkRecovery').textContent,
        backups: bkState.backups.map(function(b){ return { label: b.label, fileName: b.fileName }; }),
        rows: Array.from(document.querySelectorAll('#bkRows tr')).map(function(tr){ return tr.textContent; })
      };
    })()`);
    assert.match(status.integrity, /^OK — ok/);
    assert.match(status.recovery, /^OK — database opened normally at startup\./);
    assert.ok(status.backups.some(b => b.fileName.startsWith('hjbot-backup-electron-smoke-')));
    assert.ok(status.rows.some(r => r.includes('electron-smoke')));

    const invalid = await evalJs(win, `(async function(){
      var before = bkState.backups.length;
      bkEl('bkLabel').value = 'Bad Label!';
      await bkBackupNow();
      return { msg: bkEl('bkMsg').textContent, cls: bkEl('bkMsg').className, countUnchanged: bkState.backups.length === before, busy: bkState.busy };
    })()`);
    assert.match(invalid.msg, /Backup label may contain lowercase letters, numbers and hyphens only \(maximum 40 characters\)\./);
    assert.match(invalid.cls, /err/);
    assert.equal(invalid.countUnchanged, true);
    assert.equal(invalid.busy, false);

    const created = await evalJs(win, `(async function(){
      bkEl('bkLabel').value = 'ui-backup';
      await bkBackupNow();
      await bkRefresh();
      return {
        msg: bkEl('bkMsg').textContent,
        labelCleared: bkEl('bkLabel').value === '',
        backups: bkState.backups.map(function(b){ return { label: b.label, fileName: b.fileName }; }),
        rows: Array.from(document.querySelectorAll('#bkRows tr')).map(function(tr){ return tr.textContent; })
      };
    })()`);
    assert.match(created.msg, /^Backup created: hjbot-backup-ui-backup-[a-z0-9-]+\.db \(/);
    assert.match(created.msg, /integrity ok/);
    assert.equal(created.labelCleared, true);
    assert.ok(created.backups.some(b => /^hjbot-backup-ui-backup-[a-z0-9-]+\.db$/.test(b.fileName)));
    assert.ok(created.rows.some(r => r.includes('ui-backup')));

    const cancelled = await evalJs(win, `(async function(){
      var confirms = [], orig = window.confirm;
      window.confirm = function(m){ confirms.push(String(m)); return false; };
      try {
        var target = bkState.backups.find(function(b){ return b.fileName.indexOf('hjbot-backup-ui-backup-') === 0; });
        await bkRestore(target.fileName);
        return { confirms: confirms, msg: bkEl('bkMsg').textContent, busy: bkState.busy };
      } finally { window.confirm = orig; }
    })()`);
    assert.equal(cancelled.confirms.length, 1);
    assert.match(cancelled.confirms[0], /RESTORE DATABASE from backup/);
    assert.match(cancelled.confirms[0], /replaces the current local database/);
    assert.match(cancelled.confirms[0], /safety backup of the current database is created first/);
    assert.match(cancelled.confirms[0], /Personal Chrome profile data is never touched/);
    assert.match(cancelled.msg, /Restore cancelled\. The current database was not changed\./);
    assert.equal(cancelled.busy, false);

    const started = await evalJs(win, `(async function(){
      var confirms = [], orig = window.confirm;
      window.confirm = function(m){ confirms.push(String(m)); return true; };
      window.__preRestoreMarker = true;
      try {
        var target = bkState.backups.find(function(b){ return b.fileName.indexOf('hjbot-backup-ui-backup-') === 0; });
        await bkRestore(target.fileName);
        return { confirms: confirms, msg: bkEl('bkMsg').textContent, fileName: target.fileName };
      } finally { window.confirm = orig; }
    })()`);
    assert.equal(started.confirms.length, 1);
    assert.match(started.msg, /Database restored from hjbot-backup-ui-backup-/);
    assert.match(started.msg, /Safety backup: hjbot-backup-pre-restore-/);

    await waitFor(win, "typeof window.__preRestoreMarker === 'undefined' && document.readyState === 'complete' && typeof HJ === 'object' && !!window.hjDesktop", 'dashboard reload after database restore', 25000);
    await waitFor(win, "cpState.online===true && cpState.profiles.length===2 && document.querySelectorAll('#cpRows tr[data-id]').length===2 && typeof lqState==='object' && !!lqState.summary && typeof ckAccounts==='object' && document.getElementById('leStatusLabel').textContent.indexOf('IDLE')>=0", 'dashboard ready after restore reload', 25000);
    await installErrorCollector(win);
    const after = await evalJs(win, `(async function(){
      var backups = await HJ.invoke('db.backups', {});
      var name = await HJ.invoke('settings.get', { key: 'application.name' });
      var errs = await HJ.invoke('reports.errors', { source: 'electron-smoke' });
      var t = function(id){ var el = document.getElementById(id); return el ? el.textContent.trim() : null; };
      return {
        appName: name.value,
        labels: backups.backups.map(function(b){ return b.label; }),
        preRestoreFiles: backups.backups.filter(function(b){ return b.fileName.indexOf('hjbot-backup-pre-restore-') === 0; }).map(function(b){ return b.fileName; }),
        errorResolved: errs.items[0] && errs.items[0].resolved,
        cpRows: document.querySelectorAll('#cpRows tr[data-id]').length,
        lqSummary: t('lqSummary'),
        taskOptions: Array.from(document.getElementById('task').options).map(function(o){ return o.textContent.trim(); }),
        navs: Array.from(document.querySelectorAll('.nav[data-view]')).map(function(b){ return b.dataset.view; })
      };
    })()`);
    assert.equal(after.appName, 'Electron Smoke Bot');
    assert.ok(after.labels.some(l => l.startsWith('pre-restore')), 'restore must create a pre-restore safety backup');
    assert.ok(after.preRestoreFiles.some(f => /^hjbot-backup-pre-restore-/.test(f)));
    assert.equal(after.errorResolved, false);
    assert.equal(after.cpRows, 2);
    assert.equal(after.lqSummary, 'Inventory: 0 listing(s) — 0 draft(s) · 0 published · 0 in progress · 0 failed.');
    assert.ok(Array.isArray(after.taskOptions) && after.taskOptions.length === 2);
    assert.deepEqual(after.navs, ['dashboard', 'services', 'cookies', 'accounts', 'statistics', 'settings', 'about']);
    return { status, invalid, created, cancelled, started, after };
  });

  await step('renderer reported no runtime JavaScript errors', async () => {
    const errors = await evalJs(win, 'window.__smokeErrors || []');
    assert.deepEqual(errors, [], 'renderer errors: ' + JSON.stringify(errors));
    return errors;
  });

  await step('personal Chrome profile fixture data stayed byte-identical throughout Electron smoke', async () => {
    const afterFixture = snapshotTree(fixtureDir);
    assert.deepEqual(afterFixture, beforeFixture, 'fixture Chrome data must not be modified by the desktop app');
    return true;
  });

  assert.equal(fs.existsSync(path.join(dataDir, 'hjbot.sqlite3')), true);
  assert.ok(fs.existsSync(path.join(dataDir, 'chrome-profiles')));
  const logFiles = fs.existsSync(logsDir) ? fs.readdirSync(logsDir).filter(n => /^app-\d{4}-\d{2}-\d{2}\.log$/.test(n)) : [];
  assert.ok(logFiles.length >= 1, 'file logger should write a daily log file');

  return { ok: true, steps: steps, origin: desktop.origin, dataDir: dataDir, logFiles: logFiles };
}

async function finish(code, payload) {
  try {
    if (code === 0) console.log('__SMOKE_RESULT__' + JSON.stringify(payload));
    else console.log('__SMOKE_ERROR__' + JSON.stringify(payload));
  } catch (e) {}
  try {
    if (desktop && typeof desktop.shutdown === 'function') await desktop.shutdown();
  } catch (e) {}
  try {
    if (workflowFixture) await workflowFixture.close();
  } catch (e) {}
  await wait(150);
  app.exit(code);
}

app.whenReady().then(() => {
  run().then(summary => finish(0, summary)).catch(err => {
    try { console.error('[electron-smoke] FAILED: ' + (err && err.stack ? err.stack : String(err))); } catch (e) {}
    finish(1, { ok: false, error: err && err.message ? err.message : String(err), stack: err && err.stack ? String(err.stack) : '', steps: steps });
  });
}).catch(err => {
  finish(1, { ok: false, error: 'app.whenReady failed: ' + (err && err.message ? err.message : String(err)), steps: steps });
});
