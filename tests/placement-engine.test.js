'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const placement = require('../engine/placement.js');
const { NestingPool } = require('../engine/pool.js');
const backend = require('../engine/geometry-backend.js');

function rect(x, y, w, h, exact) {
	return [
		{ x, y, exact },
		{ x: x + w, y, exact },
		{ x: x + w, y: y + h, exact },
		{ x, y: y + h, exact }
	];
}

function makePart(poly, id, source, rotation = 0) {
	const p = placement.cloneTree(poly);
	p.id = id;
	p.source = source;
	p.rotation = rotation;
	return p;
}

function transformPoly(poly, pos) {
	const rot = placement.rotatePolygon(poly, pos.rotation);
	return rot.map((pt) => ({ x: pt.x + pos.x, y: pt.y + pos.y }));
}

function pointInPoly(pt, poly) {
	let inside = false;
	for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
		const xi = poly[i].x, yi = poly[i].y;
		const xj = poly[j].x, yj = poly[j].y;
		if (((yi > pt.y) !== (yj > pt.y)) && (pt.x < (xj - xi) * (pt.y - yi) / (yj - yi) + xi)) {
			inside = !inside;
		}
	}
	return inside;
}

function onSegment(pt, a, b, tol = 1e-3) {
	const dx = b.x - a.x, dy = b.y - a.y;
	const lenSq = dx * dx + dy * dy;
	if (lenSq < 1e-12) return Math.hypot(pt.x - a.x, pt.y - a.y) <= tol;
	const t = ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / lenSq;
	if (t < -tol || t > 1 + tol) return false;
	const px = a.x + t * dx, py = a.y + t * dy;
	return Math.hypot(pt.x - px, pt.y - py) <= tol;
}

function pointInOrOnPoly(pt, poly, tol = 1e-2) {
	if (pointInPoly(pt, poly)) return true;
	for (let i = 0; i < poly.length; i++) {
		if (onSegment(pt, poly[i], poly[(i + 1) % poly.length], tol)) return true;
	}
	return false;
}

function intersectionArea(polyA, polyB) {
	const aFlat = placement.polyToFlat(polyA);
	const bFlat = placement.polyToFlat(polyB);
	// diff(A, B) area = area(A) - area(A ∩ B)
	const areaA = Math.abs(placement.flatPolygonArea(aFlat));
	const diff = backend.booleanDifference([[aFlat]], [[bFlat]]);
	let diffArea = 0;
	for (const s of diff) {
		diffArea += Math.abs(placement.flatPolygonArea(s[0]));
		for (let h = 1; h < s.length; h++) {
			diffArea -= Math.abs(placement.flatPolygonArea(s[h]));
		}
	}
	return Math.max(0, areaA - diffArea);
}

test('Single-part sheet returns finite fitness (regression for NaN infinite loop)', () => {
	const sheet = makePart(rect(0, 0, 200, 100), 0, 0, 0);
	const part = makePart(rect(0, 0, 40, 20), 0, 1, 0);
	const res = placement.placeParts([sheet], [part], {
		rotations: 4,
		placementType: 'gravity',
		mergeLines: true,
		timeRatio: 0.5,
		curveTolerance: 0.3,
		scale: 72
	}, new Map());

	assert.equal(res.placements.length, 1);
	assert.equal(res.placements[0].sheetplacements.length, 1);
	assert.equal(Number.isFinite(res.fitness), true, `fitness must be finite, got ${res.fitness}`);
});

test('Rotation retry fits elongated part cleanly across non-divisor rotation counts', () => {
	const sheet = makePart(rect(0, 0, 100, 40), 0, 0, 0);
	// Initially vertical (20x80), only fits horizontal (80x20) at 90 or 270 deg
	const bar = makePart(rect(0, 0, 20, 80), 0, 1, 0);

	for (const rotations of [4, 8, 12]) {
		const res = placement.placeParts([sheet], [bar], {
			rotations,
			placementType: 'box',
			mergeLines: false,
			curveTolerance: 0.3,
			scale: 72
		}, new Map());
		assert.equal(res.placements.length, 1, `rotations=${rotations}: should place bar`);
		assert.equal(res.placements[0].sheetplacements.length, 1);
		assert.ok(Number.isFinite(res.fitness));
	}
});

