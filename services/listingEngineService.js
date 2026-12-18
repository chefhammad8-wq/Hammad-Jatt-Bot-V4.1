'use strict';

const crypto = require('crypto');
const { appError, badRequest, notFound, conflict } = require('../utils/errors');
const { isPlainObject } = require('../utils/validation');
const { TASK_NAMES } = require('./publishingService');

const MARKETPLACE_CREATE_URL = 'https://www.facebook.com/marketplace/create/item';
const LISTING_MAX_BATCH = 100;
const MAX_IMAGES = 10;
const MAX_IMAGE_URL_CHARS = 1000;
const MAX_IMAGE_DATA_CHARS = 2800000;
const LISTING_CATEGORIES = ['Furniture', 'Household', 'Tools', 'Electronics', 'Car Parts', 'Auto Parts', 'Clothing', 'Vehicles', 'Property', 'Sports & Outdoors', 'Toys & Games', 'Home & Garden', 'Other'];
const CONDITION_OPTIONS = ['New', 'Used - Like New', 'Used - Good', 'Used - Fair'];
const QUEUE_STATUSES = ['draft', 'queued', 'processing', 'published', 'manual_required', 'published_manually', 'failed', 'cancelled'];
const DRAFT_TASK = TASK_NAMES.includes('Prepare Listing Drafts') ? 'Prepare Listing Drafts' : TASK_NAMES[0];
const FATAL_PUBLISH_CODES = ['PUBLISHING_NOT_CONFIGURED', 'PUBLISHING_NOT_AUTHORIZED', 'PUBLISHING_TOKEN_EXPIRED', 'PUBLISHING_UNREACHABLE', 'PUBLISHING_UNAVAILABLE'];

function cleanText(value, max) {
  if (value === undefined || value === null) return '';
  const text = String(value).trim();
  return text.length > max ? text.slice(0, max) : text;
}

function nowIso() {
  return new Date().toISOString();
}

function newId(prefix) {
  return prefix + '_' + Date.now().toString(36) + '_' + crypto.randomBytes(4).toString('hex');
}

function sanitizeImages(value) {
  let list = [];
  if (value === undefined || value === null || value === '') list = [];
  else if (typeof value === 'string') list = value.split(/\r?\n|,/);
  else if (Array.isArray(value)) list = value;
  else throw badRequest('Images must be a list of image URLs or uploaded image files.', 'VALIDATION_ERROR', { field: 'images' });
  const out = [];
  for (const raw of list) {
    let item = raw;
    if (isPlainObject(item)) item = item.url || item.dataUrl || item.src || '';
    if (typeof item !== 'string') throw badRequest('Each image must be an http(s) URL or a PNG, JPEG or WEBP image.', 'VALIDATION_ERROR', { field: 'images' });
    const text = item.trim();
    if (!text) continue;
    if (/^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(text)) {
      if (text.length > MAX_IMAGE_DATA_CHARS) throw badRequest('An uploaded image is too large (max about 2 MB per image).', 'VALIDATION_ERROR', { field: 'images' });
      out.push(text);
    } else {
      let url;
      try { url = new URL(text); } catch (err) { url = null; }
      if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:') || text.length > MAX_IMAGE_URL_CHARS) {
        throw badRequest('Each image must be an http(s) URL or a PNG, JPEG or WEBP image.', 'VALIDATION_ERROR', { field: 'images' });
      }
      out.push(url.toString());
    }
    if (out.length > MAX_IMAGES) throw badRequest('A listing can have at most ' + MAX_IMAGES + ' images.', 'VALIDATION_ERROR', { field: 'images' });
  }
  return out;
}

function sanitizePrice(value) {
  const raw = cleanText(value, 40);
  if (!raw) return '';
  const m = raw.replace(/,/g, '').match(/^\$?\s*(\d{1,9}(?:\.\d{1,2})?)$/);
  if (!m) throw badRequest('Price must be a number such as 25 or 25.50.', 'VALIDATION_ERROR', { field: 'price' });
  return m[1];
}

function sanitizeItem(raw, position) {
  if (!isPlainObject(raw)) throw badRequest('Listing #' + position + ' must be an object.', 'VALIDATION_ERROR', { field: 'items' });
  const title = cleanText(raw.title !== undefined && raw.title !== null && String(raw.title).trim() !== '' ? raw.title : raw.name, 200);
  if (!title) throw badRequest('Listing #' + position + ' needs a title.', 'VALIDATION_ERROR', { field: 'items' });
  let price = '';
  let images = [];
  try { price = sanitizePrice(raw.price); } catch (err) { throw badRequest('Listing #' + position + ': ' + err.message, 'VALIDATION_ERROR', { field: 'price' }); }
  try { images = sanitizeImages(raw.images); } catch (err) { throw badRequest('Listing #' + position + ': ' + err.message, 'VALIDATION_ERROR', { field: 'images' }); }
  const tags = Array.isArray(raw.tags) ? raw.tags.map(t => cleanText(t, 40)).filter(Boolean).slice(0, 8).join(', ').slice(0, 300) : cleanText(raw.tags, 300);
  return {
    position,
    title,
    description: cleanText(raw.description, 4000),
    price,
    category: cleanText(raw.category, 80),
    condition: cleanText(raw.condition, 40),
    location: cleanText(raw.location !== undefined && raw.location !== null && String(raw.location).trim() !== '' ? raw.location : raw.zip, 200),
    tags,
    images
  };
}

function normalizeCondition(value) {
  const raw = cleanText(value, 40);
  if (!raw) return '';
  const hit = CONDITION_OPTIONS.find(c => c.toLowerCase() === raw.toLowerCase());
  return hit || '';
}

