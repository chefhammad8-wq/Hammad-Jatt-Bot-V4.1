'use strict';

const fs = require('fs');
const path = require('path');
const { createLogger } = require('../utils/logger');
const { DatabaseManager } = require('../database');
const { createRepositories } = require('../database/repositories');
const { SettingsService, PreferencesService } = require('../services/settingsService');
const { ReportService } = require('../services/reportService');
const { ServiceManager } = require('../services/serviceManager');
const { ChromeManager } = require('../chrome/chromeManager');
const { OfficialAuthService } = require('../services/officialAuthService');
const { PublishingService } = require('../services/publishingService');
const { AiListingService } = require('../services/aiListingService');
const { ListingEngineService } = require('../services/listingEngineService');
const { createListingWorkflowService } = require('../services/listingWorkflowService');
const { createOperations } = require('./operations');

const APP_VERSION = '4.1.0';
const APP_NAME = 'Hammad Jatt Bot V4.1';

function createApplication(options = {}) {
  const projectRoot = path.resolve(options.projectRoot || path.resolve(__dirname, '..'));
  const dataDir = path.resolve(options.dataDir || process.env.HJBOT_DATA_DIR || path.join(projectRoot, 'data'));
  const logsDir = path.resolve(options.logsDir || process.env.HJBOT_LOGS_DIR || path.join(projectRoot, 'logs'));
  const logger = createLogger({ logsDir });

  let dbManager = null;
  let recovery = null;
  try {
    dbManager = new DatabaseManager({ dataDir, logger });
    recovery = dbManager.open();
  } catch (err) {
    logger.error('app', 'Database initialization failed.', { error: err && err.message, code: err && err.code });
    throw err;
  }

  const repos = createRepositories(dbManager);
  const reports = new ReportService({ dbManager, repos, logger });
  const settings = new SettingsService({ repos, reports });
  const preferences = new PreferencesService({ repos, reports });
  reports.settings = settings;
  settings.seedDefaults();
  preferences.seedDefaults();

  const services = new ServiceManager({ dbManager, repos, reports });
  const chrome = new ChromeManager({
    dbManager, repos, reports, logger,
    findChromeImpl: typeof options.chromeLocator === 'function' ? options.chromeLocator : undefined,
    listChromeProcessesImpl: typeof options.chromeListProcesses === 'function' ? options.chromeListProcesses : undefined,
    terminatePidImpl: typeof options.chromeTerminatePid === 'function' ? options.chromeTerminatePid : undefined
  });
  const auth = new OfficialAuthService({
    projectRoot, dataDir, logger, reports,
    openExternal: options.openExternal,
    configFile: options.authConfigFile,
    env: options.authEnv,
    fetchImpl: options.fetchImpl
  });
  const publishing = new PublishingService({
    dataDir, logger, reports, auth,
    configFile: options.publishingConfigFile,
    env: options.publishingEnv,
    fetchImpl: options.fetchImpl
  });
  const ai = new AiListingService({
    dataDir, logger, reports,
    configFile: options.aiConfigFile,
    env: options.aiEnv,
    fetchImpl: options.fetchImpl
  });
  const listings = new ListingEngineService({
    repos, reports, logger, ai, publishing, auth,
    openExternal: options.openExternal
  });
  const workflow = createListingWorkflowService({
    driver: options.workflowDriver || null,
    auth, logger, reports, dataDir,
    queue: listings,
    baseUrl: options.browserBaseUrl || process.env.HJBOT_FB_BASE_URL || undefined
  });

  let closed = false;
  const app = {
    projectRoot,
    dataDir,
    logsDir,
    version: APP_VERSION,
    name: settings.get('application.name'),
    isElectron: false,
    logger,
    db: dbManager,
    repos,
    reports,
    settings,
    preferences,
    services,
    chrome,
    auth,
    publishing,
    ai,
    listings,
    workflow,
    browserPanel: null,
    recovery,
    taskWindow: null,
    connectionWindow: null,
    operations: null,
    close() {
      if (closed) return;
      closed = true;
      try { workflow.shutdown(); } catch (err) { logger.warn('app', 'Error while shutting down the listing workflow.', { error: err.message }); }
      try { listings.shutdown(); } catch (err) { logger.warn('app', 'Error while shutting down the listing engine.', { error: err.message }); }
      try { auth.close(); } catch (err) { logger.warn('app', 'Error while closing official auth service.', { error: err.message }); }
      try { dbManager.close(); } catch (err) { logger.warn('app', 'Error while closing database.', { error: err.message }); }
    }
  };
  app.operations = createOperations(app);

  if (recovery && recovery.status !== 'ok') {
    reports.recordError({
      source: 'database',
      action: 'startup_recovery',
      message: 'Local database required recovery at startup (' + recovery.status + ').',
      details: {
        status: recovery.status,
        backupUsed: recovery.backupUsed,
        corruptFile: recovery.corruptFile,
        reason: recovery.reason,
        rejectedBackups: recovery.rejectedBackups || []
      }
    });
  }

  let startupBackup = null;
  if (options.autoBackupOnStart !== false) {
    try {
      const autoBackup = settings.get('application.autoBackupOnStart');
      if (autoBackup) {
        startupBackup = dbManager.backup({ label: 'startup-' + new Date().toISOString().slice(0, 10).replace(/-/g, ''), skipIfExists: true });
      }
    } catch (err) {
      logger.warn('app', 'Startup database backup failed.', { error: err.message });
      reports.record({
        level: 'warn', category: 'database', action: 'startup_backup_failed',
        message: 'Startup database backup failed: ' + (err.message || 'unknown error')
      });
    }
  }

  reports.record({
    category: 'app', action: 'app_start', entityType: 'application', entityId: 'backend',
    message: 'Backend started (' + APP_VERSION + ').',
    details: {
      version: APP_VERSION,
      dataDirName: path.basename(dataDir),
      recoveryStatus: recovery ? recovery.status : 'ok',
      migrationsApplied: (dbManager.migrationsApplied || []).map(m => m.version),
      startupBackup: startupBackup ? startupBackup.fileName : null
    }
  });

  app.startupBackup = startupBackup;
  return app;
}

module.exports = { createApplication, APP_VERSION, APP_NAME };