test('Zero overlap & full containment across gravity, box, and convexhull modes', () => {
	const sheetPoly = rect(0, 0, 220, 160);
	const sheet = makePart(sheetPoly, 0, 0, 0);
	const lShape = [
		{ x: 0, y: 0, exact: true },
		{ x: 50, y: 0, exact: true },
		{ x: 50, y: 20, exact: true },
		{ x: 20, y: 20, exact: true },
		{ x: 20, y: 50, exact: true },
		{ x: 0, y: 50, exact: true }
	];
	const sq = rect(0, 0, 36, 36, true);
	const bar = rect(0, 0, 60, 22, true);

	const bases = [lShape, sq, bar];
	const parts = [
		makePart(lShape, 0, 1, 0),
		makePart(lShape, 1, 1, 180),
		makePart(sq, 2, 2, 0),
		makePart(sq, 3, 2, 0),
		makePart(bar, 4, 3, 90),
		makePart(bar, 5, 3, 0)
	];

	for (const placementType of ['gravity', 'box', 'convexhull']) {
		const res = placement.placeParts([sheet], parts, {
			rotations: 4,
			placementType,
			mergeLines: true,
			timeRatio: 0.5,
			curveTolerance: 0.3,
			scale: 10
		}, new Map());

		assert.equal(res.placements.length, 1);
		const placed = res.placements[0].sheetplacements;
		assert.equal(placed.length, parts.length, `${placementType}: expected all ${parts.length} parts placed, got ${placed.length}`);
		assert.ok(Number.isFinite(res.fitness));

		const worldPolys = placed.map((p) => transformPoly(bases[p.source - 1], p));
		for (let i = 0; i < worldPolys.length; i++) {
			for (const pt of worldPolys[i]) {
				assert.ok(pointInOrOnPoly(pt, sheetPoly, 0.05), `${placementType}: part ${i} vertex (${pt.x}, ${pt.y}) outside sheet`);
			}
			for (let j = i + 1; j < worldPolys.length; j++) {
				const ov = intersectionArea(worldPolys[i], worldPolys[j]);
				assert.ok(ov < 1e-2, `${placementType}: parts ${i} and ${j} overlap by ${ov}`);
			}
		}
	}
});

test('Part-in-hole nesting places small part inside ring hole', () => {
	const sheet = makePart(rect(0, 0, 110, 110), 0, 0, 0);
	const ring = rect(0, 0, 100, 100);
	ring.children = [rect(20, 20, 60, 60)];
	const small = rect(0, 0, 30, 30);

	const res = placement.placeParts([sheet], [
		makePart(ring, 0, 1, 0),
		makePart(small, 1, 2, 0)
	], {
		rotations: 4,
		placementType: 'box',
		mergeLines: false,
		curveTolerance: 0.3,
		scale: 10
	}, new Map());

	assert.equal(res.placements.length, 1);
	assert.equal(res.placements[0].sheetplacements.length, 2, 'small part must nest inside ring hole');
	const smallPos = res.placements[0].sheetplacements.find((p) => p.id === 1);
	const smallWorld = transformPoly(small, smallPos);
	const hole = rect(20, 20, 60, 60);
	for (const pt of smallWorld) {
		assert.ok(pointInOrOnPoly(pt, hole, 0.05), `small part vertex (${pt.x}, ${pt.y}) should be inside hole`);
	}
});

test('Non-rectangular triangular sheet & C-shape part stays strictly inside triangle', () => {
	const triPoly = [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 0, y: 200 }];
	const sheet = makePart(triPoly, 0, 0, 0);
	const cShape = [
		{ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 15 },
		{ x: 15, y: 15 }, { x: 15, y: 45 }, { x: 60, y: 45 },
		{ x: 60, y: 60 }, { x: 0, y: 60 }
	];
	const res = placement.placeParts([sheet], [makePart(cShape, 0, 1, 0)], {
		rotations: 4,
		placementType: 'gravity',
		mergeLines: false,
		curveTolerance: 0.3,
		scale: 10
	}, new Map());

	assert.equal(res.placements.length, 1);
	assert.equal(res.placements[0].sheetplacements.length, 1);
	const pos = res.placements[0].sheetplacements[0];
	const world = transformPoly(cShape, pos);
	for (const pt of world) {
		assert.ok(pointInOrOnPoly(pt, triPoly, 0.05), `C-shape vertex (${pt.x}, ${pt.y}) escaped triangle sheet`);
	}
});

