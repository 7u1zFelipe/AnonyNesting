'use strict';

const GeometryUtil = require('../main/util/geometryutil.js');
const backend = require('./geometry-backend.js');

function normalizeAngle(deg) {
	const a = ((Number(deg) || 0) % 360 + 360) % 360;
	return Math.abs(a - 360) < 1e-9 || Math.abs(a) < 1e-9 ? 0 : a;
}

function rotKey(deg) {
	return Math.round(normalizeAngle(deg) * 1000) % 360000;
}

function exactCosSin(deg) {
	const a = normalizeAngle(deg);
	if (a === 0) return [1, 0];
	if (Math.abs(a - 90) < 1e-9) return [0, 1];
	if (Math.abs(a - 180) < 1e-9) return [-1, 0];
	if (Math.abs(a - 270) < 1e-9) return [0, -1];
	const rad = a * Math.PI / 180;
	return [Math.cos(rad), Math.sin(rad)];
}

function nfpCacheKey(inner, aSource, bSource, aRot, bRot) {
	return (inner ? 'I:' : 'O:') + aSource + ':' + bSource + ':' + rotKey(aRot) + ':' + rotKey(bRot);
}

/**
 * Maps any outer NFP(A@aRot, B@bRot) onto a canonical unrotated-A key:
 *  - Rotation equivalence: NFP(A@aRot, B@bRot) = R(aRot) * NFP(A@0, B@(bRot - aRot))
 *  - Reflection equivalence (when neither A nor B has holes and aSource > bSource):
 *      NFP(A@aRot, B@bRot) = (A@aRot[0] + B@bRot[0]) - R(bRot) * NFP(B@0, A@(aRot - bRot))
 */
function canonicalOuterNfpSpec(aSource, aHasHoles, aRot, bSource, bHasHoles, bRot) {
	const ar = normalizeAngle(aRot);
	const br = normalizeAngle(bRot);
	const relRot = normalizeAngle(br - ar);
	if (!aHasHoles && !bHasHoles && aSource > bSource) {
		const negRel = normalizeAngle(-relRot);
		return {
			canonicalKey: nfpCacheKey(false, bSource, aSource, 0, negRel),
			canonASource: bSource,
			canonBSource: aSource,
			canonBRot: negRel,
			transform: 'reflect',
			angle: br
		};
	}
	return {
		canonicalKey: nfpCacheKey(false, aSource, bSource, 0, relRot),
		canonASource: aSource,
		canonBSource: bSource,
		canonBRot: relRot,
		transform: ar === 0 ? 'identity' : 'rotate',
		angle: ar
	};
}

function rotateFlatShape(rings, degrees) {
	const a = normalizeAngle(degrees);
	if (a === 0) return rings;
	const [cos, sin] = exactCosSin(a);
	const out = new Array(rings.length);
	for (let i = 0; i < rings.length; i++) {
		const src = rings[i];
		const dst = new Float64Array(src.length);
		for (let j = 0; j < src.length; j += 2) {
			const x = src[j];
			const y = src[j + 1];
			dst[j] = x * cos - y * sin;
			dst[j + 1] = x * sin + y * cos;
		}
		out[i] = dst;
	}
	return out;
}

function reflectRotateFlatShape(canonRings, bRot, ax0, ay0, bx0, by0) {
	const [cos, sin] = exactCosSin(bRot);
	const ox = ax0 + bx0;
	const oy = ay0 + by0;
	const out = new Array(canonRings.length);
	for (let i = 0; i < canonRings.length; i++) {
		const src = canonRings[i];
		const dst = new Float64Array(src.length);
		for (let j = 0; j < src.length; j += 2) {
			const qx = src[j];
			const qy = src[j + 1];
			const rx = qx * cos - qy * sin;
			const ry = qx * sin + qy * cos;
			dst[j] = ox - rx;
			dst[j + 1] = oy - ry;
		}
		out[i] = dst;
	}
	return out;
}

function serializePolyTree(tree, meta) {
	if (!tree) return null;
	const isArray = Array.isArray(tree);
	const rawPoints = isArray ? tree : (Array.isArray(tree.points) ? tree.points : []);
	const points = new Array(rawPoints.length);
	for (let i = 0; i < rawPoints.length; i++) {
		const p = rawPoints[i];
		points[i] = p.exact ? { x: p.x, y: p.y, exact: true } : { x: p.x, y: p.y };
	}
	const out = { points };
	const id = (meta && meta.id !== undefined) ? meta.id : tree.id;
	const source = (meta && meta.source !== undefined) ? meta.source : tree.source;
	const rotation = (meta && meta.rotation !== undefined) ? meta.rotation : tree.rotation;
	if (id !== undefined) out.id = id;
	if (source !== undefined) out.source = source;
	if (rotation !== undefined) out.rotation = rotation;
	if (Array.isArray(tree.children) && tree.children.length > 0) {
		out.children = new Array(tree.children.length);
		for (let i = 0; i < tree.children.length; i++) {
			out.children[i] = serializePolyTree(tree.children[i]);
		}
	}
	return out;
}

