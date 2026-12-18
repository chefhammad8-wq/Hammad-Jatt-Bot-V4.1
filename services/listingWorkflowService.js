'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { appError } = require('../utils/errors');

const TASK_NAME = 'Browser-Connected Listing Workflow';
const DEFAULT_FACEBOOK_BASE = 'https://www.facebook.com';
const MAX_LISTINGS = 100;
const MAX_IMAGES = 10;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const ACCOUNT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const CONDITION_OPTIONS = ['New', 'Used - Like New', 'Used - Good', 'Used - Fair'];
const PAUSE_DETAIL = 'Paused by user — click Resume to continue or Stop to cancel.';
const TERMINAL_STATUSES = ['idle', 'completed', 'error', 'stopped'];
const ACTIVE_STATUSES = ['running', 'paused', 'awaiting_confirmation', 'publishing'];

const STEPS = Object.freeze([
  { id: 'create-listing', label: 'Create Listing' },
  { id: 'enter-title', label: 'Enter Title' },
  { id: 'enter-description', label: 'Enter Description' },
  { id: 'enter-price', label: 'Enter Price' },
  { id: 'select-category', label: 'Select Category' },
  { id: 'select-condition', label: 'Select Condition' },
  { id: 'attach-pictures', label: 'Attach Pictures' },
  { id: 'save-draft', label: 'Save Draft' },
  { id: 'continue-location', label: 'Continue to Location' },
  { id: 'review-confirm', label: 'Request user review and confirmation before publishing' }
]);

const PAGE_HELPERS = String.raw`
function __norm(v){ return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().toLowerCase(); }
function __visible(el){
  if (!el || !el.getBoundingClientRect) return false;
  var r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return false;
  var st = null;
  try { st = window.getComputedStyle(el); } catch (e) { st = null; }
  if (st && (st.display === 'none' || st.visibility === 'hidden')) return false;
  if (el.disabled) return false;
  return true;
}
function __labelText(el){
  if (!el) return '';
  var parts = [];
  if (el.getAttribute) {
    ['aria-label', 'placeholder', 'name', 'id', 'title'].forEach(function(a){ var v = el.getAttribute(a); if (v) parts.push(v); });
    var lb = el.getAttribute('aria-labelledby');
    if (lb) lb.split(/\s+/).forEach(function(id){ var n = document.getElementById(id); if (n) parts.push(n.textContent || ''); });
  }
  if (el.id) {
    try {
      var esc = (window.CSS && CSS.escape) ? CSS.escape(el.id) : el.id;
      var lab = document.querySelector('label[for="' + esc + '"]');
      if (lab) parts.push(lab.textContent || '');
    } catch (e) {}
  }
  try {
    var up = el.closest ? el.closest('label') : null;
    if (up) parts.push(up.textContent || '');
  } catch (e) {}
  return parts.join(' ');
}
function __matchNames(text, names){
  var t = __norm(text);
  if (!t) return false;
  for (var i = 0; i < names.length; i++) {
    var n = __norm(names[i]);
    if (n && t.indexOf(n) >= 0) return true;
  }
  return false;
}
function __findField(kind, names){
  var sel = kind === 'textarea' ? 'textarea' : (kind === 'select' ? 'select' : 'input, textarea, [contenteditable="true"]');
  var list = Array.prototype.slice.call(document.querySelectorAll(sel));
  for (var i = 0; i < list.length; i++) {
    var el = list[i];
    if (el.tagName === 'INPUT' && el.type && ['hidden', 'file', 'submit', 'button', 'checkbox', 'radio'].indexOf(String(el.type).toLowerCase()) >= 0) continue;
    if (!__visible(el)) continue;
    if (__matchNames(__labelText(el), names)) return el;
  }
  return null;
}
function __setValue(el, value){
  try { el.focus(); } catch (e) {}
  var proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : (el.tagName === 'SELECT' ? window.HTMLSelectElement.prototype : window.HTMLInputElement.prototype);
  var desc = Object.getOwnPropertyDescriptor(proto, 'value');
  if (desc && desc.set) desc.set.call(el, value); else el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}
function __fillField(kind, names, value){
  var el = __findField(kind, names);
  if (!el) return { ok: false, reason: 'field not found' };
  if (el.tagName === 'SELECT') {
    var opts = Array.prototype.slice.call(el.options || []);
    var want = __norm(value);
    var match = opts.filter(function(o){ return __norm(o.value) === want || __norm(o.textContent) === want; })[0]
      || opts.filter(function(o){ var t = __norm(o.textContent); return t && (t.indexOf(want) >= 0 || want.indexOf(t) >= 0); })[0];
    if (!match) return { ok: false, reason: 'option "' + value + '" not available (options: ' + opts.map(function(o){ return o.textContent; }).join(', ') + ')' };
    __setValue(el, match.value);
    var selected = el.options && el.options[el.selectedIndex];
    return { ok: true, value: selected ? (selected.textContent || '') : match.value, rawValue: el.value };
  }
  __setValue(el, value);
  return { ok: true, value: el.value, tag: el.tagName };
}
function __openCombo(names){
  var triggers = Array.prototype.slice.call(document.querySelectorAll('[role="combobox"], [aria-haspopup="listbox"]'));
  for (var i = 0; i < triggers.length; i++) {
    var el = triggers[i];
    if (!__visible(el)) continue;
    var text = (el.innerText || el.textContent || '') + ' ' + __labelText(el);
    if (__matchNames(text, names)) {
      el.setAttribute('data-hj-workflow-combo', '1');
      el.click();
      return { ok: true };
    }
  }
  return { ok: false, reason: 'combobox not found' };
}
function __clickOption(text){
  var want = __norm(text);
  var opts = Array.prototype.slice.call(document.querySelectorAll('[role="option"], [role="listbox"] li, [role="listbox"] [role="option"]'));
  for (var i = 0; i < opts.length; i++) {
    var o = opts[i];
    if (!__visible(o)) continue;
    var t = __norm((o.innerText || o.textContent || '') + ' ' + (o.getAttribute('aria-label') || ''));
    if (!t) continue;
    if (t === want || t.indexOf(want) >= 0) { o.click(); return { ok: true, label: t }; }
  }
  return { ok: false, pending: true, reason: 'option "' + text + '" is not visible' };
}
function __clickByText(texts, scopeSelector){
  var wanted = texts.map(__norm);
  function attempt(rootSel){
    var q = 'button, input[type="submit"], input[type="button"], [role="button"], a[role="button"]';
    var nodes;
    try {
      nodes = rootSel ? Array.prototype.slice.call(document.querySelectorAll(rootSel + ' ' + q)) : Array.prototype.slice.call(document.querySelectorAll(q));
    } catch (e) { nodes = []; }
    function textOf(el){ return __norm(el.innerText || el.textContent || el.value || el.getAttribute('aria-label') || ''); }
    var exact = null, partial = null;
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (!__visible(el)) continue;
      var t = textOf(el);
      if (!t) continue;
      if (wanted.indexOf(t) >= 0) { exact = el; break; }
      if (!partial && wanted.some(function(w){ return t.indexOf(w) >= 0; })) partial = el;
    }
    var target = exact || partial;
    if (!target) return { ok: false, reason: 'button not found' };
    var label = textOf(target);
    target.click();
    return { ok: true, label: label };
  }
  if (scopeSelector) {
    var scoped = attempt(scopeSelector);
    if (scoped.ok) return scoped;
  }
  return attempt(null);
}
`;

