'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('fs');
const path = require('path');

const {
	RELEASES_BASE_URL,
	parseSemver,
	compareSemver,
	validateReleaseUrl,
	buildTagReleaseUrl,
	AppUpdater
} = require('../engine/updater.js');

const ROOT = path.join(__dirname, '..');

function makeResponse({ status = 200, body = {}, headers = {} } = {}) {
	const headerMap = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
	return {
		ok: status >= 200 && status < 300,
		status,
		headers: { get: (name) => headerMap.get(String(name).toLowerCase()) || null },
		json: async () => {
			if (body instanceof Error) throw body;
			return body;
		}
	};
}

class MockAutoUpdater extends EventEmitter {
	constructor() {
		super();
		this.autoDownload = true;
		this.autoInstallOnAppQuit = true;
		this.allowPrerelease = true;
		this.logger = console;
		this.checkCalls = 0;
		this.downloadCalls = 0;
		this.quitCalls = 0;
		this.checkImpl = async () => null;
		this.downloadImpl = async () => [];
		this.quitImpl = () => {};
	}
	async checkForUpdates() {
		this.checkCalls++;
		return this.checkImpl();
	}
	async downloadUpdate(token) {
		this.downloadCalls++;
		return this.downloadImpl(token);
	}
	quitAndInstall(isSilent, isForceRunAfter) {
		this.quitCalls++;
		return this.quitImpl(isSilent, isForceRunAfter);
	}
}

class MockCancellationToken {
	constructor() {
		this.cancelled = false;
	}
	cancel() {
		this.cancelled = true;
	}
}

test('parseSemver and compareSemver handle edge cases strictly', () => {
	assert.deepEqual(parseSemver('v2.10.0'), { major: 2, minor: 10, patch: 0, prerelease: null, version: '2.10.0' });
	assert.deepEqual(parseSemver('  V2.0.1+build.42 '), { major: 2, minor: 0, patch: 1, prerelease: null, version: '2.0.1' });
	assert.equal(parseSemver('v2.1.0-beta.1'), null);
	assert.equal(parseSemver('v2.1.0-beta.1', { allowPrerelease: true }).version, '2.1.0-beta.1');
	assert.equal(parseSemver(''), null);
	assert.equal(parseSemver(null), null);
	assert.equal(parseSemver('latest'), null);
	assert.equal(parseSemver('2.0'), null);

	assert.equal(compareSemver('v2.10.0', '2.2.0'), 1);
	assert.equal(compareSemver('2.0.0', '2.0.0+meta'), 0);
	assert.equal(compareSemver('1.9.9', '2.0.0'), -1);
	assert.equal(compareSemver('2.0.0', '2.0.0-rc.1'), 1);
});

test('validateReleaseUrl strictly enforces GitHub Releases allowlist', () => {
	assert.equal(
		validateReleaseUrl('https://github.com/7u1zFelipe/AnonyNesting/releases'),
		'https://github.com/7u1zFelipe/AnonyNesting/releases'
	);
	assert.equal(
		validateReleaseUrl('https://github.com/7u1zFelipe/AnonyNesting/releases/tag/v2.0.0'),
		'https://github.com/7u1zFelipe/AnonyNesting/releases/tag/v2.0.0'
	);
	assert.equal(buildTagReleaseUrl('v2.1.0'), 'https://github.com/7u1zFelipe/AnonyNesting/releases/tag/v2.1.0');

	// Reject bypass attempts
	const bad = [
		'http://github.com/7u1zFelipe/AnonyNesting/releases',
		'file:///C:/Windows/System32/calc.exe',
		'javascript:alert(1)',
		'https://github.com/7u1zFelipe/AnonyNesting/releases@evil.com',
		'https://github.com/7u1zFelipe/AnonyNesting/releases.evil.com',
		'https://github.com/7u1zFelipe/AnonyNesting/releases/../../other/repo',
		'https://github.com/7u1zFelipe/AnonyNesting/releases/%2e%2e/other',
		'https://github.com:8443/7u1zFelipe/AnonyNesting/releases',
		'https://user:pass@github.com/7u1zFelipe/AnonyNesting/releases',
		'https://github.com/Jack000/Deepnest/releases',
		''
	];
	for (const url of bad) {
		assert.equal(validateReleaseUrl(url), null, `Must reject: ${url}`);
	}
});

