'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const placement = require('../engine/placement.js');

const ROOT = path.join(__dirname, '..');

test('package.json and main.js branding renamed to AnonyNesting with cm & theme support', () => {
	const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8'));
	assert.equal(pkg.name, 'anonynesting');
	assert.equal(pkg.productName, 'AnonyNesting');
	assert.equal(pkg.build.appId, 'com.anonynesting.app');

	const mainJs = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf-8');
	assert.ok(mainJs.includes("app.setName('AnonyNesting')"), 'main.js must call app.setName');
	assert.ok(mainJs.includes("theme: 'light'"), 'DEFAULT_CONFIG must include theme: light');
	assert.ok(mainJs.includes("new Set(['inch', 'mm', 'cm'])"), 'ALLOWED_UNITS must include cm');
	assert.ok(mainJs.includes("new Set(['light', 'dark'])"), 'ALLOWED_THEMES must allow light and dark');
	assert.ok(mainJs.includes("Exportar DXF do AnonyNesting"), 'save dialog title must use AnonyNesting');
	assert.ok(mainJs.includes("Exportar SVG do AnonyNesting"), 'save dialog title must use AnonyNesting');
	assert.ok(mainJs.includes('http://convert.deepnest.io'), 'external conversion server URL must stay intact');

	const dupIcon = path.join(ROOT, 'main', 'img', 'duplicate.svg');
	assert.equal(fs.existsSync(dupIcon), true, 'duplicate.svg icon must exist');
});

test('Unit conversions mm <-> cm <-> inch round-trip with zero drift', () => {
	const getUnitFactor = (u) => (u === 'mm' ? 25.4 : (u === 'cm' ? 2.54 : 1));
	const scaleSvgPerInch = 72;

	// Create 10 x 5 cm rectangle in internal SVG units
	const svgW = 10 * (scaleSvgPerInch / getUnitFactor('cm'));
	const svgH = 5 * (scaleSvgPerInch / getUnitFactor('cm'));

	assert.ok(Math.abs(svgW - 283.464566929) < 1e-6);
	assert.ok(Math.abs(svgH - 141.732283465) < 1e-6);

	// Convert to mm, inch, and back to cm
	const wMm = getUnitFactor('mm') * (svgW / scaleSvgPerInch);
	const wIn = getUnitFactor('inch') * (svgW / scaleSvgPerInch);
	const wCm = getUnitFactor('cm') * (svgW / scaleSvgPerInch);
	assert.ok(Math.abs(wMm - 100) < 1e-9);
	assert.ok(Math.abs(wIn - (10 / 2.54)) < 1e-9);
	assert.ok(Math.abs(wCm - 10) < 1e-9);

	// Scale round-trip across units
	const displayScaleCm = scaleSvgPerInch / getUnitFactor('cm');
	const savedFromCm = displayScaleCm * getUnitFactor('cm');
	const displayScaleMm = savedFromCm / getUnitFactor('mm');
	const savedFromMm = displayScaleMm * getUnitFactor('mm');
	assert.ok(Math.abs(savedFromCm - scaleSvgPerInch) < 1e-9);
	assert.ok(Math.abs(savedFromMm - scaleSvgPerInch) < 1e-9);

	// Minimum allowed display scale in cm maps to >= 1 u/in
	assert.ok(0.4 * getUnitFactor('cm') >= 1);
	assert.ok(0.3 * getUnitFactor('cm') < 1);
});

test('Cloned part tree with hole and exact flags remains fully independent in placeParts', () => {
	const rect = (x, y, w, h, exact) => [
		{ x, y, exact },
		{ x: x + w, y, exact },
		{ x: x + w, y: y + h, exact },
		{ x, y: y + h, exact }
	];
	const sheet = placement.cloneTree(rect(0, 0, 260, 140));
	sheet.id = 0;
	sheet.source = 0;
	sheet.rotation = 0;

	const orig = placement.cloneTree(rect(0, 0, 100, 100, true));
	orig.children = [rect(20, 20, 60, 60, true)];
	orig.id = 0;
	orig.source = 1;
	orig.rotation = 0;

	const copy = placement.cloneTree(orig);
	copy.id = 1;
	copy.source = 2;
	copy.rotation = 0;

	// Mutating original must NOT affect copy
	orig[0].x = -999;
	orig.children[0][0].y = -999;
	assert.equal(copy[0].x, 0);
	assert.equal(copy.children[0][0].y, 20);
	assert.equal(copy[0].exact, true);
	assert.equal(copy.children[0][0].exact, true);

	// Place two independent clones together with distinct source IDs
	const cleanOrig = placement.cloneTree(copy);
	cleanOrig.id = 0;
	cleanOrig.source = 1;
	cleanOrig.rotation = 0;

	const res = placement.placeParts([sheet], [cleanOrig, copy], {
		rotations: 4,
		placementType: 'box',
		mergeLines: false,
		curveTolerance: 0.3,
		scale: 10
	}, new Map());

	assert.equal(res.placements.length, 1);
	const placed = res.placements[0].sheetplacements;
	assert.equal(placed.length, 2);
	const sources = new Set(placed.map((p) => p.source));
	assert.equal(sources.size, 2, 'original and duplicated part must keep distinct source IDs');
});
