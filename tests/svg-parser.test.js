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
