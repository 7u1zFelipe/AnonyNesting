/*!
 * Deepnest
 * Licensed under GPLv3
 */

(function (root) {
	'use strict';

	root.DeepNest = new DeepNest();

	function DeepNest() {
		var self = this;
		var svg = null;
		var nextPartUid = 1;

		var config = {
			clipperScale: 10000000,
			curveTolerance: 0.3,
			spacing: 0,
			rotations: 4,
			populationSize: 10,
			mutationRate: 10,
			threads: 4,
			placementType: 'gravity',
			mergeLines: true,
			timeRatio: 0.5,
			scale: 72,
			simplify: false,
			endpointTolerance: 0.36
		};

		this.imports = [];
		this.parts = [];
		this.partsTree = [];
		this.working = false;
		this.nests = [];

		var GA = null;
		var preparedParts = null;
		var preparedSheets = null;
		var preparedCatalog = null;
		var catalogSentForRun = false;
		var currentRunId = 0;
		var progressCallback = null;
		var displayCallback = null;
		var ipcSubscribed = false;

		function ensureIpcListeners() {
			if (ipcSubscribed || !root.deepnestApi) return;
			ipcSubscribed = true;

			root.deepnestApi.onNestResponse(function (payload) {
				if (!self.working || !GA || !payload || payload.runId !== currentRunId) {
					return;
				}
				var ind = GA.population[payload.index];
				if (!ind) return;

				ind.processing = false;
				ind.evaluated = true;
				ind.fitness = Number.isFinite(payload.fitness) ? payload.fitness : 1e15;

				// Keep top 10 unique best placements sorted ascending by fitness
				if (payload.placements && payload.placements.length > 0) {
					if (self.nests.length === 0 || self.nests[0].fitness > ind.fitness) {
						self.nests.unshift(payload);
						if (self.nests.length > 10) {
							self.nests.pop();
						}
						if (displayCallback) {
							displayCallback();
						}
					} else if (self.nests.length < 10 && payload.fitness < self.nests[self.nests.length - 1].fitness) {
						self.nests.push(payload);
						self.nests.sort(function (a, b) {
							return a.fitness - b.fitness;
						});
						if (displayCallback) {
							displayCallback();
						}
					}
				} else if (self.nests.length === 0 && displayCallback) {
					displayCallback(payload);
				}

				// Advance immediately to next generation once all individuals have been evaluated
				var allEvaluated = true;
				for (var i = 0; i < GA.population.length; i++) {
					if (!GA.population[i].evaluated || typeof GA.population[i].fitness !== 'number' || !Number.isFinite(GA.population[i].fitness)) {
						allEvaluated = false;
						break;
					}
				}

				if (allEvaluated && self.working) {
					GA.generation();
					dispatchGeneration();
				}
			});

			root.deepnestApi.onNestProgress(function (payload) {
				if (!progressCallback || !payload) return;
				if (payload.progress < 0 || payload.runId === currentRunId) {
					progressCallback(payload.progress);
				}
			});
		}

		this.importsvg = function (filename, dirpath, svgstring, scalingFactor, dxfFlag) {
			svg = SvgParser.load(dirpath, svgstring, config.scale, scalingFactor);
			svg = SvgParser.clean(dxfFlag);

			var parts = this.getParts(svg.children);

			if (filename) {
				this.imports.push({
					filename: filename,
					svg: svg
				});
			}

			for (var i = 0; i < parts.length; i++) {
				this.parts.push(parts[i]);
			}

			return parts;
		};

		this.getHull = function (polygon) {
			var points = new Array(polygon.length);
			for (var i = 0; i < polygon.length; i++) {
				points[i] = [polygon[i].x, polygon[i].y];
			}
			var hullpoints = d3.polygonHull(points);
			if (!hullpoints) return null;

			var hull = new Array(hullpoints.length);
			for (var i = 0; i < hullpoints.length; i++) {
				hull[i] = { x: hullpoints[i][0], y: hullpoints[i][1] };
			}
			return hull;
		};

		// Fast ray-casting point-in-polygon with optional bounding-box pre-check
		this.pointInPolygon = function (point, polygon, bounds) {
			if (!polygon || polygon.length < 3) return false;
			if (bounds) {
				if (point.x < bounds.x || point.x > bounds.x + bounds.width || point.y < bounds.y || point.y > bounds.y + bounds.height) {
					return false;
				}
			}
			var x = point.x;
			var y = point.y;
			var inside = false;
			var n = polygon.length;
			for (var i = 0, j = n - 1; i < n; j = i++) {
				var xi = polygon[i].x;
				var yi = polygon[i].y;
				var xj = polygon[j].x;
				var yj = polygon[j].y;
				if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) {
					inside = !inside;
				}
			}
			return inside;
		};

		// RDP simplification with selective offset reversal and strict containment enforcement
		this.simplifyPolygon = function (polygon, inside) {
			var tolerance = 4 * config.curveTolerance;
			var fixedTolerance = 40 * config.curveTolerance * 40 * config.curveTolerance;
			var i, j;

			if (config.simplify) {
				var hull = this.getHull(polygon);
				return hull || polygon;
			}

			var cleaned = this.cleanPolygon(polygon);
			if (cleaned && cleaned.length > 1) {
				polygon = cleaned;
			} else {
				return polygon;
			}

			var copy = polygon.slice(0);
			copy.push(copy[0]);

			for (i = 0; i < copy.length - 1; i++) {
				var p1 = copy[i];
				var p2 = copy[i + 1];
				var sqd = (p2.x - p1.x) * (p2.x - p1.x) + (p2.y - p1.y) * (p2.y - p1.y);
				if (sqd > fixedTolerance) {
					p1.marked = true;
					p2.marked = true;
				}
			}

			var simple = root.simplify(copy, tolerance, true);
			simple.pop();

			simple = this.cleanPolygon(simple);
			if (!simple) {
				simple = polygon;
			}

			var offsets = this.polygonOffset(simple, inside ? -tolerance : tolerance);
			var offset = null;
			var offsetArea = 0;
			var holes = [];
			for (i = 0; i < offsets.length; i++) {
				var area = GeometryUtil.polygonArea(offsets[i]);
				if (offset === null || area < offsetArea) {
					offset = offsets[i];
					offsetArea = area;
				}
				if (area > 0) {
					holes.push(offsets[i]);
				}
			}

			for (i = 0; i < simple.length; i++) {
				var seg = [simple[i], simple[i + 1 === simple.length ? 0 : i + 1]];
				var index1 = find(seg[0], polygon);
				var index2 = find(seg[1], polygon);
				if (index1 !== null && index2 !== null && (index1 + 1 === index2 || index2 + 1 === index1 || (index1 === 0 && index2 === polygon.length - 1) || (index2 === 0 && index1 === polygon.length - 1))) {
					seg[0].exact = true;
					seg[1].exact = true;
				}
			}

			if (!offset) {
				return polygon;
			}

			var numshells = 4;
			var shells = [];
			for (j = 1; j < numshells; j++) {
				var delta = j * (tolerance / numshells);
				delta = inside ? -delta : delta;
				var shell = this.polygonOffset(simple, delta);
				if (shell.length > 0) {
					shells[j] = shell[0];
				}
			}

			for (i = 0; i < offset.length; i++) {
				var o = offset[i];
				var target = getTarget(o, simple, 2 * tolerance);
				var test = clonePts(offset);
				test[i] = { x: target.x, y: target.y };

				if (!exterior(test, polygon, inside)) {
					o.x = target.x;
					o.y = target.y;
				} else {
					for (j = 1; j < numshells; j++) {
						if (shells[j]) {
							var sh = shells[j];
							var d = j * (tolerance / numshells);
							target = getTarget(o, sh, 2 * d);
							test = clonePts(offset);
							test[i] = { x: target.x, y: target.y };
							if (!exterior(test, polygon, inside)) {
								o.x = target.x;
								o.y = target.y;
								break;
							}
						}
					}
				}
			}

			// Straighten long axis-aligned lines (fix legacy sqds using p2-p1 instead of s2-s1)
			for (i = 0; i < offset.length; i++) {
				var o1 = offset[i];
				var o2 = offset[i + 1 === offset.length ? 0 : i + 1];
				var sqdo = (o2.x - o1.x) * (o2.x - o1.x) + (o2.y - o1.y) * (o2.y - o1.y);
				if (sqdo < fixedTolerance) continue;

				for (j = 0; j < simple.length; j++) {
					var s1 = simple[j];
					var s2 = simple[j + 1 === simple.length ? 0 : j + 1];
					var sqds = (s2.x - s1.x) * (s2.x - s1.x) + (s2.y - s1.y) * (s2.y - s1.y);
					if (sqds < fixedTolerance) continue;

					if (
						(GeometryUtil.almostEqual(s1.x, s2.x) || GeometryUtil.almostEqual(s1.y, s2.y)) &&
						GeometryUtil.withinDistance(o1, s1, 2 * tolerance) &&
						GeometryUtil.withinDistance(o2, s2, 2 * tolerance) &&
						(!GeometryUtil.withinDistance(o1, s1, config.curveTolerance / 1000) ||
							!GeometryUtil.withinDistance(o2, s2, config.curveTolerance / 1000))
					) {
						o1.x = s1.x;
						o1.y = s1.y;
						o2.x = s2.x;
						o2.y = s2.y;
					}
				}
			}

			// Unconditional containment enforcement:
			//   outer part (!inside): union(offset, polygon) guarantees simplified encloses original
			//   inner hole/sheet (inside): intersection(offset, polygon) guarantees simplified stays inside original
			var Ac = toClipperCoords(offset);
			ClipperLib.JS.ScaleUpPath(Ac, config.clipperScale);
			var Bc = toClipperCoords(polygon);
			ClipperLib.JS.ScaleUpPath(Bc, config.clipperScale);

			var combined = new ClipperLib.Paths();
			var clipper = new ClipperLib.Clipper();
			clipper.AddPath(Ac, ClipperLib.PolyType.ptSubject, true);
			clipper.AddPath(Bc, inside ? ClipperLib.PolyType.ptClip : ClipperLib.PolyType.ptSubject, true);

			var clipOp = inside ? ClipperLib.ClipType.ctIntersection : ClipperLib.ClipType.ctUnion;
			var combinedHoles = [];
			if (clipper.Execute(clipOp, combined, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero) && combined.length > 0) {
				var largestArea = null;
				for (i = 0; i < combined.length; i++) {
					var n = toNestCoords(combined[i], config.clipperScale);
					var rawArea = GeometryUtil.polygonArea(n);
					var sarea = Math.abs(rawArea);
					if (largestArea === null || sarea > largestArea) {
						offset = n;
						largestArea = sarea;
					}
					if (!inside && rawArea > 0 && sarea > config.curveTolerance * config.curveTolerance) {
						combinedHoles.push(n);
					}
				}
			}

			cleaned = this.cleanPolygon(offset);
			if (cleaned && cleaned.length > 1) {
				offset = cleaned;
			}

			// Mark exact segments for common-line merging
			for (i = 0; i < offset.length; i++) {
				var oseg = [offset[i], offset[i + 1 === offset.length ? 0 : i + 1]];
				var oi1 = find(oseg[0], polygon);
				var oi2 = find(oseg[1], polygon);
				if (oi1 !== null && oi2 !== null && (oi1 + 1 === oi2 || oi2 + 1 === oi1 || (oi1 === 0 && oi2 === polygon.length - 1) || (oi2 === 0 && oi1 === polygon.length - 1))) {
					oseg[0].exact = true;
					oseg[1].exact = true;
				}
			}

			if (!inside && combinedHoles.length > 0) {
				offset.children = combinedHoles;
			}

			return offset;

			function getTarget(pt, simp, tol) {
				var inrange = [];
				var tolSq = tol * tol;
				for (var k = 0; k < simp.length; k++) {
					var s = simp[k];
					var dx = pt.x - s.x;
					var dy = pt.y - s.y;
					var d2 = dx * dx + dy * dy;
					if (d2 < tolSq) {
						inrange.push({ point: s, distance: d2 });
					}
				}
				if (inrange.length > 0) {
					var filtered = inrange.filter(function (p) { return p.point.exact; });
					inrange = filtered.length > 0 ? filtered : inrange;
					inrange.sort(function (a, b) { return a.distance - b.distance; });
					return inrange[0].point;
				}
				var mind = null;
				var best = simp[0];
				for (var k = 0; k < simp.length; k++) {
					var s = simp[k];
					var dx = pt.x - s.x;
					var dy = pt.y - s.y;
					var d2 = dx * dx + dy * dy;
					if (mind === null || d2 < mind) {
						best = s;
						mind = d2;
					}
				}
				return best;
			}

			// Fixed operator precedence bug: `!find(v, simple) === null` -> `find(v, simple) === null`
			function exterior(simp, complex, isInside) {
				var b = GeometryUtil.getPolygonBounds(simp);
				for (var k = 0; k < complex.length; k++) {
					var v = complex[k];
					if (!isInside && !self.pointInPolygon(v, simp, b) && find(v, simp) === null) {
						return true;
					}
					if (isInside && self.pointInPolygon(v, simp, b) && find(v, simp) === null) {
						return true;
					}
				}
				return false;
			}

			function toClipperCoords(poly) {
				var arr = new Array(poly.length);
				for (var k = 0; k < poly.length; k++) {
					arr[k] = { X: poly[k].x, Y: poly[k].y };
				}
				return arr;
			}

			function toNestCoords(poly, scale) {
				var arr = new Array(poly.length);
				for (var k = 0; k < poly.length; k++) {
					arr[k] = { x: poly[k].X / scale, y: poly[k].Y / scale };
				}
				return arr;
			}

			function find(v, p) {
				var tol = config.curveTolerance / 1000;
				for (var k = 0; k < p.length; k++) {
					if (GeometryUtil.withinDistance(v, p[k], tol)) {
						return k;
					}
				}
				return null;
			}

			function clonePts(p) {
				var arr = new Array(p.length);
				for (var k = 0; k < p.length; k++) {
					arr[k] = { x: p[k].x, y: p[k].y };
				}
				return arr;
			}
		};

		this.config = function (c) {
			if (!c) return config;

			if (c.curveTolerance && !GeometryUtil.almostEqual(parseFloat(c.curveTolerance), 0)) {
				var ct = parseFloat(c.curveTolerance);
				if (Number.isFinite(ct) && ct > 0) config.curveTolerance = ct;
			}
			if ('spacing' in c) {
				var sp = parseFloat(c.spacing);
				if (Number.isFinite(sp) && sp >= 0) config.spacing = sp;
			}
			if (c.rotations && parseInt(c.rotations, 10) > 0) {
				config.rotations = Math.min(32, parseInt(c.rotations, 10));
			}
			if (c.populationSize && parseInt(c.populationSize, 10) > 2) {
				config.populationSize = parseInt(c.populationSize, 10);
			}
			if (c.mutationRate && parseInt(c.mutationRate, 10) > 0) {
				config.mutationRate = Math.min(50, parseInt(c.mutationRate, 10));
			}
			if (c.threads && parseInt(c.threads, 10) > 0) {
				config.threads = Math.min(8, parseInt(c.threads, 10));
			}
			if (c.placementType) {
				config.placementType = String(c.placementType);
			}
			if (c.mergeLines === true || c.mergeLines === false) {
				config.mergeLines = !!c.mergeLines;
			}
			if (c.simplify === true || c.simplify === false) {
				config.simplify = !!c.simplify;
			}
			var tr = Number(c.timeRatio);
			if (Number.isFinite(tr) && tr >= 0 && tr <= 1) {
				config.timeRatio = tr;
			}
			if (c.scale && parseFloat(c.scale) >= 1) {
				config.scale = parseFloat(c.scale);
			}
			if ('endpointTolerance' in c) {
				var et = parseFloat(c.endpointTolerance);
				if (Number.isFinite(et) && et >= 0) config.endpointTolerance = et;
			}

			SvgParser.config({ tolerance: config.curveTolerance, endpointTolerance: config.endpointTolerance });
			return config;
		};

		this.getParts = function (paths) {
			var i, j;
			var polygons = [];
			var numChildren = paths.length;

			for (i = 0; i < numChildren; i++) {
				if (SvgParser.polygonElements.indexOf(paths[i].tagName) < 0) continue;
				if (!SvgParser.isClosed(paths[i], 2 * config.curveTolerance)) continue;

				var poly = SvgParser.polygonify(paths[i]);
				poly = this.cleanPolygon(poly);

				if (poly && poly.length > 2 && Math.abs(GeometryUtil.polygonArea(poly)) > config.curveTolerance * config.curveTolerance) {
					poly.source = i;
					poly._bounds = GeometryUtil.getPolygonBounds(poly);
					polygons.push(poly);
				}
			}

			toTree(polygons);

			function toTree(list, idstart) {
				var parents = [];
				var id = idstart || 0;

				// Precompute bounding boxes & Clipper polygons once per polygon
				var clipperCache = new Array(list.length);
				var boundsCache = new Array(list.length);
				for (var idx = 0; idx < list.length; idx++) {
					var poly = list[idx];
					boundsCache[idx] = poly._bounds || GeometryUtil.getPolygonBounds(poly);
					var clip = new Array(poly.length);
					for (var m = 0; m < poly.length; m++) {
						clip[m] = { X: poly[m].x, Y: poly[m].y };
					}
					ClipperLib.JS.ScaleUpPath(clip, config.clipperScale);
					clipperCache[idx] = clip;
				}

				for (var a = 0; a < list.length; a++) {
					var p = list[a];
					var pb = boundsCache[a];
					var ischild = false;

					for (var b = 0; b < list.length; b++) {
						if (b === a || p.length < 2) continue;
						var bb = boundsCache[b];
						// O(1) bounding-box pre-rejection before point-in-polygon tests
						if (!bb || !pb || pb.x < bb.x || pb.y < bb.y || pb.x + pb.width > bb.x + bb.width || pb.y + pb.height > bb.y + bb.height) {
							continue;
						}
						var inside = 0;
						var fullinside = Math.min(10, p.length);
						var cp = clipperCache[b];
						for (var k = 0; k < fullinside; k++) {
							var pt = new ClipperLib.IntPoint(config.clipperScale * p[k].x, config.clipperScale * p[k].y);
							if (ClipperLib.Clipper.PointInPolygon(pt, cp) > 0) {
								inside++;
							}
						}
						if (inside > 0.5 * fullinside) {
							if (!list[b].children) list[b].children = [];
							list[b].children.push(p);
							p.parent = list[b];
							ischild = true;
							break;
						}
					}
					if (!ischild) {
						parents.push(p);
					}
				}

				for (var r = list.length - 1; r >= 0; r--) {
					if (parents.indexOf(list[r]) < 0) {
						list.splice(r, 1);
					}
				}

				for (var pi = 0; pi < parents.length; pi++) {
					parents[pi].id = id++;
				}
				for (var pj = 0; pj < parents.length; pj++) {
					if (parents[pj].children) {
						id = toTree(parents[pj].children, id);
					}
				}
				return id;
			}

			var parts = [];
			var svgelements = Array.prototype.slice.call(paths);
			var openelements = svgelements.slice();

			for (i = 0; i < polygons.length; i++) {
				var part = {};
				part.uid = 'p' + (nextPartUid++);
				part.polygontree = polygons[i];
				part.svgelements = [];

				var bounds = polygons[i]._bounds || GeometryUtil.getPolygonBounds(part.polygontree);
				part.bounds = bounds;
				part.area = bounds.width * bounds.height;
				part.quantity = 1;
				part.sheet = false;
				part.selected = false;

				var rootEl = svgelements[part.polygontree.source];
				part.svgelements.push(rootEl);
				var idx = openelements.indexOf(rootEl);
				if (idx > -1) openelements.splice(idx, 1);

				for (j = 0; j < svgelements.length; j++) {
					if (j !== part.polygontree.source && findElementById(j, part.polygontree)) {
						part.svgelements.push(svgelements[j]);
						idx = openelements.indexOf(svgelements[j]);
						if (idx > -1) openelements.splice(idx, 1);
					}
				}

				// Stamp unique part uid for instant O(1) live SVG highlight toggling
				for (j = 0; j < part.svgelements.length; j++) {
					part.svgelements[j].setAttribute('data-part-uid', part.uid);
				}

				parts.push(part);
			}

			function findElementById(id, tree) {
				if (id === tree.source) return true;
				if (tree.children && tree.children.length > 0) {
					for (var k = 0; k < tree.children.length; k++) {
						if (findElementById(id, tree.children[k])) return true;
					}
				}
				return false;
			}

			for (i = 0; i < parts.length; i++) {
				var ptObj = parts[i];
				var pBounds = ptObj.bounds;
				for (j = 0; j < openelements.length; j++) {
					var el = openelements[j];
					if (el.tagName === 'line') {
						var start = { x: Number(el.getAttribute('x1')), y: Number(el.getAttribute('y1')) };
						var end = { x: Number(el.getAttribute('x2')), y: Number(el.getAttribute('y2')) };
						var mid = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
						if (
							this.pointInPolygon(start, ptObj.polygontree, pBounds) ||
							this.pointInPolygon(end, ptObj.polygontree, pBounds) ||
							this.pointInPolygon(mid, ptObj.polygontree, pBounds)
						) {
							el.setAttribute('data-part-uid', ptObj.uid);
							ptObj.svgelements.push(el);
							openelements.splice(j, 1);
							j--;
						}
					} else if (el.tagName === 'image') {
						var ix = Number(el.getAttribute('x')) || 0;
						var iy = Number(el.getAttribute('y')) || 0;
						var iw = Number(el.getAttribute('width')) || 0;
						var ih = Number(el.getAttribute('height')) || 0;
						var imid = { x: ix + iw / 2, y: iy + ih / 2 };
						var transformString = el.getAttribute('transform');
						if (transformString) {
							var tr = SvgParser.transformParse(transformString);
							if (tr) {
								var res = tr.calc(imid.x, imid.y);
								imid.x = res[0];
								imid.y = res[1];
							}
						}
						if (this.pointInPolygon(imid, ptObj.polygontree, pBounds)) {
							el.setAttribute('data-part-uid', ptObj.uid);
							ptObj.svgelements.push(el);
							openelements.splice(j, 1);
							j--;
						}
					} else if (el.tagName === 'path' || el.tagName === 'polyline') {
						var pp;
						if (el.tagName === 'path') {
							pp = SvgParser.polygonifyPath(el);
						} else {
							pp = [];
							for (var k = 0; k < el.points.length; k++) {
								pp.push({ x: el.points[k].x, y: el.points[k].y });
							}
						}
						if (!pp || pp.length < 2) continue;

						var found = false;
						for (var pk = 0; pk < pp.length; pk++) {
							if (this.pointInPolygon(pp[pk], ptObj.polygontree, pBounds)) {
								found = true;
								break;
							}
							var next = pk >= pp.length - 1 ? pp[0] : pp[pk + 1];
							var pmid = { x: (pp[pk].x + next.x) / 2, y: (pp[pk].y + next.y) / 2 };
							if (this.pointInPolygon(pmid, ptObj.polygontree, pBounds)) {
								found = true;
								break;
							}
						}
						if (found) {
							el.setAttribute('data-part-uid', ptObj.uid);
							ptObj.svgelements.push(el);
							openelements.splice(j, 1);
							j--;
						}
					}
				}
			}

			for (j = 0; j < openelements.length; j++) {
				var oel = openelements[j];
				if (oel.tagName === 'line' || oel.tagName === 'polyline' || oel.tagName === 'path') {
					oel.setAttribute('class', 'error');
				}
			}

			return parts;
		};

		this.cloneTree = function (tree) {
			var newtree = new Array(tree.length);
			for (var i = 0; i < tree.length; i++) {
				var t = tree[i];
				newtree[i] = t.exact ? { x: t.x, y: t.y, exact: true } : { x: t.x, y: t.y };
			}
			if (tree.children && tree.children.length > 0) {
				newtree.children = new Array(tree.children.length);
				for (var j = 0; j < tree.children.length; j++) {
					newtree.children[j] = this.cloneTree(tree.children[j]);
				}
			}
			return newtree;
		};

		this.duplicatePart = function (part) {
			if (!part || !part.polygontree) return null;
			var newUid = 'p' + (nextPartUid++);
			var clonedTree = this.cloneTree(part.polygontree);
			var clonedElements = [];
			if (Array.isArray(part.svgelements)) {
				for (var i = 0; i < part.svgelements.length; i++) {
					var node = part.svgelements[i].cloneNode(false);
					if (node.classList) node.classList.remove('active');
					node.setAttribute('data-part-uid', newUid);
					clonedElements.push(node);
				}
			}
			var boundsCopy = part.bounds
				? { x: part.bounds.x, y: part.bounds.y, width: part.bounds.width, height: part.bounds.height }
				: GeometryUtil.getPolygonBounds(clonedTree);
			return {
				uid: newUid,
				polygontree: clonedTree,
				svgelements: clonedElements,
				bounds: boundsCopy,
				area: part.area !== undefined ? part.area : (boundsCopy.width * boundsCopy.height),
				quantity: Math.max(1, Math.floor(Number(part.quantity) || 1)),
				sheet: !!part.sheet,
				selected: false,
				_thumbSvg: null
			};
		};

		function serializePolyTree(tree, meta) {
			var pts = new Array(tree.length);
			for (var i = 0; i < tree.length; i++) {
				var p = tree[i];
				pts[i] = p.exact ? { x: p.x, y: p.y, exact: true } : { x: p.x, y: p.y };
			}
			var out = { points: pts };
			var id = (meta && meta.id !== undefined) ? meta.id : tree.id;
			var source = (meta && meta.source !== undefined) ? meta.source : tree.source;
			var rotation = (meta && meta.rotation !== undefined) ? meta.rotation : tree.rotation;
			if (id !== undefined) out.id = id;
			if (source !== undefined) out.source = source;
			if (rotation !== undefined) out.rotation = rotation;
			if (tree.children && tree.children.length > 0) {
				out.children = tree.children.map(function (c) {
					return serializePolyTree(c);
				});
			}
			return out;
		}

		function dispatchGeneration() {
			if (!self.working || !GA || !preparedSheets || !root.deepnestApi) return;

			var individuals = [];
			for (var i = 0; i < GA.population.length; i++) {
				var ind = GA.population[i];
				if (ind.evaluated && typeof ind.fitness === 'number' && Number.isFinite(ind.fitness)) {
					continue;
				}
				if (ind.processing) continue;
				ind.processing = true;

				var indParts = new Array(ind.placement.length);
				for (var j = 0; j < ind.placement.length; j++) {
					var srcPoly = ind.placement[j];
					// Compact reference into preparedCatalog (avoids serializing full polygon trees every generation!)
					indParts[j] = {
						id: srcPoly.id,
						source: srcPoly.source,
						rotation: ind.rotation[j]
					};
				}
				individuals.push({
					index: i,
					parts: indParts
				});
			}

			if (individuals.length > 0) {
				var payload = {
					runId: currentRunId,
					sheets: preparedSheets,
					individuals: individuals,
					config: Object.assign({}, config)
				};
				if (!catalogSentForRun && preparedCatalog) {
					payload.catalog = preparedCatalog;
					catalogSentForRun = true;
				}
				root.deepnestApi.nestEvaluateBatch(payload);
			}
		}

		// Offset tree recursively — handles negative offsets and prunes collapsed child holes safely
		function offsetTree(t, offset, offsetFunction, simpleFunction, inside) {
			var simple = simpleFunction ? simpleFunction(t, !!inside) : t;
			var offsetpaths = [simple];

			if (!GeometryUtil.almostEqual(offset, 0)) {
				offsetpaths = offsetFunction(simple, offset);
			}

			if (!offsetpaths || offsetpaths.length === 0) {
				// Collapsed polygon (e.g. negative offset exceeded hole radius or sheet width)
				return false;
			}

			// Pick largest-area path if multiple returned
			var chosen = offsetpaths[0];
			if (offsetpaths.length > 1) {
				var bestArea = Math.abs(GeometryUtil.polygonArea(chosen));
				for (var m = 1; m < offsetpaths.length; m++) {
					var a = Math.abs(GeometryUtil.polygonArea(offsetpaths[m]));
					if (a > bestArea) {
						bestArea = a;
						chosen = offsetpaths[m];
					}
				}
			}

			if (!chosen || chosen.length < 3) {
				return false;
			}

			Array.prototype.splice.apply(t, [0, t.length].concat(chosen));

			if (simple.children && simple.children.length > 0) {
				if (!t.children) t.children = [];
				for (var i = 0; i < simple.children.length; i++) {
					t.children.push(simple.children[i]);
				}
			}

			if (t.children && t.children.length > 0) {
				for (var j = t.children.length - 1; j >= 0; j--) {
					var kept = offsetTree(t.children[j], -offset, offsetFunction, simpleFunction, !inside);
					if (!kept) {
						t.children.splice(j, 1);
					}
				}
			}
			return true;
		}

		this.start = function (p, d, options) {
			ensureIpcListeners();
			progressCallback = p;
			displayCallback = d;

			var isResume = options && options.resume === true && GA !== null && preparedSheets !== null;
			currentRunId++;

			if (!isResume) {
				preparedParts = [];
				for (var i = 0; i < this.parts.length; i++) {
					var qty = Math.max(1, Math.floor(Number(this.parts[i].quantity) || 1));
					this.parts[i].quantity = qty;
					preparedParts.push({
						quantity: qty,
						sheet: !!this.parts[i].sheet,
						polygontree: this.cloneTree(this.parts[i].polygontree)
					});
				}

				var offsetFn = this.polygonOffset.bind(this);
				var simpleFn = this.simplifyPolygon.bind(this);
				for (i = 0; i < preparedParts.length; i++) {
					var ok;
					if (preparedParts[i].sheet) {
						ok = offsetTree(preparedParts[i].polygontree, -0.5 * config.spacing, offsetFn, simpleFn, true);
					} else {
						ok = offsetTree(preparedParts[i].polygontree, 0.5 * config.spacing, offsetFn, simpleFn, false);
					}
					preparedParts[i].collapsed = !ok;
				}

				var adam = [];
				var id = 0;
				for (i = 0; i < preparedParts.length; i++) {
					if (!preparedParts[i].sheet && !preparedParts[i].collapsed) {
						for (var j = 0; j < preparedParts[i].quantity; j++) {
							var poly = this.cloneTree(preparedParts[i].polygontree);
							poly.id = id++;
							poly.source = i;
							adam.push(poly);
						}
					}
				}

				adam.sort(function (a, b) {
					return Math.abs(GeometryUtil.polygonArea(b)) - Math.abs(GeometryUtil.polygonArea(a));
				});

				preparedCatalog = [];
				catalogSentForRun = false;
				for (i = 0; i < preparedParts.length; i++) {
					if (!preparedParts[i].collapsed) {
						preparedCatalog.push({
							source: i,
							poly: serializePolyTree(preparedParts[i].polygontree, { source: i, rotation: 0 })
						});
					}
				}

				preparedSheets = [];
				var sid = 0;
				for (i = 0; i < preparedParts.length; i++) {
					if (preparedParts[i].sheet && !preparedParts[i].collapsed) {
						for (var sj = 0; sj < preparedParts[i].quantity; sj++) {
							preparedSheets.push({
								id: sid++,
								source: i
							});
						}
					}
				}

				GA = new GeneticAlgorithm(adam, config);
			} else {
				catalogSentForRun = false;
				for (var ri = 0; ri < GA.population.length; ri++) {
					GA.population[ri].processing = false;
				}
			}

			this.working = true;
			dispatchGeneration();
		};

		this.polygonOffset = function (polygon, offset) {
			if (!offset || GeometryUtil.almostEqual(offset, 0)) {
				return [polygon];
			}
			var p = this.svgToClipper(polygon);
			var miterLimit = 4;
			var co = new ClipperLib.ClipperOffset(miterLimit, config.curveTolerance * config.clipperScale);
			co.AddPath(p, ClipperLib.JoinType.jtMiter, ClipperLib.EndType.etClosedPolygon);

			var newpaths = new ClipperLib.Paths();
			co.Execute(newpaths, offset * config.clipperScale);

			var result = new Array(newpaths.length);
			for (var i = 0; i < newpaths.length; i++) {
				result[i] = this.clipperToSvg(newpaths[i]);
			}
			return result;
		};

		this.cleanPolygon = function (polygon) {
			var p = this.svgToClipper(polygon);
			var simple = ClipperLib.Clipper.SimplifyPolygon(p, ClipperLib.PolyFillType.pftNonZero);
			if (!simple || simple.length === 0) return null;

			var biggest = simple[0];
			var biggestarea = Math.abs(ClipperLib.Clipper.Area(biggest));
			for (var i = 1; i < simple.length; i++) {
				var area = Math.abs(ClipperLib.Clipper.Area(simple[i]));
				if (area > biggestarea) {
					biggest = simple[i];
					biggestarea = area;
				}
			}

			var clean = ClipperLib.Clipper.CleanPolygon(biggest, 0.01 * config.curveTolerance * config.clipperScale);
			if (!clean || clean.length === 0) return null;

			var cleaned = this.clipperToSvg(clean);
			if (cleaned.length >= 2) {
				var start = cleaned[0];
				var end = cleaned[cleaned.length - 1];
				if (start === end || (GeometryUtil.almostEqual(start.x, end.x) && GeometryUtil.almostEqual(start.y, end.y))) {
					cleaned.pop();
				}
			}
			return cleaned;
		};

		this.svgToClipper = function (polygon, scale) {
			var s = scale || config.clipperScale;
			var clip = new Array(polygon.length);
			for (var i = 0; i < polygon.length; i++) {
				clip[i] = { X: polygon[i].x, Y: polygon[i].y };
			}
			ClipperLib.JS.ScaleUpPath(clip, s);
			return clip;
		};

		this.clipperToSvg = function (polygon) {
			var s = config.clipperScale;
			var normal = new Array(polygon.length);
			for (var i = 0; i < polygon.length; i++) {
				normal[i] = { x: polygon[i].X / s, y: polygon[i].Y / s };
			}
			return normal;
		};

		this.stop = function () {
			this.working = false;
			currentRunId++;
			if (GA && GA.population) {
				for (var i = 0; i < GA.population.length; i++) {
					GA.population[i].processing = false;
				}
			}
			if (root.deepnestApi) {
				return root.deepnestApi.nestStop();
			}
			return Promise.resolve();
		};

		this.reset = function () {
			this.working = false;
			currentRunId++;
			GA = null;
			preparedParts = null;
			preparedSheets = null;
			preparedCatalog = null;
			catalogSentForRun = false;
			this.nests.length = 0;
			progressCallback = null;
			displayCallback = null;
			if (root.deepnestApi) {
				return root.deepnestApi.nestReset();
			}
			return Promise.resolve();
		};
	}

	function GeneticAlgorithm(adam, config) {
		this.config = config || { populationSize: 10, mutationRate: 10, rotations: 4 };
		var rotStep = 360 / this.config.rotations;
		var angles = new Array(adam.length);
		for (var i = 0; i < adam.length; i++) {
			angles[i] = Math.floor(Math.random() * this.config.rotations) * rotStep;
		}
		this.population = [{ placement: adam, rotation: angles, fitness: null, evaluated: false, processing: false }];
		while (this.population.length < this.config.populationSize) {
			this.population.push(this.mutate(this.population[0]));
		}
	}

	GeneticAlgorithm.prototype.mutate = function (individual) {
		var clone = {
			placement: individual.placement.slice(0),
			rotation: individual.rotation.slice(0),
			fitness: null,
			evaluated: false,
			processing: false
		};
		var rate = 0.01 * this.config.mutationRate;
		var rotStep = 360 / this.config.rotations;
		for (var i = 0; i < clone.placement.length; i++) {
			if (Math.random() < rate && i + 1 < clone.placement.length) {
				var temp = clone.placement[i];
				clone.placement[i] = clone.placement[i + 1];
				clone.placement[i + 1] = temp;
			}
			if (Math.random() < rate) {
				clone.rotation[i] = Math.floor(Math.random() * this.config.rotations) * rotStep;
			}
		}
		return clone;
	};

	// O(N) single-point order crossover using Set
	GeneticAlgorithm.prototype.mate = function (male, female) {
		var len = male.placement.length;
		if (len <= 1) {
			return [
				{ placement: male.placement.slice(0), rotation: male.rotation.slice(0), fitness: null, evaluated: false, processing: false },
				{ placement: female.placement.slice(0), rotation: female.rotation.slice(0), fitness: null, evaluated: false, processing: false }
			];
		}

		var cutpoint = Math.round(Math.min(Math.max(Math.random(), 0.1), 0.9) * (len - 1));

		var gene1 = male.placement.slice(0, cutpoint);
		var rot1 = male.rotation.slice(0, cutpoint);
		var set1 = new Set();
		for (var i = 0; i < gene1.length; i++) set1.add(gene1[i].id);

		var gene2 = female.placement.slice(0, cutpoint);
		var rot2 = female.rotation.slice(0, cutpoint);
		var set2 = new Set();
		for (var j = 0; j < gene2.length; j++) set2.add(gene2[j].id);

		for (i = 0; i < len; i++) {
			var fp = female.placement[i];
			if (!set1.has(fp.id)) {
				set1.add(fp.id);
				gene1.push(fp);
				rot1.push(female.rotation[i]);
			}
			var mp = male.placement[i];
			if (!set2.has(mp.id)) {
				set2.add(mp.id);
				gene2.push(mp);
				rot2.push(male.rotation[i]);
			}
		}

		return [
			{ placement: gene1, rotation: rot1, fitness: null, evaluated: false, processing: false },
			{ placement: gene2, rotation: rot2, fitness: null, evaluated: false, processing: false }
		];
	};

	function genomeSignature(ind) {
		var parts = ind.placement;
		var rots = ind.rotation;
		var sig = new Array(parts.length);
		for (var i = 0; i < parts.length; i++) {
			sig[i] = parts[i].id + '@' + (Math.round((rots[i] || 0) * 100) / 100);
		}
		return sig.join(',');
	}

	GeneticAlgorithm.prototype.generation = function () {
		this.population.sort(function (a, b) {
			return a.fitness - b.fitness;
		});

		// Elitism: preserve fittest individual unchanged
		var elite = this.population[0];
		var newpopulation = [{
			placement: elite.placement.slice(0),
			rotation: elite.rotation.slice(0),
			fitness: elite.fitness,
			evaluated: true,
			processing: false
		}];
		var seenSignatures = new Set();
		seenSignatures.add(genomeSignature(elite));

		var pushUnique = function (ga, candidate) {
			var cur = candidate;
			var sig = genomeSignature(cur);
			for (var tries = 0; tries < 4 && seenSignatures.has(sig); tries++) {
				cur = ga.mutate(cur);
				sig = genomeSignature(cur);
			}
			seenSignatures.add(sig);
			newpopulation.push(cur);
		};

		while (newpopulation.length < this.population.length) {
			var male = this.randomWeightedIndividual();
			var female = this.randomWeightedIndividual(male);
			var children = this.mate(male, female);
			pushUnique(this, this.mutate(children[0]));
			if (newpopulation.length < this.population.length) {
				pushUnique(this, this.mutate(children[1]));
			}
		}

		this.population = newpopulation;
	};

	GeneticAlgorithm.prototype.randomWeightedIndividual = function (exclude) {
		var pop = this.population.slice(0);
		if (exclude) {
			var exIdx = pop.indexOf(exclude);
			if (exIdx >= 0) pop.splice(exIdx, 1);
		}
		var rand = Math.random();
		var lower = 0;
		var weight = 1 / pop.length;
		var upper = weight;
		for (var i = 0; i < pop.length; i++) {
			if (rand > lower && rand < upper) {
				return pop[i];
			}
			lower = upper;
			upper += 2 * weight * ((pop.length - i) / pop.length);
		}
		return pop[0];
	};
})(this);
