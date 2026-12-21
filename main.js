'use strict';

const { app, BrowserWindow, dialog, ipcMain, nativeTheme, screen, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { NestingPool } = require('./engine/pool.js');
const backend = require('./engine/geometry-backend.js');
const { AppUpdater, RELEASES_BASE_URL, validateReleaseUrl } = require('./engine/updater.js');

app.setName('AnonyNesting');

const DEFAULT_CONVERSION_SERVER = 'http://convert.deepnest.io';
const CONVERSION_TIMEOUT_MS = 30000;

const DEFAULT_CONFIG = Object.freeze({
	units: 'mm',
	theme: 'light',
	scale: 72, // stored in units/inch
	spacing: 0,
	curveTolerance: 0.72, // stored in native SVG units
	rotations: 4,
	threads: 4,
	populationSize: 10,
	mutationRate: 10,
	placementType: 'box', // 'gravity' | 'box' | 'convexhull'
	mergeLines: true,
	timeRatio: 0.5, // 0 = material only, 1 = time/material balanced
	simplify: false,
	dxfImportScale: '1',
	dxfExportScale: '72',
	endpointTolerance: 0.36,
	conversionServer: DEFAULT_CONVERSION_SERVER,
	autoCheckUpdates: true,
	lastFileDir: ''
});

const ALLOWED_SETTING_KEYS = new Set(Object.keys(DEFAULT_CONFIG));
const ALLOWED_PLACEMENT_TYPES = new Set(['gravity', 'box', 'convexhull']);
const ALLOWED_UNITS = new Set(['inch', 'mm', 'cm']);
const ALLOWED_THEMES = new Set(['light', 'dark']);
const ALLOWED_DXF_SCALES = new Set(['1', '6', '12', '2.54', '2.83465', '25.4', '28.3465', '72']);

let mainWindow = null;
let settingsCache = null;
let pool = new NestingPool({ threads: DEFAULT_CONFIG.threads });
let activeRunId = 0;
let isInstallingUpdate = false;
let bootUpdateTimer = null;
let bootUpdateScheduled = false;

const updater = new AppUpdater({
	currentVersion: app.getVersion(),
	isPackaged: app.isPackaged,
	resourcesPath: process.resourcesPath,
	env: process.env,
	onStateChanged: (snap) => sendToMain('update:state-changed', snap)
});

function getSettingsPath() {
	return path.join(app.getPath('userData'), 'settings.json');
}

function validateConversionUrl(rawUrl) {
	const candidate = (typeof rawUrl === 'string' && rawUrl.trim()) ? rawUrl.trim() : DEFAULT_CONVERSION_SERVER;
	let parsed;
	try {
		parsed = new URL(candidate);
	} catch {
		throw new Error('URL do servidor de conversão inválida.');
	}
	if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
		throw new Error('A URL do servidor de conversão deve usar http ou https.');
	}
	return parsed.href;
}

function getThemeBackgroundColor(theme) {
	return theme === 'dark' ? '#1E2024' : '#F5F7F9';
}

function applyNativeTheme(theme) {
	const t = theme === 'dark' ? 'dark' : 'light';
	nativeTheme.themeSource = t;
	if (mainWindow && !mainWindow.isDestroyed()) {
		mainWindow.setBackgroundColor(getThemeBackgroundColor(t));
	}
}

function sanitizeSettingValue(key, rawValue) {
	switch (key) {
		case 'units': {
			const v = String(rawValue);
			return ALLOWED_UNITS.has(v) ? v : null;
		}
		case 'theme': {
			const v = String(rawValue);
			return ALLOWED_THEMES.has(v) ? v : null;
		}
		case 'placementType': {
			const v = String(rawValue);
			return ALLOWED_PLACEMENT_TYPES.has(v) ? v : null;
		}
		case 'mergeLines':
		case 'simplify':
		case 'autoCheckUpdates':
			return typeof rawValue === 'boolean' ? rawValue : null;
		case 'scale': {
			const v = Number(rawValue);
			return Number.isFinite(v) && v >= 1 ? v : null;
		}
		case 'spacing': {
			const v = Number(rawValue);
			return Number.isFinite(v) && v >= 0 ? v : null;
		}
		case 'curveTolerance': {
			const v = Number(rawValue);
			return Number.isFinite(v) && v > 0 ? v : null;
		}
		case 'endpointTolerance': {
			const v = Number(rawValue);
			return Number.isFinite(v) && v >= 0 ? v : null;
		}
		case 'rotations': {
			const v = Math.floor(Number(rawValue));
			return Number.isFinite(v) && v >= 1 && v <= 32 ? v : null;
		}
		case 'threads': {
			const v = Math.floor(Number(rawValue));
			return Number.isFinite(v) && v >= 1 && v <= 8 ? v : null;
		}
		case 'populationSize': {
			const v = Math.floor(Number(rawValue));
			return Number.isFinite(v) && v >= 3 ? v : null;
		}
		case 'mutationRate': {
			const v = Math.floor(Number(rawValue));
			return Number.isFinite(v) && v >= 1 && v <= 50 ? v : null;
		}
		case 'timeRatio': {
			const v = Number(rawValue);
			return Number.isFinite(v) && v >= 0 && v <= 1 ? v : null;
		}
		case 'dxfImportScale':
		case 'dxfExportScale': {
			const v = String(rawValue);
			return ALLOWED_DXF_SCALES.has(v) ? v : null;
		}
		case 'conversionServer': {
			try {
				return validateConversionUrl(rawValue);
			} catch {
				return null;
			}
		}
		case 'lastFileDir':
			return typeof rawValue === 'string' ? rawValue.trim().slice(0, 1024) : '';
		default:
			return null;
	}
}

