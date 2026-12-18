'use strict';

const crypto = require('crypto');
const { badRequest, notFound } = require('../utils/errors');
const {
  isPlainObject, cleanText, parseInteger, parseEnum, validateIdValue, parseLimitOffset
} = require('../utils/validation');

const SVC_CONDITIONS = ['New', 'Old'];
const SVC_CATEGORIES = ['Household', 'Tools', 'Car Parts', 'Auto Parts', 'Furniture', 'Electronics', 'Other'];
const SVC_LOC_METHODS = ['Search Location', 'GPS Location', 'One by One', 'Random'];
const SVC_SORTS = ['updated_desc', 'updated_asc', 'created_desc', 'title_asc'];
const SVC_MAX_PICS = 10;
const SVC_MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const SERVICE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{2,79}$/;
const IMAGE_DATA_RE = /^data:image\/(jpeg|png);base64,([A-Za-z0-9+/]+={0,2})$/;

function generateServiceId() {
  return 'svc_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20);
}

function validateImages(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw badRequest('images must be a list of pictures.', 'VALIDATION_ERROR', { field: 'images' });
  if (value.length > SVC_MAX_PICS) throw badRequest('A service can have at most ' + SVC_MAX_PICS + ' pictures.', 'VALIDATION_ERROR', { field: 'images' });
  const out = [];
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    const label = 'Picture ' + (i + 1);
    if (!isPlainObject(item)) throw badRequest(label + ' is invalid.', 'VALIDATION_ERROR', { field: 'images' });
    const name = cleanText(item.name, { field: label + ' name', max: 255, required: true });
    const rawType = typeof item.type === 'string' ? item.type.trim().toLowerCase() : '';
    const type = rawType === 'image/jpg' ? 'image/jpeg' : rawType;
    if (type !== 'image/jpeg' && type !== 'image/png') {
      throw badRequest(label + ' must be a JPG, JPEG or PNG picture.', 'VALIDATION_ERROR', { field: 'images' });
    }
    if (typeof item.dataUrl !== 'string' || !item.dataUrl) {
      throw badRequest(label + ' is missing its picture data.', 'VALIDATION_ERROR', { field: 'images' });
    }
    const match = IMAGE_DATA_RE.exec(item.dataUrl);
    if (!match) throw badRequest(label + ' is not a valid JPG or PNG picture.', 'VALIDATION_ERROR', { field: 'images' });
    if (match[1] !== (type === 'image/jpeg' ? 'jpeg' : 'png')) {
      throw badRequest(label + ' file type does not match its picture data.', 'VALIDATION_ERROR', { field: 'images' });
    }
    if (item.dataUrl.length > 12 * 1024 * 1024) {
      throw badRequest(label + ' is too large. Maximum size is 8 MB per picture.', 'VALIDATION_ERROR', { field: 'images' });
    }
    let bytes = 0;
    try { bytes = Buffer.from(match[2], 'base64').length; } catch (err) { bytes = 0; }
    if (!bytes) throw badRequest(label + ' is empty or unreadable.', 'VALIDATION_ERROR', { field: 'images' });
    if (bytes > SVC_MAX_IMAGE_BYTES) throw badRequest(label + ' is too large. Maximum size is 8 MB per picture.', 'VALIDATION_ERROR', { field: 'images' });
    out.push({ name, type, dataUrl: item.dataUrl });
  }
  return out;
}

function validateNumTabs(value, status) {
  let numTabs = null;
  if (value !== undefined && value !== null && value !== '') {
    if (typeof value === 'string') {
      const s = value.trim();
      if (s !== '') {
        if (!/^\d+$/.test(s)) throw badRequest('Number of Tabs must be a whole number of 1 or more.', 'VALIDATION_ERROR', { field: 'numTabs' });
        numTabs = Number(s);
      }
    } else if (typeof value === 'number') {
      numTabs = value;
    } else {
      throw badRequest('Number of Tabs must be a whole number of 1 or more.', 'VALIDATION_ERROR', { field: 'numTabs' });
    }
  }
  if (numTabs !== null && (!Number.isSafeInteger(numTabs) || numTabs < 1 || numTabs > 100000)) {
    throw badRequest('Number of Tabs must be a whole number of 1 or more.', 'VALIDATION_ERROR', { field: 'numTabs' });
  }
  if (status === 'service' && numTabs === null) {
    throw badRequest('Number of Tabs must be a whole number of 1 or more.', 'VALIDATION_ERROR', { field: 'numTabs' });
  }
  return numTabs;
}

function validatePrice(value, status) {
  if (value === undefined || value === null || value === '') {
    if (status === 'service') throw badRequest('Please enter a valid Price.', 'VALIDATION_ERROR', { field: 'price' });
    return '';
  }
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw badRequest('Please enter a valid Price.', 'VALIDATION_ERROR', { field: 'price' });
  }
  const raw = String(value).trim();
  if (raw === '') {
    if (status === 'service') throw badRequest('Please enter a valid Price.', 'VALIDATION_ERROR', { field: 'price' });
    return '';
  }
  if (raw.length > 40) throw badRequest('Please enter a valid Price.', 'VALIDATION_ERROR', { field: 'price' });
  const match = /^\$?\s*(\d{1,9}(?:\.\d{1,2})?)$/.exec(raw.replace(/,/g, ''));
  if (!match) throw badRequest('Please enter a valid Price.', 'VALIDATION_ERROR', { field: 'price' });
  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 100000000) {
    throw badRequest('Please enter a valid Price.', 'VALIDATION_ERROR', { field: 'price' });
  }
  return match[1];
}