function draftKeyOf(it) {
  const norm = v => String(v === undefined || v === null ? '' : v).toLowerCase().replace(/\s+/g, ' ').trim();
  const priceRaw = String(it && it.price !== undefined && it.price !== null ? it.price : '').replace(/[,$\s]/g, '');
  const price = /^\d+(\.\d+)?$/.test(priceRaw) ? String(Number(priceRaw)) : priceRaw;
  return [norm(it && it.title), price, norm(it && it.category), norm(it && it.condition), norm(it && it.location)].join('|');
}

function validateDraftInput(raw, opts) {
  const o = opts || {};
  const partial = !!o.partial;
  const has = k => raw[k] !== undefined;
  const out = {};
  if (!partial || has('title')) {
    const title = cleanText(raw.title, 200);
    if (!title) throw badRequest('Title is required.', 'VALIDATION_ERROR', { field: 'title' });
    out.title = title;
  }
  if (!partial || has('description')) {
    const description = cleanText(raw.description, 4000);
    if (!description) throw badRequest('Description is required.', 'VALIDATION_ERROR', { field: 'description' });
    out.description = description;
  }
  if (!partial || has('price')) {
    const price = sanitizePrice(raw.price);
    if (!price) throw badRequest('Price is required.', 'VALIDATION_ERROR', { field: 'price' });
    if (!(Number(price) > 0)) throw badRequest('Price must be greater than 0.', 'VALIDATION_ERROR', { field: 'price' });
    out.price = price;
  }
  if (!partial || has('category')) {
    const category = cleanText(raw.category, 80);
    if (!category) throw badRequest('Category is required.', 'VALIDATION_ERROR', { field: 'category' });
    out.category = category;
  }
  if (!partial || has('condition')) {
    if (!cleanText(raw.condition, 40)) throw badRequest('Condition is required.', 'VALIDATION_ERROR', { field: 'condition' });
    const condition = normalizeCondition(raw.condition);
    if (!condition) throw badRequest('Condition must be one of: ' + CONDITION_OPTIONS.join(', ') + '.', 'VALIDATION_ERROR', { field: 'condition' });
    out.condition = condition;
  }
  if (!partial || has('location')) {
    const src = raw.location !== undefined && raw.location !== null && String(raw.location).trim() !== '' ? raw.location : raw.zip;
    const location = cleanText(src, 200);
    if (!location) throw badRequest('Location is required.', 'VALIDATION_ERROR', { field: 'location' });
    out.location = location;
  }
  if (!partial || has('tags')) {
    out.tags = Array.isArray(raw.tags) ? raw.tags.map(t => cleanText(t, 40)).filter(Boolean).slice(0, 8).join(', ').slice(0, 300) : cleanText(raw.tags, 300);
  }
  if (!partial || has('images')) {
    out.images = sanitizeImages(raw.images);
  }
  return out;
}

function duplicateError(existing) {
  const err = conflict('A duplicate draft already exists — #' + existing.position + ' "' + existing.title + '" (same title, price, category, condition and location). Change one of those fields or allow duplicate drafts.', 'DUPLICATE_LISTING');
  err.details = {
    field: 'title',
    duplicate: { id: existing.id, position: existing.position, title: existing.title, status: existing.status }
  };
  return err;
}

function countItems(items) {
  const c = { total: items.length, drafts: 0, published: 0, failed: 0, manualRequired: 0, publishedManually: 0, cancelled: 0, queued: 0, processing: 0 };
  for (const it of items) {
    if (it.status === 'draft') c.drafts += 1;
    else if (it.status === 'published') c.published += 1;
    else if (it.status === 'failed') c.failed += 1;
    else if (it.status === 'manual_required') c.manualRequired += 1;
    else if (it.status === 'published_manually') c.publishedManually += 1;
    else if (it.status === 'cancelled') c.cancelled += 1;
    else if (it.status === 'processing') c.processing += 1;
    else c.queued += 1;
  }
  c.processed = c.published + c.failed + c.manualRequired + c.publishedManually + c.cancelled;
  c.pending = c.queued + c.processing;
  c.percent = c.total ? Math.min(100, Math.round((c.processed / c.total) * 100)) : 0;
  return c;
}

function deriveFinalStatus(c) {
  const publishedTotal = c.published + c.publishedManually + c.manualRequired;
  if (c.failed > 0) return publishedTotal > 0 ? 'completed_with_errors' : 'failed';
  if (c.manualRequired > 0) return 'manual_required';
  if (c.cancelled > 0) return publishedTotal > 0 ? 'completed_with_errors' : 'cancelled';
  if (c.drafts > 0 && c.drafts === c.total) return 'draft';
  if (c.total > 0 && c.published + c.publishedManually === c.total) return 'completed';
  return 'completed';
}

function buildBatchMessage(status, c, info, items, integration) {
  const name = info && info.accountName ? ' using ' + info.accountName : '';
  const integ = integration || (info && info.integration) || 'custom';
  if (status === 'draft') return c.drafts === 1 ? 'Saved 1 listing draft.' : 'Saved ' + c.drafts + ' listing drafts.';
  if (status === 'completed') {
    if (c.published > 0) {
      let msg = 'Published ' + c.published + ' of ' + c.total + ' listing(s) through "' + integ + '"' + name + '.';
      if (c.publishedManually > 0) msg += ' ' + c.publishedManually + ' more marked as published manually.';
      return msg;
    }
    return 'All ' + c.total + ' listing(s) marked as published manually.';
  }
  if (status === 'manual_required') {
    return 'Authorized Facebook Marketplace publishing API is not available on this PC, so nothing was published automatically. ' + c.manualRequired + ' prepared listing draft(s) are ready for Manual Publish.';
  }
  if (status === 'failed' || status === 'completed_with_errors') {
    let msg = 'Published ' + c.published + ' of ' + c.total + ' listing(s); ' + c.failed + ' failed.';
    if (c.manualRequired > 0) msg += ' ' + c.manualRequired + ' ready for manual publishing.';
    if (c.publishedManually > 0) msg += ' ' + c.publishedManually + ' marked as published manually.';
    if (c.cancelled > 0) msg += ' ' + c.cancelled + ' not attempted.';
    const first = items.find(it => it.status === 'failed' && it.errorMessage);
    if (first) msg += ' First error (' + first.position + ' — ' + first.title + '): ' + first.errorMessage;
    return msg;
  }
  if (status === 'cancelled') return 'Batch cancelled. ' + c.cancelled + ' listing(s) were not processed.';
  return 'Processing ' + c.processed + ' of ' + c.total + '…';
}

