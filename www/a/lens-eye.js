// Looking through each lens of a camera that has several.
//
// The filter hunt reads its answer off the picture, and one snapshot is one
// lens. Not every lens has a snapshot: on some boards only camera 0 carries a
// JPEG stream, and the others are video alone. So a lens is looked through by
// whichever it has -- the still where the camera lists one, otherwise its own
// live video, decoded here by the players the Live page uses and shown while
// the hunt runs, so whoever started it can see what it is judging.
//
// Both answer the same thing: MajesticIrcut.stats() of the frame, taken small.
(function () {
	'use strict';

	// Small on purpose: the statistic is a share of pixels, not a picture.
	const W = 160, H = 90;
	// How long a player may take to show its first frame, software decoder
	// download included.
	const READY_MS = 20000;
	// A live picture is behind the lens by the encoder, the network and the
	// player's own buffer. Waited out before every reading, so a frame from
	// before a pad moved is not taken for one after it.
	const LAG_MS = 700;
	// A picture that has not advanced for this long has stopped, and a reading
	// of it would say "nothing moved" about every pin tried since.
	const STALL_MS = 6000;

	const wait = (ms) => new Promise((r) => setTimeout(r, ms));

	// The lenses to look through, from /api/v1/sources: the cameras numbered
	// from 1, which are the sensors one by one. Camera 0 is not one of them --
	// it is the lenses together, or the first again. Empty on a camera with a
	// single lens, or one whose lenses do not each have a picture.
	function lenses(sources) {
		const S = typeof module === 'object' && module.exports
			? require('./mj-sources.js') : window.MajesticSources;
		const list = (Array.isArray(sources) ? sources : [])
			.filter((s) => s && s.kind === 'sensor' && s.camera >= 1)
			.sort((a, b) => a.camera - b.camera);
		if (list.length < 2) return [];
		const out = list.map((s) => {
			const streams = S.streams(s);
			const nal = streams.filter((x) => S.family(x) === 'nal');
			return {
				camera: s.camera,
				still: streams.some((x) => S.family(x) === 'multipart'),
				// The substream where there is one: less to decode, and the
				// colour is the same.
				stream: nal.find((x) => x.subtype === 1) || nal[0] || null,
			};
		});
		return out.every((l) => l.still || l.stream) ? out : [];
	}

	function videoEye(box, lens) {
		const T = window.MajesticTransport;
		box.innerHTML =
			'<video autoplay muted playsinline data-eye="mse"></video>' +
			'<canvas data-eye="wasm" hidden></canvas>';
		// The players replace their element when they reconnect, so it is
		// looked up each time and never kept.
		const node = (kind) => box.querySelector('[data-eye="' + kind + '"]');
		let kind = null, player = null, failed = null, frames = 0, closed = false;

		function start(k) {
			kind = k;
			['mse', 'wasm'].forEach((x) => { node(x).hidden = x !== k; });
			player = T.impl(k).attach(node(k), {
				stream: lens.stream.id,
				onState: (state, why) => {
					if (closed || k !== kind || state !== 'mjpeg') return;
					// The one rung below: H.265 the browser will not take.
					if (k === 'mse' && (T.softwareRungFor(why) ||
							T.softwareRungForCodec(why, lens.stream.codec))) {
						const old = player;
						// Not from inside the player's own callback.
						setTimeout(() => {
							if (closed) return;
							try { if (old) old.destroy(); } catch (e) {}
							start('wasm');
						}, 0);
						return;
					}
					failed = why || 'unreachable';
				},
				onStats: k === 'wasm'
					? (s) => { frames = s.framesDecoded; } : undefined,
			});
		}
		start('mse');

		// Something that grows while the picture is alive.
		const clock = () => (kind === 'wasm' ? frames : node('mse').currentTime);
		const ready = () => {
			const n = node(kind);
			return kind === 'wasm' ? n.__mjPainted === true && frames > 0
				: n.readyState >= 2 && n.videoWidth > 0;
		};
		const until = (test, ms) => {
			const end = Date.now() + ms;
			const again = () => {
				if (failed) return Promise.reject(new Error(why(failed)));
				if (test()) return Promise.resolve();
				if (Date.now() > end)
					return Promise.reject(new Error('its video stopped or never started'));
				return wait(50).then(again);
			};
			return again();
		};
		return {
			ready: () => until(ready, READY_MS),
			look: () => {
				const from = clock();
				return wait(LAG_MS)
					.then(() => until(() => ready() && clock() !== from, STALL_MS))
					.then(() => {
						const c = document.createElement('canvas');
						c.width = W; c.height = H;
						const ctx = c.getContext('2d');
						ctx.drawImage(node(kind), 0, 0, W, H);
						return window.MajesticIrcut.stats(
							ctx.getImageData(0, 0, W, H).data, W, H);
					});
			},
			close: () => {
				closed = true;
				try { if (player) player.destroy(); } catch (e) {}
			},
		};
	}

	function why(code) {
		const bits = String(code).split(' ');
		return bits[0] === 'undecodable' || bits[0] === 'no-mse' ||
				bits[0] === 'decoder-unavailable' || bits[0] === 'no-offscreen'
			? 'this browser cannot decode its ' +
				(bits[1] ? bits[1].toUpperCase() + ' ' : '') + 'video'
			: 'its video could not be played';
	}

	function stillEye(box, lens) {
		const url = '/image.jpg?camera=' + lens.camera;
		const look = () => window.MajesticIrcut.snapshot(url);
		return { ready: () => look().then(() => {}), look: look, close: () => {} };
	}

	// Open an eye on every lens, inside `host`. Resolves to {look, close} once
	// all of them show something; rejects naming the lens that does not, with
	// everything closed again. look() answers one reading per lens, in order.
	function open(host, list) {
		host.innerHTML = '';
		host.className = 'mj-lens-eyes';
		const eyes = list.map((lens) => {
			const fig = document.createElement('figure');
			const box = document.createElement('div');
			const cap = document.createElement('figcaption');
			cap.textContent = 'Lens ' + lens.camera;
			fig.appendChild(box);
			fig.appendChild(cap);
			// A still is fetched to be measured and not drawn: there is
			// nothing moving to show.
			fig.hidden = lens.still;
			host.appendChild(fig);
			return lens.still ? stillEye(box, lens) : videoEye(box, lens);
		});
		const close = () => {
			eyes.forEach((e) => e.close());
			host.innerHTML = '';
		};
		const each = (fn) => Promise.all(eyes.map((e, i) => fn(e).catch((err) => {
			throw new Error('Lens ' + list[i].camera + ': ' +
				((err && err.message) || err));
		})));
		return each((e) => e.ready()).then(
			() => ({ look: () => each((e) => e.look()), close: close }),
			(err) => { close(); throw err; });
	}

	const api = { lenses: lenses, open: open };
	if (typeof module === 'object' && module.exports) module.exports = api;
	if (typeof window === 'object') window.MajesticLensEye = api;
})();
