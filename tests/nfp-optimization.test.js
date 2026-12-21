'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const native = require('../native/nfp-engine.node');
const fallback = require('../engine/nfp-fallback.js');
const backend = require('../engine/geometry-backend.js');
const placement = require('../engine/placement.js');
const { NestingPool } = require('../engine/pool.js');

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

function assertCloseBounds(a, b, tol = 1e-2, msg = '') {
	assert.ok(Math.abs(a.minX - b.minX) <= tol, `${msg} minX: ${a.minX} vs ${b.minX}`);
	assert.ok(Math.abs(a.maxX - b.maxX) <= tol, `${msg} maxX: ${a.maxX} vs ${b.maxX}`);
	assert.ok(Math.abs(a.minY - b.minY) <= tol, `${msg} minY: ${a.minY} vs ${b.minY}`);
	assert.ok(Math.abs(a.maxY - b.maxY) <= tol, `${msg} maxY: ${a.maxY} vs ${b.maxY}`);
}

function heart(scale, segs) {
	const pts = [];
	for (let i = 0; i < segs; i++) {
		const t = (i / segs) * Math.PI * 2;
		const x = 16 * Math.pow(Math.sin(t), 3) * scale;
		const y = -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)) * scale;
		pts.push({ x, y });
	}
	return pts;
}

function cross(s, t) {
	const h = s / 2, k = t / 2;
	return [
		{ x: -k, y: -h }, { x: k, y: -h }, { x: k, y: -k },
		{ x: h, y: -k }, { x: h, y: k }, { x: k, y: k },
		{ x: k, y: h }, { x: -k, y: h }, { x: -k, y: k },
		{ x: -h, y: k }, { x: -h, y: -k }, { x: -k, y: -k }
	];
}

function star(rOuter, rInner, points) {
	const pts = [];
	for (let i = 0; i < points * 2; i++) {
		const a = (i / (points * 2)) * Math.PI * 2;
		const r = i % 2 === 0 ? rOuter : rInner;
		pts.push({ x: r * Math.cos(a), y: r * Math.sin(a) });
	}
	return pts;
}

function rect(x, y, w, h) {
	return [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
}

function lShape() {
	return [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 8 }, { x: 8, y: 8 }, { x: 8, y: 20 }, { x: 0, y: 20 }];
}

function toFlat(poly) {
	return placement.polyToFlat(poly);
}

test('Rust native addon returns zero-copy Float64Array instances and matches JS fallback on complex concave/hole NFPs', () => {
	const pairs = [
		{ name: 'heart48+heart48', a: heart(2.0, 48), holes: [], b: placement.rotatePolygon(heart(2.0, 48), 90) },
		{ name: 'cross+cross', a: cross(60, 20), holes: [], b: cross(60, 20) },
		{ name: 'star10+L', a: star(30, 12, 5), holes: [], b: lShape() },
		{ name: 'frame(concave_hole)+heart', a: rect(-120, -120, 240, 240), holes: [cross(160, 80)], b: heart(1.0, 24) },
		{ name: 'ring+square', a: rect(0, 0, 100, 100), holes: [rect(20, 20, 60, 60)], b: rect(0, 0, 15, 15) }
	];

	for (const p of pairs) {
		const r = native.calculateNfp(toFlat(p.a), p.holes.map(toFlat), toFlat(p.b));
		const j = fallback.calculateNfp(toFlat(p.a), p.holes.map(toFlat), toFlat(p.b));

		assert.equal(r.length, j.length, `${p.name}: shape count`);
		assert.ok(r[0].outer instanceof Float64Array, `${p.name}: native outer must be Float64Array`);
		for (const h of r[0].holes) {
			assert.ok(h instanceof Float64Array, `${p.name}: native hole must be Float64Array`);
		}
		const ra = flatArea(r[0].outer);
		const ja = flatArea(j[0].outer);
		assert.ok(Math.abs(ra - ja) / Math.max(ra, ja, 1) < 1e-3, `${p.name}: outer area ${ra} vs ${ja}`);
		assertCloseBounds(flatBounds(r[0].outer), flatBounds(j[0].outer), 1e-2, `${p.name} outer`);
		assert.equal(r[0].holes.length, j[0].holes.length, `${p.name}: hole count`);
		for (let hi = 0; hi < r[0].holes.length; hi++) {
			const rha = flatArea(r[0].holes[hi]);
			const jha = flatArea(j[0].holes[hi]);
			assert.ok(Math.abs(rha - jha) / Math.max(rha, jha, 1) < 1e-3, `${p.name}: hole[${hi}] area ${rha} vs ${jha}`);
			assertCloseBounds(flatBounds(r[0].holes[hi]), flatBounds(j[0].holes[hi]), 1e-2, `${p.name} hole[${hi}]`);
		}
	}

	const u = native.booleanUnion([[toFlat(rect(0, 0, 10, 10))], [toFlat(rect(5, 0, 10, 10))]]);
	assert.ok(u[0][0] instanceof Float64Array, 'booleanUnion must return Float64Array');
	const h = native.convexHull(Float64Array.from([0, 0, 10, 0, 10, 10, 0, 10, 5, 5]));
	assert.ok(h instanceof Float64Array, 'convexHull must return Float64Array');
});

