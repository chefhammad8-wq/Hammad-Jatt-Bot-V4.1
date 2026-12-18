'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { AppError, appError, badRequest, notFound, toPublicError } = require('../utils/errors');
const { isPlainObject } = require('../utils/validation');
const { createApplication } = require('./app');

const HOST = '127.0.0.1';
const DEFAULT_PORT = 47821;
const DEFAULT_BODY_LIMIT = 512 * 1024;
const SERVICES_BODY_LIMIT = 130 * 1024 * 1024;
const LISTINGS_BODY_LIMIT = 12 * 1024 * 1024;
const WORKFLOW_BODY_LIMIT = 40 * 1024 * 1024;

const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin'
};

function hostAllowed(host) {
  return typeof host === 'string' && /^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(host);
}

function originAllowed(origin, host) {
  if (!origin) return true;
  return String(origin).toLowerCase() === ('http://' + String(host || '')).toLowerCase();
}

function sendJson(res, status, payload, extraHeaders) {
  const body = JSON.stringify(payload);
  const headers = Object.assign({}, SECURITY_HEADERS, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  }, extraHeaders || {});
  res.writeHead(status, headers);
  res.end(body);
}

function readJson(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > limit) {
      try { req.resume(); } catch (e) {}
      return reject(appError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.'));
    }
    let size = 0;
    let done = false;
    const chunks = [];
    req.on('data', chunk => {
      if (done) return;
      size += chunk.length;
      if (size > limit) {
        done = true;
        chunks.length = 0;
        try { req.resume(); } catch (e) {}
        reject(appError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      if (!chunks.length) return resolve({});
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text.trim()) return resolve({});
      try {
        const parsed = JSON.parse(text);
        if (!isPlainObject(parsed)) throw new Error('not an object');
        resolve(parsed);
      } catch (err) {
        reject(badRequest('Request body must be a valid JSON object.', 'INVALID_JSON'));
      }
    });
    req.on('error', () => {
      if (done) return;
      done = true;
      reject(badRequest('Could not read request body.', 'BODY_READ_ERROR'));
    });
  });
}

function bodyLimitFor(pathname) {
  if (pathname === '/api/services' || pathname === '/api/services/save') return SERVICES_BODY_LIMIT;
  if (/^\/api\/services\/[^/]+$/.test(pathname)) return SERVICES_BODY_LIMIT;
  if (pathname === '/api/listings' || pathname === '/api/listings/enqueue' || pathname === '/api/listings/update' || pathname === '/api/listings/create') return LISTINGS_BODY_LIMIT;
  if (pathname === '/api/workflow/start' || pathname === '/api/workflow/start-from-service') return WORKFLOW_BODY_LIMIT;
  return DEFAULT_BODY_LIMIT;
}

async function readRequestBody(req, pathname) {
  const hasBody = !!req.headers['transfer-encoding'] || Number(req.headers['content-length'] || 0) > 0;
  if (!hasBody) return {};
  const contentType = String(req.headers['content-type'] || '').toLowerCase();
  if (!contentType.startsWith('application/json')) {
    try { req.resume(); } catch (e) {}
    throw appError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Content-Type must be application/json.');
  }
  return readJson(req, bodyLimitFor(pathname));
}

function queryPayload(searchParams) {
  const payload = {};
  for (const [key, value] of searchParams.entries()) {
    if (!Object.prototype.hasOwnProperty.call(payload, key)) payload[key] = value;
  }
  if (payload.q !== undefined && payload.search === undefined) payload.search = payload.q;
  return payload;
}

function decodeParam(value, label) {
  try { return decodeURIComponent(value); } catch (err) { throw badRequest('Invalid ' + label + ' in URL.'); }
}