function validateServiceRecord(input, options = {}) {
  if (!isPlainObject(input)) throw badRequest('Service record must be an object.', 'VALIDATION_ERROR');
  const existing = options.existing || null;
  const forcedId = options.id || null;

  const statusRaw = input.status;
  if (statusRaw !== 'draft' && statusRaw !== 'service') {
    throw badRequest('Service status must be "draft" or "service".', 'VALIDATION_ERROR', { field: 'status' });
  }
  const status = statusRaw;

  let id;
  if (forcedId) id = forcedId;
  else if (input.id !== undefined && input.id !== null && input.id !== '') id = input.id;
  else id = generateServiceId();
  validateIdValue(id, { field: 'id', pattern: SERVICE_ID_RE });

  const numTabs = validateNumTabs(input.numTabs, status);

  const condition = parseEnum(input.condition, SVC_CONDITIONS, { field: 'condition', required: status === 'service' });
  const category = parseEnum(input.category, SVC_CATEGORIES, { field: 'category', required: status === 'service' });

  const title = cleanText(input.title, { field: 'title', max: 200, required: status === 'service' });
  const description = cleanText(input.description, { field: 'description', max: 5000, required: status === 'service', multiline: true });
  const price = validatePrice(input.price, status);
  const locationMethod = parseEnum(input.locationMethod, SVC_LOC_METHODS, { field: 'locationMethod', required: status === 'service' });
  const location = cleanText(input.location, { field: 'location', max: 300 });
  const images = validateImages(input.images);

  if (status === 'service' && !title) throw badRequest('Please enter a Title.', 'VALIDATION_ERROR', { field: 'title' });
  if (status === 'service' && !description) throw badRequest('Please enter a Description.', 'VALIDATION_ERROR', { field: 'description' });

  const hasContent = numTabs !== null || !!condition || !!category || !!title || !!description || !!price || !!locationMethod || !!location || images.length > 0;
  if (status === 'draft' && !hasContent && !(existing && existing.status === 'draft')) {
    throw badRequest('Add some service details first, then save the draft.', 'VALIDATION_ERROR');
  }

  return {
    id,
    status,
    numTabs: numTabs === null ? '' : numTabs,
    condition: condition || '',
    category: category || '',
    title,
    description,
    price,
    locationMethod: locationMethod || '',
    location,
    images
  };
}

function validateFilters(payload, options = {}) {
  if (!isPlainObject(payload)) throw badRequest('Filters must be an object.', 'VALIDATION_ERROR');
  const filters = {};
  const searchRaw = payload.search !== undefined ? payload.search : payload.q;
  if (searchRaw !== undefined && searchRaw !== null && searchRaw !== '') {
    filters.search = cleanText(searchRaw, { field: 'search', max: 100 });
  }
  if (payload.category !== undefined && payload.category !== null && payload.category !== '') {
    filters.category = parseEnum(payload.category, SVC_CATEGORIES, { field: 'category', required: true });
  }
  if (payload.condition !== undefined && payload.condition !== null && payload.condition !== '') {
    filters.condition = parseEnum(payload.condition, SVC_CONDITIONS, { field: 'condition', required: true });
  }
  if (payload.status !== undefined && payload.status !== null && payload.status !== '') {
    filters.status = parseEnum(payload.status, ['draft', 'service'], { field: 'status', required: true });
  }
  if (payload.locationMethod !== undefined && payload.locationMethod !== null && payload.locationMethod !== '') {
    filters.locationMethod = parseEnum(payload.locationMethod, SVC_LOC_METHODS, { field: 'locationMethod', required: true });
  }
  const sortRaw = payload.sort === undefined || payload.sort === null || payload.sort === '' ? 'updated_desc' : payload.sort;
  filters.sort = parseEnum(sortRaw, SVC_SORTS, { field: 'sort', required: true });
  const paging = parseLimitOffset(payload, {
    defaultLimit: options.defaultLimit || 200,
    maxLimit: options.maxLimit || 1000
  });
  filters.limit = paging.limit;
  filters.offset = paging.offset;
  return filters;
}

class ServiceManager {
  constructor(options) {
    this.dbManager = options.dbManager;
    this.repos = options.repos;
    this.reports = options.reports;
  }

  _log(action, level, entityId, message, details) {
    if (!this.reports) return;
    this.reports.record({ level, category: 'service', action, entityType: 'service', entityId, message, details });
  }

  _details(record) {
    return {
      status: record.status,
      category: record.category || null,
      condition: record.condition || null,
      price: record.price || null,
      numTabs: record.numTabs === '' ? null : record.numTabs,
      imageCount: Array.isArray(record.images) ? record.images.length : 0
    };
  }

