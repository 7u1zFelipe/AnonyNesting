'use strict';

const ClipperLib = require('../main/util/clippernode.js');

const EPS_SQ = 1e-18;
const AREA_EPS = 1e-12;
const CONVEX_EPS = 1e-9;
const DEFAULT_CLIPPER_SCALE = 10000000;

function flatToPoints(flat) {
	const pts = [];
	if (!flat) return pts;
	const n = flat.length >> 1;
	for (let i = 0; i < n; i++) {
		const x = flat[i * 2];
		const y = flat[i * 2 + 1];
		if (Number.isFinite(x) && Number.isFinite(y)) {
			pts.push([x, y]);
		}
	}
	return cleanRing(pts);
}

function pointsToFlat(pts, dx, dy) {
	const ox = dx || 0;
	const oy = dy || 0;
	const out = new Float64Array(pts.length * 2);
	for (let i = 0; i < pts.length; i++) {
		out[i * 2] = pts[i][0] + ox;
		out[i * 2 + 1] = pts[i][1] + oy;
	}
	return out;
}

function cleanRing(pts) {
	if (pts.length < 2) return pts.slice();
	const out = [];
	for (let i = 0; i < pts.length; i++) {
		const p = pts[i];
		if (out.length > 0) {
			const prev = out[out.length - 1];
			const dx = p[0] - prev[0];
			const dy = p[1] - prev[1];
			if (dx * dx + dy * dy <= EPS_SQ) continue;
		}
		out.push(p);
	}
	while (out.length >= 2) {
		const first = out[0];
		const last = out[out.length - 1];
		const dx = first[0] - last[0];
		const dy = first[1] - last[1];
		if (dx * dx + dy * dy <= EPS_SQ) {
			out.pop();
		} else {
			break;
		}
	}
	return out;
}

function signedArea(pts) {
	const n = pts.length;
	if (n < 3) return 0;
	let area = 0;
	for (let i = 0, j = n - 1; i < n; j = i++) {
		area += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
	}
	return 0.5 * area;
}

function ensureCCW(pts) {
	if (signedArea(pts) < 0) pts.reverse();
	return pts;
}

function ensureCW(pts) {
	if (signedArea(pts) > 0) pts.reverse();
	return pts;
}

function cross(o, a, b) {
	return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
}

function crossVec(a, b) {
	return a[0] * b[1] - a[1] * b[0];
}

function isStrictlyConvexCCW(pts) {
	const n = pts.length;
	if (n < 3) return false;
	if (signedArea(pts) <= AREA_EPS) return false;

	let totalAngle = 0;

	for (let i = 0; i < n; i++) {
		const p0 = pts[i];
		const p1 = pts[(i + 1) % n];
		const p2 = pts[(i + 2) % n];
		const e1 = [p1[0] - p0[0], p1[1] - p0[1]];
		const e2 = [p2[0] - p1[0], p2[1] - p1[1]];
		const l1 = Math.hypot(e1[0], e1[1]);
		const l2 = Math.hypot(e2[0], e2[1]);
		if (l1 <= 1e-12 || l2 <= 1e-12) return false;
		const c = crossVec(e1, e2);
		const d = e1[0] * e2[0] + e1[1] * e2[1];
		if (c < -CONVEX_EPS * l1 * l2) return false;
		if (Math.abs(c) <= 1e-12 * l1 * l2 && d < 0) return false;
		totalAngle += Math.atan2(c, d);
	}
	return Math.abs(totalAngle - Math.PI * 2) < 1e-3;
}

function rotateToLowest(pts) {
	let idx = 0;
	for (let i = 1; i < pts.length; i++) {
		if (pts[i][1] < pts[idx][1] || (pts[i][1] === pts[idx][1] && pts[i][0] < pts[idx][0])) {
			idx = i;
		}
	}
	const out = new Array(pts.length);
	for (let i = 0; i < pts.length; i++) {
		out[i] = pts[(idx + i) % pts.length];
	}
	return out;
}