function hydratePolyTree(node) {
	if (!node) return null;
	const isArray = Array.isArray(node);
	const rawPoints = isArray ? node : (Array.isArray(node.points) ? node.points : []);
	const poly = new Array(rawPoints.length);
	for (let i = 0; i < rawPoints.length; i++) {
		const p = rawPoints[i];
		poly[i] = p.exact ? { x: p.x, y: p.y, exact: true } : { x: p.x, y: p.y };
	}
	if (node.id !== undefined) poly.id = node.id;
	if (node.source !== undefined) poly.source = node.source;
	if (node.rotation !== undefined) poly.rotation = node.rotation;
	if (Array.isArray(node.children) && node.children.length > 0) {
		poly.children = new Array(node.children.length);
		for (let i = 0; i < node.children.length; i++) {
			poly.children[i] = hydratePolyTree(node.children[i]);
		}
	}
	return poly;
}

function cloneTree(tree) {
	return hydratePolyTree(tree);
}

function rotatePolygon(polygon, degrees) {
	const [cos, sin] = exactCosSin(degrees);
	const normDeg = normalizeAngle(degrees);
	const len = polygon.length;
	const rotated = new Array(len);
	for (let i = 0; i < len; i++) {
		const p = polygon[i];
		const x = p.x;
		const y = p.y;
		rotated[i] = {
			x: x * cos - y * sin,
			y: x * sin + y * cos,
			exact: p.exact
		};
	}
	if (polygon.children && polygon.children.length > 0) {
		rotated.children = new Array(polygon.children.length);
		for (let j = 0; j < polygon.children.length; j++) {
			rotated.children[j] = rotatePolygon(polygon.children[j], degrees);
		}
	}
	rotated.id = polygon.id;
	rotated.source = polygon.source;
	rotated.rotation = normDeg;
	return rotated;
}

function polyToFlat(poly) {
	const len = poly.length;
	const flat = new Float64Array(len * 2);
	for (let i = 0; i < len; i++) {
		flat[i * 2] = poly[i].x;
		flat[i * 2 + 1] = poly[i].y;
	}
	return flat;
}

function flatToPoly(flat) {
	const len = flat.length >> 1;
	const poly = new Array(len);
	for (let i = 0; i < len; i++) {
		poly[i] = { x: flat[i * 2], y: flat[i * 2 + 1] };
	}
	return poly;
}

function nfpShapeToPoly(shape) {
	const outer = flatToPoly(shape.outer);
	if (shape.holes && shape.holes.length > 0) {
		outer.children = shape.holes.map(flatToPoly);
	}
	return outer;
}

function nfpPolyToShape(poly) {
	const rings = [polyToFlat(poly)];
	if (poly.children && poly.children.length > 0) {
		for (let i = 0; i < poly.children.length; i++) {
			rings.push(polyToFlat(poly.children[i]));
		}
	}
	return rings;
}

function polyToShape(poly, dx, dy) {
	const ox = dx || 0;
	const oy = dy || 0;
	const len = poly.length;
	const outer = new Float64Array(len * 2);
	for (let i = 0; i < len; i++) {
		outer[i * 2] = poly[i].x + ox;
		outer[i * 2 + 1] = poly[i].y + oy;
	}
	const rings = [outer];
	if (poly.children && poly.children.length > 0) {
		for (let i = 0; i < poly.children.length; i++) {
			const c = poly.children[i];
			const clen = c.length;
			const hole = new Float64Array(clen * 2);
			for (let j = 0; j < clen; j++) {
				hole[j * 2] = c[j].x + ox;
				hole[j * 2 + 1] = c[j].y + oy;
			}
			rings.push(hole);
		}
	}
	return rings;
}

function flatPolygonArea(flat) {
	const n = flat.length;
	if (n < 6) return 0;
	let area = 0;
	for (let i = 0, j = n - 2; i < n; j = i, i += 2) {
		area += (flat[j] + flat[i]) * (flat[j + 1] - flat[i + 1]);
	}
	return 0.5 * area;
}

function polygonAreaPoints(poly) {
	let area = 0;
	const n = poly.length;
	for (let i = 0, j = n - 1; i < n; j = i++) {
		area += (poly[j].x + poly[i].x) * (poly[j].y - poly[i].y);
	}
	return 0.5 * area;
}

