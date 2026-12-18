'use strict';

const path = require('path');
const { execFile } = require('child_process');

function listChromeProcesses() {
  if (process.platform !== 'win32') return Promise.resolve([]);
  return new Promise(resolve => {
    const script = "$ErrorActionPreference='SilentlyContinue'; Get-CimInstance Win32_Process -Filter \"Name='chrome.exe'\" | Where-Object { $_.CommandLine } | ForEach-Object { \"$($_.ProcessId)|$($_.CommandLine)\" }";
    try {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        windowsHide: true, timeout: 8000, maxBuffer: 4 * 1024 * 1024
      }, (err, stdout) => {
        if (err) return resolve(null);
        const lines = String(stdout || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
        const out = [];
        for (const line of lines) {
          const idx = line.indexOf('|');
          if (idx <= 0) continue;
          const pid = Number(line.slice(0, idx));
          const commandLine = line.slice(idx + 1);
          if (Number.isInteger(pid) && pid > 0 && commandLine) out.push({ pid, commandLine });
        }
        resolve(out);
      });
    } catch (err) {
      resolve(null);
    }
  });
}

async function listChromeCommandLines() {
  const processes = await listChromeProcesses();
  if (!processes) return null;
  return processes.map(p => p.commandLine);
}

function terminatePid(pid) {
  return new Promise(resolve => {
    if (process.platform !== 'win32') return resolve({ ok: false, error: 'Closing Chrome processes is only supported on Windows.' });
    const id = Number(pid);
    if (!Number.isInteger(id) || id <= 0) return resolve({ ok: false, error: 'Invalid process id.' });
    try {
      execFile('taskkill', ['/PID', String(id), '/T', '/F'], { windowsHide: true, timeout: 8000 }, err => {
        if (err) return resolve({ ok: false, error: err.message || 'taskkill failed' });
        resolve({ ok: true });
      });
    } catch (err) {
      resolve({ ok: false, error: (err && err.message) || 'taskkill failed' });
    }
  });
}

async function isUserDataDirInUse(dir) {
  const needle = path.resolve(dir).replace(/\//g, '\\').toLowerCase();
  if (!needle) return false;
  const lines = await listChromeCommandLines();
  if (!lines) return false;
  return lines.some(line => line.replace(/\//g, '\\').toLowerCase().includes(needle));
}

module.exports = { listChromeProcesses, listChromeCommandLines, terminatePid, isUserDataDirInUse };
