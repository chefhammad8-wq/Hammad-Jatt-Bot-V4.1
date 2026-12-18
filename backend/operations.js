'use strict';

const { AppError, appError, badRequest, notFound } = require('../utils/errors');
const { isPlainObject } = require('../utils/validation');

function createOperations(app) {
  function requireObject(payload) {
    if (!isPlainObject(payload)) throw badRequest('Request payload must be an object.', 'VALIDATION_ERROR');
    return payload;
  }

  function requireTaskWindow() {
    if (!app.taskWindow || typeof app.taskWindow.open !== 'function') {
      throw appError(409, 'DESKTOP_REQUIRED', 'The Task in Progress window is only available in the Electron desktop application.');
    }
    return app.taskWindow;
  }

  function requireBrowserPanel() {
    if (!app.browserPanel || typeof app.browserPanel.current !== 'function') {
      throw appError(409, 'DESKTOP_REQUIRED', 'The embedded browser is only available in the Electron desktop application.');
    }
    if (typeof app.browserPanel.setBounds !== 'function') {
      throw appError(409, 'DESKTOP_REQUIRED', 'The embedded browser is only available in the Electron desktop application.');
    }
    return app.browserPanel;
  }

  function requireConnectionWindow() {
    if (!app.connectionWindow || typeof app.connectionWindow.open !== 'function') {
      throw appError(409, 'DESKTOP_REQUIRED', 'The Account Connection window is only available in the Electron desktop application.');
    }
    return app.connectionWindow;
  }

  const DATA_IMAGE_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=\s]+$/i;
  const IMAGE_MIME_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
  const MAX_QUEUE_IMAGE_BYTES = 2 * 1024 * 1024;
  const ACCOUNT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

  async function queueImageToDataUrl(image, label) {
    const raw = String(image || '').trim();
    if (DATA_IMAGE_RE.test(raw)) return raw;
    if (!/^https?:\/\//i.test(raw)) throw appError(400, 'VALIDATION_ERROR', label + ' must be a PNG, JPEG or WEBP data URL or an http(s) image URL.');
    const fetchImpl = app.fetchImpl || globalThis.fetch;
    if (typeof fetchImpl !== 'function') throw appError(500, 'INTERNAL_ERROR', 'Image download is not available in this environment.');
    let response;
    try {
      response = await fetchImpl(raw, { signal: AbortSignal.timeout(15000), redirect: 'follow' });
    } catch (err) {
      throw appError(400, 'VALIDATION_ERROR', label + ' could not be downloaded: ' + ((err && err.message) || 'network error'));
    }
    if (!response || !response.ok) throw appError(400, 'VALIDATION_ERROR', label + ' could not be downloaded (HTTP ' + (response ? response.status : 'error') + ').');
    const mime = String((response.headers && response.headers.get && response.headers.get('content-type')) || '').split(';')[0].trim().toLowerCase();
    if (!IMAGE_MIME_EXT[mime]) throw appError(400, 'VALIDATION_ERROR', label + ' must be a PNG, JPEG or WEBP image.');
    const buffer = Buffer.from(await response.arrayBuffer());
    if (!buffer.length) throw appError(400, 'VALIDATION_ERROR', label + ' is empty.');
    if (buffer.length > MAX_QUEUE_IMAGE_BYTES) throw appError(400, 'VALIDATION_ERROR', label + ' is larger than 2 MB.');
    return 'data:' + mime + ';base64,' + buffer.toString('base64');
  }

  const handlers = {
    'app.info': async () => ({
      info: {
        name: app.settings.get('application.name'),
        version: app.version,
        backend: 'node',
        database: 'sqlite',
        electron: !!app.isElectron
      }
    }),
    'app.health': async () => ({
      status: 'ready',
      version: app.version,
      database: app.db.integrityCheck().status
    }),

    'settings.get': async payload => {
      requireObject(payload);
      if (payload.key !== undefined) {
        return { key: payload.key, value: app.settings.get(payload.key) };
      }
      return { settings: app.settings.getAll() };
    },
    'settings.set': async payload => {
      requireObject(payload);
      if (typeof payload.key !== 'string') throw badRequest('Setting key is required.', 'VALIDATION_ERROR', { field: 'key' });
      return app.settings.set(payload.key, payload.value);
    },

    'preferences.get': async () => ({ preferences: app.preferences.getAll() }),
    'preferences.set': async payload => {
      requireObject(payload);
      return app.preferences.setMany(payload);
    },

    'chrome.list': async () => app.chrome.listProfiles(),
    'chrome.open': async payload => {
      requireObject(payload);
      return app.chrome.launchOne(payload.id, { mode: 'single' });
    },
    'chrome.openBatch': async payload => app.chrome.openBatch(requireObject(payload)),
    'chrome.create': async payload => app.chrome.createOwnedProfile(requireObject(payload)),
    'chrome.rename': async payload => app.chrome.renameOwnedProfile(requireObject(payload)),
    'chrome.delete': async payload => app.chrome.deleteProfiles(requireObject(payload)),
    'chrome.deleteAll': async payload => app.chrome.deleteAll(requireObject(payload)),
    'chrome.closeAll': async payload => app.chrome.closeAll(requireObject(payload)),
    'chrome.closeSelected': async payload => app.chrome.closeSelected(requireObject(payload)),
    'chrome.restore': async payload => app.chrome.restorePersonal(requireObject(payload)),

    'services.list': async payload => app.services.list(requireObject(payload)),
    'services.search': async payload => app.services.search(requireObject(payload)),
    'services.get': async payload => app.services.get(requireObject(payload)),
    'services.save': async payload => {
      requireObject(payload);
      if (!isPlainObject(payload.record)) throw badRequest('Service record is required.', 'VALIDATION_ERROR', { field: 'record' });
      return app.services.saveRecord({ record: payload.record });
    },
    'services.update': async payload => {
      requireObject(payload);
      const record = payload.record !== undefined ? payload.record : payload.service;
      if (!isPlainObject(record)) throw badRequest('Service record is required.', 'VALIDATION_ERROR', { field: 'record' });
      return app.services.update({ id: payload.id, record });
    },
    'services.delete': async payload => {
      requireObject(payload);
      return app.services.delete({ id: payload.id });
    },
    'services.stats': async () => app.services.stats(),

    'reports.activity': async payload => app.reports.listActivity(requireObject(payload)),
    'reports.launchLogs': async payload => app.reports.listLaunchLogs(requireObject(payload)),
    'reports.errors': async payload => app.reports.listErrors(requireObject(payload)),
    'reports.resolveError': async payload => app.reports.resolveError(requireObject(payload)),
    'reports.exportCsv': async payload => app.reports.exportCsv(requireObject(payload)),
    'errors.report': async payload => {
      requireObject(payload);
      const id = app.reports.recordError({
        source: payload.source || 'frontend',
        action: payload.action || null,
        entityType: payload.entityType || null,
        entityId: payload.entityId || null,
        message: payload.message || 'Frontend reported an error',
        stack: typeof payload.stack === 'string' ? payload.stack : null,
        details: payload.details || null
      });
      return { id };
    },

    'db.integrity': async () => ({ integrity: app.db.integrityCheck() }),
    'db.backup': async payload => {
      requireObject(payload);
      return { backup: app.db.backup({ label: payload.label, skipIfExists: !!payload.skipIfExists }) };
    },
    'db.backups': async () => ({ backups: app.db.listBackups() }),
    'db.restore': async payload => ({ restore: app.db.restore(requireObject(payload)) }),
    'db.recovery': async () => ({ recovery: app.db.recoveryInfo }),

    'auth.status': async () => app.auth.status(),
    'auth.start': async payload => app.auth.start(requireObject(payload)),
    'auth.poll': async payload => app.auth.poll(requireObject(payload)),
    'auth.cancel': async payload => app.auth.cancel(requireObject(payload)),
    'auth.disconnect': async payload => app.auth.disconnect(requireObject(payload)),

    'publishing.status': async () => app.publishing.status(),
    'publishing.publish': async payload => app.publishing.publish(requireObject(payload)),

    'ai.status': async () => app.ai.status(),
    'listings.queue': async payload => app.listings.queue(payload),
    'listings.create': async payload => app.listings.createDraft(requireObject(payload)),
    'listings.enqueue': async payload => app.listings.enqueueBatch(requireObject(payload)),
    'listings.batch': async payload => app.listings.getBatch(requireObject(payload)),
    'listings.start': async payload => app.listings.startBatch(requireObject(payload)),
    'listings.cancel': async payload => app.listings.cancelBatch(requireObject(payload)),
    'listings.update': async payload => app.listings.updateItem(requireObject(payload)),
    'listings.retry': async payload => app.listings.retryBatch(requireObject(payload)),
    'listings.markPublishedManual': async payload => app.listings.markPublishedManually(requireObject(payload)),
    'listings.openMarketplace': async payload => app.listings.openMarketplace(payload),
    'listings.delete': async payload => app.listings.deleteItem(requireObject(payload)),

    'task.windowOpen': async payload => {
      requireObject(payload);
      return requireTaskWindow().open(payload.state);
    },
    'task.windowUpdate': async payload => {
      requireObject(payload);
      return requireTaskWindow().update(payload.state);
    },
    'task.windowStatus': async payload => {
      requireObject(payload);
      return requireTaskWindow().status();
    },

    'connection.windowOpen': async payload => {
      requireObject(payload);
      return requireConnectionWindow().open(payload.state);
    },
    'connection.windowStatus': async payload => {
      requireObject(payload);
      return requireConnectionWindow().status();
    },

    'workflow.status': async () => app.workflow.status(),
    'workflow.start': async payload => ({ workflow: await app.workflow.start(requireObject(payload)) }),
    'workflow.pause': async payload => {
      requireObject(payload);
      return { workflow: app.workflow.pause() };
    },
    'workflow.resume': async payload => {
      requireObject(payload);
      return { workflow: app.workflow.resume() };
    },
    'workflow.stop': async payload => {
      requireObject(payload);
      return { workflow: app.workflow.stop() };
    },
    'workflow.confirmPublish': async payload => ({ workflow: app.workflow.confirmPublish(requireObject(payload)) }),
    'workflow.declinePublish': async payload => ({ workflow: app.workflow.declinePublish(requireObject(payload)) }),
    'workflow.startFromQueue': async payload => {
      requireObject(payload);
      const listingId = typeof payload.listingId === 'string' ? payload.listingId.trim() : '';
      const accountId = typeof payload.accountId === 'string' ? payload.accountId.trim() : '';
      if (!listingId) throw badRequest('A listing draft from the Listing Queue is required.', 'VALIDATION_ERROR', { field: 'listingId' });
      if (!accountId) throw badRequest('An account is required to start the workflow.', 'VALIDATION_ERROR', { field: 'accountId' });
      const item = app.repos.listingQueue.get(listingId);
      if (!item) throw appError(404, 'LISTING_NOT_FOUND', 'The selected listing draft no longer exists in the Listing Queue.');
      if (item.status === 'published') throw appError(409, 'LISTING_ALREADY_PUBLISHED', 'This listing draft is already published.');
      const imagesIn = Array.isArray(item.images) ? item.images : [];
      if (!imagesIn.length) throw badRequest('The selected listing draft has no pictures attached.', 'VALIDATION_ERROR', { field: 'images' });
      if (imagesIn.length > 10) throw badRequest('The selected listing draft has more than 10 pictures.', 'VALIDATION_ERROR', { field: 'images' });
      const images = [];
      for (let i = 0; i < imagesIn.length; i++) {
        images.push(await queueImageToDataUrl(imagesIn[i], 'Draft picture ' + (i + 1)));
      }
      const listing = {
        listingId: item.id,
        title: item.title,
        description: item.description,
        price: item.price,
        category: item.category,
        condition: item.condition,
        location: item.location,
        images
      };
      await requireTaskWindow().open();
      return { workflow: await app.workflow.start({ accountId, listing }) };
    },
    'workflow.startFromService': async payload => {
      requireObject(payload);
      const serviceId = typeof payload.serviceId === 'string' ? payload.serviceId.trim() : '';
      const accountId = typeof payload.accountId === 'string' ? payload.accountId.trim() : '';
      if (!serviceId) throw badRequest('Select a saved service from Edit Service Data first.', 'VALIDATION_ERROR', { field: 'serviceId' });
      if (!ACCOUNT_ID_RE.test(accountId)) throw badRequest('Select an authenticated account for the browser workflow.', 'VALIDATION_ERROR', { field: 'accountId' });

      const service = app.services.get({ id: serviceId }).service;
      if (service.status !== 'service') {
        throw appError(409, 'SERVICE_INCOMPLETE', 'This Edit Service Data record is still a draft. Open Edit Service Data and use Save Service before starting the listing workflow.');
      }
      const missing = [];
      if (!service.numTabs) missing.push('Number of Tabs');
      if (!service.condition) missing.push('Condition');
      if (!service.category) missing.push('Category');
      if (!service.title) missing.push('Title');
      if (!service.description) missing.push('Description');
      if (!service.price) missing.push('Price');
      if (!service.location) missing.push('Location');
      const imagesIn = Array.isArray(service.images) ? service.images : [];
      if (!imagesIn.length) missing.push('Pictures');
      if (missing.length) {
        throw badRequest('The saved service is missing: ' + missing.join(', ') + '. Complete Edit Service Data and save it again.', 'VALIDATION_ERROR');
      }
      const condition = service.condition === 'New' ? 'New' : service.condition === 'Old' ? 'Used - Good' : '';
      if (!condition) throw badRequest('The saved service Condition must be "New" or "Old" to prepare a Marketplace listing.', 'VALIDATION_ERROR', { field: 'condition' });
      const location = String(service.location || '').trim();
      if (location.length > 200) throw badRequest('The saved service Location is longer than 200 characters. Shorten it in Edit Service Data and save again.', 'VALIDATION_ERROR', { field: 'location' });
      if (imagesIn.length > 10) throw badRequest('The saved service has more than 10 pictures.', 'VALIDATION_ERROR', { field: 'images' });
      const images = [];
      for (let i = 0; i < imagesIn.length; i++) {
        const img = imagesIn[i] || {};
        const dataUrl = typeof img.dataUrl === 'string' ? img.dataUrl.trim() : '';
        if (!/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/i.test(dataUrl)) {
          throw badRequest('Saved picture ' + (i + 1) + ' is not a valid JPG or PNG picture. Re-upload it in Edit Service Data.', 'VALIDATION_ERROR', { field: 'images' });
        }
        let bytes = 0;
        try { bytes = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64').length; } catch (err) { bytes = 0; }
        if (!bytes) throw badRequest('Saved picture ' + (i + 1) + ' is empty or unreadable. Re-upload it in Edit Service Data.', 'VALIDATION_ERROR', { field: 'images' });
        if (bytes > MAX_QUEUE_IMAGE_BYTES) {
          throw badRequest('Saved picture ' + (i + 1) + ' is larger than 2 MB. The listing workflow accepts pictures up to 2 MB; replace it in Edit Service Data.', 'VALIDATION_ERROR', { field: 'images' });
        }
        images.push(dataUrl);
      }

      // Validate desktop/auth/workflow state before creating or refreshing a draft so failures leave no stray drafts.
      const taskWindow = requireTaskWindow();
      if (!app.workflow.driver) throw appError(409, 'DESKTOP_REQUIRED', 'The browser-connected listing workflow needs the Electron desktop Browser Panel.');
      const connection = app.auth && typeof app.auth.getAuthorizedConnection === 'function' ? app.auth.getAuthorizedConnection(accountId) : null;
      if (!connection) {
        throw appError(409, 'ACCOUNT_NOT_AUTHENTICATED', 'Account ' + accountId + ' is not connected with official Facebook sign-in. Connect it with Official Login first — cookies, session tokens and passwords are never accepted.');
      }
      const before = app.workflow.snapshot();
      if (before && before.active === true && ['running', 'paused', 'awaiting_confirmation', 'publishing'].indexOf(String(before.status || '')) >= 0) {
        throw appError(409, 'WORKFLOW_RUNNING', 'A listing workflow is already in progress. Pause and stop it before starting a new one.');
      }

      const fields = {
        title: service.title,
        description: service.description,
        price: service.price,
        category: service.category,
        condition,
        location,
        tags: '',
        images
      };
      let draft;
      let draftReused = false;
      try {
        draft = app.listings.createDraft(Object.assign({}, fields, { allowDuplicate: false })).item;
      } catch (err) {
        if (!(err && err.code === 'DUPLICATE_LISTING' && err.details && err.details.duplicate)) throw err;
        const dup = err.details.duplicate;
        if (dup.status === 'published' || dup.status === 'published_manually') {
          throw appError(409, 'LISTING_ALREADY_PUBLISHED', 'An identical listing was already published — #' + dup.position + ' "' + dup.title + '". Change the saved service data before preparing another listing.');
        }
        if (dup.status === 'processing') {
          throw appError(409, 'LISTING_IN_PROGRESS', 'An identical listing is currently being processed — #' + dup.position + ' "' + dup.title + '". Wait for it to finish.');
        }
        draft = app.listings.updateItem(Object.assign({ id: dup.id, allowDuplicate: true }, fields)).item;
        draftReused = true;
      }
      await taskWindow.open();
      const workflow = await app.workflow.start({
        accountId,
        listing: {
          listingId: draft.id,
          title: draft.title,
          description: draft.description,
          price: draft.price,
          category: draft.category,
          condition: draft.condition,
          location: draft.location,
          images
        }
      });
      return { workflow, draft, draftReused, serviceId: service.id };
    },

    'browser.status': async () => ({ browser: requireBrowserPanel().current() }),
    'browser.show': async payload => {
      requireObject(payload);
      return { browser: requireBrowserPanel().show(payload.accountId) };
    },
    'browser.hide': async payload => {
      requireObject(payload);
      return { browser: requireBrowserPanel().hide() };
    },
    'browser.reload': async payload => {
      requireObject(payload);
      return { browser: await requireBrowserPanel().reload() };
    },
    'browser.openLogin': async payload => {
      requireObject(payload);
      return { browser: await requireBrowserPanel().openLogin(payload.accountId) };
    },
    'browser.layout': async payload => {
      requireObject(payload);
      return { browser: requireBrowserPanel().setBounds({ x: payload.x, y: payload.y, width: payload.width, height: payload.height }) };
    },
    'browser.navigate': async payload => {
      requireObject(payload);
      return { browser: await requireBrowserPanel().navigate(payload.url, payload.tabId) };
    },
    'browser.back': async payload => {
      requireObject(payload);
      return { browser: requireBrowserPanel().back(payload.tabId) };
    },
    'browser.forward': async payload => {
      requireObject(payload);
      return { browser: requireBrowserPanel().forward(payload.tabId) };
    },
    'browser.home': async payload => {
      requireObject(payload);
      return { browser: await requireBrowserPanel().home(payload.accountId) };
    },
    'browser.newTab': async payload => {
      requireObject(payload);
      return { browser: await requireBrowserPanel().newTab(payload.accountId, payload.url) };
    },
    'browser.closeTab': async payload => {
      requireObject(payload);
      return { browser: requireBrowserPanel().closeTab(payload.tabId) };
    },
    'browser.activateTab': async payload => {
      requireObject(payload);
      return { browser: requireBrowserPanel().activateTab(payload.tabId) };
    }
  };

  function hasChannel(channel) {
    return typeof channel === 'string' && Object.prototype.hasOwnProperty.call(handlers, channel);
  }

  async function invoke(channel, payload) {
    if (!hasChannel(channel)) throw notFound('Unknown backend operation.', 'UNKNOWN_OPERATION');
    let input = payload;
    if (input === undefined || input === null) input = {};
    if (!isPlainObject(input)) throw badRequest('Request payload must be an object.', 'VALIDATION_ERROR');
    try {
      const result = await handlers[channel](input);
      return isPlainObject(result) ? result : {};
    } catch (err) {
      if (err instanceof AppError) throw err;
      let reportId = null;
      try {
        reportId = app.reports.recordError({
          source: 'backend',
          action: channel,
          message: err && err.message ? err.message : String(err),
          stack: err && err.stack ? err.stack : null,
          details: { code: err && err.code }
        });
      } catch (e) {}
      const suffix = reportId ? ' (Error report #' + reportId + ')' : '';
      throw appError(500, 'INTERNAL_ERROR', 'Unexpected backend error. Details were written to the error log.' + suffix);
    }
  }

  return {
    invoke,
    hasChannel,
    listChannels() { return Object.keys(handlers); }
  };
}

module.exports = { createOperations };
