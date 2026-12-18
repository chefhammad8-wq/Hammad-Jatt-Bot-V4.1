'use strict';

const { AppError, appError, toPublicError } = require('../utils/errors');
const { isPlainObject } = require('../utils/validation');

const IPC_CHANNEL = 'hj:invoke';

function createIpcDispatcher(options = {}) {
  const operations = options.operations;
  const isTrustedSender = typeof options.isTrustedSender === 'function' ? options.isTrustedSender : () => false;
  const logger = options.logger || null;

  return async function handleIpc(event, request) {
    try {
      if (!isTrustedSender(event)) {
        if (logger) logger.warn('ipc', 'Blocked IPC request from an untrusted sender.');
        return { ok: false, error: 'Request blocked: untrusted sender.', code: 'FORBIDDEN' };
      }
      if (!isPlainObject(request)) {
        return { ok: false, error: 'IPC request must be an object.', code: 'VALIDATION_ERROR' };
      }
      const channel = request.channel;
      if (typeof channel !== 'string' || !channel) {
        return { ok: false, error: 'IPC channel is required.', code: 'VALIDATION_ERROR' };
      }
      if (!operations || typeof operations.hasChannel !== 'function' || !operations.hasChannel(channel)) {
        return { ok: false, error: 'Unknown backend operation.', code: 'UNKNOWN_OPERATION', statusCode: 404 };
      }
      if (request.payload !== undefined && request.payload !== null && !isPlainObject(request.payload)) {
        return { ok: false, error: 'Request payload must be an object.', code: 'VALIDATION_ERROR', statusCode: 400 };
      }
      const payload = request.payload === undefined || request.payload === null ? {} : request.payload;
      const data = await operations.invoke(channel, payload);
      return Object.assign({ ok: true }, isPlainObject(data) ? data : {});
    } catch (err) {
      if (err instanceof AppError) {
        return { ok: false, error: err.message, code: err.code, statusCode: err.statusCode };
      }
      let reportId = null;
      try {
        if (logger) logger.error('ipc', 'Unexpected IPC handler error.', { error: err && err.message ? err.message : String(err) });
      } catch (e) {}
      return { ok: false, error: 'Unexpected desktop error.' + (reportId ? ' (Error report #' + reportId + ')' : ''), code: 'INTERNAL_ERROR', statusCode: 500 };
    }
  };
}

function registerIpcHandlers(options = {}) {
  const ipcMain = options.ipcMain;
  if (!ipcMain || typeof ipcMain.handle !== 'function') throw new Error('ipcMain.handle is required.');
  const channel = options.channel || IPC_CHANNEL;
  const handler = createIpcDispatcher({
    operations: options.operations,
    isTrustedSender: options.isTrustedSender,
    logger: options.logger
  });
  ipcMain.handle(channel, handler);
  return {
    channel,
    unregister() {
      try { ipcMain.removeHandler(channel); } catch (e) {}
    }
  };
}

module.exports = {
  IPC_CHANNEL,
  createIpcDispatcher,
  registerIpcHandlers
};