function getDialogInitialDir() {
	try {
		const dir = (settingsCache || loadSettingsSync()).lastFileDir;
		if (dir && typeof dir === 'string' && fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
			return dir;
		}
	} catch (_err) {
		// Fallback to default OS dialog location if saved folder is unavailable
	}
	return undefined;
}

async function rememberFileDir(filePath) {
	if (!filePath || typeof filePath !== 'string') return;
	const dir = path.dirname(filePath);
	if (!dir) return;
	try {
		const current = settingsCache || loadSettingsSync();
		if (current.lastFileDir === dir) return;
		const updated = Object.assign({}, current, { lastFileDir: dir });
		settingsCache = updated;
		await persistSettingsAtomic(updated);
	} catch (err) {
		console.warn('[AnonyNesting] Failed to persist lastFileDir:', err.message);
	}
}

function loadSettingsSync() {
	const merged = Object.assign({}, DEFAULT_CONFIG);
	try {
		let p = getSettingsPath();
		if (!fs.existsSync(p)) {
			// Preserve existing user preferences after renaming app from deepnest -> anonynesting
			const legacyPath = path.join(app.getPath('appData'), 'deepnest', 'settings.json');
			if (fs.existsSync(legacyPath)) {
				p = legacyPath;
			}
		}
		if (fs.existsSync(p)) {
			const raw = JSON.parse(fs.readFileSync(p, 'utf-8'));
			if (raw && typeof raw === 'object') {
				for (const key of ALLOWED_SETTING_KEYS) {
					if (Object.prototype.hasOwnProperty.call(raw, key)) {
						const clean = sanitizeSettingValue(key, raw[key]);
						if (clean !== null) {
							merged[key] = clean;
						}
					}
				}
			}
		}
	} catch (err) {
		console.warn('[AnonyNesting] Failed to load settings, using defaults:', err.message);
	}
	settingsCache = merged;
	return settingsCache;
}

async function persistSettingsAtomic(settingsObj) {
	const p = getSettingsPath();
	const dir = path.dirname(p);
	await fs.promises.mkdir(dir, { recursive: true });
	const tmp = p + '.tmp.' + process.pid;
	await fs.promises.writeFile(tmp, JSON.stringify(settingsObj, null, 2), 'utf-8');
	await fs.promises.rename(tmp, p);
}

function sendToMain(channel, payload) {
	if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents && !mainWindow.webContents.isDestroyed()) {
		mainWindow.webContents.send(channel, payload);
	}
}

function cleanLegacyCache() {
	try {
		const p = path.join(__dirname, 'nfpcache');
		if (fs.existsSync(p)) {
			fs.rmSync(p, { recursive: true, force: true });
		}
	} catch (err) {
		console.warn('[AnonyNesting] Could not clean legacy nfpcache:', err.message);
	}
}

async function convertViaServer(targetFormat, fileBuffer, filename, mimeType) {
	const settings = settingsCache || loadSettingsSync();
	const serverUrl = validateConversionUrl(settings.conversionServer);

	const form = new FormData();
	form.append('format', targetFormat);
	form.append('fileUpload', new Blob([fileBuffer], { type: mimeType || 'application/octet-stream' }), filename);

	const response = await fetch(serverUrl, {
		method: 'POST',
		body: form,
		signal: AbortSignal.timeout(CONVERSION_TIMEOUT_MS)
	});

	if (!response.ok) {
		throw new Error(`O servidor de conversão respondeu com erro HTTP ${response.status}.`);
	}

	const text = await response.text();
	if (!text || !text.trim()) {
		throw new Error('O servidor de conversão retornou uma resposta vazia.');
	}
	if (text.trimStart().toLowerCase().startsWith('error')) {
		throw new Error(text.replace(/^error:?\s*/i, '').trim() || 'Falha na conversão do arquivo.');
	}
	if (targetFormat === 'svg' && !/<svg[\s>]/i.test(text)) {
		throw new Error('O servidor de conversão não retornou um arquivo SVG válido.');
	}
	return text;
}

