'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// Sandboxed preloads cannot require local project files, so the channel name must match IPC_CHANNEL in ipc/ipcHandlers.js.
const IPC_CHANNEL = 'hj:invoke';

const desktopApi = Object.freeze({
  isDesktop: true,
  platform: process.platform,
  invoke(channel, payload) {
    if (typeof channel !== 'string' || !channel) {
      return Promise.reject(new Error('IPC channel is required.'));
    }
    const body = payload === undefined || payload === null ? {} : payload;
    if (typeof body !== 'object' || Array.isArray(body)) {
      return Promise.reject(new Error('IPC payload must be an object.'));
    }
    return ipcRenderer.invoke(IPC_CHANNEL, { channel, payload: body });
  }
});

contextBridge.exposeInMainWorld('hjDesktop', desktopApi);