function cleanText(value, max) {
  return String(value === undefined || value === null ? '' : value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ').slice(0, max);
}

function cleanRequired(value, max, field, index) {
  const text = cleanText(value, max + 1).trim();
  if (!text) throw appError(400, 'VALIDATION_ERROR', 'Listing ' + index + ' needs a ' + field + '.');
  if (text.length > max) throw appError(400, 'VALIDATION_ERROR', 'Listing ' + index + ' ' + field + ' is longer than ' + max + ' characters.');
  return text;
}

function errMsg(err) {
  return String((err && err.message) || err || 'unknown error').replace(/\s+/g, ' ').trim().slice(0, 500);
}

function wfError(code, message) {
  const err = new Error(message);
  err.code = code;
  err.workflow = true;
  return err;
}

class StopSignal extends Error {
  constructor(reason) {
    super('Workflow stopped: ' + (reason || 'stopped'));
    this.name = 'StopSignal';
    this.stopReason = reason || 'stopped';
  }
}

function decodeImageDataUrl(dataUrl, label) {
  const raw = String(dataUrl || '');
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)$/i.exec(raw);
  if (!match) throw appError(400, 'VALIDATION_ERROR', label + ' is not a PNG, JPEG or WEBP image.');
  const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
  const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  if (!buffer.length) throw appError(400, 'VALIDATION_ERROR', label + ' is empty.');
  if (buffer.length > MAX_IMAGE_BYTES) throw appError(400, 'VALIDATION_ERROR', label + ' is larger than 2 MB.');
  return { ext, buffer };
}

function normalizeListingInput(raw, index, accountId) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw appError(400, 'VALIDATION_ERROR', 'Listing ' + index + ' must be an object.');
  }
  const title = cleanRequired(raw.title, 200, 'title', index);
  const description = cleanRequired(raw.description, 4000, 'description', index);
  const priceRaw = String(raw.price === undefined || raw.price === null ? '' : raw.price).replace(/[$,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(priceRaw)) {
    throw appError(400, 'VALIDATION_ERROR', 'Listing ' + index + ' price must be a positive number with up to 2 decimals.');
  }
  const priceNum = Number(priceRaw);
  if (!(priceNum > 0) || priceNum > 100000000) {
    throw appError(400, 'VALIDATION_ERROR', 'Listing ' + index + ' price must be greater than 0.');
  }
  const price = priceRaw.replace(/^0+(?=\d)/, '');
  const category = cleanRequired(raw.category, 80, 'category', index);
  const conditionRaw = cleanRequired(raw.condition, 40, 'condition', index);
  const condition = CONDITION_OPTIONS.find(c => c.toLowerCase() === conditionRaw.toLowerCase()) || null;
  if (!condition) {
    throw appError(400, 'VALIDATION_ERROR', 'Listing ' + index + ' condition must be one of: ' + CONDITION_OPTIONS.join(', ') + '.');
  }
  const location = cleanRequired(raw.location, 200, 'location', index);
  const imagesIn = Array.isArray(raw.images) ? raw.images : [];
  if (!imagesIn.length) {
    throw appError(400, 'VALIDATION_ERROR', 'Listing ' + index + ' needs at least one attached picture (PNG, JPEG or WEBP, max 2 MB each).');
  }
  if (imagesIn.length > MAX_IMAGES) {
    throw appError(400, 'VALIDATION_ERROR', 'Listing ' + index + ' has more than ' + MAX_IMAGES + ' pictures.');
  }
  const images = imagesIn.map((img, i) => decodeImageDataUrl(img, 'Listing ' + index + ' picture ' + (i + 1)));
  const listingId = typeof raw.listingId === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(raw.listingId.trim()) ? raw.listingId.trim() : '';
  return { accountId, listingId, title, description, price, priceNum, category, condition, location, images };
}

function browserStatusLabel(info, accountId) {
  if (!info || !info.status || info.status === 'not_started') return 'Not started';
  const url = info.url ? String(info.url) : '';
  switch (info.status) {
    case 'loading': return 'Loading page in the browser panel' + (url ? ' (' + url + ')' : '');
    case 'ready': return 'Connected — live page loaded in the browser panel for account ' + (accountId || '—') + (url ? ' (' + url + ')' : '');
    case 'sign_in_required': return 'Sign-in required — sign in to Facebook in the browser panel for account ' + (accountId || '—');
    case 'blocked': return 'Navigation blocked in the browser panel' + (info.error ? ': ' + info.error : '');
    case 'error': return 'Browser error' + (info.error ? ': ' + info.error : '');
    default: return String(info.status);
  }
}

function toTaskWindowState(snapshot) {
  const s = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const statusMap = {
    idle: 'idle',
    running: 'running',
    paused: 'paused',
    awaiting_confirmation: 'awaiting_confirmation',
    publishing: 'running',
    completed: 'completed',
    error: 'error',
    stopped: 'stopped'
  };
  return {
    task: {
      active: s.active === true,
      name: s.taskName || TASK_NAME,
      status: statusMap[s.status] || 'idle',
      listingNumber: s.listingTotal ? (Number(s.listingNumber) || 0) + ' of ' + Number(s.listingTotal) : '',
      browserStatus: s.browserStatus || '',
      stage: s.stage || '',
      completed: Number(s.completedTasks) || 0,
      pending: Number(s.pendingTasks) || 0,
      progress: Number(s.progress) || 0,
      detail: s.detail || '',
      error: s.error || ''
    }
  };
}

function cleanupDir(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (err) {}
}

class ListingWorkflowService {
  constructor(options = {}) {
    this.driver = options.driver || null;
    this.auth = options.auth || null;
    this.queue = options.queue || null;
    this.logger = options.logger || null;
    this.reports = options.reports || null;
    this.baseUrl = String(options.baseUrl || process.env.HJBOT_FB_BASE_URL || DEFAULT_FACEBOOK_BASE).replace(/\/+$/, '');
    this.tmpRoot = path.join(options.dataDir || os.tmpdir(), 'workflow-uploads');
    const timeouts = options.timeouts && typeof options.timeouts === 'object' ? options.timeouts : {};
    const positive = (value, fallback) => {
      const n = Number(value);
      return Number.isFinite(n) && n > 0 ? Math.round(n) : fallback;
    };
    this.timeouts = {
      page: positive(timeouts.page, 15000),
      draft: positive(timeouts.draft, 12000),
      publish: positive(timeouts.publish, 20000)
    };
    this.listeners = new Set();
    this.pauseWaiters = [];
    this.runner = null;
    this.pauseRequested = false;
    this.stopRequested = false;
    this.confirmationResolver = null;
    this._closed = false;
    this.state = this._initialState();
  }

