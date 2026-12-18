'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { AppError, appError, badRequest, notFound, conflict } = require('../utils/errors');
const { isPlainObject, cleanText, parseInteger, parseIdList } = require('../utils/validation');
const { ensureDir, isPathInside, atomicWriteJson, removeOwnedDirectory } = require('../utils/fsSafe');
const {
  safeProfileId, safeAppProfileId, safeAnyProfileId, detectPersonalProfiles, getChromeUserDataDir,
  findChrome, extraChromeArgs
} = require('./profileCatalog');
const { isUserDataDirInUse, listChromeProcesses, terminatePid } = require('./processGuard');

const DELETE_CONFIRM_TOKEN = 'DELETE_PROFILES';
const MAX_DELAY_MS = 120000;
const OWNS_MARKER = '.hjbot-owned.json';

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function normalizeDir(dir) {
  try {
    return path.resolve(String(dir || '')).replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
  } catch (err) {
    return String(dir || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
  }
}

function extractUserDataDir(commandLine) {
  const m = /--user-data-dir=(?:"([^"]+)"|'([^']+)'|([^\s"]+))/i.exec(String(commandLine || ''));
  if (!m) return '';
  return m[1] || m[2] || m[3] || '';
}

function friendlyFsError(err) {
  if (!err) return 'Operation failed';
  if (['EBUSY', 'EPERM', 'EACCES'].includes(err.code)) return 'Profile files are in use or locked. Close Chrome and try again.';
  return err.message || 'Operation failed';
}

