'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const native = require('../native/nfp-engine.node');
const fallback = require('../engine/nfp-fallback.js');
const GeometryUtil = require('../main/util/geometryutil.js');

function flatArea(flat) {
	let a = 0;
	for (let i = 0, j = flat.length - 2; i < flat.length; j = i, i += 2) {
		a += flat[j] * flat[i + 1] - flat[i] * flat[j + 1];
	}
	return Math.abs(0.5 * a);
}

function flatBounds(flat) {
	let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
	for (let i = 0; i < flat.length; i += 2) {
		if (flat[i] < minX) minX = flat[i];
		if (flat[i] > maxX) maxX = flat[i];
		if (flat[i + 1] < minY) minY = flat[i + 1];
		if (flat[i + 1] > maxY) maxY = flat[i + 1];
	}
	return { minX, maxX, minY, maxY };
}

function assertBoundsClose(a, b, tol = 1e-2) {
	assert.ok(Math.abs(a.minX - b.minX) <= tol, `minX mismatch: ${a.minX} vs ${b.minX}`);
	assert.ok(Math.abs(a.maxX - b.maxX) <= tol, `maxX mismatch: ${a.maxX} vs ${b.maxX}`);
	assert.ok(Math.abs(a.minY - b.minY) <= tol, `minY mismatch: ${a.minY} vs ${b.minY}`);
	assert.ok(Math.abs(a.maxY - b.maxY) <= tol, `maxY mismatch: ${a.maxY} vs ${b.maxY}`);
}

function assertNfpParity(name, aOuter, aHoles, bOuter, areaRelTol = 1e-3) {
	const r = native.calculateNfp(Float64Array.from(aOuter), aHoles.map((h) => Float64Array.from(h)), Float64Array.from(bOuter));
	const j = fallback.calculateNfp(aOuter, aHoles, bOuter);

	assert.equal(r.length, j.length, `${name}: shape count mismatch rust=${r.length} js=${j.length}`);
	for (let i = 0; i < r.length; i++) {
		const ra = flatArea(r[i].outer);
		const ja = flatArea(j[i].outer);
		const relErr = Math.abs(ra - ja) / Math.max(ra, ja, 1);
		assert.ok(relErr <= areaRelTol, `${name}: outer area mismatch rust=${ra} js=${ja} rel=${relErr}`);
		assertBoundsClose(flatBounds(r[i].outer), flatBounds(j[i].outer), 1e-2);
		assert.equal(r[i].holes.length, j[i].holes.length, `${name}: hole count mismatch rust=${r[i].holes.length} js=${j[i].holes.length}`);
		for (let h = 0; h < r[i].holes.length; h++) {
			const rha = flatArea(r[i].holes[h]);
			const jha = flatArea(j[i].holes[h]);
			const hRel = Math.abs(rha - jha) / Math.max(rha, jha, 1);
			assert.ok(hRel <= areaRelTol, `${name}: hole[${h}] area mismatch rust=${rha} js=${jha}`);
			assertBoundsClose(flatBounds(r[i].holes[h]), flatBounds(j[i].holes[h]), 1e-2);
		}
	}
}

test('Rust vs JS parity: convex-convex with B[0] shift', () => {
	const a = [0, 0, 10, 0, 10, 10, 0, 10];
	const b = [2, 3, 7, 3, 7, 8, 2, 8];
	assertNfpParity('square+square shifted', a, [], b);

	// Regular octagon + triangle
	const oct = [];
	for (let i = 0; i < 8; i++) {
		const t = (i / 8) * Math.PI * 2;
		oct.push(20 * Math.cos(t), 20 * Math.sin(t));
	}
	const tri = [5, 5, 15, 5, 10, 18];
	assertNfpParity('octagon+triangle', oct, [], tri);
});

test('Rust vs JS parity: concave L+L and C+T interlocking', () => {
	const lShape = [0, 0, 20, 0, 20, 10, 10, 10, 10, 20, 0, 20];
	const bar = [0, 0, 8, 0, 8, 8, 0, 8];
	assertNfpParity('L+bar', lShape, [], bar);
	assertNfpParity('L+L', lShape, [], lShape);

	const cShape = [0, 0, 30, 0, 30, 8, 8, 8, 8, 22, 30, 22, 30, 30, 0, 30];
	const tShape = [0, 0, 18, 0, 18, 6, 12, 6, 12, 16, 6, 16, 6, 6, 0, 6];
	assertNfpParity('C+T', cShape, [], tShape);
});

test('Rust vs JS parity: polygons with interior holes & CW winding', () => {
	const frame = [-40, -40, 140, -40, 140, 140, -40, 140];
	const hole = [0, 0, 100, 0, 100, 100, 0, 100];
	const peg = [0, 0, 20, 0, 20, 30, 0, 30];
	assertNfpParity('frame IFP', frame, [hole], peg);

	// Reversed winding (CW outer, CCW hole)
	const frameCW = [-40, -40, -40, 140, 140, 140, 140, -40];
	const pegCW = [0, 0, 0, 30, 20, 30, 20, 0];
	assertNfpParity('frame IFP reversed winding', frameCW, [hole], pegCW);
});

