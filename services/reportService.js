'use strict';

const crypto = require('crypto');
const { badRequest, notFound } = require('../utils/errors');
const { isPlainObject, cleanText, parseInteger, parseBoolean, parseEnum, parseLimitOffset, parseDateBound } = require('../utils/validation');
const { sanitizeValue } = require('../utils/logger');
const { buildCsv } = require('../utils/csv');
const { atomicWriteFile } = require('../utils/fsSafe');

const ACTIVITY_CATEGORIES = ['app', 'chrome_profile', 'service', 'database', 'settings', 'report', 'http', 'ipc', 'backend', 'error', 'auth'];
const ACTIVITY_LEVELS = ['info', 'warn', 'error'];
const LAUNCH_STATUSES = ['Launched', 'Failed'];
const LAUNCH_MODES = ['single', 'fast', 'slow'];
const PROFILE_KINDS = ['personal', 'app'];
const EXPORT_TYPES = ['activity', 'profile_launches', 'service_operations', 'errors'];

function safeDetails(details) {
  if (details === null || details === undefined) return null;
  const clean = sanitizeValue(details);
  try {
    const json = JSON.stringify(clean);
    if (json.length > 8000) return { truncated: true, preview: json.slice(0, 7800) };
    return clean;
  } catch (err) {
    return { note: 'details could not be serialised' };
  }
}

function normalizeExportType(type) {
  if (typeof type !== 'string') throw badRequest('Report type is required.', 'VALIDATION_ERROR', { field: 'type' });
  const normalized = type.trim().toLowerCase().replace(/-/g, '_');
  if (!EXPORT_TYPES.includes(normalized)) {
    throw badRequest('Report type must be one of: ' + EXPORT_TYPES.join(', ') + '.', 'VALIDATION_ERROR', { field: 'type' });
  }
  return normalized;
}

class ReportService {
  constructor(options) {
    this.dbManager = options.dbManager;
    this.repos = options.repos;
    this.logger = options.logger;
    this.settings = options.settings || null;
  }

  record(entry) {
    let category = 'app';
    let action = 'event';
    let level = 'info';
    let message = '';
    try {
      category = cleanText(entry.category || 'app', { field: 'category', max: 32, required: true });
      if (!/^[a-z][a-z0-9_]{1,31}$/.test(category)) category = 'app';
      action = cleanText(entry.action || 'event', { field: 'action', max: 80, required: true });
      if (!/^[a-z][a-z0-9_]{1,79}$/.test(action)) action = 'event';
      level = ACTIVITY_LEVELS.includes(entry.level) ? entry.level : 'info';
      message = cleanText(entry.message || '', { field: 'message', max: 1000, required: true });
      const entityType = entry.entityType ? cleanText(entry.entityType, { field: 'entityType', max: 40 }) : null;
      const entityId = entry.entityId ? cleanText(entry.entityId, { field: 'entityId', max: 120 }) : null;
      const details = safeDetails(entry.details);
      let durationMs = null;
      if (entry.durationMs !== undefined && entry.durationMs !== null) {
        durationMs = Math.max(0, Math.round(Number(entry.durationMs) || 0));
      }
      const createdAt = new Date().toISOString();
      const id = this.repos.logs.insertActivity({
        createdAt, level, category, action, entityType, entityId, message, details, durationMs
      });
      if (this.logger) {
        const logFn = level === 'error' ? 'error' : level === 'warn' ? 'warn' : 'info';
        this.logger[logFn]('activity', '[' + category + '] ' + action + ': ' + message, details || undefined);
      }
      return id;
    } catch (err) {
      if (this.logger) this.logger.error('activity', 'Could not write activity log.', { error: err.message, category, action, message });
      return null;
    }
  }

