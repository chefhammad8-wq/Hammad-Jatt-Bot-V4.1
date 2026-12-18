'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { badRequest } = require('./errors');

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function samePath(a, b) {
  const ra = path.resolve(a);
  const rb = path.resolve(b);
  return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
}

function isPathInside(parent, child) {
  const root = path.resolve(parent);
  const target = path.resolve(child);
  const rel = path.relative(root, target);
  if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return false;
  if (process.platform === 'win32') {
    const lowerRel = rel.toLowerCase();
    if (lowerRel === '..' || lowerRel.startsWith('..' + path.sep)) return false;
  }
  return true;
}

function atomicWriteFile(file, data, encoding = 'utf8') {
  ensureDir(path.dirname(file));
  const tmp = file + '.tmp-' + process.pid + '-' + crypto.randomBytes(4).toString('hex');
  try {
    fs.writeFileSync(tmp, data, encoding);
    fs.renameSync(tmp, file);
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch (e) {}
    throw err;
  }
}

function atomicWriteJson(file, obj) {
  atomicWriteFile(file, JSON.stringify(obj, null, 2), 'utf8');
}

function removeOwnedDirectory(ownedRoot, target) {
  const root = path.resolve(ownedRoot);
  const resolved = path.resolve(target);
  if (!isPathInside(root, resolved)) {
    throw badRequest('Refusing to delete a folder outside application-owned storage.', 'UNSAFE_PATH');
  }
  let stat;
  try {
    stat = fs.lstatSync(resolved);
  } catch (err) {
    if (err && err.code === 'ENOENT') return { removed: false, missing: true };
    throw err;
  }
  if (stat.isSymbolicLink()) {
    throw badRequest('Owned profile folder is a link; refusing to delete it.', 'UNSAFE_PATH');
  }
  if (!stat.isDirectory()) {
    throw badRequest('Owned profile path is not a folder.', 'UNSAFE_PATH');
  }
  fs.rmSync(resolved, { recursive: true, force: false, maxRetries: 3, retryDelay: 120 });
  return { removed: true, missing: false };
}

module.exports = {
  ensureDir,
  samePath,
  isPathInside,
  atomicWriteFile,
  atomicWriteJson,
  removeOwnedDirectory
};