test('AppUpdater manual mode detects newer, same, older, draft, prerelease and sanitizes URL', async () => {
	// Newer with malicious html_url -> falls back to safe tag URL
	const u1 = new AppUpdater({
		currentVersion: '2.0.0',
		isPackaged: false,
		fetchImpl: async () => makeResponse({
			status: 200,
			body: {
				tag_name: 'v2.10.0',
				published_at: '2026-12-20T00:00:00Z',
				html_url: 'https://github.com/7u1zFelipe/AnonyNesting/releases@evil.com'
			}
		})
	});
	assert.equal(u1.getState().mode, 'manual');
	assert.equal(u1.getState().canAutoInstall, false);
	const s1 = await u1.checkForUpdates();
	assert.equal(s1.status, 'available-manual');
	assert.equal(s1.availableVersion, '2.10.0');
	assert.equal(s1.releaseUrl, 'https://github.com/7u1zFelipe/AnonyNesting/releases/tag/v2.10.0');

	// Same version / older version / draft / prerelease -> up-to-date
	for (const body of [
		{ tag_name: 'v2.0.0' },
		{ tag_name: 'v1.9.9' },
		{ tag_name: 'v3.0.0', draft: true },
		{ tag_name: 'v3.0.0', prerelease: true },
		{ tag_name: 'v3.0.0-beta.1', prerelease: false }
	]) {
		const u = new AppUpdater({
			currentVersion: '2.0.0',
			isPackaged: false,
			fetchImpl: async () => makeResponse({ status: 200, body })
		});
		const st = await u.checkForUpdates();
		assert.equal(st.status, 'up-to-date', `Expected up-to-date for ${JSON.stringify(body)}`);
	}
});

test('AppUpdater manual mode handles 404, 403/429, 500, offline, timeout, bad JSON, silent boot & reentrancy', async () => {
	const cases = [
		{ name: '404', fn: async () => makeResponse({ status: 404 }), expected: 'error' },
		{ name: '403 rate-limit', fn: async () => makeResponse({ status: 403, headers: { 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 180) } }), expected: 'rate-limit' },
		{ name: '429', fn: async () => makeResponse({ status: 429, headers: { 'retry-after': '120' } }), expected: 'rate-limit' },
		{ name: '500', fn: async () => makeResponse({ status: 500 }), expected: 'error' },
		{ name: 'bad json', fn: async () => makeResponse({ status: 200, body: new SyntaxError('bad json') }), expected: 'error' },
		{ name: 'offline', fn: async () => { throw new TypeError('fetch failed'); }, expected: 'offline' },
		{ name: 'timeout', fn: async () => { const e = new Error('timeout'); e.name = 'TimeoutError'; throw e; }, expected: 'error' }
	];

	for (const c of cases) {
		// Silent boot must revert to idle without error message
		const silentUp = new AppUpdater({ currentVersion: '2.0.0', isPackaged: false, fetchImpl: c.fn });
		const silentRes = await silentUp.checkForUpdates({ silent: true });
		assert.equal(silentRes.status, 'idle', `Silent boot for ${c.name} must stay idle`);
		assert.equal(silentRes.errorMessage, null);

		// Manual check shows friendly pt-BR message
		const manUp = new AppUpdater({ currentVersion: '2.0.0', isPackaged: false, fetchImpl: c.fn });
		const manRes = await manUp.checkForUpdates({ silent: false });
		assert.equal(manRes.status, c.expected, `Manual check for ${c.name}`);
		assert.ok(manRes.errorMessage && !/\b(403|404|429|500|ERR_)\b/.test(manRes.errorMessage), `Message must not leak raw codes: ${manRes.errorMessage}`);
	}

	// Reentrancy guard: 2 concurrent checks trigger only 1 fetch
	let fetchCount = 0;
	let resolveFetch;
	const pendingUp = new AppUpdater({
		currentVersion: '2.0.0',
		isPackaged: false,
		fetchImpl: () => {
			fetchCount++;
			return new Promise((r) => { resolveFetch = r; });
		}
	});
	const p1 = pendingUp.checkForUpdates();
	const p2 = pendingUp.checkForUpdates();
	assert.equal(fetchCount, 1);
	resolveFetch(makeResponse({ status: 200, body: { tag_name: 'v2.0.0' } }));
	await Promise.all([p1, p2]);
	assert.equal(pendingUp.getState().status, 'up-to-date');
});