class ListingEngineService {
  constructor(options = {}) {
    this.repos = options.repos || null;
    this.reports = options.reports || null;
    this.logger = options.logger || null;
    this.ai = options.ai || null;
    this.publishing = options.publishing || null;
    this.auth = options.auth || null;
    this.openExternal = typeof options.openExternal === 'function' ? options.openExternal : null;
    this._running = new Map();
    this._cancel = new Set();
    this._closed = false;
  }

  _record(level, action, entityId, message, details) {
    if (!this.reports || typeof this.reports.record !== 'function') return null;
    try {
      return this.reports.record({
        level,
        category: 'listing',
        action,
        entityType: 'listing',
        entityId: entityId || null,
        message,
        details: details || null
      });
    } catch (err) {
      return null;
    }
  }

  _ctxInfo() {
    let integration = 'custom';
    let aiConfigured = false;
    try {
      const ps = this.publishing && typeof this.publishing.status === 'function' ? this.publishing.status() : null;
      if (ps && ps.integration) integration = ps.integration;
    } catch (err) { integration = 'custom'; }
    try {
      const as = this.ai && typeof this.ai.status === 'function' ? this.ai.status() : null;
      aiConfigured = !!(as && as.configured);
    } catch (err) { aiConfigured = false; }
    return { integration, aiConfigured, accountName: '' };
  }

  _applyCounts(batch, c) {
    batch.total = c.total;
    batch.processed = c.processed;
    batch.published = c.published;
    batch.failed = c.failed;
    batch.manualRequired = c.manualRequired;
    batch.publishedManually = c.publishedManually;
    batch.cancelled = c.cancelled;
    return batch;
  }

  _updateBatchProgress(batchId, ctx) {
    const batch = this.repos.listingBatches.get(batchId);
    if (!batch) return null;
    const items = this.repos.listingQueue.listByBatch(batchId);
    const c = countItems(items);
    this._applyCounts(batch, c);
    batch.status = 'running';
    batch.updatedAt = nowIso();
    batch.message = buildBatchMessage('running', c, ctx, items, ctx && ctx.integration);
    return this.repos.listingBatches.update(batch);
  }

  _finalizeBatch(batchId, ctx) {
    const batch = this.repos.listingBatches.get(batchId);
    if (!batch) return null;
    let items = this.repos.listingQueue.listByBatch(batchId);
    const now = nowIso();
    for (const it of items) {
      if (it.status === 'queued' || it.status === 'processing') {
        const reason = this._closed ? 'Not attempted: the listing engine was shut down.' : 'Not attempted: the batch was cancelled.';
        this.repos.listingQueue.update(Object.assign({}, it, { status: 'cancelled', errorCode: 'BATCH_CANCELLED', errorMessage: reason, updatedAt: now }));
      }
    }
    items = this.repos.listingQueue.listByBatch(batchId);
    const c = countItems(items);
    const info = ctx || this._ctxInfo();
    const status = deriveFinalStatus(c);
    this._applyCounts(batch, c);
    batch.status = status;
    batch.currentPosition = null;
    batch.currentTitle = '';
    batch.updatedAt = now;
    batch.finishedAt = now;
    batch.message = buildBatchMessage(status, c, info, items, info.integration);
    return this.repos.listingBatches.update(batch);
  }

  _markRemainingCancelled(batchId, message) {
    const items = this.repos.listingQueue.listByBatch(batchId);
    const now = nowIso();
    let count = 0;
    for (const it of items) {
      if (it.status === 'queued') {
        this.repos.listingQueue.update(Object.assign({}, it, { status: 'cancelled', errorCode: 'BATCH_STOPPED', errorMessage: message, updatedAt: now }));
        count += 1;
      }
    }
    return count;
  }

  enqueueBatch(payload) {
    if (!isPlainObject(payload)) throw badRequest('Request payload must be an object.', 'VALIDATION_ERROR');
    const task = typeof payload.task === 'string' && TASK_NAMES.includes(payload.task) ? payload.task : '';
    if (!task) throw badRequest('A supported listing task is required.', 'VALIDATION_ERROR', { field: 'task' });
    if (!Array.isArray(payload.items)) throw badRequest('items must be a list of listing drafts.', 'VALIDATION_ERROR', { field: 'items' });
    if (!payload.items.length) throw badRequest('The selected file contained no listings.', 'VALIDATION_ERROR', { field: 'items' });
    const accountId = cleanText(payload.accountId, 80);
    const limited = payload.items.slice(0, LISTING_MAX_BATCH);
    const skipped = payload.items.length - limited.length;
    const sanitized = limited.map((raw, i) => sanitizeItem(raw, i + 1));
    const now = nowIso();
    const batchId = newId('lb');
    const batch = this.repos.listingBatches.insert({
      id: batchId, task, accountId, status: 'queued', total: sanitized.length, processed: 0,
      published: 0, failed: 0, manualRequired: 0, publishedManually: 0, cancelled: 0,
      currentPosition: null, currentTitle: '', message: 'Queued ' + sanitized.length + ' listing(s) for ' + task + '.',
      createdAt: now, updatedAt: now, finishedAt: null
    });
    const items = sanitized.map((it) => this.repos.listingQueue.insert({
      id: newId('lq'), batchId, task, position: it.position, title: it.title, description: it.description,
      price: it.price, category: it.category, condition: it.condition, location: it.location, tags: it.tags,
      images: it.images, sourceTitle: it.title, sourceDescription: it.description,
      aiMode: null, aiProvider: null, aiModel: null, status: 'queued', remoteId: null, manualUrl: null,
      errorCode: null, errorMessage: null, attempts: 0, createdAt: now, updatedAt: now, publishedAt: null
    }));
    this._record('info', 'listing_batch_created', batchId,
      'Queued ' + sanitized.length + ' listing(s) for ' + task + (skipped ? ' (' + skipped + ' over the ' + LISTING_MAX_BATCH + '-listing limit ignored).' : '.'),
      { task, total: sanitized.length, skipped });
    return { batch, items, skipped };
  }