  _initialState() {
    const now = new Date().toISOString();
    return {
      active: false,
      status: 'idle',
      runId: null,
      taskName: TASK_NAME,
      accountId: '',
      accountName: '',
      listingNumber: 0,
      listingTotal: 0,
      browserStatus: 'Not started',
      browserState: 'not_started',
      stage: '',
      stageId: null,
      completedSteps: 0,
      pendingSteps: 0,
      completedTasks: 0,
      pendingTasks: 0,
      progress: 0,
      currentListing: null,
      confirmation: null,
      lastPublished: null,
      results: [],
      error: '',
      detail: '',
      startedAt: null,
      updatedAt: now,
      finishedAt: null
    };
  }

  setDriver(driver) {
    this.driver = driver || null;
  }

  setQueue(queue) {
    this.queue = queue || null;
  }

  _track(listing, event) {
    if (!listing || !listing.listingId) return;
    const queue = this.queue;
    if (!queue || typeof queue.recordWorkflowStatus !== 'function') return;
    try {
      queue.recordWorkflowStatus(Object.assign({ id: listing.listingId, runId: this.state.runId }, event));
    } catch (err) {
      this.log('warn', 'Could not record the workflow status on the listing draft.', { error: errMsg(err) });
    }
  }

  subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  _emit() {
    const snap = this.snapshot();
    for (const fn of Array.from(this.listeners)) {
      try { fn(snap); } catch (err) { this.log('warn', 'Workflow listener failed.', { error: errMsg(err) }); }
    }
  }

  log(level, message, details) {
    try {
      if (this.logger && typeof this.logger[level] === 'function') this.logger[level]('workflow', message, details || {});
    } catch (err) {}
  }

  _record(level, action, message, details) {
    try {
      if (this.reports && typeof this.reports.record === 'function') {
        this.reports.record({
          level,
          category: 'workflow',
          action,
          entityType: 'listing',
          entityId: this.state.runId || null,
          message,
          details: details || {}
        });
      }
    } catch (err) {}
  }

  _recordError(action, err, details) {
    const message = errMsg(err);
    try {
      if (this.reports && typeof this.reports.recordError === 'function') {
        this.reports.recordError({
          source: 'listing-workflow',
          action,
          message,
          stack: err && err.stack,
          details: details || {}
        });
      }
    } catch (e) {}
    this._record('error', action, message, Object.assign({ code: err && err.code }, details || {}));
  }

  _set(patch) {
    Object.assign(this.state, patch);
    this.state.updatedAt = new Date().toISOString();
    this._recomputeProgress();
    this._emit();
  }

  _recomputeProgress() {
    const s = this.state;
    if (s.status === 'completed') { s.progress = 100; return; }
    const total = Math.max(1, Number(s.listingTotal) || 0);
    if (!s.listingTotal) { s.progress = 0; return; }
    const doneListings = Math.min(total, Number(s.completedTasks) || 0);
    const stepsDone = Math.min(STEPS.length, Number(s.completedSteps) || 0);
    const doneUnits = stepsDone + (s.status === 'publishing' ? 0.5 : 0);
    const currentFraction = Math.min(1, doneUnits / (STEPS.length + 1));
    const inCurrent = s.completedTasks < s.listingTotal ? currentFraction : 0;
    const value = Math.round(((doneListings + Math.min(1, inCurrent)) / total) * 100);
    s.progress = Math.max(0, Math.min(99, value));
  }

  snapshot() {
    const s = this.state;
    return {
      active: s.active,
      status: s.status,
      runId: s.runId,
      taskName: s.taskName,
      accountId: s.accountId,
      accountName: s.accountName,
      listingNumber: s.listingNumber,
      listingTotal: s.listingTotal,
      browserStatus: s.browserStatus,
      browserState: s.browserState,
      stage: s.stage,
      stageId: s.stageId,
      completedSteps: s.completedSteps,
      pendingSteps: s.pendingSteps,
      completedTasks: s.completedTasks,
      pendingTasks: s.pendingTasks,
      progress: s.progress,
      currentListing: s.currentListing ? Object.assign({}, s.currentListing) : null,
      confirmation: s.confirmation ? Object.assign({}, s.confirmation) : null,
      lastPublished: s.lastPublished ? Object.assign({}, s.lastPublished) : null,
      results: s.results.map(r => Object.assign({}, r)),
      error: s.error,
      detail: s.detail,
      startedAt: s.startedAt,
      updatedAt: s.updatedAt,
      finishedAt: s.finishedAt
    };
  }

  async _driverCurrent() {
    try {
      if (this.driver && typeof this.driver.current === 'function') return await this.driver.current();
    } catch (err) {}
    return null;
  }

  async _syncBrowser() {
    const info = await this._driverCurrent();
    if (!info) return null;
    const browserState = String(info.status || 'not_started');
    const browserStatus = browserStatusLabel(info, this.state.accountId);
    if (this.state.browserState !== browserState || this.state.browserStatus !== browserStatus) {
      this._set({ browserState, browserStatus });
    }
    return info;
  }

  async status() {
    const browser = await this._syncBrowser();
    return { workflow: this.snapshot(), browser };
  }

  _requireIdleForStart() {
    if (ACTIVE_STATUSES.includes(this.state.status)) {
      throw appError(409, 'WORKFLOW_RUNNING', 'A listing workflow is already in progress. Pause and stop it before starting a new one.');
    }
  }

  _validateStartPayload(payload) {
    if (!this.driver) {
      throw appError(409, 'DESKTOP_REQUIRED', 'The browser-connected listing workflow needs the Electron desktop Browser Panel.');
    }
    const accountId = String(payload.accountId || '').trim();
    if (!ACCOUNT_ID_RE.test(accountId)) {
      throw appError(400, 'VALIDATION_ERROR', 'Select an authenticated account for the browser workflow.');
    }
    const connection = this.auth && typeof this.auth.getAuthorizedConnection === 'function'
      ? this.auth.getAuthorizedConnection(accountId)
      : null;
    if (!connection) {
      throw appError(409, 'ACCOUNT_NOT_AUTHENTICATED', 'Account ' + accountId + ' is not connected with official Facebook sign-in. Connect it with Official Login first — cookies, session tokens and passwords are never accepted.');
    }
    const rawListings = Array.isArray(payload.listings) ? payload.listings : (payload.listing ? [payload.listing] : []);
    if (!rawListings.length) throw appError(400, 'VALIDATION_ERROR', 'A listing is required to start the workflow.');
    if (rawListings.length > MAX_LISTINGS) throw appError(400, 'VALIDATION_ERROR', 'The workflow accepts at most ' + MAX_LISTINGS + ' listings per run.');
    const listings = rawListings.map((item, i) => normalizeListingInput(item, i + 1, accountId));
    return { accountId, connection, listings };
  }

