'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const API_ARG_PREFIX = '--kiran-api-url=';
const rawApiArg = process.argv.find((arg) => typeof arg === 'string' && arg.startsWith(API_ARG_PREFIX));
const parsedApiUrl = rawApiArg ? rawApiArg.slice(API_ARG_PREFIX.length).trim().replace(/\/+$/, '') : '';
const API_BASE_URL = /^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(parsedApiUrl)
  ? parsedApiUrl
  : 'http://127.0.0.1:8000';

/**
 * Narrow, security-hardened bridge exposed to the React renderer.
 * Never exposes fs, child_process, raw ipcRenderer, or arbitrary shell execution.
 */
contextBridge.exposeInMainWorld('kiranDesktop', Object.freeze({
  apiBaseUrl: API_BASE_URL,
  appVersion: '1.0.0',
  platform: process.platform,
  isDesktop: true,
  getStatus: () => ipcRenderer.invoke('kiran:get-status'),
  onStatus: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('kiran:status', handler);
    return () => ipcRenderer.removeListener('kiran:status', handler);
  },
  openExternal: (url) => {
    if (typeof url !== 'string' || !url.startsWith('https://')) {
      return Promise.resolve(false);
    }
    return ipcRenderer.invoke('kiran:open-external', url);
  },
  retryStartup: () => ipcRenderer.invoke('kiran:retry-startup'),
  closeApp: () => ipcRenderer.invoke('kiran:close-app'),
}));