test('computeMergedLength detects shared exact edge without min2 shadowing bug', () => {
	const a = rect(0, 0, 50, 50, true);
	const b = rect(0, 0, 50, 50, true);
	const minLenSq = 100; // 10^2
	const placedSegs = placement.extractExactSegments(a, 0, 0, minLenSq);
	const partSegs = placement.extractExactSegments(b, 0, 0, minLenSq);

	// Place b directly right of a (shared edge of length 50)
	const m = placement.computeMergedLength(placedSegs, partSegs, 50, 0, minLenSq, 0.1);
	assert.ok(Math.abs(m.totalLength - 50) < 1e-4, `expected shared edge 50, got ${m.totalLength}`);
	assert.equal(m.segments.length, 1);

	// Also verify child hole exact edge is indexed
	const parent = rect(0, 0, 100, 100, false);
	parent.children = [rect(20, 20, 40, 40, true)];
	const parentSegs = placement.extractExactSegments(parent, 0, 0, minLenSq);
	assert.equal(parentSegs.length, 4, 'child hole exact segments must be indexed');
});

test('NestingPool multi-core concurrency, LRU cache reuse, and clean cancellation', async () => {
	const pool = new NestingPool({ threads: 4 });
	try {
		const sheet = makePart(rect(0, 0, 200, 200), 0, 0, 0);
		const partsBase = [rect(0, 0, 40, 30), rect(0, 0, 50, 20), rect(0, 0, 30, 30), rect(0, 0, 60, 25)];
		const individuals = [];
		for (let k = 0; k < 6; k++) {
			individuals.push({
				index: k,
				parts: partsBase.map((p, idx) => makePart(p, idx, idx + 1, (k % 2) * 90))
			});
		}

		const results = [];
		await pool.evaluateBatch(
			{
				runId: 1,
				sheets: [sheet],
				individuals,
				config: { threads: 4, rotations: 4, placementType: 'box', mergeLines: false, curveTolerance: 0.3, scale: 10 }
			},
			{
				onResult: (r) => results.push(r)
			}
		);

		assert.equal(results.length, 6);
		for (const r of results) {
			assert.ok(Number.isFinite(r.fitness));
			assert.equal(r.placements[0].sheetplacements.length, 4);
		}
		const stats1 = pool.getCacheStats();
		assert.ok(stats1.size > 0);

		// Second identical batch must hit cache heavily
		const results2 = [];
		await pool.evaluateBatch(
			{
				runId: 2,
				sheets: [sheet],
				individuals,
				config: { threads: 4, rotations: 4, placementType: 'box', mergeLines: false, curveTolerance: 0.3, scale: 10 }
			},
			{ onResult: (r) => results2.push(r) }
		);
		assert.equal(results2.length, 6);
		assert.ok(pool.getCacheStats().hits > stats1.hits);

		// Reset clears cache cleanly
		await pool.reset();
		assert.equal(pool.getCacheStats().size, 0);
	} finally {
		await pool.destroy();
	}
});

test('Wire serialization round-trip preserves 0-values, exact flags, and recursive children', () => {
	const island = [{ x: 35, y: 35, exact: true }, { x: 45, y: 35 }, { x: 45, y: 45 }, { x: 35, y: 45 }];
	const hole = rect(20, 20, 60, 60, true);
	hole.children = [island];
	const outer = makePart(rect(0, 0, 100, 100, true), 0, 0, 0);
	outer.children = [hole];

	const wire = placement.serializePolyTree(outer);
	assert.equal(Array.isArray(wire), false, 'wire format must be a plain object, not an Array');
	assert.equal(wire.id, 0);
	assert.equal(wire.source, 0);
	assert.equal(wire.rotation, 0);

	// Simulate worst-case IPC structured clone / JSON boundary
	const crossed = JSON.parse(JSON.stringify(wire));
	const hydrated = placement.hydratePolyTree(crossed);

	assert.equal(Array.isArray(hydrated), true);
	assert.equal(hydrated.id, 0);
	assert.equal(hydrated.source, 0);
	assert.equal(hydrated.rotation, 0);
	assert.equal(hydrated.length, 4);
	assert.equal(hydrated[0].exact, true);
	assert.equal(hydrated.children.length, 1);
	assert.equal(hydrated.children[0].length, 4);
	assert.equal(hydrated.children[0][0].exact, true);
	assert.equal(hydrated.children[0].children.length, 1);
	assert.equal(hydrated.children[0].children[0].length, 4);
	assert.equal(hydrated.children[0].children[0][0].exact, true);
});

