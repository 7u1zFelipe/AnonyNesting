'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

// Minimal mock DOM helpers for Node unit tests of SvgParser math/logic
function makeLine(x1, y1, x2, y2) {
	const attrs = { x1: String(x1), y1: String(y1), x2: String(x2), y2: String(y2) };
	return {
		tagName: 'line',
		getAttribute: (k) => attrs[k] ?? null,
		setAttribute: (k, v) => { attrs[k] = String(v); },
		removeAttribute: (k) => { delete attrs[k]; }
	};
}

function makeSvgRoot(children) {
	const doc = {
		createElementNS: (_ns, tag) => {
			if (tag === 'line') return makeLine(0, 0, 0, 0);
			throw new Error('Unexpected tag ' + tag);
		}
	};
	const root = {
		tagName: 'svg',
		ownerDocument: doc,
		children: children.slice(),
		removeChild(el) {
			const i = this.children.indexOf(el);
			if (i >= 0) this.children.splice(i, 1);
		},
		appendChild(el) {
			this.children.push(el);
		}
	};
	return root;
}

const GeometryUtil = require('../main/util/geometryutil.js');
global.GeometryUtil = GeometryUtil;
global.Matrix = function Matrix() {
	let m = [1, 0, 0, 1, 0, 0];
	this.translate = (tx, ty) => { m[4] += tx; m[5] += ty; return this; };
	this.scale = (sx, sy) => { m[0] *= sx; m[3] *= sy; return this; };
	this.toArray = () => m.slice();
	this.isIdentity = () => m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 1 && m[4] === 0 && m[5] === 0;
	this.calc = (x, y) => [x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5]];
};
const SvgParser = require('../main/svgparser.js');

test('SvgParser.mergeOverlap fixes min2 shadowing and B-inside-A j-- bug', () => {
	// Identical + contained + partial overlapping collinear lines
	const root = makeSvgRoot([
		makeLine(0, 0, 100, 0),
		makeLine(0, 0, 100, 0), // identical
		makeLine(20, 0, 60, 0), // B strictly inside A
		makeLine(0, 0, 40, 0),  // B shares start endpoint inside A
		makeLine(80, 0, 130, 0), // partial overlap -> merges to [0..130]
		makeLine(0, 50, 50, 50) // separate line (must remain)
	]);

	SvgParser.mergeOverlap(root, 0.1);
	assert.equal(root.children.length, 2, `expected 2 merged lines, got ${root.children.length}`);

	const l0 = [Number(root.children[0].getAttribute('x1')), Number(root.children[0].getAttribute('x2'))].sort((a, b) => a - b);
	const l1 = [Number(root.children[1].getAttribute('x1')), Number(root.children[1].getAttribute('x2'))].sort((a, b) => a - b);
	const lens = [l0[1] - l0[0], l1[1] - l1[0]].sort((a, b) => a - b);
	assert.ok(Math.abs(lens[0] - 50) < 1e-4, `expected length 50, got ${lens[0]}`);
	assert.ok(Math.abs(lens[1] - 130) < 1e-4, `expected length 130, got ${lens[1]}`);
});

test('SvgParser.polygonify tiny circle/ellipse never produces NaN', () => {
	SvgParser.config({ tolerance: 1, endpointTolerance: 1 });
	const tinyCircle = {
		tagName: 'circle',
		getAttribute: (k) => ({ r: '0.01', cx: '5', cy: '5' }[k] ?? null)
	};
	const poly = SvgParser.polygonify(tinyCircle);
	assert.ok(poly.length >= 3, `expected >= 3 vertices, got ${poly.length}`);
	for (const pt of poly) {
		assert.ok(Number.isFinite(pt.x) && Number.isFinite(pt.y));
	}
});