function minkowskiSumConvex(aCCW, bCCW) {
	const a = rotateToLowest(aCCW);
	const b = rotateToLowest(bCCW);
	const na = a.length;
	const nb = b.length;

	let i = 0;
	let j = 0;
	const out = [];

	while (i < na || j < nb) {
		const pa = a[i % na];
		const pb = b[j % nb];
		const pt = [pa[0] + pb[0], pa[1] + pb[1]];

		while (out.length >= 2) {
			const l = out.length;
			const p0 = out[l - 2];
			const p1 = out[l - 1];
			const c = cross(p0, p1, pt);
			const e1x = p1[0] - p0[0];
			const e1y = p1[1] - p0[1];
			const e2x = pt[0] - p1[0];
			const e2y = pt[1] - p1[1];
			const len1 = Math.hypot(e1x, e1y);
			const len2 = Math.hypot(e2x, e2y);
			if (Math.abs(c) <= 1e-11 * len1 * Math.max(len2, 1) && (e1x * e2x + e1y * e2y) >= 0) {
				out.pop();
			} else {
				break;
			}
		}
		out.push(pt);

		if (i === na) {
			j++;
		} else if (j === nb) {
			i++;
		} else {
			const aNext = a[(i + 1) % na];
			const bNext = b[(j + 1) % nb];
			const ea = [aNext[0] - pa[0], aNext[1] - pa[1]];
			const eb = [bNext[0] - pb[0], bNext[1] - pb[1]];
			const la = Math.hypot(ea[0], ea[1]);
			const lb = Math.hypot(eb[0], eb[1]);
			const c = crossVec(ea, eb);
			const tol = 1e-11 * Math.max(la * lb, 1e-18);
			if (c > tol) i++;
			else if (c < -tol) j++;
			else if (ea[0] * eb[0] + ea[1] * eb[1] >= 0) { i++; j++; }
			else i++;
		}
	}

	const cleaned = cleanRing(out);
	while (cleaned.length >= 3) {
		const l = cleaned.length;
		const prev = cleaned[l - 1];
		const curr = cleaned[0];
		const next = cleaned[1];
		const c = cross(prev, curr, next);
		const e1x = curr[0] - prev[0];
		const e1y = curr[1] - prev[1];
		const e2x = next[0] - curr[0];
		const e2y = next[1] - curr[1];
		const len1 = Math.hypot(e1x, e1y);
		const len2 = Math.hypot(e2x, e2y);
		if (Math.abs(c) <= 1e-11 * len1 * Math.max(len2, 1) && (e1x * e2x + e1y * e2y) >= 0) {
			cleaned.shift();
		} else {
			break;
		}
	}
	return cleaned;
}

function computeScale(contours) {
	let maxAbs = 1;
	for (let i = 0; i < contours.length; i++) {
		const c = contours[i];
		for (let j = 0; j < c.length; j++) {
			const ax = Math.abs(c[j][0]);
			const ay = Math.abs(c[j][1]);
			if (ax > maxAbs) maxAbs = ax;
			if (ay > maxAbs) maxAbs = ay;
		}
	}
	// Keep scaled integer coordinates safely inside JS safe integer & Clipper int64 range (~1e12)
	const safeMax = 1e12 / maxAbs;
	return Math.min(DEFAULT_CLIPPER_SCALE, safeMax);
}

function toClipperPath(pts, scale) {
	const out = new Array(pts.length);
	for (let i = 0; i < pts.length; i++) {
		out[i] = {
			X: Math.round(pts[i][0] * scale),
			Y: Math.round(pts[i][1] * scale)
		};
	}
	return out;
}

function fromClipperPath(path, scale) {
	const out = new Array(path.length);
	for (let i = 0; i < path.length; i++) {
		out[i] = [path[i].X / scale, path[i].Y / scale];
	}
	return out;
}

function extractShapesFromPolyTree(polyTree, scale, dx, dy) {
	const shapes = [];
	function visit(node) {
		const childs = node.Childs();
		for (let i = 0; i < childs.length; i++) {
			const outerNode = childs[i];
			const outerPts = ensureCCW(fromClipperPath(outerNode.Contour(), scale));
			if (outerPts.length < 3) continue;
			const holes = [];
			const holeNodes = outerNode.Childs();
			for (let j = 0; j < holeNodes.length; j++) {
				const holeNode = holeNodes[j];
				const holePts = ensureCW(fromClipperPath(holeNode.Contour(), scale));
				if (holePts.length >= 3) {
					holes.push(pointsToFlat(holePts, dx, dy));
				}
				// Islands nested inside holes become top-level shapes
				if (holeNode.Childs().length > 0) {
					visit(holeNode);
				}
			}
			shapes.push({
				outer: pointsToFlat(outerPts, dx, dy),
				holes
			});
		}
	}
	visit(polyTree);
	return shapes;
}