test('AppUpdater portable executable always uses manual mode', () => {
	const u = new AppUpdater({
		currentVersion: '2.0.0',
		isPackaged: true,
		resourcesPath: 'C:/fake/resources',
		fsExists: () => true,
		env: { PORTABLE_EXECUTABLE_FILE: 'C:/downloads/AnonyNesting-Portable-2.0.0.exe' }
	});
	assert.equal(u.getState().mode, 'manual');
	assert.equal(u.getState().distribution, 'portable');
	assert.equal(u.getState().canAutoInstall, false);
});

test('AppUpdater NSIS mode full lifecycle, throttling, cancellation, silent error & install recovery', async () => {
	let clock = 1000;
	const states = [];
	const mockAu = new MockAutoUpdater();

	const updater = new AppUpdater({
		currentVersion: '2.0.0',
		isPackaged: true,
		resourcesPath: 'C:/app/resources',
		fsExists: (p) => p.endsWith('app-update.yml'),
		env: {},
		now: () => clock,
		autoUpdaterImpl: mockAu,
		CancellationTokenClass: MockCancellationToken,
		onStateChanged: (s) => states.push(s)
	});

	assert.equal(updater.getState().mode, 'nsis');
	assert.equal(updater.getState().distribution, 'installed');
	assert.equal(updater.getState().canAutoInstall, true);

	// 1. Silent boot error stays idle
	mockAu.checkImpl = async () => {
		const err = new Error('net::ERR_INTERNET_DISCONNECTED');
		mockAu.emit('error', err);
		throw err;
	};
	const bootErr = await updater.checkForUpdates({ silent: true });
	assert.equal(bootErr.status, 'idle');
	assert.equal(bootErr.errorMessage, null);

	// 2. Manual check discovers update WITHOUT html_url -> builds deterministic tag URL
	mockAu.checkImpl = async () => {
		mockAu.emit('update-available', { version: '2.1.0', releaseDate: '2026-12-21T00:00:00Z' });
		return { updateInfo: { version: '2.1.0' } };
	};
	const av = await updater.checkForUpdates({ silent: false });
	assert.equal(av.status, 'available-auto');
	assert.equal(av.availableVersion, '2.1.0');
	assert.equal(av.releaseUrl, `${RELEASES_BASE_URL}/tag/v2.1.0`);
	assert.equal(mockAu.autoDownload, false);
	assert.equal(mockAu.autoInstallOnAppQuit, false);
	assert.equal(mockAu.allowPrerelease, false);

	// 3. Cancel download cleanly reverts to available-auto preserving metadata
	let activeToken = null;
	let rejectDl = null;
	mockAu.downloadImpl = (token) => new Promise((_res, rej) => {
		activeToken = token;
		rejectDl = rej;
	});
	const dlPromise = updater.downloadUpdate();
	assert.equal(updater.getState().status, 'downloading');
	const cancelledState = updater.cancelDownload();
	assert.equal(activeToken.cancelled, true);
	assert.equal(cancelledState.status, 'available-auto');
	assert.equal(cancelledState.availableVersion, '2.1.0');
	const cancelErr = new Error('Cancelled');
	cancelErr.name = 'CancellationError';
	rejectDl(cancelErr);
	await dlPromise;
	assert.equal(updater.getState().status, 'available-auto');

	// 4. Download with throttled progress & NaN clamp -> downloaded
	const progressSnapshots = [];
	mockAu.downloadImpl = async () => {
		clock = 2000;
		mockAu.emit('download-progress', { percent: NaN, transferred: 100, total: 1000, bytesPerSecond: 100 });
		progressSnapshots.push(updater.getState().progress.percent);
		clock = 2050; // throttled (< 150ms)
		mockAu.emit('download-progress', { percent: 30, transferred: 300, total: 1000, bytesPerSecond: 500 });
		progressSnapshots.push(updater.getState().progress.percent);
		clock = 2200; // allowed (>= 150ms)
		mockAu.emit('download-progress', { percent: 150, transferred: 1000, total: 1000, bytesPerSecond: 800 });
		progressSnapshots.push(updater.getState().progress.percent);
		mockAu.emit('update-downloaded', { version: '2.1.0' });
		return ['C:/temp/AnonyNesting-Setup-2.1.0.exe'];
	};
	const dled = await updater.downloadUpdate();
	assert.equal(dled.status, 'downloaded');
	assert.equal(dled.progress.percent, 100);
	assert.deepEqual(progressSnapshots, [0, 0, 100]);

	// cancelDownload after downloaded is a no-op
	assert.equal(updater.cancelDownload().status, 'downloaded');

	// 5. quitAndInstall failure runs recovery callback and lands on error
	let recovered = false;
	mockAu.quitImpl = () => { throw new Error('Installer missing'); };
	const installRes = await updater.installUpdate({
		beforeInstall: async () => {},
		onInstallError: async () => { recovered = true; }
	});
	assert.equal(installRes.ok, false);
	assert.equal(recovered, true);
	assert.equal(updater.getState().status, 'error');
	assert.equal(updater.getState().errorPhase, 'install');
	assert.ok(states.length >= 5);
});