  async start(payload) {
    if (this._closed) throw appError(409, 'DESKTOP_REQUIRED', 'The workflow service has been shut down.');
    this._requireIdleForStart();
    const input = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
    const { accountId, connection, listings } = this._validateStartPayload(input);
    cleanupDir(this.tmpRoot);
    const runId = 'wf_' + Date.now().toString(36) + '_' + crypto.randomBytes(4).toString('hex');
    const runDir = path.join(this.tmpRoot, runId);
    fs.mkdirSync(runDir, { recursive: true });
    for (let i = 0; i < listings.length; i++) {
      const listing = listings[i];
      listing.imageFiles = [];
      for (let j = 0; j < listing.images.length; j++) {
        const image = listing.images[j];
        const file = path.join(runDir, 'listing-' + (i + 1) + '-picture-' + (j + 1) + '.' + image.ext);
        fs.writeFileSync(file, image.buffer);
        listing.imageFiles.push(file);
      }
    }
    this.pauseRequested = false;
    this.stopRequested = false;
    this.confirmationResolver = null;
    this.pauseWaiters = [];
    const now = new Date().toISOString();
    this.state = Object.assign(this._initialState(), {
      active: true,
      status: 'running',
      runId,
      accountId,
      accountName: cleanText(connection.name || connection.username || accountId, 120),
      listingNumber: 1,
      listingTotal: listings.length,
      pendingSteps: STEPS.length,
      pendingTasks: listings.length,
      browserStatus: 'Starting browser panel…',
      browserState: 'starting',
      stage: STEPS[0].label,
      stageId: STEPS[0].id,
      detail: 'Starting the browser-connected listing workflow for account ' + accountId + '.',
      startedAt: now,
      updatedAt: now
    });
    this._recomputeProgress();
    this.log('info', 'Listing workflow started.', { runId, accountId, listings: listings.length });
    this._record('info', 'workflow_started', 'Browser-connected listing workflow started for account ' + accountId + ' (' + listings.length + ' listing(s)).', { accountId, listings: listings.length, runId });
    this._emit();
    this.runner = this._run(runId, listings).catch(err => {
      this.log('error', 'Workflow runner crashed.', { error: errMsg(err) });
    });
    return this.snapshot();
  }

  pause() {
    if (this.state.status === 'paused') return this.snapshot();
    if (this.state.status !== 'running') {
      throw appError(409, 'WORKFLOW_NOT_RUNNING', 'The automation can only be paused while it is running.');
    }
    this.pauseRequested = true;
    this._set({ status: 'paused', detail: PAUSE_DETAIL });
    this.log('info', 'Listing workflow paused by user.', { runId: this.state.runId });
    this._record('info', 'workflow_paused', 'Browser-connected listing workflow paused by user.');
    return this.snapshot();
  }

  resume() {
    if (this.state.status !== 'paused') {
      throw appError(409, 'WORKFLOW_NOT_PAUSED', 'The automation is not paused.');
    }
    this.pauseRequested = false;
    this._set({ status: 'running', detail: 'Resumed by user.' });
    this._wakePauseWaiters();
    this.log('info', 'Listing workflow resumed by user.', { runId: this.state.runId });
    this._record('info', 'workflow_resumed', 'Browser-connected listing workflow resumed by user.');
    return this.snapshot();
  }

  stop() {
    if (!this.state.active || TERMINAL_STATUSES.includes(this.state.status)) {
      throw appError(409, 'WORKFLOW_NOT_RUNNING', 'There is no active automation to stop.');
    }
    this.stopRequested = true;
    this.pauseRequested = false;
    this._wakePauseWaiters();
    const resolve = this.confirmationResolver;
    this.confirmationResolver = null;
    if (resolve) {
      try { resolve({ approved: false, stopped: true }); } catch (err) {}
    }
    this._set({ detail: 'Stopping automation by user…' });
    this.log('info', 'Listing workflow stop requested.', { runId: this.state.runId });
    this._record('warn', 'workflow_stop_requested', 'Browser-connected listing workflow stop requested by user.');
    return this.snapshot();
  }

  confirmPublish(payload) {
    const input = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
    if (this.state.status !== 'awaiting_confirmation' || !this.state.confirmation) {
      throw appError(409, 'CONFIRMATION_REQUIRED', 'There is no listing waiting for your review and confirmation.');
    }
    const token = String(input.confirmationToken || '');
    if (!token || token !== this.state.confirmation.token) {
      throw appError(400, 'INVALID_CONFIRMATION_TOKEN', 'The confirmation token does not match the listing currently awaiting review.');
    }
    const listingNumber = this.state.listingNumber;
    const title = this.state.confirmation.title;
    this._set({
      status: 'publishing',
      stage: 'Publishing listing',
      stageId: 'publish',
      detail: 'Publishing listing ' + listingNumber + ' of ' + this.state.listingTotal + ': ' + title + '…'
    });
    this._record('info', 'workflow_publish_confirmed', 'User reviewed and confirmed publishing listing ' + listingNumber + ' "' + title + '".', { listingNumber });
    const resolve = this.confirmationResolver;
    this.confirmationResolver = null;
    if (resolve) {
      try { resolve({ approved: true }); } catch (err) {}
    }
    return this.snapshot();
  }

  declinePublish(payload) {
    const input = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
    if (this.state.status !== 'awaiting_confirmation' || !this.state.confirmation) {
      throw appError(409, 'CONFIRMATION_REQUIRED', 'There is no listing waiting for your review and confirmation.');
    }
    const token = String(input.confirmationToken || '');
    if (token && token !== this.state.confirmation.token) {
      throw appError(400, 'INVALID_CONFIRMATION_TOKEN', 'The confirmation token does not match the listing currently awaiting review.');
    }
    const resolve = this.confirmationResolver;
    this.confirmationResolver = null;
    this._set({ detail: 'Publishing declined by user — nothing was published.' });
    if (resolve) {
      try { resolve({ approved: false, stopped: false, declined: true }); } catch (err) {}
    }
    return this.snapshot();
  }

  _wakePauseWaiters() {
    const waiters = this.pauseWaiters.splice(0);
    for (const resolve of waiters) {
      try { resolve(); } catch (err) {}
    }
  }