  _allQueueItems() {
    if (typeof this.repos.listingQueue.listAll === 'function') return this.repos.listingQueue.listAll();
    return this.repos.listingQueue.listRecent({ limit: 500 }).items;
  }

  _findDuplicate(candidate, excludeId) {
    const key = draftKeyOf(candidate);
    if (!String(candidate && candidate.title || '').trim()) return null;
    const items = this._allQueueItems();
    const match = items.find(it => it.id !== excludeId && it.status !== 'cancelled' && draftKeyOf(it) === key);
    return match || null;
  }

  _nextDraftPosition() {
    return this._allQueueItems().reduce((max, it) => Math.max(max, Number(it.position) || 0), 0) + 1;
  }

  createDraft(payload) {
    if (!isPlainObject(payload)) throw badRequest('Request payload must be an object.', 'VALIDATION_ERROR');
    const data = validateDraftInput(payload, { partial: false });
    const dup = this._findDuplicate(data, null);
    if (dup && payload.allowDuplicate !== true) throw duplicateError(dup);
    const now = nowIso();
    const batchId = newId('lb');
    const batch = this.repos.listingBatches.insert({
      id: batchId, task: DRAFT_TASK, accountId: '', status: 'draft', total: 1, processed: 0,
      published: 0, failed: 0, manualRequired: 0, publishedManually: 0, cancelled: 0,
      currentPosition: null, currentTitle: '', message: 'Saved 1 listing draft.',
      createdAt: now, updatedAt: now, finishedAt: null
    });
    const item = this.repos.listingQueue.insert({
      id: newId('lq'), batchId, task: DRAFT_TASK, position: this._nextDraftPosition(), title: data.title, description: data.description,
      price: data.price, category: data.category, condition: data.condition, location: data.location, tags: data.tags,
      images: data.images, sourceTitle: data.title, sourceDescription: data.description,
      aiMode: null, aiProvider: null, aiModel: null, status: 'draft', remoteId: null, manualUrl: null,
      errorCode: null, errorMessage: null, attempts: 0, createdAt: now, updatedAt: now, publishedAt: null
    });
    this._record('info', 'listing_draft_created', item.id,
      'Saved listing draft "' + item.title + '" to the inventory' + (dup ? ' (flagged as a duplicate of #' + dup.position + ' "' + dup.title + '").' : '.'),
      { batchId: item.batchId, duplicateOf: dup ? dup.id : null });
    return {
      item: Object.assign({}, item, { duplicateOf: dup ? dup.id : null }),
      batch,
      duplicateOf: dup ? { id: dup.id, position: dup.position, title: dup.title, status: dup.status } : null
    };
  }

  queue(payload) {
    const p = isPlainObject(payload) ? payload : {};
    let limit = Number(p.limit);
    if (!Number.isFinite(limit)) limit = 100;
    limit = Math.max(1, Math.min(500, Math.round(limit)));
    let offset = Number(p.offset);
    if (!Number.isFinite(offset) || offset < 0) offset = 0;
    const status = QUEUE_STATUSES.includes(p.status) ? p.status : '';
    const list = this.repos.listingQueue.listRecent({ status, limit, offset });
    const raw = this.repos.listingQueue.countByStatus();
    const summary = {
      total: 0, drafts: raw.draft || 0, queued: raw.queued || 0, processing: raw.processing || 0, published: raw.published || 0,
      manualRequired: raw.manual_required || 0, publishedManually: raw.published_manually || 0,
      failed: raw.failed || 0, cancelled: raw.cancelled || 0
    };
    for (const key of Object.keys(summary)) if (key !== 'total') summary.total += summary[key];
    const groups = new Map();
    for (const it of this._allQueueItems()) {
      if (it.status === 'cancelled') continue;
      const key = draftKeyOf(it);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(it);
    }
    const dupOf = new Map();
    const duplicates = [];
    for (const arr of groups.values()) {
      if (arr.length < 2) continue;
      duplicates.push({ ids: arr.map(x => x.id), titles: arr.map(x => x.title) });
      for (const it of arr) {
        const other = arr.find(x => x.id !== it.id);
        if (other) dupOf.set(it.id, other.id);
      }
    }
    const items = list.items.map(it => Object.assign({}, it, { duplicateOf: dupOf.get(it.id) || null }));
    return {
      items, total: list.total, limit, offset, summary, duplicates, duplicateCount: items.filter(x => x.duplicateOf).length,
      categories: LISTING_CATEGORIES, conditions: CONDITION_OPTIONS, maxBatch: LISTING_MAX_BATCH, maxImages: MAX_IMAGES
    };
  }

