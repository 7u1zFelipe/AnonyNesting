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

function nfpCacheKey(inner, aSource, bSource, aRot, bRot) {
	return (inner ? 'I:' : 'O:') + aSource + ':' + bSource + ':' + rotKey(aRot) + ':' + rotKey(bRot);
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
	const angle = (degrees || 0) * Math.PI / 180;
	const cos = Math.cos(angle);
	const sin = Math.sin(angle);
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
	rotated.rotation = normalizeAngle(degrees);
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

function shiftFlatShape(rings, dx, dy) {
	const out = new Array(rings.length);
	for (let i = 0; i < rings.length; i++) {
		const src = rings[i];
		const dst = new Float64Array(src.length);
		for (let j = 0; j < src.length; j += 2) {
			dst[j] = src[j] + dx;
			dst[j + 1] = src[j + 1] + dy;
		}
		out[i] = dst;
	}
	return out;
}

function flatRingBounds(flat) {
	let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
	for (let i = 0; i < flat.length; i += 2) {
		const x = flat[i];
		const y = flat[i + 1];
		if (x < minX) minX = x;
		if (x > maxX) maxX = x;
		if (y < minY) minY = y;
		if (y > maxY) maxY = y;
	}
	return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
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
		const bBounds = getBounds(B);
		for (let i = 0; i < A.children.length; i++) {
			const h = A.children[i];
			if (!h || h.length < 3) continue;
			const hBounds = getBounds(h);
			// Skip holes clearly smaller than B (cannot possibly fit B inside)
			if (hBounds.width + 1e-6 >= bBounds.width && hBounds.height + 1e-6 >= bBounds.height) {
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

function polygonAreaPoints(poly) {
	let area = 0;
	const n = poly.length;
	for (let i = 0, j = n - 1; i < n; j = i++) {
		area += (poly[j].x + poly[i].x) * (poly[j].y - poly[i].y);
	}
	return 0.5 * area;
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
 */
function placeParts(sheetsInput, partsInput, config, nfpCache, onProgress) {
	if (!sheetsInput || sheetsInput.length === 0) {
		return { placements: [], fitness: 1e12, area: 0, mergedLength: 0, newNfpEntries: [] };
	}

	const sheets = sheetsInput.map((s) => (Array.isArray(s) ? s : hydratePolyTree(s)));
	const hydratedParts = partsInput.map((p) => (Array.isArray(p) ? p : hydratePolyTree(p)));
	const rotationsCount = Math.max(1, Math.floor(Number(config.rotations) || 4));
	const rotStepDeg = 360 / rotationsCount;
	const mergeLines = !!config.mergeLines;
	const placementType = config.placementType || 'gravity';
	const timeRatio = Number.isFinite(Number(config.timeRatio)) ? Number(config.timeRatio) : 0.5;
	const minLenSq = Math.pow(0.5 * (Number(config.scale) || 72), 2);
	const mergeTol = 0.1 * (Number(config.curveTolerance) || 0.3);

	const newNfpEntries = [];
	const cache = nfpCache || new Map();

	function getCachedOuterNfp(aPart, bPart) {
		const key = nfpCacheKey(false, aPart.source, bPart.source, aPart.rotation, bPart.rotation);
		if (cache.has(key)) return cache.get(key);
		const nfp = computeOuterNfpFlat(aPart, bPart);
		if (nfp) {
			cache.set(key, nfp);
			newNfpEntries.push([key, nfp]);
		}
		return nfp;
	}

	function getCachedInnerNfp(sheet, bPart) {
		const key = nfpCacheKey(true, sheet.source, bPart.source, 0, bPart.rotation);
		if (cache.has(key)) return cache.get(key);
		const nfp = computeInnerNfpFlat(sheet, bPart, config);
		// Cache null/empty only via sentinel? Safer to cache positive hits to avoid large null tables.
		if (nfp && nfp.length > 0) {
			cache.set(key, nfp);
			newNfpEntries.push([key, nfp]);
		}
		return nfp;
	}

	// Keep unrotated base geometry per part so rotation retries never accumulate float drift
	const partEntries = new Array(hydratedParts.length);
	for (let i = 0; i < hydratedParts.length; i++) {
		const src = hydratedParts[i];
		const baseRot = normalizeAngle(src.rotation || 0);
		// Assume src is already in its unrotated canonical frame
		const rotated = rotatePolygon(src, baseRot);
		rotated.source = src.source;
		rotated.id = src.id;
		rotated.rotation = baseRot;
		partEntries[i] = {
			base: src,
			baseRot,
			poly: rotated,
			bounds: getBounds(rotated),
			exactSegs: mergeLines ? extractExactSegments(rotated, 0, 0, minLenSq) : null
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

		const placed = [];
		const placements = [];
		const clipCache = new Map();

		let allMinX = Infinity, allMaxX = -Infinity, allMinY = Infinity, allMaxY = -Infinity;
		let placedHullPts = [];
		const placedExactSegments = [];
		let sheetMinWidth = 0;
		let sheetMinArea = 0;

		for (let i = 0; i < remaining.length; i++) {
			let entry = remaining[i];
			let part = entry.poly;
			let sheetNfp = null;

			// Try up to config.rotations distinct angles (fixes legacy 360/config.rotations bug)
			for (let rStep = 0; rStep < rotationsCount; rStep++) {
				if (rStep > 0) {
					const targetAngle = normalizeAngle(entry.baseRot + rStep * rotStepDeg);
					const rPoly = rotatePolygon(entry.base, targetAngle);
					rPoly.source = entry.base.source;
					rPoly.id = entry.base.id;
					rPoly.rotation = targetAngle;
					entry.poly = rPoly;
					entry.bounds = getBounds(rPoly);
					entry.exactSegs = mergeLines ? extractExactSegments(rPoly, 0, 0, minLenSq) : null;
					part = rPoly;
				}
				sheetNfp = getCachedInnerNfp(sheet, part);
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
								id: part.id,
								rotation: part.rotation,
								source: part.source
							};
						}
					}
				}
				if (!position) continue;
			} else {
				// Build / extend union of placed outer NFPs via clipCache (with fixed index = placed.length!)
				const clipKey = part.source + ':' + rotKey(part.rotation);
				let combinedShapes = [];
				let startIndex = 0;
				const cachedClip = clipCache.get(clipKey);
				if (cachedClip) {
					combinedShapes = cachedClip.shapes.slice();
					startIndex = cachedClip.index;
				}

				let nfpError = false;
				for (let j = startIndex; j < placed.length; j++) {
					const outerNfp = getCachedOuterNfp(placed[j].poly, part);
					if (!outerNfp) {
						nfpError = true;
						break;
					}
					combinedShapes.push(shiftFlatShape(outerNfp, placements[j].x, placements[j].y));
				}

				if (nfpError) continue;

				if (combinedShapes.length > 1 || (!cachedClip && combinedShapes.length === 1)) {
					const unioned = backend.booleanUnion(combinedShapes);
					if (!unioned || unioned.length === 0) continue;
					combinedShapes = unioned;
				}

				clipCache.set(clipKey, {
					shapes: combinedShapes,
					index: placed.length
				});

				// Difference feasible sheet inner NFP minus forbidden union of placed NFPs
				const finalNfp = backend.booleanDifference(sheetNfp, combinedShapes);
				if (!finalNfp || finalNfp.length === 0) {
					// Check degenerate exact-fit point/zero-area inner NFP
					let fallbackPos = null;
					for (let j = 0; j < sheetNfp.length; j++) {
						const outer = sheetNfp[j][0];
						if (outer.length >= 2) {
							const testX = outer[0];
							const testY = outer[1];
							if (!pointStrictlyInShapes(testX, testY, combinedShapes)) {
								fallbackPos = {
									x: testX - part[0].x,
									y: testY - part[0].y,
									id: part.id,
									rotation: part.rotation,
									source: part.source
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
					const pb = entry.bounds;

					for (let j = 0; j < finalNfp.length; j++) {
						const rings = finalNfp[j];
						// Evaluate ALL feasible boundary contours (outer AND interior holes of feasible region!)
						for (let r = 0; r < rings.length; r++) {
							const ring = rings[r];
							for (let k = 0; k < ring.length; k += 2) {
								const sx = ring[k] - part[0].x;
								const sy = ring[k + 1] - part[0].y;

								let area;
								let curWidth = 0;

								if (placementType === 'gravity' || placementType === 'box') {
									const uMinX = allMinX < (pb.x + sx) ? allMinX : (pb.x + sx);
									const uMaxX = allMaxX > (pb.x + pb.width + sx) ? allMaxX : (pb.x + pb.width + sx);
									const uMinY = allMinY < (pb.y + sy) ? allMinY : (pb.y + sy);
									const uMaxY = allMaxY > (pb.y + pb.height + sy) ? allMaxY : (pb.y + pb.height + sy);
									const w = uMaxX - uMinX;
									const h = uMaxY - uMinY;
									curWidth = w;
									area = placementType === 'gravity' ? (w * 2 + h) : (w * h);
								} else {
									// convexhull ("Squeeze"): combine cached placed hull + candidate part vertices, run hull ONCE
									const tmpLen = (placedHullPts.length + part.length) * 2;
									const tmp = new Float64Array(tmpLen);
									let off = 0;
									for (let m = 0; m < placedHullPts.length; m++) {
										tmp[off++] = placedHullPts[m].x;
										tmp[off++] = placedHullPts[m].y;
									}
									for (let m = 0; m < part.length; m++) {
										tmp[off++] = part[m].x + sx;
										tmp[off++] = part[m].y + sy;
									}
									const hullFlat = polygonHullFlat(tmp);
									area = Math.abs(flatPolygonArea(hullFlat));
									const hb = flatRingBounds(hullFlat);
									curWidth = hb.width;
								}

								let merged = null;
								if (mergeLines && entry.exactSegs && entry.exactSegs.length > 0 && placedExactSegments.length > 0) {
									merged = computeMergedLength(placedExactSegments, entry.exactSegs, sx, sy, minLenSq, mergeTol);
									area -= merged.totalLength * timeRatio;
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
										id: part.id,
										source: part.source,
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
			const pb = entry.bounds;
			const pxMin = pb.x + position.x;
			const pxMax = pxMin + pb.width;
			const pyMin = pb.y + position.y;
			const pyMax = pyMin + pb.height;
			if (pxMin < allMinX) allMinX = pxMin;
			if (pxMax > allMaxX) allMaxX = pxMax;
			if (pyMin < allMinY) allMinY = pyMin;
			if (pyMax > allMaxY) allMaxY = pyMax;

			if (placementType === 'convexhull') {
				const tmp = new Float64Array((placedHullPts.length + part.length) * 2);
				let off = 0;
				for (let m = 0; m < placedHullPts.length; m++) {
					tmp[off++] = placedHullPts[m].x;
					tmp[off++] = placedHullPts[m].y;
				}
				for (let m = 0; m < part.length; m++) {
					tmp[off++] = part[m].x + position.x;
					tmp[off++] = part[m].y + position.y;
				}
				const hullFlat = polygonHullFlat(tmp);
				placedHullPts = flatToPoly(hullFlat);
			}

			if (mergeLines && entry.exactSegs && entry.exactSegs.length > 0) {
				for (let m = 0; m < entry.exactSegs.length; m++) {
					const s = entry.exactSegs[m];
					const x1 = s.x1 + position.x;
					const y1 = s.y1 + position.y;
					const x2 = s.x2 + position.x;
					const y2 = s.y2 + position.y;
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
					const hullFlat = polygonHullFlat(polyToFlat(part));
					sheetMinArea = Math.abs(flatPolygonArea(hullFlat));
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
		fitness += 100000000 * (Math.abs(polygonAreaPoints(remaining[i].poly)) / denom);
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
	nfpCacheKey,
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