test('NFP rotation and reflection symmetry match direct computeOuterNfpFlat across angles', () => {
	const baseL = lShape(); baseL.source = 1;
	const baseStar = star(22, 9, 5); baseStar.source = 2;
	const baseRing = rect(0, 0, 80, 80); baseRing.children = [rect(20, 20, 40, 40)]; baseRing.source = 3;

	const angles = [0, 45, 90, 135, 180, 270];
	const pairs = [
		[baseL, baseStar],     // aSource < bSource -> rotate
		[baseStar, baseL],     // aSource > bSource -> reflect+rotate
		[baseRing, baseL],     // aHasHoles -> rotate (never reflect)
		[baseL, baseRing]      // bHasHoles -> rotate (never reflect)
	];

	for (const [A0, B0] of pairs) {
		const aHasHoles = Boolean(A0.children && A0.children.length > 0);
		const bHasHoles = Boolean(B0.children && B0.children.length > 0);
		for (const aRot of angles) {
			for (const bRot of [0, 90, 135, 270]) {
				const A = placement.rotatePolygon(A0, aRot);
				const B = placement.rotatePolygon(B0, bRot);
				const direct = placement.computeOuterNfpFlat(A, B);

				const spec = placement.canonicalOuterNfpSpec(A0.source, aHasHoles, aRot, B0.source, bHasHoles, bRot);
				const canonA = spec.canonASource === A0.source ? A0 : B0;
				const canonB0 = spec.canonBSource === A0.source ? A0 : B0;
				const canonB = placement.rotatePolygon(canonB0, spec.canonBRot);
				const canonNfp = placement.computeOuterNfpFlat(canonA, canonB);

				let sym;
				if (spec.transform === 'identity') {
					sym = canonNfp;
				} else if (spec.transform === 'rotate') {
					sym = placement.rotateFlatShape(canonNfp, spec.angle);
				} else {
					sym = placement.reflectRotateFlatShape(canonNfp, spec.angle, A[0].x, A[0].y, B[0].x, B[0].y);
				}

				const da = flatArea(direct[0]);
				const sa = flatArea(sym[0]);
				assert.ok(Math.abs(da - sa) / Math.max(da, sa, 1) < 1e-3,
					`sym mismatch (${A0.source}@${aRot}, ${B0.source}@${bRot}, ${spec.transform}): area ${da} vs ${sa}`);
				assertCloseBounds(flatBounds(direct[0]), flatBounds(sym[0]), 1e-2,
					`sym bounds (${A0.source}@${aRot}, ${B0.source}@${bRot}, ${spec.transform})`);
				assert.equal(direct.length, sym.length);
			}
		}
	}
});

