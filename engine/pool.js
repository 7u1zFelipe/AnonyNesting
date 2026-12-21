'use strict';

const { Worker } = require('worker_threads');
const path = require('path');
const placement = require('./placement.js');

const WORKER_SCRIPT = path
	.join(__dirname, 'worker.js')
	.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);

class LRUCache {
	constructor(maxEntries) {
		this.maxEntries = maxEntries || 30000;
		this.map = new Map();
		this.hits = 0;
		this.misses = 0;
	}

	has(key) {
		return this.map.has(key);
	}

	peek(key) {
		return this.map.get(key);
	}

	get(key) {
		if (!this.map.has(key)) {
			this.misses++;
			return undefined;
		}
		const val = this.map.get(key);
		// Refresh recency
		this.map.delete(key);
		this.map.set(key, val);
		this.hits++;
		return val;
	}

	set(key, val) {
		if (this.map.has(key)) {
			this.map.delete(key);
		} else if (this.map.size >= this.maxEntries) {
			const oldest = this.map.keys().next().value;
			if (oldest !== undefined) this.map.delete(oldest);
		}
		this.map.set(key, val);
	}

	clear() {
		this.map.clear();
		this.hits = 0;
		this.misses = 0;
	}

	get size() {
		return this.map.size;
	}
}

function wireVertCount(wire) {
	if (!wire) return 0;
	const pts = Array.isArray(wire) ? wire : wire.points;
	let count = Array.isArray(pts) ? pts.length : 0;
	if (Array.isArray(wire.children)) {
		for (let i = 0; i < wire.children.length; i++) {
			count += wireVertCount(wire.children[i]);
		}
	}
	return count;
}

function wireHasHoles(wire) {
	return Boolean(wire && Array.isArray(wire.children) && wire.children.length > 0);
}

class NestingPool {
	constructor(options) {
		const opts = options || {};
		this.maxCacheEntries = opts.maxCacheEntries || 30000;
		this.cache = new LRUCache(this.maxCacheEntries);
		this.workers = [];
		this.desiredThreads = Math.max(1, Math.min(8, Math.floor(Number(opts.threads) || 4)));
		this.runId = 0;
		this.nextJobId = 1;
		this.lastProgressEmit = 0;
		this.destroyed = false;
		this._catalogVersion = 0;
		this._catalogSignature = '';
		this._catalogEntries = [];
		this._catalogMeta = new Map();
		if (opts.prewarm === true) {
			this._ensureWorkers(this.desiredThreads);
		}
	}

	prewarm(threads) {
		if (this.destroyed) return;
		this._ensureWorkers(threads !== undefined ? threads : this.desiredThreads);
	}

	_spawnWorker() {
		const w = new Worker(WORKER_SCRIPT);
		const slot = {
			worker: w,
			busy: false,
			job: null,
			knownKeys: new Set(),
			catalogVersion: 0
		};
		w.on('message', (msg) => this._handleMessage(slot, msg));
		w.on('error', (err) => this._handleWorkerError(slot, err));
		w.on('exit', () => this._handleWorkerExit(slot));
		return slot;
	}

	_ensureWorkers(count) {
		if (this.destroyed) return;
		const target = Math.max(1, Math.min(8, Math.floor(Number(count) || 4)));
		this.desiredThreads = target;
		while (this.workers.length < target) {
			this.workers.push(this._spawnWorker());
		}
		// Trim only idle excess workers
		for (let i = this.workers.length - 1; i >= target; i--) {
			if (!this.workers[i].busy) {
				const slot = this.workers.splice(i, 1)[0];
				slot.worker.terminate().catch(() => {});
			}
		}
	}

	_handleMessage(slot, msg) {
		if (!slot.job || msg.jobId !== slot.job.jobId || msg.runId !== this.runId) {
			return;
		}
		const job = slot.job;
		if (msg.type === 'nfp-progress') {
			job.onProgress(msg.done);
		} else if (msg.type === 'nfp-done') {
			slot.busy = false;
			slot.job = null;
			for (let i = 0; i < msg.results.length; i++) {
				const [key, val] = msg.results[i];
				this.cache.set(key, val);
				slot.knownKeys.add(key);
			}
			job.resolve(msg.results);
		} else if (msg.type === 'place-progress') {
			job.onProgress(msg.progress);
		} else if (msg.type === 'place-done') {
			slot.busy = false;
			slot.job = null;
			if (msg.newNfpEntries) {
				for (let i = 0; i < msg.newNfpEntries.length; i++) {
					const [key, val] = msg.newNfpEntries[i];
					this.cache.set(key, val);
					slot.knownKeys.add(key);
				}
			}
			job.resolve(msg.result);
		} else if (msg.type === 'error') {
			slot.busy = false;
			slot.job = null;
			job.reject(new Error(msg.message || 'Erro interno no processo de cálculo.'));
		}
	}