  getBatch(payload) {
    if (!isPlainObject(payload) || typeof payload.batchId !== 'string' || !payload.batchId.trim()) {
      throw badRequest('batchId is required.', 'VALIDATION_ERROR', { field: 'batchId' });
    }
    const batchId = payload.batchId.trim();
    const batch = this.repos.listingBatches.get(batchId);
    if (!batch) throw notFound('Listing batch not found.', 'NOT_FOUND');
    const items = this.repos.listingQueue.listByBatch(batchId);
    const c = countItems(items);
    return {
      batch,
      items,
      progress: {
        total: c.total, processed: c.processed, percent: c.percent, published: c.published, failed: c.failed,
        manualRequired: c.manualRequired, publishedManually: c.publishedManually, cancelled: c.cancelled,
        pending: c.pending, currentPosition: batch.currentPosition, currentTitle: batch.currentTitle
      }
    };
  }

  startBatch(payload) {
    if (!isPlainObject(payload) || typeof payload.batchId !== 'string' || !payload.batchId.trim()) {
      throw badRequest('batchId is required.', 'VALIDATION_ERROR', { field: 'batchId' });
    }
    const batchId = payload.batchId.trim();
    const batch = this.repos.listingBatches.get(batchId);
    if (!batch) throw notFound('Listing batch not found.', 'NOT_FOUND');
    if (this._closed) throw appError(503, 'ENGINE_CLOSED', 'The listing engine is shutting down.');
    if (batch.status === 'running' || this._running.has(batchId)) throw conflict('This listing batch is already running.', 'BATCH_RUNNING');
    const items = this.repos.listingQueue.listByBatch(batchId);
    if (!items.some(it => it.status === 'queued')) {
      throw conflict('This listing batch has no queued listings. Use Retry to requeue failed items first.', 'NOTHING_TO_PROCESS');
    }
    const accountId = cleanText(payload.accountId, 80) || batch.accountId || '';
    const now = nowIso();
    batch.accountId = accountId;
    batch.status = 'running';
    batch.message = 'Processing…';
    batch.finishedAt = null;
    batch.updatedAt = now;
    this.repos.listingBatches.update(batch);
    this._cancel.delete(batchId);
    const ctx = this._ctxInfo();
    ctx.accountId = accountId;
    const runPromise = this._runBatch(batchId, ctx)
      .catch(err => {
        const message = 'Listing batch stopped unexpectedly: ' + ((err && err.message) || 'unknown error');
        this._record('error', 'listing_batch_failed', batchId, message, { batchId });
        const b = this.repos.listingBatches.get(batchId);
        if (b) {
          const itemsNow = this.repos.listingQueue.listByBatch(batchId);
          const c = countItems(itemsNow);
          this._applyCounts(b, c);
          b.status = c.published + c.manualRequired + c.publishedManually > 0 ? 'completed_with_errors' : 'failed';
          b.message = message;
          b.currentPosition = null;
          b.currentTitle = '';
          b.updatedAt = nowIso();
          b.finishedAt = b.updatedAt;
          this.repos.listingBatches.update(b);
        }
      });
    this._running.set(batchId, runPromise);
    runPromise.then(() => {
      if (this._running.get(batchId) === runPromise) this._running.delete(batchId);
      this._cancel.delete(batchId);
    });
    return { batch: this.repos.listingBatches.get(batchId), started: true };
  }