test('SvgParser.applyTransform removes transform attribute from circle', () => {
	const attrs = { cx: '10', cy: '10', r: '5', transform: 'translate(20, 30)' };
	const circle = {
		tagName: 'circle',
		children: [],
		getAttribute: (k) => attrs[k] ?? null,
		setAttribute: (k, v) => { attrs[k] = String(v); },
		removeAttribute: (k) => { delete attrs[k]; }
	};
	SvgParser.applyTransform(circle);
	assert.equal(attrs.transform, undefined, 'circle transform must be removed');
	assert.equal(Number(attrs.cx), 30);
	assert.equal(Number(attrs.cy), 40);
	assert.equal(Number(attrs.r), 5);
});

test('SvgParser.imagePaths uses file:/// URL and skips data:/http: URIs', () => {
	const parser = SvgParser._instance;
	parser.dirPath = 'file:///C:/Users/Test/Designs';
	const imgRel = {
		tagName: 'image',
		attrs: { href: 'logo.png' },
		getAttribute(k) { return this.attrs[k] ?? null; },
		setAttribute(k, v) { this.attrs[k] = v; }
	};
	const imgData = {
		tagName: 'image',
		attrs: { href: 'data:image/png;base64,AAAA' },
		getAttribute(k) { return this.attrs[k] ?? null; },
		setAttribute(k, v) { this.attrs[k] = v; }
	};
	parser.imagePaths({ children: [imgRel, imgData] });
	assert.equal(imgRel.attrs.href, 'file:///C:/Users/Test/Designs/logo.png');
	assert.equal(imgRel.attrs['data-href'], 'logo.png');
	assert.equal(imgData.attrs.href, 'data:image/png;base64,AAAA');
	assert.equal(imgData.attrs['data-href'], undefined);
});

test('GeometryUtil Bezier and Arc linearization terminates safely on degenerate CAD/DXF inputs', () => {
	const GeometryUtil = require('../main/util/geometryutil.js');

	const samePts = GeometryUtil.Arc.linearize({ x: 10, y: 10 }, { x: 10, y: 10 }, 20, 20, 0, 0, 1, 0.5);
	assert.ok(Array.isArray(samePts) && samePts.length >= 2);

	const zeroRx = GeometryUtil.Arc.linearize({ x: 0, y: 0 }, { x: 10, y: 0 }, 0, 20, 0, 0, 1, 0.5);
	assert.deepEqual(zeroRx, [{ x: 0, y: 0 }, { x: 10, y: 0 }]);

	const zeroTol = GeometryUtil.Arc.linearize({ x: 0, y: 0 }, { x: 10, y: 0 }, 10, 10, 0, 0, 1, 0);
	assert.ok(Array.isArray(zeroTol) && zeroTol.length >= 2);

	const centerOvershoot = GeometryUtil.Arc.svgToCenter({ x: 0, y: 0 }, { x: 20, y: 1e-16 }, 10, 10, 0, 0, 1);
	assert.ok(centerOvershoot && Number.isFinite(centerOvershoot.extent));

	const nanCubic = GeometryUtil.CubicBezier.linearize(
		{ x: 0, y: 0 },
		{ x: 10, y: NaN },
		{ x: 5, y: 5 },
		{ x: 5, y: 5 },
		0.5
	);
	assert.deepEqual(nanCubic, []);

	const nanQuad = GeometryUtil.QuadraticBezier.linearize(
		{ x: 0, y: 0 },
		{ x: NaN, y: 5 },
		{ x: 10, y: 0 },
		0.5
	);
	assert.deepEqual(nanQuad, []);
});

