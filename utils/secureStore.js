'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const KEY_FILE = '.vault-key';

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

class SecureStore {
  constructor(options = {}) {
    if (!options.dir) throw new Error('SecureStore requires a directory.');
    this.dir = path.resolve(options.dir);
    this.keyPath = path.join(this.dir, KEY_FILE);
    this._key = null;
  }

  _loadKey() {
    if (this._key) return this._key;
    ensureDir(this.dir);
    try {
      const existing = fs.readFileSync(this.keyPath);
      if (existing.length !== 32) throw new Error('Vault key file is corrupted.');
      this._key = existing;
      return this._key;
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    const key = crypto.randomBytes(32);
    try {
      fs.writeFileSync(this.keyPath, key, { flag: 'wx', mode: 0o600 });
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      const existing = fs.readFileSync(this.keyPath);
      if (existing.length !== 32) throw new Error('Vault key file is corrupted.');
      this._key = existing;
      return this._key;
    }
    try { fs.chmodSync(this.keyPath, 0o600); } catch (e) {}
    this._key = key;
    return this._key;
  }

  encrypt(plaintext) {
    const key = this._loadKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const data = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
    return {
      v: 1,
      alg: 'aes-256-gcm',
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      data: data.toString('base64')
    };
  }

  decrypt(blob) {
    if (!blob || blob.v !== 1 || blob.alg !== 'aes-256-gcm') throw new Error('Unsupported vault record.');
    const key = this._loadKey();
    const iv = Buffer.from(String(blob.iv || ''), 'base64');
    const tag = Buffer.from(String(blob.tag || ''), 'base64');
    const data = Buffer.from(String(blob.data || ''), 'base64');
    if (iv.length !== 12 || tag.length !== 16) throw new Error('Vault record is corrupted.');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  }

  _resolve(name) {
    if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,120}$/i.test(name)) {
      throw new Error('Invalid vault record name.');
    }
    const file = path.resolve(this.dir, name);
    if (!file.startsWith(this.dir + path.sep)) throw new Error('Invalid vault record name.');
    return file;
  }

  writeRecord(name, value) {
    const file = this._resolve(name);
    ensureDir(this.dir);
    const blob = this.encrypt(JSON.stringify(value));
    const tmp = file + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(blob), { mode: 0o600 });
    fs.renameSync(tmp, file);
    try { fs.chmodSync(file, 0o600); } catch (e) {}
    return file;
  }

  readRecord(name) {
    const file = this._resolve(name);
    let raw;
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
    let blob;
    try { blob = JSON.parse(raw); } catch (err) { throw new Error('Vault record is corrupted.'); }
    const text = this.decrypt(blob);
    try { return JSON.parse(text); } catch (err) { throw new Error('Vault record is corrupted.'); }
  }

  deleteRecord(name) {
    const file = this._resolve(name);
    try {
      fs.unlinkSync(file);
      return true;
    } catch (err) {
      if (err.code === 'ENOENT') return false;
      throw err;
    }
  }
}

module.exports = { SecureStore, KEY_FILE };
