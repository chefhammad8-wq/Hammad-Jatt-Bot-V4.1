'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// Sandboxed preloads cannot require local project files, so these names must match CONNECTION_CHANNELS in backend/connectionWindow.js.
const CONNECTION_STATE_CHANNEL = 'hj:connection-window:state';
const CONNECTION_GET_CHANNEL = 'hj:connection-window:get';
const CONNECTION_CLOSE_CHANNEL = 'hj:connection-window:close';
const CONNECTION_MINIMIZE_CHANNEL = 'hj:connection-window:minimize';
const CONNECTION_INVOKE_CHANNEL = 'hj:connection-window:invoke';

const connectionApi = Object.freeze({
  isConnectionWindow: true,
  platform: process.platform,
  getState() { return ipcRenderer.invoke(CONNECTION_GET_CHANNEL); },
  onState(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, state) => { callback(state); };
    ipcRenderer.on(CONNECTION_STATE_CHANNEL, listener);
    return () => { try { ipcRenderer.removeListener(CONNECTION_STATE_CHANNEL, listener); } catch (e) {} };
  },
  invoke(channel, payload) {
    if (typeof channel !== 'string' || !channel) {
      return Promise.resolve({ ok: false, error: 'IPC channel is required.', code: 'VALIDATION_ERROR', statusCode: 400 });
    }
    const body = payload === undefined || payload === null ? {} : payload;
    if (typeof body !== 'object' || Array.isArray(body)) {
      return Promise.resolve({ ok: false, error: 'IPC payload must be an object.', code: 'VALIDATION_ERROR', statusCode: 400 });
    }
    return ipcRenderer.invoke(CONNECTION_INVOKE_CHANNEL, { channel, payload: body });
  },
  close() { return ipcRenderer.invoke(CONNECTION_CLOSE_CHANNEL); },
  minimize() { return ipcRenderer.invoke(CONNECTION_MINIMIZE_CHANNEL); }
});

contextBridge.exposeInMainWorld('hjConnection', connectionApi);