function createMainWindow() {
	const { width, height } = screen.getPrimaryDisplay().workAreaSize;
	const frameless = process.platform === 'darwin';
	const initialTheme = (settingsCache || loadSettingsSync()).theme;
	applyNativeTheme(initialTheme);

	mainWindow = new BrowserWindow({
		width: Math.ceil(width * 0.9),
		height: Math.ceil(height * 0.9),
		minWidth: 720,
		minHeight: 500,
		frame: !frameless,
		show: false,
		icon: path.join(__dirname, 'icon.ico'),
		backgroundColor: getThemeBackgroundColor(initialTheme),
		webPreferences: {
			preload: path.join(__dirname, 'preload.js'),
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true
		}
	});

	mainWindow.setMenu(null);

	mainWindow.loadFile(path.join(__dirname, 'main', 'index.html'));

	mainWindow.once('ready-to-show', () => {
		if (mainWindow && !mainWindow.isDestroyed()) {
			mainWindow.show();
		}
		if (!bootUpdateScheduled) {
			bootUpdateScheduled = true;
			bootUpdateTimer = setTimeout(() => {
				bootUpdateTimer = null;
				const currentSettings = settingsCache || DEFAULT_CONFIG;
				const snap = updater.getState();
				if (currentSettings.autoCheckUpdates === true && snap.status === 'idle' && snap.lastCheckedAt === null) {
					updater.checkForUpdates({ silent: true }).catch(() => {});
				}
			}, 4000);
		}
	});

	mainWindow.on('closed', () => {
		mainWindow = null;
	});
}