  async _checkpoint() {
    if (this.stopRequested) throw new StopSignal('stopped');
    if (!this.pauseRequested && this.state.status !== 'paused') return;
    if (this.state.status !== 'paused') {
      this._set({ status: 'paused', detail: PAUSE_DETAIL });
    }
    while (this.pauseRequested && !this.stopRequested) {
      await new Promise(resolve => this.pauseWaiters.push(resolve));
    }
    if (this.stopRequested) throw new StopSignal('stopped');
    this._set({ status: 'running', detail: this.state.detail === PAUSE_DETAIL ? 'Resumed by user.' : this.state.detail });
  }

  _sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  async _pageEval(script) {
    if (!this.driver || typeof this.driver.execute !== 'function') {
      throw wfError('BROWSER_UNAVAILABLE', 'The browser panel is not available.');
    }
    try {
      return await this.driver.execute(script);
    } catch (err) {
      if (err && err.workflow) throw err;
      throw wfError('BROWSER_SCRIPT_FAILED', 'The browser panel could not complete a page action: ' + errMsg(err));
    }
  }

  async _waitForPage(script, predicate, timeoutMs, what, errorCode) {
    const started = Date.now();
    let last = null;
    let lastErr = null;
    while (Date.now() - started < timeoutMs) {
      await this._checkpoint();
      const info = await this._syncBrowser();
      const bState = info ? String(info.status || '') : '';
      if (bState === 'sign_in_required') {
        throw wfError('SIGN_IN_REQUIRED', 'Facebook sign-in is required in the browser panel for account ' + this.state.accountId + '. Sign in there through the official Facebook login page, then start the automation again.');
      }
      if (bState === 'blocked') {
        throw wfError('NAVIGATION_BLOCKED', 'Navigation was blocked in the browser panel' + (info && info.error ? ': ' + info.error : '.'));
      }
      try {
        last = await this.driver.execute(script);
        lastErr = null;
        if (predicate(last)) return last;
      } catch (err) {
        last = null;
        lastErr = err;
      }
      await this._sleep(200);
    }
    const reason = (last && last.reason) ? last.reason : (lastErr ? errMsg(lastErr) : '');
    throw wfError(errorCode || 'WORKFLOW_TIMEOUT', 'Timed out waiting for ' + what + (reason ? ' — ' + reason : '') + '.');
  }

  _setStep(index, detail) {
    const step = STEPS[index];
    this._set({
      stage: step.label,
      stageId: step.id,
      completedSteps: index,
      pendingSteps: STEPS.length - index,
      detail: detail || ('Listing ' + this.state.listingNumber + ' of ' + this.state.listingTotal + ' — ' + step.label + '.')
    });
    this.log('info', 'Workflow step started.', { step: step.id, listingNumber: this.state.listingNumber, listingTotal: this.state.listingTotal });
    this._record('info', 'workflow_step_started', 'Listing ' + this.state.listingNumber + '/' + this.state.listingTotal + ': ' + step.label + '.', { step: step.id, listingNumber: this.state.listingNumber });
  }

  _completeStep(index) {
    const step = STEPS[index];
    this._set({
      completedSteps: index + 1,
      pendingSteps: Math.max(0, STEPS.length - (index + 1))
    });
    this.log('ok', 'Workflow step completed.', { step: step.id, listingNumber: this.state.listingNumber });
    this._record('ok', 'workflow_step_completed', 'Listing ' + this.state.listingNumber + '/' + this.state.listingTotal + ' completed: ' + step.label + '.', { step: step.id, listingNumber: this.state.listingNumber });
  }

  async _openCreatePage(listing) {
    const base = this.baseUrl || DEFAULT_FACEBOOK_BASE;
    const url = base + '/marketplace/create/item';
    this._set({ detail: 'Opening ' + url + ' in the browser panel…' });
    let openErr = null;
    try {
      await this.driver.open(listing.accountId, url);
    } catch (err) {
      openErr = err;
    }
    const info = await this._syncBrowser();
    if (openErr) {
      throw wfError('BROWSER_OPEN_FAILED', 'Could not open the create-listing page in the browser panel: ' + errMsg(openErr));
    }
    if (info) {
      if (info.status === 'sign_in_required') {
        throw wfError('SIGN_IN_REQUIRED', 'Facebook sign-in is required in the browser panel for account ' + listing.accountId + '. Sign in there through the official Facebook login page, then start the automation again.');
      }
      if (info.status === 'blocked') {
        throw wfError('NAVIGATION_BLOCKED', 'Navigation was blocked in the browser panel' + (info.error ? ': ' + info.error : '.'));
      }
      if (info.status === 'error') {
        throw wfError('BROWSER_ERROR', 'The browser panel reported an error: ' + (info.error || 'page could not be loaded'));
      }
    }
    const ready = await this._waitForPage(String.raw`(function(){
      ${PAGE_HELPERS}
      var path = String(location.pathname || '');
      var login = !!(document.querySelector('input[name="pass"], input[type="password"], #login_form, form[action*="/login"]')) || /^\/(login|checkpoint|two_step_verification|recover)/i.test(path);
      if (login) return { ok: false, login: true, reason: 'sign-in page' };
      var title = __findField('input', ['title', 'listing title', 'what are you selling']);
      var desc = __findField('textarea', ['description', 'listing description']);
      return { ok: !!title, login: false, title: !!title, desc: !!desc, url: String(location.href || ''), pageTitle: String(document.title || '') };
    })()`, v => v && (v.ok || v.login), this.timeouts.page, 'the Facebook Marketplace create-listing form');
    if (ready.login) {
      throw wfError('SIGN_IN_REQUIRED', 'Facebook sign-in is required in the browser panel for account ' + listing.accountId + '. Sign in there through the official Facebook login page, then start the automation again.');
    }
    if (!ready.title) {
      throw wfError('CREATE_FORM_NOT_FOUND', 'The create-listing form was not found in the browser panel.');
    }
  }

  async _fillInput(names, value, labelText, errorCode) {
    const out = await this._pageEval(String.raw`(function(){
      ${PAGE_HELPERS}
      return __fillField('input', ${JSON.stringify(names)}, ${JSON.stringify(String(value))});
    })()`);
    if (!out || !out.ok) {
      throw wfError(errorCode, 'Could not fill the ' + labelText + ' field on the create-listing form' + (out && out.reason ? ': ' + out.reason : '') + '.');
    }
    if (typeof out.value !== 'string' || out.value !== String(value)) {
      throw wfError(errorCode.replace(/_NOT_FOUND$/, '_NOT_SET'), 'The ' + labelText + ' field did not accept the entered value.');
    }
    return out;
  }

