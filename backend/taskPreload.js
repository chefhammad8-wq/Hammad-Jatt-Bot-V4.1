'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// Sandboxed preloads cannot require local project files, so these names must match TASK_CHANNELS in backend/taskWindow.js.
const TASK_STATE_CHANNEL = 'hj:task-window:state';
const TASK_GET_CHANNEL = 'hj:task-window:get';
const TASK_CLOSE_CHANNEL = 'hj:task-window:close';
const TASK_MINIMIZE_CHANNEL = 'hj:task-window:minimize';
const TASK_INVOKE_CHANNEL = 'hj:task-window:invoke';

const taskApi = Object.freeze({
  isTaskWindow: true,
  platform: process.platform,
  getState() { return ipcRenderer.invoke(TASK_GET_CHANNEL); },
  onState(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, state) => { callback(state); };
    ipcRenderer.on(TASK_STATE_CHANNEL, listener);
    return () => { try { ipcRenderer.removeListener(TASK_STATE_CHANNEL, listener); } catch (e) {} };
  },
  invoke(channel, payload) {
    if (typeof channel !== 'string' || !channel) {
      return Promise.resolve({ ok: false, error: 'IPC channel is required.', code: 'VALIDATION_ERROR', statusCode: 400 });
    }
    const body = payload === undefined || payload === null ? {} : payload;
    if (typeof body !== 'object' || Array.isArray(body)) {
      return Promise.resolve({ ok: false, error: 'IPC payload must be an object.', code: 'VALIDATION_ERROR', statusCode: 400 });
    }
    return ipcRenderer.invoke(TASK_INVOKE_CHANNEL, { channel, payload: body });
  },
  close() { return ipcRenderer.invoke(TASK_CLOSE_CHANNEL); },
  minimize() { return ipcRenderer.invoke(TASK_MINIMIZE_CHANNEL); }
});

contextBridge.exposeInMainWorld('hjTask', taskApi);
