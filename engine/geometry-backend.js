'use strict';

const path = require('path');

let backend;
let isNative = false;

function toF64(arr) {
	return arr instanceof Float64Array ? arr : Float64Array.from(arr);
}

function normalizeShapes(shapes) {
	let allTyped = true;
	for (let i = 0; i < shapes.length; i++) {
		const s = shapes[i];
		for (let j = 0; j < s.length; j++) {
			if (!(s[j] instanceof Float64Array)) {
				allTyped = false;
				break;
			}
		}
		if (!allTyped) break;
	}
	if (allTyped) return shapes;
	return shapes.map((s) => s.map(toF64));
}

try {
	const nativePath = path
		.join(__dirname, '..', 'native', 'nfp-engine.node')
		.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
	const native = require(nativePath);
	backend = {
		calculateNfp: (aOuter, aHoles, bOuter) => native.calculateNfp(
			toF64(aOuter),
			aHoles.length === 0 ? aHoles : aHoles.map(toF64),
			toF64(bOuter)
		),
		booleanUnion: (shapes) => native.booleanUnion(normalizeShapes(shapes)),
		booleanDifference: (subjectShapes, clipShapes) => native.booleanDifference(
			normalizeShapes(subjectShapes),
			normalizeShapes(clipShapes)
		),
		combineAndDiff: (sheetNfp, cachedClip, newNfps, newShifts, wantUnion) => native.combineAndDiff(
			normalizeShapes(sheetNfp),
			cachedClip && cachedClip.length > 0 ? normalizeShapes(cachedClip) : [],
			newNfps && newNfps.length > 0 ? normalizeShapes(newNfps) : [],
			toF64(newShifts || []),
			Boolean(wantUnion)
		),
		convexHull: (points) => native.convexHull(toF64(points)),
		evalConvexHullCandidates: (placedHull, partHull, candidates) => native.evalConvexHullCandidates(
			toF64(placedHull),
			toF64(partHull),
			toF64(candidates)
		)
	};
	isNative = true;
} catch (err) {
	if (process.env.DEEPNEST_STRICT_NATIVE === '1') {
		throw err;
	}
	console.warn('[AnonyNesting] Native N-API geometry engine unavailable, using pure-JS fallback:', err.message);
	backend = require('./nfp-fallback.js');
}

module.exports = {
	calculateNfp: backend.calculateNfp,
	booleanUnion: backend.booleanUnion,
	booleanDifference: backend.booleanDifference,
	combineAndDiff: backend.combineAndDiff,
	convexHull: backend.convexHull,
	evalConvexHullCandidates: backend.evalConvexHullCandidates,
	isNative
};