const EXACT_ROUTES = {
  'GET /api/health': { op: 'app.health' },
  'GET /api/app/info': { op: 'app.info' },
  'GET /api/settings': { op: 'settings.get' },
  'PUT /api/settings': { op: 'settings.set' },
  'GET /api/preferences': { op: 'preferences.get' },
  'PUT /api/preferences': { op: 'preferences.set', rawBody: true },

  'GET /api/chrome/profiles': { op: 'chrome.list' },
  'POST /api/chrome/profiles/open': { op: 'chrome.open' },
  'POST /api/chrome/profiles/open-batch': { op: 'chrome.openBatch' },
  'POST /api/chrome/profiles/create': { op: 'chrome.create' },
  'POST /api/chrome/profiles/rename': { op: 'chrome.rename' },
  'POST /api/chrome/profiles/delete': { op: 'chrome.delete' },
  'POST /api/chrome/profiles/delete-all': { op: 'chrome.deleteAll' },
  'POST /api/chrome/profiles/close-all': { op: 'chrome.closeAll' },
  'POST /api/chrome/profiles/close-selected': { op: 'chrome.closeSelected' },
  'POST /api/chrome/profiles/restore': { op: 'chrome.restore' },

  'GET /api/services': { op: 'services.list' },
  'GET /api/services/search': { op: 'services.search' },
  'GET /api/services/stats': { op: 'services.stats' },
  'POST /api/services': { op: 'services.save', bodyTo: body => ({ record: body }), createdStatus: true },
  'POST /api/services/save': { op: 'services.save', bodyTo: body => ({ record: body }) },

  'GET /api/reports/activity': { op: 'reports.activity' },
  'GET /api/reports/profile-launches': { op: 'reports.launchLogs' },
  'GET /api/reports/errors': { op: 'reports.errors' },
  'GET /api/reports/export': { special: 'exportCsv' },

  'POST /api/errors/report': { op: 'errors.report' },

  'GET /api/database/integrity': { op: 'db.integrity' },
  'GET /api/database/backups': { op: 'db.backups' },
  'GET /api/database/recovery': { op: 'db.recovery' },
  'POST /api/database/backup': { op: 'db.backup' },
  'POST /api/database/restore': { op: 'db.restore' },

  'GET /api/auth/status': { op: 'auth.status' },
  'POST /api/auth/start': { op: 'auth.start' },
  'POST /api/auth/poll': { op: 'auth.poll' },
  'POST /api/auth/cancel': { op: 'auth.cancel' },
  'POST /api/auth/disconnect': { op: 'auth.disconnect' },

  'GET /api/publishing/status': { op: 'publishing.status' },
  'POST /api/publishing/publish': { op: 'publishing.publish' },

  'GET /api/ai/status': { op: 'ai.status' },
  'GET /api/listings': { op: 'listings.queue' },
  'GET /api/listings/batch': { op: 'listings.batch' },
  'POST /api/listings/create': { op: 'listings.create' },
  'POST /api/listings/enqueue': { op: 'listings.enqueue' },
  'POST /api/listings/start': { op: 'listings.start' },
  'POST /api/listings/cancel': { op: 'listings.cancel' },
  'POST /api/listings/update': { op: 'listings.update' },
  'POST /api/listings/retry': { op: 'listings.retry' },
  'POST /api/listings/manual/open': { op: 'listings.openMarketplace' },
  'POST /api/listings/manual/mark': { op: 'listings.markPublishedManual' },
  'POST /api/listings/delete': { op: 'listings.delete' },

  'POST /api/task/window/open': { op: 'task.windowOpen' },
  'POST /api/task/window/update': { op: 'task.windowUpdate' },
  'GET /api/task/window/status': { op: 'task.windowStatus' },

  'POST /api/connection/window/open': { op: 'connection.windowOpen' },
  'GET /api/connection/window/status': { op: 'connection.windowStatus' },

  'GET /api/workflow/status': { op: 'workflow.status' },
  'POST /api/workflow/start': { op: 'workflow.start' },
  'POST /api/workflow/pause': { op: 'workflow.pause' },
  'POST /api/workflow/resume': { op: 'workflow.resume' },
  'POST /api/workflow/stop': { op: 'workflow.stop' },
  'POST /api/workflow/confirm': { op: 'workflow.confirmPublish' },
  'POST /api/workflow/decline': { op: 'workflow.declinePublish' },
  'POST /api/workflow/start-from-queue': { op: 'workflow.startFromQueue' },
  'POST /api/workflow/start-from-service': { op: 'workflow.startFromService' },
  'GET /api/browser/status': { op: 'browser.status' },
  'POST /api/browser/show': { op: 'browser.show' },
  'POST /api/browser/hide': { op: 'browser.hide' },
  'POST /api/browser/reload': { op: 'browser.reload' },
  'POST /api/browser/open-login': { op: 'browser.openLogin' },
  'POST /api/browser/layout': { op: 'browser.layout' },
  'POST /api/browser/navigate': { op: 'browser.navigate' },
  'POST /api/browser/back': { op: 'browser.back' },
  'POST /api/browser/forward': { op: 'browser.forward' },
  'POST /api/browser/home': { op: 'browser.home' },
  'POST /api/browser/new-tab': { op: 'browser.newTab' },
  'POST /api/browser/close-tab': { op: 'browser.closeTab' },
  'POST /api/browser/activate-tab': { op: 'browser.activateTab' }
};

