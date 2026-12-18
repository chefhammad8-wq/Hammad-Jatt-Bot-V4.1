'use strict';

const fs = require('fs');
const path = require('path');
const { appError, badRequest } = require('../utils/errors');
const { isPlainObject } = require('../utils/validation');

const REQUEST_TIMEOUT_MS = 25000;
const SETUP_FILE_LABEL = 'auth/ai.json inside the app data folder';
const AI_MODE = 'ai';
const LOCAL_MODE = 'local-template';
const AI_PROVIDER = 'openai-compatible';
const DEFAULT_MODEL = 'gpt-4o-mini';

function sanitizeMessage(value, fallback) {
  let text = typeof value === 'string' ? value : '';
  text = text.replace(/\s+/g, ' ').trim();
  text = text.replace(/\b(access[ _-]?token|token|api[ _-]?key|client[ _-]?secret|secret|authorization|password|bearer)\b\s*[=:]?\s*([^\s&]+)/gi, '$1=[redacted]');
  if (!text) return fallback || 'AI request failed.';
  return text.length > 300 ? text.slice(0, 297) + '...' : text;
}

function cleanText(value, max) {
  if (value === undefined || value === null) return '';
  const text = String(value).trim();
  return text.length > max ? text.slice(0, max) : text;
}

function normalizeTags(value) {
  if (Array.isArray(value)) {
    return value.map(v => cleanText(v, 40)).filter(Boolean).slice(0, 8).join(', ').slice(0, 300);
  }
  return cleanText(value, 300);
}

function extractJsonObject(content) {
  if (typeof content !== 'string') return null;
  let text = content.trim();
  const fence = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fence) text = fence[1].trim();
  try {
    const parsed = JSON.parse(text);
    return isPlainObject(parsed) ? parsed : null;
  } catch (err) {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        const parsed = JSON.parse(text.slice(start, end + 1));
        return isPlainObject(parsed) ? parsed : null;
      } catch (e) {
        return null;
      }
    }
    return null;
  }
}