  async _fillTextarea(names, value, labelText, errorCode) {
    const out = await this._pageEval(String.raw`(function(){
      ${PAGE_HELPERS}
      return __fillField('textarea', ${JSON.stringify(names)}, ${JSON.stringify(String(value))});
    })()`);
    if (!out || !out.ok) {
      throw wfError(errorCode, 'Could not fill the ' + labelText + ' field on the create-listing form' + (out && out.reason ? ': ' + out.reason : '') + '.');
    }
    if (typeof out.value !== 'string' || out.value !== String(value)) {
      throw wfError(errorCode.replace(/_NOT_FOUND$/, '_NOT_SET'), 'The ' + labelText + ' field did not accept the entered value.');
    }
    return out;
  }

  async _selectField(names, value, labelText, errorCode) {
    const want = String(value).replace(/\s+/g, ' ').trim().toLowerCase();
    const out = await this._pageEval(String.raw`(function(){
      ${PAGE_HELPERS}
      return __fillField('select', ${JSON.stringify(names)}, ${JSON.stringify(String(value))});
    })()`);
    if (out && out.ok && String(out.rawValue || '') !== '') {
      const got = String(out.value || '').replace(/\s+/g, ' ').trim().toLowerCase();
      if (got === want || got.indexOf(want) >= 0) return out;
      throw wfError(errorCode.replace(/_NOT_FOUND$/, '_NOT_SET'), 'The ' + labelText + ' selector did not apply "' + value + '" (selected: ' + (out.value || out.rawValue) + ').');
    }
    const opened = await this._pageEval(String.raw`(function(){
      ${PAGE_HELPERS}
      return __openCombo(${JSON.stringify(names)});
    })()`);
    if (!opened || !opened.ok) {
      throw wfError(errorCode, 'Could not find the ' + labelText + ' selector on the create-listing form' + (out && out.reason ? ': ' + out.reason : '') + '.');
    }
    const picked = await this._waitForPage(String.raw`(function(){
      ${PAGE_HELPERS}
      return __clickOption(${JSON.stringify(String(value))});
    })()`, v => v && (v.ok || v.failed), Math.min(this.timeouts.page, 6000), 'the ' + labelText + ' option "' + value + '" to appear', errorCode);
    if (!picked || !picked.ok) {
      throw wfError(errorCode, 'The ' + labelText + ' option "' + value + '" could not be selected' + (picked && picked.reason ? ': ' + picked.reason : '') + '.');
    }
    return picked;
  }

  async _attachPictures(listing) {
    const tagged = await this._pageEval(String.raw`(function(){
      ${PAGE_HELPERS}
      var inputs = Array.prototype.slice.call(document.querySelectorAll('input[type="file"]'));
      if (!inputs.length) return { ok: false, reason: 'no file input on page' };
      var pick = null;
      for (var i = 0; i < inputs.length; i++) {
        var inp = inputs[i];
        var acc = String(inp.getAttribute('accept') || '').toLowerCase();
        if (acc.indexOf('image') >= 0 || inp.multiple) { pick = inp; break; }
      }
      if (!pick) pick = inputs[inputs.length - 1];
      pick.setAttribute('data-hj-workflow-file-input', '1');
      return { ok: true, count: inputs.length };
    })()`);
    if (!tagged || !tagged.ok) {
      throw wfError('PICTURE_INPUT_NOT_FOUND', 'Could not find the picture upload field on the create-listing form' + (tagged && tagged.reason ? ': ' + tagged.reason : '') + '.');
    }
    if (!this.driver || typeof this.driver.setFileInput !== 'function') {
      throw wfError('BROWSER_UNAVAILABLE', 'The browser panel cannot attach files.');
    }
    try {
      await this.driver.setFileInput('[data-hj-workflow-file-input="1"]', listing.imageFiles);
    } catch (err) {
      if (err && err.workflow) throw err;
      throw wfError(err && err.code === 'FILE_INPUT_NOT_FOUND' ? 'PICTURE_INPUT_NOT_FOUND' : 'PICTURE_ATTACH_FAILED', 'The pictures could not be attached in the browser panel: ' + errMsg(err));
    }
    const check = await this._waitForPage(String.raw`(function(){
      ${PAGE_HELPERS}
      var inp = document.querySelector('[data-hj-workflow-file-input="1"]');
      if (!inp) return { ok: false, files: 0, reason: 'file input disappeared' };
      var n = inp.files ? inp.files.length : 0;
      return { ok: n >= 1, files: n, reason: 'file input still reports ' + n + ' file(s)' };
    })()`, v => v && v.ok, this.timeouts.page, 'the attached pictures to appear on the form', 'PICTURE_ATTACH_FAILED');
    if ((Number(check.files) || 0) !== listing.imageFiles.length) {
      throw wfError('PICTURE_ATTACH_MISMATCH', 'Expected ' + listing.imageFiles.length + ' picture(s) to be attached, but the page reports ' + (Number(check.files) || 0) + '.');
    }
  }

  async _saveDraft(listing) {
    const clicked = await this._pageEval(String.raw`(function(){
      ${PAGE_HELPERS}
      return __clickByText(['save draft', 'save as draft', 'save draft listing'], 'form');
    })()`);
    if (!clicked || !clicked.ok) {
      throw wfError('SAVE_DRAFT_BUTTON_NOT_FOUND', 'Could not find the Save Draft button on the create-listing form.');
    }
    let confirmed;
    try {
      confirmed = await this._waitForPage(String.raw`(function(){
        ${PAGE_HELPERS}
        var mark = document.querySelector('[data-testid="draft-status"], #draftStatus, [data-testid="save-status"]');
        if (mark) {
          var t = String(mark.textContent || '').replace(/\s+/g, ' ').trim();
          var st = __norm(mark.getAttribute('data-state') || '');
          if (st === 'error' || /\b(failed|error)\b/i.test(t)) return { ok: false, failed: true, reason: 'Facebook reported an error while saving the draft' + (t ? ': ' + t : '') + '.' };
          if (!/\b(not saved|unsaved)\b/i.test(t) && (st === 'saved' || /\bsaved\b/i.test(t))) return { ok: true, marker: t };
        }
        var alerts = Array.prototype.slice.call(document.querySelectorAll('[role="alert"], [data-testid="error"], .error')).map(function(n){ return String(n.innerText || n.textContent || '').replace(/\s+/g, ' ').trim(); }).filter(Boolean);
        var body = String(document.body ? document.body.innerText : '');
        if (/\b(draft failed|could not save|failed to save|couldn't save|something went wrong|please try again)\b/i.test(body)) {
          return { ok: false, failed: true, reason: 'Facebook reported an error while saving the draft' + (alerts.length ? ': ' + alerts[0].slice(0, 200) : '') + '.' };
        }
        if (/\b(draft saved|saved as draft|saved to drafts|listing saved|draft saved successfully)\b/i.test(body)) return { ok: true, marker: 'Draft saved' };
        return { ok: false, pending: true, reason: 'Waiting for Facebook to confirm the draft was saved' + (alerts.length ? ': ' + alerts[0].slice(0, 200) : '') };
      })()`, v => v && (v.ok || v.failed), this.timeouts.draft, 'Facebook to confirm the draft was saved', 'DRAFT_SAVE_UNVERIFIED');
    } catch (err) {
      if (err && err.code === 'DRAFT_SAVE_UNVERIFIED') {
        throw wfError('DRAFT_SAVE_UNVERIFIED', 'The Save Draft button was clicked, but Facebook did not confirm the draft was saved in time. Check the browser panel before continuing.');
      }
      throw err;
    }
    if (!confirmed.ok) {
      throw wfError('DRAFT_SAVE_FAILED', confirmed.reason || 'Facebook did not save the draft.');
    }
  }

