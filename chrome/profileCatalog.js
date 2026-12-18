'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

const PERSONAL_PROFILE_ID_RE = /^(Default|Profile \d+)$/;
const APP_PROFILE_ID_RE = /^app-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function safeProfileId(id) {
  return typeof id === 'string' && PERSONAL_PROFILE_ID_RE.test(id);
}

function safeAppProfileId(id) {
  return typeof id === 'string' && APP_PROFILE_ID_RE.test(id);
}

function safeAnyProfileId(id) {
  return safeProfileId(id) || safeAppProfileId(id);
}

function chromeCandidates() {
  const env = process.env;
  const list = [];
  if (env.CHROME_PATH) list.push(env.CHROME_PATH);
  if (env.PROGRAMFILES) list.push(path.join(env.PROGRAMFILES, 'Google', 'Chrome', 'Application', 'chrome.exe'));
  if (env['PROGRAMFILES(X86)']) list.push(path.join(env['PROGRAMFILES(X86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'));
  if (env.LOCALAPPDATA) list.push(path.join(env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'));
  list.push('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe');
  list.push('C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe');
  return [...new Set(list)];
}

function findChrome() {
  for (const candidate of chromeCandidates()) {
    try {
      if (candidate && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    } catch (err) {}
  }
  return null;
}

function getChromeUserDataDir() {
  if (process.env.CHROME_USER_DATA_DIR) return path.resolve(process.env.CHROME_USER_DATA_DIR);
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(base, 'Google', 'Chrome', 'User Data');
}

function defaultUserDataDir() {
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.resolve(path.join(base, 'Google', 'Chrome', 'User Data'));
}

function extraChromeArgs() {
  const raw = String(process.env.HJ_CHROME_EXTRA_ARGS || '').trim();
  return raw ? raw.split(/\s+/).filter(Boolean) : [];
}

function readLocalStateInfoCache(userDataDir) {
  const file = path.join(userDataDir, 'Local State');
  try {
    const json = JSON.parse(fs.readFileSync(file, 'utf8'));
    const cache = json && json.profile && json.profile.info_cache;
    return cache && typeof cache === 'object' && !Array.isArray(cache) ? cache : {};
  } catch (err) {
    return {};
  }
}

function sortPersonalProfiles(a, b) {
  if (a.id === 'Default' && b.id !== 'Default') return -1;
  if (b.id === 'Default' && a.id !== 'Default') return 1;
  return (parseInt(a.id.replace('Profile ', ''), 10) || 0) - (parseInt(b.id.replace('Profile ', ''), 10) || 0);
}

function detectPersonalProfiles(userDataDir = getChromeUserDataDir()) {
  const resolved = path.resolve(userDataDir);
  const cache = readLocalStateInfoCache(resolved);
  const ids = new Set();
  for (const key of Object.keys(cache)) if (safeProfileId(key)) ids.add(key);
  try {
    if (fs.existsSync(resolved)) {
      for (const ent of fs.readdirSync(resolved, { withFileTypes: true })) {
        if (ent.isDirectory() && safeProfileId(ent.name)) ids.add(ent.name);
      }
    }
  } catch (err) {}
  const profiles = [...ids].map(id => {
    const dir = path.join(resolved, id);
    let hasDir = false;
    let hasPrefs = false;
    try {
      hasDir = fs.existsSync(dir) && fs.lstatSync(dir).isDirectory();
      hasPrefs = hasDir && fs.existsSync(path.join(dir, 'Preferences'));
    } catch (err) {}
    const entry = cache[id];
    const rawName = entry && typeof entry.name === 'string' ? entry.name.trim() : '';
    return {
      id,
      name: rawName || id,
      status: !hasDir ? 'Missing' : hasPrefs ? 'Ready' : 'Incomplete'
    };
  });
  profiles.sort(sortPersonalProfiles);
  return { userDataDir: resolved, profiles };
}

module.exports = {
  PERSONAL_PROFILE_ID_RE,
  APP_PROFILE_ID_RE,
  safeProfileId,
  safeAppProfileId,
  safeAnyProfileId,
  chromeCandidates,
  findChrome,
  getChromeUserDataDir,
  defaultUserDataDir,
  extraChromeArgs,
  detectPersonalProfiles
};
