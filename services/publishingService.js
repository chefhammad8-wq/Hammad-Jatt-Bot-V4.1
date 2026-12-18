'use strict';

const fs = require('fs');
const path = require('path');
const { appError, badRequest } = require('../utils/errors');
const { isPlainObject } = require('../utils/validation');

const DEFAULT_INTEGRATION = 'custom';
const REQUEST_TIMEOUT_MS = 20000;
const TASK_NAMES = ['Prepare Listing Drafts', 'Ultra Listing 100 Max'];
const SETUP_FILE_LABEL = 'auth/publishing.json inside the app data folder';

function sanitizeMessage(value, fallback) {
  let text = typeof value === 'string' ? value : '';
  text = text.replace(/\s+/g, ' ').trim();
  text = text.replace(/\b(access[ _-]?token|token|client[ _-]?secret|secret|authorization|password|x-publishing-token)=([^&\s]+)/gi, '$1=[redacted]');
  if (!text) return fallback || 'Publishing failed.';
  return text.length > 300 ? text.slice(0, 297) + '...' : text;
}

function cleanText(value, max) {
  if (value === undefined || value === null) return '';
  const text = String(value).trim();
  return text.length > max ? text.slice(0, max) : text;
}

class PublishingService {
  constructor(options = {}) {
    if (!options.dataDir) throw new Error('PublishingService requires dataDir.');
    this.dataDir = path.resolve(options.dataDir);
    this.logger = options.logger || null;
    this.reports = options.reports || null;
    this.auth = options.auth || null;
    this.configFile = options.configFile ? path.resolve(options.configFile) : '';
    this.env = options.env || process.env;
    this.fetchImpl = typeof options.fetchImpl === 'function' ? options.fetchImpl : (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
  }

  _defaultConfigFile() {
    return path.join(this.dataDir, 'auth', 'publishing.json');
  }

  _loadConfig() {
    const out = { configured: false, endpoint: '', integration: DEFAULT_INTEGRATION, token: '', issues: [], source: 'none' };
    const file = this.configFile || this._defaultConfigFile();
    let fileData = null;
    try {
      const raw = fs.readFileSync(file, 'utf8');
      const parsed = JSON.parse(raw);
      if (isPlainObject(parsed)) fileData = parsed;
      else out.issues.push('Publishing config file must contain a JSON object.');
    } catch (err) {
      if (err && err.code !== 'ENOENT') out.issues.push('Publishing config file could not be read: ' + sanitizeMessage(err && err.message, 'read error'));
    }
    const envEndpoint = cleanText(this.env.HJBOT_PUBLISHING_URL || '', 500);
    const envToken = cleanText(this.env.HJBOT_PUBLISHING_TOKEN || '', 2000);
    const envIntegration = cleanText(this.env.HJBOT_PUBLISHING_INTEGRATION || '', 60);
    const fileEndpoint = fileData ? cleanText(fileData.endpoint || fileData.url || '', 500) : '';
    const fileToken = fileData ? cleanText(fileData.token || '', 2000) : '';
    const fileIntegration = fileData ? cleanText(fileData.integration || fileData.name || '', 60) : '';

    const endpoint = envEndpoint || fileEndpoint;
    const token = envToken || fileToken;
    const integration = envIntegration || fileIntegration || DEFAULT_INTEGRATION;
    if (envEndpoint || envToken) out.source = 'environment variables';
    else if (fileData) out.source = 'auth/publishing.json inside the app data folder';

    if (endpoint) {
      try {
        const url = new URL(endpoint);
        if (url.protocol !== 'https:' && url.protocol !== 'http:') out.issues.push('Publishing endpoint must be an http(s) URL.');
        else {
          out.endpoint = url.toString();
          out.configured = true;
        }
      } catch (err) {
        out.issues.push('Publishing endpoint is not a valid URL.');
      }
    }
    out.integration = integration;
    out.token = token;
    return out;
  }

  _record(level, action, accountId, message, details) {
    if (!this.reports || typeof this.reports.record !== 'function') return null;
    try {
      return this.reports.record({
        level,
        category: 'publishing',
        action,
        entityType: 'account',
        entityId: accountId || null,
        message,
        details: details || null
      });
    } catch (err) {
      return null;
    }
  }

  status() {
    const cfg = this._loadConfig();
    let authenticatedAccounts = 0;
    try {
      const authStatus = this.auth && typeof this.auth.status === 'function' ? this.auth.status() : null;
      if (authStatus && Array.isArray(authStatus.accounts)) {
        authenticatedAccounts = authStatus.accounts.filter(a => a && a.status === 'Authenticated').length;
      }
    } catch (err) {
      authenticatedAccounts = 0;
    }
    return {
      configured: cfg.configured,
      integration: cfg.integration,
      endpoint: cfg.endpoint,
      tokenConfigured: !!cfg.token,
      configSource: cfg.source,
      issues: cfg.issues,
      setupFile: SETUP_FILE_LABEL,
      authenticatedAccounts
    };
  }

  async publish(payload) {
    if (!isPlainObject(payload)) throw badRequest('Request payload must be an object.', 'VALIDATION_ERROR');
    const task = typeof payload.task === 'string' && TASK_NAMES.includes(payload.task) ? payload.task : '';
    if (!task) throw badRequest('A supported listing task is required.', 'VALIDATION_ERROR', { field: 'task' });
    if (!isPlainObject(payload.listing)) throw badRequest('A listing draft is required.', 'VALIDATION_ERROR', { field: 'listing' });
    const accountId = typeof payload.accountId === 'string' ? payload.accountId.trim() : '';
    if (!accountId) throw badRequest('An authorized account connection is required.', 'VALIDATION_ERROR', { field: 'accountId' });

    const cfg = this._loadConfig();
    if (!cfg.configured) {
      throw appError(409, 'PUBLISHING_NOT_CONFIGURED', 'No authorized publishing integration is configured on this PC. Add an endpoint to auth/publishing.json inside the app data folder (or set HJBOT_PUBLISHING_URL and HJBOT_PUBLISHING_TOKEN) and restart the application.');
    }
    if (!this.fetchImpl) throw appError(503, 'PUBLISHING_UNAVAILABLE', 'The publishing integration cannot be called from this runtime.');

    const conn = this.auth && typeof this.auth.getAuthorizedConnection === 'function' ? this.auth.getAuthorizedConnection(accountId) : null;
    if (!conn) {
      throw appError(409, 'PUBLISHING_NOT_AUTHORIZED', 'Account ' + accountId + ' is not connected through official sign-in. Use Cookies Management, Authentication Account tab, Official Login first.');
    }
    if (conn.expiresAt) {
      const expiry = Date.parse(conn.expiresAt);
      if (Number.isFinite(expiry) && expiry <= Date.now()) {
        throw appError(409, 'PUBLISHING_TOKEN_EXPIRED', 'The official sign-in for account ' + accountId + ' has expired. Reconnect it with Official Login.');
      }
    }

    const src = payload.listing;
    const title = cleanText(src.title, 300);
    if (!title) throw badRequest('Listing title is required.', 'VALIDATION_ERROR', { field: 'listing.title' });
    const images = Array.isArray(src.images)
      ? src.images.filter(img => typeof img === 'string' && img.trim()).slice(0, 10).map(img => cleanText(img, 2800000))
      : [];
    const listing = {
      index: Number.isFinite(Number(src.index)) ? Math.max(0, Math.round(Number(src.index))) : 0,
      title,
      description: cleanText(src.description, 4000),
      price: cleanText(src.price, 40),
      category: cleanText(src.category, 80),
      condition: cleanText(src.condition, 40),
      location: cleanText(src.location, 200),
      tags: cleanText(src.tags, 300),
      images
    };

    const headers = {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      'Authorization': 'Bearer ' + conn.accessToken
    };
    if (cfg.token) headers['X-Publishing-Token'] = cfg.token;
    const body = JSON.stringify({
      integration: cfg.integration,
      task,
      account: {
        accountId: conn.accountId,
        provider: conn.provider,
        providerUserId: conn.providerUserId,
        name: conn.name,
        username: conn.username
      },
      listing
    });

    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => { try { controller.abort(); } catch (e) {} }, REQUEST_TIMEOUT_MS) : null;
    if (timer && typeof timer.unref === 'function') timer.unref();
    const startedAt = Date.now();
    let res;
    try {
      res = await this.fetchImpl(cfg.endpoint, { method: 'POST', headers, body, signal: controller ? controller.signal : undefined });
    } catch (err) {
      if (timer) clearTimeout(timer);
      const reason = err && err.name === 'AbortError' ? 'request timed out' : sanitizeMessage(err && err.message, 'network error');
      this._record('error', 'publish_failed', accountId,
        'Publishing integration "' + cfg.integration + '" could not be reached for listing "' + listing.title + '": ' + reason + '.',
        { task, integration: cfg.integration, listingIndex: listing.index, reason });
      throw appError(502, 'PUBLISHING_UNREACHABLE', 'Publishing integration "' + cfg.integration + '" could not be reached (' + reason + '). Nothing was published for this listing.');
    }
    if (timer) clearTimeout(timer);

    let data = null;
    try { data = await res.json(); } catch (err) { data = null; }
    if (!res.ok) {
      let detail = '';
      if (data) {
        if (data.error && typeof data.error === 'object' && data.error.message) detail = String(data.error.message);
        else if (typeof data.error === 'string') detail = data.error;
        else if (typeof data.message === 'string') detail = data.message;
      }
      detail = sanitizeMessage(detail, 'HTTP ' + res.status);
      this._record('error', 'publish_failed', accountId,
        'Publishing integration "' + cfg.integration + '" rejected listing "' + listing.title + '" (HTTP ' + res.status + '): ' + detail + '.',
        { task, integration: cfg.integration, listingIndex: listing.index, httpStatus: res.status });
      throw appError(502, 'PUBLISH_FAILED', 'Publishing integration "' + cfg.integration + '" rejected the listing (HTTP ' + res.status + '): ' + detail + '.');
    }

    const rawRemoteId = data && (data.id || data.listingId || data.postId) ? String(data.id || data.listingId || data.postId) : '';
    const remoteId = rawRemoteId ? rawRemoteId.slice(0, 120) : null;
    this._record('info', 'publish_listing', accountId,
      'Published listing "' + listing.title + '" through publishing integration "' + cfg.integration + '".' + (remoteId ? ' Remote ID: ' + remoteId + '.' : ''),
      { task, integration: cfg.integration, listingIndex: listing.index, remoteId });
    return {
      published: true,
      integration: cfg.integration,
      task,
      listing: { index: listing.index, title: listing.title },
      remoteId,
      durationMs: Date.now() - startedAt
    };
  }
}

module.exports = { PublishingService, TASK_NAMES, DEFAULT_INTEGRATION };