class AiListingService {
  constructor(options = {}) {
    if (!options.dataDir) throw new Error('AiListingService requires dataDir.');
    this.dataDir = path.resolve(options.dataDir);
    this.logger = options.logger || null;
    this.reports = options.reports || null;
    this.configFile = options.configFile ? path.resolve(options.configFile) : '';
    this.env = options.env || process.env;
    this.fetchImpl = typeof options.fetchImpl === 'function' ? options.fetchImpl : (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
  }

  _defaultConfigFile() {
    return path.join(this.dataDir, 'auth', 'ai.json');
  }

  _loadConfig() {
    const out = { configured: false, endpoint: '', model: DEFAULT_MODEL, apiKey: '', issues: [], source: 'none' };
    const file = this.configFile || this._defaultConfigFile();
    let fileData = null;
    try {
      const raw = fs.readFileSync(file, 'utf8');
      const parsed = JSON.parse(raw);
      if (isPlainObject(parsed)) fileData = parsed;
      else out.issues.push('AI config file must contain a JSON object.');
    } catch (err) {
      if (err && err.code !== 'ENOENT') out.issues.push('AI config file could not be read: ' + sanitizeMessage(err && err.message, 'read error'));
    }
    const envEndpoint = cleanText(this.env.HJBOT_AI_URL || '', 500);
    const envKey = cleanText(this.env.HJBOT_AI_KEY || '', 2000);
    const envModel = cleanText(this.env.HJBOT_AI_MODEL || '', 80);
    const fileEndpoint = fileData ? cleanText(fileData.endpoint || fileData.url || '', 500) : '';
    const fileKey = fileData ? cleanText(fileData.apiKey || fileData.key || '', 2000) : '';
    const fileModel = fileData ? cleanText(fileData.model || '', 80) : '';

    const endpoint = envEndpoint || fileEndpoint;
    if (envEndpoint || envKey) out.source = 'environment variables';
    else if (fileData) out.source = 'auth/ai.json inside the app data folder';
    out.model = envModel || fileModel || DEFAULT_MODEL;
    out.apiKey = envKey || fileKey;
    if (endpoint) {
      try {
        const url = new URL(endpoint);
        if (url.protocol !== 'https:' && url.protocol !== 'http:') out.issues.push('AI endpoint must be an http(s) URL.');
        else {
          out.endpoint = url.toString();
          out.configured = true;
        }
      } catch (err) {
        out.issues.push('AI endpoint is not a valid URL.');
      }
    }
    return out;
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

  status() {
    const cfg = this._loadConfig();
    return {
      configured: cfg.configured,
      provider: AI_PROVIDER,
      endpoint: cfg.endpoint,
      model: cfg.model,
      keyConfigured: !!cfg.apiKey,
      configSource: cfg.source,
      issues: cfg.issues,
      setupFile: SETUP_FILE_LABEL,
      localFallback: true
    };
  }

  async generate(input) {
    if (!isPlainObject(input)) throw badRequest('Listing details are required.', 'VALIDATION_ERROR');
    const src = {
      title: cleanText(input.title, 200),
      description: cleanText(input.description, 4000),
      price: cleanText(input.price, 40),
      category: cleanText(input.category, 80),
      condition: cleanText(input.condition, 40),
      location: cleanText(input.location, 200),
      tags: normalizeTags(input.tags)
    };
    if (!src.title) throw badRequest('A listing title is required for AI generation.', 'VALIDATION_ERROR', { field: 'title' });
    const cfg = this._loadConfig();
    if (!cfg.configured) {
      throw appError(409, 'AI_NOT_CONFIGURED', 'No AI provider is configured on this PC. Add an endpoint to auth/ai.json inside the app data folder (or set HJBOT_AI_URL, HJBOT_AI_KEY and HJBOT_AI_MODEL) and restart the application.');
    }
    if (!this.fetchImpl) throw appError(503, 'AI_UNAVAILABLE', 'The AI provider cannot be called from this runtime.');

    const headers = { 'Content-Type': 'application/json', 'Accept': 'application/json' };
    if (cfg.apiKey) headers['Authorization'] = 'Bearer ' + cfg.apiKey;
    const body = JSON.stringify({
      model: cfg.model,
      temperature: 0.4,
      messages: [
        {
          role: 'system',
          content: 'You are an expert Facebook Marketplace listing copywriter. Rewrite the given listing into a clear, honest title and description. Use ONLY the facts provided; never invent brands, dimensions, measurements, warranties or condition claims. Return JSON only with keys: title (max 80 characters), description (2-4 sentences, max 1200 characters), category (short Marketplace category), tags (comma-separated hashtags, max 8). Never change the price and never add a location that was not provided.'
        },
        { role: 'user', content: JSON.stringify(src) }
      ]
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
      this._record('error', 'ai_generate_failed', null, 'AI provider "' + cfg.model + '" could not be reached for listing "' + src.title + '": ' + reason + '.', { model: cfg.model, reason });
      throw appError(502, 'AI_UNREACHABLE', 'AI provider "' + cfg.model + '" could not be reached (' + reason + ').');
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
      this._record('error', 'ai_generate_failed', null, 'AI provider "' + cfg.model + '" rejected the request for listing "' + src.title + '" (HTTP ' + res.status + '): ' + detail + '.', { model: cfg.model, httpStatus: res.status });
      throw appError(502, 'AI_GENERATION_FAILED', 'AI provider "' + cfg.model + '" rejected the request (HTTP ' + res.status + '): ' + detail + '.');
    }
    const content = data && Array.isArray(data.choices) && data.choices[0] && data.choices[0].message ? data.choices[0].message.content : '';
    const parsed = extractJsonObject(content);
    if (!parsed) {
      this._record('error', 'ai_generate_failed', null, 'AI provider "' + cfg.model + '" returned an unreadable response for listing "' + src.title + '".', { model: cfg.model });
      throw appError(502, 'AI_INVALID_RESPONSE', 'AI provider "' + cfg.model + '" returned a response that was not valid JSON.');
    }
    const title = cleanText(parsed.title, 200) || src.title;
    const description = cleanText(parsed.description, 4000) || src.description;
    if (!title) throw appError(502, 'AI_INVALID_RESPONSE', 'AI provider "' + cfg.model + '" returned an empty title.');
    const category = cleanText(parsed.category, 80) || src.category;
    const tags = parsed.tags !== undefined ? normalizeTags(parsed.tags) : src.tags;
    const model = cleanText(data && data.model, 80) || cfg.model;
    this._record('info', 'ai_generate', null, 'Generated listing draft "' + title + '" using AI provider ' + AI_PROVIDER + ' (' + model + ').', { model, durationMs: Date.now() - startedAt });
    return {
      ai: true,
      mode: AI_MODE,
      provider: AI_PROVIDER,
      model,
      title,
      description,
      category,
      tags
    };
  }

  localListing(input) {
    const src = isPlainObject(input) ? input : {};
    const rawTitle = cleanText(src.title, 120) || 'Untitled listing';
    const title = rawTitle.length > 80 ? rawTitle.slice(0, 77).trim() + '...' : rawTitle;
    const description = cleanText(src.description, 3000);
    const price = cleanText(src.price, 40);
    const category = cleanText(src.category, 80) || 'Other';
    const condition = cleanText(src.condition, 40);
    const location = cleanText(src.location, 200);
    const parts = [];
    const headBits = [title];
    if (condition) headBits.push(condition.toLowerCase() + ' condition');
    if (location) headBits.push('in ' + location);
    parts.push(headBits.join(' — ') + '.');
    if (description) parts.push(/[.!?]$/.test(description) ? description : description + '.');
    const meta = [];
    if (category) meta.push('Category: ' + category + '.');
    if (price) meta.push('Price: ' + price + '.');
    if (meta.length) parts.push(meta.join(' '));
    let tags = normalizeTags(src.tags);
    if (!tags) {
      const words = [category, condition].filter(Boolean).map(s => s.replace(/[^A-Za-z0-9]/g, '')).filter(w => w.length >= 2).slice(0, 4);
      tags = words.map(w => '#' + w).join(' ');
    }
    return {
      ai: false,
      mode: LOCAL_MODE,
      provider: 'local-rules',
      model: LOCAL_MODE + '-v1',
      title,
      description: parts.join(' ').slice(0, 4000),
      category,
      tags: tags.slice(0, 300)
    };
  }
}

module.exports = { AiListingService, DEFAULT_MODEL, SETUP_FILE_LABEL, AI_MODE, LOCAL_MODE, AI_PROVIDER, extractJsonObject };
