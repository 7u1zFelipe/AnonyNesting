'use strict';

const { parentPort } = require('worker_threads');
const placement = require('./placement.js');

const localCache = new Map();
const catalogMap = new Map();
const rotatedCache = new Map();
let activeCatalogVersion = 0;

function syncEntries(entries) {
	if (!entries || entries.length === 0) return;
	for (let i = 0; i < entries.length; i++) {
		const [key, val] = entries[i];
		localCache.set(key, val);
	}
}

function applyCatalog(version, entries) {
	if (!entries) return;
	if (version !== undefined && version !== activeCatalogVersion) {
		catalogMap.clear();
		rotatedCache.clear();
		activeCatalogVersion = version;
	}
	for (let i = 0; i < entries.length; i++) {
		const entry = entries[i];
		if (!entry) continue;
		const src = entry.source;
		const wire = entry.poly !== undefined ? entry.poly : entry[1];
		const key = src !== undefined ? src : entry[0];
		if (key === undefined || !wire) continue;
		const poly = placement.hydratePolyTree(wire);
		poly.source = key;
		poly.rotation = 0;
		catalogMap.set(key, poly);
		rotatedCache.set(key + ':0', {
			poly,
			bounds: placement.getBounds(poly),
			exactSegs: null,
			partHull: null,
			minLenSq: -1
		});
	}
}

function getRotatedPoly(source, rawPoly, rotDeg) {
	const norm = placement.normalizeAngle(rotDeg);
	const key = source !== undefined ? (source + ':' + placement.rotKey(norm)) : null;
	if (key && rotatedCache.has(key)) {
		return rotatedCache.get(key).poly;
	}
	const base = (source !== undefined && catalogMap.has(source))
		? catalogMap.get(source)
		: rawPoly;
	if (!base) return null;
	const poly = norm === 0 ? base : placement.rotatePolygon(base, norm);
	poly.source = source !== undefined ? source : base.source;
	poly.rotation = norm;
	if (key) {
		rotatedCache.set(key, {
			poly,
			bounds: placement.getBounds(poly),
			exactSegs: null,
			partHull: null,
			minLenSq: -1
		});
	}
	return poly;
}

function resolveItem(item, isSheet) {
	if (!item) return null;
	// Compact reference `{ id, source, rotation }`
	if (!Array.isArray(item) && !Array.isArray(item.points) && item.source !== undefined && catalogMap.has(item.source)) {
		const base = catalogMap.get(item.source);
		const clone = base.slice();
		clone.id = item.id;
		clone.source = item.source;
		clone.rotation = isSheet ? 0 : placement.normalizeAngle(item.rotation || 0);
		if (base.children) clone.children = base.children;
		return clone;
	}
	return placement.hydratePolyTree(item);
}

parentPort.on('message', (msg) => {
	try {
		if (msg.type === 'clear-cache') {
			localCache.clear();
			catalogMap.clear();
			rotatedCache.clear();
			activeCatalogVersion = 0;
			return;
		}

		if (msg.type === 'set-catalog') {
			applyCatalog(msg.catalogVersion, msg.catalog);
			return;
		}

		if (msg.catalog) {
			applyCatalog(msg.catalogVersion, msg.catalog);
		}

		if (msg.type === 'compute-nfps') {
			const tasks = msg.tasks || [];
			const results = [];
			for (let i = 0; i < tasks.length; i++) {
				const t = tasks[i];
				const aRot = t.aRot !== undefined ? placement.normalizeAngle(t.aRot) : 0;
				const bRot = t.bRot !== undefined ? placement.normalizeAngle(t.bRot) : 0;

				let polyA;
				let polyB;
				if (t.aSource !== undefined && catalogMap.has(t.aSource)) {
					polyA = t.inner ? catalogMap.get(t.aSource) : getRotatedPoly(t.aSource, null, aRot);
				} else {
					const rawA = placement.hydratePolyTree(t.A);
					polyA = (!t.inner && aRot !== 0) ? placement.rotatePolygon(rawA, aRot) : rawA;
					polyA.source = rawA.source;
					polyA.id = rawA.id;
					polyA.rotation = t.inner ? 0 : aRot;
				}

				if (t.bSource !== undefined && catalogMap.has(t.bSource)) {
					polyB = getRotatedPoly(t.bSource, null, bRot);
				} else {
					const rawB = placement.hydratePolyTree(t.B);
					polyB = bRot !== 0 ? placement.rotatePolygon(rawB, bRot) : rawB;
					polyB.source = rawB.source;
					polyB.id = rawB.id;
					polyB.rotation = bRot;
				}

				if (!polyA || !polyB) continue;

				const nfp = t.inner
					? placement.computeInnerNfpFlat(polyA, polyB, msg.config)
					: placement.computeOuterNfpFlat(polyA, polyB);

				if (nfp) {
					localCache.set(t.key, nfp);
					results.push([t.key, nfp]);
				}
				if ((i & 3) === 3 || i === tasks.length - 1) {
					parentPort.postMessage({
						type: 'nfp-progress',
						runId: msg.runId,
						jobId: msg.jobId,
						done: i + 1
					});
				}
			}
			parentPort.postMessage({
				type: 'nfp-done',
				runId: msg.runId,
				jobId: msg.jobId,
				results
			});
			return;
		}

		if (msg.type === 'place') {
			syncEntries(msg.cacheDelta);
			const sheets = (msg.sheets || []).map((s) => resolveItem(s, true)).filter(Boolean);
			const parts = (msg.parts || []).map((p) => resolveItem(p, false)).filter(Boolean);
			let lastProgress = -1;
			const result = placement.placeParts(
				sheets,
				parts,
				msg.config,
				localCache,
				(frac) => {
					if (frac - lastProgress >= 0.05 || frac >= 1) {
						lastProgress = frac;
						parentPort.postMessage({
							type: 'place-progress',
							runId: msg.runId,
							jobId: msg.jobId,
							index: msg.index,
							progress: frac
						});
					}
				},
				{ rotatedCache }
			);
			parentPort.postMessage({
				type: 'place-done',
				runId: msg.runId,
				jobId: msg.jobId,
				index: msg.index,
				result: {
					placements: result.placements,
					fitness: result.fitness,
					area: result.area,
					mergedLength: result.mergedLength,
					index: msg.index
				},
				newNfpEntries: result.newNfpEntries
			});
		}
	} catch (err) {
		parentPort.postMessage({
			type: 'error',
			runId: msg.runId,
			jobId: msg.jobId,
			index: msg.index,
			message: err && err.message ? err.message : String(err)
		});
	}
});
