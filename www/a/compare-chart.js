// Finding the colour chart in a picture, so nobody has to mark it.
//
// The finder is raw-editor's: it looks for two dozen flat patches of one size
// on a lattice, by brightness alone, and tells the right way up by the row of
// greys. It was written for a sensor's raw frame and opens nothing but a DNG,
// so a video frame is handed to it as the smallest DNG it accepts, a mosaic
// whose every site holds the pixel's brightness. The same pinned release the
// raw page fetches is used, in its own worker, so there is one finder and one
// pin (raw-loader.js).
//
// Null is an answer -- no chart in this picture -- and a rejection is not one:
// the finder could not be fetched or run, and the page says which.
(function () {
	'use strict';

	// Brightness squared, which is roughly undoing the picture's own gamma: the
	// finder takes a square root to even the noise out, and gets back the scale
	// the picture was in.
	function dng(rgba, w, h) {
		const tags = [[256, 4, 1, w], [257, 4, 1, h], [258, 3, 1, 16], [259, 3, 1, 1],
			[262, 3, 1, 32803], [273, 4, 1, 0], [279, 4, 1, w * h * 2],
			[33422, 1, 4, 0x02010100], [50717, 4, 1, 65535]];
		const head = 8 + 2 + tags.length * 12 + 4 + 2;
		const bytes = new Uint8Array(head + w * h * 2), v = new DataView(bytes.buffer);
		v.setUint32(0, 0x002a4949, true);
		v.setUint32(4, 8, true);
		v.setUint16(8, tags.length, true);
		tags.forEach((t, i) => {
			const o = 10 + i * 12;
			v.setUint16(o, t[0], true);
			v.setUint16(o + 2, t[1], true);
			v.setUint32(o + 4, t[2], true);
			v.setUint32(o + 8, t[0] === 273 ? head : t[3], true);
		});
		for (let i = 0, p = 0, o = head; i < w * h; i++, p += 4, o += 2) {
			const y = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
			const s = Math.round(y * y);
			bytes[o] = s & 255;
			bytes[o + 1] = s >> 8;
		}
		return bytes;
	}

	// The finder gives the outside corners of the corner patches, in pixels;
	// the page's marks sit on those patches' centres, in fractions.
	function marks(corners, w, h, square) {
		const at = square(corners.map((c) => ({ x: c[0] / w, y: c[1] / h })));
		const u = 1 / 12, v = 1 / 8;
		return at && [at(u, v), at(1 - u, v), at(1 - u, 1 - v), at(u, 1 - v)];
	}

	const TIMEOUT_MS = 10000;
	let worker = null, waiting = {}, serial = 0;

	function start() {
		if (worker) return worker;
		const base = window.MajesticRaw.BASE;
		worker = fetch(base + 'worker.js', { signal: AbortSignal.timeout(TIMEOUT_MS) }).then((r) => {
			if (!r.ok) throw new Error('unavailable');
			return r.text();
		}).then((src) => new Promise((resolve, reject) => {
			const url = URL.createObjectURL(new Blob(
				['self.ENGINE_BASE=' + JSON.stringify(base) + ';\n' + src], { type: 'text/javascript' }));
			const w = new Worker(url, { type: 'module' });
			const late = setTimeout(() => fail('unavailable'), TIMEOUT_MS);
			function fail(why) {
				clearTimeout(late);
				w.terminate();
				worker = null;
				reject(new Error(why));
				Object.values(waiting).forEach((x) => x.reject(new Error(why)));
				waiting = {};
			}
			w.onerror = () => fail('unavailable');
			w.onmessage = (e) => {
				const m = e.data;
				if (m.type === 'ready') { clearTimeout(late); URL.revokeObjectURL(url); resolve(w); return; }
				if (m.type === 'fatal') { fail('unavailable'); return; }
				const x = waiting[m.id];
				delete waiting[m.id];
				if (!x) return;
				if (m.type === 'error') x.reject(new Error(m.message));
				else x.resolve(m);
			};
		})).catch((e) => { worker = null; throw e; });
		return worker;
	}

	function call(w, type, payload, transfer) {
		return new Promise((resolve, reject) => {
			const id = ++serial;
			waiting[id] = { resolve: resolve, reject: reject };
			w.postMessage({ id: id, type: type, payload: payload }, transfer || []);
		});
	}

	// One picture at a time: the worker holds a single open frame.
	let queue = Promise.resolve();
	function find(img) {
		const run = () => start().then((w) => {
			const file = dng(img.data, img.width, img.height);
			return call(w, 'open', { bytes: file.buffer }, [file.buffer])
				.then(() => call(w, 'detect', {}));
		}).then((r) => r.chart && marks(r.chart.corners, img.width, img.height, window.CompareColor.square));
		const out = queue.then(run, run);
		queue = out.catch(() => {});
		return out;
	}

	const api = { dng: dng, marks: marks, find: find };
	if (typeof module === 'object' && module.exports) module.exports = api;
	if (typeof window === 'object') window.CompareChart = api;
})();
