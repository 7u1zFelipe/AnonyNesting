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
	}

	_spawnWorker() {
		const w = new Worker(WORKER_SCRIPT);
		const slot = {
			worker: w,
			busy: false,
			job: null,
			knownKeys: new Set()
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

	_collectMissingNfps(individuals, sheets) {
		const seen = new Set();
		const tasks = [];

		for (let indIdx = 0; indIdx < individuals.length; indIdx++) {
			const ind = individuals[indIdx];
			const parts = ind.parts;
			// Inner NFPs for every unique (sheet.source, part.source, rot)
			for (let s = 0; s < sheets.length; s++) {
				const sheet = sheets[s];
				for (let i = 0; i < parts.length; i++) {
					const part = parts[i];
					const bRot = placement.normalizeAngle(part.rotation);
					const key = placement.nfpCacheKey(true, sheet.source, part.source, 0, bRot);
					if (!seen.has(key)) {
						seen.add(key);
						if (this.cache.has(key)) {
							this.cache.hits++;
						} else {
							this.cache.misses++;
							tasks.push({
								key,
								inner: true,
								A: sheet,
								B: part,
								aRot: 0,
								bRot
							});
						}
					}
				}
			}
			// Outer NFPs for unique ordered pairs (A, B) present in the individual
			for (let i = 0; i < parts.length; i++) {
				const B = parts[i];
				const bRot = placement.normalizeAngle(B.rotation);
				for (let j = 0; j < i; j++) {
					const A = parts[j];
					const aRot = placement.normalizeAngle(A.rotation);
					const key = placement.nfpCacheKey(false, A.source, B.source, aRot, bRot);
					if (!seen.has(key)) {
						seen.add(key);
						if (this.cache.has(key)) {
							this.cache.hits++;
						} else {
							this.cache.misses++;
							tasks.push({
								key,
								inner: false,
								A,
								B,
								aRot,
								bRot
							});
						}
					}
				}
			}
		}

		return tasks;
	}

	_computeCacheDelta(slot, individuals, sheets) {
		const delta = [];
		const added = new Set();
		const pushKey = (key) => {
			if (added.has(key) || slot.knownKeys.has(key)) return;
			const val = this.cache.get(key);
			if (val !== undefined) {
				added.add(key);
				delta.push([key, val]);
				slot.knownKeys.add(key);
			}
		};

		for (let indIdx = 0; indIdx < individuals.length; indIdx++) {
			const parts = individuals[indIdx].parts;
			for (let i = 0; i < parts.length; i++) {
				const p = parts[i];
				for (let s = 0; s < sheets.length; s++) {
					pushKey(placement.nfpCacheKey(true, sheets[s].source, p.source, 0, p.rotation));
				}
				for (let j = 0; j < i; j++) {
					const a = parts[j];
					pushKey(placement.nfpCacheKey(false, a.source, p.source, a.rotation, p.rotation));
				}
			}
		}
		return delta;
	}

	/**
	 * Evaluates a batch of individuals in parallel across worker_threads.
	 * Phase 1: Parallel NFP precomputation (0.0 .. 0.5)
	 * Phase 2: Parallel placement evaluation (0.5 .. 1.0)
	 */
	async evaluateBatch({ runId, individuals, sheets, config }, { onResult, onProgress, onError } = {}) {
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

		// Normalize into plain JSON-safe wire objects so worker_threads structured clone preserves metadata & children
		const wireSheets = sheets.map((s) => placement.serializePolyTree(s));
		const wireIndividuals = individuals.map((ind) => ({
			index: ind.index,
			parts: ind.parts.map((p) => placement.serializePolyTree(p))
		}));

		// Phase 1: Parallel NFP precomputation
		const tasks = this._collectMissingNfps(wireIndividuals, wireSheets);
		if (tasks.length > 0) {
			const numChunks = Math.min(threads, tasks.length);
			const chunks = Array.from({ length: numChunks }, () => []);
			for (let i = 0; i < tasks.length; i++) {
				chunks[i % numChunks].push(tasks[i]);
			}

			const doneCounts = new Array(numChunks).fill(0);
			const totalTasks = tasks.length;

			const nfpPromises = chunks.map((chunk, chunkIdx) => {
				const slot = this.workers[chunkIdx];
				const jobId = this.nextJobId++;
				return new Promise((resolve, reject) => {
					slot.busy = true;
					slot.job = {
						jobId,
						resolve,
						reject,
						onProgress: (done) => {
							doneCounts[chunkIdx] = done;
							let sum = 0;
							for (let k = 0; k < doneCounts.length; k++) sum += doneCounts[k];
							this._emitProgress(onProgress, activeRunId, 0.5 * (sum / totalTasks), false);
						}
					};
					slot.worker.postMessage({
						type: 'compute-nfps',
						runId: activeRunId,
						jobId,
						tasks: chunk,
						config
					});
				});
			});

			try {
				await Promise.all(nfpPromises);
			} catch (err) {
				if (activeRunId === this.runId && onError) {
					onError(err);
				}
				return;
			}
			if (activeRunId !== this.runId) return;
		}

		this._emitProgress(onProgress, activeRunId, 0.5, true);

		// Phase 2: Parallel placement evaluation
		const queue = wireIndividuals.slice();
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
					const cacheDelta = this._computeCacheDelta(slot, [ind], wireSheets);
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
					slot.worker.postMessage({
						type: 'place',
						runId: activeRunId,
						jobId,
						index: ind.index,
						sheets: wireSheets,
						parts: ind.parts,
						config,
						cacheDelta
					});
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
		for (let i = 0; i < this.workers.length; i++) {
			this.workers[i].knownKeys.clear();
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
