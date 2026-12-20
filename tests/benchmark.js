'use strict';

const { performance } = require('perf_hooks');
const path = require('path');
const { NestingPool } = require('../engine/pool.js');
const placement = require('../engine/placement.js');

function mulberry32(seed) {
	let a = seed >>> 0;
	return function () {
		a |= 0; a = (a + 0x6D2B79F5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function rect(x, y, w, h) {
	return [{ x, y, exact: true }, { x: x + w, y, exact: true }, { x: x + w, y: y + h, exact: true }, { x, y: y + h, exact: true }];
}

function lShape(w, h, t) {
	return [{ x: 0, y: 0, exact: true }, { x: w, y: 0, exact: true }, { x: w, y: t, exact: true }, { x: t, y: t, exact: true }, { x: t, y: h, exact: true }, { x: 0, y: h, exact: true }];
}

function circle(r, segs) {
	const pts = [];
	for (let i = 0; i < segs; i++) {
		const a = (i / segs) * Math.PI * 2;
		pts.push({ x: r * Math.cos(a), y: r * Math.sin(a) });
	}
	return pts;
}

function makeWorkload() {
	const rng = mulberry32(42);
	const sheets = [rect(0, 0, 500, 400), rect(0, 0, 500, 400)].map((s, i) => {
		const p = placement.cloneTree(s);
		p.id = i;
		p.source = 0;
		return p;
	});

	const ring = rect(0, 0, 90, 90);
	ring.children = [rect(20, 20, 50, 50)];

	const templates = [
		lShape(60, 50, 18),
		lShape(45, 70, 16),
		circle(22, 16),
		circle(15, 14),
		ring,
		rect(0, 0, 55, 28),
		rect(0, 0, 32, 32),
		rect(0, 0, 75, 22),
		rect(0, 0, 26, 26)
	];

	const parts = [];
	for (let i = 0; i < 30; i++) {
		const src = (i % templates.length) + 1;
		const poly = placement.cloneTree(templates[i % templates.length]);
		poly.id = i;
		poly.source = src;
		parts.push(poly);
	}

	const individuals = [];
	for (let k = 0; k < 10; k++) {
		const ord = parts.slice();
		// Deterministic Fisher-Yates shuffle for k > 0
		if (k > 0) {
			for (let i = ord.length - 1; i > 0; i--) {
				const j = Math.floor(rng() * (i + 1));
				[ord[i], ord[j]] = [ord[j], ord[i]];
			}
		}
		const indParts = ord.map((p) => {
			const c = placement.cloneTree(p);
			c.id = p.id;
			c.source = p.source;
			c.rotation = Math.floor(rng() * 4) * 90;
			return c;
		});
		individuals.push({ index: k, parts: indParts });
	}
	return { sheets, individuals };
}

async function runBench(label, threads) {
	const { sheets, individuals } = makeWorkload();
	const pool = new NestingPool({ threads });
	const config = {
		threads,
		rotations: 4,
		placementType: 'box',
		mergeLines: true,
		timeRatio: 0.5,
		curveTolerance: 0.3,
		scale: 72
	};

	const t0 = performance.now();
	let bestFitness = Infinity;
	await pool.evaluateBatch(
		{ runId: 1, sheets, individuals, config },
		{ onResult: (r) => { if (r.fitness < bestFitness) bestFitness = r.fitness; } }
	);
	const gen1 = performance.now() - t0;
	const stats1 = pool.getCacheStats();

	const t1 = performance.now();
	await pool.evaluateBatch(
		{ runId: 2, sheets, individuals, config },
		{ onResult: () => {} }
	);
	const gen2 = performance.now() - t1;
	const stats2 = pool.getCacheStats();

	await pool.destroy();
	return { label, threads, gen1, gen2, total: gen1 + gen2, bestFitness, cacheSize: stats1.size, hitRate2: stats2.hitRate };
}

(async () => {
	console.log(`Backend active: ${placement.isNative ? 'Rust N-API (i_overlay 9.3)' : 'Pure-JS ClipperLib fallback'}`);
	const r1 = await runBench('1 thread', 1);
	const r4 = await runBench('4 threads', 4);
	console.table([
		{
			mode: r1.label,
			gen1_ms: r1.gen1.toFixed(1),
			gen2_ms: r1.gen2.toFixed(1),
			total_ms: r1.total.toFixed(1),
			nfp_cached: r1.cacheSize,
			hit_rate_g2: (r1.hitRate2 * 100).toFixed(1) + '%',
			best_fitness: r1.bestFitness.toFixed(1)
		},
		{
			mode: r4.label,
			gen1_ms: r4.gen1.toFixed(1),
			gen2_ms: r4.gen2.toFixed(1),
			total_ms: r4.total.toFixed(1),
			nfp_cached: r4.cacheSize,
			hit_rate_g2: (r4.hitRate2 * 100).toFixed(1) + '%',
			best_fitness: r4.bestFitness.toFixed(1)
		}
	]);
	console.log(`Multi-core speedup (4T vs 1T): ${(r1.gen1 / r4.gen1).toFixed(2)}x (gen1), ${(r1.total / r4.total).toFixed(2)}x (total)`);
})().catch((err) => {
	console.error(err);
	process.exit(1);
});