const PATTERN_ROUTES = [
  {
    method: 'GET', re: /^\/api\/settings\/([^/]+)$/,
    handler: async (match) => ({ op: 'settings.get', payload: { key: decodeParam(match[1], 'setting key') } })
  },
  {
    method: 'PUT', re: /^\/api\/settings\/([^/]+)$/,
    handler: async (match, params, req, pathname) => {
      const key = decodeParam(match[1], 'setting key');
      const body = await readRequestBody(req, pathname);
      if (!Object.prototype.hasOwnProperty.call(body, 'value')) throw badRequest('Request body must include a value field.', 'VALIDATION_ERROR');
      return { op: 'settings.set', payload: { key, value: body.value } };
    }
  },
  {
    method: 'GET', re: /^\/api\/services\/([^/]+)$/,
    handler: async (match) => ({ op: 'services.get', payload: { id: decodeParam(match[1], 'service id') } })
  },
  {
    method: 'PUT', re: /^\/api\/services\/([^/]+)$/,
    handler: async (match, params, req, pathname) => {
      const id = decodeParam(match[1], 'service id');
      const body = await readRequestBody(req, pathname);
      return { op: 'services.update', payload: { id, record: body } };
    }
  },
  {
    method: 'DELETE', re: /^\/api\/services\/([^/]+)$/,
    handler: async (match) => ({ op: 'services.delete', payload: { id: decodeParam(match[1], 'service id') } })
  },
  {
    method: 'POST', re: /^\/api\/reports\/errors\/([^/]+)\/resolve$/,
    handler: async (match, params, req, pathname) => {
      const id = decodeParam(match[1], 'error report id');
      const body = await readRequestBody(req, pathname);
      return { op: 'reports.resolveError', payload: { id, resolved: body.resolved === undefined ? true : body.resolved } };
    }
  }
];

function pathIsKnown(pathname) {
  for (const key of Object.keys(EXACT_ROUTES)) {
    if (key.slice(key.indexOf(' ') + 1) === pathname) return true;
  }
  return PATTERN_ROUTES.some(pr => pr.re.test(pathname));
}

async function handleRequest(app, indexFile, req, res, taskFile, connectionFile) {
  let pathname = '/';
  try {
    let url;
    try { url = new URL(req.url, 'http://' + HOST); } catch (err) { throw badRequest('Invalid request URL.'); }
    pathname = url.pathname;

    if (!hostAllowed(req.headers.host)) {
      throw appError(403, 'FORBIDDEN', 'Requests are only accepted on the local dashboard address.');
    }
    if (!originAllowed(req.headers.origin, req.headers.host)) {
      throw appError(403, 'FORBIDDEN', 'Cross-origin requests are not allowed.');
    }
    if (req.method === 'OPTIONS') {
      throw appError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
    }
    if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
      let html;
      try { html = await fs.promises.readFile(indexFile); }
      catch (err) { throw appError(500, 'DASHBOARD_NOT_FOUND', 'Dashboard file index.html was not found next to the backend.'); }
      const headers = Object.assign({}, SECURITY_HEADERS, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': html.length
      });
      res.writeHead(200, headers);
      res.end(html);
      return;
    }
    if (req.method === 'GET' && pathname === '/task-window.html') {
      const taskWindowFile = taskFile || path.join(path.dirname(indexFile), 'task-window.html');
      let html;
      try { html = await fs.promises.readFile(taskWindowFile); }
      catch (err) { throw appError(404, 'NOT_FOUND', 'The TASK IN PROGRESS window page was not found next to the dashboard.'); }
      const headers = Object.assign({}, SECURITY_HEADERS, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': html.length
      });
      res.writeHead(200, headers);
      res.end(html);
      return;
    }
    if (req.method === 'GET' && pathname === '/connection-window.html') {
      const connectionWindowFile = connectionFile || path.join(path.dirname(indexFile), 'connection-window.html');
      let html;
      try { html = await fs.promises.readFile(connectionWindowFile); }
      catch (err) { throw appError(404, 'NOT_FOUND', 'The ACCOUNT CONNECTION window page was not found next to the dashboard.'); }
      const headers = Object.assign({}, SECURITY_HEADERS, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': html.length
      });
      res.writeHead(200, headers);
      res.end(html);
      return;
    }
    if (req.method === 'GET' && pathname === '/favicon.ico') {
      res.writeHead(204, SECURITY_HEADERS);
      res.end();
      return;
    }
    if (!pathname.startsWith('/api/')) throw notFound('Not found.');

    const exactKey = req.method + ' ' + pathname;
    const exact = EXACT_ROUTES[exactKey];
    let route = null;
    let match = null;
    if (exact) {
      route = exact;
    } else {
      for (const candidate of PATTERN_ROUTES) {
        if (candidate.method !== req.method) continue;
        const m = candidate.re.exec(pathname);
        if (m) { route = candidate; match = m; break; }
      }
    }
    if (!route) {
      if (pathIsKnown(pathname)) throw appError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
      throw notFound('API endpoint not found.');
    }

    if (route.special === 'exportCsv') {
      const built = app.reports.buildCsv(queryPayload(url.searchParams));
      app.reports.record({
        category: 'report', action: 'download_csv', entityType: 'report', entityId: built.fileName,
        message: 'Prepared ' + built.type + ' CSV download (' + built.rowCount + ' rows).',
        details: { type: built.type, rowCount: built.rowCount }
      });
      const headers = Object.assign({}, SECURITY_HEADERS, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="' + built.fileName + '"',
        'Content-Length': Buffer.byteLength(built.csv)
      });
      res.writeHead(200, headers);
      res.end(built.csv);
      return;
    }

    let opName;
    let payload;
    if (typeof route.handler === 'function') {
      const prepared = await route.handler(match, url.searchParams, req, pathname);
      opName = prepared.op;
      payload = prepared.payload || {};
    } else {
      opName = route.op;
      if (req.method === 'GET') {
        payload = queryPayload(url.searchParams);
      } else {
        const body = await readRequestBody(req, pathname);
        payload = route.rawBody ? body : route.bodyTo ? route.bodyTo(body) : body;
      }
    }

    const data = await app.operations.invoke(opName, payload);
    let status = 200;
    if (route.createdStatus && data && data.created === true) status = 201;
    sendJson(res, status, Object.assign({ ok: true }, data));
  } catch (err) {
    if (res.headersSent) {
      try { res.end(); } catch (e) {}
      return;
    }
    let publicError;
    if (err instanceof AppError) {
      publicError = toPublicError(err);
    } else {
      let reportId = null;
      try {
        reportId = app.reports.recordError({
          source: 'http', action: req.method + ' ' + pathname,
          message: err && err.message ? err.message : String(err),
          stack: err && err.stack ? err.stack : null,
          details: { code: err && err.code }
        });
      } catch (e) {}
      publicError = toPublicError(err);
      if (reportId) publicError.message += ' (Error report #' + reportId + ')';
    }
    sendJson(res, publicError.statusCode, { ok: false, error: publicError.message, code: publicError.code });
  }
}

