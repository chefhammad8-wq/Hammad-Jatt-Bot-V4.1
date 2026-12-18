'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const HEADLESS_ARGS = '--headless=new --disable-gpu --no-first-run --no-default-browser-check --disable-extensions --disable-background-networking about:blank';

function makeRunner(title) {
  const tests = [];
  const state = { passed: 0, failed: 0 };
  function test(name, fn) { tests.push({ name, fn }); }
  async function run() {
    console.log('== ' + title + ' ==');
    for (const t of tests) {
      try {
        await t.fn();
        state.passed += 1;
        console.log('  PASS ' + t.name);
      } catch (err) {
        state.failed += 1;
        console.error('  FAIL ' + t.name);
        const stack = err && err.stack ? err.stack : String(err);
        console.error('    ' + stack.split('\n').slice(0, 6).join('\n    '));
      }
    }
    console.log(title + ': ' + state.passed + ' passed, ' + state.failed + ' failed');
    if (state.failed) process.exitCode = 1;
    return state;
  }
  return { test, run, state };
}

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix || 'hjbot-test-'));
}

function removeDir(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }); } catch (err) {}
}

function dataPaths(tmp) {
  return { dataDir: path.join(tmp, 'data'), logsDir: path.join(tmp, 'logs') };
}

function createApp(tmp, extra) {
  const { createApplication } = require('../backend/app');
  const p = dataPaths(tmp);
  return createApplication(Object.assign({ projectRoot: ROOT, dataDir: p.dataDir, logsDir: p.logsDir }, extra || {}));
}

function setEnv(name, value) {
  const had = Object.prototype.hasOwnProperty.call(process.env, name);
  const prev = process.env[name];
  if (value === undefined) delete process.env[name]; else process.env[name] = value;
  return () => {
    if (had) process.env[name] = prev; else delete process.env[name];
  };
}

function createChromeFixture(defs) {
  const dir = makeTempDir('hj-chrome-fixture-');
  const infoCache = {};
  for (const def of defs) {
    const profileDir = path.join(dir, def.id);
    fs.mkdirSync(profileDir, { recursive: true });
    fs.writeFileSync(path.join(profileDir, 'Preferences'), JSON.stringify({
      profile: { name: def.name },
      browser: { has_seen_welcome_page: true }
    }));
    infoCache[def.id] = { name: def.name };
  }
  fs.writeFileSync(path.join(dir, 'Local State'), JSON.stringify({
    profile: { info_cache: infoCache, last_used: defs.length ? defs[0].id : 'Default' },
    browser: { enabled_labs_experiments: [] }
  }), 'utf8');
  return { dir, infoCache };
}

function snapshotTree(dir) {
  const out = {};
  function walk(current, rel) {
    let entries;
    try { entries = fs.readdirSync(current, { withFileTypes: true }); } catch (err) { return; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      const full = path.join(current, ent.name);
      const relPath = rel ? rel + '/' + ent.name : ent.name;
      if (ent.isDirectory()) {
        out[relPath] = 'dir';
        walk(full, relPath);
      } else if (ent.isFile()) {
        const hash = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
        out[relPath] = 'file:' + hash;
      } else {
        out[relPath] = 'other';
      }
    }
  }
  walk(dir, '');
  return out;
}

function execFileAsync(file, args, options) {
  return new Promise(resolve => {
    try {
      execFile(file, args, Object.assign({ windowsHide: true }, options || {}), (err, stdout, stderr) => {
        resolve({ err, stdout: String(stdout || ''), stderr: String(stderr || '') });
      });
    } catch (err) {
      resolve({ err, stdout: '', stderr: String(err && err.message) });
    }
  });
}

async function killChromeUsingDir(dir) {
  if (!dir || process.platform !== 'win32') return { killed: [] };
  const needle = path.resolve(dir).replace(/\//g, '\\').toLowerCase();
  const script = "$ErrorActionPreference='SilentlyContinue'; Get-CimInstance Win32_Process -Filter \"Name='chrome.exe'\" | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress";
  const killed = [];
  for (let pass = 0; pass < 4; pass++) {
    const res = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 10000, maxBuffer: 8 * 1024 * 1024 });
    let rows = [];
    try {
      const parsed = JSON.parse(res.stdout.trim() || '[]');
      rows = Array.isArray(parsed) ? parsed : [parsed];
    } catch (err) { rows = []; }
    const matches = rows.filter(r => r && r.CommandLine && String(r.CommandLine).replace(/\//g, '\\').toLowerCase().includes(needle));
    if (!matches.length) break;
    for (const row of matches) {
      const pid = Number(row.ProcessId);
      if (!Number.isInteger(pid) || pid <= 0) continue;
      const tk = await execFileAsync('taskkill', ['/PID', String(pid), '/T', '/F'], { timeout: 8000 });
      if (tk.err) {
        const tk2 = await execFileAsync('taskkill', ['/F', '/PID', String(pid)], { timeout: 8000 });
        if (tk2.err) continue;
      }
      killed.push(pid);
    }
    await wait(350);
  }
  await wait(150);
  return { killed };
}

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function createServiceInput(overrides) {
  return Object.assign({
    status: 'service',
    numTabs: 5,
    condition: 'New',
    category: 'Tools',
    title: 'Cordless Drill',
    description: 'Good working condition with battery.',
    price: '79.99',
    locationMethod: 'Search Location',
    location: 'Lahore',
    images: []
  }, overrides || {});
}

const PNG_1X1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/l3N2AAAAAElFTkSuQmCC';

function parseCsv(text) {
  const rows = [];
  let row = [];
  let value = '';
  let quoted = false;
  const src = String(text || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { value += '"'; i++; }
      else if (c === '"') quoted = false;
      else value += c;
    } else if (c === '"') {
      quoted = true;
    } else if (c === ',') {
      row.push(value); value = '';
    } else if (c === '\r' || c === '\n') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(value); rows.push(row); row = []; value = '';
    } else {
      value += c;
    }
  }
  if (value !== '' || row.length) { row.push(value); rows.push(row); }
  return rows;
}

module.exports = {
  ROOT,
  HEADLESS_ARGS,
  makeRunner,
  makeTempDir,
  removeDir,
  dataPaths,
  createApp,
  setEnv,
  createChromeFixture,
  snapshotTree,
  execFileAsync,
  killChromeUsingDir,
  wait,
  createServiceInput,
  PNG_1X1,
  parseCsv
};