test('Static packaging, IPC, UI and CSS contracts for updater', () => {
	const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8'));
	assert.ok(pkg.dependencies && pkg.dependencies['electron-updater'], 'electron-updater must be in dependencies');
	assert.ok(!pkg.build.files.includes('!**/node_modules/**'), 'build.files must NOT exclude node_modules');
	assert.equal(pkg.repository, 'https://github.com/7u1zFelipe/AnonyNesting');
	assert.equal(pkg.build.publish[0].owner, '7u1zFelipe');
	assert.equal(pkg.build.publish[0].repo, 'AnonyNesting');
	assert.equal(pkg.build.nsis.artifactName, '${productName}-Setup-${version}.${ext}');
	assert.equal(pkg.build.portable.artifactName, '${productName}-Portable-${version}.${ext}');
	assert.ok(pkg.scripts.dist.includes('--publish never'));

	const mainJs = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf-8');
	assert.ok(mainJs.includes('autoCheckUpdates: true'));
	assert.ok(mainJs.includes("case 'autoCheckUpdates':"));
	assert.ok(mainJs.includes('isInstallingUpdate'));
	assert.ok(mainJs.includes("ipcMain.handle('update:open-release'"));

	const html = fs.readFileSync(path.join(ROOT, 'main', 'index.html'), 'utf-8');
	assert.ok(html.includes('id="updates-section"'));
	assert.ok(html.includes('id="cfg-autoCheckUpdates"'));
	assert.ok(html.includes('id="explain_autoCheckUpdates"'));
	assert.ok(html.includes('id="update-jump-banner"'));
	assert.ok(html.includes('id="update-primary-btn"'));

	const css = fs.readFileSync(path.join(ROOT, 'main', 'style.css'), 'utf-8');
	assert.ok(!/#config\s+svg\b/.test(css), 'No unscoped #config svg selectors should remain');
	assert.ok(css.includes('#config .config_explain svg'));
	assert.ok(css.includes('.button[aria-disabled="true"]'));
	assert.ok(css.includes('#sidenav #config_tab.has-update::after'));
	assert.ok(css.includes('--color-success:'));

	const appJs = fs.readFileSync(path.join(ROOT, 'main', 'app.js'), 'utf-8');
	assert.ok(appJs.includes('api.onUpdateStateChanged(renderUpdateState)'));
	assert.ok(appJs.includes("i.type === 'checkbox'"));
	assert.ok(appJs.indexOf('api.onUpdateStateChanged(renderUpdateState)') < appJs.indexOf('api.getUpdateState()'));
});