  recordLaunch(entry) {
    try {
      const createdAt = new Date().toISOString();
      const data = {
        createdAt,
        profileId: cleanText(entry.profileId, { field: 'profileId', max: 120, required: true }),
        profileName: entry.profileName ? cleanText(entry.profileName, { field: 'profileName', max: 120 }) : '',
        kind: entry.kind || null,
        mode: entry.mode || 'single',
        status: entry.status === 'Failed' ? 'Failed' : 'Launched',
        error: entry.error ? cleanText(entry.error, { field: 'error', max: 600 }) : null,
        pid: entry.pid === undefined || entry.pid === null ? null : Number(entry.pid) || null,
        delayMs: Math.max(0, Math.round(Number(entry.delayMs) || 0)),
        durationMs: entry.durationMs === undefined || entry.durationMs === null ? null : Math.max(0, Math.round(Number(entry.durationMs) || 0))
      };
      const id = this.repos.logs.insertLaunchLog(data);
      if (this.logger) {
        this.logger[data.status === 'Failed' ? 'warn' : 'info']('chrome', 'Profile launch ' + data.status + ': ' + data.profileName + ' (' + data.profileId + ')', {
          mode: data.mode, pid: data.pid, delayMs: data.delayMs, error: data.error
        });
      }
      return id;
    } catch (err) {
      if (this.logger) this.logger.error('chrome', 'Could not write profile launch log.', { error: err.message });
      return null;
    }
  }

  recordError(entry) {
    let id = null;
    try {
      const source = cleanText(entry.source || 'backend', { field: 'source', max: 80, required: true });
      const action = entry.action ? cleanText(entry.action, { field: 'action', max: 80 }) : null;
      const entityType = entry.entityType ? cleanText(entry.entityType, { field: 'entityType', max: 40 }) : null;
      const entityId = entry.entityId ? cleanText(entry.entityId, { field: 'entityId', max: 120 }) : null;
      const message = cleanText(entry.message || 'Unknown error', { field: 'message', max: 1000, required: true });
      const rawStack = entry.stack === undefined || entry.stack === null ? null : String(entry.stack);
      const stack = rawStack ? rawStack.slice(0, 8000) : null;
      const details = safeDetails(entry.details);
      const createdAt = new Date().toISOString();
      id = this.repos.errors.insertError({ createdAt, source, action, entityType, entityId, message, stack, details });
      try {
        this.repos.logs.insertActivity({
          createdAt, level: 'error', category: 'error', action: action || 'error_report',
          entityType, entityId, message: '[' + source + '] ' + message, details, durationMs: null
        });
      } catch (e) {}
      if (this.logger) this.logger.error(source, message, { action, entityType, entityId, details, stack: stack || undefined });
    } catch (err) {
      if (this.logger) this.logger.error('reports', 'Could not record error report.', { error: err.message, original: entry && entry.message });
    }
    return id;
  }

  _filtersActivity(payload, exportLimit) {
    const source = isPlainObject(payload) ? payload : {};
    const filters = {};
    if (source.category !== undefined && source.category !== null && source.category !== '') {
      filters.category = cleanText(source.category, { field: 'category', max: 32 });
    }
    if (source.level !== undefined && source.level !== null && source.level !== '') {
      filters.level = parseEnum(source.level, ACTIVITY_LEVELS, { field: 'level', required: true });
    }
    if (source.action !== undefined && source.action !== null && source.action !== '') {
      filters.action = cleanText(source.action, { field: 'action', max: 80 });
    }
    if (source.entityId !== undefined && source.entityId !== null && source.entityId !== '') {
      filters.entityId = cleanText(source.entityId, { field: 'entityId', max: 120 });
    }
    const searchRaw = source.search !== undefined ? source.search : source.q;
    if (searchRaw !== undefined && searchRaw !== null && searchRaw !== '') {
      filters.search = cleanText(searchRaw, { field: 'search', max: 100 });
    }
    filters.from = parseDateBound(source.from, { field: 'from', endOfDay: false });
    filters.to = parseDateBound(source.to, { field: 'to', endOfDay: true });
    const paging = parseLimitOffset(source, { defaultLimit: exportLimit ? this._maxRows() : 100, maxLimit: exportLimit ? 5000 : 1000 });
    filters.limit = paging.limit;
    filters.offset = paging.offset;
    return filters;
  }

