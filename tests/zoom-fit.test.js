'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ZoomFit = require('../main/util/zoomfit.js');
const ROOT = path.join(__dirname, '..');

test('computeFitTransform expands maxZoom > 50 and centers tiny shapes inside safe rect', () => {
	const viewportWidth = 800;
	const viewportHeight = 600;
	// Simulates viewBox="0 0 10000 10000" initially fit into 800x600 -> originalRealZoom = 0.06
	const originalRealZoom = 0.06;
	const bbox = { x: 10, y: 10, width: 50, height: 20 };

	const res = ZoomFit.computeFitTransform({
		viewportWidth,
		viewportHeight,
		bbox,
		currentRealZoom: originalRealZoom,
		currentRelativeZoom: 1
	});

	assert.ok(res, 'fit result should be non-null');
	assert.equal(res.safe.padX, 24);
	assert.equal(res.safe.padTop, 56);
	assert.equal(res.safe.padBottom, 24);
	assert.equal(res.safe.availWidth, 752);
	assert.equal(res.safe.availHeight, 520);

	// 752 / 50 = 15.04, 520 / 20 = 26 -> targetRealZoom = 15.04
	assert.ok(Math.abs(res.targetRealZoom - 15.04) < 1e-9);
	assert.ok(res.targetRelativeZoom > 50, 'relative zoom must exceed default maxZoom=50');
	assert.ok(res.requiredMaxZoom >= res.targetRelativeZoom * 1.25 - 1e-9);

	// Projected bbox sits exactly inside safe rect and centered
	const left = bbox.x * res.targetRealZoom + res.pan.x;
	const right = (bbox.x + bbox.width) * res.targetRealZoom + res.pan.x;
	const top = bbox.y * res.targetRealZoom + res.pan.y;
	const bottom = (bbox.y + bbox.height) * res.targetRealZoom + res.pan.y;
	assert.ok(Math.abs(left - res.safe.padX) < 1e-6);
	assert.ok(Math.abs(right - (viewportWidth - res.safe.padX)) < 1e-6);
	assert.ok(top >= res.safe.padTop - 1e-6);
	assert.ok(bottom <= viewportHeight - res.safe.padBottom + 1e-6);
	assert.ok(Math.abs(((top + bottom) / 2) - res.safe.centerY) < 1e-6);

	// Idempotency: calling again with already-fitted state yields identical transform
	const res2 = ZoomFit.computeFitTransform({
		viewportWidth,
		viewportHeight,
		bbox,
		currentRealZoom: res.targetRealZoom,
		currentRelativeZoom: res.targetRelativeZoom
	});
	assert.ok(Math.abs(res2.targetRealZoom - res.targetRealZoom) < 1e-9);
	assert.ok(Math.abs(res2.pan.x - res.pan.x) < 1e-6);
	assert.ok(Math.abs(res2.pan.y - res.pan.y) < 1e-6);
	assert.ok(Math.abs(res2.requiredMaxZoom - res.requiredMaxZoom) < 1e-9);
});

test('computeFitTransform reduces minZoom < 0.1 and handles negative coordinates', () => {
	const res = ZoomFit.computeFitTransform({
		viewportWidth: 800,
		viewportHeight: 600,
		bbox: { x: -5000, y: -3000, width: 10000, height: 6000 },
		currentRealZoom: 1,
		currentRelativeZoom: 1
	});

	assert.ok(res);
	assert.ok(res.targetRelativeZoom < 0.1);
	assert.ok(res.requiredMinZoom <= res.targetRelativeZoom * 0.5 + 1e-9);
	const cx = (-5000 + 5000) * res.targetRealZoom + res.pan.x;
	const cy = (-3000 + 3000) * res.targetRealZoom + res.pan.y;
	assert.ok(Math.abs(cx - res.safe.centerX) < 1e-6);
	assert.ok(Math.abs(cy - res.safe.centerY) < 1e-6);
});

