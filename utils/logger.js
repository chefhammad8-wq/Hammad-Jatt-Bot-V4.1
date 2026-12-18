'use strict';

const fs = require('fs');
const path = require('path');
const { ensureDir } = require('./fsSafe');

const SENSITIVE_KEY_RE = /pass(word)?|cookie|token|secret|authorization|session/i;

function sanitizeValue(value, depth = 0, seen = new WeakSet()) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    if (/^data:/i.test(value)) return '[data-url omitted]';
    return value.length > 1000 ? value.slice(0, 1000) + '…[truncated]' : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'function') return '[function]';
  if (depth > 5) return '[depth-limit]';
  if (value instanceof Error) return { name: value.name, message: value.message, code: value.code };
  if (typeof value === 'object') {
    if (seen.has(value)) return '[circular]';
    seen.add(value);
    if (Array.isArray(value)) {
      return value.slice(0, 50).map(item => sanitizeValue(item, depth + 1, seen));
    }
    const out = {};
    const keys = Object.keys(value).slice(0, 60);
    for (const key of keys) {
      if (SENSITIVE_KEY_RE.test(key)) out[key] = '[REDACTED]';
      else out[key] = sanitizeValue(value[key], depth + 1, seen);
    }
    return out;
  }
  return String(value);
}

function createLogger(options = {}) {
  const logsDir = path.resolve(options.logsDir || path.join(process.cwd(), 'logs'));
  try { ensureDir(logsDir); } catch (e) {}

  function fileFor(date) {
    const day = (date instanceof Date ? date : new Date()).toISOString().slice(0, 10);
    return path.join(logsDir, 'app-' + day + '.log');
  }

  function write(level, scope, message, details) {
    try {
      const now = new Date();
      const record = {
        time: now.toISOString(),
        level: String(level || 'info').toUpperCase(),
        scope: String(scope || 'app'),
        message: String(message || '')
      };
      if (details !== undefined) record.details = sanitizeValue(details);
      fs.appendFileSync(fileFor(now), JSON.stringify(record) + '\n', 'utf8');
    } catch (err) {
      try { process.stderr.write('Log write failed: ' + (err && err.message ? err.message : err) + '\n'); } catch (e) {}
    }
  }

  return {
    logsDir,
    fileFor,
    write,
    info(scope, message, details) { write('info', scope, message, details); },
    warn(scope, message, details) { write('warn', scope, message, details); },
    error(scope, message, details) { write('error', scope, message, details); }
  };
}

module.exports = { sanitizeValue, createLogger };