  async _continueToLocation(listing) {
    const clicked = await this._pageEval(String.raw`(function(){
      ${PAGE_HELPERS}
      return __clickByText(['continue', 'next', 'continue to location', 'next: location'], 'form');
    })()`);
    if (!clicked || !clicked.ok) {
      throw wfError('CONTINUE_BUTTON_NOT_FOUND', 'Could not find the Continue button that opens the location step on the create-listing form.');
    }
    const located = await this._waitForPage(String.raw`(function(){
      ${PAGE_HELPERS}
      var el = __findField('input', ['location', 'city', 'location name']);
      return { ok: !!el, reason: 'location field not visible yet' };
    })()`, v => v && v.ok, this.timeouts.page, 'the Location field after Continue', 'LOCATION_FIELD_NOT_FOUND');
    if (!located || !located.ok) {
      throw wfError('LOCATION_FIELD_NOT_FOUND', 'The Location field did not appear after clicking Continue.');
    }
    await this._fillInput(['location', 'city', 'location name'], listing.location, 'Location', 'LOCATION_FIELD_NOT_FOUND');
  }

  _waitForConfirmation() {
    return new Promise(resolve => {
      this.confirmationResolver = resolve;
    });
  }

  async _publishAndVerify(listing) {
    const clicked = await this._pageEval(String.raw`(function(){
      ${PAGE_HELPERS}
      var direct = document.querySelector('#publishListing, [data-testid="publish-listing"]');
      if (direct && __visible(direct)) {
        var label = __norm(direct.innerText || direct.textContent || 'publish');
        direct.click();
        return { ok: true, label: label };
      }
      return __clickByText(['publish listing', 'publish', 'post', 'list on marketplace'], 'form');
    })()`);
    if (!clicked || !clicked.ok) {
      throw wfError('PUBLISH_BUTTON_NOT_FOUND', 'The Publish button could not be found on the review page. Your confirmation was received, but nothing was published.');
    }
    let outcome;
    try {
      outcome = await this._waitForPage(String.raw`(function(){
        ${PAGE_HELPERS}
        var mark = document.querySelector('[data-testid="publish-status"], #publishStatus');
        if (mark) {
          var st = __norm(mark.getAttribute('data-state') || '');
          var text = String(mark.textContent || '').replace(/\s+/g, ' ').trim();
          if (st === 'published' || /\b(published successfully|your listing is live|listing is published|your listing has been published|you're all set)\b/i.test(text)) return { ok: true, published: true, message: text || 'Published' };
          if (st === 'error' || /\b(couldn't publish|could not publish|failed to publish|something went wrong|error)\b/i.test(text)) return { ok: false, failed: true, message: text || 'Facebook reported a publishing error' };
        }
        var body = String(document.body ? document.body.innerText : '').replace(/\s+/g, ' ');
        if (/\b(your listing is live|listing published|published successfully|your listing has been published)\b/i.test(body)) return { ok: true, published: true, message: 'Published' };
        if (/\b(couldn't publish|could not publish|failed to publish|something went wrong)\b/i.test(body)) return { ok: false, failed: true, message: 'Facebook reported a publishing error' };
        return { ok: false, pending: true, reason: 'Waiting for Facebook to confirm the listing was published' };
      })()`, v => v && (v.ok || v.failed), this.timeouts.publish, 'Facebook to confirm the published listing', 'PUBLISH_UNVERIFIED');
    } catch (err) {
      if (err && err.code === 'PUBLISH_UNVERIFIED') {
        throw wfError('PUBLISH_UNVERIFIED', 'The Publish button was clicked, but Facebook did not confirm the listing was published in time. Check the browser panel — nothing is recorded as published until Facebook confirms it.');
      }
      throw err;
    }
    if (!outcome.ok) {
      throw wfError('PUBLISH_FAILED', 'Facebook did not publish the listing: ' + (outcome.message || 'unknown error'));
    }
    return outcome;
  }

