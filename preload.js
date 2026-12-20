'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
	if (typeof callback !== 'function') {
		return () => {};
	}
	const handler = (_event, payload) => {
		callback(payload);
	};
	ipcRenderer.on(channel, handler);
	return () => {
		ipcRenderer.removeListener(channel, handler);
	};
}

const api = Object.freeze({
	getInitData: () => ipcRenderer.invoke('app:init-data'),
	setSetting: (key, value) => ipcRenderer.invoke('config:set', key, value),
	resetSettings: () => ipcRenderer.invoke('config:reset'),
	openCadFile: () => ipcRenderer.invoke('dialog:open-cad-file'),
	saveExportFile: (payload) => ipcRenderer.invoke('dialog:save-export-file', payload),
	nestEvaluateBatch: (payload) => ipcRenderer.send('nest:evaluate-batch', payload),
	nestStop: () => ipcRenderer.invoke('nest:stop'),
	nestReset: () => ipcRenderer.invoke('nest:reset'),
	onNestResponse: (callback) => subscribe('nest:response', callback),
	onNestProgress: (callback) => subscribe('nest:progress', callback),
	onNestError: (callback) => subscribe('nest:error', callback),
	getUpdateState: () => ipcRenderer.invoke('update:get-state'),
	checkForUpdates: () => ipcRenderer.invoke('update:check'),
	downloadUpdate: () => ipcRenderer.invoke('update:download'),
	cancelUpdateDownload: () => ipcRenderer.invoke('update:cancel-download'),
	installUpdate: (opts) => ipcRenderer.invoke('update:install', opts),
	openReleasePage: (url) => ipcRenderer.invoke('update:open-release', url),
	onUpdateStateChanged: (callback) => subscribe('update:state-changed', callback)
});

contextBridge.exposeInMainWorld('deepnestApi', api);