test('SvgParser.mergeLines merges chained DXF segments cleanly without O(K^2) hang', () => {
	const SvgParser = require('../main/svgparser.js');
	SvgParser.config({ tolerance: 2 });

	const makeSegList = (init) => {
		const list = init.map((s) => ({ ...s }));
		list.getItem = (i) => list[i];
		list.initialize = (item) => { list.length = 0; list.push(item); };
		list.appendItem = (item) => { list.push(item); };
		list.replaceItem = (item, i) => { list[i] = item; };
		list.insertItemBefore = (item, i) => { list.splice(i, 0, item); };
		list.removeItem = (i) => { list.splice(i, 1); };
		Object.defineProperty(list, 'numberOfItems', { get: () => list.length, configurable: true });
		return list;
	};

	const root = {
		tagName: 'svg',
		attrs: {},
		childNodes: [],
		children: [],
		getAttribute: () => null,
		removeChild(el) {
			const idx = this.childNodes.indexOf(el);
			if (idx >= 0) this.childNodes.splice(idx, 1);
			const cidx = this.children.indexOf(el);
			if (cidx >= 0) this.children.splice(cidx, 1);
			el.parentNode = null;
			return el;
		},
		appendChild(el) {
			el.parentNode = this;
			this.childNodes.push(el);
			this.children.push(el);
			return el;
		}
	};

	const makeMockPath = (initSegs) => {
		const el = {
			tagName: 'path',
			attrs: {},
			childNodes: [],
			children: [],
			parentNode: root,
			pathSegList: makeSegList(initSegs || []),
			getAttribute: (k) => el.attrs[k] || null,
			setAttribute: (k, v) => { el.attrs[k] = String(v); },
			createSVGPathSegMovetoAbs: (x, y) => ({ pathSegType: 2, pathSegTypeAsLetter: 'M', x, y }),
			createSVGPathSegLinetoAbs: (x, y) => ({ pathSegType: 4, pathSegTypeAsLetter: 'L', x, y }),
			createSVGPathSegClosePath: () => ({ pathSegType: 1, pathSegTypeAsLetter: 'z' }),
			cloneNode: () => {
				const clone = makeMockPath(el.pathSegList.slice());
				return clone;
			}
		};
		return el;
	};

	root.ownerDocument = {
		createElementNS: (_ns, tag) => {
			if (tag === 'path') {
				return makeMockPath([]);
			}
			return { tagName: tag, childNodes: [], children: [] };
		}
	};

	const N = 200;
	for (let i = 0; i < N; i++) {
		const a = (i / N) * Math.PI * 2;
		const b = (((i + 1) % N) / N) * Math.PI * 2;
		root.appendChild(makeMockPath([
			{ pathSegType: 2, pathSegTypeAsLetter: 'M', x: Math.cos(a) * 50, y: Math.sin(a) * 50 },
			{ pathSegType: 4, pathSegTypeAsLetter: 'L', x: Math.cos(b) * 50, y: Math.sin(b) * 50 }
		]));
	}

	const t0 = Date.now();
	SvgParser.mergeLines(root);
	const elapsed = Date.now() - t0;

	assert.ok(elapsed < 1000, `mergeLines took too long: ${elapsed}ms`);
	assert.equal(root.children.length, 1);
	assert.equal(root.children[0].pathSegList.numberOfItems, 2 * N + 1);
});

test('main.js persists lastFileDir for CAD import and export dialogs', () => {
	const fs = require('fs');
	const path = require('path');
	const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
	const polyfillSrc = fs.readFileSync(path.join(__dirname, '..', 'main', 'util', 'pathsegpolyfill.js'), 'utf8');

	assert.ok(mainSrc.includes("lastFileDir: ''"));
	assert.ok(mainSrc.includes("'lastFileDir'"));
	assert.ok(mainSrc.includes('function getDialogInitialDir('));
	assert.ok(mainSrc.includes('async function rememberFileDir('));
	assert.ok(mainSrc.includes('openOpts.defaultPath = initialDir'));
	assert.ok(mainSrc.includes('defaultPath: initialDir ? path.join(initialDir, defaultFilename) : defaultFilename'));
	assert.ok(mainSrc.includes('const filePath = result.filePaths[0];\r\n\t\tawait rememberFileDir(filePath);') ||
		mainSrc.includes('const filePath = result.filePaths[0];\n\t\tawait rememberFileDir(filePath);'));
	assert.ok(mainSrc.includes('const filePath = result.filePath;\r\n\t\tawait rememberFileDir(filePath);') ||
		mainSrc.includes('const filePath = result.filePath;\n\t\tawait rememberFileDir(filePath);'));
	assert.ok(mainSrc.includes('prevDir'));
	assert.ok(polyfillSrc.includes('source._currentIndex <= prevIndex'));
});

