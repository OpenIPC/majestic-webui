// The Compare page: this camera's picture beside another camera's, one zoom
// for both, and the colours of a chart read off each.
//
// The other camera is reached through this one, which signs in to it and
// hands its stream over in the format /ws/video has (/ws/netip). Both sides
// therefore take the same road to the screen -- a WebSocket, then the
// browser's decoder, or the software one for BOTH when either needs it --
// and never WebRTC, which the other camera does not have here. A difference
// on screen is then the cameras' and not two decoders'.
//
// The lens control moves the other camera itself, for everybody watching it,
// and the camera remembers. So nothing here changes a lens unasked, and what
// it was set to at sign-in is one button away.
//
// `$` and `apiFetch` are globals from main.js.
(function () {
	'use strict';
	const Color = window.CompareColor, Chart = window.CompareChart, Sources = window.MajesticSources;
	const stage = $('#cmp-stage'), divider = $('#cmp-divider');
	if (!stage) return;

	const SAY = {
		address: 'Give the other camera’s address on this network as numbers, such as 192.168.1.10.',
		user: 'Give the user name.',
		password: 'The other camera refused that user name or password.',
		locked: 'The other camera has locked sign-in after too many wrong passwords. Wait, or restart it.',
		refused: 'The other camera refused the sign-in.',
		unreachable: 'Nothing at that address answers as an XM camera.',
		silent: 'The other camera stopped answering.',
		closed: 'The other camera closed the connection.',
		protocol: 'The other camera answered something this camera cannot read.',
		lens: 'The other camera did not confirm the change of lens, so look at which one it shows.',
		'signed-out': 'This camera no longer holds the sign-in. Connect again.',
		busy: 'This camera is already connected to as many others as it can be.',
	};
	const say = (text) => { $('#cmp-say').textContent = text || ''; };

	function load(store, key) {
		try { return JSON.parse(store.getItem(key)) || {}; } catch (e) { return {}; }
	}
	function save(store, key, v) {
		try { store.setItem(key, JSON.stringify(v)); } catch (e) {}
	}
	const prefs = load(localStorage, 'mj-compare');
	const remember = () => save(localStorage, 'mj-compare', prefs);
	// Only marks somebody dragged are kept. Found ones are found again.
	prefs.hand = prefs.hand || {};
	delete prefs.marks;
	const found = {};

	// What a refusal says, or that nothing could be asked at all.
	function ask(method, url, body) {
		return apiFetch(url, {
			method: method, credentials: 'same-origin',
			headers: body ? { 'Content-Type': 'application/json' } : {},
			body: body ? JSON.stringify(body) : undefined,
		}).then((r) => r.json().catch(() => ({})).then((j) => {
			if (!r.ok) throw new Error(SAY[j.error] || 'This camera refused the request (' + r.status + ').');
			return j;
		}), () => { throw new Error('This camera did not answer.'); });
	}

	// ---- the two pictures ----------------------------------------------------

	let peer = null;       // the camera's answer to the sign-in
	let software = false;  // both sides are on the software decoder

	function Side(root, name) {
		const side = { root: root, frame: null, codec: '', note: '', rate: '' };
		const pic = root.querySelector('.cmp-pic'), chip = root.querySelector('.cmp-chip');
		const at = { ours: 'This camera', theirs: 'Other camera' }[name];
		let player = null, chain = null, gen = 0, last = null;

		function describe() {
			const f = side.frame;
			chip.textContent = [at, side.codec.toUpperCase(), f ? f.w + '×' + f.h : '', side.rate, side.note]
				.filter(Boolean).join(' · ');
		}
		function note(text) { side.note = text; describe(); }
		function stop() {
			gen++;
			if (chain) chain.cancel();
			if (player) { try { player.destroy(); } catch (e) {} }
			player = null;
			pic.textContent = '';
			side.frame = null;
			side.rate = '';
			last = null;
		}
		// The element, asked for each time: a player replaces its own.
		side.el = () => pic.firstElementChild;

		function attach(kind) {
			const mine = ++gen;
			if (player) { try { player.destroy(); } catch (e) {} player = null; }
			pic.textContent = '';
			last = null;
			const el = document.createElement(kind === 'wasm' ? 'canvas' : 'video');
			if (kind !== 'wasm') { el.muted = true; el.playsInline = true; el.autoplay = true; }
			pic.appendChild(el);
			const opts = Object.assign({
				onState: (state, detail) => {
					if (mine !== gen) return;
					if (state === 'playing') note(kind === 'wasm' ? 'software decode' : '');
					else if (state === 'connecting') note('connecting');
					// Later, not now: a player may report from inside attach().
					else if (state === 'mjpeg') setTimeout(() => { if (mine === gen) chain.next(kind, detail); }, 0);
				},
				onCodec: (codec, str, w, h) => {
					if (mine !== gen) return;
					side.codec = codec || '';
					if (w && h) side.frame = { w: w, h: h };
					describe();
					layout();
				},
				onStats: (s) => {
					if (mine !== gen) return;
					chain.healthy(s);
					const now = performance.now();
					const frames = s.framesDecoded !== undefined ? s.framesDecoded : s.totalFrames;
					const cur = { t: now, bytes: s.rxBytes, frames: frames };
					// Over five seconds: keyframes make one second's figure jump.
					if (!last) last = [];
					last.push(cur);
					if (last.length > 6) last.shift();
					const a = last[0], dt = (cur.t - a.t) / 1000;
					if (dt > 2 && cur.bytes >= a.bytes) {
						const fps = cur.frames !== undefined && a.frames !== undefined
							? ((cur.frames - a.frames) / dt).toFixed(1) + ' fps · ' : '';
						side.rate = fps + Math.round((cur.bytes - a.bytes) * 8 / dt / 1000) + ' kbit/s';
						describe();
					}
				},
			}, side.source());
			player = (kind === 'wasm' ? window.MajesticWasm : window.MajesticVideo).attach(el, opts);
			layout();
			if (kind === 'wasm' && !software) {
				software = true;
				const other = side === ours ? theirs : ours;
				if (other.running() && other.codec === 'h265') other.play();
			}
		}

		chain = window.MajesticChain.make({
			start: attach,
			starting: () => (software ? 'wasm' : 'mse'),
			codecFor: () => side.codec || side.configured(),
			onExhausted: (kind, detail) => {
				const code = String(detail || '').split(' ')[0];
				note(code === 'unreachable' ? 'no picture: the connection was lost'
					: 'no picture: this browser cannot decode it');
			},
		});
		side.play = () => { stop(); note('connecting'); attach(software && side.configured() === 'h265' ? 'wasm' : 'mse'); };
		side.stop = stop;
		side.running = () => !!player;
		return side;
	}

	const which = () => +$('#cmp-stream').value;
	const ours = Side($('#cmp-ours'), 'ours'), theirs = Side($('#cmp-theirs'), 'theirs');
	const sides = [ours, theirs];
	let views = [];

	const ourStream = () => {
		const v = views.find((s) => String(s.camera) === $('#cmp-view').value);
		const list = v ? Sources.streams(v) : [];
		return list.find((s) => s.subtype === which()) || list[0] || null;
	};
	ours.source = () => { const s = ourStream(); return { stream: s ? s.id : which() }; };
	ours.configured = () => { const s = ourStream(); return s ? s.codec : ''; };
	theirs.source = () => ({
		stream: which(), path: '/ws/netip', query: 'peer=' + encodeURIComponent(peer.id),
	});
	theirs.configured = () => {
		const s = (peer.streams || []).find((x) => x.stream === which());
		return s && /265/.test(s.codec) ? 'h265' : s && /264/.test(s.codec) ? 'h264' : '';
	};
	const lensNow = () => (which() ? peer.lensSub : peer.lensMain);

	// ---- one view of both ----------------------------------------------------

	// The zoom over fitting, and the point of the FRAME at the middle of each
	// pane, in fractions: so a main stream and a sub stream still line up.
	let view = { z: 1, x: 0.5, y: 0.5 };
	let split = 0.5;
	const layoutIs = () => (marking() ? 'side' : $('#cmp-layout').value);

	// The shape each side is drawn in. A sub stream is often the same scene
	// squeezed into another shape, so the other camera takes this one's --
	// unless they are too far apart for that to be the reason, as a picture of
	// two stacked lenses is.
	function shape(side) {
		const own = side.frame ? side.frame.w / side.frame.h : 16 / 9;
		if (side === ours || !ours.frame) return own;
		const want = ours.frame.w / ours.frame.h, off = own / want;
		return off > 0.7 && off < 1.45 ? want : own;
	}

	function box(side) {
		const w = side.root.clientWidth, h = side.root.clientHeight, a = shape(side);
		const pw = Math.min(w, h * a) * view.z, ph = pw / a;
		const hold = (c, pane, len) => {
			if (len <= pane) return 0.5;
			const m = pane / 2 / len;
			return Math.max(m, Math.min(1 - m, c));
		};
		const cx = hold(view.x, w, pw), cy = hold(view.y, h, ph);
		return { x: w / 2 - cx * pw, y: h / 2 - cy * ph, w: pw, h: ph, cx: cx, cy: cy };
	}

	function layout() {
		if (stage.hidden) return;
		const sp = layoutIs() === 'split';
		stage.classList.toggle('cmp-split', sp);
		divider.hidden = !sp;
		divider.style.left = split * 100 + '%';
		divider.setAttribute('aria-valuenow', Math.round(split * 100));
		theirs.root.style.clipPath = sp ? 'inset(0 0 0 ' + split * 100 + '%)' : '';
		sides.forEach((side) => {
			const b = box(side), pic = side.root.querySelector('.cmp-pic');
			pic.style.left = b.x + 'px';
			pic.style.top = b.y + 'px';
			pic.style.width = b.w + 'px';
			pic.style.height = b.h + 'px';
			drawMarks(side, b);
		});
	}

	stage.addEventListener('wheel', (e) => {
		const side = sides.find((s) => s.root.contains(e.target)) || ours;
		e.preventDefault();
		const r = side.root.getBoundingClientRect(), b = box(side);
		const u = (e.clientX - r.left - b.x) / b.w, v = (e.clientY - r.top - b.y) / b.h;
		const z = Math.max(1, Math.min(32, view.z * Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.002))));
		// The point under the pointer stays under it.
		view = { z: z, x: u + (b.cx - u) * view.z / z, y: v + (b.cy - v) * view.z / z };
		layout();
	}, { passive: false });

	// One drag at a time, whatever it moves: the picture, the divider, a mark.
	function drag(e, move) {
		if (e.button) return;
		e.preventDefault();
		e.stopPropagation();
		const t = e.currentTarget, id = e.pointerId;
		try { t.setPointerCapture(id); } catch (x) {}
		const on = (ev) => { if (ev.pointerId === id) { move(ev); layout(); } };
		const off = (ev) => {
			if (ev.pointerId !== id) return;
			t.removeEventListener('pointermove', on);
			t.removeEventListener('pointerup', off);
			t.removeEventListener('pointercancel', off);
		};
		t.addEventListener('pointermove', on);
		t.addEventListener('pointerup', off);
		t.addEventListener('pointercancel', off);
	}
	sides.forEach((side) => side.root.addEventListener('pointerdown', (e) => {
		let px = e.clientX, py = e.clientY;
		drag(e, (ev) => {
			const b = box(side);
			view.x = b.cx - (ev.clientX - px) / b.w;
			view.y = b.cy - (ev.clientY - py) / b.h;
			px = ev.clientX;
			py = ev.clientY;
		});
	}));
	const setSplit = (v) => { split = Math.max(0, Math.min(1, v)); };
	divider.addEventListener('pointerdown', (e) => drag(e, (ev) => {
		const r = stage.getBoundingClientRect();
		setSplit((ev.clientX - r.left) / r.width);
	}));
	divider.addEventListener('keydown', (e) => {
		const d = { ArrowLeft: -0.02, ArrowRight: 0.02 }[e.key];
		if (d) { e.preventDefault(); setSplit(split + d); layout(); }
	});
	new ResizeObserver(layout).observe(stage);

	// ---- the chart -----------------------------------------------------------

	const marking = () => $('#cmp-chart').getAttribute('aria-pressed') === 'true';
	// Where the chart is belongs to a camera and a lens, and is the same on
	// main and sub.
	const markKey = (side) => (side === ours ? 'ours:' + $('#cmp-view').value
		: peer.host + ':' + lensNow());
	const marksOf = (side) => {
		const k = markKey(side);
		return prefs.hand[k] || found[k] ||
			[{ x: 0.3, y: 0.3 }, { x: 0.7, y: 0.3 }, { x: 0.7, y: 0.7 }, { x: 0.3, y: 0.7 }];
	};

	const SVG = 'http://www.w3.org/2000/svg';
	function drawMarks(side, b) {
		const host = side.root.querySelector('.cmp-marks');
		host.hidden = !marking() || !peer;
		if (host.hidden) return;
		const marks = marksOf(side);
		if (!host.firstChild) {
			host.appendChild(document.createElementNS(SVG, 'svg')).appendChild(document.createElementNS(SVG, 'path'));
			for (let i = 0; i < 4; i++) {
				const m = document.createElement('button');
				m.type = 'button';
				m.className = 'cmp-mark';
				m.textContent = i + 1;
				m.setAttribute('aria-label', 'Chart corner ' + (i + 1));
				const by = (dx, dy) => {
					const k = box(side), key = markKey(side);
					if (!prefs.hand[key]) prefs.hand[key] = marksOf(side).map((q) => ({ x: q.x, y: q.y }));
					const p = prefs.hand[key][i];
					p.x = Math.max(0, Math.min(1, p.x + dx / k.w));
					p.y = Math.max(0, Math.min(1, p.y + dy / k.h));
					remember();
				};
				m.addEventListener('pointerdown', (e) => {
					let px = e.clientX, py = e.clientY;
					drag(e, (ev) => { by(ev.clientX - px, ev.clientY - py); px = ev.clientX; py = ev.clientY; });
				});
				m.addEventListener('keydown', (e) => {
					const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
					if (d) { e.preventDefault(); by(d[0], d[1]); layout(); }
				});
				host.appendChild(m);
			}
		}
		const px = (p) => (b.x + p.x * b.w).toFixed(1) + ' ' + (b.y + p.y * b.h).toFixed(1);
		const quads = Color.patchQuads(marks) || [];
		host.querySelector('path').setAttribute('d', quads.map((q) => 'M' + q.map(px).join('L') + 'Z').join(''));
		host.querySelectorAll('.cmp-mark').forEach((m, i) => {
			m.style.left = b.x + marks[i].x * b.w + 'px';
			m.style.top = b.y + marks[i].y * b.h + 'px';
		});
	}

	// The part of the picture the quads are in, or all of it for none, as
	// pixels. Null when there is no picture yet, which is not the same as a
	// black one.
	const scratch = document.createElement('canvas');
	function grab(side, quads) {
		const el = side.el(), f = side.frame;
		if (!el || !f || (el.tagName === 'VIDEO' ? el.readyState < 2 : !el.__mjPainted)) return null;
		const all = quads ? quads.flat() : [{ x: 0, y: 0 }, { x: 1, y: 1 }];
		const xs = all.map((p) => p.x * f.w), ys = all.map((p) => p.y * f.h);
		const x0 = Math.max(0, Math.floor(Math.min.apply(null, xs)));
		const y0 = Math.max(0, Math.floor(Math.min.apply(null, ys)));
		const w = Math.min(f.w, Math.ceil(Math.max.apply(null, xs))) - x0;
		const h = Math.min(f.h, Math.ceil(Math.max.apply(null, ys))) - y0;
		if (w < 24 || h < 16) return null;
		scratch.width = w;
		scratch.height = h;
		const ctx = scratch.getContext('2d', { willReadFrequently: true });
		// The whole frame drawn at its own size and offset, not a source
		// rectangle: the two element kinds disagree about what that is in.
		ctx.drawImage(el, -x0, -y0, f.w, f.h);
		return { img: ctx.getImageData(0, 0, w, h), x: x0, y: y0, w: f.w, h: f.h };
	}

	const FRAMES = 12, EVERY = 110;
	function read(side) {
		const quads = Color.patchQuads(marksOf(side));
		if (!quads) return Promise.resolve(null);
		return new Promise((resolve) => {
			let sum = null, got = 0, tries = 0;
			(function next() {
				const g = grab(side, quads);
				if (g) { sum = Color.accumulate(sum, g.img, g.x, g.y, g.w, g.h, quads); got++; }
				if (got >= FRAMES || ++tries >= 3 * FRAMES) { resolve(got ? Color.report(sum) : null); return; }
				setTimeout(next, EVERY);
			})();
		});
	}

	// ---- finding the chart ---------------------------------------------------

	const pause = (ms) => new Promise((r) => setTimeout(r, ms));
	const hint = (text) => { $('#cmp-hint').textContent = text; };

	// The chart in the picture as it is now: its marks, null for none, or
	// undefined with no picture to look in.
	async function look(side) {
		const g = grab(side, null);
		if (!g) return undefined;
		const marks = await Chart.find(g.img), quads = marks && Color.patchQuads(marks);
		return quads && Color.isChart(Color.report(
			Color.accumulate(null, g.img, 0, 0, g.w, g.h, quads))) ? marks : null;
	}
	// A patch is some four hundredths of the picture across, and what is read
	// is the middle of it; an unmoved chart is found again far closer.
	const MOVED = 0.006;
	const apart = (a, b) => Math.max.apply(null, a.map((p, i) => Math.hypot(p.x - b[i].x, p.y - b[i].y)));

	// Resolves to what happened on one side: 'found', 'hand' when somebody has
	// marked it, 'none' when the picture has no chart to see, 'dark' when there
	// is no picture, 'failed' when the finder could not run. Asked of a few
	// frames, since one can be a keyframe's worst moment.
	async function locate(side) {
		const key = markKey(side);
		if (prefs.hand[key]) return 'hand';
		let looked = 0;
		for (let i = 0; i < 40 && looked < 3; i++) {
			if (!peer || markKey(side) !== key) return 'dark';
			let marks;
			try { marks = await look(side); } catch (e) { return 'failed'; }
			if (marks === undefined) { await pause(250); continue; }
			looked++;
			if (marks) {
				if (markKey(side) !== key) return 'dark';
				found[key] = marks;
				layout();
				return 'found';
			}
			await pause(300);
		}
		return looked ? 'none' : 'dark';
	}

	let looking = 0, busy = false, measured = false;
	function findCharts() {
		const mine = ++looking;
		hint('Looking for the chart in both pictures…');
		$('#cmp-measure').disabled = true;
		$('#cmp-result').textContent = '';
		measured = false;
		busy = true;
		return Promise.all(sides.map(locate)).then((r) => {
			if (mine !== looking || !marking()) return;
			$('#cmp-measure').disabled = busy = false;
			const bad = r.map((x, i) => (x === 'found' || x === 'hand' ? '' : ['this camera', 'the other camera'][i])).filter(Boolean);
			if (!bad.length) { measure(); return; }
			hint(r.includes('failed')
				? 'The chart finder could not be fetched, which needs the internet. ' + BY_HAND
				: r.includes('dark') ? 'There is no picture from ' + bad.join(' or ') + ' to look for a chart in.'
				: 'No chart found in the picture from ' + bad.join(' or ') + '. ' + BY_HAND);
		});
	}
	const BY_HAND = 'Mark it by hand: drag 1 to dark skin, 2 to bluish green, 3 to black and 4 to white, then measure.';
	$('#cmp-find').addEventListener('click', () => {
		sides.forEach((s) => { delete prefs.hand[markKey(s)]; delete found[markKey(s)]; });
		remember();
		layout();
		findCharts();
	});

	const num = (v) => (v === null || v === undefined ? '–' : v.toFixed(1));
	function cell(row, text, cls) {
		const c = row.insertCell();
		c.textContent = text;
		if (cls) c.className = cls;
		return c;
	}
	function swatch(row, rgb) {
		const s = document.createElement('span');
		s.className = 'cmp-swatch';
		if (rgb) s.style.background = 'rgb(' + rgb.join() + ')';
		row.insertCell().appendChild(s);
	}
	// Under half a unit nobody can see it, and two readings differ by as much.
	function closer(a, b) {
		if (a === null || b === null || a === undefined || b === undefined) return '–';
		return Math.abs(a - b) < 0.5 ? 'same' : a < b ? 'this camera' : 'other camera';
	}

	function table(heads) {
		const t = document.createElement('table');
		t.className = 'table table-sm cmp-table';
		const r = t.createTHead().insertRow();
		heads.forEach((h) => { const th = document.createElement('th'); th.textContent = h; r.appendChild(th); });
		t.createTBody();
		return t;
	}

	function show(a, b) {
		const out = $('#cmp-result');
		out.textContent = '';
		const sum = table(['', 'This camera', 'Other camera', 'Closer']);
		const line = (name, x, y, verdict) => {
			const r = sum.tBodies[0].insertRow();
			cell(r, name); cell(r, x); cell(r, y); cell(r, verdict || '');
		};
		line('Mean ΔE, brightness matched', num(a.meanLevel), num(b.meanLevel), closer(a.meanLevel, b.meanLevel));
		line('Worst ΔE, brightness matched', num(a.worstLevel), num(b.worstLevel), closer(a.worstLevel, b.worstLevel));
		line('Mean ΔE, as shown', num(a.mean), num(b.mean), closer(a.mean, b.mean));
		line('Worst ΔE, as shown', num(a.worst), num(b.worst), closer(a.worst, b.worst));
		const stops = (r) => (r.gain === null ? '–' : (r.gain < 1 ? '+' : '−') + Math.abs(Math.log2(r.gain)).toFixed(2) + ' stops');
		line('Brightness against the chart', stops(a), stops(b));
		const white = (r) => (r.white ? 'a* ' + num(r.white.a) + ', b* ' + num(r.white.b) : '–');
		line('White balance (greys, 0 is neutral)', white(a), white(b),
			a.white && b.white ? closer(Math.hypot(a.white.a, a.white.b), Math.hypot(b.white.a, b.white.b)) : '');
		out.appendChild(sum);

		const t = table(['Patch', 'Chart', 'This', 'Other', 'ΔE this', 'ΔE other', 'Closer', 'L* chart', 'L* this', 'L* other']);
		Color.PATCHES.forEach((p, i) => {
			const x = a.patches[i], y = b.patches[i], r = t.tBodies[0].insertRow();
			cell(r, p.name + (x && x.clipped ? ' (clipped here)' : '') + (y && y.clipped ? ' (clipped there)' : ''));
			swatch(r, p.rgb);
			swatch(r, x && x.rgb);
			swatch(r, y && y.rgb);
			const dx = x ? x.deLevel : null, dy = y ? y.deLevel : null;
			cell(r, num(dx)); cell(r, num(dy)); cell(r, closer(dx, dy));
			const any = x || y;
			cell(r, any ? num(any.refLab[0]) : '–');
			cell(r, x ? num(x.lab[0]) : '–');
			cell(r, y ? num(y.lab[0]) : '–');
		});
		out.appendChild(t);
		const foot = document.createElement('p');
		foot.className = 'cmp-say';
		foot.textContent = 'ΔE is CIEDE2000 against the published colors, brightness matched in the patch table. ' +
			'Those colors assume daylight falling evenly on the chart, so under a lamp the comparison between the cameras holds and the figures themselves depend on the lamp.';
		out.appendChild(foot);
	}

	// Where a found chart is now, with its marks put there. True when that is
	// somewhere else than it was. Marks made by hand stay where they were put.
	async function follow(side) {
		const key = markKey(side), was = found[key];
		if (prefs.hand[key] || !was) return false;
		const now = await look(side).catch(() => null);
		if (!peer || markKey(side) !== key || !now || prefs.hand[key]) return false;
		found[key] = now;
		layout();
		return apart(was, now) > MOVED;
	}

	// A chart that moved while it was read fills the table with numbers like
	// any other, so where it is afterwards decides whether they count.
	async function measure() {
		const mine = looking, live = () => mine === looking && peer && marking();
		$('#cmp-measure').disabled = busy = true;
		hint('Reading both pictures…');
		try {
			for (let i = 0; i < 4; i++) {
				// One after the other: they share a canvas, and the camera its link.
				const x = await read(ours), y = live() && await read(theirs);
				if (!live()) return;
				if (!x || !y) {
					hint('Not measured: ' + (x ? 'the other camera' : 'this camera') +
						' has no picture yet, or its chart is too small to read.');
					return;
				}
				const moved = [await follow(ours), await follow(theirs)];
				if (!live()) return;
				if (moved.includes(true)) { hint('The chart moved. Reading again…'); continue; }
				show(x, y);
				measured = true;
				hint('Measured. If a square is off its patch, drag the numbered marks and measure again.');
				return;
			}
			hint('Not measured: the chart, or a camera, keeps moving. Measure again when it is still.');
		} finally {
			if (mine === looking) $('#cmp-measure').disabled = busy = false;
		}
	}
	setInterval(async () => {
		if (busy || !peer || !marking() || document.hidden) return;
		const mine = looking;
		busy = true;
		const moved = [await follow(ours), await follow(theirs)];
		if (mine !== looking) return;
		busy = false;
		if (moved.includes(true) && measured) hint('The chart or a camera has moved since this was measured. Measure again.');
	}, 2000);
	$('#cmp-measure').addEventListener('click', findCharts);

	// ---- the controls --------------------------------------------------------

	function lenses() {
		const s = $('#cmp-lens');
		s.textContent = '';
		const known = peer.lenses > 1 && lensNow() !== undefined;
		for (let i = 0; i < (known ? 2 : 1); i++) s.add(new Option(known ? 'Lens ' + (i + 1) : 'Picture', i));
		s.disabled = !known;
		if (known) s.value = lensNow();
		$('#cmp-restore').hidden = !known ||
			(peer.lensMain === peer.found.main && peer.lensSub === peer.found.sub);
	}

	function setLens(stream, lens) {
		$('#cmp-lens').disabled = true;
		return ask('POST', '/api/v1/netip/lens', { id: peer.id, stream: stream, lens: lens }).then((r) => {
			if (!peer) return;
			peer.lensMain = r.lensMain;
			peer.lensSub = r.lensSub;
			save(sessionStorage, 'mj-compare-peer', peer);
			$('#cmp-result').textContent = '';
			say('The other camera now shows lens ' + (lens + 1) + ' to everyone watching that stream.');
			// The answer comes before the picture has turned.
			if (marking() && stream === which()) { looking++; setTimeout(() => { if (peer && marking()) findCharts(); }, 2500); }
		}).catch((e) => say(e.message)).finally(() => { if (peer) { lenses(); layout(); } });
	}
	$('#cmp-lens').addEventListener('change', (e) => setLens(which(), +e.target.value));
	$('#cmp-restore').addEventListener('click', () => {
		const f = peer.found;
		Promise.resolve(peer.lensMain !== f.main ? setLens(0, f.main) : null)
			.then(() => (peer && peer.lensSub !== f.sub ? setLens(1, f.sub) : null))
			.then(() => { if (peer && $('#cmp-restore').hidden) say('The other camera is back on the lens it was showing.'); });
	});

	$('#cmp-view').addEventListener('change', (e) => { prefs.view = e.target.value; remember(); ours.play(); if (marking()) findCharts(); });
	$('#cmp-stream').addEventListener('change', () => { lenses(); sides.forEach((s) => s.play()); if (marking()) findCharts(); });
	$('#cmp-layout').addEventListener('change', (e) => { prefs.layout = e.target.value; remember(); layout(); });
	$('#cmp-fit').addEventListener('click', () => { view = { z: 1, x: 0.5, y: 0.5 }; layout(); });
	$('#cmp-chart').addEventListener('click', (e) => {
		const on = !marking();
		e.currentTarget.setAttribute('aria-pressed', String(on));
		$('#cmp-report').hidden = !on;
		$('#cmp-layout').disabled = on;
		layout();
		if (on) findCharts(); else { looking++; busy = false; }
	});

	function begin(p) {
		peer = p;
		save(sessionStorage, 'mj-compare-peer', peer);
		return mjSources().then((list) => {
			views = Sources.watchableSources(list).filter((s) => Sources.streams(s).some((x) => x.codec === 'h264' || x.codec === 'h265'));
			const s = $('#cmp-view');
			s.textContent = '';
			views.forEach((v) => {
				const m = Sources.streams(v)[0];
				s.add(new Option('Camera ' + v.camera + (m.width ? ' (' + m.width + '×' + m.height + ')' : ''), v.camera));
			});
			// One lens of theirs is like the same lens of ours, not like the
			// combined picture a two-lens camera shows first.
			const want = views.find((v) => String(v.camera) === prefs.view) ||
				(peer.lenses > 1 && views.find((v) => v.camera === (lensNow() || 0) + 1)) || views[0];
			if (want) s.value = want.camera;
			if (prefs.layout) $('#cmp-layout').value = prefs.layout;
			$('#cmp-form').hidden = true;
			$('#cmp-tools').hidden = stage.hidden = false;
			lenses();
			say((peer.model || 'Connected') + (peer.firmware ? ', firmware ' + peer.firmware : '') +
				'. The two pictures are live and not in step with each other. Scroll to zoom, drag to move.');
			sides.forEach((x) => x.play());
		});
	}

	$('#cmp-form').addEventListener('submit', (e) => {
		e.preventDefault();
		const host = $('#cmp-host').value.trim(), user = $('#cmp-user').value.trim();
		$('#cmp-go').disabled = true;
		say('Connecting…');
		const to = { host: host, user: user, hash: window.NetipHash.hash($('#cmp-pass').value) };
		if (port && port.host === host) to.port = port.port;
		ask('POST', '/api/v1/netip/peer', to)
			.then((p) => {
				$('#cmp-pass').value = '';
				prefs.host = host;
				prefs.user = user;
				remember();
				return begin(Object.assign(p, { host: host, found: { main: p.lensMain, sub: p.lensSub } }));
			}).catch((x) => say(x.message)).finally(() => { $('#cmp-go').disabled = false; });
	});
	$('#cmp-leave').addEventListener('click', () => {
		const id = peer.id;
		if (marking()) $('#cmp-chart').click();
		sides.forEach((s) => s.stop());
		peer = null;
		software = false;
		try { sessionStorage.removeItem('mj-compare-peer'); } catch (e) {}
		$('#cmp-form').hidden = false;
		$('#cmp-tools').hidden = stage.hidden = true;
		$('#cmp-result').textContent = '';
		say('');
		if (!$('#cmp-found').firstElementChild) search();
		ask('DELETE', '/api/v1/netip/peer?id=' + encodeURIComponent(id)).catch(() => {});
	});

	// ---- the cameras on this network -----------------------------------------

	// Filled in, never connected to: signing in is a try at a password, and a
	// camera locks itself after a few wrong ones.
	function search() {
		const list = $('#cmp-found'), again = $('#cmp-search');
		again.disabled = true;
		list.textContent = 'Looking for cameras on this network…';
		return ask('GET', '/api/v1/netip/cameras').then((r) => {
			const num32 = (h) => h.split('.').reduce((a, b) => a * 256 + +b, 0);
			const cams = r.cameras.sort((a, b) => num32(a.host) - num32(b.host));
			list.textContent = cams.length ? '' : 'No other camera answered. Type its address if you know it.';
			cams.forEach((c) => {
				const b = document.createElement('button');
				b.type = 'button';
				b.className = 'btn btn-sm btn-secondary cmp-cam';
				b.textContent = c.host + (c.name ? ' · ' + c.name : '');
				b.title = c.firmware ? 'Firmware ' + c.firmware : '';
				b.addEventListener('click', () => { pick(c); $('#cmp-pass').focus(); });
				list.appendChild(b);
			});
			if (cams.length && !$('#cmp-host').value) pick(cams[0]);
			else pressed();
		}).catch((e) => { list.textContent = e.message; }).finally(() => { again.disabled = false; });
	}
	let port;
	function pick(c) {
		$('#cmp-host').value = c.host;
		port = { host: c.host, port: c.port };
		pressed();
	}
	function pressed() {
		const host = $('#cmp-host').value.trim();
		document.querySelectorAll('.cmp-cam').forEach((b) =>
			b.setAttribute('aria-pressed', String(b.textContent.split(' ')[0] === host)));
	}
	$('#cmp-host').addEventListener('input', pressed);
	$('#cmp-search').addEventListener('click', search);

	if (prefs.host) $('#cmp-host').value = prefs.host;
	if (prefs.user) $('#cmp-user').value = prefs.user;
	// A reload keeps the sign-in, which is this camera's to forget: asked with
	// a lens change to the lens it is on would move the other camera, so the
	// stream itself is what finds out.
	const kept = load(sessionStorage, 'mj-compare-peer');
	if (kept.id && kept.found) begin(kept);
	else search();
})();