  async _runBatch(batchId, ctx) {
    const batch0 = this.repos.listingBatches.get(batchId);
    if (!batch0) return;
    const task = batch0.task;
    const items = this.repos.listingQueue.listByBatch(batchId).filter(it => it.status === 'queued');
    let pubConfigured = false;
    try {
      const ps = this.publishing && typeof this.publishing.status === 'function' ? this.publishing.status() : null;
      pubConfigured = !!(ps && ps.configured);
      if (ps && ps.integration) ctx.integration = ps.integration;
    } catch (err) { pubConfigured = false; }
    let aiConfigured = false;
    try {
      const as = this.ai && typeof this.ai.status === 'function' ? this.ai.status() : null;
      aiConfigured = !!(as && as.configured);
    } catch (err) { aiConfigured = false; }
    ctx.aiConfigured = aiConfigured;

    if (pubConfigured) {
      try {
        const authStatus = this.auth && typeof this.auth.status === 'function' ? this.auth.status() : null;
        const authed = authStatus && Array.isArray(authStatus.accounts) ? authStatus.accounts.filter(a => a && a.status === 'Authenticated') : [];
        if (!ctx.accountId && authed.length) ctx.accountId = authed[0].accountId;
        const acct = authed.find(a => a.accountId === ctx.accountId);
        if (acct) ctx.accountName = acct.name || acct.username || acct.accountId;
      } catch (err) { /* no authorized account */ }
    }

    for (const original of items) {
      if (this._closed || this._cancel.has(batchId)) {
        this._markRemainingCancelled(batchId, this._closed ? 'Not attempted: the listing engine was shut down.' : 'Not attempted: the batch was cancelled.');
        break;
      }
      let item = this.repos.listingQueue.get(original.id);
      if (!item || item.status !== 'queued') continue;

      item = this.repos.listingQueue.update(Object.assign({}, item, {
        status: 'processing', attempts: (item.attempts || 0) + 1, errorCode: null, errorMessage: null, updatedAt: nowIso()
      }));
      let batch = this.repos.listingBatches.get(batchId);
      if (batch) {
        batch.currentPosition = item.position;
        batch.currentTitle = item.title;
        batch.status = 'running';
        batch.updatedAt = nowIso();
        batch.message = 'Processing ' + item.position + ': ' + item.title + '…';
        this.repos.listingBatches.update(batch);
      }
      this._record('info', 'listing_processing', item.id, 'Preparing listing ' + item.position + ': ' + item.title + '…', { batchId, task });

      // 1) Prepare the listing draft (AI when configured, otherwise an honest local template).
      let prepared = null;
      let aiError = null;
      const aiInput = { title: item.title, description: item.description, price: item.price, category: item.category, condition: item.condition, location: item.location, tags: item.tags };
      try {
        if (!this.ai) throw appError(503, 'AI_UNAVAILABLE', 'The AI listing service is not available.');
        prepared = aiConfigured ? await this.ai.generate(aiInput) : this.ai.localListing(aiInput);
      } catch (err) {
        aiError = err;
      }
      if (!prepared) {
        const code = (aiError && aiError.code) || 'AI_GENERATION_FAILED';
        const message = (aiError && aiError.message) || 'AI title and description generation failed.';
        this.repos.listingQueue.update(Object.assign({}, item, {
          status: 'failed', errorCode: code, errorMessage: 'AI generation failed: ' + message, updatedAt: nowIso()
        }));
        this._record('error', 'listing_prepare_failed', item.id,
          'Listing ' + item.position + ' ("' + item.title + '") could not be prepared: ' + message, { batchId, task, code });
        this._updateBatchProgress(batchId, ctx);
        continue;
      }
      item = this.repos.listingQueue.update(Object.assign({}, item, {
        title: prepared.title || item.title,
        description: prepared.description !== undefined ? prepared.description : item.description,
        category: prepared.category || item.category,
        tags: prepared.tags !== undefined ? prepared.tags : item.tags,
        aiMode: prepared.mode,
        aiProvider: prepared.provider,
        aiModel: prepared.model,
        updatedAt: nowIso()
      }));
      this._record('info', 'listing_prepared', item.id,
        'Prepared listing ' + item.position + ' ("' + item.title + '") using ' + (prepared.mode === 'ai' ? 'AI (' + prepared.provider + ' / ' + prepared.model + ')' : 'local template (AI provider not configured)') + '.',
        { batchId, task, aiMode: prepared.mode, aiProvider: prepared.provider, aiModel: prepared.model });

      // 2) Publish through the authorized integration, or queue for manual publishing when no integration exists.
      if (pubConfigured) {
        try {
          if (!ctx.accountId) {
            throw appError(409, 'PUBLISHING_NOT_AUTHORIZED', 'No authenticated authorized account connection. Use Cookies Management → Authentication Account → Official Login, or use Manual Publish.');
          }
          const res = await this.publishing.publish({
            accountId: ctx.accountId,
            task,
            listing: {
              index: item.position, title: item.title, description: item.description, price: item.price,
              category: item.category, condition: item.condition, location: item.location, tags: item.tags, images: item.images
            }
          });
          item = this.repos.listingQueue.update(Object.assign({}, item, {
            status: 'published', remoteId: res && res.remoteId ? res.remoteId : null, publishedAt: nowIso(),
            errorCode: null, errorMessage: null, updatedAt: nowIso()
          }));
          this._record('info', 'listing_published', item.id,
            'Published listing ' + item.position + ' "' + item.title + '"' + (res && res.remoteId ? ' (remote ID ' + res.remoteId + ')' : '') + '.',
            { batchId, task, integration: res && res.integration, remoteId: res && res.remoteId ? res.remoteId : null });
        } catch (err) {
          const code = (err && err.code) || 'PUBLISH_FAILED';
          const message = (err && err.message) || 'Publishing failed.';
          this.repos.listingQueue.update(Object.assign({}, item, {
            status: 'failed', errorCode: code, errorMessage: message, updatedAt: nowIso()
          }));
          this._record('error', 'listing_publish_failed', item.id,
            'Listing ' + item.position + ' "' + item.title + '" was not published: ' + message, { batchId, task, code });
          if (FATAL_PUBLISH_CODES.includes(code)) {
            this._markRemainingCancelled(batchId, 'Not attempted: ' + message);
            break;
          }
        }
      } else {
        item = this.repos.listingQueue.update(Object.assign({}, item, { status: 'manual_required', updatedAt: nowIso() }));
        this._record('warn', 'listing_manual_required', item.id,
          'Listing ' + item.position + ' "' + item.title + '" is ready for Manual Publish: no authorized Facebook Marketplace publishing integration is configured on this PC, so nothing was published automatically.',
          { batchId, task });
      }
      this._updateBatchProgress(batchId, ctx);
    }

    const finalBatch = this._finalizeBatch(batchId, ctx);
    if (finalBatch) {
      this._record(finalBatch.failed > 0 ? 'warn' : 'info', 'listing_batch_finished', batchId, finalBatch.message, {
        batchId, task, status: finalBatch.status, published: finalBatch.published, failed: finalBatch.failed,
        manualRequired: finalBatch.manualRequired, publishedManually: finalBatch.publishedManually, cancelled: finalBatch.cancelled
      });
    }
  }

  cancelBatch(payload) {
    if (!isPlainObject(payload) || typeof payload.batchId !== 'string' || !payload.batchId.trim()) {
      throw badRequest('batchId is required.', 'VALIDATION_ERROR', { field: 'batchId' });
    }
    const batchId = payload.batchId.trim();
    const batch = this.repos.listingBatches.get(batchId);
    if (!batch) throw notFound('Listing batch not found.', 'NOT_FOUND');
    const running = batch.status === 'running' || this._running.has(batchId);
    if (running) {
      this._cancel.add(batchId);
      const items = this.repos.listingQueue.listByBatch(batchId);
      const now = nowIso();
      for (const it of items) {
        if (it.status === 'queued') {
          this.repos.listingQueue.update(Object.assign({}, it, { status: 'cancelled', errorCode: 'BATCH_CANCELLED', errorMessage: 'Cancelled by the user.', updatedAt: now }));
        }
      }
      this._updateBatchProgress(batchId, this._ctxInfo());
    } else {
      const items = this.repos.listingQueue.listByBatch(batchId);
      const now = nowIso();
      for (const it of items) {
        if (it.status === 'queued') {
          this.repos.listingQueue.update(Object.assign({}, it, { status: 'cancelled', errorCode: 'BATCH_CANCELLED', errorMessage: 'Cancelled by the user.', updatedAt: now }));
        }
      }
      this._finalizeBatch(batchId, this._ctxInfo());
      this._record('info', 'listing_batch_cancelled', batchId, 'Listing batch cancelled before processing.', { batchId });
    }
    return this.getBatch({ batchId });
  }