  async _runListing(listing, index, listings) {
    const total = listings.length;
    const listingNumber = index + 1;

    this._set({
      listingNumber,
      currentListing: {
        listingNumber,
        listingId: listing.listingId || '',
        title: listing.title,
        price: listing.price,
        category: listing.category,
        condition: listing.condition,
        location: listing.location,
        imagesCount: listing.imageFiles.length
      },
      results: this.state.results
    });
    this._track(listing, { status: 'processing' });

    await this._checkpoint();
    this._setStep(0, 'Opening the official Facebook Marketplace create-listing page for "' + listing.title + '"…');
    await this._openCreatePage(listing);
    this._completeStep(0);

    await this._checkpoint();
    this._setStep(1, 'Entering the title…');
    await this._fillInput(['title', 'listing title', 'what are you selling'], listing.title, 'Title', 'TITLE_FIELD_NOT_FOUND');
    this._completeStep(1);

    await this._checkpoint();
    this._setStep(2, 'Entering the description…');
    await this._fillTextarea(['description', 'listing description', 'describe your item'], listing.description, 'Description', 'DESCRIPTION_FIELD_NOT_FOUND');
    this._completeStep(2);

    await this._checkpoint();
    this._setStep(3, 'Entering the price…');
    await this._fillInput(['price', 'listing price'], listing.price, 'Price', 'PRICE_FIELD_NOT_FOUND');
    this._completeStep(3);

    await this._checkpoint();
    this._setStep(4, 'Selecting the category…');
    await this._selectField(['category', 'listing category'], listing.category, 'Category', 'CATEGORY_FIELD_NOT_FOUND');
    this._completeStep(4);

    await this._checkpoint();
    this._setStep(5, 'Selecting the condition…');
    await this._selectField(['condition', 'item condition', 'listing condition'], listing.condition, 'Condition', 'CONDITION_FIELD_NOT_FOUND');
    this._completeStep(5);

    await this._checkpoint();
    this._setStep(6, 'Attaching ' + listing.imageFiles.length + ' picture(s)…');
    await this._attachPictures(listing);
    this._completeStep(6);

    await this._checkpoint();
    this._setStep(7, 'Saving the draft on Facebook Marketplace…');
    await this._saveDraft(listing);
    this._completeStep(7);

    await this._checkpoint();
    this._setStep(8, 'Continuing to the location step…');
    await this._continueToLocation(listing);
    this._completeStep(8);

    await this._checkpoint();
    this._setStep(9, 'Listing ' + listingNumber + ' of ' + total + ' is ready for your review in the browser panel. Confirm before anything is published.');
    const info = await this._driverCurrent();
    const token = crypto.randomUUID();
    const confirmation = {
      token,
      listingNumber,
      title: listing.title,
      description: listing.description,
      price: listing.price,
      category: listing.category,
      condition: listing.condition,
      location: listing.location,
      imagesCount: listing.imageFiles.length,
      reviewUrl: info && info.url ? String(info.url) : ''
    };
    this._set({
      status: 'awaiting_confirmation',
      stage: STEPS[9].label,
      stageId: STEPS[9].id,
      confirmation,
      detail: 'Review listing ' + listingNumber + ' of ' + total + ' in the browser panel, then click Confirm & Publish or Decline.'
    });
    this._record('info', 'workflow_awaiting_confirmation', 'Listing ' + listingNumber + ' "' + listing.title + '" is ready — waiting for user review and confirmation before publishing.', { listingNumber });
    const decision = await this._waitForConfirmation();
    if (decision && decision.stopped) throw new StopSignal('stopped');
    if (!decision || !decision.approved) {
      this.state.results.push({ listingNumber, title: listing.title, status: 'declined', message: 'Publishing declined by user after review.' });
      this._record('warn', 'workflow_publish_declined', 'User declined to publish listing ' + listingNumber + ' "' + listing.title + '". Nothing was published.', { listingNumber });
      this._track(listing, { status: 'draft' });
      throw new StopSignal('declined');
    }

    await this._checkpoint();
    this._set({
      status: 'publishing',
      stage: 'Publishing listing',
      stageId: 'publish',
      confirmation: null,
      detail: 'Publishing listing ' + listingNumber + ' of ' + total + ': ' + listing.title + '…'
    });
    const outcome = await this._publishAndVerify(listing);
    const after = await this._driverCurrent();
    this._completeStep(9);

    const published = {
      listingNumber,
      title: listing.title,
      price: listing.price,
      category: listing.category,
      condition: listing.condition,
      location: listing.location,
      imagesCount: listing.imageFiles.length,
      status: 'published',
      message: (outcome && outcome.message) || 'Published',
      url: after && after.url ? String(after.url) : '',
      publishedAt: new Date().toISOString()
    };
    this.state.results.push({ listingNumber, title: listing.title, status: 'published', message: published.message, url: published.url });
    this._set({
      completedTasks: Math.min(total, this.state.completedTasks + 1),
      pendingTasks: Math.max(0, total - Math.min(total, this.state.completedTasks + 1)),
      lastPublished: published,
      confirmation: null,
      detail: 'Listing ' + listingNumber + ' of ' + total + ' "' + listing.title + '" was published and confirmed by Facebook.'
    });
    this.log('info', 'Listing published.', { runId: this.state.runId, listingNumber, total });
    this._record('ok', 'workflow_listing_published', 'Listing ' + listingNumber + '/' + total + ' "' + listing.title + '" published on Facebook Marketplace.', { listingNumber, total });
    this._track(listing, { status: 'published', url: published.url });
  }

  async _run(runId, listings) {
    const total = listings.length;
    let current = null;
    try {
      for (let i = 0; i < listings.length; i++) {
        if (this.state.runId !== runId) return;
        current = listings[i];
        await this._runListing(listings[i], i, listings);
        current = null;
      }
      if (this.state.runId !== runId) return;
      this._set({
        status: 'completed',
        stage: 'Completed',
        stageId: null,
        completedSteps: STEPS.length,
        pendingSteps: 0,
        completedTasks: total,
        pendingTasks: 0,
        confirmation: null,
        error: '',
        detail: 'Published ' + total + ' of ' + total + ' listing(s) on Facebook Marketplace and confirmed by Facebook.',
        finishedAt: new Date().toISOString()
      });
      this.log('info', 'Listing workflow completed.', { runId, published: total });
      this._record('ok', 'workflow_completed', 'Browser-connected listing workflow completed — ' + total + ' listing(s) published.', { published: total });
    } catch (err) {
      if (this.state.runId !== runId) return;
      const stopped = err instanceof StopSignal || (err && err.name === 'StopSignal');
      if (stopped) {
        const declined = err.stopReason === 'declined';
        const detail = declined
          ? 'Publishing declined by the user after review — nothing was published.'
          : 'Automation stopped by user.';
        this._set({
          status: 'stopped',
          stage: declined ? 'Publishing declined by user' : 'Stopped by user',
          stageId: null,
          confirmation: null,
          detail,
          error: '',
          pendingTasks: Math.max(0, total - this.state.completedTasks),
          finishedAt: new Date().toISOString()
        });
        this.log('info', 'Listing workflow stopped.', { runId, reason: err.stopReason || 'stopped' });
        this._record('warn', declined ? 'workflow_publish_declined' : 'workflow_stopped', declined ? 'Listing workflow stopped: user declined publishing after review.' : 'Listing workflow stopped by user.', { listingNumber: this.state.listingNumber, total });
        if (!declined && current) this._track(current, { status: 'draft' });
      } else {
        const message = errMsg(err);
        this._set({
          status: 'error',
          stage: 'Error',
          confirmation: null,
          error: message,
          detail: message,
          pendingTasks: Math.max(0, total - this.state.completedTasks),
          finishedAt: new Date().toISOString()
        });
        this.log('error', 'Listing workflow failed.', { runId, error: message, code: err && err.code });
        this._recordError('workflow_failed', err, { listingNumber: this.state.listingNumber, total });
        if (current) this._track(current, { status: 'failed', errorCode: (err && err.code) || 'WORKFLOW_ERROR', errorMessage: message });
      }
    } finally {
      this.confirmationResolver = null;
      this.pauseWaiters = [];
      cleanupDir(path.join(this.tmpRoot, runId));
    }
  }

  shutdown() {
    if (this._closed) return;
    this._closed = true;
    this.stopRequested = true;
    this.pauseRequested = false;
    this._wakePauseWaiters();
    const resolve = this.confirmationResolver;
    this.confirmationResolver = null;
    if (resolve) {
      try { resolve({ approved: false, stopped: true }); } catch (err) {}
    }
    cleanupDir(this.tmpRoot);
  }
}

function createListingWorkflowService(options = {}) {
  return new ListingWorkflowService(options);
}

module.exports = {
  TASK_NAME,
  STEPS,
  CONDITION_OPTIONS,
  MAX_LISTINGS,
  MAX_IMAGES,
  ListingWorkflowService,
  createListingWorkflowService,
  toTaskWindowState,
  browserStatusLabel,
  normalizeListingInput
};
