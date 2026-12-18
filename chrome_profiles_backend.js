'use strict';

const path = require('path');
const { spawn } = require('child_process');
const catalog = require('./chrome/profileCatalog');

const HOST = '127.0.0.1';
const DEFAULT_PORT = 47821;

function httpError(status, message, code) {
  const err = new Error(message);
  err.statusCode = status;
  if (code) err.code = code;
  return err;
}

function getChromeUserDataDir() {
  return catalog.getChromeUserDataDir();
}

function findChrome() {
  return catalog.findChrome();
}

function safeProfileId(id) {
  return catalog.safeProfileId(id);
}

function listProfiles(userDataDir = getChromeUserDataDir()) {
  return catalog.detectPersonalProfiles(userDataDir);
}

async function launchProfile(id) {
  if (!safeProfileId(id)) throw httpError(400, 'Invalid Chrome profile id.', 'VALIDATION_ERROR');
  const userDataDir = getChromeUserDataDir();
  const { profiles } = listProfiles(userDataDir);
  const profile = profiles.find(p => p.id === id);
  if (!profile) throw httpError(404, 'Chrome profile not found. Refresh the profile list and try again.', 'NOT_FOUND');
  if (profile.status === 'Missing') throw httpError(404, 'Profile folder not found for "' + profile.name + '".', 'NOT_FOUND');
  const chromePath = findChrome();
  if (!chromePath) throw httpError(500, 'Google Chrome was not found on this PC. Install Google Chrome or set CHROME_PATH.', 'CHROME_NOT_FOUND');
  const args = [
    '--user-data-dir=' + userDataDir,
    '--profile-directory=' + id,
    '--new-window'
  ].concat(catalog.extraChromeArgs());
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(chromePath, args, { detached: true, stdio: 'ignore', windowsHide: false });
    } catch (err) {
      return reject(httpError(500, 'Google Chrome could not be started: ' + (err.message || 'spawn failed'), 'CHROME_LAUNCH_FAILED'));
    }
    let settled = false;
    child.once('error', err => {
      if (settled) return;
      settled = true;
      reject(httpError(500, 'Google Chrome could not be started: ' + (err.message || 'spawn failed'), 'CHROME_LAUNCH_FAILED'));
    });
    child.once('spawn', () => {
      if (settled) return;
      settled = true;
      try { child.unref(); } catch (e) {}
      resolve({ id: profile.id, name: profile.name, pid: child.pid, launchedAt: new Date().toISOString() });
    });
  });
}

async function deleteProfiles(ids) {
  if (!Array.isArray(ids) || !ids.length) throw httpError(400, 'No Chrome profiles were selected.', 'VALIDATION_ERROR');
  if (ids.length > 500) throw httpError(400, 'Too many profiles in one request.', 'VALIDATION_ERROR');
  const unique = [...new Set(ids)];
  for (const id of unique) {
    if (!safeProfileId(id)) throw httpError(400, 'Invalid Chrome profile id.', 'VALIDATION_ERROR');
  }
  const userDataDir = getChromeUserDataDir();
  const { profiles } = listProfiles(userDataDir);
  const known = new Map(profiles.map(p => [p.id, p]));
  const results = [];
  for (const id of unique) {
    const prof = known.get(id);
    if (!prof) {
      results.push({ id, name: id, ok: false, error: 'Profile was not found in the detected list.' });
      continue;
    }
    results.push({ id, name: prof.name, ok: true, action: 'removed-from-list', permanent: false });
  }
  return {
    results,
    warning: 'Personal Chrome profiles are never deleted by this compatibility API. Use the desktop application to remove a personal profile from the application list; browser data stays untouched.'
  };
}

function createServer() {
  const { createApplication } = require('./backend/app');
  const { createHttpServer } = require('./backend/server');
  const projectRoot = path.resolve(__dirname);
  const app = createApplication({ projectRoot });
  return createHttpServer(app, { projectRoot });
}

module.exports = {
  HOST,
  DEFAULT_PORT,
  listProfiles,
  findChrome,
  launchProfile,
  deleteProfiles,
  getChromeUserDataDir,
  createServer,
  safeProfileId
};

if (require.main === module) {
  require('./backend/server').runCli();
}