function normalizeProfileIds(value, options = {}) {
  const field = options.field || 'ids';
  const max = options.max || 500;
  if (!Array.isArray(value) || !value.length) throw badRequest('Select at least one Chrome profile.', 'VALIDATION_ERROR', { field });
  if (value.length > max) throw badRequest('Too many Chrome profiles in one request (maximum ' + max + ').', 'VALIDATION_ERROR', { field });
  const seen = new Set();
  const out = [];
  for (const id of value) {
    if (!safeAnyProfileId(id)) throw badRequest('Invalid Chrome profile id.', 'VALIDATION_ERROR', { field });
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

class ChromeManager {
  constructor(options) {
    this.dbManager = options.dbManager;
    this.repos = options.repos;
    this.reports = options.reports;
    this.logger = options.logger || null;
    this.findChromeImpl = typeof options.findChromeImpl === 'function' ? options.findChromeImpl : findChrome;
    this.listChromeProcessesImpl = typeof options.listChromeProcessesImpl === 'function' ? options.listChromeProcessesImpl : listChromeProcesses;
    this.terminatePidImpl = typeof options.terminatePidImpl === 'function' ? options.terminatePidImpl : terminatePid;
    this.ownedRoot = path.join(this.dbManager.dataDir, 'chrome-profiles');
    ensureDir(this.ownedRoot);
  }

  _log(level, action, entityId, message, details, entityType) {
    if (!this.reports) return;
    this.reports.record({
      level, category: 'chrome_profile', action, entityType: entityType || 'chrome_profile', entityId: entityId || null, message, details
    });
  }

  _publicProfile(row) {
    return {
      id: row.id,
      name: row.name,
      status: row.status,
      kind: row.kind,
      owned: !!row.owned,
      canDelete: row.kind === 'app' && !!row.owned,
      canRemoveFromList: row.kind === 'personal',
      lastLaunch: row.lastLaunchStatus ? {
        status: row.lastLaunchStatus,
        at: row.lastLaunchedAt,
        error: row.lastLaunchError,
        pid: row.lastPid
      } : null
    };
  }

  _syncAndEntries() {
    const now = new Date().toISOString();
    const detection = detectPersonalProfiles(getChromeUserDataDir());
    this.repos.chromeProfiles.syncPersonalProfiles(detection.profiles, detection.userDataDir, now);
    const detectedIds = new Set(detection.profiles.map(p => p.id));
    const rows = this.repos.chromeProfiles.listVisible();
    const entries = [];
    for (const row of rows) {
      if (row.kind === 'personal') {
        if (!detectedIds.has(row.id)) continue;
        entries.push({ row, publicProfile: this._publicProfile(row) });
      } else if (row.kind === 'app' && row.owned) {
        const root = this._ownedDir(row.id);
        let status = 'Missing';
        try {
          const stat = fs.lstatSync(root);
          if (stat.isDirectory() && !stat.isSymbolicLink()) status = 'Ready';
        } catch (err) {}
        if (status !== row.status) {
          this.repos.chromeProfiles.updateStatus(row.id, status, now);
          row.status = status;
        }
        entries.push({ row, publicProfile: this._publicProfile(row) });
      }
    }
    return { chromeAvailable: !!this.findChromeImpl(), detection, entries };
  }

  listProfiles() {
    const collected = this._syncAndEntries();
    return {
      chromeAvailable: collected.chromeAvailable,
      profiles: collected.entries.map(e => e.publicProfile)
    };
  }

  _ownedDir(id) {
    if (!safeAppProfileId(id)) throw badRequest('Invalid application-owned Chrome profile id.', 'VALIDATION_ERROR');
    const dir = path.resolve(this.ownedRoot, id);
    if (!isPathInside(this.ownedRoot, dir)) throw badRequest('Unsafe profile path rejected.', 'UNSAFE_PATH');
    return dir;
  }

  _resolveForLaunch(id) {
    if (!safeAnyProfileId(id)) throw badRequest('Invalid Chrome profile id.', 'VALIDATION_ERROR');
    if (safeProfileId(id)) {
      const detection = detectPersonalProfiles(getChromeUserDataDir());
      const profile = detection.profiles.find(p => p.id === id);
      if (!profile) throw notFound('Chrome profile not found. Refresh the profile list and try again.');
      const row = this.repos.chromeProfiles.get(id);
      if (row && row.hidden) throw notFound('This personal Chrome profile was removed from the app list. Restore it before opening.');
      if (profile.status === 'Missing') throw notFound('Profile folder not found for "' + profile.name + '".');
      return { id, name: profile.name, kind: 'personal', owned: false, userDataDir: detection.userDataDir, profileDirectory: id };
    }
    const row = this.repos.chromeProfiles.get(id);
    if (!row || row.kind !== 'app' || !row.owned) throw notFound('Application-owned Chrome profile not found.');
    const root = this._ownedDir(id);
    let ok = false;
    try {
      const stat = fs.lstatSync(root);
      ok = stat.isDirectory() && !stat.isSymbolicLink();
    } catch (err) {}
    if (!ok) throw notFound('Profile folder not found for "' + row.name + '".');
    return { id, name: row.name, kind: 'app', owned: true, userDataDir: root, profileDirectory: 'Default' };
  }

  _recordLaunchOutcome(profile, outcome) {
    const now = new Date().toISOString();
    try {
      if (profile.kind === 'personal' && !this.repos.chromeProfiles.get(profile.id)) {
        const detection = detectPersonalProfiles(getChromeUserDataDir());
        this.repos.chromeProfiles.syncPersonalProfiles(detection.profiles, detection.userDataDir, now);
      }
      this.repos.chromeProfiles.updateLaunch(profile.id, {
        status: outcome.ok ? 'Launched' : 'Failed',
        error: outcome.ok ? null : outcome.error,
        pid: outcome.ok ? outcome.pid : null,
        launchedAt: outcome.startedAt
      }, now);
    } catch (err) {
      if (this.logger) this.logger.error('chrome', 'Could not update profile launch status.', { error: err.message, profileId: profile.id });
    }
    if (this.reports) {
      this.reports.recordLaunch({
        profileId: profile.id, profileName: profile.name, kind: profile.kind, mode: outcome.mode,
        status: outcome.ok ? 'Launched' : 'Failed', error: outcome.ok ? null : outcome.error,
        pid: outcome.ok ? outcome.pid : null, delayMs: outcome.delayMs || 0, durationMs: outcome.durationMs
      });
      this.reports.record({
        level: outcome.ok ? 'info' : 'warn',
        category: 'chrome_profile',
        action: outcome.ok ? 'launch_profile' : 'launch_failed',
        entityType: 'chrome_profile',
        entityId: profile.id,
        message: outcome.ok
          ? 'Opened Chrome profile "' + profile.name + '" (' + profile.id + ') in ' + outcome.mode + ' mode.'
          : 'Could not open Chrome profile "' + profile.name + '" (' + profile.id + '): ' + outcome.error,
        details: { profileId: profile.id, profileName: profile.name, kind: profile.kind, mode: outcome.mode, pid: outcome.ok ? outcome.pid : null, delayMs: outcome.delayMs || 0, error: outcome.ok ? null : outcome.error },
        durationMs: outcome.durationMs
      });
    }
  }

  _recordPreflightFailure(row, message, mode) {
    if (!row) return;
    this._recordLaunchOutcome({ id: row.id, name: row.name, kind: row.kind }, {
      ok: false, error: message, mode: mode || 'single', delayMs: 0, durationMs: 0, startedAt: new Date().toISOString()
    });
  }

  _launchResolved(profile, options) {
    const mode = options.mode || 'single';
    const delayMs = options.delayMs || 0;
    const startedAt = new Date().toISOString();
    const startedMs = Date.now();
    const chromePath = this.findChromeImpl();
    if (!chromePath) {
      const msg = 'Google Chrome was not found on this PC. Install Google Chrome or set CHROME_PATH to chrome.exe.';
      this._recordLaunchOutcome(profile, { ok: false, error: msg, mode, delayMs, durationMs: Date.now() - startedMs, startedAt });
      return Promise.reject(appError(500, 'CHROME_NOT_FOUND', msg));
    }
    const args = [
      '--user-data-dir=' + profile.userDataDir,
      '--profile-directory=' + profile.profileDirectory,
      '--new-window'
    ].concat(extraChromeArgs());
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = spawn(chromePath, args, { detached: true, stdio: 'ignore', windowsHide: false });
      } catch (err) {
        const msg = 'Google Chrome could not be started: ' + (err && err.message ? err.message : 'spawn failed');
        this._recordLaunchOutcome(profile, { ok: false, error: msg, mode, delayMs, durationMs: Date.now() - startedMs, startedAt });
        return reject(appError(500, 'CHROME_LAUNCH_FAILED', msg));
      }
      let settled = false;
      child.once('error', err => {
        if (settled) return;
        settled = true;
        const msg = 'Google Chrome could not be started: ' + (err && err.message ? err.message : 'spawn failed');
        this._recordLaunchOutcome(profile, { ok: false, error: msg, mode, delayMs, durationMs: Date.now() - startedMs, startedAt });
        reject(appError(500, 'CHROME_LAUNCH_FAILED', msg));
      });
      child.once('spawn', () => {
        if (settled) return;
        settled = true;
        try { child.unref(); } catch (err) {}
        const durationMs = Date.now() - startedMs;
        this._recordLaunchOutcome(profile, { ok: true, pid: child.pid, mode, delayMs, durationMs, startedAt });
        resolve({
          id: profile.id, name: profile.name, pid: child.pid, kind: profile.kind,
          owned: !!profile.owned, launchedAt: startedAt
        });
      });
    });
  }

  async launchOne(id, options = {}) {
    const mode = options.mode || 'single';
    const delayMs = options.delayMs || 0;
    let profile;
    try {
      profile = this._resolveForLaunch(id);
    } catch (err) {
      try {
        if (safeAnyProfileId(id)) {
          let row = this.repos.chromeProfiles.get(id);
          if (!row && safeProfileId(id)) {
            const detection = detectPersonalProfiles(getChromeUserDataDir());
            const detected = detection.profiles.find(p => p.id === id);
            row = { id, name: detected ? detected.name : id, kind: 'personal' };
          }
          if (row) this._recordPreflightFailure(row, err.message || 'Profile launch failed.', mode);
        }
      } catch (e) {}
      throw err;
    }
    return this._launchResolved(profile, { mode, delayMs });
  }

  async openBatch(payload) {
    if (!isPlainObject(payload)) throw badRequest('Batch request must be an object.', 'VALIDATION_ERROR');
    const ids = normalizeProfileIds(payload.ids, { field: 'ids', max: 100 });
    const mode = payload.mode;
    if (mode !== 'fast' && mode !== 'slow') throw badRequest('Open mode must be "fast" or "slow".', 'VALIDATION_ERROR', { field: 'mode' });
    let delayMs = 0;
    if (mode === 'slow') {
      delayMs = payload.delayMs === undefined || payload.delayMs === null || payload.delayMs === ''
        ? 0
        : parseInteger(payload.delayMs, { field: 'delayMs', min: 0, max: MAX_DELAY_MS });
    }
    const collected = this._syncAndEntries();
    const known = new Map(collected.entries.map(e => [e.row.id, e]));
    for (const id of ids) {
      if (!known.has(id)) throw notFound('One or more selected Chrome profiles no longer exist. Refresh and try again.');
    }

    const runOne = async id => {
      const entry = known.get(id);
      try {
        const result = await this.launchOne(id, { mode, delayMs: mode === 'slow' ? delayMs : 0 });
        return { id, name: result.name, ok: true, pid: result.pid, kind: result.kind, owned: result.owned };
      } catch (err) {
        return { id, name: entry.publicProfile.name, ok: false, error: err && err.message ? err.message : 'Profile launch failed' };
      }
    };

    const results = [];
    if (mode === 'fast') {
      const all = await Promise.all(ids.map(runOne));
      results.push(...all);
    } else {
      for (let i = 0; i < ids.length; i++) {
        results.push(await runOne(ids[i]));
        if (i < ids.length - 1 && delayMs > 0) await sleep(delayMs);
      }
    }
    const succeeded = results.filter(r => r.ok).length;
    const failed = results.length - succeeded;
    this._log(
      failed ? 'warn' : 'info',
      'launch_batch',
      null,
      (mode === 'fast' ? 'Fast Open' : 'Slow Open') + ' finished: ' + succeeded + ' of ' + results.length + ' Chrome profile' + (results.length === 1 ? '' : 's') + ' opened.',
      { mode, delayMs, total: results.length, succeeded, failed, ids },
      'chrome_batch'
    );
    return { mode, delayMs, total: results.length, succeeded, failed, results };
  }

  createOwnedProfile(payload) {
    if (!isPlainObject(payload)) throw badRequest('Profile payload must be an object.', 'VALIDATION_ERROR');
    const name = cleanText(payload.name, { field: 'Profile name', max: 60, required: true });
    if (this.repos.chromeProfiles.nameExistsForApp(name, '')) {
      throw conflict('An application-owned Chrome profile with this name already exists.', 'PROFILE_NAME_EXISTS');
    }
    const id = 'app-' + crypto.randomUUID().toLowerCase();
    const root = this._ownedDir(id);
    const now = new Date().toISOString();
    ensureDir(this.ownedRoot);
    fs.mkdirSync(root, { recursive: false });
    try {
      atomicWriteJson(path.join(root, OWNS_MARKER), {
        owner: 'Hammad Jutt Bot V4.1 Pro Max',
        profileId: id,
        createdAt: now
      });
      this.repos.chromeProfiles.insertAppProfile({ id, name, userDataDir: root }, now);
    } catch (err) {
      try { removeOwnedDirectory(this.ownedRoot, root); } catch (e) {}
      throw err;
    }
    this._log('info', 'create_owned_profile', id, 'Created application-owned Chrome profile "' + name + '" (' + id + ').', { profileId: id, name });
    const row = this.repos.chromeProfiles.get(id);
    return { profile: this._publicProfile(row) };
  }

  renameOwnedProfile(payload) {
    if (!isPlainObject(payload)) throw badRequest('Profile payload must be an object.', 'VALIDATION_ERROR');
    if (!safeAppProfileId(payload.id)) throw badRequest('Invalid application-owned Chrome profile id.', 'VALIDATION_ERROR', { field: 'id' });
    const row = this.repos.chromeProfiles.get(payload.id);
    if (!row || row.kind !== 'app' || !row.owned) throw notFound('Application-owned Chrome profile not found.');
    const name = cleanText(payload.name, { field: 'Profile name', max: 60, required: true });
    if (this.repos.chromeProfiles.nameExistsForApp(name, row.id)) {
      throw conflict('An application-owned Chrome profile with this name already exists.', 'PROFILE_NAME_EXISTS');
    }
    const now = new Date().toISOString();
    this.repos.chromeProfiles.renameAppProfile(row.id, name, now);
    this._log('info', 'rename_owned_profile', row.id, 'Renamed application-owned Chrome profile "' + row.name + '" to "' + name + '".', { profileId: row.id, previousName: row.name, name });
    const updated = this.repos.chromeProfiles.get(row.id);
    return { profile: this._publicProfile(updated) };
  }

  _enforceDeleteConfirm(confirm) {
    if (confirm !== DELETE_CONFIRM_TOKEN) {
      throw badRequest('Delete confirmation is missing. Profiles can only be removed or deleted after explicit user confirmation.', 'CONFIRMATION_REQUIRED');
    }
  }

  async _deleteIds(ids, known) {
    const results = [];
    const now = new Date().toISOString();
    for (const id of ids) {
      const entry = known.get(id);
      const name = entry ? entry.publicProfile.name : id;
      if (safeProfileId(id)) {
        const changed = this.repos.chromeProfiles.hidePersonal(id, now);
        if (changed) {
          this._log('info', 'remove_personal_from_list', id, 'Removed personal Chrome profile "' + name + '" from the app list. Chrome browser data was not changed.', { profileId: id, name });
        }
        results.push({
          id, name, ok: true, action: 'removed-from-list', permanent: false,
          message: 'Removed from the app list. Chrome browser data was not touched.'
        });
        continue;
      }
      const row = this.repos.chromeProfiles.get(id);
      if (!row || row.kind !== 'app' || !row.owned) {
        results.push({ id, name, ok: false, action: 'none', permanent: false, error: 'Application-owned Chrome profile not found.' });
        continue;
      }
      let root;
      try {
        root = this._ownedDir(id);
      } catch (err) {
        results.push({ id, name, ok: false, action: 'none', permanent: false, error: err.message });
        continue;
      }
      const inUse = await isUserDataDirInUse(root);
      if (inUse) {
        const msg = 'Profile is open in Chrome. Close that Chrome window and try again.';
        this._log('warn', 'delete_owned_blocked', id, 'Could not delete application-owned Chrome profile "' + name + '": ' + msg, { profileId: id, name });
        results.push({ id, name, ok: false, action: 'none', permanent: false, error: msg });
        continue;
      }
      try {
        removeOwnedDirectory(this.ownedRoot, root);
        this.repos.chromeProfiles.deleteProfileRow(id);
        this._log('info', 'delete_owned_profile', id, 'Permanently deleted application-owned Chrome profile "' + name + '" (' + id + ').', { profileId: id, name });
        results.push({ id, name, ok: true, action: 'deleted-owned', permanent: true, message: 'Application-owned Chrome profile permanently deleted.' });
      } catch (err) {
        const msg = friendlyFsError(err);
        this._log('warn', 'delete_owned_failed', id, 'Could not delete application-owned Chrome profile "' + name + '": ' + msg, { profileId: id, name, error: err && err.code });
        results.push({ id, name, ok: false, action: 'none', permanent: false, error: msg });
      }
    }
    const summary = {
      total: results.length,
      deletedOwned: results.filter(r => r.ok && r.action === 'deleted-owned').length,
      removedPersonal: results.filter(r => r.ok && r.action === 'removed-from-list').length,
      failed: results.filter(r => !r.ok).length
    };
    return { results, warning: null, summary };
  }

  async deleteProfiles(payload) {
    if (!isPlainObject(payload)) throw badRequest('Delete request must be an object.', 'VALIDATION_ERROR');
    this._enforceDeleteConfirm(payload.confirm);
    const ids = normalizeProfileIds(payload.ids, { field: 'ids', max: 500 });
    const collected = this._syncAndEntries();
    const known = new Map(collected.entries.map(e => [e.row.id, e]));
    for (const id of ids) {
      if (!known.has(id)) throw notFound('One or more selected Chrome profiles no longer exist. Refresh and try again.');
    }
    return this._deleteIds(ids, known);
  }

  async deleteAll(payload) {
    if (!isPlainObject(payload)) throw badRequest('Delete request must be an object.', 'VALIDATION_ERROR');
    this._enforceDeleteConfirm(payload.confirm);
    const collected = this._syncAndEntries();
    const ids = collected.entries.map(e => e.row.id);
    if (!ids.length) throw badRequest('No Chrome profiles are in the app list to delete.', 'VALIDATION_ERROR');
    const known = new Map(collected.entries.map(e => [e.row.id, e]));
    return this._deleteIds(ids, known);
  }

  _matchOwnedProcesses(processes, ownedByDir) {
    const matches = [];
    for (const proc of Array.isArray(processes) ? processes : []) {
      const usedDir = extractUserDataDir(proc && proc.commandLine);
      if (!usedDir) continue;
      const owned = ownedByDir.get(normalizeDir(usedDir));
      if (!owned) continue;
      const pid = Number(proc.pid);
      if (!Number.isInteger(pid) || pid <= 0) continue;
      matches.push({ pid, profileId: owned.id });
    }
    return matches;
  }

  async _closeEntries(entries, action, label) {
    const ownedByDir = new Map();
    const ownedIds = new Set();
    for (const entry of entries) {
      if (entry.row.kind !== 'app' || !entry.row.owned) continue;
      let dir;
      try { dir = this._ownedDir(entry.row.id); } catch (err) { continue; }
      ownedIds.add(entry.row.id);
      ownedByDir.set(normalizeDir(dir), { id: entry.row.id, name: entry.publicProfile.name, dir });
    }
    const before = await this.listChromeProcessesImpl();
    if (!before) {
      throw appError(500, 'PROCESS_LIST_FAILED', 'Could not inspect running Chrome processes on this PC.');
    }
    const matches = this._matchOwnedProcesses(before, ownedByDir);
    const attempts = [];
    for (const m of matches) {
      let res;
      try { res = await this.terminatePidImpl(m.pid); } catch (err) { res = { ok: false, error: err && err.message ? err.message : 'taskkill failed' }; }
      attempts.push({ pid: m.pid, profileId: m.profileId, ok: !!(res && res.ok), error: res && !res.ok ? res.error : null });
    }
    const afterRaw = await this.listChromeProcessesImpl();
    const after = afterRaw ? this._matchOwnedProcesses(afterRaw, ownedByDir) : [];
    const stillRunningPids = new Set(after.map(m => m.pid));
    const remainingByProfile = new Map();
    for (const m of after) {
      const list = remainingByProfile.get(m.profileId) || [];
      list.push(m.pid);
      remainingByProfile.set(m.profileId, list);
    }
    const closedPidSet = new Set();
    for (const a of attempts) {
      if (!stillRunningPids.has(a.pid)) closedPidSet.add(a.pid);
    }

    const results = [];
    for (const entry of entries) {
      const row = entry.row;
      const name = entry.publicProfile.name;
      if (row.kind === 'personal') {
        results.push({ id: row.id, name, ok: true, skipped: true, closedProcesses: 0, remainingProcesses: 0, message: 'Personal Chrome profiles are not closed by the app. Close that Chrome window manually if needed.' });
        continue;
      }
      if (!ownedIds.has(row.id)) {
        results.push({ id: row.id, name, ok: true, skipped: true, closedProcesses: 0, remainingProcesses: 0, message: 'This profile is not application-owned and was not closed.' });
        continue;
      }
      const myPids = matches.filter(m => m.profileId === row.id).map(m => m.pid);
      const closedCount = myPids.filter(pid => closedPidSet.has(pid)).length;
      const remainingPids = remainingByProfile.get(row.id) || [];
      if (remainingPids.length) {
        const errMsg = 'Chrome is still running for this profile (' + remainingPids.length + ' process' + (remainingPids.length === 1 ? '' : 'es') + '). Close it manually and try again.';
        results.push({ id: row.id, name, ok: false, closedProcesses: closedCount, remainingProcesses: remainingPids.length, error: errMsg });
      } else if (!myPids.length) {
        results.push({ id: row.id, name, ok: true, closedProcesses: 0, remainingProcesses: 0, message: 'No running Chrome process was found for this profile.' });
      } else {
        results.push({ id: row.id, name, ok: true, closedProcesses: closedCount, remainingProcesses: 0, message: 'Closed ' + closedCount + ' Chrome process' + (closedCount === 1 ? '' : 'es') + '.' });
      }
    }
    const closedProfiles = results.filter(r => r.ok && !r.skipped && r.closedProcesses > 0).length;
    const closedProcesses = results.reduce((sum, r) => sum + (r.closedProcesses || 0), 0);
    const skipped = results.filter(r => r.skipped).length;
    const failed = results.filter(r => !r.ok).length;
    const summary = { total: results.length, closedProfiles, closedProcesses, skipped, failed };
    this._log(
      failed ? 'warn' : 'info',
      action,
      null,
      label + ' finished: closed ' + closedProcesses + ' Chrome process' + (closedProcesses === 1 ? '' : 'es') + ' across ' + closedProfiles + ' app-owned profile' + (closedProfiles === 1 ? '' : 's') + (skipped ? '; ' + skipped + ' skipped' : '') + (failed ? '; ' + failed + ' failed' : '') + '.',
      { total: results.length, closedProfiles, closedProcesses, skipped, failed, attemptCount: attempts.length },
      'chrome_batch'
    );
    return { summary, results };
  }

  async closeAll(payload) {
    if (!isPlainObject(payload)) throw badRequest('Close request must be an object.', 'VALIDATION_ERROR');
    const collected = this._syncAndEntries();
    if (!collected.entries.length) throw badRequest('No Chrome profiles are in the app list to close.', 'VALIDATION_ERROR');
    return this._closeEntries(collected.entries, 'close_all', 'Close All');
  }

  async closeSelected(payload) {
    if (!isPlainObject(payload)) throw badRequest('Close request must be an object.', 'VALIDATION_ERROR');
    const ids = normalizeProfileIds(payload.ids, { field: 'ids', max: 100 });
    const collected = this._syncAndEntries();
    const known = new Map(collected.entries.map(e => [e.row.id, e]));
    for (const id of ids) {
      if (!known.has(id)) throw notFound('One or more selected Chrome profiles no longer exist. Refresh and try again.');
    }
    return this._closeEntries(ids.map(id => known.get(id)), 'close_selected', 'Close Selected');
  }

  restorePersonal(payload) {
    if (!isPlainObject(payload)) throw badRequest('Restore request must be an object.', 'VALIDATION_ERROR');
    const now = new Date().toISOString();
    const detection = detectPersonalProfiles(getChromeUserDataDir());
    this.repos.chromeProfiles.syncPersonalProfiles(detection.profiles, detection.userDataDir, now);
    let ids = null;
    if (payload.ids !== undefined) {
      ids = parseIdList(payload.ids, { field: 'ids', max: 500, pattern: /^(Default|Profile \d+)$/ });
      for (const id of ids) {
        const row = this.repos.chromeProfiles.get(id);
        if (!row || row.kind !== 'personal') throw notFound('Personal Chrome profile not found.');
      }
    }
    const restored = this.repos.chromeProfiles.restorePersonal(ids, now);
    for (const id of restored) {
      const row = this.repos.chromeProfiles.get(id);
      this._log('info', 'restore_personal_profile', id, 'Restored personal Chrome profile "' + (row ? row.name : id) + '" to the app list.', { profileId: id });
    }
    return { restored };
  }
}

module.exports = { ChromeManager, DELETE_CONFIRM_TOKEN, MAX_DELAY_MS };