  _filtersLaunch(payload, exportLimit) {
    const source = isPlainObject(payload) ? payload : {};
    const filters = {};
    if (source.profileId !== undefined && source.profileId !== null && source.profileId !== '') {
      filters.profileId = cleanText(source.profileId, { field: 'profileId', max: 120 });
    }
    if (source.kind !== undefined && source.kind !== null && source.kind !== '') {
      filters.kind = parseEnum(source.kind, PROFILE_KINDS, { field: 'kind', required: true });
    }
    if (source.mode !== undefined && source.mode !== null && source.mode !== '') {
      filters.mode = parseEnum(source.mode, LAUNCH_MODES, { field: 'mode', required: true });
    }
    if (source.status !== undefined && source.status !== null && source.status !== '') {
      filters.status = parseEnum(source.status, LAUNCH_STATUSES, { field: 'status', required: true });
    }
    const searchRaw = source.search !== undefined ? source.search : source.q;
    if (searchRaw !== undefined && searchRaw !== null && searchRaw !== '') {
      filters.search = cleanText(searchRaw, { field: 'search', max: 100 });
    }
    filters.from = parseDateBound(source.from, { field: 'from', endOfDay: false });
    filters.to = parseDateBound(source.to, { field: 'to', endOfDay: true });
    const paging = parseLimitOffset(source, { defaultLimit: exportLimit ? this._maxRows() : 100, maxLimit: exportLimit ? 5000 : 1000 });
    filters.limit = paging.limit;
    filters.offset = paging.offset;
    return filters;
  }

  _filtersErrors(payload, exportLimit) {
    const source = isPlainObject(payload) ? payload : {};
    const filters = {};
    if (source.source !== undefined && source.source !== null && source.source !== '') {
      filters.source = cleanText(source.source, { field: 'source', max: 80 });
    }
    if (source.resolved !== undefined && source.resolved !== null && source.resolved !== '') {
      filters.resolved = parseBoolean(source.resolved, { field: 'resolved' });
    } else {
      filters.resolved = null;
    }
    const searchRaw = source.search !== undefined ? source.search : source.q;
    if (searchRaw !== undefined && searchRaw !== null && searchRaw !== '') {
      filters.search = cleanText(searchRaw, { field: 'search', max: 100 });
    }
    filters.from = parseDateBound(source.from, { field: 'from', endOfDay: false });
    filters.to = parseDateBound(source.to, { field: 'to', endOfDay: true });
    const paging = parseLimitOffset(source, { defaultLimit: exportLimit ? this._maxRows() : 100, maxLimit: exportLimit ? 5000 : 1000 });
    filters.limit = paging.limit;
    filters.offset = paging.offset;
    return filters;
  }

  _maxRows() {
    try {
      const value = this.settings ? this.settings.get('reports.maxRows') : 1000;
      return Math.min(5000, Math.max(10, Number(value) || 1000));
    } catch (err) {
      return 1000;
    }
  }

  listActivity(payload) {
    return this.repos.logs.listActivity(this._filtersActivity(payload, false));
  }

  listLaunchLogs(payload) {
    return this.repos.logs.listLaunchLogs(this._filtersLaunch(payload, false));
  }

  listErrors(payload) {
    return this.repos.errors.listErrors(this._filtersErrors(payload, false));
  }

  resolveError(payload) {
    const source = isPlainObject(payload) ? payload : {};
    const id = parseInteger(source.id, { field: 'id', min: 1, max: Number.MAX_SAFE_INTEGER });
    let resolved = true;
    if (source.resolved !== undefined && source.resolved !== null && source.resolved !== '') {
      resolved = parseBoolean(source.resolved, { field: 'resolved' });
    }
    const existing = this.repos.errors.getError(id);
    if (!existing) throw notFound('Error report not found.');
    const updated = this.repos.errors.resolveError(id, resolved, new Date().toISOString());
    this.record({
      category: 'report', action: resolved ? 'resolve_error' : 'reopen_error', entityType: 'error_report', entityId: String(id),
      message: (resolved ? 'Resolved' : 'Reopened') + ' error report #' + id + '.'
    });
    return { error: updated };
  }