  get(payload) {
    const source = isPlainObject(payload) ? payload : {};
    const id = validateIdValue(source.id, { field: 'id', pattern: SERVICE_ID_RE });
    const record = this.repos.services.get(id);
    if (!record) throw notFound('Service not found.');
    return { service: record };
  }

  list(payload) {
    const filters = validateFilters(payload, { defaultLimit: 200, maxLimit: 1000 });
    const result = this.repos.services.list(filters);
    return { services: result.items, total: result.total, limit: filters.limit, offset: filters.offset };
  }

  search(payload) {
    if (!isPlainObject(payload)) throw badRequest('Search filters must be an object.', 'VALIDATION_ERROR');
    const filters = validateFilters(payload, { defaultLimit: 200, maxLimit: 1000 });
    const result = this.repos.services.list(filters);
    return { services: result.items, total: result.total, limit: filters.limit, offset: filters.offset, filters: {
      search: filters.search || '', category: filters.category || '', condition: filters.condition || '',
      status: filters.status || '', locationMethod: filters.locationMethod || '', sort: filters.sort
    } };
  }

  stats() {
    return { stats: this.repos.services.stats() };
  }

  saveRecord(payload) {
    if (!isPlainObject(payload)) throw badRequest('Service payload must be an object.', 'VALIDATION_ERROR');
    const recordInput = payload.record !== undefined ? payload.record : payload.service !== undefined ? payload.service : null;
    if (!isPlainObject(recordInput)) throw badRequest('Service record is required.', 'VALIDATION_ERROR', { field: 'record' });
    let idCandidate = null;
    if (recordInput.id !== undefined && recordInput.id !== null && recordInput.id !== '') {
      idCandidate = validateIdValue(recordInput.id, { field: 'id', pattern: SERVICE_ID_RE });
    }
    const existing = idCandidate ? this.repos.services.get(idCandidate) : null;
    const clean = validateServiceRecord(recordInput, { existing });
    const now = new Date().toISOString();
    if (existing) {
      const record = Object.assign({}, clean, { id: existing.id, createdAt: existing.createdAt, updatedAt: now });
      this.repos.services.update(record);
      const action = record.status === 'service' ? 'update_service' : 'update_draft';
      this._log(action, 'info', record.id, (record.status === 'service' ? 'Updated service' : 'Updated draft') + ' "' + (record.title || 'Untitled') + '".', this._details(record));
      return { service: record, created: false };
    }
    const record = Object.assign({}, clean, { createdAt: now, updatedAt: now });
    this.repos.services.insert(record);
    const action = record.status === 'service' ? 'create_service' : 'create_draft';
    this._log(action, 'info', record.id, (record.status === 'service' ? 'Created service' : 'Created draft') + ' "' + (record.title || 'Untitled') + '".', this._details(record));
    return { service: record, created: true };
  }

  update(payload) {
    if (!isPlainObject(payload)) throw badRequest('Service payload must be an object.', 'VALIDATION_ERROR');
    const id = validateIdValue(payload.id, { field: 'id', pattern: SERVICE_ID_RE });
    const existing = this.repos.services.get(id);
    if (!existing) throw notFound('Service not found.');
    const recordInput = payload.record !== undefined ? payload.record : payload.service !== undefined ? payload.service : payload;
    if (!isPlainObject(recordInput)) throw badRequest('Service record is required.', 'VALIDATION_ERROR', { field: 'record' });
    const input = Object.assign({}, recordInput, { id });
    const clean = validateServiceRecord(input, { existing, id });
    const now = new Date().toISOString();
    const record = Object.assign({}, clean, { id: existing.id, createdAt: existing.createdAt, updatedAt: now });
    this.repos.services.update(record);
    const action = record.status === 'service' ? 'update_service' : 'update_draft';
    this._log(action, 'info', record.id, (record.status === 'service' ? 'Updated service' : 'Updated draft') + ' "' + (record.title || 'Untitled') + '".', this._details(record));
    return { service: record };
  }

  delete(payload) {
    const source = isPlainObject(payload) ? payload : {};
    const id = validateIdValue(source.id, { field: 'id', pattern: SERVICE_ID_RE });
    const existing = this.repos.services.get(id);
    if (!existing) throw notFound('Service not found.');
    this.repos.services.delete(id);
    const action = existing.status === 'service' ? 'delete_service' : 'delete_draft';
    this._log(action, 'info', id, 'Deleted ' + (existing.status === 'service' ? 'service' : 'draft') + ' "' + (existing.title || 'Untitled') + '".', {
      status: existing.status, title: existing.title || '', category: existing.category || null
    });
    return { id, deleted: true };
  }
}

module.exports = {
  ServiceManager,
  validateServiceRecord,
  validateFilters,
  SVC_CONDITIONS,
  SVC_CATEGORIES,
  SVC_LOC_METHODS,
  SVC_MAX_PICS,
  SVC_MAX_IMAGE_BYTES,
  SERVICE_ID_RE
};