	_handleWorkerError(slot, err) {
		const job = slot.job;
		slot.busy = false;
		slot.job = null;
		const idx = this.workers.indexOf(slot);
		if (idx >= 0) {
			this.workers.splice(idx, 1);
		}
		if (!this.destroyed && this.workers.length < this.desiredThreads) {
			this.workers.push(this._spawnWorker());
		}
		if (job) {
			job.reject(err);
		}
	}

	_handleWorkerExit(slot) {
		if (!slot.job) return;
		const job = slot.job;
		slot.busy = false;
		slot.job = null;
		const idx = this.workers.indexOf(slot);
		if (idx >= 0) {
			this.workers.splice(idx, 1);
		}
		if (!this.destroyed && this.workers.length < this.desiredThreads) {
			this.workers.push(this._spawnWorker());
		}
		job.reject(new Error('O processo de cálculo foi encerrado inesperadamente.'));
	}

	_acquireIdleWorker() {
		for (let i = 0; i < this.workers.length; i++) {
			if (!this.workers[i].busy) return this.workers[i];
		}
		return null;
	}

	_emitProgress(onProgress, runId, value, force) {
		if (!onProgress || runId !== this.runId) return;
		const now = Date.now();
		if (force || now - this.lastProgressEmit >= 45) {
			this.lastProgressEmit = now;
			onProgress({ runId, progress: value });
		}
	}

	_prepareBatchData(catalogInput, sheetsInput, individualsInput) {
		const catalogMap = new Map();
		const addToCatalog = (source, rawPoly) => {
			if (source === undefined || catalogMap.has(source)) return;
			const wire = placement.serializePolyTree(rawPoly, { source, rotation: 0 });
			if (wire) {
				catalogMap.set(source, wire);
			}
		};

		const hasExplicitCatalog = Boolean(catalogInput);
		if (Array.isArray(catalogInput)) {
			for (let i = 0; i < catalogInput.length; i++) {
				const entry = catalogInput[i];
				if (!entry) continue;
				const src = entry.source !== undefined ? entry.source : entry[0];
				const raw = entry.poly !== undefined ? entry.poly : entry[1];
				if (src !== undefined && raw) {
					catalogMap.set(src, placement.serializePolyTree(raw, { source: src, rotation: 0 }));
				}
			}
		} else if (catalogInput && typeof catalogInput === 'object') {
			const keys = Object.keys(catalogInput);
			for (let i = 0; i < keys.length; i++) {
				const src = Number(keys[i]);
				const key = Number.isNaN(src) ? keys[i] : src;
				catalogMap.set(key, placement.serializePolyTree(catalogInput[keys[i]], { source: key, rotation: 0 }));
			}
		} else if (this._catalogEntries.length > 0) {
			// Reuse cached catalog on subsequent generations when sender omits payload.catalog
			for (let i = 0; i < this._catalogEntries.length; i++) {
				const entry = this._catalogEntries[i];
				catalogMap.set(entry.source, entry.poly);
			}
		}

		const compactSheets = [];
		for (let i = 0; i < sheetsInput.length; i++) {
			const s = sheetsInput[i];
			if (!s) continue;
			if (!Array.isArray(s) && !Array.isArray(s.points) && s.source !== undefined && catalogMap.has(s.source)) {
				compactSheets.push({ id: s.id, source: s.source });
			} else {
				addToCatalog(s.source, s);
				compactSheets.push({ id: s.id, source: s.source });
			}
		}

		const compactIndividuals = [];
		for (let i = 0; i < individualsInput.length; i++) {
			const ind = individualsInput[i];
			const parts = ind.parts || [];
			const compactParts = new Array(parts.length);
			for (let j = 0; j < parts.length; j++) {
				const p = parts[j];
				const rot = placement.normalizeAngle(p.rotation || 0);
				if (!Array.isArray(p) && !Array.isArray(p.points) && p.source !== undefined && catalogMap.has(p.source)) {
					compactParts[j] = { id: p.id, source: p.source, rotation: rot };
				} else {
					addToCatalog(p.source, p);
					compactParts[j] = { id: p.id, source: p.source, rotation: rot };
				}
			}
			compactIndividuals.push({
				index: ind.index,
				parts: compactParts
			});
		}

		// Compute fast structural signature only when explicit catalog or inline polygons may have changed
		if (hasExplicitCatalog || this._catalogVersion === 0 || catalogMap.size !== this._catalogMeta.size) {
			const entries = [];
			const meta = new Map();
			const sigParts = [];
			const sortedKeys = Array.from(catalogMap.keys()).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
			for (let i = 0; i < sortedKeys.length; i++) {
				const src = sortedKeys[i];
				const wire = catalogMap.get(src);
				const vc = wireVertCount(wire);
				const hh = wireHasHoles(wire);
				const p0 = wire.points && wire.points[0] ? wire.points[0] : { x: 0, y: 0 };
				entries.push({ source: src, poly: wire });
				meta.set(src, { verts: vc, hasHoles: hh });
				sigParts.push(src + ':' + vc + ':' + (hh ? 1 : 0) + ':' + p0.x.toFixed(4) + ',' + p0.y.toFixed(4));
			}
			const signature = sigParts.join('|');
			if (signature !== this._catalogSignature || this._catalogVersion === 0) {
				this._catalogVersion++;
				this._catalogSignature = signature;
				this._catalogEntries = entries;
				this._catalogMeta = meta;
			}
		}

		return { compactSheets, compactIndividuals };
	}