function convolveEdgePairs(contours, loopA, loopB) {
	const na = loopA.length;
	const nb = loopB.length;
	if (na < 2 || nb < 2) return;
	for (let i = 0; i < na; i++) {
		const a1 = loopA[i];
		const a2 = loopA[(i + 1) % na];
		const ax = a2[0] - a1[0];
		const ay = a2[1] - a1[1];
		const lenSqA = ax * ax + ay * ay;
		for (let j = 0; j < nb; j++) {
			const b1 = loopB[j];
			const b2 = loopB[(j + 1) % nb];
			const bx = b2[0] - b1[0];
			const by = b2[1] - b1[1];
			const lenSqB = bx * bx + by * by;
			const c = ax * by - ay * bx;
			if (Math.abs(c) <= 1e-12 * Math.max(Math.sqrt(lenSqA * lenSqB), 1e-12)) {
				continue;
			}
			const quad = [
				[a1[0] + b2[0], a1[1] + b2[1]],
				[a1[0] + b1[0], a1[1] + b1[1]],
				[a2[0] + b1[0], a2[1] + b1[1]],
				[a2[0] + b2[0], a2[1] + b2[1]]
			];
			if (signedArea(quad) < 0) quad.reverse();
			contours.push(quad);
		}
	}
}

function calculateNfp(aOuterFlat, aHolesFlat, bOuterFlat) {
	const aRaw = flatToPoints(aOuterFlat);
	const bRaw = flatToPoints(bOuterFlat);
	if (aRaw.length < 3 || bRaw.length < 3) return [];

	const xshift = bOuterFlat[0];
	const yshift = bOuterFlat[1];

	const aCCW = ensureCCW(aRaw);
	const negBRaw = bRaw.map((p) => [-p[0], -p[1]]);
	const negBCCW = ensureCCW(cleanRing(negBRaw));
	if (aCCW.length < 3 || negBCCW.length < 3) return [];

	const holesCW = [];
	if (aHolesFlat && aHolesFlat.length > 0) {
		for (let i = 0; i < aHolesFlat.length; i++) {
			const h = flatToPoints(aHolesFlat[i]);
			if (h.length >= 3 && Math.abs(signedArea(h)) > AREA_EPS) {
				holesCW.push(ensureCW(h));
			}
		}
	}

	if (holesCW.length === 0 && isStrictlyConvexCCW(aCCW) && isStrictlyConvexCCW(negBCCW)) {
		const sum = minkowskiSumConvex(aCCW, negBCCW);
		if (sum.length >= 3) {
			return [{ outer: pointsToFlat(sum, xshift, yshift), holes: [] }];
		}
	}

	const contours = [];
	const b0 = negBCCW[0];
	const a0 = aCCW[0];

	contours.push(aCCW.map((p) => [p[0] + b0[0], p[1] + b0[1]]));
	for (let i = 0; i < holesCW.length; i++) {
		contours.push(holesCW[i].map((p) => [p[0] + b0[0], p[1] + b0[1]]));
	}
	contours.push(negBCCW.map((p) => [p[0] + a0[0], p[1] + a0[1]]));

	convolveEdgePairs(contours, aCCW, negBCCW);
	for (let i = 0; i < holesCW.length; i++) {
		convolveEdgePairs(contours, holesCW[i], negBCCW);
	}

	const scale = computeScale(contours);
	const clipper = new ClipperLib.Clipper();
	for (let i = 0; i < contours.length; i++) {
		const cp = toClipperPath(contours[i], scale);
		// Clipper.Area matches Cartesian CCW > 0 sign convention directly (no reverse needed)
		clipper.AddPath(cp, ClipperLib.PolyType.ptSubject, true);
	}

	const tree = new ClipperLib.PolyTree();
	if (!clipper.Execute(ClipperLib.ClipType.ctUnion, tree, ClipperLib.PolyFillType.pftPositive, ClipperLib.PolyFillType.pftPositive)) {
		return [];
	}

	return extractShapesFromPolyTree(tree, scale, xshift, yshift);
}