function getBounds(poly) {
	let minX = poly[0].x, maxX = poly[0].x, minY = poly[0].y, maxY = poly[0].y;
	for (let i = 1; i < poly.length; i++) {
		const x = poly[i].x;
		const y = poly[i].y;
		if (x < minX) minX = x;
		else if (x > maxX) maxX = x;
		if (y < minY) minY = y;
		else if (y > maxY) maxY = y;
	}
	return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

// Compute outer frame enclosing sheet A with margin large enough that concave/C-shaped part B
// can NEVER straddle the frame wall (fixes Deepnest 10%-margin straddle bug).
function getFrame(A, bBounds) {
	const bounds = getBounds(A);
	const padX = Math.max(bounds.width * 0.1, bBounds ? bBounds.width : 0) + 1;
	const padY = Math.max(bounds.height * 0.1, bBounds ? bBounds.height : 0) + 1;
	const frame = [
		{ x: bounds.x - padX, y: bounds.y - padY },
		{ x: bounds.x + bounds.width + padX, y: bounds.y - padY },
		{ x: bounds.x + bounds.width + padX, y: bounds.y + bounds.height + padY },
		{ x: bounds.x - padX, y: bounds.y + bounds.height + padY }
	];
	frame.children = [A];
	frame.source = A.source;
	frame.rotation = 0;
	return frame;
}

/**
 * Computes outer NFP as flat shape array `[outerFlat, hole1Flat, ...]`
 * using the native Rust N-API backend (or parity pure-JS fallback).
 */
function computeOuterNfpFlat(A, B) {
	if (!A || A.length < 3 || !B || B.length < 3) return null;
	const aFlat = polyToFlat(A);
	const bFlat = polyToFlat(B);
	const aHoles = [];
	if (A.children && A.children.length > 0) {
		// Rotation-invariant area filter so canonical rotated NFP reuse stays exact at all angles.
		const bArea = Math.abs(polygonAreaPoints(B));
		for (let i = 0; i < A.children.length; i++) {
			const h = A.children[i];
			if (!h || h.length < 3) continue;
			if (Math.abs(polygonAreaPoints(h)) + 1e-6 >= bArea) {
				aHoles.push(polyToFlat(h));
			}
		}
	}

	const shapes = backend.calculateNfp(aFlat, aHoles, bFlat);
	if (!shapes || shapes.length === 0) return null;

	// Choose the largest-area outer shape (matches Deepnest semantics)
	let best = shapes[0];
	let bestArea = Math.abs(flatPolygonArea(best.outer));
	for (let i = 1; i < shapes.length; i++) {
		const area = Math.abs(flatPolygonArea(shapes[i].outer));
		if (area > bestArea) {
			best = shapes[i];
			bestArea = area;
		}
	}
	if (!best || best.outer.length < 6) return null;

	const rings = [best.outer instanceof Float64Array ? best.outer : Float64Array.from(best.outer)];
	if (best.holes && best.holes.length > 0) {
		for (let i = 0; i < best.holes.length; i++) {
			const h = best.holes[i];
			if (h.length >= 6) {
				rings.push(h instanceof Float64Array ? h : Float64Array.from(h));
			}
		}
	}
	return rings;
}

/**
 * Computes inner NFP as an array of flat shapes: `[ [outerFlat, hole1Flat, ...], ... ]`.
 * Uses exact O(|sheet|+|part|) fast-path for simple rectangular sheets without holes.
 */
function computeInnerNfpFlat(sheet, B, config) {
	if (!sheet || sheet.length < 3 || !B || B.length < 3) return null;
	const tol = Math.max((config && config.curveTolerance ? config.curveTolerance : 0.3) * 0.01, 1e-6);

	// Fast path: axis-aligned rectangular sheet with no holes
	if ((!sheet.children || sheet.children.length === 0) && GeometryUtil.isRectangle(sheet, tol)) {
		const rectNfp = GeometryUtil.noFitPolygonRectangle(sheet, B);
		if (!rectNfp || rectNfp.length === 0) return null;
		return [[polyToFlat(rectNfp[0])]];
	}

	const bBounds = getBounds(B);
	const sBounds = getBounds(sheet);
	if (bBounds.width > sBounds.width + 1e-6 || bBounds.height > sBounds.height + 1e-6) {
		return null;
	}

	const frame = getFrame(sheet, bBounds);
	const frameNfp = computeOuterNfpFlat(frame, B);
	if (!frameNfp || frameNfp.length < 2) {
		return null;
	}

	// Inner NFP contours are the holes inside the frame's outer NFP
	const innerShapes = [];
	for (let i = 1; i < frameNfp.length; i++) {
		if (frameNfp[i].length >= 6) {
			innerShapes.push([frameNfp[i]]);
		}
	}
	if (innerShapes.length === 0) return null;

	// Subtract NFPs of any interior holes of the sheet
	if (sheet.children && sheet.children.length > 0) {
		const holeClipShapes = [];
		for (let i = 0; i < sheet.children.length; i++) {
			const hnfp = computeOuterNfpFlat(sheet.children[i], B);
			if (hnfp && hnfp.length > 0) {
				holeClipShapes.push(hnfp);
			}
		}
		if (holeClipShapes.length > 0) {
			const diff = backend.booleanDifference(innerShapes, holeClipShapes);
			if (!diff || diff.length === 0) return null;
			return diff.map((rings) => rings.map((r) => (r instanceof Float64Array ? r : Float64Array.from(r))));
		}
	}

	return innerShapes;
}

/**
 * Computes pre-indexed exact segments for fast zero-trig laser common-line detection.
 * Includes child holes recursively.
 */
function extractExactSegments(poly, shiftX, shiftY, minLenSq, out) {
	const list = out || [];
	const n = poly.length;
	if (n > 1) {
		for (let i = 0; i < n; i++) {
			const a1 = poly[i];
			const a2 = poly[i + 1 === n ? 0 : i + 1];
			if (!a1.exact || !a2.exact) continue;
			const dx = a2.x - a1.x;
			const dy = a2.y - a1.y;
			const lenSq = dx * dx + dy * dy;
			if (lenSq < minLenSq) continue;
			const len = Math.sqrt(lenSq);
			const x1 = a1.x + shiftX;
			const y1 = a1.y + shiftY;
			const x2 = a2.x + shiftX;
			const y2 = a2.y + shiftY;
			list.push({
				x1,
				y1,
				x2,
				y2,
				ux: dx / len,
				uy: dy / len,
				len,
				minx: x1 < x2 ? x1 : x2,
				maxx: x1 > x2 ? x1 : x2,
				miny: y1 < y2 ? y1 : y2,
				maxy: y1 > y2 ? y1 : y2
			});
		}
	}
	if (poly.children && poly.children.length > 0) {
		for (let i = 0; i < poly.children.length; i++) {
			extractExactSegments(poly.children[i], shiftX, shiftY, minLenSq, list);
		}
	}
	return list;
}

function computeMergedLength(placedSegments, partSegments, shiftX, shiftY, minLenSq, tolerance) {
	let totalLength = 0;
	const segments = [];
	if (placedSegments.length === 0 || partSegments.length === 0) {
		return { totalLength, segments };
	}

	const tol = Math.max(tolerance || 0, 1e-6);

	for (let i = 0; i < partSegments.length; i++) {
		const a = partSegments[i];
		const ax1 = a.x1 + shiftX;
		const ay1 = a.y1 + shiftY;
		const ax2 = a.x2 + shiftX;
		const ay2 = a.y2 + shiftY;
		const aMinX = (ax1 < ax2 ? ax1 : ax2) - tol;
		const aMaxX = (ax1 > ax2 ? ax1 : ax2) + tol;
		const aMinY = (ay1 < ay2 ? ay1 : ay2) - tol;
		const aMaxY = (ay1 > ay2 ? ay1 : ay2) + tol;
		const ux = a.ux;
		const uy = a.uy;
		const aLen = a.len;

		for (let j = 0; j < placedSegments.length; j++) {
			const b = placedSegments[j];
			// Fast AABB rejection
			if (aMinX > b.maxx || aMaxX < b.minx || aMinY > b.maxy || aMaxY < b.miny) {
				continue;
			}
			// Signed perpendicular distance from b endpoints to line containing a
			const d1 = (b.x1 - ax1) * uy - (b.y1 - ay1) * ux;
			if (d1 >= tol || d1 <= -tol) continue;
			const d2 = (b.x2 - ax1) * uy - (b.y2 - ay1) * ux;
			if (d2 >= tol || d2 <= -tol) continue;

			// Scalar projection along unit vector u of segment a
			const t1 = (b.x1 - ax1) * ux + (b.y1 - ay1) * uy;
			const t2 = (b.x2 - ax1) * ux + (b.y2 - ay1) * uy;
			const bMinT = t1 < t2 ? t1 : t2;
			const bMaxT = t1 > t2 ? t1 : t2;

			if (bMaxT <= 0 || bMinT >= aLen) continue;

			const lo = bMinT > 0 ? bMinT : 0;
			const hi = bMaxT < aLen ? bMaxT : aLen;
			const overlapLen = hi - lo;

			// Compare squared overlap against minLenSq (fixes Deepnest min2 shadowing bug)
			if (overlapLen * overlapLen > minLenSq) {
				totalLength += overlapLen;
				segments.push([
					{ x: ax1 + lo * ux, y: ay1 + lo * uy },
					{ x: ax1 + hi * ux, y: ay1 + hi * uy }
				]);
			}
		}
	}

	return { totalLength, segments };
}

function pointInFlatRing(px, py, flat) {
	let inside = false;
	const n = flat.length;
	for (let i = 0, j = n - 2; i < n; j = i, i += 2) {
		const xi = flat[i], yi = flat[i + 1];
		const xj = flat[j], yj = flat[j + 1];
		if (((yi > py) !== (yj > py)) && (px < (xj - xi) * (py - yi) / (yj - yi) + xi)) {
			inside = !inside;
		}
	}
	return inside;
}

function pointStrictlyInShapes(px, py, shapes) {
	for (let i = 0; i < shapes.length; i++) {
		const rings = shapes[i];
		if (!pointInFlatRing(px, py, rings[0])) continue;
		let inHole = false;
		for (let j = 1; j < rings.length; j++) {
			if (pointInFlatRing(px, py, rings[j])) {
				inHole = true;
				break;
			}
		}
		if (!inHole) return true;
	}
	return false;
}

function polygonHullFlat(flat) {
	const hull = backend.convexHull(flat);
	return hull instanceof Float64Array ? hull : Float64Array.from(hull);
}

/**
 * Evaluates a single placement ordering/rotation sequence across sheets.
 *
 * @param {Array} sheetsInput - array of sheet polygons with `.id`, `.source`, optional `.children`
 * @param {Array} partsInput - array of unrotated or pre-rotated part polygons with `.id`, `.source`, `.rotation`, optional `.children`
 * @param {Object} config - nesting configuration
 * @param {Map<string, any>} nfpCache - shared local cache storing flat NFP shapes (may be populated with new entries)
 * @param {Function} [onProgress] - optional callback(fraction 0..1)
 * @param {Object} [options] - optional `{ rotatedCache }` per-worker cache of rotated geometry
 */
function placeParts(sheetsInput, partsInput, config, nfpCache, onProgress, options) {
	if (!sheetsInput || sheetsInput.length === 0) {
		return { placements: [], fitness: 1e12, area: 0, mergedLength: 0, newNfpEntries: [] };
	}

	const sheets = sheetsInput.map((s) => (Array.isArray(s) ? s : hydratePolyTree(s)));
	const hydratedParts = partsInput.map((p) => (Array.isArray(p) ? p : hydratePolyTree(p)));
	const rotationsCount = Math.max(1, Math.floor(Number(config.rotations) || 4));
	const rotStepDeg = 360 / rotationsCount;
	const mergeLines = !!config.mergeLines;
	const placementType = config.placementType || 'gravity';
	const isConvexHull = placementType === 'convexhull';
	const timeRatio = Number.isFinite(Number(config.timeRatio)) ? Number(config.timeRatio) : 0.5;
	const minLenSq = Math.pow(0.5 * (Number(config.scale) || 72), 2);
	const mergeTol = 0.1 * (Number(config.curveTolerance) || 0.3);

	const newNfpEntries = [];
	const cache = nfpCache || new Map();
	const rotatedCache = (options && options.rotatedCache) ? options.rotatedCache : new Map();
	const derivedNfpMap = new Map();

	// Keep canonical unrotated geometry by source (for symmetry canonical NFP misses)
	const baseBySource = new Map();
	function registerBase(src) {
		if (!baseBySource.has(src.source)) {
			const hasHoles = Boolean(src.children && src.children.length > 0);
			baseBySource.set(src.source, {
				poly: src,
				hasHoles
			});
		}
	}

	function getRotatedGeom(basePoly, angleDeg) {
		const norm = normalizeAngle(angleDeg);
		const key = basePoly.source + ':' + rotKey(norm);
		let geom = rotatedCache.get(key);
		if (!geom) {
			const poly = norm === 0
				? (basePoly.rotation === 0 ? basePoly : cloneTree(basePoly))
				: rotatePolygon(basePoly, norm);
			poly.source = basePoly.source;
			poly.rotation = norm;
			geom = {
				poly,
				bounds: getBounds(poly),
				exactSegs: null,
				partHull: null,
				minLenSq: -1
			};
			rotatedCache.set(key, geom);
		}
		if (mergeLines && (geom.exactSegs === null || geom.minLenSq !== minLenSq)) {
			geom.exactSegs = extractExactSegments(geom.poly, 0, 0, minLenSq);
			geom.minLenSq = minLenSq;
		}
		if (isConvexHull && geom.partHull === null) {
			geom.partHull = polygonHullFlat(polyToFlat(geom.poly));
		}
		return geom;
	}

	function getCachedOuterNfp(aEntry, bEntry) {
		const aPoly = aEntry.geom.poly;
		const bPoly = bEntry.geom.poly;
		const aSource = aEntry.source;
		const bSource = bEntry.source;
		const aRot = aPoly.rotation;
		const bRot = bPoly.rotation;

		const exactKey = nfpCacheKey(false, aSource, bSource, aRot, bRot);
		const hit = derivedNfpMap.get(exactKey);
		if (hit !== undefined) return hit;

		const aHasHoles = Boolean(aPoly.children && aPoly.children.length > 0);
		const bHasHoles = Boolean(bPoly.children && bPoly.children.length > 0);
		const spec = canonicalOuterNfpSpec(aSource, aHasHoles, aRot, bSource, bHasHoles, bRot);

		let canonNfp = cache.get(spec.canonicalKey);
		if (!canonNfp) {
			const canonARec = baseBySource.get(spec.canonASource);
			const canonBRec = baseBySource.get(spec.canonBSource);
			if (canonARec && canonBRec) {
				const canonA = canonARec.poly;
				const canonB = getRotatedGeom(canonBRec.poly, spec.canonBRot).poly;
				canonNfp = computeOuterNfpFlat(canonA, canonB);
			} else {
				canonNfp = computeOuterNfpFlat(aPoly, bPoly);
				if (canonNfp) {
					derivedNfpMap.set(exactKey, canonNfp);
					cache.set(exactKey, canonNfp);
					newNfpEntries.push([exactKey, canonNfp]);
					return canonNfp;
				}
			}
			if (canonNfp) {
				cache.set(spec.canonicalKey, canonNfp);
				newNfpEntries.push([spec.canonicalKey, canonNfp]);
			}
		}

		if (!canonNfp) return null;

		let derived;
		if (spec.transform === 'identity') {
			derived = canonNfp;
		} else if (spec.transform === 'rotate') {
			derived = rotateFlatShape(canonNfp, spec.angle);
		} else {
			derived = reflectRotateFlatShape(
				canonNfp,
				spec.angle,
				aPoly[0].x,
				aPoly[0].y,
				bPoly[0].x,
				bPoly[0].y
			);
		}
		derivedNfpMap.set(exactKey, derived);
		return derived;
	}

	function getCachedInnerNfp(sheet, bEntry) {
		const bPoly = bEntry.geom.poly;
		const key = nfpCacheKey(true, sheet.source, bEntry.source, 0, bPoly.rotation);
		if (cache.has(key)) return cache.get(key);
		const nfp = computeInnerNfpFlat(sheet, bPoly, config);
		if (nfp && nfp.length > 0) {
			cache.set(key, nfp);
			newNfpEntries.push([key, nfp]);
		}
		return nfp;
	}

	// Build placement entries referencing cached rotated geometry
	const partEntries = new Array(hydratedParts.length);
	for (let i = 0; i < hydratedParts.length; i++) {
		const src = hydratedParts[i];
		registerBase(src);
		const baseRot = normalizeAngle(src.rotation || 0);
		const geom = getRotatedGeom(src, baseRot);
		partEntries[i] = {
			base: src,
			id: src.id,
			source: src.source,
			baseRot,
			geom
		};
	}

	const totalnum = partEntries.length;
	let remaining = partEntries;
	let totalsheetarea = 0;
	let totalMerged = 0;
	let lastSheetArea = 0;
	const allplacements = [];
	let fitness = 0;
	let placedTotal = 0;

	while (remaining.length > 0 && sheets.length > 0) {
		const sheet = sheets.shift();
		const sheetarea = Math.abs(polygonAreaPoints(sheet));
		totalsheetarea += sheetarea;
		lastSheetArea = sheetarea;
		fitness += sheetarea;

		// Pre-count remaining items per source so we can skip union caching on last copy of a source
		const remainingSourceCounts = new Map();
		for (let i = 0; i < remaining.length; i++) {
			const s = remaining[i].source;
			remainingSourceCounts.set(s, (remainingSourceCounts.get(s) || 0) + 1);
		}

		const placed = [];
		const placements = [];
		const clipCache = new Map();

		let allMinX = Infinity, allMaxX = -Infinity, allMinY = Infinity, allMaxY = -Infinity;
		let placedHullFlat = null;
		const placedExactSegments = [];
		let sheetMinWidth = 0;
		let sheetMinArea = 0;

		for (let i = 0; i < remaining.length; i++) {
			const entry = remaining[i];
			const curLeft = (remainingSourceCounts.get(entry.source) || 1) - 1;
			remainingSourceCounts.set(entry.source, curLeft);

			let part = entry.geom.poly;
			let sheetNfp = null;

			// Try up to config.rotations distinct angles (fixes legacy 360/config.rotations bug)
			for (let rStep = 0; rStep < rotationsCount; rStep++) {
				if (rStep > 0) {
					const targetAngle = normalizeAngle(entry.baseRot + rStep * rotStepDeg);
					entry.geom = getRotatedGeom(entry.base, targetAngle);
					part = entry.geom.poly;
				}
				sheetNfp = getCachedInnerNfp(sheet, entry);
				if (sheetNfp && sheetNfp.length > 0) {
					break;
				}
			}

			if (!sheetNfp || sheetNfp.length === 0) {
				continue;
			}

			let position = null;

			if (placed.length === 0) {
				// First placement on this sheet: top-leftmost feasible position
				for (let j = 0; j < sheetNfp.length; j++) {
					const outer = sheetNfp[j][0];
					for (let k = 0; k < outer.length; k += 2) {
						const px = outer[k] - part[0].x;
						const py = outer[k + 1] - part[0].y;
						if (
							position === null ||
							px < position.x ||
							(GeometryUtil.almostEqual(px, position.x) && py < position.y)
						) {
							position = {
								x: px,
								y: py,
								id: entry.id,
								rotation: part.rotation,
								source: entry.source
							};
						}
					}
				}
				if (!position) continue;
			} else {
				// Build / extend union of placed outer NFPs via fused Rust combineAndDiff (with AABB culling)
				const clipKey = entry.source + ':' + rotKey(part.rotation);
				const cachedClip = clipCache.get(clipKey);
				const startIndex = cachedClip ? cachedClip.index : 0;
				const cachedShapes = cachedClip ? cachedClip.shapes : [];

				const newCount = placed.length - startIndex;
				const newRawNfps = [];
				const newShifts = new Float64Array(newCount * 2);
				let nfpError = false;
				let off = 0;

				for (let j = startIndex; j < placed.length; j++) {
					const outerNfp = getCachedOuterNfp(placed[j], entry);
					if (!outerNfp) {
						nfpError = true;
						break;
					}
					newRawNfps.push(outerNfp);
					newShifts[off++] = placements[j].x;
					newShifts[off++] = placements[j].y;
				}

				if (nfpError) continue;

				const wantUnion = curLeft > 0;
				const combinedRes = backend.combineAndDiff(sheetNfp, cachedShapes, newRawNfps, newShifts, wantUnion);
				if (wantUnion) {
					clipCache.set(clipKey, {
						shapes: combinedRes.unioned !== null && combinedRes.unioned !== undefined ? combinedRes.unioned : cachedShapes,
						index: placed.length
					});
				}

				const finalNfp = combinedRes.diff;
				if (!finalNfp || finalNfp.length === 0) {
					// Check degenerate exact-fit point/zero-area inner NFP
					const forbiddenForCheck = wantUnion
						? (clipCache.get(clipKey).shapes)
						: cachedShapes;
					let fallbackPos = null;
					for (let j = 0; j < sheetNfp.length; j++) {
						const outer = sheetNfp[j][0];
						if (outer.length >= 2) {
							const testX = outer[0];
							const testY = outer[1];
							let insideNew = false;
							if (!wantUnion && newRawNfps.length > 0) {
								for (let m = 0; m < newRawNfps.length; m++) {
									if (pointStrictlyInShapes(testX - newShifts[m * 2], testY - newShifts[m * 2 + 1], [newRawNfps[m]])) {
										insideNew = true;
										break;
									}
								}
							}
							if (!insideNew && !pointStrictlyInShapes(testX, testY, forbiddenForCheck)) {
								fallbackPos = {
									x: testX - part[0].x,
									y: testY - part[0].y,
									id: entry.id,
									rotation: part.rotation,
									source: entry.source
								};
								break;
							}
						}
					}
					if (!fallbackPos) continue;
					position = fallbackPos;
				} else {
					let minarea = null;
					let minwidth = null;
					let minx = null;
					let miny = null;
					const pb = entry.geom.bounds;
					const exactSegs = entry.geom.exactSegs;
					const canMerge = mergeLines && exactSegs && exactSegs.length > 0 && placedExactSegments.length > 0;
					const mMinX = allMinX - mergeTol;
					const mMaxX = allMaxX + mergeTol;
					const mMinY = allMinY - mergeTol;
					const mMaxY = allMaxY + mergeTol;

					if (isConvexHull) {
						// Batch-evaluate ALL candidate positions in a single Rust N-API call!
						let totalVerts = 0;
						for (let j = 0; j < finalNfp.length; j++) {
							const rings = finalNfp[j];
							for (let r = 0; r < rings.length; r++) {
								totalVerts += rings[r].length;
							}
						}
						const candShifts = new Float64Array(totalVerts);
						let cOff = 0;
						const p0x = part[0].x;
						const p0y = part[0].y;
						for (let j = 0; j < finalNfp.length; j++) {
							const rings = finalNfp[j];
							for (let r = 0; r < rings.length; r++) {
								const ring = rings[r];
								for (let k = 0; k < ring.length; k += 2) {
									candShifts[cOff++] = ring[k] - p0x;
									candShifts[cOff++] = ring[k + 1] - p0y;
								}
							}
						}

						const metrics = backend.evalConvexHullCandidates(placedHullFlat, entry.geom.partHull, candShifts);
						const numCands = cOff >> 1;
						for (let c = 0; c < numCands; c++) {
							const sx = candShifts[c * 2];
							const sy = candShifts[c * 2 + 1];
							let area = metrics[c * 2];
							const curWidth = metrics[c * 2 + 1];

							let merged = null;
							if (canMerge) {
								const cMinX = pb.x + sx;
								const cMaxX = cMinX + pb.width;
								const cMinY = pb.y + sy;
								const cMaxY = cMinY + pb.height;
								if (cMaxX >= mMinX && cMinX <= mMaxX && cMaxY >= mMinY && cMinY <= mMaxY) {
									merged = computeMergedLength(placedExactSegments, exactSegs, sx, sy, minLenSq, mergeTol);
									area -= merged.totalLength * timeRatio;
								}
							}

							const isBetter =
								minarea === null ||
								area < minarea ||
								(GeometryUtil.almostEqual(minarea, area) && (minx === null || sx < minx)) ||
								(GeometryUtil.almostEqual(minarea, area) && minx !== null && GeometryUtil.almostEqual(sx, minx) && sy < miny);

							if (isBetter) {
								minarea = area;
								minwidth = curWidth;
								position = {
									x: sx,
									y: sy,
									id: entry.id,
									source: entry.source,
									rotation: part.rotation
								};
								if (minx === null || sx < minx) minx = sx;
								if (miny === null || sy < miny) miny = sy;
								if (merged) {
									position.mergedLength = merged.totalLength;
									position.mergedSegments = merged.segments;
								}
							}
						}
					} else {
						const p0x = part[0].x;
						const p0y = part[0].y;
						const isGravity = placementType === 'gravity';
						for (let j = 0; j < finalNfp.length; j++) {
							const rings = finalNfp[j];
							// Evaluate ALL feasible boundary contours (outer AND interior holes of feasible region!)
							for (let r = 0; r < rings.length; r++) {
								const ring = rings[r];
								for (let k = 0; k < ring.length; k += 2) {
									const sx = ring[k] - p0x;
									const sy = ring[k + 1] - p0y;

									const cMinX = pb.x + sx;
									const cMaxX = cMinX + pb.width;
									const cMinY = pb.y + sy;
									const cMaxY = cMinY + pb.height;

									const uMinX = allMinX < cMinX ? allMinX : cMinX;
									const uMaxX = allMaxX > cMaxX ? allMaxX : cMaxX;
									const uMinY = allMinY < cMinY ? allMinY : cMinY;
									const uMaxY = allMaxY > cMaxY ? allMaxY : cMaxY;
									const w = uMaxX - uMinX;
									const h = uMaxY - uMinY;
									let area = isGravity ? (w * 2 + h) : (w * h);

									let merged = null;
									if (canMerge && cMaxX >= mMinX && cMinX <= mMaxX && cMaxY >= mMinY && cMinY <= mMaxY) {
										merged = computeMergedLength(placedExactSegments, exactSegs, sx, sy, minLenSq, mergeTol);
										area -= merged.totalLength * timeRatio;
									}

									const isBetter =
										minarea === null ||
										area < minarea ||
										(GeometryUtil.almostEqual(minarea, area) && (minx === null || sx < minx)) ||
										(GeometryUtil.almostEqual(minarea, area) && minx !== null && GeometryUtil.almostEqual(sx, minx) && sy < miny);

									if (isBetter) {
										minarea = area;
										minwidth = w;
										position = {
											x: sx,
											y: sy,
											id: entry.id,
											source: entry.source,
											rotation: part.rotation
										};
										if (minx === null || sx < minx) minx = sx;
										if (miny === null || sy < miny) miny = sy;
										if (merged) {
											position.mergedLength = merged.totalLength;
											position.mergedSegments = merged.segments;
										}
									}
								}
							}
						}
					}

					if (position) {
						sheetMinWidth = minwidth || 0;
						sheetMinArea = minarea !== null ? minarea : 0;
					}
				}
			}

			if (!position) continue;

			placed.push(entry);
			placements.push(position);
			placedTotal++;

			if (position.mergedLength) {
				totalMerged += position.mergedLength;
			}

			// Update running sheet bounds / hull / exact-segment index
			const pb = entry.geom.bounds;
			const pxMin = pb.x + position.x;
			const pxMax = pxMin + pb.width;
			const pyMin = pb.y + position.y;
			const pyMax = pyMin + pb.height;
			if (pxMin < allMinX) allMinX = pxMin;
			if (pxMax > allMaxX) allMaxX = pxMax;
			if (pyMin < allMinY) allMinY = pyMin;
			if (pyMax > allMaxY) allMaxY = pyMax;

			if (isConvexHull) {
				const ph = entry.geom.partHull;
				const prevLen = placedHullFlat ? placedHullFlat.length : 0;
				const tmp = new Float64Array(prevLen + ph.length);
				if (prevLen > 0) tmp.set(placedHullFlat, 0);
				const dx = position.x;
				const dy = position.y;
				for (let m = 0; m < ph.length; m += 2) {
					tmp[prevLen + m] = ph[m] + dx;
					tmp[prevLen + m + 1] = ph[m + 1] + dy;
				}
				placedHullFlat = polygonHullFlat(tmp);
			}

			if (mergeLines && entry.geom.exactSegs && entry.geom.exactSegs.length > 0) {
				const ex = entry.geom.exactSegs;
				const dx = position.x;
				const dy = position.y;
				for (let m = 0; m < ex.length; m++) {
					const s = ex[m];
					const x1 = s.x1 + dx;
					const y1 = s.y1 + dy;
					const x2 = s.x2 + dx;
					const y2 = s.y2 + dy;
					placedExactSegments.push({
						x1,
						y1,
						x2,
						y2,
						ux: s.ux,
						uy: s.uy,
						len: s.len,
						minx: x1 < x2 ? x1 : x2,
						maxx: x1 > x2 ? x1 : x2,
						miny: y1 < y2 ? y1 : y2,
						maxy: y1 > y2 ? y1 : y2
					});
				}
			}

			// Fix single-part sheet fitness (previously undefined -> NaN infinite loop!)
			if (placed.length === 1) {
				const w = allMaxX - allMinX;
				const h = allMaxY - allMinY;
				sheetMinWidth = w;
				if (placementType === 'gravity') {
					sheetMinArea = w * 2 + h;
				} else if (placementType === 'box') {
					sheetMinArea = w * h;
				} else {
					sheetMinArea = Math.abs(flatPolygonArea(placedHullFlat));
				}
			}

			if (onProgress && totalnum > 0) {
				onProgress(placedTotal / totalnum);
			}
		}

		// Accumulate finite sheet fitness contribution
		if (sheetarea > 0) {
			fitness += (sheetMinWidth / sheetarea) + sheetMinArea;
		} else {
			fitness += sheetMinArea;
		}

		if (placed.length === 0) {
			break;
		}

		const placedSet = new Set(placed);
		remaining = remaining.filter((item) => !placedSet.has(item));

		allplacements.push({
			sheet: sheet.source,
			sheetid: sheet.id,
			sheetplacements: placements
		});
	}

	// High penalty for any parts that could not be placed on available sheets
	const denom = totalsheetarea > 0 ? totalsheetarea : 1;
	for (let i = 0; i < remaining.length; i++) {
		fitness += 100000000 * (Math.abs(polygonAreaPoints(remaining[i].geom.poly)) / denom);
	}

	if (!Number.isFinite(fitness)) {
		fitness = 1e15;
	}

	return {
		placements: allplacements,
		fitness,
		area: lastSheetArea,
		mergedLength: totalMerged,
		newNfpEntries
	};
}

module.exports = {
	normalizeAngle,
	rotKey,
	exactCosSin,
	nfpCacheKey,
	canonicalOuterNfpSpec,
	rotateFlatShape,
	reflectRotateFlatShape,
	serializePolyTree,
	hydratePolyTree,
	cloneTree,
	rotatePolygon,
	polyToFlat,
	flatToPoly,
	nfpShapeToPoly,
	nfpPolyToShape,
	polyToShape,
	getBounds,
	getFrame,
	computeOuterNfpFlat,
	computeInnerNfpFlat,
	extractExactSegments,
	computeMergedLength,
	placeParts,
	pointStrictlyInShapes,
	flatPolygonArea,
	isNative: backend.isNative
};