	_collectMissingNfps(compactIndividuals, compactSheets) {
		const seen = new Set();
		const tasks = [];
		const metaMap = this._catalogMeta;

		for (let indIdx = 0; indIdx < compactIndividuals.length; indIdx++) {
			const parts = compactIndividuals[indIdx].parts;
			// Inner NFPs for every unique (sheet.source, part.source, bRot)
			for (let s = 0; s < compactSheets.length; s++) {
				const sheet = compactSheets[s];
				const sMeta = metaMap.get(sheet.source) || { verts: 4, hasHoles: false };
				for (let i = 0; i < parts.length; i++) {
					const part = parts[i];
					const bRot = part.rotation;
					const key = placement.nfpCacheKey(true, sheet.source, part.source, 0, bRot);
					if (!seen.has(key)) {
						seen.add(key);
						if (this.cache.has(key)) {
							this.cache.hits++;
						} else {
							this.cache.misses++;
							const bMeta = metaMap.get(part.source) || { verts: 4, hasHoles: false };
							tasks.push({
								key,
								inner: true,
								aSource: sheet.source,
								bSource: part.source,
								aRot: 0,
								bRot,
								weight: sMeta.verts * bMeta.verts + (sMeta.hasHoles ? 500 : 0)
							});
						}
					}
				}
			}
			// Canonical outer NFPs using rotation + reflection symmetry (~5-11x fewer tasks!)
			for (let i = 0; i < parts.length; i++) {
				const B = parts[i];
				const bMeta = metaMap.get(B.source) || { verts: 4, hasHoles: false };
				for (let j = 0; j < i; j++) {
					const A = parts[j];
					const aMeta = metaMap.get(A.source) || { verts: 4, hasHoles: false };
					const spec = placement.canonicalOuterNfpSpec(
						A.source,
						aMeta.hasHoles,
						A.rotation,
						B.source,
						bMeta.hasHoles,
						B.rotation
					);
					const key = spec.canonicalKey;
					if (!seen.has(key)) {
						seen.add(key);
						if (this.cache.has(key)) {
							this.cache.hits++;
						} else {
							this.cache.misses++;
							tasks.push({
								key,
								inner: false,
								aSource: spec.canonASource,
								bSource: spec.canonBSource,
								aRot: 0,
								bRot: spec.canonBRot,
								weight: aMeta.verts * bMeta.verts + ((aMeta.hasHoles || bMeta.hasHoles) ? 500 : 0)
							});
						}
					}
				}
			}
		}

		// Longest-Processing-Time-First ordering for optimal multi-core load balance
		tasks.sort((a, b) => b.weight - a.weight);
		return tasks;
	}