test('combineAndDiff (wantUnion true/false + AABB culling) matches separate booleanUnion + booleanDifference', () => {
	const sheetNfp = [[toFlat(rect(0, 0, 200, 150))]];
	const cachedClip = [[toFlat(rect(10, 10, 40, 40))]];
	const newNfps = [
		[toFlat(rect(0, 0, 50, 50))], // shifted by (30, 30) -> overlaps sheet
		[toFlat(rect(0, 0, 30, 30))]  // shifted by (900, 900) -> completely disjoint (culled!)
	];
	const newShifts = Float64Array.from([30, 30, 900, 900]);

	// Separate reference
	const shiftedInSheet = [toFlat(rect(30, 30, 50, 50))];
	const refUnion = backend.booleanUnion([cachedClip[0], [shiftedInSheet[0]]]);
	const refDiff = backend.booleanDifference(sheetNfp, refUnion);
	const refDiffArea = refDiff.reduce((s, sh) => s + flatArea(sh[0]) - sh.slice(1).reduce((hs, h) => hs + flatArea(h), 0), 0);

	// wantUnion = true
	const resTrue = backend.combineAndDiff(sheetNfp, cachedClip, newNfps, newShifts, true);
	assert.ok(Array.isArray(resTrue.unioned) && resTrue.unioned.length === 1);
	const trueDiffArea = resTrue.diff.reduce((s, sh) => s + flatArea(sh[0]) - sh.slice(1).reduce((hs, h) => hs + flatArea(h), 0), 0);
	assert.ok(Math.abs(trueDiffArea - refDiffArea) < 1e-2, `wantUnion=true diff area ${trueDiffArea} vs ${refDiffArea}`);

	// wantUnion = false
	const resFalse = backend.combineAndDiff(sheetNfp, cachedClip, newNfps, newShifts, false);
	assert.equal(resFalse.unioned == null, true);
	const falseDiffArea = resFalse.diff.reduce((s, sh) => s + flatArea(sh[0]) - sh.slice(1).reduce((hs, h) => hs + flatArea(h), 0), 0);
	assert.ok(Math.abs(falseDiffArea - refDiffArea) < 1e-2, `wantUnion=false diff area ${falseDiffArea} vs ${refDiffArea}`);

	// JS fallback parity
	const fbTrue = fallback.combineAndDiff(sheetNfp, cachedClip, newNfps, newShifts, true);
	const fbDiffArea = fbTrue.diff.reduce((s, sh) => s + flatArea(sh[0]) - sh.slice(1).reduce((hs, h) => hs + flatArea(h), 0), 0);
	assert.ok(Math.abs(fbDiffArea - refDiffArea) < 1e-2, `fallback combineAndDiff area ${fbDiffArea} vs ${refDiffArea}`);
});

test('evalConvexHullCandidates matches individual convexHull calls in native and fallback', () => {
	const placedHull = toFlat(rect(0, 0, 40, 30));
	const partHull = toFlat(lShape());
	const shifts = Float64Array.from([0, 0, 50, 0, 20, 40, -10, 15]);

	const nativeMetrics = backend.evalConvexHullCandidates(placedHull, partHull, shifts);
	const fbMetrics = fallback.evalConvexHullCandidates(placedHull, partHull, shifts);
	assert.equal(nativeMetrics.length, shifts.length);
	assert.equal(fbMetrics.length, shifts.length);

	for (let i = 0; i < shifts.length / 2; i++) {
		const sx = shifts[i * 2];
		const sy = shifts[i * 2 + 1];
		const combined = new Float64Array(placedHull.length + partHull.length);
		combined.set(placedHull, 0);
		for (let j = 0; j < partHull.length; j += 2) {
			combined[placedHull.length + j] = partHull[j] + sx;
			combined[placedHull.length + j + 1] = partHull[j + 1] + sy;
		}
		const single = backend.convexHull(combined);
		const refArea = flatArea(single);
		const b = flatBounds(single);
		const refWidth = b.maxX - b.minX;

		assert.ok(Math.abs(nativeMetrics[i * 2] - refArea) < 1e-4, `native hull area mismatch idx=${i}`);
		assert.ok(Math.abs(nativeMetrics[i * 2 + 1] - refWidth) < 1e-4, `native hull width mismatch idx=${i}`);
		assert.ok(Math.abs(fbMetrics[i * 2] - refArea) < 1e-4, `fallback hull area mismatch idx=${i}`);
		assert.ok(Math.abs(fbMetrics[i * 2 + 1] - refWidth) < 1e-4, `fallback hull width mismatch idx=${i}`);
	}
});

