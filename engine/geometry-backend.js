'use strict';

const path = require('path');

let backend;
let isNative = false;

try {
	const nativePath = path
		.join(__dirname, '..', 'native', 'nfp-engine.node')
		.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
	const native = require(nativePath);
	backend = {
		calculateNfp: (aOuter, aHoles, bOuter) => native.calculateNfp(
			aOuter instanceof Float64Array ? aOuter : Float64Array.from(aOuter),
			aHoles.map((h) => (h instanceof Float64Array ? h : Float64Array.from(h))),
			bOuter instanceof Float64Array ? bOuter : Float64Array.from(bOuter)
		),
		booleanUnion: (shapes) => native.booleanUnion(
			shapes.map((s) => s.map((r) => (r instanceof Float64Array ? r : Float64Array.from(r))))
		),
		booleanDifference: (subjectShapes, clipShapes) => native.booleanDifference(
			subjectShapes.map((s) => s.map((r) => (r instanceof Float64Array ? r : Float64Array.from(r)))),
			clipShapes.map((s) => s.map((r) => (r instanceof Float64Array ? r : Float64Array.from(r))))
		),
		convexHull: (points) => native.convexHull(
			points instanceof Float64Array ? points : Float64Array.from(points)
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
	convexHull: backend.convexHull,
	isNative
};