function createHttpServer(app, options = {}) {
  const projectRoot = path.resolve(options.projectRoot || app.projectRoot || path.resolve(__dirname, '..'));
  const indexFile = path.join(projectRoot, 'index.html');
  const taskFile = path.join(projectRoot, 'task-window.html');
  const connectionFile = path.join(projectRoot, 'connection-window.html');
  return http.createServer((req, res) => {
    handleRequest(app, indexFile, req, res, taskFile, connectionFile).catch(err => {
      if (!res.headersSent) {
        try { sendJson(res, 500, { ok: false, error: 'Unexpected server error.', code: 'INTERNAL_ERROR' }); } catch (e) {}
      }
    });
  });
}

function openBrowser(url) {
  try {
    if (process.platform === 'win32') {
      const child = spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true });
      child.on('error', () => {});
      child.unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch (err) {}
}

function runCli() {
  const projectRoot = path.resolve(__dirname, '..');
  let app;
  try {
    app = createApplication({
      projectRoot,
      openExternal: url => { openBrowser(url); }
    });
  } catch (err) {
    console.error('HAMMAD JATT BOT backend could not initialize: ' + (err && err.message ? err.message : err));
    process.exitCode = 1;
    return;
  }
  const server = createHttpServer(app, { projectRoot });
  const envPort = process.env.HJ_PORT || process.env.PORT;
  const basePort = Number(envPort) || DEFAULT_PORT;
  let attempts = 0;
  let opened = false;

  server.on('error', err => {
    if (err && err.code === 'EADDRINUSE' && !envPort && attempts < 20) {
      attempts += 1;
      server.listen(basePort + attempts, HOST);
      return;
    }
    console.error('HAMMAD JATT BOT backend could not start: ' + (err && err.message ? err.message : err));
    try { app.close(); } catch (e) {}
    process.exitCode = 1;
  });
  server.on('listening', () => {
    const address = server.address();
    const port = address && typeof address === 'object' ? address.port : basePort + attempts;
    const url = 'http://' + HOST + ':' + port + '/';
    console.log('HAMMAD JATT BOT — Backend service (Node.js + SQLite)');
    console.log('Dashboard: ' + url);
    console.log('Data folder: ' + app.dataDir);
    console.log('Keep this window open while using the dashboard. Press Ctrl+C to stop.');
    if (!opened && process.env.HJ_NO_OPEN !== '1') {
      opened = true;
      openBrowser(url);
    }
  });
  server.listen(basePort, HOST);

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    let finished = false;
    const done = () => {
      if (finished) return;
      finished = true;
      try { app.close(); } catch (e) {}
      process.exit(0);
    };
    try { server.close(done); } catch (e) { done(); }
    setTimeout(done, 1500).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = {
  createHttpServer,
  runCli,
  HOST,
  DEFAULT_PORT,
  hostAllowed,
  originAllowed
};

if (require.main === module) runCli();
