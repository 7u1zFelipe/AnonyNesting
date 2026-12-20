'use strict';

(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		module.exports = factory();
	} else {
		root.ZoomFit = factory();
	}
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
	var DEFAULT_MIN_ZOOM = 0.1;
	var DEFAULT_MAX_ZOOM = 50;
	var MIN_ABS_REAL_ZOOM = 1e-5;
	var MAX_ABS_REAL_ZOOM = 10000;

	function computeSafeRect(viewportWidth, viewportHeight) {
		if (!Number.isFinite(viewportWidth) || !Number.isFinite(viewportHeight)) {
			return null;
		}
		if (viewportWidth <= 0 || viewportHeight <= 0) {
			return null;
		}

		var padX = Math.min(24, Math.floor(viewportWidth * 0.08));
		var padBottom = Math.min(24, Math.floor(viewportHeight * 0.08));
		var padTop = viewportHeight > 180 ? 56 : Math.min(24, Math.floor(viewportHeight * 0.08));

		var availWidth = Math.max(1, viewportWidth - padX * 2);
		var availHeight = Math.max(1, viewportHeight - padTop - padBottom);

		return {
			padX: padX,
			padTop: padTop,
			padBottom: padBottom,
			availWidth: availWidth,
			availHeight: availHeight,
			centerX: padX + availWidth / 2,
			centerY: padTop + availHeight / 2
		};
	}

	function computeCenteredPan(bbox, appliedRealZoom, safe) {
		if (!bbox || !safe || !Number.isFinite(appliedRealZoom) || appliedRealZoom <= 0) {
			return null;
		}
		var bboxCenterX = bbox.x + bbox.width / 2;
		var bboxCenterY = bbox.y + bbox.height / 2;
		var panX = safe.centerX - bboxCenterX * appliedRealZoom;
		var panY = safe.centerY - bboxCenterY * appliedRealZoom;
		if (!Number.isFinite(panX) || !Number.isFinite(panY)) {
			return null;
		}
		return { x: panX, y: panY };
	}

	function computeFitTransform(params) {
		if (!params || typeof params !== 'object') return null;

		var viewportWidth = params.viewportWidth;
		var viewportHeight = params.viewportHeight;
		var bbox = params.bbox;
		var currentRealZoom = params.currentRealZoom;
		var currentRelativeZoom = params.currentRelativeZoom;
		var minZoom = params.minZoom !== undefined ? params.minZoom : DEFAULT_MIN_ZOOM;
		var maxZoom = params.maxZoom !== undefined ? params.maxZoom : DEFAULT_MAX_ZOOM;

		if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return null;
		if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) return null;
		if (!Number.isFinite(currentRealZoom) || currentRealZoom <= 0) return null;
		if (!Number.isFinite(currentRelativeZoom) || currentRelativeZoom <= 0) return null;
		if (!bbox || typeof bbox !== 'object') return null;
		if (!Number.isFinite(bbox.x) || !Number.isFinite(bbox.y)) return null;
		if (!Number.isFinite(bbox.width) || bbox.width < 0) return null;
		if (!Number.isFinite(bbox.height) || bbox.height < 0) return null;

		var safe = computeSafeRect(viewportWidth, viewportHeight);
		if (!safe) return null;

		var originalRealZoom = currentRealZoom / currentRelativeZoom;
		if (!Number.isFinite(originalRealZoom) || originalRealZoom <= 0) return null;

		var rawRealZoom;
		if (bbox.width > 0 && bbox.height > 0) {
			rawRealZoom = Math.min(safe.availWidth / bbox.width, safe.availHeight / bbox.height);
		} else if (bbox.width > 0 && bbox.height === 0) {
			rawRealZoom = safe.availWidth / bbox.width;
		} else if (bbox.height > 0 && bbox.width === 0) {
			rawRealZoom = safe.availHeight / bbox.height;
		} else {
			// Degenerate 0x0 renderable point
			rawRealZoom = currentRealZoom;
		}

		if (!Number.isFinite(rawRealZoom) || rawRealZoom <= 0) return null;

		var targetRealZoom = Math.min(MAX_ABS_REAL_ZOOM, Math.max(MIN_ABS_REAL_ZOOM, rawRealZoom));
		var targetRelativeZoom = targetRealZoom / originalRealZoom;
		if (!Number.isFinite(targetRelativeZoom) || targetRelativeZoom <= 0) return null;

		var baseMin = Number.isFinite(minZoom) && minZoom > 0 ? minZoom : DEFAULT_MIN_ZOOM;
		var baseMax = Number.isFinite(maxZoom) && maxZoom > 0 ? maxZoom : DEFAULT_MAX_ZOOM;
		var requiredMaxZoom = targetRelativeZoom > baseMax ? targetRelativeZoom * 1.25 : baseMax;
		var requiredMinZoom = targetRelativeZoom < baseMin ? targetRelativeZoom * 0.5 : baseMin;

		var pan = computeCenteredPan(bbox, targetRealZoom, safe);
		if (!pan) return null;

		return {
			safe: safe,
			originalRealZoom: originalRealZoom,
			targetRealZoom: targetRealZoom,
			targetRelativeZoom: targetRelativeZoom,
			requiredMinZoom: requiredMinZoom,
			requiredMaxZoom: requiredMaxZoom,
			pan: pan
		};
	}

	return {
		DEFAULT_MIN_ZOOM: DEFAULT_MIN_ZOOM,
		DEFAULT_MAX_ZOOM: DEFAULT_MAX_ZOOM,
		MIN_ABS_REAL_ZOOM: MIN_ABS_REAL_ZOOM,
		MAX_ABS_REAL_ZOOM: MAX_ABS_REAL_ZOOM,
		computeSafeRect: computeSafeRect,
		computeCenteredPan: computeCenteredPan,
		computeFitTransform: computeFitTransform
	};
});