test('hydratePolyTree keeps backward compatibility with legacy Array-with-props', () => {
	const legacy = makePart(rect(0, 0, 50, 30, true), 7, 3, 90);
	legacy.children = [rect(10, 10, 10, 10)];

	const hydrated = placement.hydratePolyTree(legacy);
	assert.equal(Array.isArray(hydrated), true);
	assert.equal(hydrated.id, 7);
	assert.equal(hydrated.source, 3);
	assert.equal(hydrated.rotation, 90);
	assert.equal(hydrated[0].exact, true);
	assert.equal(hydrated.children.length, 1);
	assert.equal(hydrated.children[0].length, 4);
});

test('NestingPool end-to-end with JSON-roundtripped wire payloads (preserves metadata, cache keys, and holes)', async () => {
	const pool = new NestingPool({ threads: 2 });
	try {
		const sheetPoly = makePart(rect(0, 0, 220, 160), 0, 0, 0);
		sheetPoly.children = [rect(160, 100, 40, 40)]; // Sheet hole that parts must avoid

		const ring = makePart(rect(0, 0, 100, 100), 0, 1, 0);
		ring.children = [rect(20, 20, 60, 60)]; // Part hole where small part fits

		const small = makePart(rect(0, 0, 30, 30), 1, 2, 0);
		const smallCopy = makePart(rect(0, 0, 30, 30), 2, 2, 0);
		const bar = makePart(rect(0, 0, 40, 20), 3, 3, 90);

		const toWire = (p) => JSON.parse(JSON.stringify(placement.serializePolyTree(p)));
		const wireSheets = [toWire(sheetPoly)];
		const wireIndividuals = [{
			index: 0,
			parts: [toWire(ring), toWire(small), toWire(smallCopy), toWire(bar)]
		}];

		const results = [];
		await pool.evaluateBatch(
			{
				runId: 1,
				sheets: wireSheets,
				individuals: wireIndividuals,
				config: { threads: 2, rotations: 4, placementType: 'box', mergeLines: false, curveTolerance: 0.3, scale: 10 }
			},
			{ onResult: (r) => results.push(r) }
		);

		assert.equal(results.length, 1);
		const res = results[0];
		assert.equal(res.placements.length, 1);
		assert.equal(res.placements[0].sheet, 0, 'sheet source must remain numeric 0');
		assert.equal(res.placements[0].sheetid, 0, 'sheetid must remain numeric 0');

		const placed = res.placements[0].sheetplacements;
		assert.equal(placed.length, 4, `expected 4 parts placed, got ${placed.length}`);
		for (const p of placed) {
			assert.equal(typeof p.source, 'number');
			assert.equal(typeof p.id, 'number');
			assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.rotation));
		}

		// Verify NFP cache keys contain NO undefined/NaN and distinguish distinct (source, rotation) pairs
		const keys = Array.from(pool.cache.map.keys());
		assert.ok(keys.length >= 4, `expected >= 4 distinct NFP keys, got ${keys.length}`);
		for (const k of keys) {
			assert.equal(/undefined|NaN/.test(k), false, `corrupt NFP cache key: ${k}`);
		}
		assert.ok(keys.some((k) => k.startsWith('I:0:1:')));
		assert.ok(keys.some((k) => k.startsWith('I:0:2:')));
		assert.ok(keys.some((k) => k.startsWith('I:0:3:')));
		assert.ok(keys.some((k) => k.startsWith('O:1:2:')));

		// Verify at least one small part nested inside the ring hole (proving children survived both hops)
		const ringPos = placed.find((p) => p.id === 0);
		const holeWorld = rect(20 + ringPos.x, 20 + ringPos.y, 60, 60);
		const smallPositions = placed.filter((p) => p.source === 2);
		const anyInRingHole = smallPositions.some((sp) => {
			const w = transformPoly(rect(0, 0, 30, 30), sp);
			return w.every((pt) => pointInOrOnPoly(pt, holeWorld, 0.1));
		});
		assert.equal(anyInRingHole, true, 'at least one small part should nest inside the ring hole after wire round-trip');
	} finally {
		await pool.destroy();
	}
});
