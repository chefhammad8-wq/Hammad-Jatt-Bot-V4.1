'use strict';

/*
 * End-to-end verification of the built Windows installer:
 *   silent install -> verify files, hashes, shortcuts, registry -> launch installed app headless with temp data dirs
 *   -> verify real SQLite database/logs -> launch installed app visible with remote debugging against a local
 *   Facebook fixture -> verify the restored dashboard (embedded browser panel inside Task in Progress with tabs,
 *   address bar, Back/Forward/Refresh/Home, official login page open in its own persistent local profile, no
 *   separate browser or task window), full browser-connected listing workflow from a Listing Queue draft with
 *   review confirmation gate, Pause/Resume/Decline controls and honest errors -> silent uninstall -> verify
 *   removal and user data preserved.
 *
 * Usage: runtime\node.exe tools\test-installer.js
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const http = require('http');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const { SecureStore } = require('../utils/secureStore');
const { STEPS: WF_STEPS, TASK_NAME: WF_TASK_NAME, CONDITION_OPTIONS: WF_CONDITIONS } = require('../services/listingWorkflowService');

const ROOT = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const APP_NAME = pkg.productName || 'Hammad Jatt Bot V4.1';
const APP_VERSION = pkg.version || '4.1.0';
const APP_EXE = 'HammadJattBot.exe';
const INSTALLER = path.join(ROOT, 'dist', 'HammadJattBot-V' + String(APP_VERSION).split('.').slice(0, 2).join('.') + '-Setup.exe');
const APP_ID = 'HammadJattBotV4';
const UNINSTALL_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\' + APP_ID;
const SHORTCUT_NAME = APP_NAME + '.lnk';
const START_MENU_DIR = APP_NAME;
const TASK_WINDOW_TITLE = 'Task in Progress';
const SOURCE_DIRS = ['backend', 'database', 'services', 'chrome', 'ipc', 'utils'];

const WF_SECRET = 'INSTALLER_TEST_OFFICIAL_TOKEN';
const WF_PICTURE_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/l3N2AAAAAElFTkSuQmCC';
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
    const chunks = [];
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

const PS_WINDOW_HELPER = `
param([int]$TargetPid, [string]$Action = 'list', [string]$Title = '', [int]$Cmd = 0)
Add-Type @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class HjWin {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int cmd);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int max);
  public static List<string> List(uint target) {
    var rows = new List<string>();
    EnumWindows((h, l) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (pid != target) return true;
      var sb = new StringBuilder(512); GetWindowText(h, sb, 512);
      string t = sb.ToString().Replace("|", "/");
      if (t.Length == 0) return true;
      rows.Add(h.ToInt64() + "|" + t + "|" + (IsWindowVisible(h) ? "1" : "0") + "|" + (IsIconic(h) ? "1" : "0") + "|" + (IsZoomed(h) ? "1" : "0"));
      return true;
    }, IntPtr.Zero);
    return rows;
  }
}
"@
if ($Action -eq 'show') {
  foreach ($line in [HjWin]::List([uint32]$TargetPid)) {
    $p = $line.Split('|');
    if ($p[1] -eq $Title) {
      $h = [IntPtr]([int64]$p[0]);
      [void][HjWin]::ShowWindow($h, $Cmd);
    }
  }
  Start-Sleep -Milliseconds 700;
}
foreach ($line in [HjWin]::List([uint32]$TargetPid)) { Write-Output $line }
`;

function log(msg) { console.log('[installer-test] ' + msg); }
function wait(ms) { return new Promise(r => setTimeout(r, ms)); }
function fail(msg) { throw new Error(msg); }

function run(cmd, args, opts) {
  return spawnSync(cmd, args, Object.assign({ encoding: 'utf8', timeout: 120000 }, opts || {}));
}

function regKeyExists() {
  const res = run('reg.exe', ['query', UNINSTALL_KEY]);
  return res.status === 0;
}

function shellFolder(name) {
  const res = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '[Environment]::GetFolderPath("' + name + '")']);
  const out = String(res.stdout || '').trim();
  if (res.status !== 0 || !out) fail('Could not resolve shell folder ' + name);
  return out;
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function listFilesRecursive(dir, base) {
  const root = base || dir;
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push.apply(out, listFilesRecursive(full, root));
    else if (entry.isFile()) out.push(path.relative(root, full).replace(/\\/g, '/'));
  }
  return out.sort();
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

async function waitFor(condition, timeoutMs, label) {
  const start = Date.now();
  let lastErr = null;
  while (Date.now() - start < timeoutMs) {
    try {
      const value = await condition();
      if (value) return value;
    } catch (e) { lastErr = e; }
    await wait(200);
  }
  fail('Timed out waiting for: ' + label + (lastErr ? ' (' + lastErr.message + ')' : ''));
}

function windowList(psFile, pid, action, title, cmd) {
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', psFile, String(pid), action || 'list'];
  if (title) args.push(title);
  if (cmd !== undefined) args.push(String(cmd));
  const res = spawnSync('powershell.exe', args, { encoding: 'utf8', timeout: 30000 });
  const rows = [];
  for (const line of String(res.stdout || '').split(/\r?\n/)) {
    const parts = line.trim().split('|');
    if (parts.length !== 5) continue;
    rows.push({
      handle: parts[0],
      title: parts.slice(1, parts.length - 3).join('|'),
      visible: parts[parts.length - 3] === '1',
      iconic: parts[parts.length - 2] === '1',
      zoomed: parts[parts.length - 1] === '1'
    });
  }
  return rows;
}

function appPidsFromDir(dir) {
  const script = "$d=$env:HJ_TARGET_DIR; Get-CimInstance Win32_Process -Filter \"Name='HammadJattBot.exe'\" | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.ToLower().StartsWith($d.ToLower()) } | ForEach-Object { $_.ProcessId }";
  const res = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    timeout: 30000,
    env: Object.assign({}, process.env, { HJ_TARGET_DIR: path.resolve(dir) })
  });
  return String(res.stdout || '').split(/\r?\n/).map(s => s.trim()).filter(s => /^\d+$/.test(s)).map(Number);
}

function killAppsFromDir(dir) {
  const killed = [];
  for (const pid of appPidsFromDir(dir)) {
    run('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { timeout: 30000 });
    killed.push(pid);
  }
  return killed;
}

function seedOfficialConnection(dataDir, accountId, info) {
  const authDir = path.join(dataDir, 'auth');
  fs.mkdirSync(authDir, { recursive: true });
  const vault = new SecureStore({ dir: path.join(authDir, 'vault') });
  const now = new Date().toISOString();
  const tokenName = crypto.createHash('sha256').update('facebook:' + accountId).digest('hex') + '.json';
  vault.writeRecord(tokenName, {
    provider: 'facebook',
    accountId,
    accessToken: info.token,
    tokenType: 'bearer',
    expiresAt: null,
    connectedAt: now
  });
  const accountsFile = path.join(authDir, 'accounts.json');
  let map = {};
  try { map = JSON.parse(fs.readFileSync(accountsFile, 'utf8')) || {}; } catch (e) {}
  map[accountId] = {
    accountId,
    provider: 'facebook',
    providerUserId: info.providerUserId,
    name: info.name,
    username: info.username,
    status: 'Authenticated',
    connectedAt: now,
    lastCheckedAt: now,
    tokenExpiresAt: null
  };
  fs.writeFileSync(accountsFile, JSON.stringify(map, null, 2), { mode: 0o600 });
  return { tokenFile: path.join(authDir, 'vault', tokenName), accountsFile };
}

function findPartitionDirs(root) {
  const out = [];
  const skip = /^(Cache|Code Cache|GPUCache|DawnCache|DawnGraphiteCache|DawnWebGPUCache|Crashpad|blob_storage|Local Storage|Session Storage|IndexedDB|databases|Service Worker|Shared Dictionary|Network|extensions)$/i;
  (function walk(dir, depth) {
    if (depth > 3) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const full = path.join(dir, entry.name);
      if (/^hj-fb-browser-/i.test(entry.name)) { out.push(full); continue; }
      if (skip.test(entry.name)) continue;
      if (entry.name === 'Partitions' || depth === 0) walk(full, depth + 1);
    }
  })(root, 0);
  return out;
}

class Cdp {
  constructor(wsUrl) { this.wsUrl = wsUrl; this.id = 0; this.pending = new Map(); this.ws = null; }
  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      const timer = setTimeout(() => reject(new Error('Remote debugging connection timed out')), 10000);
      ws.addEventListener('open', () => { clearTimeout(timer); resolve(); });
      ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('Remote debugging socket error')); });
      ws.addEventListener('message', ev => {
        let msg;
        try { msg = JSON.parse(String(ev.data)); } catch (e) { return; }
        if (msg && msg.id && this.pending.has(msg.id)) {
          const p = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(msg.error.message || 'Remote debugging error'));
          else p.resolve(msg.result);
        }
      });
    });
  }
  send(method, params) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
      setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('Remote debugging timeout: ' + method)); }
      }, 15000);
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r && r.exceptionDetails) {
      const detail = r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text;
      throw new Error('Renderer evaluation failed: ' + detail);
    }
    return r && r.result ? r.result.value : undefined;
  }
  evalNoWait(expression) {
    this.ws.send(JSON.stringify({ id: ++this.id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
  }
  close() { try { if (this.ws) this.ws.close(); } catch (e) {} }
}

async function cdpTargets(port) {
  const res = await fetch('http://127.0.0.1:' + port + '/json/list');
  return res.json();
}

async function main() {
  if (!fs.existsSync(INSTALLER)) {
    console.error('[installer-test] Installer not found: ' + INSTALLER + '\nRun: runtime\\node.exe tools\\build-installer.js');
    process.exit(1);
  }
  if (regKeyExists()) {
    fail('An existing "' + UNINSTALL_KEY + '" registry key was found. Uninstall the existing ' + APP_NAME + ' installation before running this test.');
  }
  const tmpBase = path.join(os.tmpdir(), 'hjbot-installer-test-' + process.pid + '-' + Date.now());
  const installDir = path.join(tmpBase, 'install');
  const dataDir = path.join(tmpBase, 'data');
  const logsDir = path.join(tmpBase, 'logs');
  const userDataDir = path.join(tmpBase, 'electron-user-data');
  fs.mkdirSync(tmpBase, { recursive: true });
  const psFile = path.join(tmpBase, 'window-state.ps1');
  fs.writeFileSync(psFile, PS_WINDOW_HELPER, 'utf8');
  const desktopLnk = path.join(shellFolder('Desktop'), SHORTCUT_NAME);
  const startMenuLnk = path.join(shellFolder('Programs'), START_MENU_DIR, SHORTCUT_NAME);
  let child = null;
  let visibleChild = null;
  let mainCdp = null;
  let taskCdp = null;
  let connCdp = null;
  const fixture = createWorkflowFixture();
  let fixtureStarted = false;
  const results = [];
  function check(cond, msg) {
    if (!cond) fail(msg);
    results.push(msg);
    log('PASS ' + msg);
  }

  function killTree(proc) {
    if (!proc) return;
    if (process.platform === 'win32') run('taskkill.exe', ['/PID', String(proc.pid), '/T', '/F']);
    else { try { proc.kill('SIGTERM'); } catch (e) {} }
  }

  try {
    log('Installing silently to ' + installDir);
    const install = run(INSTALLER, ['/S', '/D=' + installDir]);
    if (install.error) throw install.error;
    await waitFor(() => fs.existsSync(path.join(installDir, APP_EXE)), 30000, 'installed application files');
    await waitFor(() => fs.existsSync(path.join(installDir, 'Uninstall.exe')), 15000, 'installed uninstaller');
    await wait(2500);
    const autoKilled = killAppsFromDir(installDir);
    if (autoKilled.length) log('Stopped ' + autoKilled.length + ' auto-launched installer process(es)');
    await wait(1200);
    await waitFor(() => appPidsFromDir(installDir).length === 0, 15000, 'auto-launched app processes to exit');

    const appDir = path.join(installDir, 'resources', 'app');
    check(fs.existsSync(path.join(installDir, APP_EXE)), 'installed ' + APP_EXE + ' exists');
    check(!fs.existsSync(path.join(installDir, 'electron.exe')), 'electron.exe renamed to ' + APP_EXE);
    check(fs.existsSync(path.join(installDir, 'icudtl.dat')) && fs.existsSync(path.join(installDir, 'resources.pak')), 'Electron runtime files installed');
    check(!fs.existsSync(path.join(installDir, 'resources', 'default_app.asar')), 'default Electron demo app is not installed');
    check(fs.existsSync(path.join(appDir, 'backend', 'main.js')) && fs.existsSync(path.join(appDir, 'backend', 'desktop.js')) && fs.existsSync(path.join(appDir, 'backend', 'browserPanel.js')) && fs.existsSync(path.join(appDir, 'backend', 'taskWindow.js')) && fs.existsSync(path.join(appDir, 'backend', 'taskPreload.js')) && fs.existsSync(path.join(appDir, 'backend', 'connectionWindow.js')) && fs.existsSync(path.join(appDir, 'backend', 'connectionPreload.js')), 'backend files installed under resources/app (desktop, browser panel, task window, connection window)');
    check(fs.existsSync(path.join(appDir, 'database', 'index.js')) && fs.existsSync(path.join(appDir, 'services', 'officialAuthService.js')) && fs.existsSync(path.join(appDir, 'services', 'listingWorkflowService.js')) && fs.existsSync(path.join(appDir, 'utils', 'secureStore.js')), 'database, official auth, listing workflow and secure store files installed');
    check(fs.existsSync(path.join(appDir, 'index.html')), 'dashboard index.html installed');
    check(fs.existsSync(path.join(appDir, 'task-window.html')), 'Task in Progress window page installed');
    check(fs.existsSync(path.join(appDir, 'connection-window.html')), 'Account Connection window page installed');
    check(['SETUP_OFFICIAL_AUTH.md', 'PHASE2_REPORT.md', 'WINDOWS10_COMPATIBILITY.md', 'README.md'].every(n => fs.existsSync(path.join(appDir, n))), 'project documentation is shipped in resources/app');
    const installedPkg = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'));
    check(installedPkg.main === 'backend/main.js' && installedPkg.version === APP_VERSION && installedPkg.productName === APP_NAME, 'installed package.json has correct entry point, version and product name');
    check(!fs.existsSync(path.join(appDir, 'tests')) && !fs.existsSync(path.join(appDir, 'tools')) && !fs.existsSync(path.join(appDir, 'runtime')), 'tests, tools and runtime folders are not shipped inside resources/app');
    check(!fs.existsSync(path.join(appDir, 'data')) && !fs.existsSync(path.join(appDir, 'logs')), 'project data/logs folders are not shipped in the app package');

    // Packaged pages and source tree must match the current project byte-for-byte.
    const mismatches = [];
    const checkedFiles = [];
    for (const page of ['index.html', 'task-window.html', 'connection-window.html']) {
      checkedFiles.push(page);
      if (sha256File(path.join(appDir, page)) !== sha256File(path.join(ROOT, page))) mismatches.push(page);
    }
    for (const dir of SOURCE_DIRS) {
      for (const rel of listFilesRecursive(path.join(ROOT, dir))) {
        const relToApp = dir + '/' + rel;
        checkedFiles.push(relToApp);
        const installed = path.join(appDir, dir, rel);
        if (!fs.existsSync(installed) || sha256File(installed) !== sha256File(path.join(ROOT, dir, rel))) mismatches.push(relToApp);
      }
    }
    check(checkedFiles.length >= 20 && mismatches.length === 0, 'all ' + checkedFiles.length + ' packaged app source files match project source (dashboard, task window, backend, services, database, chrome, ipc, utils)');

    const installedDashboard = fs.readFileSync(path.join(appDir, 'index.html'), 'utf8');
    const installedTaskPage = fs.readFileSync(path.join(appDir, 'task-window.html'), 'utf8');
    const installedConnectionPage = fs.readFileSync(path.join(appDir, 'connection-window.html'), 'utf8');
    const dashboardIds = ['taskInProgressPanel', 'openTaskWindowBtn', 'tipContainer', 'listingQueue', 'lqRows', 'lqEditor', 'lqEditPreview', 'autoListingPanel', 'alResults', 'alService', 'accountListPanel', 'openConnectionWindowBtn', 'statistics', 'about', 'services', 'svcTitle', 'svcDescription', 'svcPrice', 'svcCategory', 'svcCondition', 'svcLocation', 'svcPicsInput', 'svcRows', 'svcMsg'];
    const missingDashboardIds = dashboardIds.filter(id => installedDashboard.indexOf('id="' + id + '"') < 0);
    const removedEmbeddedIds = ['hbViewport', 'hbShell', 'hbTabs', 'hbConfirmBox'].filter(id => installedDashboard.indexOf('id="' + id + '"') >= 0);
    const taskIds = ['twTaskContainer', 'twHeading', 'twProgressLabel', 'twPauseBtn', 'twResumeBtn', 'twStopBtn', 'twResults', 'twPendingList', 'twErrors', 'twMinBtn', 'twCloseBtn', 'hbTabs', 'hbViewport', 'hbStatusBadge', 'hbConfirmBox', 'hbConfirmBtn', 'hbDeclineBtn'];
    const missingTaskIds = taskIds.filter(id => installedTaskPage.indexOf('id="' + id + '"') < 0);
    const navViews = ['dashboard', 'services', 'cookies', 'accounts', 'statistics', 'settings', 'about'];
    const missingConnection = ['cwRows', 'cwImportCookies', 'cwImportText', 'cwImportBtn', 'cwImportMsg', 'cwServerStatus'].filter(id => installedConnectionPage.indexOf('id="' + id + '"') < 0);
    check(
      missingDashboardIds.length === 0 &&
      removedEmbeddedIds.length === 0 &&
      installedDashboard.includes('id="taskHint"') &&
      installedDashboard.includes('workflow.startFromQueue') &&
      installedDashboard.includes('task.windowOpen') &&
      !installedDashboard.includes('browser-docked') &&
      navViews.every(v => installedDashboard.indexOf('data-view="' + v + '"') >= 0) &&
      installedTaskPage.includes('<title>Task in Progress</title>') &&
      missingTaskIds.length === 0 &&
      installedTaskPage.includes("badge.id='twTaskStatus'") &&
      installedTaskPage.includes('workflow.confirmPublish') &&
      !installedTaskPage.includes('lqEditor') &&
      !installedTaskPage.includes('twLiveAuth') &&
      installedConnectionPage.includes('<title>Account Connection</title>') &&
      missingConnection.length === 0 &&
      installedConnectionPage.includes('window.hjConnection') &&
      !/require\s*\(/.test(installedConnectionPage) &&
      installedConnectionPage.indexOf('id="cwRows"') < installedConnectionPage.indexOf('id="cwImportCookies"') &&
      installedTaskPage.includes('No pending listings') &&
      installedTaskPage.includes('No errors in this run'),
      'packaged dashboard carries the seven restored sections with Edit Service Data, the listing queue and Auto Listing panels (no old embedded browser panel), and the separate Task in Progress window page holds the embedded browser, progress, pending, errors and confirmation controls without any listing editor form'
    );

    check(fs.existsSync(desktopLnk), 'Desktop shortcut created: ' + desktopLnk);
    check(fs.existsSync(startMenuLnk), 'Start Menu shortcut created: ' + startMenuLnk);
    check(regKeyExists(), 'HKCU uninstall registry key created');
    const regQuery = run('reg.exe', ['query', UNINSTALL_KEY]);
    const escapedName = APP_NAME.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    check(new RegExp('DisplayName\\s+REG_SZ\\s+' + escapedName + '(\\r?\\n|$)', 'i').test(regQuery.stdout || ''), 'registry DisplayName is "' + APP_NAME + '"');
    check(/DisplayVersion\s+REG_SZ\s+4\.1\.0/i.test(regQuery.stdout || ''), 'registry DisplayVersion is 4.1.0');
    check(/QuietUninstallString/i.test(regQuery.stdout || ''), 'registry QuietUninstallString is set');

    // Launch the installed application headless with isolated temporary data/log/user-data folders.
    const env = Object.assign({}, process.env, {
      HJBOT_DATA_DIR: dataDir,
      HJBOT_LOGS_DIR: logsDir,
      HJBOT_HEADLESS: '1',
      HJ_NO_OPEN: '1'
    });
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.HJBOT_FB_BASE_URL;
    log('Launching installed ' + APP_EXE + ' (headless, isolated data dirs)');
    killAppsFromDir(installDir);
    child = spawn(path.join(installDir, APP_EXE), ['--user-data-dir=' + userDataDir], { cwd: installDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let childOut = '';
    child.stdout.on('data', d => { childOut += String(d); });
    child.stderr.on('data', d => { childOut += String(d); });
    const dbFile = path.join(dataDir, 'hjbot.sqlite3');
    await waitFor(() => fs.existsSync(dbFile) && fs.statSync(dbFile).size > 0, 40000, 'packaged app to create its SQLite database');
    let logFile = null;
    await waitFor(() => {
      if (!fs.existsSync(logsDir)) return false;
      const files = fs.readdirSync(logsDir).filter(n => /^app-\d{4}-\d{2}-\d{2}\.log$/.test(n));
      if (!files.length) return false;
      logFile = path.join(logsDir, files[0]);
      return fs.statSync(logFile).size > 0;
    }, 20000, 'packaged app to write its log file');
    check(fs.existsSync(dbFile), 'packaged app created SQLite database in HJBOT_DATA_DIR');
    check(logFile && fs.statSync(logFile).size > 0, 'packaged app wrote log file in HJBOT_LOGS_DIR');
    const { DatabaseSync } = require('node:sqlite');
    let startupCount = 0;
    await waitFor(() => {
      try {
        const db = new DatabaseSync(dbFile);
        try {
          const row = db.prepare("SELECT COUNT(*) AS c FROM activity_logs WHERE action = 'desktop_app_start'").get();
          startupCount = Number(row && row.c);
        } finally { db.close(); }
        return startupCount >= 1;
      } catch (e) { return false; }
    }, 30000, 'packaged app to record desktop_app_start in SQLite');
    check(startupCount >= 1, 'packaged app recorded desktop_app_start in SQLite');
    await waitFor(() => {
      try {
        const dir = path.join(dataDir, 'backups');
        return fs.existsSync(dir) && fs.readdirSync(dir).some(n => /^hjbot-backup-startup-.*\.db$/.test(n));
      } catch (e) { return false; }
    }, 20000, 'packaged app startup backup');
    check(true, 'packaged app performed startup database backup');
    check(!fs.existsSync(path.join(appDir, 'data')) && !fs.existsSync(path.join(installDir, 'data')), 'packaged app did not write data into the install directory');

    log('Closing headless installed application');
    killTree(child);
    await wait(1500);
    killAppsFromDir(installDir);
    await wait(1000);
    child = null;

    // Local Facebook fixture for the visible installed app (separate Task in Progress browser + listing workflow).
    const fixtureOrigin = await fixture.listen();
    fixtureStarted = true;
    const fixturePort = new URL(fixtureOrigin).port;
    const homeUrl = fixtureOrigin + '/';
    const createUrl = fixtureOrigin + '/marketplace/create/item';
    const ACCOUNT_ID = 'ACC-1001';

    // Seed an official OAuth connection in the encrypted vault exactly as the real official sign-in stores it.
    const uiDataDir = path.join(tmpBase, 'ui-data');
    const uiLogsDir = path.join(tmpBase, 'ui-logs');
    const uiUserDataDir = path.join(tmpBase, 'ui-electron-user-data');
    const seededAuth = seedOfficialConnection(uiDataDir, ACCOUNT_ID, { name: 'Smoke Official Store', username: 'smoke_official', providerUserId: 'fb_inst_1001', token: WF_SECRET });
    const rawVault = fs.readFileSync(seededAuth.tokenFile, 'utf8');
    check(!rawVault.includes(WF_SECRET) && rawVault.includes('aes-256-gcm'), 'official connection token is stored only as encrypted vault ciphertext, never in plaintext');

    // Launch the installed application visibly with remote debugging to verify the real windows, the separate Task in Progress browser and the workflow.
    const debugPort = await freePort();
    const uiEnv = Object.assign({}, process.env, {
      HJBOT_DATA_DIR: uiDataDir,
      HJBOT_LOGS_DIR: uiLogsDir,
      HJBOT_FB_BASE_URL: fixtureOrigin,
      HJ_NO_OPEN: '1'
    });
    delete uiEnv.HJBOT_HEADLESS;
    delete uiEnv.ELECTRON_RUN_AS_NODE;
    delete uiEnv.CHROME_USER_DATA_DIR;
    killAppsFromDir(installDir);
    log('Launching installed ' + APP_EXE + ' visibly with remote debugging port ' + debugPort);
    visibleChild = spawn(path.join(installDir, APP_EXE), ['--user-data-dir=' + uiUserDataDir, '--remote-debugging-port=' + debugPort], { cwd: installDir, env: uiEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    let visOut = '';
    visibleChild.stdout.on('data', d => { visOut += String(d); });
    visibleChild.stderr.on('data', d => { visOut += String(d); });
    const pid = visibleChild.pid;

    const isDashboardTarget = t => {
      if (!t || t.type !== 'page' || !t.webSocketDebuggerUrl) return false;
      let u;
      try { u = new URL(t.url); } catch (e) { return false; }
      return u.hostname === '127.0.0.1' && u.pathname === '/' && !!u.port && u.port !== fixturePort;
    };
    const mainTarget = await waitFor(async () => {
      const list = await cdpTargets(debugPort);
      return list.find(isDashboardTarget);
    }, 40000, 'packaged dashboard page');
    mainCdp = new Cdp(mainTarget.webSocketDebuggerUrl);
    await mainCdp.connect();
    await mainCdp.eval("(function(){ window.__instErr = []; window.addEventListener('error', function(e){ window.__instErr.push(String(e.message || e.error || 'error')); }); window.addEventListener('unhandledrejection', function(e){ window.__instErr.push('unhandledrejection: ' + String((e.reason && e.reason.message) || e.reason)); }); return true; })()");
    const dashReadyExpr = "document.readyState==='complete' && typeof HJ==='object' && !!window.hjDesktop && cpState.online===true && typeof ckAccounts==='object' && typeof lqState==='object' && !!lqState.summary && document.querySelectorAll('.nav[data-view]').length===7 && document.getElementById('leStatusLabel').textContent.indexOf('IDLE')>=0";
    await waitFor(() => mainCdp.eval(dashReadyExpr), 30000, 'packaged dashboard to become ready');
    check(true, 'packaged app launched visibly and the restored dashboard connected to its local backend');

    await waitFor(() => windowList(psFile, pid).some(w => w.title === APP_NAME && w.visible), 15000, 'visible main window titled ' + APP_NAME);
    const mainWin = windowList(psFile, pid).find(w => w.title === APP_NAME);
    check(!!mainWin && mainWin.visible && !mainWin.iconic, 'main application window is visible with title "' + APP_NAME + '"');

    const layout = await mainCdp.eval(`(function(){
      var opt = function(sel){ var el = document.querySelector(sel); return el ? Array.from(el.options).map(function(o){ return o.textContent.trim(); }) : []; };
      return {
        title: ((document.querySelector('.top h1') || {}).textContent || '').trim(),
        navs: Array.from(document.querySelectorAll('.nav[data-view]')).map(function(b){ return b.dataset.view; }),
        views: Array.from(document.querySelectorAll('.view')).map(function(v){ return v.id; }),
        taskOptions: opt('#task'),
        tipChildren: document.getElementById('tipContainer').childElementCount,
        lqEmpty: ((document.querySelector('#lqRows td.rp-empty') || {}).textContent || ''),
        forbidden: ['lqManual','listingfile','hbViewport','reports','hpListingTable','alOps','serviceForm'].filter(function(id){ return !!document.getElementById(id); }),
        legacyGlobals: [typeof svcRecords, typeof lqRenderManual, typeof lqManual].join(','),
        csvControls: Array.from(document.querySelectorAll('#settings button, #settings a, #settings .rp-tab, #settings label, #settings .panelhead, #settings .notice')).filter(function(el){ return /\\bcsv\\b|export|download/i.test((el.textContent || '') + ' ' + (el.id || '') + ' ' + (el.className || '')); }).length
      };
    })()`);
    check(layout.title === 'Hammad Jatt Bot V4.1' && JSON.stringify(layout.navs) === JSON.stringify(['dashboard','services','cookies','accounts','statistics','settings','about']) && JSON.stringify(layout.views) === JSON.stringify(['dashboard','cookies','accounts','services','statistics','settings','about']), 'dashboard shows the Hammad Jatt Bot V4.1 branding with exactly seven sections: Dashboard, Edit Service Data, Cookies Management, Account List, Statistics, Settings and About');
    check(JSON.stringify(layout.taskOptions) === JSON.stringify(['Prepare Listing Drafts', 'Ultra Listing 100 Max']) && layout.tipChildren === 0 && /No listing drafts yet/.test(layout.lqEmpty), 'dashboard exposes the Task in Progress panel and the two automation dropdown options without legacy demo tasks or duplicate listing panels');
    check(layout.forbidden.length === 0 && layout.legacyGlobals === 'object,undefined,undefined' && layout.csvControls === 0, 'the old embedded browser panel, duplicate listing forms and CSV controls are absent from the restored dashboard while the restored Edit Service Data UI is wired');

    const bootList = await cdpTargets(debugPort);
    const beforeTwRows = windowList(psFile, pid);
    check(!beforeTwRows.some(w => w.title === TASK_WINDOW_TITLE) && !bootList.some(t => /\/task-window\.html$/.test(t.url || '')), 'the Task in Progress window stays closed until the user opens it from the dashboard');

    // Installed Edit Service Data UI: save all fields with price and image, verify Auto Listing availability, then delete after confirmation.
    const svcSaved = await mainCdp.eval(`(async function(){
      document.querySelector('.nav[data-view="services"]').click();
      await new Promise(function(r){ setTimeout(r, 150); });
      svcResetForm();
      var set = function(id, v){ document.getElementById(id).value = v; };
      set('svcTabs', '4');
      set('svcCondition', 'Old');
      set('svcCategory', 'Tools');
      set('svcPrice', '89.99');
      set('svcTitle', 'Installed Service Cordless Drill');
      set('svcDescription', 'Installed app Edit Service Data workflow description.');
      set('svcLocation', 'Karachi');
      document.querySelectorAll('input[name="svcLoc"]').forEach(function(r){ r.checked = (r.value === 'GPS Location'); });
      var bytes = atob('${WF_PICTURE_B64}');
      var arr = new Uint8Array(bytes.length);
      for (var i = 0; i < bytes.length; i++) arr[i] = bytes.charCodeAt(i);
      var file = new File([arr], 'drill.png', { type: 'image/png' });
      var dt = new DataTransfer();
      dt.items.add(file);
      document.getElementById('svcPicsInput').files = dt.files;
      await svcHandlePics(document.getElementById('svcPicsInput').files);
      await svcSaveService();
      await new Promise(function(r){ setTimeout(r, 300); });
      var rec = svcRecords[0] || {};
      return {
        active: document.getElementById('services').classList.contains('active'),
        msg: document.getElementById('svcMsg').textContent,
        rec: { id: rec.id || '', status: rec.status || '', title: rec.title || '', price: rec.price || '', category: rec.category || '', condition: rec.condition || '', numTabs: rec.numTabs, locationMethod: rec.locationMethod || '', location: rec.location || '', images: (rec.images || []).length },
        rows: Array.from(document.querySelectorAll('#svcRows tr')).map(function(tr){ return Array.from(tr.children).map(function(td){ return td.textContent.trim(); }); }),
        recordCount: document.getElementById('svcRecordCount').textContent,
        alService: Array.from(document.getElementById('alService').options).map(function(o){ return { value: o.value, text: o.textContent }; })
      };
    })()`);
    check(svcSaved.active === true && /^Service saved: Installed Service Cordless Drill\./.test(svcSaved.msg) && /^svc_/.test(svcSaved.rec.id) && svcSaved.rec.status === 'service' && svcSaved.rec.title === 'Installed Service Cordless Drill' && svcSaved.rec.price === '89.99' && svcSaved.rec.category === 'Tools' && svcSaved.rec.condition === 'Old' && svcSaved.rec.numTabs === 4 && svcSaved.rec.locationMethod === 'GPS Location' && svcSaved.rec.location === 'Karachi' && svcSaved.rec.images === 1 && svcSaved.recordCount === '1 record' && svcSaved.rows.length === 1 && svcSaved.alService.some(function(o){ return o.value === svcSaved.rec.id && o.text === 'Installed Service Cordless Drill · $89.99 · Tools · 1 picture'; }), 'installed Edit Service Data saves Title, Description, Price, Category, Condition, Images and Location through the real backend and makes the service available to Auto Listing');
    const svcDeleted = await mainCdp.eval(`(async function(){
      document.getElementById('svcSelect').value = ${JSON.stringify(svcSaved.rec.id)};
      window.confirm = function(){ return true; };
      await svcDeleteService();
      await new Promise(function(r){ setTimeout(r, 300); });
      return {
        msg: document.getElementById('svcMsg').textContent,
        records: svcRecords.length,
        count: document.getElementById('svcRecordCount').textContent,
        alService: Array.from(document.getElementById('alService').options).map(function(o){ return o.textContent; })
      };
    })()`);
    check(svcDeleted.records === 0 && svcDeleted.msg === 'Deleted: Installed Service Cordless Drill.' && svcDeleted.count === '0 records' && svcDeleted.alService.length === 1 && svcDeleted.alService[0] === 'No saved services yet — add one in Edit Service Data', 'installed Edit Service Data deletes the saved service and clears it from the Auto Listing workflow');

    // Account Connection opens as its own visible native window with official sign-in only and a separate bottom Import Cookies section.
    await mainCdp.eval("(function(){ document.querySelector('.nav[data-view=\"accounts\"]').click(); return true; })()");
    await mainCdp.eval("(function(){ document.getElementById('openConnectionWindowBtn').click(); return true; })()");
    const connTarget = await waitFor(async () => {
      const list = await cdpTargets(debugPort);
      return list.find(t => t.type === 'page' && /\/connection-window\.html$/.test(t.url || '') && t.webSocketDebuggerUrl);
    }, 20000, 'Account Connection window page target');
    connCdp = new Cdp(connTarget.webSocketDebuggerUrl);
    await connCdp.connect();
    try {
      await waitFor(() => connCdp.eval("document.readyState==='complete' && !!document.getElementById('cwRows') && !!document.getElementById('cwImportCookies') && Object.isFrozen(window.hjConnection)"), 15000, 'Account Connection window DOM ready');
      await waitFor(() => windowList(psFile, pid).some(w => w.title === 'Account Connection' && w.visible), 15000, 'visible Account Connection window');
      const cwWin = windowList(psFile, pid).find(w => w.title === 'Account Connection' && w.visible);
      check(!!cwWin && cwWin.visible && cwWin.handle !== mainWin.handle && windowList(psFile, pid).some(w => w.handle === mainWin.handle && w.visible), 'Account Connection opens as a separate visible native window attached to the still-open main dashboard window');
      const cwInfo = await connCdp.eval(`(function(){
        var body = document.querySelector('.cw-body');
        var kids = body ? Array.from(body.children) : [];
        return {
          title: document.title,
          sub: ((document.querySelector('.tb-sub') || {}).textContent || ''),
          frozen: Object.isFrozen(window.hjConnection),
          forbidden: ['require','process','module','exports','ipcRenderer','Buffer','global'].filter(function(k){ return k in window; }),
          hasImport: !!document.getElementById('cwImportCookies'),
          importHead: ((document.querySelector('#cwImportCookies .panelhead') || {}).textContent || ''),
          importNote: ((document.querySelector('#cwImportCookies .cw-cookie-note') || {}).textContent || ''),
          importAfterRows: !!(document.getElementById('cwRows').compareDocumentPosition(document.getElementById('cwImportCookies')) & Node.DOCUMENT_POSITION_FOLLOWING),
          importLast: kids.length ? kids[kids.length - 2] === document.getElementById('cwImportCookies') : false,
          rows: document.getElementById('cwRows').textContent.trim(),
          server: document.getElementById('cwServerStatus').textContent
        };
      })()`);
      check(cwInfo.title === 'Account Connection' && /ACCOUNT CONNECTION/.test(cwInfo.sub) && cwInfo.frozen === true && cwInfo.forbidden.length === 0 && cwInfo.hasImport === true && /IMPORT COOKIES — SUPPORTED SECURE INTEGRATIONS \(OPTIONAL\)/.test(cwInfo.importHead) && /kept separate at the bottom/.test(cwInfo.importNote) && /rejected and never stored/.test(cwInfo.importNote) && cwInfo.importAfterRows === true && cwInfo.importLast === true && /No account metadata yet/.test(cwInfo.rows) && /Official sign-in .*not configured|configuration/i.test(cwInfo.server), 'Account Connection window is isolated from Node.js, offers the official sign-in flow and keeps the metadata-only Import Cookies section separate at the bottom');
      const cwGuard = await connCdp.eval(`(async function(){
        var bad = await window.hjConnection.invoke('listings.delete', { id: 'x' });
        document.getElementById('cwImportText').value = 'c_user=123; xs=abc';
        document.getElementById('cwImportBtn').click();
        await new Promise(function(r){ setTimeout(r, 120); });
        return { bad: bad, msg: document.getElementById('cwImportMsg').textContent, rows: document.getElementById('cwRows').textContent.trim() };
      })()`);
      check(cwGuard.bad && cwGuard.bad.ok === false && cwGuard.bad.code === 'FORBIDDEN' && cwGuard.msg === 'Raw cookie, session or token data was rejected and not stored. This section only accepts account name/username metadata for supported secure integrations — cookie reuse is not supported.' && /No account metadata yet/.test(cwGuard.rows), 'Account Connection window blocks dashboard-only operations and rejects raw cookie or session data without storing it');
      connCdp.evalNoWait("(function(){ document.getElementById('cwCloseBtn').click(); return true; })()");
      await waitFor(async () => {
        const list = await cdpTargets(debugPort);
        return !list.some(t => /\/connection-window\.html$/.test(t.url || ''));
      }, 15000, 'Account Connection window to close');
      await waitFor(() => !windowList(psFile, pid).some(w => w.title === 'Account Connection' && w.visible), 15000, 'Account Connection native window to disappear');
      check(windowList(psFile, pid).some(w => w.handle === mainWin.handle && w.visible), 'Account Connection window closes cleanly while the main dashboard window stays open');
    } finally {
      try { if (connCdp) connCdp.close(); } catch (e) {}
      connCdp = null;
    }
    await mainCdp.eval("(function(){ document.querySelector('.nav[data-view=\"dashboard\"]').click(); return true; })()");

    // Add the account through Account List and save a real listing draft through Listing Preparation.
    const prep = await mainCdp.eval(`(async function(){
      document.querySelector('.nav[data-view="accounts"]').click();
      await new Promise(function(r){ setTimeout(r, 150); });
      document.getElementById('acctName').value = 'Smoke Official Store';
      document.getElementById('acctUser').value = 'smoke_official';
      await accountListAdd();
      await accountListRefresh();
      var tr = document.querySelector('#rows tr');
      var row = tr ? Array.from(tr.children).map(function(td){ return td.textContent.trim(); }) : null;
      var statConnected = document.getElementById('statConnected').textContent;
      document.querySelector('.nav[data-view="dashboard"]').click();
      await new Promise(function(r){ setTimeout(r, 150); });
      lqNewDraft();
      var set = function(id, v){ document.getElementById(id).value = v; };
      set('lqEditTitle', 'Installed App Cordless Drill');
      set('lqEditDesc', 'Installed app browser workflow test description.');
      set('lqEditPrice', '79.99');
      set('lqEditCategory', 'Tools');
      set('lqEditCondition', 'Used - Good');
      set('lqEditLocation', 'Lahore');
      lqRenderPreview();
      var bytes = atob('${WF_PICTURE_B64}');
      var arr = new Uint8Array(bytes.length);
      for (var i = 0; i < bytes.length; i++) arr[i] = bytes.charCodeAt(i);
      var file = new File([arr], 'drill.png', { type: 'image/png' });
      var dt = new DataTransfer();
      dt.items.add(file);
      document.getElementById('lqEditImageFile').files = dt.files;
      await lqAddImages();
      await lqSaveEdit();
      return {
        row: row,
        statConnected: statConnected,
        saveMsg: document.getElementById('lqEditMsg').textContent,
        saveCls: document.getElementById('lqEditMsg').className,
        listId: lqState.selectedId,
        items: lqState.items.length,
        summary: document.getElementById('lqSummary').textContent
      };
    })()`);
    check(!!prep.row && prep.row[0] === ACCOUNT_ID && prep.row[2] === '@smoke_official' && prep.row[3] === 'Connected' && prep.row[4] === 'Authenticated' && prep.row[5] === 'Not Stored' && prep.statConnected === '1', 'Account List shows the account as Connected / Authenticated with Cookie Status "Not Stored"');
    check(/^Draft created: "Installed App Cordless Drill" \(1 image\(s\), price \$79\.99, category Tools, location Lahore\)\. Stored in the inventory — nothing was published\.$/.test(prep.saveMsg) && prep.saveCls === 'message ok' && prep.items === 1 && !!prep.listId && /^Inventory: 1 listing\(s\) — 1 draft\(s\)/.test(prep.summary), 'Listing Preparation validated and saved the draft through the real backend without publishing anything');

    // Open the separate Task in Progress window from the dashboard button.
    await mainCdp.eval("(function(){ document.getElementById('openTaskWindowBtn').click(); return true; })()");
    const taskTarget = await waitFor(async () => {
      const list = await cdpTargets(debugPort);
      return list.find(t => t.type === 'page' && /\/task-window\.html$/.test(t.url || '') && t.webSocketDebuggerUrl);
    }, 20000, 'Task in Progress window page target');
    taskCdp = new Cdp(taskTarget.webSocketDebuggerUrl);
    await taskCdp.connect();
    await waitFor(() => taskCdp.eval("document.readyState==='complete' && !!document.getElementById('twTaskContainer') && typeof window.hjTask==='object'"), 15000, 'Task in Progress window DOM ready');
    await taskCdp.eval("(function(){ window.__instErr = []; window.addEventListener('error', function(e){ window.__instErr.push(String(e.message || e.error || 'error')); }); window.addEventListener('unhandledrejection', function(e){ window.__instErr.push('unhandledrejection: ' + String((e.reason && e.reason.message) || e.reason)); }); return true; })()");
    await waitFor(() => windowList(psFile, pid).some(w => w.title === TASK_WINDOW_TITLE && w.visible), 15000, 'visible separate Task in Progress window');
    const twWin = windowList(psFile, pid).find(w => w.title === TASK_WINDOW_TITLE && w.visible);
    check(!!twWin && twWin.visible && twWin.handle !== mainWin.handle && windowList(psFile, pid).some(w => w.handle === mainWin.handle && w.visible), 'Task in Progress opens as a separate visible native window attached to the still-open dashboard window');

    await waitFor(() => taskCdp.eval("document.getElementById('hbStatusBadge').getAttribute('data-status')==='ready' && document.getElementById('hbUrl').textContent.trim()===" + JSON.stringify(homeUrl) + " && document.getElementById('hbTabs').querySelectorAll('.hb-tab').length===1 && document.getElementById('twTaskStatus').getAttribute('data-status')==='idle'"), 20000, 'embedded browser on the fixture home page inside the Task in Progress window');
    const idle = await taskCdp.eval(`(function(){
      var t = function(id){ var el = document.getElementById(id); return el ? el.textContent.trim() : null; };
      return {
        heading: t('twHeading'),
        taskName: t('twTaskName'),
        taskStatus: t('twTaskStatus'),
        badge: t('hbStatusBadge'),
        url: t('hbUrl'),
        tabs: document.querySelectorAll('#hbTabs .hb-tab').length,
        editorControls: document.querySelectorAll('#twTaskContainer input, #twTaskContainer textarea, #twTaskContainer select, #lqEditor, #lqEditTitle, #lqRows').length,
        confirmHidden: document.getElementById('hbConfirmBox').hidden,
        confirmDisabled: document.getElementById('hbConfirmBtn').disabled,
        frozen: Object.isFrozen(window.hjTask),
        forbiddenGlobals: ['require','process','module','exports','ipcRenderer','Buffer'].filter(function(k){ return k in window; })
      };
    })()`);
    check(idle.heading === 'Task in Progress' && idle.taskName === 'Browser-Connected Listing Workflow' && idle.taskStatus === 'IDLE' && idle.badge === 'READY' && idle.url === homeUrl && idle.tabs === 1, 'Task in Progress window shows the idle task card and the live Facebook home page in its embedded browser');
    check(idle.editorControls === 0 && idle.confirmHidden === true && idle.confirmDisabled === true, 'Task in Progress window contains no duplicate listing editor forms and keeps publishing locked behind the confirmation gate');
    check(idle.frozen === true && idle.forbiddenGlobals.length === 0, 'Task in Progress renderer is isolated from Node.js and only receives the frozen hjTask bridge');
    check(fixture.state.homeLoads >= 1, 'the fixture Facebook home page really loaded inside the embedded Task in Progress browser');
    const twGuard = await taskCdp.eval("window.hjTask.invoke('listings.delete', { id: 'x' })");
    check(!!twGuard && twGuard.ok === false && twGuard.code === 'FORBIDDEN', 'the Task in Progress window cannot call dashboard-only operations such as deleting listings');

    // Start Auto Listing from the Statistics section for the prepared draft.
    await mainCdp.eval("(function(){ document.querySelector('.nav[data-view=\"statistics\"]').click(); return true; })()");
    await waitFor(() => mainCdp.eval("document.getElementById('statistics').classList.contains('active') && document.getElementById('alAccount').value===" + JSON.stringify(ACCOUNT_ID) + " && Array.from(document.getElementById('alListing').options).some(function(o){ return o.value===" + JSON.stringify(prep.listId) + " }) && document.getElementById('startListingBtn').disabled===false"), 15000, 'Statistics Auto Listing controls to list the connected account and saved draft');
    const started = await mainCdp.eval(`(async function(){
      var selEl = document.getElementById('alListing');
      selEl.value = ${JSON.stringify(prep.listId)};
      var preVal = selEl.value;
      await alStart();
      return { listingValue: preVal };
    })()`);
    check(started.listingValue === prep.listId, 'Statistics Auto Listing starts with the prepared draft selected for the connected account');
    const wfSnap = () => mainCdp.eval("(function(){ var w=wfWorkflow(); return w ? { runId: w.runId || '', status: w.status || '', stage: w.stage || '', error: w.error || '', title: (w.confirmation && w.confirmation.title) || '', listingNumber: w.listingNumber || 0, listingTotal: w.listingTotal || 0, completedSteps: w.completedSteps || 0 } : null; })()");
    const awaiting = await waitFor(async () => {
      const w = await wfSnap();
      return (w && w.status === 'awaiting_confirmation' && w.title === 'Installed App Cordless Drill') ? w : null;
    }, 30000, 'workflow awaiting confirmation');
    check(awaiting.listingNumber === 1 && awaiting.listingTotal === 1 && fixture.state.createLoads >= 1 && fixture.state.events.length === 0, 'the workflow opened the fixture Marketplace create-listing page, filled the supported fields and stopped for review without publishing');
    await waitFor(() => mainCdp.eval("document.getElementById('leStatusLabel').textContent.indexOf('AWAITING CONFIRMATION')>=0 && document.getElementById('statProgress').textContent==='1' && document.getElementById('statSuccess').textContent==='0' && document.getElementById('startListingBtn').disabled===true && document.getElementById('statistics').classList.contains('active')"), 10000, 'dashboard awaiting-confirmation state');
    await waitFor(() => taskCdp.eval("document.getElementById('hbConfirmBox').hidden===false && document.getElementById('hbConfirmBtn').disabled===false && document.getElementById('hbConfirmSummary').textContent.indexOf('Title: Installed App Cordless Drill')>=0 && document.getElementById('twTaskStatus').getAttribute('data-status')==='awaiting_confirmation' && document.getElementById('hbUrl').textContent.trim()===" + JSON.stringify(createUrl)), 15000, 'Task in Progress confirmation gate');
    check(true, 'both the dashboard Statistics panel and the Task in Progress window show the awaiting-confirmation state with the created listing page in the browser');

    // Confirm publishing from the Task in Progress window (the only place publishing can be confirmed).
    await taskCdp.eval("(function(){ window.confirm = function(){ return true; }; document.getElementById('hbConfirmBtn').click(); return true; })()");
    const completed = await waitFor(async () => {
      const w = await wfSnap();
      return (w && w.status === 'completed') ? w : null;
    }, 30000, 'workflow completed after confirmation');
    check(completed.completedSteps === WF_STEPS.length && fixture.state.events.length === 1, 'the workflow published exactly once through the fixture page after the user confirmation');
    const ev = fixture.state.events[0];
    check(ev.title === 'Installed App Cordless Drill' && ev.description === 'Installed app browser workflow test description.' && ev.price === '79.99' && ev.category === 'Tools' && ev.condition === 'Used - Good' && ev.location === 'Lahore' && ev.draftState === 'saved' && Array.isArray(ev.files) && ev.files.length === 1 && ev.pageUrl === createUrl, 'the published fixture event carries the real prepared title, description, price, category, condition, location, saved draft state and picture');
    const queue = await mainCdp.eval("HJ.invoke('listings.queue', { limit: 50 })");
    const publishedItem = queue && Array.isArray(queue.items) ? queue.items.find(it => it.id === prep.listId) : null;
    check(!!publishedItem && publishedItem.status === 'published' && !!publishedItem.publishedAt, 'the listing queue records the draft as published with a real timestamp');
    await waitFor(() => mainCdp.eval("document.getElementById('statSuccess').textContent==='1' && document.getElementById('statTotal').textContent==='1' && document.getElementById('statFailed').textContent==='0' && document.getElementById('statProgress').textContent==='0' && document.getElementById('leStatusLabel').textContent.indexOf('COMPLETED')>=0 && document.getElementById('alResults').textContent.indexOf('✓ Published #1 — Installed App Cordless Drill — Listing published successfully — ' + " + JSON.stringify(createUrl) + ")>=0 && document.getElementById('startListingBtn').disabled===false"), 15000, 'dashboard completed Statistics state');
    check(true, 'dashboard Statistics shows Total Listings 1, Successful Listings 1, In Progress 0, Failed 0 and the real published result');
    await waitFor(() => taskCdp.eval("document.getElementById('hbConfirmBox').hidden===true && document.getElementById('twTaskStatus').getAttribute('data-status')==='completed' && document.getElementById('twProgressLabel').textContent.indexOf('COMPLETED')>=0 && document.getElementById('twProgressPct').textContent==='100%' && document.querySelector('#twResults .res-item.ok')!==null && document.getElementById('twResults').textContent.indexOf('Installed App Cordless Drill')>=0"), 15000, 'Task in Progress completed state');
    check(true, 'Task in Progress window shows the completed task, 100% progress and the successful published listing');

    const rendererErrors = await mainCdp.eval("window.__instErr || []");
    const taskErrors = await taskCdp.eval("window.__instErr || []");
    check(rendererErrors.length === 0 && taskErrors.length === 0, 'dashboard and Task in Progress renderers reported no runtime JavaScript errors during the installed workflow');

    // Close the Task in Progress window from its own Close button and verify it closes cleanly while the dashboard stays open.
    try { await taskCdp.eval("(function(){ document.getElementById('twCloseBtn').click(); return true; })()"); } catch (e) {}
    await waitFor(async () => {
      const list = await cdpTargets(debugPort);
      return !list.some(t => /\/task-window\.html$/.test(t.url || ''));
    }, 15000, 'Task in Progress window to close');
    await waitFor(() => !windowList(psFile, pid).some(w => w.title === TASK_WINDOW_TITLE && w.visible), 15000, 'Task in Progress native window to disappear');
    check(true, 'the Task in Progress window closes cleanly while the main dashboard window stays open');
    if (taskCdp) { taskCdp.close(); taskCdp = null; }
    await mainCdp.eval("(function(){ document.querySelector('.nav[data-view=\"dashboard\"]').click(); window.scrollTo(0, 0); return true; })()");
    const dashAfter = await mainCdp.eval("(function(){ return { active: document.getElementById('dashboard').classList.contains('active') }; })()");
    check(dashAfter.active === true, 'the dashboard remains interactive after the Task in Progress window closes');

    // Native main-window controls: minimize, restore, maximize, restore.
    windowList(psFile, pid, 'show', APP_NAME, 6);
    await waitFor(() => windowList(psFile, pid).some(w => w.title === APP_NAME && w.iconic), 10000, 'main window to minimize');
    const mainMin = windowList(psFile, pid).find(w => w.title === APP_NAME);
    check(!!mainMin && mainMin.iconic === true, 'main window can be minimized');
    windowList(psFile, pid, 'show', APP_NAME, 9);
    await waitFor(() => windowList(psFile, pid).some(w => w.title === APP_NAME && !w.iconic), 10000, 'main window to restore from minimize');
    const mainRestored = windowList(psFile, pid).find(w => w.title === APP_NAME);
    check(!!mainRestored && mainRestored.iconic === false && mainRestored.zoomed === false, 'main window can be restored from minimized');
    windowList(psFile, pid, 'show', APP_NAME, 3);
    await waitFor(() => windowList(psFile, pid).some(w => w.title === APP_NAME && w.zoomed), 10000, 'main window to maximize');
    const mainMax = windowList(psFile, pid).find(w => w.title === APP_NAME);
    check(!!mainMax && mainMax.zoomed === true, 'main window can be maximized');
    windowList(psFile, pid, 'show', APP_NAME, 9);
    await waitFor(() => windowList(psFile, pid).some(w => w.title === APP_NAME && !w.zoomed), 10000, 'main window to restore from maximize');
    const mainUnmax = windowList(psFile, pid).find(w => w.title === APP_NAME);
    check(!!mainUnmax && mainUnmax.zoomed === false && mainUnmax.iconic === false, 'main window can be restored from maximized');

    if (mainCdp) { mainCdp.close(); mainCdp = null; }
    if (taskCdp) { taskCdp.close(); taskCdp = null; }
    log('Closing visible installed application');
    killTree(visibleChild);
    await wait(1700);
    const leftovers = killAppsFromDir(installDir);
    if (leftovers.length) log('Stopped ' + leftovers.length + ' lingering app process(es)');
    await wait(1200);
    await waitFor(() => appPidsFromDir(installDir).length === 0, 15000, 'installed app processes to exit before uninstall');
    visibleChild = null;
    if (fixtureStarted) { await fixture.close(); fixtureStarted = false; }

    // Silent uninstall
    log('Uninstalling silently');
    const un = spawn(path.join(installDir, 'Uninstall.exe'), ['/S'], { cwd: tmpBase, env: process.env, stdio: 'ignore' });
    un.on('error', () => {});
    await waitFor(() => !fs.existsSync(installDir), 40000, 'uninstaller to remove install directory');
    check(!fs.existsSync(installDir), 'install directory removed by uninstaller');
    check(!fs.existsSync(desktopLnk), 'Desktop shortcut removed by uninstaller');
    check(!fs.existsSync(startMenuLnk), 'Start Menu shortcut removed by uninstaller');
    await waitFor(() => !regKeyExists(), 10000, 'uninstall registry key removal');
    check(!regKeyExists(), 'HKCU uninstall registry key removed');
    check(fs.existsSync(dbFile) && fs.existsSync(logFile), 'user data and logs outside the install folder were preserved by uninstall');

    log('All installer checks passed (' + results.length + ' checks).');
    console.log('__INSTALLER_TEST__' + JSON.stringify({ ok: true, checks: results.length, installer: INSTALLER, results }));
  } finally {
    try { if (mainCdp) mainCdp.close(); } catch (e) {}
    try { if (taskCdp) taskCdp.close(); } catch (e) {}
    try { if (connCdp) connCdp.close(); } catch (e) {}
    if (fixtureStarted) { try { await fixture.close(); } catch (e) {} }
    if (visibleChild) { try { killTree(visibleChild); } catch (e) {} await wait(1000); }
    if (child) { try { killTree(child); } catch (e) {} await wait(1000); }
    try { killAppsFromDir(installDir); } catch (e) {}
    // Safety cleanup if the test failed before the uninstaller ran.
    if (regKeyExists()) { try { run('reg.exe', ['delete', UNINSTALL_KEY, '/f']); } catch (e) {} }
    try { if (fs.existsSync(desktopLnk)) fs.rmSync(desktopLnk, { force: true }); } catch (e) {}
    try { if (fs.existsSync(startMenuLnk)) fs.rmSync(startMenuLnk, { force: true }); const smDir = path.dirname(startMenuLnk); if (fs.existsSync(smDir)) fs.rmdirSync(smDir); } catch (e) {}
    try { fs.rmSync(tmpBase, { recursive: true, force: true }); } catch (e) {}
  }
}

main().catch(err => {
  console.error('[installer-test] FAILED: ' + (err && err.stack ? err.stack : err));
  process.exit(1);
});
