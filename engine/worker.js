'use strict';

const { parentPort } = require('worker_threads');
const placement = require('./placement.js');

const localCache = new Map();

function syncEntries(entries) {
	if (!entries || entries.length === 0) return;
	for (let i = 0; i < entries.length; i++) {
		const [key, val] = entries[i];
		localCache.set(key, val);
	}
}

parentPort.on('message', (msg) => {
	try {
		if (msg.type === 'clear-cache') {
			localCache.clear();
			return;
		}

		if (msg.type === 'compute-nfps') {
			const tasks = msg.tasks || [];
			const results = [];
			for (let i = 0; i < tasks.length; i++) {
				const t = tasks[i];
				let polyA = placement.hydratePolyTree(t.A);
				let polyB = placement.hydratePolyTree(t.B);
				const aRot = t.aRot !== undefined ? placement.normalizeAngle(t.aRot) : 0;
				const bRot = t.bRot !== undefined ? placement.normalizeAngle(t.bRot) : 0;
				if (!t.inner && aRot !== 0) {
					const ra = placement.rotatePolygon(polyA, aRot);
					ra.source = polyA.source;
					ra.id = polyA.id;
					ra.rotation = aRot;
					polyA = ra;
				}
				if (bRot !== 0) {
					const rb = placement.rotatePolygon(polyB, bRot);
					rb.source = polyB.source;
					rb.id = polyB.id;
					rb.rotation = bRot;
					polyB = rb;
				}
				let nfp = null;
				if (t.inner) {
					nfp = placement.computeInnerNfpFlat(polyA, polyB, msg.config);
				} else {
					nfp = placement.computeOuterNfpFlat(polyA, polyB);
				}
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
			const sheets = (msg.sheets || []).map(placement.hydratePolyTree);
			const parts = (msg.parts || []).map(placement.hydratePolyTree);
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
				}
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