  updateItem(payload) {
    if (!isPlainObject(payload) || typeof payload.id !== 'string' || !payload.id.trim()) {
      throw badRequest('id is required.', 'VALIDATION_ERROR', { field: 'id' });
    }
    const item = this.repos.listingQueue.get(payload.id.trim());
    if (!item) throw notFound('Listing not found.', 'NOT_FOUND');
    if (item.status === 'processing' || item.status === 'published' || item.status === 'published_manually') {
      throw conflict('This listing cannot be edited while it is ' + item.status + '.', 'LISTING_LOCKED');
    }
    const next = Object.assign({}, item);
    const editable = ['title', 'description', 'price', 'category', 'condition', 'location', 'tags', 'images'];
    const provided = {};
    let changed = 0;
    for (const key of editable) {
      if (payload[key] !== undefined) { provided[key] = payload[key]; changed += 1; }
    }
    if (!changed) throw badRequest('No editable listing fields were provided.', 'VALIDATION_ERROR');
    const clean = validateDraftInput(provided, { partial: true });
    for (const key of Object.keys(clean)) next[key] = clean[key];
    const dup = this._findDuplicate(next, item.id);
    if (dup && payload.allowDuplicate !== true) throw duplicateError(dup);
    next.updatedAt = nowIso();
    const saved = this.repos.listingQueue.update(next);
    this._record('info', 'listing_updated', saved.id, 'Updated listing ' + saved.position + ' "' + saved.title + '".', { batchId: saved.batchId, duplicateOf: dup ? dup.id : null });
    return { item: Object.assign({}, saved, { duplicateOf: dup ? dup.id : null }), duplicateOf: dup ? { id: dup.id, position: dup.position, title: dup.title, status: dup.status } : null };
  }

  retryBatch(payload) {
    if (!isPlainObject(payload) || typeof payload.batchId !== 'string' || !payload.batchId.trim()) {
      throw badRequest('batchId is required.', 'VALIDATION_ERROR', { field: 'batchId' });
    }
    const batchId = payload.batchId.trim();
    const batch = this.repos.listingBatches.get(batchId);
    if (!batch) throw notFound('Listing batch not found.', 'NOT_FOUND');
    if (batch.status === 'running' || this._running.has(batchId)) throw conflict('This listing batch is already running.', 'BATCH_RUNNING');
    const items = this.repos.listingQueue.listByBatch(batchId);
    const now = nowIso();
    let requeued = 0;
    for (const it of items) {
      if (it.status === 'failed' || it.status === 'cancelled') {
        this.repos.listingQueue.update(Object.assign({}, it, { status: 'queued', errorCode: null, errorMessage: null, updatedAt: now }));
        requeued += 1;
      }
    }
    if (!requeued) throw conflict('This listing batch has no failed or cancelled listings to retry.', 'NOTHING_TO_RETRY');
    const c = countItems(this.repos.listingQueue.listByBatch(batchId));
    this._applyCounts(batch, c);
    batch.status = 'queued';
    batch.message = 'Requeued ' + requeued + ' listing(s) for retry.';
    batch.currentPosition = null;
    batch.currentTitle = '';
    batch.finishedAt = null;
    batch.updatedAt = now;
    this.repos.listingBatches.update(batch);
    this._record('info', 'listing_batch_retry', batchId, 'Requeued ' + requeued + ' listing(s) in batch ' + batchId + ' for retry.', { batchId, requeued });
    return { batch: this.repos.listingBatches.get(batchId), requeued };
  }

  markPublishedManually(payload) {
    if (!isPlainObject(payload) || typeof payload.id !== 'string' || !payload.id.trim()) {
      throw badRequest('id is required.', 'VALIDATION_ERROR', { field: 'id' });
    }
    const item = this.repos.listingQueue.get(payload.id.trim());
    if (!item) throw notFound('Listing not found.', 'NOT_FOUND');
    if (item.status !== 'manual_required' && item.status !== 'failed') {
      throw conflict('Only listings waiting for manual publishing or failed listings can be marked as published manually.', 'INVALID_STATUS');
    }
    let url = '';
    if (payload.url !== undefined && payload.url !== null && String(payload.url).trim() !== '') {
      const raw = String(payload.url).trim();
      let parsed;
      try { parsed = new URL(raw); } catch (err) { parsed = null; }
      const host = parsed ? parsed.hostname.toLowerCase() : '';
      if (!parsed || parsed.protocol !== 'https:' || !(host === 'facebook.com' || host.endsWith('.facebook.com'))) {
        throw badRequest('Listing URL must be an https://www.facebook.com address.', 'VALIDATION_ERROR', { field: 'url' });
      }
      url = parsed.toString().slice(0, 500);
    }
    const now = nowIso();
    const saved = this.repos.listingQueue.update(Object.assign({}, item, {
      status: 'published_manually', manualUrl: url || item.manualUrl || null, publishedAt: now,
      errorCode: null, errorMessage: null, updatedAt: now
    }));
    const batch = this._refreshBatchAfterManual(saved.batchId);
    this._record('info', 'listing_marked_published_manually', saved.id,
      'Listing ' + saved.position + ' "' + saved.title + '" was marked as published manually.' + (url ? ' URL: ' + url : ''),
      { batchId: saved.batchId, manualUrl: url || null });
    return { item: saved, batch };
  }

