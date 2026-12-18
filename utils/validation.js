'use strict';

const { badRequest } = require('./errors');

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cleanText(value, options = {}) {
  const field = options.field || 'value';
  const max = options.max || 200;
  const min = options.min || 0;
  const multiline = !!options.multiline;
  const required = !!options.required;
  let s;
  if (value === undefined || value === null) s = '';
  else if (typeof value === 'number' && Number.isFinite(value)) s = String(value);
  else if (typeof value === 'string') s = value;
  else throw badRequest(field + ' must be text.', 'VALIDATION_ERROR', { field });
  s = s.replace(/\u0000/g, '');
  if (multiline) {
    s = s.replace(/\r\n?/g, '\n').replace(/[\u0001-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  } else {
    s = s.replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim();
  }
  if (s.length > max) {
    throw badRequest(field + ' must be ' + max + ' characters or fewer.', 'VALIDATION_ERROR', { field });
  }
  const effectiveMin = required ? Math.max(1, min) : min;
  if (s.length < effectiveMin) {
    throw badRequest(required ? field + ' is required.' : field + ' must be at least ' + effectiveMin + ' characters.', 'VALIDATION_ERROR', { field });
  }
  return s;
}

function parseInteger(value, options = {}) {
  const field = options.field || 'value';
  const min = options.min === undefined ? -Number.MAX_SAFE_INTEGER : options.min;
  const max = options.max === undefined ? Number.MAX_SAFE_INTEGER : options.max;
  let n;
  if (typeof value === 'number') {
    n = value;
  } else if (typeof value === 'string' && /^[+-]?\d+$/.test(value.trim())) {
    n = Number(value.trim());
  } else {
    throw badRequest(field + ' must be a whole number.', 'VALIDATION_ERROR', { field });
  }
  if (!Number.isSafeInteger(n) || n < min || n > max) {
    throw badRequest(field + ' must be a whole number between ' + min + ' and ' + max + '.', 'VALIDATION_ERROR', { field });
  }
  return n;
}

function parseBoolean(value, options = {}) {
  const field = options.field || 'value';
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const s = value.trim().toLowerCase();
    if (s === 'true' || s === '1') return true;
    if (s === 'false' || s === '0') return false;
  }
  if (value === 1) return true;
  if (value === 0) return false;
  throw badRequest(field + ' must be true or false.', 'VALIDATION_ERROR', { field });
}

function parseEnum(value, allowed, options = {}) {
  const field = options.field || 'value';
  const required = !!options.required;
  if (value === undefined || value === null || value === '') {
    if (required) throw badRequest(field + ' is required.', 'VALIDATION_ERROR', { field });
    return null;
  }
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw badRequest(field + ' must be one of: ' + allowed.join(', ') + '.', 'VALIDATION_ERROR', { field });
  }
  return value;
}

function validateIdValue(value, options = {}) {
  const field = options.field || 'id';
  const pattern = options.pattern || /^[A-Za-z0-9][A-Za-z0-9_-]{1,79}$/;
  if (typeof value !== 'string' || !pattern.test(value)) {
    throw badRequest('Invalid ' + field + '.', 'VALIDATION_ERROR', { field });
  }
  return value;
}

function parseIdList(value, options = {}) {
  const field = options.field || 'ids';
  const max = options.max || 500;
  const pattern = options.pattern || /^[A-Za-z0-9][A-Za-z0-9_-]{1,79}$/;
  if (!Array.isArray(value) || !value.length) {
    throw badRequest('Select at least one item.', 'VALIDATION_ERROR', { field });
  }
  if (value.length > max) throw badRequest('Too many items in one request (maximum ' + max + ').', 'VALIDATION_ERROR', { field });
  const seen = new Set();
  const out = [];
  for (const item of value) {
    if (typeof item !== 'string' || !pattern.test(item)) {
      throw badRequest('Invalid ' + field + ' value.', 'VALIDATION_ERROR', { field });
    }
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

function parseLimitOffset(payload, options = {}) {
  const defaultLimit = options.defaultLimit || 100;
  const maxLimit = options.maxLimit || 1000;
  const source = isPlainObject(payload) ? payload : {};
  const limit = source.limit === undefined || source.limit === '' || source.limit === null
    ? defaultLimit
    : parseInteger(source.limit, { field: 'limit', min: 1, max: maxLimit });
  const offset = source.offset === undefined || source.offset === '' || source.offset === null
    ? 0
    : parseInteger(source.offset, { field: 'offset', min: 0, max: 100000000 });
  return { limit, offset };
}

function parseDateBound(value, options = {}) {
  const field = options.field || 'date';
  const endOfDay = !!options.endOfDay;
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw badRequest(field + ' must be an ISO date or date-time string.', 'VALIDATION_ERROR', { field });
  const s = value.trim();
  let d;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    d = new Date(s + (endOfDay ? 'T23:59:59.999Z' : 'T00:00:00.000Z'));
  } else {
    d = new Date(s);
  }
  if (Number.isNaN(d.getTime())) throw badRequest(field + ' must be a valid ISO date or date-time string.', 'VALIDATION_ERROR', { field });
  return d.toISOString();
}

module.exports = {
  isPlainObject,
  cleanText,
  parseInteger,
  parseBoolean,
  parseEnum,
  validateIdValue,
  parseIdList,
  parseLimitOffset,
  parseDateBound
};
