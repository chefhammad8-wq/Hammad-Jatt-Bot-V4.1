'use strict';

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { appError, badRequest, notFound } = require('../utils/errors');
const { isPlainObject } = require('../utils/validation');
const { SecureStore } = require('../utils/secureStore');

const PROVIDER = 'facebook';
const OAUTH_SCOPES = ['public_profile'];
const DEFAULT_REDIRECT_URI = 'http://localhost:7788/auth/facebook/callback';
const DEFAULT_GRAPH_VERSION = 'v23.0';
const SESSION_TTL_MS = 10 * 60 * 1000;
const SWEEP_INTERVAL_MS = 30 * 1000;
const ACCOUNT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MISSING_LABELS = { appId: 'App ID', appSecret: 'App Secret', redirectUri: 'Redirect URI', graphVersion: 'Graph API version' };

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function sendAuthPage(res, status, ok, title, message) {
  const color = ok ? '#00ef62' : '#ff5a7a';
  const html = '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>' + escapeHtml(title) + '</title>' +
    '<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#020b1a;color:#dff6ff;font:15px/1.6 "Segoe UI",Arial,sans-serif;padding:24px}' +
    '.card{max-width:560px;background:#06172b;border:1px solid #087fb7;border-radius:14px;padding:26px;box-shadow:0 24px 70px #0009}' +
    'h1{font-size:20px;margin:0 0 10px;color:' + color + '}p{color:#a9cfe2;margin:0}small{display:block;margin-top:14px;color:#6f9ab3}</style></head><body>' +
    '<div class="card"><h1>' + escapeHtml(title) + '</h1><p>' + escapeHtml(message) + '</p>' +
    '<small>Hammad Jatt Bot V4.1 — official Facebook Login. This app never asks for your Facebook password, cookies or session tokens.</small></div></body></html>';
  const headers = {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer'
  };
  try {
    res.writeHead(status, headers);
    res.end(html);
  } catch (err) {}
}

function sanitizeMessage(value, fallback) {
  let text = typeof value === 'string' ? value : '';
  text = text.replace(/\s+/g, ' ').trim();
  text = text.replace(/\b(access[ _-]?token|token|client[ _-]?secret|secret|appsecret_proof|code|state)=([^&\s]+)/gi, '$1=[redacted]');
  if (!text) return fallback || 'Official sign-in failed.';
  return text.length > 300 ? text.slice(0, 297) + '...' : text;
}

function providerErrorText(data, fallback) {
  if (data && data.error && typeof data.error.message === 'string') return sanitizeMessage(data.error.message, fallback);
  return fallback;
}

async function readJsonSafe(res) {
  try { return await res.json(); } catch (err) { return null; }
}

function cleanOptionalText(value, label, max) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string') throw badRequest(label + ' must be text.', 'VALIDATION_ERROR');
  const text = value.trim();
  if (/[=;]/.test(text)) throw badRequest(label + ' must not contain credential-like data.', 'VALIDATION_ERROR');
  if (text.length > max) throw badRequest(label + ' must be ' + max + ' characters or fewer.', 'VALIDATION_ERROR');
  return text;
}

function pickString(source, keys) {
  for (const key of keys) {
    const value = source[key];
    if (value !== undefined && value !== null && String(value).trim()) return String(value).trim();
  }
  return '';
}