function normalizeShapesContours(shapes) {
	const contours = [];
	for (let i = 0; i < shapes.length; i++) {
		const shape = shapes[i];
		if (!shape || shape.length === 0) continue;
		const outer = flatToPoints(shape[0]);
		if (outer.length < 3 || Math.abs(signedArea(outer)) <= AREA_EPS) continue;
		contours.push(ensureCCW(outer));
		for (let j = 1; j < shape.length; j++) {
			const pts = flatToPoints(shape[j]);
			if (pts.length >= 3 && Math.abs(signedArea(pts)) > AREA_EPS) {
				contours.push(ensureCW(pts));
			}
		}
	}
	return contours;
}

function shapesToRings(nfpShapes) {
	const out = new Array(nfpShapes.length);
	for (let i = 0; i < nfpShapes.length; i++) {
		const s = nfpShapes[i];
		const rings = [s.outer];
		for (let j = 0; j < s.holes.length; j++) {
			rings.push(s.holes[j]);
		}
		out[i] = rings;
	}
	return out;
}

function booleanUnion(shapes) {
	const contours = normalizeShapesContours(shapes);
	if (contours.length === 0) return [];
	const scale = computeScale(contours);
	const clipper = new ClipperLib.Clipper();
	for (let i = 0; i < contours.length; i++) {
		const cp = toClipperPath(contours[i], scale);
		clipper.AddPath(cp, ClipperLib.PolyType.ptSubject, true);
	}
	const tree = new ClipperLib.PolyTree();
	if (!clipper.Execute(ClipperLib.ClipType.ctUnion, tree, ClipperLib.PolyFillType.pftPositive, ClipperLib.PolyFillType.pftPositive)) {
		return [];
	}
	return shapesToRings(extractShapesFromPolyTree(tree, scale, 0, 0));
}

function booleanDifference(subjectShapes, clipShapes) {
	const subj = normalizeShapesContours(subjectShapes);
	if (subj.length === 0) return [];
	const clip = normalizeShapesContours(clipShapes);
	if (clip.length === 0) {
		return booleanUnion(subjectShapes);
	}
	const scale = computeScale(subj.concat(clip));
	const clipper = new ClipperLib.Clipper();
	for (let i = 0; i < subj.length; i++) {
		const cp = toClipperPath(subj[i], scale);
		clipper.AddPath(cp, ClipperLib.PolyType.ptSubject, true);
	}
	for (let i = 0; i < clip.length; i++) {
		const cp = toClipperPath(clip[i], scale);
		clipper.AddPath(cp, ClipperLib.PolyType.ptClip, true);
	}
	const tree = new ClipperLib.PolyTree();
	if (!clipper.Execute(ClipperLib.ClipType.ctDifference, tree, ClipperLib.PolyFillType.pftPositive, ClipperLib.PolyFillType.pftPositive)) {
		return [];
	}
	return shapesToRings(extractShapesFromPolyTree(tree, scale, 0, 0));
}

function convexHull(pointsFlat) {
	const n = pointsFlat.length >> 1;
	if (n === 0) return [];
	let pts = [];
	for (let i = 0; i < n; i++) {
		const x = pointsFlat[i * 2];
		const y = pointsFlat[i * 2 + 1];
		if (Number.isFinite(x) && Number.isFinite(y)) {
			pts.push([x, y]);
		}
	}
	pts.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
	const uniq = [];
	for (let i = 0; i < pts.length; i++) {
		if (uniq.length === 0 || Math.abs(pts[i][0] - uniq[uniq.length - 1][0]) > 1e-12 || Math.abs(pts[i][1] - uniq[uniq.length - 1][1]) > 1e-12) {
			uniq.push(pts[i]);
		}
	}
	if (uniq.length <= 2) return pointsToFlat(uniq, 0, 0);

	const lower = [];
	for (let i = 0; i < uniq.length; i++) {
		while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], uniq[i]) <= 0) {
			lower.pop();
		}
		lower.push(uniq[i]);
	}
	const upper = [];
	for (let i = uniq.length - 1; i >= 0; i--) {
		while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], uniq[i]) <= 0) {
			upper.pop();
		}
		upper.push(uniq[i]);
	}
	lower.pop();
	upper.pop();
	const hull = lower.concat(upper);
	return pointsToFlat(hull, 0, 0);
}

function shapesBounds(shapes) {
	let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
	for (let i = 0; i < shapes.length; i++) {
		const s = shapes[i];
		for (let r = 0; r < s.length; r++) {
			const flat = s[r];
			for (let k = 0; k < flat.length; k += 2) {
				const x = flat[k], y = flat[k + 1];
				if (x < minX) minX = x;
				if (x > maxX) maxX = x;
				if (y < minY) minY = y;
				if (y > maxY) maxY = y;
			}
		}
	}
	return Number.isFinite(minX) ? [minX, minY, maxX, maxY] : null;
}