	_computeCacheDelta(slot, compactIndividuals, compactSheets) {
		const delta = [];
		const added = new Set();
		const metaMap = this._catalogMeta;
		const pushKey = (key) => {
			if (added.has(key) || slot.knownKeys.has(key)) return;
			const val = this.cache.peek(key);
			if (val !== undefined) {
				added.add(key);
				delta.push([key, val]);
				slot.knownKeys.add(key);
			}
		};

		for (let indIdx = 0; indIdx < compactIndividuals.length; indIdx++) {
			const parts = compactIndividuals[indIdx].parts;
			for (let i = 0; i < parts.length; i++) {
				const p = parts[i];
				const pMeta = metaMap.get(p.source) || { verts: 4, hasHoles: false };
				for (let s = 0; s < compactSheets.length; s++) {
					pushKey(placement.nfpCacheKey(true, compactSheets[s].source, p.source, 0, p.rotation));
				}
				for (let j = 0; j < i; j++) {
					const a = parts[j];
					const aMeta = metaMap.get(a.source) || { verts: 4, hasHoles: false };
					const spec = placement.canonicalOuterNfpSpec(
						a.source,
						aMeta.hasHoles,
						a.rotation,
						p.source,
						pMeta.hasHoles,
						p.rotation
					);
					pushKey(spec.canonicalKey);
				}
			}
		}
		return delta;
	}

	/**
	 * Evaluates a batch of individuals in parallel across worker_threads.
	 * Accepts either compact `{ catalog, sheets, individuals }` or legacy full-polygon payloads.
	 * Phase 1: Parallel canonical NFP precomputation with dynamic work-stealing (0.0 .. 0.5)
	 * Phase 2: Parallel placement evaluation (0.5 .. 1.0)
	 */
	async evaluateBatch({ runId, catalog, individuals, sheets, config }, { onResult, onProgress, onError } = {}) {
		if (this.destroyed) return;
		if (typeof runId === 'number') {
			this.runId = runId;
		}
		const activeRunId = this.runId;
		const threads = Math.max(1, Math.min(8, Math.floor(Number(config && config.threads) || 4)));
		this._ensureWorkers(threads);

		if (!individuals || individuals.length === 0) {
			this._emitProgress(onProgress, activeRunId, -1, true);
			return;
		}

		const { compactSheets, compactIndividuals } = this._prepareBatchData(catalog, sheets || [], individuals);

		// Phase 1: Parallel canonical NFP precomputation with dynamic micro-batch work-stealing
		const tasks = this._collectMissingNfps(compactIndividuals, compactSheets);
		if (tasks.length > 0) {
			const totalTasks = tasks.length;
			let nextIdx = 0;
			let completedTasks = 0;
			let fatalError = null;
			const activeChunkDone = new Map();

			const emitNfpProgress = () => {
				let sum = completedTasks;
				for (const v of activeChunkDone.values()) sum += v;
				this._emitProgress(onProgress, activeRunId, 0.5 * (sum / totalTasks), false);
			};

			try {
				await new Promise((resolveAll, rejectAll) => {
					let inFlight = 0;

					const dispatch = () => {
						if (fatalError || activeRunId !== this.runId) {
							if (inFlight === 0) {
								if (fatalError) rejectAll(fatalError);
								else resolveAll();
							}
							return;
						}
						while (nextIdx < totalTasks) {
							const slot = this._acquireIdleWorker();
							if (!slot) break;
							const remaining = totalTasks - nextIdx;
							const batchSize = Math.max(1, Math.min(8, Math.ceil(remaining / (threads * 3))));
							const chunk = tasks.slice(nextIdx, nextIdx + batchSize);
							nextIdx += chunk.length;

							const jobId = this.nextJobId++;
							const needCatalog = slot.catalogVersion !== this._catalogVersion;
							if (needCatalog) {
								slot.catalogVersion = this._catalogVersion;
							}
							inFlight++;
							activeChunkDone.set(jobId, 0);
							slot.busy = true;
							slot.job = {
								jobId,
								onProgress: (done) => {
									activeChunkDone.set(jobId, done);
									emitNfpProgress();
								},
								resolve: () => {
									activeChunkDone.delete(jobId);
									completedTasks += chunk.length;
									inFlight--;
									emitNfpProgress();
									if (nextIdx >= totalTasks && inFlight === 0) {
										resolveAll();
									} else {
										dispatch();
									}
								},
								reject: (err) => {
									activeChunkDone.delete(jobId);
									inFlight--;
									if (!fatalError) fatalError = err;
									if (inFlight === 0) {
										rejectAll(fatalError);
									}
								}
							};
							const msg = {
								type: 'compute-nfps',
								runId: activeRunId,
								jobId,
								tasks: chunk,
								config
							};
							if (needCatalog) {
								msg.catalogVersion = this._catalogVersion;
								msg.catalog = this._catalogEntries;
							}
							slot.worker.postMessage(msg);
						}
						if (nextIdx >= totalTasks && inFlight === 0) {
							resolveAll();
						}
					};
					dispatch();
				});
			} catch (err) {
				if (activeRunId === this.runId && onError) {
					onError(err);
				}
				return;
			}

			if (fatalError || activeRunId !== this.runId) return;
		}

		this._emitProgress(onProgress, activeRunId, 0.5, true);

		// Phase 2: Parallel placement evaluation (compact references + canonical cache deltas)
		const queue = compactIndividuals.slice();
		const totalInd = queue.length;
		const activeProgress = new Map();
		let completed = 0;

		const emitPlaceProgress = () => {
			let sum = completed;
			for (const v of activeProgress.values()) sum += v;
			this._emitProgress(onProgress, activeRunId, 0.5 + 0.5 * (sum / totalInd), false);
		};

		await new Promise((resolveAll) => {
			const dispatchNext = () => {
				if (activeRunId !== this.runId) {
					resolveAll();
					return;
				}
				if (completed === totalInd) {
					resolveAll();
					return;
				}
				while (queue.length > 0) {
					const slot = this._acquireIdleWorker();
					if (!slot) break;
					const ind = queue.shift();
					const jobId = this.nextJobId++;
					const needCatalog = slot.catalogVersion !== this._catalogVersion;
					if (needCatalog) {
						slot.catalogVersion = this._catalogVersion;
					}
					const cacheDelta = this._computeCacheDelta(slot, [ind], compactSheets);
					activeProgress.set(ind.index, 0);
					slot.busy = true;
					slot.job = {
						jobId,
						onProgress: (frac) => {
							activeProgress.set(ind.index, frac);
							emitPlaceProgress();
						},
						resolve: (result) => {
							if (activeRunId !== this.runId) {
								resolveAll();
								return;
							}
							activeProgress.delete(ind.index);
							completed++;
							emitPlaceProgress();
							if (onResult) {
								onResult({ runId: activeRunId, ...result });
							}
							dispatchNext();
						},
						reject: (err) => {
							if (activeRunId !== this.runId) {
								resolveAll();
								return;
							}
							activeProgress.delete(ind.index);
							completed++;
							if (onError) onError(err);
							if (onResult) {
								onResult({
									runId: activeRunId,
									index: ind.index,
									placements: [],
									fitness: 1e15,
									area: 0,
									mergedLength: 0
								});
							}
							dispatchNext();
						}
					};
					const msg = {
						type: 'place',
						runId: activeRunId,
						jobId,
						index: ind.index,
						sheets: compactSheets,
						parts: ind.parts,
						config,
						cacheDelta
					};
					if (needCatalog) {
						msg.catalogVersion = this._catalogVersion;
						msg.catalog = this._catalogEntries;
					}
					slot.worker.postMessage(msg);
				}
			};
			dispatchNext();
		});

		if (activeRunId === this.runId) {
			this._emitProgress(onProgress, activeRunId, -1, true);
		}
	}