  _csvColumns(type) {
    if (type === 'activity' || type === 'service_operations') {
      return [
        { label: 'ID', key: 'id' },
        { label: 'Timestamp', key: 'createdAt' },
        { label: 'Level', key: 'level' },
        { label: 'Category', key: 'category' },
        { label: 'Action', key: 'action' },
        { label: 'Entity Type', key: 'entityType' },
        { label: 'Entity ID', key: 'entityId' },
        { label: 'Message', key: 'message' },
        { label: 'Duration (ms)', key: 'durationMs' },
        { label: 'Details', get: row => row.details === null || row.details === undefined ? '' : JSON.stringify(row.details) }
      ];
    }
    if (type === 'profile_launches') {
      return [
        { label: 'ID', key: 'id' },
        { label: 'Timestamp', key: 'createdAt' },
        { label: 'Profile ID', key: 'profileId' },
        { label: 'Profile Name', key: 'profileName' },
        { label: 'Kind', key: 'kind' },
        { label: 'Mode', key: 'mode' },
        { label: 'Status', key: 'status' },
        { label: 'PID', key: 'pid' },
        { label: 'Delay (ms)', key: 'delayMs' },
        { label: 'Duration (ms)', key: 'durationMs' },
        { label: 'Error', key: 'error' }
      ];
    }
    return [
      { label: 'ID', key: 'id' },
      { label: 'Timestamp', key: 'createdAt' },
      { label: 'Source', key: 'source' },
      { label: 'Action', key: 'action' },
      { label: 'Entity Type', key: 'entityType' },
      { label: 'Entity ID', key: 'entityId' },
      { label: 'Message', key: 'message' },
      { label: 'Stack', key: 'stack' },
      { label: 'Resolved', get: row => row.resolved ? 'Yes' : 'No' },
      { label: 'Resolved At', key: 'resolvedAt' },
      { label: 'Details', get: row => row.details === null || row.details === undefined ? '' : JSON.stringify(row.details) }
    ];
  }

  buildCsv(payload) {
    const source = isPlainObject(payload) ? payload : {};
    const type = normalizeExportType(source.type);
    let result;
    if (type === 'activity') {
      result = this.repos.logs.listActivity(this._filtersActivity(source, true));
    } else if (type === 'service_operations') {
      const filters = this._filtersActivity(source, true);
      filters.category = 'service';
      result = this.repos.logs.listActivity(filters);
    } else if (type === 'profile_launches') {
      result = this.repos.logs.listLaunchLogs(this._filtersLaunch(source, true));
    } else {
      result = this.repos.errors.listErrors(this._filtersErrors(source, true));
    }
    const columns = this._csvColumns(type);
    const csv = buildCsv(columns, result.items);
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z').replace('T', '-').replace('Z', '');
    const fileName = 'hjbot-' + type + '-' + stamp + '-' + crypto.randomBytes(2).toString('hex') + '.csv';
    return { type, fileName, rowCount: result.items.length, totalMatches: result.total, csv };
  }

  exportCsv(payload) {
    const built = this.buildCsv(payload);
    if (!/^hjbot-[a-z_]+-[0-9A-Za-z-]+\.csv$/.test(built.fileName)) throw badRequest('Invalid export file name.');
    const target = require('path').join(this.dbManager.exportsDir, built.fileName);
    atomicWriteFile(target, built.csv, 'utf8');
    const stat = require('fs').statSync(target);
    const meta = {
      type: built.type,
      fileName: built.fileName,
      relativePath: 'exports/' + built.fileName,
      rowCount: built.rowCount,
      totalMatches: built.totalMatches,
      sizeBytes: stat.size,
      createdAt: new Date().toISOString()
    };
    this.record({
      category: 'report', action: 'export_csv', entityType: 'report', entityId: built.fileName,
      message: 'Exported ' + built.type + ' report to CSV (' + built.rowCount + ' rows).',
      details: { type: built.type, fileName: built.fileName, rowCount: built.rowCount }
    });
    return meta;
  }
}

module.exports = { ReportService, EXPORT_TYPES, ACTIVITY_CATEGORIES };
