'use strict';

const fs = require('fs');
const path = require('path');

const REPO_OWNER = '7u1zFelipe';
const REPO_NAME = 'AnonyNesting';
const RELEASES_BASE_URL = `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases`;
const LATEST_RELEASE_API_URL = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases/latest`;
const CHECK_TIMEOUT_MS = 15000;
const PROGRESS_THROTTLE_MS = 150;

const RELEASES_PATH_PREFIX = `/${REPO_OWNER}/${REPO_NAME}/releases`;

function parseSemver(raw, { allowPrerelease = false } = {}) {
	if (typeof raw !== 'string') return null;
	let s = raw.trim();
	if (!s) return null;
	if (s[0] === 'v' || s[0] === 'V') {
		s = s.slice(1);
	}
	// Strip build metadata (+...)
	const plusIdx = s.indexOf('+');
	if (plusIdx >= 0) {
		s = s.slice(0, plusIdx);
	}
	// Check prerelease suffix (-...)
	const dashIdx = s.indexOf('-');
	let prerelease = null;
	if (dashIdx >= 0) {
		if (!allowPrerelease) return null;
		prerelease = s.slice(dashIdx + 1);
		if (!prerelease) return null;
		s = s.slice(0, dashIdx);
	}
	const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(s);
	if (!match) return null;
	const major = Number(match[1]);
	const minor = Number(match[2]);
	const patch = Number(match[3]);
	if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
		return null;
	}
	return {
		major,
		minor,
		patch,
		prerelease,
		version: prerelease ? `${major}.${minor}.${patch}-${prerelease}` : `${major}.${minor}.${patch}`
	};
}

function looksLikePrereleaseTag(raw) {
	if (typeof raw !== 'string') return false;
	const s = raw.trim().replace(/^[vV]/, '').split('+')[0];
	return /^\d+\.\d+\.\d+-.+/.test(s);
}

function compareSemver(a, b) {
	const pa = typeof a === 'object' && a !== null ? a : parseSemver(a, { allowPrerelease: true });
	const pb = typeof b === 'object' && b !== null ? b : parseSemver(b, { allowPrerelease: true });
	if (!pa || !pb) return 0;
	if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
	if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
	if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;
	if (!pa.prerelease && pb.prerelease) return 1;
	if (pa.prerelease && !pb.prerelease) return -1;
	return 0;
}

function validateReleaseUrl(rawUrl) {
	if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
	let parsed;
	try {
		parsed = new URL(rawUrl.trim());
	} catch {
		return null;
	}
	if (parsed.protocol !== 'https:') return null;
	if (parsed.hostname.toLowerCase() !== 'github.com') return null;
	if (parsed.port || parsed.username || parsed.password) return null;
	// Reject path traversal segments or encoded slashes/dots in raw input before trusting normalized pathname
	const rawLower = rawUrl.toLowerCase();
	if (rawLower.includes('%2f') || rawLower.includes('%5c') || rawLower.includes('..') || rawLower.includes('@')) {
		// Allow '@' only in query/hash? Safer to reject '@' everywhere since release URLs never need it
		return null;
	}
	const pathname = parsed.pathname;
	if (pathname !== RELEASES_PATH_PREFIX && !pathname.startsWith(RELEASES_PATH_PREFIX + '/')) {
		return null;
	}
	return parsed.href;
}

function buildTagReleaseUrl(tag) {
	if (typeof tag !== 'string' || !tag.trim()) {
		return RELEASES_BASE_URL;
	}
	const candidate = `${RELEASES_BASE_URL}/tag/${encodeURIComponent(tag.trim())}`;
	return validateReleaseUrl(candidate) || RELEASES_BASE_URL;
}

function isCancellationError(err) {
	if (!err) return false;
	const name = String(err.name || '');
	const msg = String(err.message || '');
	return name === 'CancellationError' || /cancelled|canceled/i.test(msg);
}

function isOfflineError(err) {
	if (!err) return false;
	const code = String(err.code || (err.cause && err.cause.code) || '');
	const msg = String(err.message || '');
	if (/^(ENOTFOUND|ECONNREFUSED|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ECONNRESET|ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED)$/.test(code)) {
		return true;
	}
	return /ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ENOTFOUND|ECONNREFUSED|EAI_AGAIN|fetch failed|network/i.test(msg);
}

function isRateLimitError(err) {
	if (!err) return false;
	const status = Number(err.statusCode || err.status || 0);
	const msg = String(err.message || '');
	return status === 429 || (status === 403 && /rate limit/i.test(msg)) || /rate limit|too many requests|\b429\b/i.test(msg);
}

function isTimeoutError(err) {
	if (!err) return false;
	const name = String(err.name || '');
	const code = String(err.code || '');
	const msg = String(err.message || '');
	return name === 'TimeoutError' || name === 'AbortError' || code === 'ETIMEDOUT' || /timed out|timeout/i.test(msg);
}

function parseRetryAfterMinutes(headers) {
	if (!headers || typeof headers.get !== 'function') return null;
	const resetRaw = headers.get('x-ratelimit-reset');
	if (resetRaw) {
		const resetSec = Number(resetRaw);
		if (Number.isFinite(resetSec) && resetSec > 0) {
			const diffSec = resetSec - Date.now() / 1000;
			if (diffSec > 0) {
				return Math.max(1, Math.ceil(diffSec / 60));
			}
		}
	}
	const retryAfter = headers.get('retry-after');
	if (retryAfter) {
		const sec = Number(retryAfter);
		if (Number.isFinite(sec) && sec > 0) {
			return Math.max(1, Math.ceil(sec / 60));
		}
	}
	return null;
}

function formatRateLimitMessage(retryAfterMinutes) {
	if (Number.isFinite(retryAfterMinutes) && retryAfterMinutes >= 1) {
		return `Limite temporário de consultas atingido. Aguarde cerca de ${Math.round(retryAfterMinutes)} min e tente novamente.`;
	}
	return 'Limite temporário de consultas atingido. Aguarde alguns minutos e tente novamente.';
}

class AppUpdater {
	constructor(options = {}) {
		this._fetch = options.fetchImpl || globalThis.fetch;
		this._fsExists = options.fsExists || ((p) => fs.existsSync(p));
		this._env = options.env || process.env;
		this._isPackaged = Boolean(options.isPackaged);
		this._resourcesPath = options.resourcesPath || process.resourcesPath || '';
		this._currentVersion = String(options.currentVersion || '0.0.0');
		this._onStateChanged = typeof options.onStateChanged === 'function' ? options.onStateChanged : () => {};
		this._now = options.now || (() => Date.now());
		this._injectedAutoUpdater = options.autoUpdaterImpl || null;
		this._injectedCancellationTokenClass = options.CancellationTokenClass || null;

		const appUpdateYmlPath = this._resourcesPath ? path.join(this._resourcesPath, 'app-update.yml') : '';
		const isPortable = Boolean(this._env && this._env.PORTABLE_EXECUTABLE_FILE);
		const hasAppUpdateYml = Boolean(appUpdateYmlPath && this._fsExists(appUpdateYmlPath));
		const isNsis = Boolean(this._isPackaged && !isPortable && hasAppUpdateYml);

		this._mode = isNsis ? 'nsis' : 'manual';
		this._distribution = isPortable ? 'portable' : (this._isPackaged ? (isNsis ? 'installed' : 'unpacked') : 'dev');

		this._autoUpdater = null;
		this._CancellationToken = null;
		this._listenersAttached = false;
		this._cancellationToken = null;
		this._cancelRequested = false;
		this._currentCheckSilent = false;
		this._errorHandledByEvent = false;
		this._lastProgressEmitAt = 0;

		this._state = {
			status: 'idle',
			mode: this._mode,
			distribution: this._distribution,
			canAutoInstall: isNsis,
			currentVersion: this._currentVersion,
			availableVersion: null,
			releaseDate: null,
			releaseUrl: RELEASES_BASE_URL,
			progress: {
				percent: 0,
				transferred: 0,
				total: 0,
				bytesPerSecond: 0
			},
			lastCheckedAt: null,
			errorMessage: null,
			errorPhase: null,
			retryAfterMinutes: null,
			source: 'manual'
		};
	}

	getState() {
		return Object.assign({}, this._state, {
			progress: Object.assign({}, this._state.progress)
		});
	}

	_setState(patch) {
		const next = Object.assign({}, this._state, patch);
		if (patch.progress) {
			next.progress = Object.assign({}, this._state.progress, patch.progress);
		}
		this._state = next;
		const snap = this.getState();
		try {
			this._onStateChanged(snap);
		} catch (err) {
			console.warn('[AnonyNesting][Updater] onStateChanged listener error:', err && err.message ? err.message : err);
		}
		return snap;
	}

	_ensureAutoUpdater() {
		if (this._autoUpdater) return this._autoUpdater;
		if (this._injectedAutoUpdater) {
			this._autoUpdater = this._injectedAutoUpdater;
			this._CancellationToken = this._injectedCancellationTokenClass;
		} else {
			const mod = require('electron-updater');
			this._autoUpdater = mod.autoUpdater;
			this._CancellationToken = mod.CancellationToken;
		}

		this._autoUpdater.autoDownload = false;
		this._autoUpdater.autoInstallOnAppQuit = false;
		this._autoUpdater.allowPrerelease = false;
		if ('logger' in this._autoUpdater) {
			this._autoUpdater.logger = null;
		}

		if (!this._listenersAttached && typeof this._autoUpdater.on === 'function') {
			this._listenersAttached = true;

			this._autoUpdater.on('update-available', (info) => {
				const rawVer = info && info.version ? String(info.version) : '';
				const parsed = parseSemver(rawVer, { allowPrerelease: false });
				const cleanVer = parsed ? parsed.version : rawVer.replace(/^[vV]/, '');
				const tag = info && info.tag ? String(info.tag) : (cleanVer ? 'v' + cleanVer : '');
				const releaseUrl = (info && validateReleaseUrl(info.html_url)) || buildTagReleaseUrl(tag);
				this._errorHandledByEvent = false;
				this._setState({
					status: 'available-auto',
					availableVersion: cleanVer || null,
					releaseDate: (info && info.releaseDate) || null,
					releaseUrl,
					lastCheckedAt: this._now(),
					errorMessage: null,
					errorPhase: null,
					retryAfterMinutes: null
				});
			});

			this._autoUpdater.on('update-not-available', () => {
				this._errorHandledByEvent = false;
				this._setState({
					status: 'up-to-date',
					availableVersion: null,
					releaseDate: null,
					releaseUrl: RELEASES_BASE_URL,
					lastCheckedAt: this._now(),
					errorMessage: null,
					errorPhase: null,
					retryAfterMinutes: null
				});
			});

			this._autoUpdater.on('download-progress', (info) => {
				if (this._cancelRequested || this._state.status !== 'downloading') {
					return;
				}
				const rawPercent = Number(info && info.percent);
				const percent = Number.isFinite(rawPercent) ? Math.min(100, Math.max(0, rawPercent)) : 0;
				const rawTransferred = Number(info && info.transferred);
				const transferred = Number.isFinite(rawTransferred) && rawTransferred >= 0 ? rawTransferred : 0;
				const rawTotal = Number(info && info.total);
				const total = Number.isFinite(rawTotal) && rawTotal >= 0 ? rawTotal : 0;
				const rawBps = Number(info && info.bytesPerSecond);
				const bytesPerSecond = Number.isFinite(rawBps) && rawBps >= 0 ? rawBps : 0;

				const now = this._now();
				const isFirst = this._lastProgressEmitAt === 0;
				const isComplete = percent >= 100;
				if (!isFirst && !isComplete && (now - this._lastProgressEmitAt) < PROGRESS_THROTTLE_MS) {
					return;
				}
				this._lastProgressEmitAt = now;
				this._setState({
					progress: { percent, transferred, total, bytesPerSecond }
				});
			});

			this._autoUpdater.on('update-downloaded', (info) => {
				if (this._cancelRequested) {
					return;
				}
				this._cancellationToken = null;
				this._cancelRequested = false;
				this._errorHandledByEvent = false;
				const rawVer = info && info.version ? String(info.version) : '';
				const parsed = parseSemver(rawVer, { allowPrerelease: false });
				const cleanVer = parsed ? parsed.version : (this._state.availableVersion || rawVer.replace(/^[vV]/, '') || null);
				const tag = info && info.tag ? String(info.tag) : (cleanVer ? 'v' + cleanVer : '');
				const releaseUrl = (info && validateReleaseUrl(info.html_url)) || this._state.releaseUrl || buildTagReleaseUrl(tag);
				this._setState({
					status: 'downloaded',
					availableVersion: cleanVer,
					releaseDate: (info && info.releaseDate) || this._state.releaseDate || null,
					releaseUrl,
					progress: {
						percent: 100,
						transferred: this._state.progress.total || this._state.progress.transferred,
						total: this._state.progress.total,
						bytesPerSecond: 0
					},
					errorMessage: null,
					errorPhase: null,
					retryAfterMinutes: null
				});
			});

			this._autoUpdater.on('error', (err) => {
				this._handleAutoUpdaterError(err);
			});
		}

		return this._autoUpdater;
	}

	_handleAutoUpdaterError(err) {
		if (this._cancelRequested || isCancellationError(err)) {
			this._cancellationToken = null;
			this._cancelRequested = false;
			if (this._state.status === 'downloading') {
				this._setState({
					status: 'available-auto',
					progress: { percent: 0, transferred: 0, total: 0, bytesPerSecond: 0 },
					errorMessage: null,
					errorPhase: null
				});
			}
			return;
		}

		this._errorHandledByEvent = true;
		const phase = this._state.status === 'downloading'
			? 'download'
			: (this._state.status === 'installing' ? 'install' : 'check');

		if (phase === 'download') {
			this._cancellationToken = null;
			this._cancelRequested = false;
		}

		if (phase === 'check' && this._currentCheckSilent) {
			this._setState({
				status: 'idle',
				errorMessage: null,
				errorPhase: null,
				retryAfterMinutes: null
			});
			return;
		}

		if (phase === 'check') {
			if (isOfflineError(err)) {
				this._setState({
					status: 'offline',
					errorMessage: 'Sem conexão com a internet. Verifique sua rede e tente novamente.',
					errorPhase: 'check',
					retryAfterMinutes: null
				});
				return;
			}
			if (isRateLimitError(err)) {
				this._setState({
					status: 'rate-limit',
					errorMessage: formatRateLimitMessage(null),
					errorPhase: 'check',
					retryAfterMinutes: null
				});
				return;
			}
			const statusCode = Number(err && (err.statusCode || err.status) || 0);
			if (statusCode === 404 || /\b404\b/.test(String(err && err.message || ''))) {
				this._setState({
					status: 'error',
					errorMessage: 'Nenhuma versão publicada foi encontrada no momento. Tente novamente mais tarde.',
					errorPhase: 'check',
					retryAfterMinutes: null
				});
				return;
			}
			this._setState({
				status: 'error',
				errorMessage: isTimeoutError(err)
					? 'A consulta demorou demais para responder. Verifique sua conexão e tente novamente.'
					: 'Não foi possível verificar atualizações agora. Tente novamente em instantes.',
				errorPhase: 'check',
				retryAfterMinutes: null
			});
			return;
		}

		if (phase === 'download') {
			this._setState({
				status: 'error',
				errorMessage: 'Não foi possível concluir o download da atualização. Tente novamente ou baixe diretamente no GitHub.',
				errorPhase: 'download',
				progress: { percent: 0, transferred: 0, total: 0, bytesPerSecond: 0 },
				retryAfterMinutes: null
			});
			return;
		}

		this._setState({
			status: 'error',
			errorMessage: 'Não foi possível iniciar o instalador da atualização. Tente novamente ou baixe diretamente no GitHub.',
			errorPhase: 'install',
			retryAfterMinutes: null
		});
	}

	async checkForUpdates({ silent = false } = {}) {
		const s = this._state.status;
		if (s === 'checking' || s === 'downloading' || s === 'downloaded' || s === 'installing') {
			return this.getState();
		}

		this._currentCheckSilent = Boolean(silent);
		this._errorHandledByEvent = false;
		this._setState({
			status: 'checking',
			source: silent ? 'auto' : 'manual',
			errorMessage: null,
			errorPhase: null,
			retryAfterMinutes: null
		});

		if (this._mode === 'nsis') {
			return this._checkViaNsis(Boolean(silent));
		}
		return this._checkViaGitHubApi(Boolean(silent));
	}

	async _checkViaNsis(silent) {
		try {
			const au = this._ensureAutoUpdater();
			const result = await au.checkForUpdates();
			if (this._state.status === 'checking') {
				if (result == null) {
					this._setState(silent
						? { status: 'idle', errorMessage: null, errorPhase: null }
						: { status: 'up-to-date', lastCheckedAt: this._now(), errorMessage: null, errorPhase: null }
					);
				} else if (result.updateInfo) {
					const rawVer = String(result.updateInfo.version || '');
					const current = parseSemver(this._currentVersion, { allowPrerelease: true });
					const remote = parseSemver(rawVer, { allowPrerelease: false });
					if (current && remote && compareSemver(remote, current) > 0) {
						const tag = result.updateInfo.tag ? String(result.updateInfo.tag) : ('v' + remote.version);
						this._setState({
							status: 'available-auto',
							availableVersion: remote.version,
							releaseDate: result.updateInfo.releaseDate || null,
							releaseUrl: validateReleaseUrl(result.updateInfo.html_url) || buildTagReleaseUrl(tag),
							lastCheckedAt: this._now(),
							errorMessage: null,
							errorPhase: null
						});
					} else {
						this._setState({
							status: 'up-to-date',
							lastCheckedAt: this._now(),
							errorMessage: null,
							errorPhase: null
						});
					}
				}
			}
			return this.getState();
		} catch (err) {
			if (!this._errorHandledByEvent) {
				this._handleAutoUpdaterError(err);
			}
			return this.getState();
		}
	}

	async _checkViaGitHubApi(silent) {
		const fetchFn = this._fetch;
		if (typeof fetchFn !== 'function') {
			return this._setState(silent
				? { status: 'idle', errorMessage: null, errorPhase: null }
				: { status: 'error', errorMessage: 'Não foi possível verificar atualizações agora. Tente novamente em instantes.', errorPhase: 'check' }
			);
		}

		try {
			const response = await fetchFn(LATEST_RELEASE_API_URL, {
				method: 'GET',
				headers: {
					Accept: 'application/vnd.github+json',
					'User-Agent': `AnonyNesting/${this._currentVersion}`
				},
				signal: AbortSignal.timeout(CHECK_TIMEOUT_MS)
			});

			if (response.status === 404) {
				return this._setState(silent
					? { status: 'idle', errorMessage: null, errorPhase: null, retryAfterMinutes: null }
					: {
						status: 'error',
						errorMessage: 'Nenhuma versão publicada foi encontrada no momento. Tente novamente mais tarde.',
						errorPhase: 'check',
						retryAfterMinutes: null
					}
				);
			}

			if (response.status === 403 || response.status === 429) {
				const retryAfterMinutes = parseRetryAfterMinutes(response.headers);
				return this._setState(silent
					? { status: 'idle', errorMessage: null, errorPhase: null, retryAfterMinutes: null }
					: {
						status: 'rate-limit',
						errorMessage: formatRateLimitMessage(retryAfterMinutes),
						errorPhase: 'check',
						retryAfterMinutes
					}
				);
			}

			if (!response.ok) {
				return this._setState(silent
					? { status: 'idle', errorMessage: null, errorPhase: null, retryAfterMinutes: null }
					: {
						status: 'error',
						errorMessage: 'Não foi possível verificar atualizações agora. Tente novamente em instantes.',
						errorPhase: 'check',
						retryAfterMinutes: null
					}
				);
			}

			let data;
			try {
				data = await response.json();
			} catch {
				return this._setState(silent
					? { status: 'idle', errorMessage: null, errorPhase: null, retryAfterMinutes: null }
					: {
						status: 'error',
						errorMessage: 'Não foi possível verificar atualizações agora. Tente novamente em instantes.',
						errorPhase: 'check',
						retryAfterMinutes: null
					}
				);
			}

			if (!data || typeof data !== 'object') {
				return this._setState(silent
					? { status: 'idle', errorMessage: null, errorPhase: null }
					: {
						status: 'error',
						errorMessage: 'Não foi possível verificar atualizações agora. Tente novamente em instantes.',
						errorPhase: 'check'
					}
				);
			}

			const now = this._now();
			if (data.draft === true || data.prerelease === true) {
				return this._setState({
					status: 'up-to-date',
					availableVersion: null,
					releaseDate: null,
					releaseUrl: RELEASES_BASE_URL,
					lastCheckedAt: now,
					errorMessage: null,
					errorPhase: null,
					retryAfterMinutes: null
				});
			}

			const rawTag = typeof data.tag_name === 'string' ? data.tag_name : '';
			const remote = parseSemver(rawTag, { allowPrerelease: false });
			if (!remote) {
				if (looksLikePrereleaseTag(rawTag)) {
					return this._setState({
						status: 'up-to-date',
						availableVersion: null,
						releaseDate: null,
						releaseUrl: RELEASES_BASE_URL,
						lastCheckedAt: now,
						errorMessage: null,
						errorPhase: null,
						retryAfterMinutes: null
					});
				}
				return this._setState(silent
					? { status: 'idle', errorMessage: null, errorPhase: null }
					: {
						status: 'error',
						errorMessage: 'Não foi possível verificar atualizações agora. Tente novamente em instantes.',
						errorPhase: 'check'
					}
				);
			}

			const current = parseSemver(this._currentVersion, { allowPrerelease: true });
			if (current && compareSemver(remote, current) > 0) {
				const releaseUrl = validateReleaseUrl(data.html_url) || buildTagReleaseUrl(rawTag);
				return this._setState({
					status: 'available-manual',
					availableVersion: remote.version,
					releaseDate: typeof data.published_at === 'string' ? data.published_at : null,
					releaseUrl,
					lastCheckedAt: now,
					errorMessage: null,
					errorPhase: null,
					retryAfterMinutes: null
				});
			}

			return this._setState({
				status: 'up-to-date',
				availableVersion: null,
				releaseDate: null,
				releaseUrl: RELEASES_BASE_URL,
				lastCheckedAt: now,
				errorMessage: null,
				errorPhase: null,
				retryAfterMinutes: null
			});
		} catch (err) {
			if (silent) {
				return this._setState({
					status: 'idle',
					errorMessage: null,
					errorPhase: null,
					retryAfterMinutes: null
				});
			}
			if (isOfflineError(err)) {
				return this._setState({
					status: 'offline',
					errorMessage: 'Sem conexão com a internet. Verifique sua rede e tente novamente.',
					errorPhase: 'check',
					retryAfterMinutes: null
				});
			}
			if (isTimeoutError(err)) {
				return this._setState({
					status: 'error',
					errorMessage: 'A consulta demorou demais para responder. Verifique sua conexão e tente novamente.',
					errorPhase: 'check',
					retryAfterMinutes: null
				});
			}
			return this._setState({
				status: 'error',
				errorMessage: 'Não foi possível verificar atualizações agora. Tente novamente em instantes.',
				errorPhase: 'check',
				retryAfterMinutes: null
			});
		}
	}

	async downloadUpdate() {
		if (this._mode !== 'nsis') {
			return this.getState();
		}
		const canStart = this._state.status === 'available-auto'
			|| (this._state.status === 'error' && this._state.errorPhase === 'download' && Boolean(this._state.availableVersion));
		if (!canStart) {
			return this.getState();
		}

		const au = this._ensureAutoUpdater();
		const TokenClass = this._CancellationToken;
		this._cancelRequested = false;
		this._errorHandledByEvent = false;
		this._lastProgressEmitAt = 0;
		this._cancellationToken = typeof TokenClass === 'function' ? new TokenClass() : null;

		this._setState({
			status: 'downloading',
			progress: { percent: 0, transferred: 0, total: 0, bytesPerSecond: 0 },
			errorMessage: null,
			errorPhase: null,
			retryAfterMinutes: null
		});

		try {
			await au.downloadUpdate(this._cancellationToken || undefined);
		} catch (err) {
			if (!this._errorHandledByEvent) {
				this._handleAutoUpdaterError(err);
			}
		}
		return this.getState();
	}

	cancelDownload() {
		if (this._mode !== 'nsis' || this._state.status !== 'downloading') {
			return this.getState();
		}
		this._cancelRequested = true;
		const token = this._cancellationToken;
		this._cancellationToken = null;
		if (token && typeof token.cancel === 'function') {
			try {
				token.cancel();
			} catch (_err) {
				// Ignore cancellation token errors
			}
		}
		return this._setState({
			status: 'available-auto',
			progress: { percent: 0, transferred: 0, total: 0, bytesPerSecond: 0 },
			errorMessage: null,
			errorPhase: null
		});
	}

	async installUpdate({ beforeInstall, onInstallError } = {}) {
		if (this._mode !== 'nsis' || this._state.status !== 'downloaded') {
			return { ok: false, error: 'Nenhuma atualização pronta para instalar.' };
		}

		const au = this._ensureAutoUpdater();
		this._setState({
			status: 'installing',
			errorMessage: null,
			errorPhase: null
		});

		try {
			if (typeof beforeInstall === 'function') {
				await beforeInstall();
			}
			au.quitAndInstall(false, true);
			return { ok: true };
		} catch (err) {
			if (typeof onInstallError === 'function') {
				try {
					await onInstallError(err);
				} catch (_recoverErr) {
					// Preserve original install error message
				}
			}
			this._setState({
				status: 'error',
				errorMessage: 'Não foi possível iniciar o instalador da atualização. Tente novamente ou baixe diretamente no GitHub.',
				errorPhase: 'install'
			});
			return {
				ok: false,
				error: 'Não foi possível iniciar o instalador da atualização. Tente novamente ou baixe diretamente no GitHub.'
			};
		}
	}
}

module.exports = {
	REPO_OWNER,
	REPO_NAME,
	RELEASES_BASE_URL,
	LATEST_RELEASE_API_URL,
	parseSemver,
	compareSemver,
	validateReleaseUrl,
	buildTagReleaseUrl,
	AppUpdater
};
