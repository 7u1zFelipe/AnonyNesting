(function () {
	'use strict';

	function ready(fn) {
		if (document.readyState !== 'loading') {
			fn();
		} else {
			document.addEventListener('DOMContentLoaded', fn);
		}
	}

	function escapeAttr(str) {
		return String(str)
			.replace(/&/g, '&amp;')
			.replace(/"/g, '&quot;')
			.replace(/</g, '&lt;')
			.replace(/>/g, '&gt;');
	}

	function formatNumericDisplay(val) {
		if (!Number.isFinite(val)) return '';
		return Number(val.toFixed(4));
	}

		function millisecondsToStr(milliseconds) {
			function plural(n, singular, pluralWord) {
				return n + ' ' + (n === 1 ? singular : pluralWord);
			}
			var temp = Math.floor(milliseconds / 1000);
			if (temp < 1) return '0 segundos';
			var years = Math.floor(temp / 31536000);
			if (years) return plural(years, 'ano', 'anos');
			var days = Math.floor((temp %= 31536000) / 86400);
			if (days) return plural(days, 'dia', 'dias');
			var hours = Math.floor((temp %= 86400) / 3600);
			if (hours) return plural(hours, 'hora', 'horas');
			var minutes = Math.floor((temp %= 3600) / 60);
			if (minutes) return plural(minutes, 'minuto', 'minutos');
			var seconds = temp % 60;
			if (seconds) return plural(seconds, 'segundo', 'segundos');
			return '0 segundos';
		}

	// Toast notification manager (safe textContent, non-blocking, auto-dismiss for non-errors)
	var toastTimer = null;
	var toastDismissedFocus = null;

	function hideMessage() {
		var wrapper = document.querySelector('#messagewrapper');
		if (!wrapper) return;
		if (toastTimer) {
			clearTimeout(toastTimer);
			toastTimer = null;
		}
		var hadFocus = wrapper.contains(document.activeElement);
		wrapper.classList.remove('active', 'has-error');
		wrapper.hidden = true;
		if (hadFocus && toastDismissedFocus && typeof toastDismissedFocus.focus === 'function') {
			toastDismissedFocus.focus();
		}
		toastDismissedFocus = null;
	}

	function message(txt, isError) {
		var wrapper = document.querySelector('#messagewrapper');
		var box = document.querySelector('#message');
		var content = document.querySelector('#messagecontent');
		if (!wrapper || !box || !content) return;

		if (toastTimer) {
			clearTimeout(toastTimer);
			toastTimer = null;
		}

		if (document.activeElement && !wrapper.contains(document.activeElement)) {
			toastDismissedFocus = document.activeElement;
		}

		wrapper.setAttribute('role', isError ? 'alert' : 'status');
		wrapper.setAttribute('aria-live', isError ? 'assertive' : 'polite');
		box.classList.toggle('error', !!isError);
		wrapper.classList.toggle('has-error', !!isError);
		content.textContent = isError ? 'Erro: ' + String(txt) : String(txt);

		wrapper.hidden = false;
		// Force reflow so transition always replays cleanly
		void wrapper.offsetWidth;
		wrapper.classList.add('active');

		if (!isError) {
			toastTimer = setTimeout(function () {
				hideMessage();
			}, 4500);
		}
	}

	window.deepnestMessage = message;

	function setProgress(fraction) {
		var bar = document.querySelector('#progressbar');
		if (!bar) return;
		if (fraction < 0 || !Number.isFinite(fraction)) {
			bar.style.transition = 'none';
			bar.style.width = '0%';
			bar.setAttribute('aria-valuenow', '0');
			void bar.offsetWidth;
			bar.style.transition = '';
			return;
		}
		var pct = Math.max(0, Math.min(100, Math.round(fraction * 100)));
		bar.style.width = pct + '%';
		bar.setAttribute('aria-valuenow', String(pct));
	}

	ready(async function () {
		var api = window.deepnestApi;
		if (!api) {
			message('Falha ao inicializar a comunicação do aplicativo.', true);
			return;
		}

		// Hydrate synchronous settings cache BEFORE mounting Ractive
		var initData;
		try {
			initData = await api.getInitData();
		} catch (err) {
			message('Não foi possível carregar as configurações: ' + (err && err.message ? err.message : err), true);
			return;
		}

		var settingsCache = Object.assign({}, initData.settings);
		var defaultSettings = Object.assign({}, initData.defaultSettings);

		function getSetting(key) {
			return settingsCache[key];
		}

		function getUnitFactor(units) {
			if (units === 'mm') return 25.4;
			if (units === 'cm') return 2.54;
			return 1;
		}

		function getUnitDisplayLabel(units) {
			if (units === 'mm') return 'mm';
			if (units === 'cm') return 'cm';
			return 'pol';
		}

		function getSvgUnitSuffix(units) {
			if (units === 'mm') return 'mm';
			if (units === 'cm') return 'cm';
			return 'in';
		}

		function getScaleMinForUnits(units) {
			if (units === 'mm') return '0.04';
			if (units === 'cm') return '0.4';
			return '1';
		}

		function applyTheme(theme) {
			var resolved = theme === 'dark' ? 'dark' : 'light';
			document.documentElement.setAttribute('data-theme', resolved);
		}

		// Apply persisted theme immediately BEFORE mounting Ractive (avoids flash)
		applyTheme(settingsCache.theme);

		window.DeepNest.config(settingsCache);

		var versionEl = document.querySelector('#package-version');
		if (versionEl) {
			versionEl.textContent = initData.version || '2.3.0';
		}

		// === View Isolation Helpers (`inert` + `aria-hidden`) ===
		var mainView = document.querySelector('#main');
		var nestView = document.querySelector('#nest');

		function setView(target) {
			if (target === 'nest') {
				mainView.classList.remove('active');
				mainView.setAttribute('aria-hidden', 'true');
				mainView.inert = true;

				nestView.classList.add('active');
				nestView.setAttribute('aria-hidden', 'false');
				nestView.inert = false;
				var stopBtn = document.querySelector('#stopnest');
				if (stopBtn) stopBtn.focus();
			} else {
				nestView.classList.remove('active');
				nestView.setAttribute('aria-hidden', 'true');
				nestView.inert = true;

				mainView.classList.add('active');
				mainView.setAttribute('aria-hidden', 'false');
				mainView.inert = false;
				var startBtn = document.querySelector('#startnest');
				if (startBtn) startBtn.focus();
			}
		}

		// Initial view isolation
		nestView.setAttribute('aria-hidden', 'true');
		nestView.inert = true;
		mainView.setAttribute('aria-hidden', 'false');
		mainView.inert = false;

		// === Toast Close & Pause-on-Hover ===
		var messageWrapper = document.querySelector('#messagewrapper');
		var messageClose = document.querySelector('#messageclose');
		if (messageClose) {
			messageClose.addEventListener('click', function () {
				hideMessage();
			});
		}
		if (messageWrapper) {
			messageWrapper.addEventListener('mouseenter', function () {
				if (toastTimer) {
					clearTimeout(toastTimer);
					toastTimer = null;
				}
			});
			messageWrapper.addEventListener('mouseleave', function () {
				if (messageWrapper.classList.contains('active') && !messageWrapper.classList.contains('has-error')) {
					toastTimer = setTimeout(hideMessage, 3000);
				}
			});
		}

		// === SideNav Tab Switching (ARIA + Roving Tabindex) ===
		var sideTabs = Array.from(document.querySelectorAll('#sidenav [role="tab"]'));

		function activateSideTab(tabBtn, moveFocus) {
			var targetPageId = tabBtn.getAttribute('aria-controls');
			sideTabs.forEach(function (t) {
				var isActive = t === tabBtn;
				t.classList.toggle('active', isActive);
				t.setAttribute('aria-selected', isActive ? 'true' : 'false');
				t.setAttribute('tabindex', isActive ? '0' : '-1');
			});
			document.querySelectorAll('#main .page').forEach(function (p) {
				var isActive = p.id === targetPageId;
				p.classList.toggle('active', isActive);
				p.hidden = !isActive;
			});
			if (moveFocus) tabBtn.focus();
			if (targetPageId === 'home') {
				resizePanel();
				refreshActiveZoomSize();
			}
		}

		sideTabs.forEach(function (tab, idx) {
			tab.addEventListener('click', function () {
				if (!tab.classList.contains('active')) {
					activateSideTab(tab, false);
				}
			});
			tab.addEventListener('keydown', function (e) {
				var nextIdx = -1;
				if (e.key === 'ArrowDown' || e.key === 'ArrowRight') nextIdx = (idx + 1) % sideTabs.length;
				else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') nextIdx = (idx - 1 + sideTabs.length) % sideTabs.length;
				else if (e.key === 'Home') nextIdx = 0;
				else if (e.key === 'End') nextIdx = sideTabs.length - 1;
				if (nextIdx >= 0) {
					e.preventDefault();
					activateSideTab(sideTabs[nextIdx], true);
				}
			});
		});

		// === Ractive: Parts List & Imports ===
		Ractive.DEBUG = false;

		var dimensionLabel = Ractive.extend({
			template: '{{label}}',
			computed: {
				label: function () {
					// Trigger reactivity when units or scale change
					this.get('unitsToken');
					this.get('scaleToken');
					var bounds = this.get('bounds');
					if (!bounds) return '—';
					var units = getSetting('units');
					var conversion = Number(getSetting('scale')) || 72;
					var factor = getUnitFactor(units);
					var decimals = units === 'cm' ? 2 : 1;
					var label = getUnitDisplayLabel(units);
					var w = (factor * (bounds.width / conversion)).toFixed(decimals).replace('.', ',');
					var h = (factor * (bounds.height / conversion)).toFixed(decimals).replace('.', ',');
					return w + ' × ' + h + ' ' + label;
				}
			}
		});

		var isMacPlatform = typeof navigator !== 'undefined' && navigator.platform && navigator.platform.indexOf('Mac') >= 0;

		var ractive = new Ractive({
			el: '#homecontent',
			template: '#template-part-list',
			data: {
				parts: DeepNest.parts,
				imports: DeepNest.imports,
				unitsToken: getSetting('units'),
				scaleToken: getSetting('scale'),
				fitShortcutLabel: isMacPlatform ? 'Cmd+0' : 'Ctrl+0',
				sortField: '',
				sortDir: '',
				getSelectedCount: function () {
					var parts = this.get('parts') || [];
					var c = 0;
					for (var i = 0; i < parts.length; i++) {
						if (parts[i].selected) c++;
					}
					return c;
				},
				getSheetCount: function () {
					var parts = this.get('parts') || [];
					var c = 0;
					for (var i = 0; i < parts.length; i++) {
						if (parts[i].sheet) c++;
					}
					return c;
				},
				getAllSelected: function () {
					var parts = this.get('parts') || [];
					if (parts.length === 0) return false;
					for (var i = 0; i < parts.length; i++) {
						if (!parts[i].selected) return false;
					}
					return true;
				},
				serializeSvg: function (svg) {
					return (new XMLSerializer()).serializeToString(svg);
				},
				partrenderer: function (part) {
					if (part._thumbSvg) return part._thumbSvg;
					var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
					var w = Math.max(part.bounds.width + 10, 1);
					var h = Math.max(part.bounds.height + 10, 1);
					svg.setAttribute('width', w + 'px');
					svg.setAttribute('height', h + 'px');
					svg.setAttribute('viewBox', (part.bounds.x - 5) + ' ' + (part.bounds.y - 5) + ' ' + w + ' ' + h);
					svg.setAttribute('aria-hidden', 'true');
					svg.setAttribute('focusable', 'false');
					for (var i = 0; i < part.svgelements.length; i++) {
						svg.appendChild(part.svgelements[i].cloneNode(false));
					}
					part._thumbSvg = (new XMLSerializer()).serializeToString(svg);
					return part._thumbSvg;
				}
			},
			computed: {
				getUnits: function () {
					this.get('unitsToken');
					return getUnitDisplayLabel(getSetting('units'));
				}
			},
			components: { dimensionLabel: dimensionLabel }
		});

		// === Config Form (Validation, Keyboard Explain, Sync) ===
		var configForm = document.querySelector('#configform');
		var configStatus = document.querySelector('#config-status');
		var focusedExplainKey = null;

		configForm.addEventListener('submit', function (e) {
			e.preventDefault();
		});

		function showExplain(key) {
			document.querySelectorAll('.config_explain').forEach(function (el) {
				el.classList.remove('active');
			});
			var target = key ? document.querySelector('#explain_' + key) : null;
			if (!target) {
				target = document.querySelector('#explain_units');
			}
			if (target) {
				target.classList.add('active');
			}
		}

		// Show default explanation on boot so right pane is never empty
		showExplain('units');

		// Adapt duplicate tooltip shortcut label for macOS
		if (typeof navigator !== 'undefined' && navigator.platform && navigator.platform.indexOf('Mac') >= 0) {
			var dupBtnInit = document.querySelector('#duplicateparts');
			if (dupBtnInit) dupBtnInit.setAttribute('title', 'Duplicar peças selecionadas (Cmd+D)');
		}

		function updateConfigForm(c) {
			var unitVal = (c.units === 'mm' || c.units === 'cm') ? c.units : 'inch';
			var unitInput = document.querySelector('#configform input[name="units"][value="' + unitVal + '"]');
			if (unitInput) unitInput.checked = true;

			var themeVal = c.theme === 'dark' ? 'dark' : 'light';
			var themeInput = document.querySelector('#configform input[name="theme"][value="' + themeVal + '"]');
			if (themeInput) themeInput.checked = true;
			applyTheme(themeVal);

			document.querySelectorAll('span.unit-label, i.unit-label').forEach(function (l) {
				l.textContent = getUnitDisplayLabel(c.units);
			});

			var scaleInput = document.querySelector('#inputscale');
			var displayScale = c.scale / getUnitFactor(c.units);
			if (scaleInput) {
				scaleInput.min = getScaleMinForUnits(c.units);
				scaleInput.value = formatNumericDisplay(displayScale);
			}

			document.querySelectorAll('#config input[data-config], #config select[data-config]').forEach(function (i) {
				var key = i.getAttribute('data-config');
				if (key === 'units' || key === 'scale' || key === 'theme') return;
				if (i.getAttribute('data-conversion') === 'true') {
					var conv = displayScale > 0 ? displayScale : 1;
					i.value = formatNumericDisplay(c[key] / conv);
				} else if (i.type === 'checkbox' || key === 'mergeLines' || key === 'simplify' || key === 'autoCheckUpdates') {
					i.checked = !!c[key];
				} else {
					i.value = c[key];
				}
			});
		}

		updateConfigForm(settingsCache);

		var configWriteQueue = Promise.resolve();
		function queueSettingWrite(key, val, inputEl) {
			var dd = inputEl.closest('dd');
			if (dd) dd.classList.add('progress');

			configWriteQueue = configWriteQueue.then(async function () {
				try {
					var updated = await api.setSetting(key, val);
					settingsCache = Object.assign({}, updated);
					window.DeepNest.config(settingsCache);
					updateConfigForm(settingsCache);
					if (key === 'units') {
						ractive.set('unitsToken', settingsCache.units);
					}
					if (key === 'scale') {
						ractive.set('scaleToken', settingsCache.scale);
					}
					if (configStatus) {
						if (key === 'theme') {
							configStatus.textContent = settingsCache.theme === 'dark'
								? 'Tema escuro ativado. Configurações salvas.'
								: 'Tema claro ativado. Configurações salvas.';
						} else {
							configStatus.textContent = 'Configurações salvas.';
						}
					}
				} catch (err) {
					message(err && err.message ? err.message : 'Não foi possível salvar a configuração.', true);
					updateConfigForm(settingsCache);
				} finally {
					if (dd) dd.classList.remove('progress');
				}
			});
		}

		configForm.querySelectorAll('input[data-config], select[data-config]').forEach(function (i) {
			var key = i.getAttribute('data-config');
			i.addEventListener('change', function () {
				if (i.type !== 'checkbox' && i.type !== 'radio' && !i.checkValidity()) {
					if (configStatus) {
						configStatus.textContent = 'Informe um valor válido para esta configuração.';
					}
					return;
				}
				var val;
				if (i.type === 'checkbox' || key === 'mergeLines' || key === 'simplify' || key === 'autoCheckUpdates') {
					val = !!i.checked;
				} else if (key === 'theme') {
					val = i.value === 'dark' ? 'dark' : 'light';
					applyTheme(val);
				} else if (key === 'units' || key === 'placementType' || key === 'dxfImportScale' || key === 'dxfExportScale') {
					val = i.value;
				} else {
					var num = Number(i.value);
					if (!Number.isFinite(num)) {
						return;
					}
					if (key === 'scale') {
						val = num * getUnitFactor(getSetting('units'));
						if (val < 1) return;
					} else if (i.getAttribute('data-conversion') === 'true') {
						var conv = (Number(getSetting('scale')) || 72) / getUnitFactor(getSetting('units'));
						val = num * conv;
					} else {
						val = num;
					}
				}
				queueSettingWrite(key, val, i);
			});

			i.addEventListener('focus', function () {
				focusedExplainKey = key;
				showExplain(key);
			});
			i.addEventListener('blur', function () {
				focusedExplainKey = null;
			});
			i.addEventListener('mouseenter', function () {
				showExplain(key);
			});
			i.addEventListener('mouseleave', function () {
				if (focusedExplainKey) showExplain(focusedExplainKey);
			});
		});

		// Also trigger explanation when hovering <dt> labels
		configForm.querySelectorAll('dt[data-explain]').forEach(function (dt) {
			var key = dt.getAttribute('data-explain');
			dt.addEventListener('mouseenter', function () {
				showExplain(key);
			});
			dt.addEventListener('mouseleave', function () {
				if (focusedExplainKey) showExplain(focusedExplainKey);
			});
		});

		var setDefaultBtn = document.querySelector('#setdefault');
		if (setDefaultBtn) {
			setDefaultBtn.addEventListener('click', async function () {
				try {
					var updated = await api.resetSettings();
					settingsCache = Object.assign({}, updated);
					window.DeepNest.config(settingsCache);
					updateConfigForm(settingsCache);
					ractive.set({
						unitsToken: settingsCache.units,
						scaleToken: settingsCache.scale
					});
					if (configStatus) {
						configStatus.textContent = 'Configurações restauradas para os padrões.';
					}
					message('Configurações restauradas para os padrões.', false);
				} catch (err) {
					message('Não foi possível restaurar as configurações.', true);
				}
			});
		}

		// === svgPanZoom Lifecycle (No stacked listeners, zero rebuild on select) ===
		function destroyZoom(im) {
			if (im && im.zoom) {
				try {
					im.zoom.destroy();
				} catch (_err) {
					// Ignore if SVG node already detached
				}
				im.zoom = null;
			}
			if (im) {
				im._zoomSvg = null;
			}
		}

		function getActiveImport() {
			for (var i = 0; i < DeepNest.imports.length; i++) {
				if (DeepNest.imports[i].selected) return DeepNest.imports[i];
			}
			return null;
		}

		function getActiveImportIndex() {
			for (var i = 0; i < DeepNest.imports.length; i++) {
				if (DeepNest.imports[i].selected) return i;
			}
			return -1;
		}

		function refreshActiveZoomSize() {
			var active = getActiveImport();
			if (active && active.zoom) {
				try {
					active.zoom.resize();
				} catch (_err) {
					// ignore
				}
			}
		}

		function applyZoomToActive() {
			for (var i = 0; i < DeepNest.imports.length; i++) {
				var im = DeepNest.imports[i];
				if (!im.selected) continue;

				var container = document.querySelector('#import-' + i + ' svg');
				if (!container) continue;

				// Preserve originalState (viewBox), dynamic min/maxZoom, and user pan/zoom
				// when switching tabs over the exact same DOM SVG node.
				if (im.zoom && im._zoomSvg === container) {
					try {
						im.zoom.resize();
					} catch (_err) {
						// ignore
					}
					continue;
				}

				var prevPan = null;
				var prevZoom = null;
				if (im.zoom) {
					try {
						prevPan = im.zoom.getPan();
						prevZoom = im.zoom.getZoom();
					} catch (_err) {
						// ignore
					}
					destroyZoom(im);
				}

				var hasPrevZoom = Number.isFinite(prevZoom) && prevZoom > 0;
				try {
					im.zoom = svgPanZoom(container, {
						zoomEnabled: true,
						controlIconsEnabled: false,
						fit: true,
						center: true,
						maxZoom: hasPrevZoom ? Math.max(50, prevZoom * 1.25) : 50,
						minZoom: hasPrevZoom ? Math.min(0.1, prevZoom * 0.5) : 0.1
					});
					im._zoomSvg = container;

					if (hasPrevZoom) im.zoom.zoom(prevZoom);
					if (prevPan && Number.isFinite(prevPan.x) && Number.isFinite(prevPan.y)) im.zoom.pan(prevPan);
				} catch (_zoomErr) {
					im.zoom = null;
					im._zoomSvg = null;
				}
			}
		}

		function hasRenderableSvgGraphics(viewportEl) {
			if (!viewportEl || typeof viewportEl.querySelectorAll !== 'function') return false;
			var nodes = viewportEl.querySelectorAll('path, rect, circle, ellipse, polygon, polyline, line, image, use, text');
			for (var i = 0; i < nodes.length; i++) {
				var el = nodes[i];
				if (el.closest && el.closest('defs, clipPath, mask, pattern, symbol, marker')) continue;
				if (typeof window.getComputedStyle === 'function') {
					var cs = window.getComputedStyle(el);
					if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) continue;
				}
				var tag = (el.tagName || '').toLowerCase();
				if (tag === 'path') {
					var d = el.getAttribute('d');
					if (!d || !d.trim()) continue;
				} else if (tag === 'polygon' || tag === 'polyline') {
					var pts = el.getAttribute('points');
					if (!pts || !pts.trim()) continue;
				}
				return true;
			}
			return false;
		}

		function fitActiveObjects(announce) {
			var idx = getActiveImportIndex();
			if (idx < 0) return false;
			var active = DeepNest.imports[idx];
			if (!active || !active.zoom) return false;

			var svgEl = document.querySelector('#import-' + idx + ' svg');
			if (!svgEl) return false;

			try {
				active.zoom.resize();
			} catch (_err) {
				// ignore
			}

			var sizes = active.zoom.getSizes();
			if (!sizes || !Number.isFinite(sizes.width) || !Number.isFinite(sizes.height) || sizes.width <= 0 || sizes.height <= 0) {
				return false;
			}

			var vp = svgEl.querySelector('.svg-pan-zoom_viewport') || svgEl;
			if (!hasRenderableSvgGraphics(vp)) {
				if (announce) {
					announceHomeLive('Nenhum objeto visível para enquadrar neste documento.');
				}
				return false;
			}

			var bbox;
			try {
				bbox = vp.getBBox();
			} catch (_err) {
				return false;
			}

			if (!bbox || !Number.isFinite(bbox.x) || !Number.isFinite(bbox.y) || !Number.isFinite(bbox.width) || !Number.isFinite(bbox.height) || bbox.width < 0 || bbox.height < 0) {
				return false;
			}

			var zoomFitHelper = window.ZoomFit;
			if (!zoomFitHelper || typeof zoomFitHelper.computeFitTransform !== 'function') {
				return false;
			}

			var fit = zoomFitHelper.computeFitTransform({
				viewportWidth: sizes.width,
				viewportHeight: sizes.height,
				bbox: bbox,
				currentRealZoom: sizes.realZoom,
				currentRelativeZoom: active.zoom.getZoom()
			});
			if (!fit) return false;

			active.zoom.setMinZoom(fit.requiredMinZoom).setMaxZoom(fit.requiredMaxZoom);
			active.zoom.zoom(fit.targetRelativeZoom);

			var appliedSizes = active.zoom.getSizes();
			var appliedRealZoom = appliedSizes && Number.isFinite(appliedSizes.realZoom) && appliedSizes.realZoom > 0
				? appliedSizes.realZoom
				: fit.targetRealZoom;
			var pan = zoomFitHelper.computeCenteredPan(bbox, appliedRealZoom, fit.safe) || fit.pan;
			active.zoom.pan(pan);

			if (announce) {
				announceHomeLive('Todos os objetos enquadrados na visualização.');
			}
			return true;
		}

		// Single delegated zoom controls handler (mounted ONCE)
		var homeContent = document.querySelector('#homecontent');
		homeContent.addEventListener('click', function (e) {
			var btn = e.target.closest('.zoomtools button');
			if (!btn) return;
			var active = getActiveImport();
			if (!active || !active.zoom) return;
			if (btn.classList.contains('zoomfit')) {
				fitActiveObjects(true);
			} else if (btn.classList.contains('zoomin')) {
				active.zoom.zoomIn();
			} else if (btn.classList.contains('zoomout')) {
				active.zoom.zoomOut();
			} else if (btn.classList.contains('zoomreset')) {
				active.zoom.setMinZoom(0.1).setMaxZoom(50).resetZoom().resetPan();
				announceHomeLive('Zoom e posição iniciais restaurados.');
			}
		});

		// === Instant 0ms Part Selection (Direct DOM class toggle, zero SVG rebuild) ===
		function syncPartHighlightInLiveSvg(part) {
			var isSelected = !!part.selected;
			// Update in-memory SVG nodes (for future serializations)
			for (var i = 0; i < part.svgelements.length; i++) {
				if (isSelected) {
					part.svgelements[i].classList.add('active');
				} else {
					part.svgelements[i].classList.remove('active');
				}
			}
			// Update currently rendered DOM SVG nodes directly (0ms, preserves pan/zoom!)
			var liveNodes = document.querySelectorAll('#imports svg [data-part-uid="' + part.uid + '"]');
			for (var j = 0; j < liveNodes.length; j++) {
				if (isSelected) {
					liveNodes[j].classList.add('active');
				} else {
					liveNodes[j].classList.remove('active');
				}
			}
		}

		function togglePart(part, index) {
			part.selected = !part.selected;
			syncPartHighlightInLiveSvg(part);
			ractive.set('parts.' + index + '.selected', part.selected);
		}

		ractive.on('rowmousedown', function (e, part) {
			var target = e.original.target;
			if (target && (target.tagName === 'INPUT' || target.closest('label.cell-check'))) {
				return true;
			}
			var idx = DeepNest.parts.indexOf(part);
			if (idx >= 0) togglePart(part, idx);
		});

		ractive.on('rowmouseenter', function (e, part) {
			// Inspect event.buttons directly — immune to stuck mousedown flag!
			if (e.original.buttons !== 1) return;
			var target = e.original.target;
			if (target && (target.tagName === 'INPUT' || target.closest('label.cell-check'))) {
				return;
			}
			var idx = DeepNest.parts.indexOf(part);
			if (idx >= 0) togglePart(part, idx);
		});

		ractive.on('rowkeydown', function (e, part) {
			var key = e.original.key;
			if (key !== ' ') return;
			if (e.original.target !== e.original.currentTarget) return;
			e.original.preventDefault();
			var idx = DeepNest.parts.indexOf(part);
			if (idx >= 0) togglePart(part, idx);
		});

		// Sanitize quantity edits
		ractive.on('sanitizequantity', function (e, part) {
			var raw = Number(e.original.target.value);
			var clean = Number.isFinite(raw) ? Math.max(1, Math.floor(raw)) : 1;
			part.quantity = clean;
			e.original.target.value = String(clean);
			var idx = DeepNest.parts.indexOf(part);
			if (idx >= 0) {
				ractive.set('parts.' + idx + '.quantity', clean);
			}
		});

		ractive.on('selectall', function () {
			if (DeepNest.parts.length === 0) return;
			var selectedCount = 0;
			for (var i = 0; i < DeepNest.parts.length; i++) {
				if (DeepNest.parts[i].selected) selectedCount++;
			}
			var toggleOn = selectedCount < DeepNest.parts.length;
			for (var j = 0; j < DeepNest.parts.length; j++) {
				if (DeepNest.parts[j].selected !== toggleOn) {
					DeepNest.parts[j].selected = toggleOn;
					syncPartHighlightInLiveSvg(DeepNest.parts[j]);
				}
			}
			ractive.update('parts');
		});

		// === Import Tab Selection & Delete (No event bubbling!) ===
		ractive.on('importselecthandler', function (_e, im) {
			if (im.selected) return false;
			DeepNest.imports.forEach(function (item) {
				item.selected = false;
			});
			im.selected = true;
			ractive.update('imports');
			applyZoomToActive();
		});

		ractive.on('importtabkeydown', function (e, im) {
			var key = e.original.key;
			var list = DeepNest.imports;
			var idx = list.indexOf(im);
			if (idx < 0 || list.length <= 1) return;
			var nextIdx = -1;
			if (key === 'ArrowRight') nextIdx = (idx + 1) % list.length;
			else if (key === 'ArrowLeft') nextIdx = (idx - 1 + list.length) % list.length;
			else if (key === 'Home') nextIdx = 0;
			else if (key === 'End') nextIdx = list.length - 1;
			if (nextIdx >= 0) {
				e.original.preventDefault();
				list.forEach(function (item) { item.selected = false; });
				list[nextIdx].selected = true;
				ractive.update('imports');
				applyZoomToActive();
				var btn = document.querySelector('#import-tab-' + nextIdx);
				if (btn) btn.focus();
			}
		});

		ractive.on('importdelete', function (e, im) {
			if (e && e.original) {
				e.original.stopPropagation();
				e.original.preventDefault();
			}
			var index = DeepNest.imports.indexOf(im);
			if (index < 0) return;
			destroyZoom(im);
			var wasSelected = !!im.selected;
			DeepNest.imports.splice(index, 1);

			if (wasSelected && DeepNest.imports.length > 0) {
				var newIdx = Math.min(index, DeepNest.imports.length - 1);
				DeepNest.imports[newIdx].selected = true;
			}
			ractive.update('imports');
			if (DeepNest.imports.length > 0) {
				applyZoomToActive();
			}
		});

		// === Duplicate & Delete Selected Parts ===
		var homeLive = document.querySelector('#home-live');

		function announceHomeLive(text) {
			if (!homeLive) return;
			homeLive.textContent = '';
			requestAnimationFrame(function () {
				homeLive.textContent = text;
			});
		}

		function duplicateParts(focusRowAfter) {
			var copiesCreated = [];
			var duplicatedSingleSheet = false;

			// Iterate backwards so inserting copies at i + 1 preserves order and never duplicates a copy
			for (var i = DeepNest.parts.length - 1; i >= 0; i--) {
				var orig = DeepNest.parts[i];
				if (!orig.selected) continue;

				var copy;
				try {
					copy = DeepNest.duplicatePart(orig);
				} catch (err) {
					message('Não foi possível duplicar a peça: ' + (err && err.message ? err.message : err), true);
					return;
				}
				if (!copy) continue;

				orig.selected = false;
				syncPartHighlightInLiveSvg(orig);

				copy.selected = true;
				DeepNest.parts.splice(i + 1, 0, copy);
				copiesCreated.push(copy);
				duplicatedSingleSheet = !!copy.sheet;
			}

			if (copiesCreated.length === 0) return;

			ractive.update('parts');
			resizePanel();

			var firstSelectedRow = document.querySelector('#parts tbody tr.active');
			if (firstSelectedRow) {
				if (typeof firstSelectedRow.scrollIntoView === 'function') {
					firstSelectedRow.scrollIntoView({ block: 'nearest' });
				}
				if (focusRowAfter) {
					firstSelectedRow.focus();
				}
			}

			var total = DeepNest.parts.length;
			var count = copiesCreated.length;
			if (count === 1) {
				if (duplicatedSingleSheet) {
					announceHomeLive('1 chapa duplicada. Total na lista: ' + total + (total === 1 ? ' item.' : ' itens.'));
				} else {
					announceHomeLive('1 peça duplicada. Total na lista: ' + total + (total === 1 ? ' peça.' : ' peças.'));
				}
			} else {
				announceHomeLive(count + ' objetos duplicados. Total na lista: ' + total + ' itens.');
			}
		}

		ractive.on('duplicate', function () {
			if (DeepNest.parts.some(function (p) { return p.selected; })) {
				duplicateParts(false);
			}
		});

		function deleteParts() {
			var removed = 0;
			for (var i = DeepNest.parts.length - 1; i >= 0; i--) {
				var part = DeepNest.parts[i];
				if (!part.selected) continue;
				for (var j = 0; j < part.svgelements.length; j++) {
					var node = part.svgelements[j];
					if (node.parentNode) {
						node.parentNode.removeChild(node);
					}
					// Remove from live DOM SVG preview too
					var liveNodes = document.querySelectorAll('#imports svg [data-part-uid="' + part.uid + '"]');
					for (var k = 0; k < liveNodes.length; k++) {
						if (liveNodes[k].parentNode) liveNodes[k].parentNode.removeChild(liveNodes[k]);
					}
				}
				DeepNest.parts.splice(i, 1);
				removed++;
			}
			if (removed > 0) {
				ractive.update('parts');
				resizePanel();
			}
		}

		ractive.on('delete', function () {
			if (DeepNest.parts.some(function (p) { return p.selected; })) {
				deleteParts();
			}
		});

		// === Single Delegated Table Sort Handler ===
		homeContent.addEventListener('click', function (e) {
			var sortBtn = e.target.closest('#parts table thead th .sort-btn');
			if (!sortBtn) return;
			var th = sortBtn.closest('th');
			var sortField = th ? th.getAttribute('data-sort-field') : null;
			if (!sortField) return;

			var currentField = ractive.get('sortField');
			var currentDir = ractive.get('sortDir');
			var reverse = (currentField === sortField && currentDir === 'asc');
			var nextDir = reverse ? 'desc' : 'asc';

			DeepNest.parts.sort(function (a, b) {
				var av, bv;
				if (sortField === 'sheet') {
					av = a.sheet ? 1 : 0;
					bv = b.sheet ? 1 : 0;
				} else {
					av = Number(a[sortField]) || 0;
					bv = Number(b[sortField]) || 0;
				}
				if (av < bv) return reverse ? 1 : -1;
				if (av > bv) return reverse ? -1 : 1;
				return 0;
			});

			ractive.set({
				sortField: sortField,
				sortDir: nextDir
			});
			ractive.update('parts');
		});

		// === Add Rectangle Drawer ===
		function openRectangleDialog() {
			var tools = document.querySelector('#partstools');
			var dlg = document.querySelector('#rectangledialog');
			var addBtn = document.querySelector('#addrectangle');
			var widthInput = document.querySelector('#rectanglewidth');
			var heightInput = document.querySelector('#rectangleheight');
			var errEl = document.querySelector('#rect-error');
			if (!tools || !dlg) return;

			tools.classList.add('active');
			dlg.hidden = false;
			if (addBtn) addBtn.setAttribute('aria-expanded', 'true');
			if (widthInput) {
				widthInput.classList.remove('error');
				widthInput.setAttribute('aria-invalid', 'false');
			}
			if (heightInput) {
				heightInput.classList.remove('error');
				heightInput.setAttribute('aria-invalid', 'false');
			}
			if (errEl) {
				errEl.hidden = true;
				errEl.textContent = '';
			}
			if (widthInput) widthInput.focus();
		}

		function closeRectangleDialog(restoreFocus) {
			var tools = document.querySelector('#partstools');
			var dlg = document.querySelector('#rectangledialog');
			var addBtn = document.querySelector('#addrectangle');
			var widthInput = document.querySelector('#rectanglewidth');
			var heightInput = document.querySelector('#rectangleheight');
			var errEl = document.querySelector('#rect-error');
			if (!tools || !dlg) return;

			tools.classList.remove('active');
			dlg.hidden = true;
			if (addBtn) addBtn.setAttribute('aria-expanded', 'false');
			if (widthInput) {
				widthInput.classList.remove('error');
				widthInput.setAttribute('aria-invalid', 'false');
			}
			if (heightInput) {
				heightInput.classList.remove('error');
				heightInput.setAttribute('aria-invalid', 'false');
			}
			if (errEl) {
				errEl.hidden = true;
				errEl.textContent = '';
			}
			if (restoreFocus && addBtn) addBtn.focus();
		}

		function confirmRectangle() {
			var widthInput = document.querySelector('#rectanglewidth');
			var heightInput = document.querySelector('#rectangleheight');
			var errEl = document.querySelector('#rect-error');
			if (!widthInput || !heightInput) return;

			var w = Number(widthInput.value);
			var h = Number(heightInput.value);
			var wInvalid = !Number.isFinite(w) || w <= 0;
			var hInvalid = !Number.isFinite(h) || h <= 0;

			widthInput.classList.toggle('error', wInvalid);
			widthInput.setAttribute('aria-invalid', wInvalid ? 'true' : 'false');
			heightInput.classList.toggle('error', hInvalid);
			heightInput.setAttribute('aria-invalid', hInvalid ? 'true' : 'false');

			if (wInvalid || hInvalid) {
				if (errEl) {
					if (wInvalid && hInvalid) errEl.textContent = 'Informe uma largura e uma altura maiores que 0.';
					else if (wInvalid) errEl.textContent = 'Informe uma largura maior que 0.';
					else errEl.textContent = 'Informe uma altura maior que 0.';
					errEl.hidden = false;
				}
				(wInvalid ? widthInput : heightInput).focus();
				return;
			}

			var units = getSetting('units');
			var conversion = (Number(getSetting('scale')) || 72) / getUnitFactor(units);

			var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
			var rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
			rect.setAttribute('x', 0);
			rect.setAttribute('y', 0);
			rect.setAttribute('width', w * conversion);
			rect.setAttribute('height', h * conversion);
			svg.appendChild(rect);

			try {
				DeepNest.importsvg(null, null, (new XMLSerializer()).serializeToString(svg));
			} catch (err) {
				message('Não foi possível criar o retângulo: ' + err.message, true);
				return;
			}

			widthInput.value = '';
			heightInput.value = '';
			closeRectangleDialog(true);
			ractive.update('parts');
			resizePanel();

			// Scroll newest part row into view
			var scrollEl = document.querySelector('#partscroll');
			if (scrollEl) scrollEl.scrollTop = scrollEl.scrollHeight;
		}

		homeContent.addEventListener('click', function (e) {
			if (e.target.closest('#addrectangle')) {
				var dlg = document.querySelector('#rectangledialog');
				if (dlg && !dlg.hidden) closeRectangleDialog(false);
				else openRectangleDialog();
			} else if (e.target.closest('#cancelrectangle')) {
				closeRectangleDialog(true);
			} else if (e.target.closest('#confirmrectangle')) {
				confirmRectangle();
			}
		});

		homeContent.addEventListener('keydown', function (e) {
			if (e.key === 'Enter' && (e.target.id === 'rectanglewidth' || e.target.id === 'rectangleheight')) {
				e.preventDefault();
				confirmRectangle();
			}
		});

		// === Import File Action ===
		function importData(data, filename, dirUrl, scalingFactor, dxfFlag) {
			var added = DeepNest.importsvg(filename, dirUrl, data, scalingFactor, dxfFlag);
			DeepNest.imports.forEach(function (im) {
				im.selected = false;
			});
			if (DeepNest.imports.length > 0) {
				DeepNest.imports[DeepNest.imports.length - 1].selected = true;
			}
			ractive.update('imports');
			ractive.update('parts');
			applyZoomToActive();
			resizePanel();

			if (!added || added.length === 0) {
				message('Nenhum contorno fechado foi encontrado em "' + filename + '". Caminhos abertos estão destacados em vermelho.', false);
			}
		}

		homeContent.addEventListener('click', async function (e) {
			var importBtn = e.target.closest('#import');
			if (!importBtn) return;
			if (importBtn.disabled || importBtn.classList.contains('spinner')) return;

			importBtn.disabled = true;
			importBtn.classList.add('spinner');
			importBtn.setAttribute('aria-busy', 'true');
			importBtn.textContent = 'Importando…';

			try {
				var res = await api.openCadFile();
				if (!res || res.canceled) {
					return;
				}
				if (res.error) {
					message(res.error, true);
					return;
				}
				var scalingFactor = null;
				var dxfFlag = false;
				if (res.ext === '.dxf') {
					scalingFactor = Number(getSetting('dxfImportScale'));
					dxfFlag = true;
				}
				importData(res.content, res.filename, res.dirUrl, scalingFactor, dxfFlag);
			} catch (err) {
				message('Não foi possível importar o arquivo: ' + (err && err.message ? err.message : err), true);
			} finally {
				importBtn.disabled = false;
				importBtn.classList.remove('spinner');
				importBtn.setAttribute('aria-busy', 'false');
				importBtn.textContent = 'Importar';
			}
		});

		// === Panel Resizing (Clamped, Visibility-Guarded) ===
		function resizePanel(event) {
			var home = document.querySelector('#home');
			var parts = document.querySelector('#parts');
			if (!home || !parts || home.hidden || home.offsetWidth === 0) return;

			var minParts = 360;
			var minImports = 240;
			var maxParts = Math.max(minParts, home.offsetWidth - minImports);
			var targetWidth = event && event.rect ? event.rect.width : parts.offsetWidth;
			var clamped = Math.max(minParts, Math.min(maxParts, Math.round(targetWidth)));
			parts.style.flexBasis = clamped + 'px';
			parts.style.width = clamped + 'px';
			refreshActiveZoomSize();
		}

		interact('.parts-drag')
			.resizable({
				preserveAspectRatio: false,
				edges: { left: false, right: true, bottom: false, top: false }
			})
			.on('resizemove', resizePanel);

		window.addEventListener('resize', function () {
			resizePanel();
		});

		// === Nest View & Ractive ===
		var mergedLineTimer = null;
		var exportInFlight = false;
		var inNestView = false;

		var nestRactive = new Ractive({
			el: '#nestcontent',
			template: '#nest-template',
			data: {
				nests: DeepNest.nests,
				getSelected: function () {
					var ne = this.get('nests') || [];
					return ne.filter(function (n) { return n.selected; });
				},
				getNestedPartSources: function (n) {
					var p = [];
					if (!n || !n.placements) return p;
					for (var i = 0; i < n.placements.length; i++) {
						var sheet = n.placements[i];
						for (var j = 0; j < sheet.sheetplacements.length; j++) {
							p.push(sheet.sheetplacements[j].source);
						}
					}
					return p;
				},
				getColorBySource: function (id) {
					var total = Math.max(1, DeepNest.parts.length);
					return 'hsl(' + (360 * (id / total)) + ', 100%, 78%)';
				},
				getPartsPlaced: function () {
					var ne = this.get('nests') || [];
					var selected = ne.filter(function (n) { return n.selected; });
					if (selected.length === 0) return '—';
					var cur = selected[selected.length - 1];
					var num = 0;
					for (var i = 0; i < cur.placements.length; i++) {
						num += cur.placements[i].sheetplacements.length;
					}
					var total = 0;
					for (var j = 0; j < DeepNest.parts.length; j++) {
						if (!DeepNest.parts[j].sheet) {
							total += Math.max(1, Math.floor(Number(DeepNest.parts[j].quantity) || 1));
						}
					}
					return num + '/' + total;
				},
				getTimeSaved: function () {
					var ne = this.get('nests') || [];
					var selected = ne.filter(function (n) { return n.selected; });
					if (selected.length === 0) return '—';
					var cur = selected[selected.length - 1];
					var totalLength = cur.mergedLength || 0;
					var scale = Number(getSetting('scale')) || 72;
					var lengthInches = totalLength / scale;
					var seconds = lengthInches / 2;
					return millisecondsToStr(seconds * 1000);
				}
			}
		});

		function hasPlacements(n) {
			if (!n || !n.placements || n.placements.length === 0) return false;
			for (var i = 0; i < n.placements.length; i++) {
				if (n.placements[i].sheetplacements && n.placements[i].sheetplacements.length > 0) return true;
			}
			return false;
		}

		function setExportEnabled(enabled) {
			var wrapper = document.querySelector('#export_wrapper');
			var btn = document.querySelector('#export');
			if (!wrapper || !btn) return;
			if (enabled && !exportInFlight) {
				wrapper.classList.add('active');
				btn.disabled = false;
			} else {
				wrapper.classList.remove('active', 'open');
				btn.disabled = true;
				btn.setAttribute('aria-expanded', 'false');
				var menu = document.querySelector('#export_menu');
				if (menu) menu.hidden = true;
			}
		}

		function renderNestEmptyState(isComputing) {
			var display = document.querySelector('#nestdisplay');
			if (!display) return;
			if (isComputing) {
				display.innerHTML =
					'<div class="empty-state">' +
					'<div class="computing-spinner" aria-hidden="true"></div>' +
					'<h2>Calculando o melhor aproveitamento…</h2>' +
					'<p>Otimizando o posicionamento e as rotações das peças nos núcleos de CPU.</p>' +
					'</div>';
			} else {
				display.innerHTML =
					'<div class="empty-state">' +
					'<h2>Nenhum encaixe válido encontrado</h2>' +
					'<p>Verifique se as peças cabem na chapa selecionada e revise o espaçamento nas configurações.</p>' +
					'</div>';
			}
		}

		function isClosedSvgElement(el) {
			var tag = el.tagName ? el.tagName.toLowerCase() : '';
			if (tag === 'image' || tag === 'line') return false;
			if (tag === 'rect' || tag === 'circle' || tag === 'ellipse' || tag === 'polygon') return true;
			if (tag === 'polyline') {
				return !!(el.points && el.points.length >= 3 && SvgParser.isClosed(el));
			}
			if (tag === 'path') {
				return !!SvgParser.isClosed(el);
			}
			return false;
		}

		function upsertHatchPattern(defs, hatchId, hue, psize, strokeW) {
			var ns = 'http://www.w3.org/2000/svg';
			var pattern = defs.querySelector('#' + hatchId);
			if (!pattern) {
				pattern = document.createElementNS(ns, 'pattern');
				pattern.setAttribute('id', hatchId);
				pattern.setAttribute('patternUnits', 'userSpaceOnUse');
				var bgRect = document.createElementNS(ns, 'rect');
				bgRect.setAttribute('class', 'hatch-bg');
				bgRect.setAttribute('x', '0');
				bgRect.setAttribute('y', '0');
				bgRect.setAttribute('stroke', 'none');
				pattern.appendChild(bgRect);
				var pathEl = document.createElementNS(ns, 'path');
				pathEl.setAttribute('class', 'hatch-line');
				pathEl.setAttribute('fill', 'none');
				pattern.appendChild(pathEl);
				defs.appendChild(pattern);
			}
			pattern.setAttribute('width', psize);
			pattern.setAttribute('height', psize);
			var rectNode = pattern.querySelector('.hatch-bg');
			rectNode.setAttribute('width', psize);
			rectNode.setAttribute('height', psize);
			rectNode.setAttribute('fill', 'hsla(' + hue + ', 85%, 65%, 0.24)');
			var hatchPath = pattern.querySelector('.hatch-line');
			hatchPath.setAttribute(
				'd',
				'M ' + (-0.1 * psize) + ',' + (0.1 * psize) +
				' l ' + (0.2 * psize) + ',' + (-0.2 * psize) +
				' M 0,' + psize +
				' l ' + psize + ',' + (-psize) +
				' M ' + (0.9 * psize) + ',' + (1.1 * psize) +
				' l ' + (0.2 * psize) + ',' + (-0.2 * psize)
			);
			hatchPath.setAttribute('stroke', 'hsla(' + hue + ', 90%, 75%, 0.55)');
			hatchPath.setAttribute('stroke-width', strokeW);
		}

		function displayNest(n) {
			var display = document.querySelector('#nestdisplay');
			if (!display) return;
			if (!hasPlacements(n)) {
				renderNestEmptyState(DeepNest.working);
				return;
			}

			var ns = 'http://www.w3.org/2000/svg';
			// Clear any previous empty state before creating/reusing #nestsvg with 4 fixed layers
			var svg = display.querySelector('#nestsvg');
			if (!svg) {
				display.innerHTML = '';
				svg = document.createElementNS(ns, 'svg');
				svg.setAttribute('id', 'nestsvg');
				svg.setAttribute('role', 'img');
				var defsInit = document.createElementNS(ns, 'defs');
				defsInit.setAttribute('id', 'nestdefs');
				var sheetsInit = document.createElementNS(ns, 'g');
				sheetsInit.setAttribute('id', 'nestsheets');
				var partsInit = document.createElementNS(ns, 'g');
				partsInit.setAttribute('id', 'nestparts');
				var mergedInit = document.createElementNS(ns, 'g');
				mergedInit.setAttribute('id', 'nestmerged');
				svg.appendChild(defsInit);
				svg.appendChild(sheetsInit);
				svg.appendChild(partsInit);
				svg.appendChild(mergedInit);
				display.appendChild(svg);
			}

			var defs = svg.querySelector('#nestdefs');
			var sheetsLayer = svg.querySelector('#nestsheets');
			var partsLayer = svg.querySelector('#nestparts');
			var mergedLayer = svg.querySelector('#nestmerged');

			sheetsLayer.querySelectorAll('.sheet').forEach(function (s) { s.classList.remove('active'); });
			partsLayer.querySelectorAll('.part').forEach(function (p) { p.classList.remove('active'); });
			mergedLayer.innerHTML = '';

			var totalParts = Math.max(1, DeepNest.parts.length);
			var maxSheetDim = 0;
			for (var mi = 0; mi < n.placements.length; mi++) {
				var spm = DeepNest.parts[n.placements[mi].sheet];
				if (spm && spm.bounds) {
					if (spm.bounds.width > maxSheetDim) maxSheetDim = spm.bounds.width;
					if (spm.bounds.height > maxSheetDim) maxSheetDim = spm.bounds.height;
				}
			}
			var psize = Math.max(0.001, (maxSheetDim || 100) / 90);
			var strokeW = psize * 0.09;

			var svgwidth = 0;
			var svgheight = 0;
			var placedCount = 0;
			var renderedSheets = 0;

			n.placements.forEach(function (s, idx) {
				var sheetPart = DeepNest.parts[s.sheet];
				if (!sheetPart) return;
				renderedSheets++;
				var sheetbounds = sheetPart.bounds;
				var groupEl = sheetsLayer.querySelector('#sheet' + s.sheetid);

				if (!groupEl) {
					groupEl = document.createElementNS(ns, 'g');
					groupEl.setAttribute('id', 'sheet' + s.sheetid);
					groupEl.setAttribute('data-index', s.sheetid);
					sheetPart.svgelements.forEach(function (el, index) {
						var node = el.cloneNode(false);
						var tag = node.tagName ? node.tagName.toLowerCase() : '';
						if (tag !== 'image') {
							node.removeAttribute('style');
							node.removeAttribute('fill');
							node.removeAttribute('stroke');
							node.removeAttribute('class');
							if (index === 0) {
								node.setAttribute('class', 'sheet-outer');
							} else if (isClosedSvgElement(el)) {
								node.setAttribute('class', 'sheet-hole');
							} else {
								node.setAttribute('class', 'sheet-detail');
							}
						}
						groupEl.appendChild(node);
					});
					sheetsLayer.appendChild(groupEl);
				}

				groupEl.setAttribute('class', 'sheet active');
				groupEl.setAttribute('transform', 'translate(' + (-sheetbounds.x) + ' ' + (svgheight - sheetbounds.y) + ')');
				if (svgwidth < sheetbounds.width) svgwidth = sheetbounds.width;

				s.sheetplacements.forEach(function (p) {
					var part = DeepNest.parts[p.source];
					if (!part) return;
					placedCount++;

					var hatchId = 'part' + p.source + 'hatch';
					var hue = Math.round((360 * (p.source / totalParts)) % 360);
					upsertHatchPattern(defs, hatchId, hue, psize, strokeW);

					var partEl = partsLayer.querySelector('#part' + p.id);
					if (partEl && partEl.getAttribute('data-source') !== String(p.source)) {
						partEl.remove();
						partEl = null;
					}
					if (!partEl) {
						partEl = document.createElementNS(ns, 'g');
						partEl.setAttribute('id', 'part' + p.id);
						partEl.setAttribute('data-source', String(p.source));
						part.svgelements.forEach(function (el, index) {
							var node = el.cloneNode(false);
							var tag = node.tagName ? node.tagName.toLowerCase() : '';
							if (tag !== 'image') {
								node.removeAttribute('style');
								node.removeAttribute('fill');
								node.removeAttribute('stroke');
								node.removeAttribute('class');
								if (index === 0) {
									node.setAttribute('class', 'part-outer');
									node.setAttribute('fill', 'url(#' + hatchId + ')');
									node.setAttribute('fill-opacity', '1');
								} else if (isClosedSvgElement(el)) {
									node.setAttribute('class', 'part-hole');
								} else {
									node.setAttribute('class', 'part-detail');
								}
							}
							partEl.appendChild(node);
						});
						partsLayer.appendChild(partEl);
					} else {
						partsLayer.appendChild(partEl);
					}

					partEl.setAttribute('class', 'part active');
					partEl.setAttribute('transform', 'translate(' + (p.x - sheetbounds.x) + ' ' + (p.y + svgheight - sheetbounds.y) + ') rotate(' + p.rotation + ')');

					if (p.mergedSegments && p.mergedSegments.length > 0) {
						for (var i = 0; i < p.mergedSegments.length; i++) {
							var s1 = p.mergedSegments[i][0];
							var s2 = p.mergedSegments[i][1];
							var line = document.createElementNS(ns, 'line');
							line.setAttribute('class', 'merged');
							line.setAttribute('x1', s1.x - sheetbounds.x);
							line.setAttribute('x2', s2.x - sheetbounds.x);
							line.setAttribute('y1', s1.y + svgheight - sheetbounds.y);
							line.setAttribute('y2', s2.y + svgheight - sheetbounds.y);
							mergedLayer.appendChild(line);
						}
					}
				});

				svgheight += sheetbounds.height;
				if (idx < n.placements.length - 1) {
					svgheight += Math.max(svgwidth * 0.04, sheetbounds.height * 0.08);
				}
			});

			if (mergedLineTimer) clearTimeout(mergedLineTimer);
			mergedLineTimer = setTimeout(function () {
				var curSvg = document.querySelector('#nestsvg');
				if (curSvg) {
					curSvg.querySelectorAll('.merged').forEach(function (m) {
						m.classList.add('active');
					});
				}
			}, 300);

			var totalPartInstances = 0;
			for (var ti = 0; ti < DeepNest.parts.length; ti++) {
				if (!DeepNest.parts[ti].sheet) {
					totalPartInstances += Math.max(1, Math.floor(Number(DeepNest.parts[ti].quantity) || 1));
				}
			}

			var pad = Math.max(svgwidth, svgheight) * 0.025;
			svg.removeAttribute('width');
			svg.removeAttribute('height');
			svg.setAttribute('class', renderedSheets <= 1 ? 'single-sheet' : 'multi-sheet');
			svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
			svg.setAttribute('viewBox', (-pad) + ' ' + (-pad) + ' ' + (Math.max(1, svgwidth) + pad * 2) + ' ' + (Math.max(1, svgheight) + pad * 2));
			svg.setAttribute(
				'aria-label',
				'Pré-visualização do encaixe: ' + placedCount + ' de ' + totalPartInstances +
				(placedCount === 1 ? ' peça posicionada em ' : ' peças posicionadas em ') +
				renderedSheets + (renderedSheets === 1 ? ' chapa.' : ' chapas.')
			);
		}

		nestRactive.on('selectnest', function (_e, n) {
			for (var i = 0; i < DeepNest.nests.length; i++) {
				DeepNest.nests[i].selected = false;
			}
			n.selected = true;
			nestRactive.update('nests');
			displayNest(n);
			setExportEnabled(hasPlacements(n));
		});

		// === Nesting Error Listener ===
		api.onNestError(function (payload) {
			if (payload && payload.message && inNestView) {
				message('Erro no cálculo de encaixe: ' + payload.message, true);
			}
		});

		// === Start / Stop / Back Lifecycle (Immediate, zero fake timeouts!) ===
		var stopBtn = document.querySelector('#stopnest');
		var backBtn = document.querySelector('#back');
		var nestLive = document.querySelector('#nest-live');
		var lastLiveAnnounce = 0;

		function announceNestUpdate(n) {
			if (!nestLive || !n) return;
			var now = Date.now();
			if (now - lastLiveAnnounce < 2000) return;
			lastLiveAnnounce = now;
			var sheetsUsed = n.placements ? n.placements.length : 0;
			var placedCount = 0;
			if (n.placements) {
				for (var i = 0; i < n.placements.length; i++) {
					placedCount += n.placements[i].sheetplacements.length;
				}
			}
			nestLive.textContent = 'Novo melhor aproveitamento: ' + placedCount + (placedCount === 1 ? ' peça posicionada' : ' peças posicionadas') + ' em ' + sheetsUsed + (sheetsUsed === 1 ? ' chapa.' : ' chapas.');
		}

		function startNest(resume) {
			if (DeepNest.parts.length === 0) {
				message('Importe pelo menos uma peça antes de iniciar o encaixe.', false);
				return;
			}
			var hasSheet = false;
			var hasPart = false;
			for (var i = 0; i < DeepNest.parts.length; i++) {
				if (DeepNest.parts[i].sheet) hasSheet = true;
				else hasPart = true;
			}
			if (!hasSheet) {
				message('Marque pelo menos uma peça como Chapa antes de iniciar.', false);
				return;
			}
			if (!hasPart) {
				message('Deixe pelo menos uma peça desmarcada como Chapa para que ela possa ser encaixada.', false);
				return;
			}

			inNestView = true;
			setView('nest');
			setProgress(0);

			stopBtn.classList.remove('start');
			stopBtn.classList.add('stop');
			stopBtn.textContent = 'Parar encaixe';
			stopBtn.disabled = false;
			stopBtn.setAttribute('aria-busy', 'false');

			if (!resume && DeepNest.nests.length === 0) {
				setExportEnabled(false);
				renderNestEmptyState(true);
			}

			var displayCallback = function (emptyPayload) {
				if (!inNestView) return;
				if (DeepNest.nests.length === 0) {
					if (emptyPayload && !hasPlacements(emptyPayload)) {
						renderNestEmptyState(false);
					}
					return;
				}
				var selected = DeepNest.nests.filter(function (n) { return n.selected; });
				if (selected.length === 0 || (DeepNest.nests.length > 1 && DeepNest.nests[1].selected)) {
					DeepNest.nests.forEach(function (n) { n.selected = false; });
					DeepNest.nests[0].selected = true;
					displayNest(DeepNest.nests[0]);
					setExportEnabled(hasPlacements(DeepNest.nests[0]));
					announceNestUpdate(DeepNest.nests[0]);
				}
				nestRactive.update('nests');
			};

			DeepNest.start(setProgress, displayCallback, { resume: !!resume });
		}

		homeContent.addEventListener('click', function (e) {
			if (e.target.closest('#startnest')) {
				startNest(false);
			}
		});

		stopBtn.addEventListener('click', async function () {
			if (stopBtn.disabled) return;

			if (stopBtn.classList.contains('stop')) {
				stopBtn.disabled = true;
				stopBtn.setAttribute('aria-busy', 'true');
				stopBtn.textContent = 'Parando…';
				try {
					await DeepNest.stop();
				} finally {
					setProgress(-1);
					stopBtn.classList.remove('stop');
					stopBtn.classList.add('start');
					stopBtn.textContent = 'Iniciar encaixe';
					stopBtn.disabled = false;
					stopBtn.setAttribute('aria-busy', 'false');
					if (nestLive) nestLive.textContent = 'Cálculo de encaixe pausado.';
				}
			} else {
				startNest(true);
			}
		});

		backBtn.addEventListener('click', async function () {
			inNestView = false;
			if (mergedLineTimer) {
				clearTimeout(mergedLineTimer);
				mergedLineTimer = null;
			}
			setExportEnabled(false);
			setProgress(-1);
			setView('home');

			await DeepNest.reset();
			nestRactive.update('nests');
			var display = document.querySelector('#nestdisplay');
			if (display) display.innerHTML = '';

			stopBtn.classList.remove('start');
			stopBtn.classList.add('stop');
			stopBtn.textContent = 'Parar encaixe';
			stopBtn.disabled = false;
			stopBtn.setAttribute('aria-busy', 'false');

			if (typeof flushDeferredUpdateToast === 'function') {
				flushDeferredUpdateToast();
			}
		});

		// === Export Dropdown (Click + Keyboard + Hover) ===
		var exportWrapper = document.querySelector('#export_wrapper');
		var exportBtn = document.querySelector('#export');
		var exportMenu = document.querySelector('#export_menu');
		var exportSvgBtn = document.querySelector('#exportsvg');
		var exportDxfBtn = document.querySelector('#exportdxf');

		function closeExportMenu(restoreFocus) {
			exportWrapper.classList.remove('open');
			exportBtn.setAttribute('aria-expanded', 'false');
			exportMenu.hidden = true;
			if (restoreFocus) exportBtn.focus();
		}

		function openExportMenu(focusFirst) {
			if (exportBtn.disabled) return;
			exportWrapper.classList.add('open');
			exportBtn.setAttribute('aria-expanded', 'true');
			exportMenu.hidden = false;
			if (focusFirst) exportSvgBtn.focus();
		}

		exportBtn.addEventListener('click', function (e) {
			e.stopPropagation();
			if (exportBtn.disabled) return;
			if (exportWrapper.classList.contains('open')) closeExportMenu(false);
			else openExportMenu(false);
		});

		exportBtn.addEventListener('keydown', function (e) {
			if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
				e.preventDefault();
				openExportMenu(true);
			}
		});

		exportMenu.addEventListener('keydown', function (e) {
			var items = [exportSvgBtn, exportDxfBtn];
			var idx = items.indexOf(document.activeElement);
			if (e.key === 'ArrowDown') {
				e.preventDefault();
				items[(idx + 1) % items.length].focus();
			} else if (e.key === 'ArrowUp') {
				e.preventDefault();
				items[(idx - 1 + items.length) % items.length].focus();
			} else if (e.key === 'Tab') {
				closeExportMenu(false);
			}
		});

		document.addEventListener('click', function (e) {
			if (exportWrapper.classList.contains('open') && !exportWrapper.contains(e.target)) {
				closeExportMenu(false);
			}
		});

		function exportNest(n, dxf) {
			var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
			var svgwidth = 0;
			var svgheight = 0;

			n.placements.forEach(function (s, idx) {
				var sheetPart = DeepNest.parts[s.sheet];
				if (!sheetPart) return;
				var group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
				svg.appendChild(group);

				var sheetbounds = sheetPart.bounds;
				group.setAttribute('transform', 'translate(' + (-sheetbounds.x) + ' ' + (svgheight - sheetbounds.y) + ')');
				if (svgwidth < sheetbounds.width) svgwidth = sheetbounds.width;

				s.sheetplacements.forEach(function (p) {
					var part = DeepNest.parts[p.source];
					if (!part) return;
					var partgroup = document.createElementNS('http://www.w3.org/2000/svg', 'g');

					part.svgelements.forEach(function (el) {
						var node = el.cloneNode(false);
						// Fixed typo: node.tagName (was n.tagName!)
						if (node.tagName === 'image') {
							var relpath = node.getAttribute('data-href');
							if (relpath) {
								node.setAttribute('href', relpath);
							}
							node.removeAttribute('data-href');
						}
						partgroup.appendChild(node);
					});

					group.appendChild(partgroup);
					partgroup.setAttribute('transform', 'translate(' + p.x + ' ' + p.y + ') rotate(' + p.rotation + ')');
				});

				svgheight += sheetbounds.height;
				if (idx < n.placements.length - 1) {
					svgheight += 0.1 * sheetbounds.height;
				}
			});

			var scale = Number(getSetting('scale')) || 72;
			if (dxf) {
				scale /= Number(getSetting('dxfExportScale')) || 72;
			}
			var units = getSetting('units');
			scale /= getUnitFactor(units);
			var svgUnit = getSvgUnitSuffix(units);

			svg.setAttribute('width', (svgwidth / scale) + svgUnit);
			svg.setAttribute('height', (svgheight / scale) + svgUnit);
			svg.setAttribute('viewBox', '0 0 ' + svgwidth + ' ' + svgheight);

			if (getSetting('mergeLines') && n.mergedLength > 0) {
				SvgParser.applyTransform(svg);
				SvgParser.flatten(svg);
				SvgParser.splitLines(svg);
				SvgParser.mergeOverlap(svg, 0.1 * (Number(getSetting('curveTolerance')) || 0.3));
				SvgParser.mergeLines(svg);

				var elements = Array.prototype.slice.call(svg.children);
				elements.forEach(function (el) {
					if (el.tagName !== 'g' && el.tagName !== 'image') {
						el.setAttribute('fill', 'none');
						el.setAttribute('stroke', '#000000');
					}
				});
			}

			return (new XMLSerializer()).serializeToString(svg);
		}

		async function handleExport(format) {
			closeExportMenu(false);
			if (exportInFlight || exportBtn.disabled) return;
			var selected = DeepNest.nests.filter(function (n) { return n.selected; });
			if (selected.length === 0 || !hasPlacements(selected[selected.length - 1])) {
				message('Ainda não há um encaixe pronto para exportar.', false);
				return;
			}

			var nestObj = selected[selected.length - 1];
			var svgContent;
			try {
				svgContent = exportNest(nestObj, format === 'dxf');
			} catch (err) {
				message('Não foi possível gerar o arquivo de exportação: ' + err.message, true);
				return;
			}

			exportInFlight = true;
			exportBtn.disabled = true;
			exportBtn.classList.add('spinner');
			exportBtn.setAttribute('aria-busy', 'true');
			exportBtn.textContent = 'Exportando…';

			try {
				var res = await api.saveExportFile({ format: format, svgContent: svgContent });
				if (res && !res.canceled) {
					if (res.error) {
						message(res.error, true);
					} else if (res.saved) {
						message('Arquivo "' + res.filename + '" exportado com sucesso.', false);
					}
				}
			} catch (err) {
				message('Falha na exportação: ' + (err && err.message ? err.message : err), true);
			} finally {
				exportInFlight = false;
				exportBtn.classList.remove('spinner');
				exportBtn.setAttribute('aria-busy', 'false');
				exportBtn.textContent = 'Exportar';
				var curSelected = DeepNest.nests.filter(function (n) { return n.selected; });
				setExportEnabled(inNestView && curSelected.length > 0 && hasPlacements(curSelected[curSelected.length - 1]));
			}
		}

		exportSvgBtn.addEventListener('click', function () { handleExport('svg'); });
		exportDxfBtn.addEventListener('click', function () { handleExport('dxf'); });

		// === Global Keyboard Guards (Backspace/Delete + Layered Escape) ===
		document.body.addEventListener('keydown', function (e) {
			if (e.key === 'Escape') {
				if (exportWrapper && exportWrapper.classList.contains('open')) {
					e.preventDefault();
					closeExportMenu(true);
					return;
				}
				var rectDlg = document.querySelector('#rectangledialog');
				if (rectDlg && !rectDlg.hidden) {
					e.preventDefault();
					closeRectangleDialog(true);
					return;
				}
				if (messageWrapper && messageWrapper.classList.contains('active')) {
					e.preventDefault();
					hideMessage();
					return;
				}
				return;
			}

			var target = e.target;
			var tag = target && target.tagName;
			var inEditable = (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (target && target.isContentEditable));
			var onHomeView = mainView.classList.contains('active');
			var homePage = document.querySelector('#home');
			var homeVisible = !!(homePage && homePage.classList.contains('active') && !homePage.hidden);
			var rectOpen = document.querySelector('#rectangledialog');
			var rectVisible = !!(rectOpen && !rectOpen.hidden);

			// Ctrl+D / Cmd+D duplicates selected part(s)
			if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key && e.key.toLowerCase() === 'd') {
				if (inEditable || !onHomeView || !homeVisible || rectVisible) return;
				if (!DeepNest.parts.some(function (p) { return p.selected; })) return;
				e.preventDefault();
				duplicateParts(true);
				return;
			}

			// Ctrl+0 / Cmd+0 fits all objects in active import view
			if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === '0' || e.code === 'Digit0')) {
				if (inEditable || !onHomeView || !homeVisible || rectVisible) return;
				var activeIm = getActiveImport();
				if (!activeIm || !activeIm.zoom) return;
				e.preventDefault();
				if (e.repeat) return;
				fitActiveObjects(true);
				return;
			}

			if (e.key !== 'Backspace' && e.key !== 'Delete') return;

			if (inEditable || !onHomeView || !homeVisible || rectVisible) {
				return;
			}
			if (!DeepNest.parts.some(function (p) { return p.selected; })) return;

			e.preventDefault();
			deleteParts();
		});

		// === Updates UI (GitHub Releases) ===
		var updatesSection = document.querySelector('#updates-section');
		var updateJumpBanner = document.querySelector('#update-jump-banner');
		var updateJumpText = document.querySelector('#update-jump-text');
		var updateJumpBtn = document.querySelector('#update-jump-btn');
		var updateCurrentVersionEl = document.querySelector('#update-current-version');
		var updateLastCheckedEl = document.querySelector('#update-last-checked');
		var updateStatusBox = document.querySelector('#update-status');
		var updateStatusTitle = document.querySelector('#update-status-title');
		var updateStatusDetail = document.querySelector('#update-status-detail');
		var updateProgressWrap = document.querySelector('#update-progress');
		var updateProgressBar = document.querySelector('#update-progressbar');
		var updateProgressFill = document.querySelector('#update-progress-fill');
		var updateProgressPercent = document.querySelector('#update-progress-percent');
		var updateProgressDetail = document.querySelector('#update-progress-detail');
		var updatePrimaryBtn = document.querySelector('#update-primary-btn');
		var updateSecondaryBtn = document.querySelector('#update-secondary-btn');
		var updateLive = document.querySelector('#update-live');
		var configTabBtn = document.querySelector('#config_tab');
		var configPage = document.querySelector('#config');

		var currentUpdateState = null;
		var notifiedAvailableVersions = new Set();
		var announcedDownloadMilestones = new Set();
		var lastAnnouncedLiveStatus = '';
		var deferredDownloadedToastVersion = null;
		var updateActionPending = false;

		function formatBytesPtBr(bytes) {
			var n = Number(bytes);
			if (!Number.isFinite(n) || n <= 0) return '0 B';
			if (n < 1024) return Math.round(n) + ' B';
			if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KB';
			return (n / (1024 * 1024)).toFixed(1).replace('.', ',') + ' MB';
		}

		function formatLastCheckedPtBr(ts) {
			if (!ts || !Number.isFinite(Number(ts))) {
				return 'Nenhuma verificação realizada ainda.';
			}
			try {
				var d = new Date(Number(ts));
				var now = new Date();
				var timeFmt = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', hour12: false });
				var dayKey = function (dt) {
					return dt.getFullYear() + '-' + dt.getMonth() + '-' + dt.getDate();
				};
				if (dayKey(d) === dayKey(now)) {
					return 'Última verificação: hoje às ' + timeFmt.format(d);
				}
				var yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
				if (dayKey(d) === dayKey(yesterday)) {
					return 'Última verificação: ontem às ' + timeFmt.format(d);
				}
				var dateFmt = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });
				return 'Última verificação: ' + dateFmt.format(d) + ' às ' + timeFmt.format(d);
			} catch (_err) {
				return 'Verificado recentemente.';
			}
		}

		function isConfigPageActive() {
			return !!(mainView && mainView.classList.contains('active') && configPage && configPage.classList.contains('active') && !configPage.hidden);
		}

		function announceUpdateLive(text, isAlert) {
			if (!updateLive || !text) return;
			updateLive.setAttribute('role', isAlert ? 'alert' : 'status');
			updateLive.setAttribute('aria-live', isAlert ? 'assertive' : 'polite');
			updateLive.textContent = '';
			window.requestAnimationFrame(function () {
				updateLive.textContent = text;
			});
		}

		function flushDeferredUpdateToast() {
			if (deferredDownloadedToastVersion && !inNestView) {
				var v = deferredDownloadedToastVersion;
				deferredDownloadedToastVersion = null;
				if (!isConfigPageActive()) {
					message('Atualização ' + v + ' pronta para instalar em Configurações.', false);
				}
			}
		}

		function renderUpdateState(state) {
			if (!state || !updatesSection) return;
			var prevStatus = currentUpdateState ? currentUpdateState.status : 'idle';
			currentUpdateState = state;

			var status = state.status || 'idle';
			var curVer = state.currentVersion || (initData && initData.version) || '2.3.0';
			var newVer = state.availableVersion || '';
			var isPortable = state.distribution === 'portable';
			var isDev = state.distribution === 'dev';
			var isBusy = (status === 'checking' || status === 'downloading' || status === 'installing');
			var isActionable = (status === 'available-auto' || status === 'available-manual' || status === 'downloading' || status === 'downloaded');

			// Version chip + last checked
			if (updateCurrentVersionEl) {
				updateCurrentVersionEl.textContent = isPortable ? (curVer + ' (portátil)') : curVer;
			}
			if (updateLastCheckedEl) {
				updateLastCheckedEl.textContent = formatLastCheckedPtBr(state.lastCheckedAt);
			}

			// Section busy flag
			updatesSection.setAttribute('aria-busy', isBusy ? 'true' : 'false');

			// Sidebar badge + dynamic aria-label/title
			if (configTabBtn) {
				configTabBtn.classList.toggle('has-update', isActionable);
				if (status === 'downloaded') {
					var labelReady = newVer
						? 'Configurações — atualização ' + newVer + ' pronta para instalar'
						: 'Configurações — atualização pronta para instalar';
					configTabBtn.setAttribute('aria-label', labelReady);
					configTabBtn.setAttribute('title', labelReady);
				} else if (isActionable) {
					var labelAvail = newVer
						? 'Configurações — atualização ' + newVer + ' disponível'
						: 'Configurações — atualização disponível';
					configTabBtn.setAttribute('aria-label', labelAvail);
					configTabBtn.setAttribute('title', labelAvail);
				} else {
					configTabBtn.setAttribute('aria-label', 'Configurações');
					configTabBtn.setAttribute('title', 'Configurações');
				}
			}

			// Top conditional jump banner
			if (updateJumpBanner && updateJumpText) {
				if (isActionable) {
					updateJumpBanner.hidden = false;
					updateJumpBanner.setAttribute('data-tone', status === 'downloaded' ? 'success' : 'info');
					if (status === 'downloaded') {
						updateJumpText.textContent = newVer
							? 'Atualização ' + newVer + ' pronta para instalar.'
							: 'Atualização pronta para instalar.';
					} else if (status === 'downloading') {
						var pctBanner = Math.round(Number(state.progress && state.progress.percent) || 0);
						updateJumpText.textContent = 'Baixando atualização… ' + pctBanner + '%';
					} else {
						updateJumpText.textContent = newVer
							? 'Nova versão ' + newVer + ' disponível.'
							: 'Nova versão disponível.';
					}
				} else {
					updateJumpBanner.hidden = true;
				}
			}

			// Status box + buttons
			var tone = 'neutral';
			var loading = false;
			var titleText = 'Versão ' + curVer + ' instalada.';
			var detailText = '';
			var primaryLabel = 'Buscar atualizações';
			var primaryAriaLabel = null;
			var primaryDisabled = false;
			var secondaryLabel = '';
			var secondaryAriaLabel = null;
			var showProgress = false;

			switch (status) {
				case 'idle':
					tone = 'neutral';
					titleText = 'Versão ' + curVer + ' instalada.';
					detailText = state.lastCheckedAt ? '' : 'Clique em Buscar atualizações para verificar o GitHub Releases.';
					primaryLabel = 'Buscar atualizações';
					break;
				case 'checking':
					tone = 'neutral';
					loading = true;
					titleText = 'Verificando se há atualizações disponíveis…';
					primaryLabel = 'Verificando…';
					primaryDisabled = true;
					break;
				case 'up-to-date':
					tone = 'success';
					titleText = 'O AnonyNesting já está na versão mais recente (' + curVer + ').';
					primaryLabel = 'Buscar atualizações';
					break;
				case 'available-auto':
					tone = 'info';
					titleText = 'Nova versão ' + newVer + ' disponível.';
					detailText = 'Baixe a atualização para instalar ao reiniciar.';
					primaryLabel = 'Baixar atualização';
					secondaryLabel = 'Ver novidades da versão';
					secondaryAriaLabel = newVer
						? 'Ver novidades da versão ' + newVer + ' no GitHub (abre no navegador)'
						: 'Ver novidades da versão no GitHub (abre no navegador)';
					break;
				case 'available-manual':
					tone = 'info';
					titleText = 'Nova versão ' + newVer + ' disponível.';
					detailText = isPortable
						? 'No modo portátil, baixe o novo executável diretamente no GitHub.'
						: (isDev
							? 'Em modo de desenvolvimento, baixe a nova versão pelo GitHub.'
							: 'Baixe o novo executável diretamente na página de Releases do GitHub.');
					primaryLabel = 'Baixar no GitHub';
					primaryAriaLabel = 'Baixar no GitHub (abre no navegador)';
					secondaryLabel = 'Verificar novamente';
					break;
				case 'downloading':
					tone = 'info';
					loading = true;
					showProgress = true;
					var prog = state.progress || {};
					var totalBytes = Number(prog.total) || 0;
					var transferredBytes = Number(prog.transferred) || 0;
					var rawPct = Number(prog.percent);
					var pctInt = Number.isFinite(rawPct) ? Math.min(100, Math.max(0, Math.round(rawPct))) : 0;
					titleText = 'Baixando versão ' + newVer + '…';
					detailText = totalBytes > 0
						? pctInt + '% (' + formatBytesPtBr(transferredBytes) + ' de ' + formatBytesPtBr(totalBytes) + ')'
						: (transferredBytes > 0 ? formatBytesPtBr(transferredBytes) + ' recebidos' : '');
					primaryLabel = 'Baixando…';
					primaryDisabled = true;
					secondaryLabel = 'Cancelar download';
					break;
				case 'downloaded':
					tone = 'success';
					titleText = 'Atualização ' + newVer + ' pronta para instalar.';
					detailText = 'Reinicie o AnonyNesting para aplicar; suas configurações serão mantidas.';
					primaryLabel = 'Reiniciar e instalar';
					secondaryLabel = 'Ver novidades da versão';
					secondaryAriaLabel = newVer
						? 'Ver novidades da versão ' + newVer + ' no GitHub (abre no navegador)'
						: 'Ver novidades da versão no GitHub (abre no navegador)';
					break;
				case 'installing':
					tone = 'info';
					loading = true;
					titleText = 'Preparando reinício para instalar…';
					primaryLabel = 'Reiniciando…';
					primaryDisabled = true;
					break;
				case 'offline':
					tone = 'danger';
					titleText = state.errorMessage || 'Sem conexão com a internet. Verifique sua rede e tente novamente.';
					primaryLabel = 'Tentar novamente';
					break;
				case 'rate-limit':
					tone = 'danger';
					titleText = state.errorMessage || 'Limite temporário de consultas atingido. Aguarde alguns minutos e tente novamente.';
					primaryLabel = 'Tentar novamente';
					secondaryLabel = 'Baixar no GitHub';
					secondaryAriaLabel = 'Baixar no GitHub (abre no navegador)';
					break;
				case 'error':
					tone = 'danger';
					titleText = state.errorMessage || 'Não foi possível verificar atualizações agora. Tente novamente em instantes.';
					primaryLabel = state.errorPhase === 'download' ? 'Tentar novamente' : 'Tentar novamente';
					secondaryLabel = 'Baixar no GitHub';
					secondaryAriaLabel = 'Baixar no GitHub (abre no navegador)';
					break;
			}

			if (updateStatusBox) {
				updateStatusBox.setAttribute('data-tone', tone);
				updateStatusBox.setAttribute('data-loading', loading ? 'true' : 'false');
			}
			if (updateStatusTitle) {
				updateStatusTitle.textContent = titleText;
			}
			if (updateStatusDetail) {
				if (detailText) {
					updateStatusDetail.textContent = detailText;
					updateStatusDetail.hidden = false;
				} else {
					updateStatusDetail.textContent = '';
					updateStatusDetail.hidden = true;
				}
			}

			// Progress bar
			if (updateProgressWrap && updateProgressBar && updateProgressFill && updateProgressPercent && updateProgressDetail) {
				if (showProgress) {
					updateProgressWrap.hidden = false;
					var p = state.progress || {};
					var tot = Number(p.total) || 0;
					var tr = Number(p.transferred) || 0;
					var bps = Number(p.bytesPerSecond) || 0;
					var pct = Number.isFinite(Number(p.percent)) ? Math.min(100, Math.max(0, Math.round(Number(p.percent)))) : 0;

					if (tot > 0) {
						updateProgressBar.classList.remove('is-indeterminate');
						updateProgressBar.setAttribute('aria-valuenow', String(pct));
						updateProgressBar.setAttribute('aria-valuetext', pct + '% concluído, ' + formatBytesPtBr(tr) + ' de ' + formatBytesPtBr(tot));
						updateProgressFill.style.width = pct + '%';
						updateProgressPercent.textContent = pct + '%';
						var speedTxt = bps > 0 ? formatBytesPtBr(bps) + '/s' : '';
						updateProgressDetail.textContent = formatBytesPtBr(tr) + ' de ' + formatBytesPtBr(tot) + (speedTxt ? ' • ' + speedTxt : '');
					} else {
						updateProgressBar.classList.add('is-indeterminate');
						updateProgressBar.removeAttribute('aria-valuenow');
						updateProgressBar.setAttribute('aria-valuetext', tr > 0 ? 'Baixando atualização, ' + formatBytesPtBr(tr) + ' recebidos' : 'Baixando atualização');
						updateProgressFill.style.width = '';
						updateProgressPercent.textContent = 'Baixando…';
						updateProgressDetail.textContent = tr > 0 ? formatBytesPtBr(tr) + ' recebidos' : '';
					}
				} else {
					updateProgressWrap.hidden = true;
					updateProgressBar.classList.remove('is-indeterminate');
					updateProgressFill.style.width = '0%';
				}
			}

			// Primary persistent button (never native disabled to avoid ejecting keyboard focus)
			if (updatePrimaryBtn) {
				updatePrimaryBtn.textContent = primaryLabel;
				updatePrimaryBtn.setAttribute('aria-disabled', primaryDisabled ? 'true' : 'false');
				updatePrimaryBtn.setAttribute('aria-busy', isBusy ? 'true' : 'false');
				updatePrimaryBtn.classList.toggle('is-busy', isBusy);
				if (primaryAriaLabel) {
					updatePrimaryBtn.setAttribute('aria-label', primaryAriaLabel);
				} else {
					updatePrimaryBtn.removeAttribute('aria-label');
				}
			}

			// Secondary contextual button
			if (updateSecondaryBtn) {
				if (secondaryLabel) {
					updateSecondaryBtn.textContent = secondaryLabel;
					updateSecondaryBtn.hidden = false;
					if (secondaryAriaLabel) {
						updateSecondaryBtn.setAttribute('aria-label', secondaryAriaLabel);
					} else {
						updateSecondaryBtn.removeAttribute('aria-label');
					}
				} else {
					updateSecondaryBtn.hidden = true;
					updateSecondaryBtn.textContent = '';
					updateSecondaryBtn.removeAttribute('aria-label');
				}
			}

			// Screen reader announcements (#update-live) — throttled on download milestones
			if (status !== prevStatus) {
				if (status === 'checking' && state.source !== 'auto') {
					announceUpdateLive('Verificando atualizações…', false);
				} else if (status === 'up-to-date' && state.source !== 'auto') {
					announceUpdateLive('O AnonyNesting já está na versão mais recente (' + curVer + ').', false);
				} else if (status === 'available-auto') {
					announceUpdateLive('Nova versão ' + newVer + ' disponível para download.', false);
				} else if (status === 'available-manual') {
					announceUpdateLive('Nova versão ' + newVer + ' disponível para download no GitHub.', false);
				} else if (status === 'downloading') {
					announcedDownloadMilestones.clear();
					announceUpdateLive('Iniciando download da atualização ' + newVer + '.', false);
				} else if (status === 'downloaded') {
					announceUpdateLive('Download concluído. Atualização ' + newVer + ' pronta para instalar.', false);
				} else if ((status === 'offline' || status === 'rate-limit' || status === 'error') && state.source !== 'auto') {
					announceUpdateLive(titleText, true);
				}
				lastAnnouncedLiveStatus = status;
			} else if (status === 'downloading' && state.progress && Number(state.progress.total) > 0) {
				var pctMilestone = Math.floor(Number(state.progress.percent) || 0);
				[25, 50, 75].forEach(function (m) {
					if (pctMilestone >= m && !announcedDownloadMilestones.has(m)) {
						announcedDownloadMilestones.add(m);
						announceUpdateLive('Download da atualização em ' + m + '%.', false);
					}
				});
			}

			// One-time non-blocking toast on background detection (never in #config or #nest)
			if (status === 'available-auto' || status === 'available-manual') {
				if (state.source === 'auto' && newVer && !notifiedAvailableVersions.has(newVer)) {
					notifiedAvailableVersions.add(newVer);
					if (!isConfigPageActive() && !inNestView) {
						message('Nova versão ' + newVer + ' disponível em Configurações.', false);
					}
				}
			} else if (status === 'downloaded' && prevStatus !== 'downloaded') {
				if (inNestView) {
					deferredDownloadedToastVersion = newVer || curVer;
				} else if (!isConfigPageActive()) {
					message('Atualização ' + newVer + ' pronta para instalar em Configurações.', false);
				}
			}
		}

		if (updatesSection) {
			updatesSection.addEventListener('mouseenter', function () {
				showExplain('autoCheckUpdates');
			});
			updatesSection.addEventListener('mouseleave', function () {
				if (focusedExplainKey) showExplain(focusedExplainKey);
			});
			updatesSection.addEventListener('focusin', function () {
				focusedExplainKey = 'autoCheckUpdates';
				showExplain('autoCheckUpdates');
			});
			updatesSection.addEventListener('focusout', function (e) {
				if (!updatesSection.contains(e.relatedTarget)) {
					focusedExplainKey = null;
				}
			});
		}

		if (updateJumpBanner) {
			updateJumpBanner.addEventListener('mouseenter', function () {
				showExplain('autoCheckUpdates');
			});
			updateJumpBanner.addEventListener('mouseleave', function () {
				if (focusedExplainKey) showExplain(focusedExplainKey);
			});
		}

		if (updateJumpBtn && updatesSection) {
			updateJumpBtn.addEventListener('click', function () {
				var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
				updatesSection.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
				if (updatePrimaryBtn) {
					updatePrimaryBtn.focus({ preventScroll: true });
				}
			});
		}

		if (updatePrimaryBtn) {
			updatePrimaryBtn.addEventListener('click', async function () {
				if (updatePrimaryBtn.getAttribute('aria-disabled') === 'true' || updateActionPending) {
					return;
				}
				var st = currentUpdateState || { status: 'idle' };
				updateActionPending = true;
				try {
					if (st.status === 'idle' || st.status === 'up-to-date' || st.status === 'offline' || st.status === 'rate-limit' || (st.status === 'error' && st.errorPhase !== 'download')) {
						await api.checkForUpdates();
					} else if (st.status === 'available-auto' || (st.status === 'error' && st.errorPhase === 'download')) {
						await api.downloadUpdate();
					} else if (st.status === 'available-manual') {
						var openRes = await api.openReleasePage(st.releaseUrl);
						if (openRes && openRes.ok === false && openRes.error) {
							announceUpdateLive(openRes.error, true);
							if (!isConfigPageActive()) message(openRes.error, true);
						}
					} else if (st.status === 'downloaded') {
						var installRes = await api.installUpdate({
							hasWork: DeepNest.parts.length > 0 || DeepNest.imports.length > 0,
							isWorking: Boolean(DeepNest.working || inNestView)
						});
						if (installRes && installRes.canceled) {
							updatePrimaryBtn.focus();
						} else if (installRes && installRes.ok === false && installRes.error) {
							announceUpdateLive(installRes.error, true);
						}
					}
				} catch (err) {
					announceUpdateLive('Não foi possível concluir a ação de atualização agora.', true);
				} finally {
					updateActionPending = false;
				}
			});
		}

		if (updateSecondaryBtn) {
			updateSecondaryBtn.addEventListener('click', async function () {
				var st = currentUpdateState;
				if (!st) return;
				try {
					if (st.status === 'downloading') {
						await api.cancelUpdateDownload();
					} else if (st.status === 'available-manual') {
						await api.checkForUpdates();
					} else if (st.status === 'available-auto' || st.status === 'downloaded' || st.status === 'rate-limit' || st.status === 'error') {
						var openRes = await api.openReleasePage(st.releaseUrl);
						if (openRes && openRes.ok === false && openRes.error) {
							announceUpdateLive(openRes.error, true);
							if (!isConfigPageActive()) message(openRes.error, true);
						}
					}
				} catch (_err) {
					// Keep current state intact
				}
			});
		}

		// Subscribe BEFORE fetching initial state so zero transitions are missed
		if (typeof api.onUpdateStateChanged === 'function') {
			api.onUpdateStateChanged(renderUpdateState);
		}
		if (typeof api.getUpdateState === 'function') {
			api.getUpdateState().then(renderUpdateState).catch(function () {});
		}

		// Prevent drag/drop default navigation
		document.ondragover = document.ondrop = function (ev) {
			ev.preventDefault();
		};
		document.body.ondrop = function (ev) {
			ev.preventDefault();
		};

		resizePanel();
	});
})();