  _refreshBatchAfterManual(batchId) {
    const batch = this.repos.listingBatches.get(batchId);
    if (!batch) return null;
    if (batch.status === 'running' || this._running.has(batchId)) {
      return this._updateBatchProgress(batchId, this._ctxInfo());
    }
    const items = this.repos.listingQueue.listByBatch(batchId);
    const c = countItems(items);
    if (c.queued > 0 || c.processing > 0) {
      this._applyCounts(batch, c);
      batch.updatedAt = nowIso();
      return this.repos.listingBatches.update(batch);
    }
    if (c.drafts > 0 && c.drafts === c.total) {
      this._applyCounts(batch, c);
      batch.status = 'draft';
      batch.message = buildBatchMessage('draft', c, this._ctxInfo(), items, null);
      batch.updatedAt = nowIso();
      return this.repos.listingBatches.update(batch);
    }
    if (c.total === 0 && batch.status === 'draft') {
      this._applyCounts(batch, c);
      batch.message = 'Listing draft deleted.';
      batch.updatedAt = nowIso();
      return this.repos.listingBatches.update(batch);
    }
    return this._finalizeBatch(batchId, this._ctxInfo());
  }

  async openMarketplace(payload) {
    if (payload !== undefined && payload !== null && !isPlainObject(payload)) throw badRequest('Request payload must be an object.', 'VALIDATION_ERROR');
    if (typeof this.openExternal !== 'function') {
      throw appError(409, 'OPEN_EXTERNAL_UNAVAILABLE', 'The system browser is not available in this runtime.');
    }
    try {
      await this.openExternal(MARKETPLACE_CREATE_URL);
    } catch (err) {
      throw appError(502, 'OPEN_EXTERNAL_FAILED', 'Could not open Facebook Marketplace in the system browser: ' + ((err && err.message) || 'unknown error'));
    }
    this._record('info', 'manual_publish_opened', null, 'Opened the Facebook Marketplace create-listing page in the system browser for manual publishing.', { url: MARKETPLACE_CREATE_URL });
    return { opened: true, url: MARKETPLACE_CREATE_URL };
  }

  // Reflects the browser-connected workflow progress on a draft so dashboard statistics and the queue stay truthful.
  recordWorkflowStatus(payload) {
    if (!isPlainObject(payload) || typeof payload.id !== 'string' || !payload.id.trim()) return { updated: false };
    const item = this.repos.listingQueue.get(payload.id.trim());
    if (!item) return { updated: false };
    const status = payload.status;
    const now = nowIso();
    if (item.status === 'published' || item.status === 'published_manually') return { updated: false, item };
    let next = null;
    let level = 'info';
    let action = '';
    let message = '';
    if (status === 'processing') {
      next = Object.assign({}, item, { status: 'processing', attempts: (item.attempts || 0) + 1, errorCode: null, errorMessage: null, updatedAt: now });
      action = 'listing_workflow_processing';
      message = 'Browser workflow started for listing ' + item.position + ' "' + item.title + '".';
    } else if (status === 'published') {
      const url = typeof payload.url === 'string' && /^https?:\/\//i.test(payload.url) ? payload.url.slice(0, 500) : null;
      next = Object.assign({}, item, { status: 'published', remoteId: null, manualUrl: url || item.manualUrl || null, publishedAt: now, errorCode: null, errorMessage: null, updatedAt: now });
      action = 'listing_workflow_published';
      message = 'Listing ' + item.position + ' "' + item.title + '" was published on Facebook Marketplace and confirmed by Facebook.';
    } else if (status === 'failed') {
      const code = cleanText(payload.errorCode, 60) || 'WORKFLOW_ERROR';
      const reason = cleanText(payload.errorMessage, 500) || 'The browser workflow failed before publishing.';
      next = Object.assign({}, item, { status: 'failed', errorCode: code, errorMessage: reason, updatedAt: now });
      level = 'error';
      action = 'listing_workflow_failed';
      message = 'Listing ' + item.position + ' "' + item.title + '" failed in the browser workflow: ' + reason;
    } else if (status === 'draft') {
      next = Object.assign({}, item, { status: 'draft', errorCode: null, errorMessage: null, updatedAt: now });
      level = 'warn';
      action = 'listing_workflow_returned_to_draft';
      message = 'Listing ' + item.position + ' "' + item.title + '" was returned to draft because the browser workflow did not publish it.';
    } else {
      return { updated: false, item };
    }
    const saved = this.repos.listingQueue.update(next);
    const batch = this._refreshBatchAfterManual(saved.batchId);
    this._record(level, action, saved.id, message, { batchId: saved.batchId, status: saved.status, workflow: true });
    return { updated: true, item: saved, batch };
  }

  deleteItem(payload) {
    if (!isPlainObject(payload) || typeof payload.id !== 'string' || !payload.id.trim()) {
      throw badRequest('id is required.', 'VALIDATION_ERROR', { field: 'id' });
    }
    const item = this.repos.listingQueue.get(payload.id.trim());
    if (!item) throw notFound('Listing not found.', 'NOT_FOUND');
    if (item.status === 'processing') throw conflict('A listing that is being processed cannot be deleted.', 'LISTING_LOCKED');
    this.repos.listingQueue.delete(item.id);
    const batch = this.repos.listingBatches.get(item.batchId);
    if (batch) this._refreshBatchAfterManual(item.batchId);
    this._record('info', 'listing_deleted', item.id, 'Deleted listing ' + item.position + ' "' + item.title + '" from the queue.', { batchId: item.batchId });
    return { deleted: true, id: item.id };
  }

  shutdown() {
    this._closed = true;
    for (const batchId of this._running.keys()) this._cancel.add(batchId);
  }

  isBusy() {
    return this._running.size > 0;
  }
}

module.exports = {
  ListingEngineService,
  MARKETPLACE_CREATE_URL,
  LISTING_MAX_BATCH,
  LISTING_CATEGORIES,
  CONDITION_OPTIONS,
  MAX_IMAGES,
  QUEUE_STATUSES,
  countItems,
  draftKeyOf,
  sanitizeImages,
  sanitizePrice
};