// Single-instance lock (replaces removed app.makeSingleInstance)
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
	app.quit();
} else {
	app.on('second-instance', () => {
		if (mainWindow && !mainWindow.isDestroyed()) {
			if (mainWindow.isMinimized()) mainWindow.restore();
			mainWindow.focus();
		}
	});

	// Register IPC handlers
	ipcMain.handle('app:init-data', async () => {
		const settings = settingsCache || loadSettingsSync();
		return {
			version: app.getVersion(),
			settings: Object.assign({}, settings),
			defaultSettings: Object.assign({}, DEFAULT_CONFIG),
			nativeEngine: backend.isNative
		};
	});

	ipcMain.handle('config:set', async (_event, key, value) => {
		if (!ALLOWED_SETTING_KEYS.has(key)) {
			throw new Error(`Configuração desconhecida: ${String(key)}.`);
		}
		const clean = sanitizeSettingValue(key, value);
		if (clean === null) {
			throw new Error(`Valor inválido para a configuração "${key}".`);
		}
		const current = settingsCache || loadSettingsSync();
		const updated = Object.assign({}, current, { [key]: clean });
		await persistSettingsAtomic(updated);
		settingsCache = updated;
		if (key === 'theme') {
			applyNativeTheme(updated.theme);
		}
		return Object.assign({}, updated);
	});

	ipcMain.handle('config:reset', async () => {
		const prevDir = (settingsCache || loadSettingsSync()).lastFileDir || '';
		const updated = Object.assign({}, DEFAULT_CONFIG, { lastFileDir: prevDir });
		await persistSettingsAtomic(updated);
		settingsCache = updated;
		applyNativeTheme(updated.theme);
		return Object.assign({}, updated);
	});

	ipcMain.handle('dialog:open-cad-file', async () => {
		const initialDir = getDialogInitialDir();
		const openOpts = {
			title: 'Importar arquivo CAD',
			properties: ['openFile'],
			filters: [
				{ name: 'Arquivos CAD (SVG, DXF, CDR)', extensions: ['svg', 'dxf', 'cdr'] }
			]
		};
		if (initialDir) {
			openOpts.defaultPath = initialDir;
		}
		const result = await dialog.showOpenDialog(mainWindow, openOpts);

		if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
			return { canceled: true };
		}

		const filePath = result.filePaths[0];
		await rememberFileDir(filePath);
		const ext = path.extname(filePath).toLowerCase();
		const filename = path.basename(filePath);

		if (ext === '.svg') {
			try {
				const content = await fs.promises.readFile(filePath, 'utf-8');
				const dirUrl = pathToFileURL(path.dirname(filePath)).href;
				return { canceled: false, filename, dirUrl, ext, content };
			} catch (err) {
				return {
					canceled: false,
					error: `Não foi possível ler o arquivo: ${err.message}. Verifique as permissões e tente novamente.`
				};
			}
		}

		if (ext === '.dxf' || ext === '.cdr') {
			try {
				const buf = await fs.promises.readFile(filePath);
				const svgBody = await convertViaServer('svg', buf, filename, 'application/octet-stream');
				return { canceled: false, filename, dirUrl: null, ext, content: svgBody };
			} catch (err) {
				const msg = err && err.name === 'TimeoutError'
					? 'O servidor de conversão de arquivos demorou demais para responder. Verifique sua conexão ou importe um arquivo SVG.'
					: (err && err.message ? err.message : 'Não foi possível conectar ao servidor de conversão de arquivos. Verifique sua conexão ou importe um arquivo SVG.');
				return { canceled: false, error: msg };
			}
		}

		return { canceled: false, error: `Formato de arquivo não suportado: ${ext || filename}.` };
	});

	ipcMain.handle('dialog:save-export-file', async (_event, payload) => {
		const format = payload && payload.format === 'dxf' ? 'dxf' : 'svg';
		const svgContent = payload && typeof payload.svgContent === 'string' ? payload.svgContent : '';
		if (!svgContent) {
			return { canceled: false, error: 'Não há conteúdo para exportar.' };
		}

		const initialDir = getDialogInitialDir();
		const defaultFilename = `anonynesting-encaixe.${format}`;
		const result = await dialog.showSaveDialog(mainWindow, {
			title: format === 'dxf' ? 'Exportar DXF do AnonyNesting' : 'Exportar SVG do AnonyNesting',
			defaultPath: initialDir ? path.join(initialDir, defaultFilename) : defaultFilename,
			filters: format === 'dxf'
				? [{ name: 'Arquivos DXF', extensions: ['dxf'] }]
				: [{ name: 'Arquivos SVG', extensions: ['svg'] }]
		});

		if (result.canceled || !result.filePath) {
			return { canceled: true };
		}

		const filePath = result.filePath;
		await rememberFileDir(filePath);

		if (format === 'svg') {
			try {
				await fs.promises.writeFile(filePath, svgContent, 'utf-8');
				return { canceled: false, saved: true, filename: path.basename(filePath) };
			} catch (err) {
				return { canceled: false, error: `Não foi possível salvar o arquivo SVG: ${err.message}` };
			}
		}

		try {
			const dxfBody = await convertViaServer('dxf', Buffer.from(svgContent, 'utf-8'), 'anonynesting.svg', 'image/svg+xml');
			await fs.promises.writeFile(filePath, dxfBody, 'utf-8');
			return { canceled: false, saved: true, filename: path.basename(filePath) };
		} catch (err) {
			const msg = err && err.name === 'TimeoutError'
				? 'O servidor de conversão de arquivos demorou demais para responder. Verifique sua conexão ou exporte como SVG.'
				: (err && err.message ? err.message : 'Não foi possível conectar ao servidor de conversão de arquivos. Verifique sua conexão ou exporte como SVG.');
			return { canceled: false, error: msg };
		}
	});

	ipcMain.on('nest:evaluate-batch', (_event, payload) => {
		if (!payload || !Array.isArray(payload.individuals) || !Array.isArray(payload.sheets)) {
			return;
		}
		const runId = typeof payload.runId === 'number' ? payload.runId : ++activeRunId;
		activeRunId = runId;

		pool.evaluateBatch(
			{
				runId,
				catalog: payload.catalog,
				individuals: payload.individuals,
				sheets: payload.sheets,
				config: payload.config || settingsCache || DEFAULT_CONFIG
			},
			{
				onResult: (res) => {
					if (res.runId === activeRunId) {
						sendToMain('nest:response', res);
					}
				},
				onProgress: (prog) => {
					if (prog.runId === activeRunId) {
						sendToMain('nest:progress', prog);
					}
				},
				onError: (err) => {
					if (runId === activeRunId) {
						sendToMain('nest:error', { runId, message: err && err.message ? err.message : String(err) });
					}
				}
			}
		).catch((err) => {
			if (runId === activeRunId) {
				sendToMain('nest:error', { runId, message: err && err.message ? err.message : String(err) });
			}
		});
	});

	ipcMain.handle('nest:stop', async () => {
		activeRunId++;
		await pool.stop();
		sendToMain('nest:progress', { runId: activeRunId, progress: -1 });
		return { ok: true };
	});

	ipcMain.handle('nest:reset', async () => {
		activeRunId++;
		await pool.reset();
		sendToMain('nest:progress', { runId: activeRunId, progress: -1 });
		return { ok: true };
	});

	ipcMain.handle('update:get-state', async () => {
		return updater.getState();
	});

	ipcMain.handle('update:check', async () => {
		return await updater.checkForUpdates({ silent: false });
	});

	ipcMain.handle('update:download', async () => {
		return await updater.downloadUpdate();
	});

	ipcMain.handle('update:cancel-download', async () => {
		return updater.cancelDownload();
	});

	ipcMain.handle('update:open-release', async (_event, rawUrl) => {
		let safeUrl;
		if (rawUrl != null && String(rawUrl).trim() !== '') {
			safeUrl = validateReleaseUrl(String(rawUrl));
			if (!safeUrl) {
				return { ok: false, error: 'URL de release inválida.' };
			}
		} else {
			safeUrl = validateReleaseUrl(updater.getState().releaseUrl) || RELEASES_BASE_URL;
		}
		try {
			await shell.openExternal(safeUrl);
			return { ok: true, url: safeUrl };
		} catch (err) {
			return { ok: false, error: 'Não foi possível abrir o navegador.' };
		}
	});

	ipcMain.handle('update:install', async (_event, opts) => {
		const state = updater.getState();
		if (state.mode !== 'nsis' || state.status !== 'downloaded') {
			return { ok: false, error: 'Nenhuma atualização pronta para instalar.' };
		}
		const isWorking = Boolean(opts && opts.isWorking);
		const hasWork = Boolean(opts && opts.hasWork);
		const ver = state.availableVersion || '';

		if (isWorking) {
			const res = await dialog.showMessageBox(mainWindow, {
				type: 'warning',
				title: 'Encaixe em andamento',
				message: 'Há um cálculo de encaixe em andamento.',
				detail: `Se você reiniciar agora para instalar a versão ${ver}, o cálculo será interrompido e o aproveitamento atual não exportado será perdido.\n\nDeseja interromper o encaixe e reiniciar o AnonyNesting agora?`,
				buttons: ['Continuar encaixe', 'Reiniciar e instalar'],
				defaultId: 0,
				cancelId: 0,
				noLink: true
			});
			if (res.response !== 1) {
				return { ok: false, canceled: true };
			}
		} else if (hasWork) {
			const res = await dialog.showMessageBox(mainWindow, {
				type: 'warning',
				title: 'Peças abertas na área de trabalho',
				message: 'Há peças ou chapas abertas que ainda não foram exportadas.',
				detail: `Se você reiniciar agora para instalar a versão ${ver}, as peças abertas na área de trabalho serão perdidas. Suas configurações serão mantidas.\n\nDeseja reiniciar o AnonyNesting agora?`,
				buttons: ['Continuar trabalhando', 'Reiniciar e instalar'],
				defaultId: 0,
				cancelId: 0,
				noLink: true
			});
			if (res.response !== 1) {
				return { ok: false, canceled: true };
			}
		}

		setImmediate(() => {
			updater.installUpdate({
				beforeInstall: async () => {
					activeRunId++;
					await pool.destroy();
					isInstallingUpdate = true;
					quitting = true;
				},
				onInstallError: async () => {
					isInstallingUpdate = false;
					quitting = false;
					pool = new NestingPool({ threads: (settingsCache || DEFAULT_CONFIG).threads });
				}
			}).catch(() => {});
		});

		return { ok: true, installing: true };
	});

	app.whenReady().then(() => {
		const loaded = loadSettingsSync();
		cleanLegacyCache();
		pool.prewarm(loaded.threads);
		createMainWindow();
	});

	app.on('activate', () => {
		if (BrowserWindow.getAllWindows().length === 0) {
			createMainWindow();
		}
	});

	app.on('window-all-closed', () => {
		app.quit();
	});

	let quitting = false;
	app.on('before-quit', (event) => {
		if (isInstallingUpdate) return;
		if (quitting) return;
		quitting = true;
		event.preventDefault();
		if (bootUpdateTimer) {
			clearTimeout(bootUpdateTimer);
			bootUpdateTimer = null;
		}
		try {
			updater.cancelDownload();
		} catch (_err) {
			// Ignore cancellation errors during quit
		}
		cleanLegacyCache();
		pool.destroy()
			.catch(() => {})
			.finally(() => {
				app.exit(0);
			});
	});
}