test('computeFitTransform handles lines, points, compact viewports, clamps and invalid inputs', () => {
	// Horizontal line (h === 0)
	const hLine = ZoomFit.computeFitTransform({
		viewportWidth: 800,
		viewportHeight: 600,
		bbox: { x: 0, y: 100, width: 200, height: 0 },
		currentRealZoom: 1,
		currentRelativeZoom: 1
	});
	assert.ok(hLine && Number.isFinite(hLine.targetRealZoom));
	assert.ok(Math.abs(hLine.targetRealZoom - (752 / 200)) < 1e-9);

	// Vertical line (w === 0)
	const vLine = ZoomFit.computeFitTransform({
		viewportWidth: 800,
		viewportHeight: 600,
		bbox: { x: 50, y: 0, width: 0, height: 260 },
		currentRealZoom: 1,
		currentRelativeZoom: 1
	});
	assert.ok(vLine && Number.isFinite(vLine.targetRealZoom));
	assert.ok(Math.abs(vLine.targetRealZoom - (520 / 260)) < 1e-9);

	// Degenerate 0x0 point keeps current realZoom clamped
	const pt = ZoomFit.computeFitTransform({
		viewportWidth: 800,
		viewportHeight: 600,
		bbox: { x: 40, y: 80, width: 0, height: 0 },
		currentRealZoom: 2.5,
		currentRelativeZoom: 1
	});
	assert.ok(pt);
	assert.equal(pt.targetRealZoom, 2.5);
	assert.ok(Math.abs((40 * 2.5 + pt.pan.x) - pt.safe.centerX) < 1e-6);
	assert.ok(Math.abs((80 * 2.5 + pt.pan.y) - pt.safe.centerY) < 1e-6);

	// Compact viewport (H <= 180) uses dynamic padTop fallback
	const compact = ZoomFit.computeSafeRect(240, 120);
	assert.equal(compact.padTop, Math.floor(120 * 0.08));
	assert.ok(compact.availWidth > 0 && compact.availHeight > 0);

	// Extreme magnification clamped to MAX_ABS_REAL_ZOOM
	const huge = ZoomFit.computeFitTransform({
		viewportWidth: 800,
		viewportHeight: 600,
		bbox: { x: 0, y: 0, width: 0.001, height: 0.001 },
		currentRealZoom: 1,
		currentRelativeZoom: 1
	});
	assert.equal(huge.targetRealZoom, ZoomFit.MAX_ABS_REAL_ZOOM);

	// Invalid / zero / NaN inputs return null safely
	assert.equal(ZoomFit.computeFitTransform(null), null);
	assert.equal(ZoomFit.computeFitTransform({ viewportWidth: 0, viewportHeight: 600, bbox: { x: 0, y: 0, width: 10, height: 10 }, currentRealZoom: 1, currentRelativeZoom: 1 }), null);
	assert.equal(ZoomFit.computeFitTransform({ viewportWidth: 800, viewportHeight: 600, bbox: { x: NaN, y: 0, width: 10, height: 10 }, currentRealZoom: 1, currentRelativeZoom: 1 }), null);
	assert.equal(ZoomFit.computeFitTransform({ viewportWidth: 800, viewportHeight: 600, bbox: { x: 0, y: 0, width: -5, height: 10 }, currentRealZoom: 1, currentRelativeZoom: 1 }), null);
	assert.equal(ZoomFit.computeFitTransform({ viewportWidth: 800, viewportHeight: 600, bbox: { x: 0, y: 0, width: 10, height: 10 }, currentRealZoom: 0, currentRelativeZoom: 1 }), null);
});

test('Static contracts for zoomfit icon, HTML, CSS, JS and version 2.1.0', () => {
	const icon = fs.readFileSync(path.join(ROOT, 'main', 'img', 'zoomfit.svg'), 'utf-8');
	assert.ok(icon.includes('viewBox="0 0 24 24"'));

	const html = fs.readFileSync(path.join(ROOT, 'main', 'index.html'), 'utf-8');
	assert.ok(html.includes('util/zoomfit.js'));
	assert.ok(html.indexOf('util/zoomfit.js') < html.indexOf('app.js'));
	const fitIdx = html.indexOf('class="zoomfit"');
	const resetIdx = html.indexOf('class="zoomreset"');
	const inIdx = html.indexOf('class="zoomin"');
	const outIdx = html.indexOf('class="zoomout"');
	assert.ok(fitIdx > 0 && fitIdx < resetIdx && resetIdx < inIdx && inIdx < outIdx, 'Button order must be fit -> reset -> in -> out');
	assert.ok(html.includes('aria-label="Enquadrar todos os objetos"'));
	assert.ok(html.includes('aria-keyshortcuts="Control+0 Meta+0"'));
	assert.ok(html.includes('aria-label="Redefinir zoom e posição iniciais"'));
	assert.ok(html.includes('Versão 2.1.0 instalada.'));

	const css = fs.readFileSync(path.join(ROOT, 'main', 'style.css'), 'utf-8');
	const zoomtoolsBlock = css.slice(css.indexOf('.zoomtools {'), css.indexOf('/* === Config Page === */'));
	assert.ok(!zoomtoolsBlock.includes('overflow: hidden'), '.zoomtools must not clip focus-visible outline');
	assert.ok(zoomtoolsBlock.includes(':first-child'));
	assert.ok(zoomtoolsBlock.includes(':last-child'));
	assert.ok(zoomtoolsBlock.includes(':focus-visible'));
	assert.ok(zoomtoolsBlock.includes('--color-focus-ring-dark'));
	assert.ok(zoomtoolsBlock.includes(':disabled'));
	assert.ok(zoomtoolsBlock.includes('[aria-disabled="true"]'));
	assert.ok(zoomtoolsBlock.includes('var(--color-text-on-accent)'));
	assert.ok(!zoomtoolsBlock.includes('#FFFFFF'));

	const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8'));
	const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf-8'));
	assert.equal(pkg.version, '2.1.0');
	assert.equal(lock.version, '2.1.0');
	assert.equal(lock.packages[''].version, '2.1.0');
});