	async stop() {
		this.runId++;
		const toTerminate = [];
		const kept = [];
		for (let i = 0; i < this.workers.length; i++) {
			const slot = this.workers[i];
			if (slot.busy) {
				slot.job = null;
				slot.busy = false;
				toTerminate.push(slot.worker.terminate().catch(() => {}));
			} else {
				kept.push(slot);
			}
		}
		this.workers = kept;
		if (toTerminate.length > 0) {
			await Promise.all(toTerminate);
		}
		// Respawn replacement idle workers so next start/resume is instantaneous
		if (!this.destroyed) {
			this._ensureWorkers(this.desiredThreads);
		}
	}

	async reset() {
		await this.stop();
		this.cache.clear();
		this._catalogVersion = 0;
		this._catalogSignature = '';
		this._catalogEntries = [];
		this._catalogMeta.clear();
		for (let i = 0; i < this.workers.length; i++) {
			this.workers[i].knownKeys.clear();
			this.workers[i].catalogVersion = 0;
			this.workers[i].worker.postMessage({ type: 'clear-cache' });
		}
	}

	async destroy() {
		this.destroyed = true;
		this.runId++;
		const workers = this.workers;
		this.workers = [];
		await Promise.all(
			workers.map((slot) => {
				slot.job = null;
				slot.busy = false;
				return slot.worker.terminate().catch(() => {});
			})
		);
	}

	getCacheStats() {
		const total = this.cache.hits + this.cache.misses;
		return {
			size: this.cache.size,
			hits: this.cache.hits,
			misses: this.cache.misses,
			hitRate: total > 0 ? this.cache.hits / total : 0
		};
	}
}

module.exports = {
	NestingPool,
	LRUCache
};