test('NestingPool compact catalog IPC works across multiple generations with canonical cache', async () => {
	const pool = new NestingPool({ threads: 2, prewarm: true });
	try {
		const sheetPoly = rect(0, 0, 240, 180);
		const catalog = [
			{ source: 0, poly: placement.serializePolyTree(sheetPoly, { source: 0, rotation: 0 }) },
			{ source: 1, poly: placement.serializePolyTree(lShape(), { source: 1, rotation: 0 }) },
			{ source: 2, poly: placement.serializePolyTree(star(20, 9, 5), { source: 2, rotation: 0 }) },
			{ source: 3, poly: placement.serializePolyTree(rect(0, 0, 30, 25), { source: 3, rotation: 0 }) }
		];
		const sheets = [{ id: 0, source: 0 }];
		const individuals = [
			{
				index: 0,
				parts: [
					{ id: 0, source: 1, rotation: 0 },
					{ id: 1, source: 1, rotation: 180 },
					{ id: 2, source: 2, rotation: 90 },
					{ id: 3, source: 3, rotation: 0 }
				]
			},
			{
				index: 1,
				parts: [
					{ id: 0, source: 2, rotation: 0 },
					{ id: 1, source: 3, rotation: 90 },
					{ id: 2, source: 1, rotation: 90 },
					{ id: 3, source: 1, rotation: 270 }
				]
			}
		];

		// Generation 1 sends catalog once
		const r1 = [];
		await pool.evaluateBatch(
			{ runId: 1, catalog, sheets, individuals, config: { threads: 2, rotations: 4, placementType: 'convexhull', mergeLines: true, curveTolerance: 0.3, scale: 10 } },
			{ onResult: (r) => r1.push(r) }
		);
		assert.equal(r1.length, 2);
		for (const r of r1) {
			assert.equal(r.placements[0].sheetplacements.length, 4);
			assert.ok(Number.isFinite(r.fitness));
		}
		const stats1 = pool.getCacheStats();

		// Generation 2 omits catalog completely (reuses cached catalog in pool + workers!)
		const r2 = [];
		await pool.evaluateBatch(
			{ runId: 2, sheets, individuals, config: { threads: 2, rotations: 4, placementType: 'convexhull', mergeLines: true, curveTolerance: 0.3, scale: 10 } },
			{ onResult: (r) => r2.push(r) }
		);
		assert.equal(r2.length, 2);
		for (const r of r2) {
			assert.equal(r.placements[0].sheetplacements.length, 4);
			assert.ok(Number.isFinite(r.fitness));
		}
		assert.ok(pool.getCacheStats().hits > stats1.hits);
	} finally {
		await pool.destroy();
	}
});

test('combineAndDiff ignores degenerate zero-area outer contours with surviving holes', () => {
	const sheetNfp = [[Float64Array.from([0, 0, 200, 0, 200, 200, 0, 200])]];
	const collapsedOuterWithHole = [
		Float64Array.from([50, 50, 150, 50, 50, 50]), // zero area
		Float64Array.from([60, 60, 140, 60, 140, 140, 60, 140])
	];
	for (const api of [native, fallback]) {
		const res = api.combineAndDiff(sheetNfp, [], [collapsedOuterWithHole], Float64Array.from([0, 0]), false);
		assert.equal(res.diff.length, 1);
		assert.equal(res.diff[0].length, 1, 'hole of collapsed zero-area outer must not corrupt difference');
		const area = Math.abs(placement.flatPolygonArea(res.diff[0][0]));
		assert.ok(Math.abs(area - 40000) < 1e-2, `expected 40000, got ${area}`);
	}
});

test('simplifyPolygon pinched holes remain disjoint from original concave contour', () => {
	const fs = require('fs');
	const path = require('path');
	const vm = require('vm');
	const sandbox = {
		console,
		Math,
		Number,
		Array,
		Object,
		Set,
		Map,
		Promise,
		navigator: { userAgent: '' },
		GeometryUtil: require('../main/util/geometryutil.js'),
		SvgParser: { config: () => {} },
		deepnestApi: null
	};
	sandbox.self = sandbox;
	sandbox.window = sandbox;
	vm.createContext(sandbox);
	vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'main', 'util', 'clipper.js'), 'utf8'), sandbox);
	vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'main', 'util', 'simplify.js'), 'utf8'), sandbox);
	vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'main', 'deepnest.js'), 'utf8'), sandbox);

	sandbox.DeepNest.config({ curveTolerance: 0.72, spacing: 0 });
	// Concave C/5-shape scaled small enough that +4*curveTolerance pinches the bay
	const pts5 = [
		{ x: 0, y: 0 }, { x: 110, y: 0 }, { x: 110, y: 28 }, { x: 35, y: 28 }, { x: 28, y: 65 },
		{ x: 72, y: 52 }, { x: 112, y: 85 }, { x: 112, y: 165 }, { x: 70, y: 192 },
		{ x: 0, y: 180 }, { x: 5, y: 142 }, { x: 62, y: 152 }, { x: 78, y: 125 },
		{ x: 70, y: 92 }, { x: 32, y: 88 }, { x: 4, y: 102 }
	].map((p) => ({ x: p.x * 0.25, y: p.y * 0.25 }));

	const simp = sandbox.DeepNest.simplifyPolygon(pts5.map((p) => ({ x: p.x, y: p.y })), false);
	assert.ok(simp && simp.length >= 3);
	const origBounds = sandbox.GeometryUtil.getPolygonBounds(pts5);
	for (const h of (simp.children || [])) {
		for (const v of h) {
			assert.equal(
				sandbox.DeepNest.pointInPolygon(v, pts5, origBounds),
				false,
				'simplified hole vertex must never lie strictly inside original solid polygon'
			);
		}
	}
});