test('Rust vs JS parity: booleanUnion preserves holes across chained unions', () => {
	const ring = [
		Float64Array.from([0, 0, 100, 0, 100, 100, 0, 100]),
		Float64Array.from([20, 20, 20, 80, 80, 80, 80, 20])
	];
	const side = [Float64Array.from([90, 0, 120, 0, 120, 100, 90, 100])];
	const top = [Float64Array.from([0, 90, 120, 90, 120, 120, 0, 120])];

	const u1Native = native.booleanUnion([ring, side]);
	const u2Native = native.booleanUnion([...u1Native.map((s) => s.map((r) => Float64Array.from(r))), top]);
	const u1Js = fallback.booleanUnion([ring, side]);
	const u2Js = fallback.booleanUnion([...u1Js, top]);

	assert.equal(u2Native.length, 1);
	assert.equal(u2Native[0].length, 2, 'Rust chained union must preserve hole');
	assert.equal(u2Js[0].length, 2, 'JS chained union must preserve hole');
	assert.ok(Math.abs(flatArea(u2Native[0][0]) - flatArea(u2Js[0][0])) < 1e-2);
	assert.ok(Math.abs(flatArea(u2Native[0][1]) - flatArea(u2Js[0][1])) < 1e-2);

	// Difference
	const subj = [[Float64Array.from([0, 0, 100, 0, 100, 100, 0, 100])]];
	const clip = [[Float64Array.from([25, 25, 75, 25, 75, 75, 25, 75])]];
	const dNative = native.booleanDifference(subj, clip);
	const dJs = fallback.booleanDifference(subj, clip);
	assert.equal(dNative.length, 1);
	assert.equal(dNative[0].length, 2);
	assert.ok(Math.abs(flatArea(dNative[0][0]) - flatArea(dJs[0][0])) < 1e-2);
	assert.ok(Math.abs(flatArea(dNative[0][1]) - flatArea(dJs[0][1])) < 1e-2);
});

test('Rust vs JS parity: convexHull & extreme coordinate scales', () => {
	const pts = [0, 0, 10, 0, 5, 3, 10, 10, 0, 10, 2, 5, 7, 7];
	const hNative = native.convexHull(Float64Array.from(pts));
	const hJs = fallback.convexHull(pts);
	assert.ok(Math.abs(flatArea(hNative) - 100) < 1e-4);
	assert.ok(Math.abs(flatArea(hJs) - 100) < 1e-4);

	// Large coordinates
	assertNfpParity('large coords', [0, 0, 50000, 0, 50000, 50000, 0, 50000], [], [0, 0, 10000, 0, 10000, 10000, 0, 10000]);
	// Small coordinates
	assertNfpParity('small coords', [0, 0, 0.5, 0, 0.5, 0.5, 0, 0.5], [], [0, 0, 0.1, 0, 0.1, 0.1, 0, 0.1], 1e-2);
});

test('GeometryUtil.isRectangle & noFitPolygonRectangle bug regressions', () => {
	// True rectangles
	assert.equal(GeometryUtil.isRectangle([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }], 0.01), true);
	// Duplicate closing point
	assert.equal(GeometryUtil.isRectangle([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }, { x: 0, y: 0 }], 0.01), true);
	// Right triangle MUST be rejected
	assert.equal(GeometryUtil.isRectangle([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 0, y: 50 }], 0.01), false);
	// Bowtie MUST be rejected
	assert.equal(GeometryUtil.isRectangle([{ x: 0, y: 0 }, { x: 100, y: 50 }, { x: 100, y: 0 }, { x: 0, y: 50 }], 0.01), false);
	// 5-vertex L-like corner subset MUST be rejected
	assert.equal(GeometryUtil.isRectangle([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 50, y: 50 }, { x: 0, y: 50 }], 0.01), false);
	// Rectangle with hole MUST be rejected
	const withHole = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }];
	withHole.children = [[{ x: 10, y: 10 }, { x: 20, y: 10 }, { x: 20, y: 20 }, { x: 10, y: 20 }]];
	assert.equal(GeometryUtil.isRectangle(withHole, 0.01), false);

	// Exact-fit rectangle
	const sheet = [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 30 }, { x: 0, y: 30 }];
	const part = [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 30 }, { x: 0, y: 30 }];
	const nfp = GeometryUtil.noFitPolygonRectangle(sheet, part);
	assert.ok(nfp && nfp.length === 1 && nfp[0].length === 4);
	assert.equal(nfp[0][0].x, 0);
	assert.equal(nfp[0][0].y, 0);

	// Oversize part
	const big = [{ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 30 }, { x: 0, y: 30 }];
	assert.equal(GeometryUtil.noFitPolygonRectangle(sheet, big), null);
});