class OfficialAuthService {
  constructor(options = {}) {
    if (!options.dataDir) throw new Error('OfficialAuthService requires dataDir.');
    this.projectRoot = path.resolve(options.projectRoot || path.resolve(__dirname, '..'));
    this.dataDir = path.resolve(options.dataDir);
    this.authDir = path.join(this.dataDir, 'auth');
    this.logger = options.logger || null;
    this.reports = options.reports || null;
    this.openExternal = typeof options.openExternal === 'function' ? options.openExternal : null;
    this.configFile = options.configFile ? path.resolve(options.configFile) : '';
    this.env = options.env || process.env;
    this.fetchImpl = typeof options.fetchImpl === 'function' ? options.fetchImpl : (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
    this.vault = new SecureStore({ dir: path.join(this.authDir, 'vault') });
    this.sessions = new Map();
    this.states = new Map();
    this._cbServer = null;
    this._cbKey = '';
    this._cbPath = '';
    this._cbPort = 0;
    this._closed = false;
    this._timer = setInterval(() => {
      try { this._sweep(); this._maybeCloseCallbackServer(); } catch (e) {}
    }, SWEEP_INTERVAL_MS);
    if (typeof this._timer.unref === 'function') this._timer.unref();
  }

  /* ---------- configuration (server-side only; secrets never leave the backend) ---------- */

  _loadConfig() {
    const issues = [];
    let fileSource = null;
    let sourceLabel = '';
    const candidates = [];
    const explicit = this.configFile || this.env.HJBOT_AUTH_CONFIG || '';
    if (explicit) candidates.push({ file: path.resolve(explicit), label: path.basename(explicit) });
    candidates.push({ file: path.join(this.dataDir, 'auth', 'facebook.json'), label: 'auth/facebook.json' });
    candidates.push({ file: path.join(this.projectRoot, 'config.json'), label: 'config.json' });
    for (const candidate of candidates) {
      let raw;
      try {
        raw = fs.readFileSync(candidate.file, 'utf8');
      } catch (err) {
        if (err.code === 'ENOENT') continue;
        issues.push('Could not read ' + candidate.label + ': ' + (err.code || 'read error'));
        continue;
      }
      try {
        const parsed = JSON.parse(raw);
        const picked = parsed && typeof parsed === 'object' && parsed.facebook && typeof parsed.facebook === 'object' ? parsed.facebook : parsed;
        if (picked && typeof picked === 'object' && !Array.isArray(picked)) {
          fileSource = picked;
          sourceLabel = candidate.label;
          break;
        }
        issues.push(candidate.label + ' must contain a JSON object.');
      } catch (err) {
        issues.push(candidate.label + ' is not valid JSON.');
      }
    }
    const source = fileSource || {};
    const env = this.env;
    const appId = String(env.FACEBOOK_APP_ID || pickString(source, ['appId', 'app_id', 'appID'])).trim();
    const appSecret = String(env.FACEBOOK_APP_SECRET || pickString(source, ['appSecret', 'app_secret', 'secret'])).trim();
    const redirectUri = String(env.FACEBOOK_REDIRECT_URI || pickString(source, ['redirectUri', 'redirect_uri', 'redirectURL']) || DEFAULT_REDIRECT_URI).trim();
    const graphVersion = String(env.FACEBOOK_GRAPH_VERSION || pickString(source, ['graphVersion', 'graph_version', 'version']) || DEFAULT_GRAPH_VERSION).trim();
    if (env.FACEBOOK_APP_ID || env.FACEBOOK_APP_SECRET || env.FACEBOOK_REDIRECT_URI || env.FACEBOOK_GRAPH_VERSION) {
      sourceLabel = sourceLabel ? sourceLabel + ' + environment' : 'environment variables';
    }

    const missing = [];
    if (!/^\d{5,25}$/.test(appId)) missing.push('appId');
    if (appSecret.length < 8) missing.push('appSecret');
    let redirectUrl = null;
    try {
      redirectUrl = new URL(redirectUri);
      const proto = redirectUrl.protocol;
      const host = redirectUrl.hostname.toLowerCase();
      if (proto !== 'http:') {
        issues.push('Redirect URI must use http:// on localhost or 127.0.0.1 for the local sign-in callback.');
        missing.push('redirectUri');
      } else if (host !== 'localhost' && host !== '127.0.0.1') {
        issues.push('Redirect URI host must be localhost or 127.0.0.1 so the local sign-in callback can run.');
        missing.push('redirectUri');
      } else if (redirectUrl.username || redirectUrl.password) {
        issues.push('Redirect URI must not contain credentials.');
        missing.push('redirectUri');
      }
    } catch (err) {
      issues.push('Redirect URI is not a valid URL.');
      missing.push('redirectUri');
    }
    if (!/^v\d+\.\d+$/.test(graphVersion)) missing.push('graphVersion');

    return {
      configured: missing.length === 0 && !issues.length,
      missing,
      issues,
      appId,
      appSecret,
      redirectUri,
      redirectUrl,
      graphVersion,
      sourceLabel: sourceLabel || 'not configured'
    };
  }

  /* ---------- non-secret account metadata registry ---------- */

  _accountsFile() {
    return path.join(this.authDir, 'accounts.json');
  }

  _loadAccountsMap() {
    try {
      const raw = fs.readFileSync(this._accountsFile(), 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      const out = {};
      for (const [id, entry] of Object.entries(parsed)) {
        if (ACCOUNT_ID_RE.test(id) && entry && typeof entry === 'object') out[id] = entry;
      }
      return out;
    } catch (err) {
      return {};
    }
  }

  _saveAccountsMap(map) {
    fs.mkdirSync(this.authDir, { recursive: true });
    const file = this._accountsFile();
    const tmp = file + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(map, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }

  _tokenFileName(accountId) {
    return crypto.createHash('sha256').update(PROVIDER + ':' + accountId).digest('hex') + '.json';
  }

  /* ---------- session helpers ---------- */

  _publicSession(session) {
    const base = {
      sessionId: session.sessionId,
      provider: PROVIDER,
      accountId: session.accountId,
      status: session.status,
      createdAt: session.createdAt,
      expiresAt: new Date(session.expiresAt).toISOString()
    };
    if (session.status === 'completed' && session.result) {
      base.connectedAt = session.result.connectedAt;
      base.tokenExpiresAt = session.result.expiresAt || null;
      base.profile = { providerUserId: session.result.providerUserId, name: session.result.name };
    }
    if (session.status === 'failed' || session.status === 'cancelled') {
      base.error = session.error || (session.status === 'cancelled' ? 'Sign-in was cancelled.' : 'Official sign-in failed.');
    }
    return base;
  }

  _failSession(session, message, activityAction) {
    if (!session || session.status === 'completed' || session.status === 'failed' || session.status === 'cancelled') return;
    session.status = 'failed';
    session.error = sanitizeMessage(message, 'Official sign-in failed.');
    session.finishedAt = new Date().toISOString();
    if (this.states.get(session.state) === session) this.states.delete(session.state);
    if (activityAction && this.reports) {
      this._record('warn', activityAction, session.accountId, 'Official Facebook sign-in failed for account ' + session.accountId + ': ' + session.error);
    }
    this._scheduleIdleClose();
  }

  _scheduleIdleClose() {
    const timer = setTimeout(() => {
      try { this._maybeCloseCallbackServer(); } catch (e) {}
    }, 1200);
    if (typeof timer.unref === 'function') timer.unref();
  }

  _sweep() {
    const now = Date.now();
    for (const session of this.sessions.values()) {
      if ((session.status === 'pending' || session.status === 'exchanging') && session.expiresAt < now) {
        this._failSession(session, 'Sign-in request expired. Try again.', 'official_login_failed');
      }
    }
    for (const [state, session] of this.states.entries()) {
      if (!this.sessions.has(session.sessionId) || session.expiresAt < now) this.states.delete(state);
    }
    for (const [sessionId, session] of this.sessions.entries()) {
      if (session.finishedAt && Date.parse(session.finishedAt) + SESSION_TTL_MS < now) this.sessions.delete(sessionId);
    }
  }

  _record(level, action, accountId, message, details) {
    if (!this.reports) return;
    try {
      this.reports.record({
        level,
        category: 'auth',
        action,
        entityType: 'account',
        entityId: accountId,
        message,
        details: details || null
      });
    } catch (err) {}
  }

  /* ---------- local loopback callback listener ---------- */

  async _ensureCallbackServer(cfg) {
    const url = cfg.redirectUrl;
    const port = Number(url.port || 80);
    const pathname = url.pathname || '/';
    const key = url.protocol + '//' + url.host.toLowerCase() + pathname;
    if (this._cbServer && this._cbKey === key) return;
    await this._closeCallbackServer();
    for (const session of this.sessions.values()) {
      if (session.status === 'pending' || session.status === 'exchanging') {
        this._failSession(session, 'Sign-in was restarted. Try again.');
      }
    }
    const server = http.createServer((req, res) => {
      this._onCallbackRequest(req, res).catch(() => {
        sendAuthPage(res, 500, false, 'Sign-in failed', 'Unexpected error while handling the sign-in callback.');
      });
    });
    try {
      await new Promise((resolve, reject) => {
        const onError = err => {
          server.removeListener('listening', onListening);
          reject(err);
        };
        const onListening = () => {
          server.removeListener('error', onError);
          resolve();
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(port, '127.0.0.1');
      });
    } catch (err) {
      try { if (server.listening) server.close(); } catch (e) {}
      if (err && err.code === 'EADDRINUSE') {
        throw appError(409, 'AUTH_PORT_BUSY', 'The sign-in callback port ' + port + ' is already in use. Close the program using it or change the redirect URI configuration.');
      }
      if (err && (err.code === 'EACCES' || err.code === 'EPERM')) {
        throw appError(403, 'AUTH_PORT_DENIED', 'Windows denied access to the sign-in callback port ' + port + '. Choose a port above 1024 in the redirect URI configuration.');
      }
      throw appError(500, 'AUTH_CALLBACK_FAILED', 'Could not start the local sign-in callback listener: ' + (err && err.message ? err.message : 'unknown error'));
    }
    this._cbServer = server;
    this._cbKey = key;
    this._cbPath = pathname;
    this._cbPort = port;
  }

  _closeCallbackServer() {
    const server = this._cbServer;
    this._cbServer = null;
    this._cbKey = '';
    this._cbPath = '';
    this._cbPort = 0;
    if (!server) return Promise.resolve();
    return new Promise(resolve => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      const timer = setTimeout(finish, 1200);
      if (typeof timer.unref === 'function') timer.unref();
      try { if (typeof server.closeAllConnections === 'function') server.closeAllConnections(); } catch (e) {}
      try { server.close(() => { clearTimeout(timer); finish(); }); } catch (e) { clearTimeout(timer); finish(); }
    });
  }

  async _maybeCloseCallbackServer() {
    let pending = false;
    for (const session of this.sessions.values()) {
      if (session.status === 'pending' || session.status === 'exchanging') { pending = true; break; }
    }
    if (!pending) await this._closeCallbackServer();
  }

  async _onCallbackRequest(req, res) {
    let url;
    try { url = new URL(req.url, 'http://127.0.0.1'); } catch (err) {
      return sendAuthPage(res, 400, false, 'Invalid request', 'The sign-in callback address is not valid.');
    }
    if (req.method !== 'GET') {
      return sendAuthPage(res, 405, false, 'Method not allowed', 'The sign-in callback only accepts GET requests.');
    }
    if (url.pathname !== this._cbPath) {
      return sendAuthPage(res, 404, false, 'Not found', 'This local listener only handles the configured sign-in callback address.');
    }
    const state = url.searchParams.get('state') || '';
    const errorParam = url.searchParams.get('error');
    const code = url.searchParams.get('code') || '';
    const session = state ? this.states.get(state) : null;
    if (!session || !this.sessions.has(session.sessionId)) {
      return sendAuthPage(res, 400, false, 'Sign-in link is invalid or expired', 'Return to Hammad Jatt Bot and start official sign-in again.');
    }
    if (session.status !== 'pending' || Date.now() > session.expiresAt) {
      this._failSession(session, 'Sign-in request expired. Try again.', 'official_login_failed');
      this.states.delete(state);
      return sendAuthPage(res, 400, false, 'Sign-in link is invalid or expired', 'Return to Hammad Jatt Bot and start official sign-in again.');
    }
    this.states.delete(state);
    if (errorParam) {
      const reason = errorParam === 'access_denied'
        ? 'Sign-in was cancelled or denied.'
        : 'Facebook returned an authorization error (' + sanitizeMessage(errorParam, 'unknown') + ').';
      this._failSession(session, reason, 'official_login_denied');
      return sendAuthPage(res, 200, false, 'Sign-in was not completed', reason + ' You can close this window and return to Hammad Jutt Bot.');
    }
    if (!code || code.length > 4096) {
      this._failSession(session, 'The provider did not return a valid authorization code.', 'official_login_failed');
      return sendAuthPage(res, 400, false, 'Sign-in failed', 'The provider did not return a valid authorization code. Return to Hammad Jatt Bot and try again.');
    }
    session.status = 'exchanging';
    try {
      const cfg = this._loadConfig();
      if (!cfg.configured) throw new Error('Official Facebook sign-in is not configured.');
      const result = await this._exchangeCode(cfg, code, session.redirectUri);
      if (session.status !== 'exchanging') {
        return sendAuthPage(res, 200, false, 'Sign-in cancelled', 'This sign-in request was cancelled in Hammad Jutt Bot.');
      }
      this._storeConnection(session, result);
      return sendAuthPage(res, 200, true, 'Account connected', 'Official Facebook sign-in completed. You can close this window and return to Hammad Jutt Bot.');
    } catch (err) {
      const message = sanitizeMessage(err && err.message ? err.message : '', 'Official sign-in failed.');
      this._failSession(session, message, 'official_login_failed');
      return sendAuthPage(res, 200, false, 'Sign-in failed', message + ' Return to Hammad Jatt Bot and try again.');
    }
  }

  /* ---------- provider calls (server-side only) ---------- */

  async _exchangeCode(cfg, code, redirectUri) {
    const fetchFn = this.fetchImpl;
    if (typeof fetchFn !== 'function') throw new Error('This runtime cannot make network requests for official sign-in.');
    const base = 'https://graph.facebook.com/' + encodeURIComponent(cfg.graphVersion);
    const tokenUrl = base + '/oauth/access_token';
    const postForm = async (params, timeoutMs) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        return await fetchFn(tokenUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Accept': 'application/json' },
          body: params.toString(),
          signal: controller.signal
        });
      } finally {
        clearTimeout(timer);
      }
    };
    let tokenRes;
    try {
      tokenRes = await postForm(new URLSearchParams({
        client_id: cfg.appId,
        client_secret: cfg.appSecret,
        redirect_uri: redirectUri,
        code
      }), 20000);
    } catch (err) {
      throw new Error('Could not reach the Facebook login service. Check the internet connection and try again.');
    }
    const tokenData = await readJsonSafe(tokenRes);
    if (!tokenRes.ok || !tokenData || typeof tokenData.access_token !== 'string' || !tokenData.access_token) {
      throw new Error(providerErrorText(tokenData, 'Facebook rejected the authorization code.'));
    }
    let accessToken = tokenData.access_token;
    let expiresIn = Number(tokenData.expires_in) || null;
    let longLived = false;
    try {
      const longRes = await postForm(new URLSearchParams({
        grant_type: 'fb_exchange_token',
        client_id: cfg.appId,
        client_secret: cfg.appSecret,
        fb_exchange_token: accessToken
      }), 15000);
      const longData = await readJsonSafe(longRes);
      if (longRes.ok && longData && typeof longData.access_token === 'string' && longData.access_token) {
        accessToken = longData.access_token;
        expiresIn = Number(longData.expires_in) || expiresIn;
        longLived = true;
      }
    } catch (err) {
      /* keep the short-lived token when the upgrade call is unavailable */
    }
    const proof = crypto.createHmac('sha256', cfg.appSecret).update(accessToken).digest('hex');
    const meUrl = base + '/me?fields=' + encodeURIComponent('id,name') + '&appsecret_proof=' + encodeURIComponent(proof);
    let meRes;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20000);
      try {
        meRes = await fetchFn(meUrl, {
          method: 'GET',
          headers: { 'Authorization': 'Bearer ' + accessToken, 'Accept': 'application/json' },
          signal: controller.signal
        });
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      throw new Error('Could not load the Facebook profile for the signed-in account.');
    }
    const me = await readJsonSafe(meRes);
    if (!meRes.ok || !me || !me.id) {
      throw new Error(providerErrorText(me, 'Facebook did not return the signed-in profile.'));
    }
    const expiresAt = expiresIn ? new Date(Date.now() + expiresIn * 1000).toISOString() : null;
    const name = typeof me.name === 'string' && me.name.trim() ? me.name.trim().slice(0, 100) : 'Facebook User';
    return { accessToken, expiresAt, longLived, profile: { id: String(me.id), name } };
  }

  _storeConnection(session, result) {
    const now = new Date().toISOString();
    this.vault.writeRecord(this._tokenFileName(session.accountId), {
      provider: PROVIDER,
      accountId: session.accountId,
      accessToken: result.accessToken,
      tokenType: 'bearer',
      expiresAt: result.expiresAt || null,
      connectedAt: now
    });
    const accounts = this._loadAccountsMap();
    accounts[session.accountId] = {
      accountId: session.accountId,
      provider: PROVIDER,
      providerUserId: result.profile.id,
      name: result.profile.name,
      username: session.username || '',
      status: 'Authenticated',
      connectedAt: now,
      lastCheckedAt: now,
      tokenExpiresAt: result.expiresAt || null
    };
    this._saveAccountsMap(accounts);
    session.status = 'completed';
    session.completedAt = now;
    session.finishedAt = now;
    session.result = {
      accountId: session.accountId,
      provider: PROVIDER,
      providerUserId: result.profile.id,
      name: result.profile.name,
      connectedAt: now,
      expiresAt: result.expiresAt || null
    };
    this._record('info', 'official_login_completed', session.accountId,
      'Official Facebook sign-in completed for account ' + session.accountId + ' (' + result.profile.name + '). The access token was stored encrypted on this PC and is never shown in the dashboard.',
      { provider: PROVIDER, accountId: session.accountId, providerUserId: result.profile.id, tokenExpiresAt: result.expiresAt || null });
    this._scheduleIdleClose();
  }

  /* ---------- operations ---------- */

  status() {
    this._sweep();
    const cfg = this._loadConfig();
    let accounts = [];
    try { accounts = Object.values(this._loadAccountsMap()); } catch (err) { accounts = []; }
    return {
      provider: PROVIDER,
      configured: cfg.configured,
      missing: cfg.missing,
      issues: cfg.issues,
      configSource: cfg.sourceLabel,
      redirectUri: cfg.redirectUri,
      graphVersion: cfg.graphVersion,
      scopes: OAUTH_SCOPES.slice(),
      setupFile: 'auth/facebook.json inside the app data folder',
      accounts
    };
  }

  async start(payload) {
    if (!isPlainObject(payload)) throw badRequest('Request payload must be an object.', 'VALIDATION_ERROR');
    if (typeof payload.accountId !== 'string' || !ACCOUNT_ID_RE.test(payload.accountId.trim())) {
      throw badRequest('A valid account ID is required to start official sign-in.', 'VALIDATION_ERROR', { field: 'accountId' });
    }
    const accountId = payload.accountId.trim();
    const accountName = cleanOptionalText(payload.accountName, 'Account Name', 80);
    const username = cleanOptionalText(payload.username, 'Username', 80);
    const cfg = this._loadConfig();
    if (!cfg.configured) {
      const missingLabels = cfg.missing.map(m => MISSING_LABELS[m] || m);
      const parts = [];
      if (missingLabels.length) parts.push('missing: ' + missingLabels.join(', '));
      if (cfg.issues.length) parts.push(cfg.issues.join(' '));
      throw appError(503, 'AUTH_NOT_CONFIGURED',
        'Official Facebook sign-in is not configured on this PC. Add Meta app credentials in the backend configuration file (auth/facebook.json in the app data folder) or FACEBOOK_APP_ID / FACEBOOK_APP_SECRET environment variables' + (parts.length ? ' — ' + parts.join('; ') : '') + '. Never enter your Facebook password into this app.');
    }
    for (const existing of this.sessions.values()) {
      if (existing.accountId === accountId && (existing.status === 'pending' || existing.status === 'exchanging')) {
        this._failSession(existing, 'Superseded by a new sign-in request.');
      }
    }
    await this._ensureCallbackServer(cfg);
    const sessionId = crypto.randomUUID();
    const state = crypto.randomBytes(24).toString('hex');
    const now = Date.now();
    const session = {
      sessionId,
      state,
      provider: PROVIDER,
      accountId,
      accountName,
      username,
      redirectUri: cfg.redirectUri,
      createdAt: new Date(now).toISOString(),
      expiresAt: now + SESSION_TTL_MS,
      status: 'pending',
      error: null,
      result: null
    };
    this.sessions.set(sessionId, session);
    this.states.set(state, session);
    const dialog = new URL('https://www.facebook.com/' + cfg.graphVersion + '/dialog/oauth');
    dialog.searchParams.set('client_id', cfg.appId);
    dialog.searchParams.set('redirect_uri', cfg.redirectUri);
    dialog.searchParams.set('state', state);
    dialog.searchParams.set('response_type', 'code');
    dialog.searchParams.set('scope', OAUTH_SCOPES.join(','));
    const authUrl = dialog.toString();
    try {
      if (typeof this.openExternal !== 'function') throw new Error('No system browser opener is available.');
      await this.openExternal(authUrl);
    } catch (err) {
      this._failSession(session, 'Could not open the system browser for official sign-in.', 'official_login_failed');
      await this._maybeCloseCallbackServer();
      throw appError(500, 'AUTH_OPEN_FAILED', 'Could not open the system browser for official sign-in. Start the desktop app or Node backend so the browser can be opened.');
    }
    this._record('info', 'official_login_started', accountId,
      'Official Facebook sign-in started for account ' + accountId + ' in the system browser.',
      { provider: PROVIDER, redirectUri: cfg.redirectUri });
    return { sessionId, authUrl, expiresAt: new Date(session.expiresAt).toISOString(), opened: true };
  }

  poll(payload) {
    if (!isPlainObject(payload)) throw badRequest('Request payload must be an object.', 'VALIDATION_ERROR');
    if (typeof payload.sessionId !== 'string' || !SESSION_ID_RE.test(payload.sessionId)) {
      throw badRequest('A valid sign-in session ID is required.', 'VALIDATION_ERROR', { field: 'sessionId' });
    }
    this._sweep();
    const session = this.sessions.get(payload.sessionId);
    if (!session) throw notFound('Sign-in session was not found. Start official sign-in again.', 'AUTH_SESSION_NOT_FOUND');
    return { session: this._publicSession(session) };
  }

  async cancel(payload) {
    if (!isPlainObject(payload)) throw badRequest('Request payload must be an object.', 'VALIDATION_ERROR');
    if (typeof payload.sessionId !== 'string' || !SESSION_ID_RE.test(payload.sessionId)) {
      throw badRequest('A valid sign-in session ID is required.', 'VALIDATION_ERROR', { field: 'sessionId' });
    }
    const session = this.sessions.get(payload.sessionId);
    if (!session) throw notFound('Sign-in session was not found.', 'AUTH_SESSION_NOT_FOUND');
    if (session.status === 'pending') {
      session.status = 'cancelled';
      session.error = 'Sign-in was cancelled.';
      session.finishedAt = new Date().toISOString();
      if (this.states.get(session.state) === session) this.states.delete(session.state);
    }
    await this._maybeCloseCallbackServer();
    return { session: this._publicSession(session) };
  }

  async disconnect(payload) {
    if (!isPlainObject(payload)) throw badRequest('Request payload must be an object.', 'VALIDATION_ERROR');
    if (typeof payload.accountId !== 'string' || !ACCOUNT_ID_RE.test(payload.accountId.trim())) {
      throw badRequest('A valid account ID is required.', 'VALIDATION_ERROR', { field: 'accountId' });
    }
    const accountId = payload.accountId.trim();
    let removedToken = false;
    try { removedToken = this.vault.deleteRecord(this._tokenFileName(accountId)); } catch (err) {
      throw appError(500, 'AUTH_VAULT_ERROR', 'Could not remove the encrypted sign-in token from this PC.');
    }
    const accounts = this._loadAccountsMap();
    const hadAccount = Object.prototype.hasOwnProperty.call(accounts, accountId);
    if (hadAccount) {
      delete accounts[accountId];
      this._saveAccountsMap(accounts);
    }
    if (removedToken || hadAccount) {
      this._record('info', 'official_login_disconnected', accountId,
        'Official Facebook sign-in was disconnected for account ' + accountId + '. The encrypted token was removed from this PC.');
    }
    return { disconnected: removedToken || hadAccount, accountId };
  }

  getAuthorizedConnection(accountId) {
    if (typeof accountId !== 'string' || !ACCOUNT_ID_RE.test(accountId.trim())) return null;
    const id = accountId.trim();
    const accounts = this._loadAccountsMap();
    const meta = accounts[id];
    if (!meta || meta.status !== 'Authenticated') return null;
    let record = null;
    try { record = this.vault.readRecord(this._tokenFileName(id)); } catch (err) { return null; }
    if (!record || typeof record.accessToken !== 'string' || !record.accessToken) return null;
    return {
      accountId: id,
      provider: record.provider || PROVIDER,
      providerUserId: meta.providerUserId || null,
      name: meta.name || '',
      username: meta.username || '',
      accessToken: record.accessToken,
      expiresAt: record.expiresAt || null
    };
  }

  close() {
    if (this._closed) return Promise.resolve();
    this._closed = true;
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
    for (const session of this.sessions.values()) {
      if (session.status === 'pending' || session.status === 'exchanging') {
        session.status = 'cancelled';
        session.error = 'Application closed.';
        session.finishedAt = new Date().toISOString();
      }
    }
    this.states.clear();
    return this._closeCallbackServer();
  }
}

module.exports = {
  OfficialAuthService,
  OAUTH_SCOPES,
  DEFAULT_REDIRECT_URI,
  DEFAULT_GRAPH_VERSION,
  SESSION_TTL_MS
};