function flatBoundsShifted(flat, dx, dy) {
	if (!flat || flat.length < 6) return null;
	let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
	for (let k = 0; k < flat.length; k += 2) {
		const x = flat[k] + dx;
		const y = flat[k + 1] + dy;
		if (x < minX) minX = x;
		if (x > maxX) maxX = x;
		if (y < minY) minY = y;
		if (y > maxY) maxY = y;
	}
	return Number.isFinite(minX) ? [minX, minY, maxX, maxY] : null;
}

function shiftShapeFlat(shape, dx, dy) {
	const out = new Array(shape.length);
	for (let r = 0; r < shape.length; r++) {
		const src = shape[r];
		const dst = new Float64Array(src.length);
		for (let k = 0; k < src.length; k += 2) {
			dst[k] = src[k] + dx;
			dst[k + 1] = src[k + 1] + dy;
		}
		out[r] = dst;
	}
	return out;
}

function combineAndDiff(sheetNfp, cachedClip, newNfps, newShifts, wantUnion) {
	if (!sheetNfp || sheetNfp.length === 0) {
		return { unioned: wantUnion ? [] : null, diff: [] };
	}
	const sb = shapesBounds(sheetNfp);
	const combined = cachedClip ? cachedClip.slice() : [];
	let addedNew = false;
	const margin = 1e-6;

	for (let i = 0; i < newNfps.length; i++) {
		const shape = newNfps[i];
		if (!shape || shape.length === 0) continue;
		const dx = i * 2 < newShifts.length ? newShifts[i * 2] : 0;
		const dy = i * 2 + 1 < newShifts.length ? newShifts[i * 2 + 1] : 0;
		if (sb) {
			const nb = flatBoundsShifted(shape[0], dx, dy);
			if (nb && (nb[2] < sb[0] - margin || nb[0] > sb[2] + margin || nb[3] < sb[1] - margin || nb[1] > sb[3] + margin)) {
				continue;
			}
		}
		combined.push(shiftShapeFlat(shape, dx, dy));
		addedNew = true;
	}

	if (combined.length === 0) {
		return { unioned: wantUnion ? [] : null, diff: sheetNfp };
	}

	if (wantUnion) {
		if (addedNew) {
			const unioned = booleanUnion(combined);
			if (!unioned || unioned.length === 0) {
				return { unioned: [], diff: sheetNfp };
			}
			return { unioned, diff: booleanDifference(sheetNfp, unioned) };
		}
		return { unioned: null, diff: booleanDifference(sheetNfp, combined) };
	}

	return { unioned: null, diff: booleanDifference(sheetNfp, combined) };
}

function evalConvexHullCandidates(placedHullFlat, partHullFlat, candidatesFlat) {
	const numCands = candidatesFlat.length >> 1;
	const out = new Float64Array(numCands * 2);
	const pLen = placedHullFlat.length;
	const bLen = partHullFlat.length;
	const tmp = new Float64Array(pLen + bLen);

	for (let i = 0; i < numCands; i++) {
		const sx = candidatesFlat[i * 2];
		const sy = candidatesFlat[i * 2 + 1];
		tmp.set(placedHullFlat, 0);
		for (let j = 0; j < bLen; j += 2) {
			tmp[pLen + j] = partHullFlat[j] + sx;
			tmp[pLen + j + 1] = partHullFlat[j + 1] + sy;
		}
		const hull = convexHull(tmp);
		let area = 0;
		let minX = Infinity, maxX = -Infinity;
		const hn = hull.length;
		for (let j = 0, k = hn - 2; j < hn; k = j, j += 2) {
			area += hull[k] * hull[j + 1] - hull[j] * hull[k + 1];
			if (hull[j] < minX) minX = hull[j];
			if (hull[j] > maxX) maxX = hull[j];
		}
		out[i * 2] = Math.abs(0.5 * area);
		out[i * 2 + 1] = Number.isFinite(minX) ? (maxX - minX) : 0;
	}
	return out;
}

module.exports = {
	calculateNfp,
	booleanUnion,
	booleanDifference,
	combineAndDiff,
	convexHull,
	evalConvexHullCandidates,
	isNative: false
};
