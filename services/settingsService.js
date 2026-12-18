'use strict';

const { badRequest, notFound } = require('../utils/errors');
const { isPlainObject, cleanText, parseInteger, parseBoolean } = require('../utils/validation');

const SETTING_DEFAULTS = {
  'application.name': 'Hammad Jatt Bot V4.1',
  'application.autoBackupOnStart': true,
  'reports.maxRows': 1000
};

const SETTING_VALIDATORS = {
  'application.name': value => cleanText(value, { field: 'application.name', max: 100, required: true }),
  'application.autoBackupOnStart': value => parseBoolean(value, { field: 'application.autoBackupOnStart' }),
  'reports.maxRows': value => parseInteger(value, { field: 'reports.maxRows', min: 10, max: 5000 })
};

const PREFERENCE_DEFAULTS = {
  chromeSlowOpenDelayMs: 1500,
  confirmBeforeDelete: true,
  lastSelectedView: ''
};

const PREFERENCE_VALIDATORS = {
  chromeSlowOpenDelayMs: value => parseInteger(value, { field: 'chromeSlowOpenDelayMs', min: 0, max: 120000 }),
  confirmBeforeDelete: value => parseBoolean(value, { field: 'confirmBeforeDelete' }),
  lastSelectedView: value => {
    const allowed = ['', 'dashboard', 'services', 'vip', 'profiles', 'images', 'videos', 'reports'];
    if (typeof value !== 'string' || !allowed.includes(value)) {
      throw badRequest('lastSelectedView must be one of the dashboard views.', 'VALIDATION_ERROR', { field: 'lastSelectedView' });
    }
    return value;
  }
};

class SettingsService {
  constructor(options) {
    this.repos = options.repos;
    this.reports = options.reports;
  }

  seedDefaults() {
    const now = new Date().toISOString();
    for (const [key, value] of Object.entries(SETTING_DEFAULTS)) this.repos.settings.seed(key, value, now);
  }

  getAll() {
    return Object.assign({}, SETTING_DEFAULTS, this.repos.settings.list());
  }

  get(key) {
    if (typeof key !== 'string' || !Object.prototype.hasOwnProperty.call(SETTING_VALIDATORS, key)) {
      throw badRequest('Unknown setting key.', 'VALIDATION_ERROR', { field: 'key' });
    }
    const stored = this.repos.settings.get(key, undefined);
    return stored === undefined ? SETTING_DEFAULTS[key] : stored;
  }

  set(key, value) {
    if (typeof key !== 'string' || !Object.prototype.hasOwnProperty.call(SETTING_VALIDATORS, key)) {
      throw badRequest('Unknown setting key.', 'VALIDATION_ERROR', { field: 'key' });
    }
    const clean = SETTING_VALIDATORS[key](value);
    const now = new Date().toISOString();
    this.repos.settings.set(key, clean, now);
    if (this.reports) {
      this.reports.record({
        category: 'settings',
        action: 'update_setting',
        entityType: 'setting',
        entityId: key,
        message: 'Updated application setting "' + key + '".',
        details: { key, value: clean }
      });
    }
    return { key, value: clean, settings: this.getAll() };
  }
}

class PreferencesService {
  constructor(options) {
    this.repos = options.repos;
    this.reports = options.reports;
  }

  seedDefaults() {
    const now = new Date().toISOString();
    for (const [key, value] of Object.entries(PREFERENCE_DEFAULTS)) this.repos.preferences.seed(key, value, now);
  }

  getAll() {
    return Object.assign({}, PREFERENCE_DEFAULTS, this.repos.preferences.list());
  }

  get(key) {
    if (typeof key !== 'string' || !Object.prototype.hasOwnProperty.call(PREFERENCE_VALIDATORS, key)) {
      throw badRequest('Unknown preference key.', 'VALIDATION_ERROR', { field: 'key' });
    }
    const stored = this.repos.preferences.get(key, undefined);
    return stored === undefined ? PREFERENCE_DEFAULTS[key] : stored;
  }

  setMany(patch) {
    if (!isPlainObject(patch)) throw badRequest('Preferences payload must be an object.', 'VALIDATION_ERROR');
    const keys = Object.keys(patch);
    if (!keys.length) throw badRequest('No preferences were provided.', 'VALIDATION_ERROR');
    if (keys.length > Object.keys(PREFERENCE_VALIDATORS).length) throw badRequest('Too many preference keys.', 'VALIDATION_ERROR');
    const clean = {};
    for (const key of keys) {
      if (!Object.prototype.hasOwnProperty.call(PREFERENCE_VALIDATORS, key)) {
        throw badRequest('Unknown preference key: ' + key + '.', 'VALIDATION_ERROR', { field: key });
      }
      clean[key] = PREFERENCE_VALIDATORS[key](patch[key]);
    }
    const now = new Date().toISOString();
    for (const [key, value] of Object.entries(clean)) this.repos.preferences.set(key, value, now);
    if (this.reports) {
      this.reports.record({
        category: 'settings',
        action: 'update_preferences',
        entityType: 'preferences',
        entityId: keys.join(','),
        message: 'Updated user preferences: ' + keys.join(', ') + '.',
        details: clean
      });
    }
    return { preferences: this.getAll() };
  }
}

module.exports = {
  SettingsService,
  PreferencesService,
  SETTING_DEFAULTS,
  PREFERENCE_DEFAULTS
};
