// The camera's WebRTC signalling socket, on its own.
//
// Two things offer over it now: the WebRTC media player (preview-webrtc.js)
// and the data-channel feed that carries the /ws/video bitstream over an
// RTCDataChannel (preview-datachannel.js). They share nothing else — one
// negotiates a track and the other a byte pipe — but both open the same
// socket, send the same `{req, data}` frames, and read the same replies, and
// two copies of that would drift the way two copies of the transport rules
// did (#402). So the socket lives here, and each caller supplies handlers.
//
// What it is NOT: a policy. Reconnects, attempts, fallback — every decision
// stays with the caller, which is why each handler is a plain function the
// caller binds to its own attempt. A socket only ever speaks to the handlers
// it was opened with; close() detaches them before closing, so a late event
// from a retired socket reaches nobody (the #298 hazard, one layer up).
window.MajesticSignal = (function () {
	'use strict';

	// Where a socket goes. This page's own camera unless `ep` names another
	// one: `origin` is that camera's http(s) origin as the camera under this
	// page announced it, and `session` the media-scoped session it brokered
	// (preview-peer.js), which rides the URL because a cookie for one origin
	// never travels to another. Either may be a function, read at every open,
	// so a session refreshed mid-life is the one the next reconnect carries.
	function endpoint(ep) {
		const v = (x) => (typeof x === 'function' ? x() : x);
		const origin = ep ? String(v(ep.origin) || '') : '';
		const session = ep ? String(v(ep.session) || '') : '';
		let base;
		if (/^https?:\/\//i.test(origin)) {
			base = origin.replace(/^http/i, 'ws').replace(/\/+$/, '');
		} else {
			const proto = location.protocol === 'https:' ? 'wss' : 'ws';
			base = proto + '://' + location.host;
		}
		return { base: base, query: session ? '&session=' + encodeURIComponent(session) : '' };
	}

	// A stream id (3*camera + kind, the UI's own number for a stream) spelt
	// the way majestic's /ws/webrtc and /ws/video take it: `stream` is the
	// kind alone (0 main, 1 sub) and `camera` the view, refused outright when
	// it is anything else. Camera 0 keeps the bare ?stream=K, the same URL a
	// single-camera board has always had. Sending the id itself as `stream`
	// asked camera 2 for stream=6, which majestic refuses.
	function streamQuery(stream) {
		const id = Math.max(0, stream | 0);
		const cam = Math.floor(id / 3);
		return 'stream=' + (id % 3) + (cam > 0 ? '&camera=' + cam : '');
	}

	// The socket the /ws/video wire format comes from. `ep.path` names another
	// route speaking the same format -- a camera read over another protocol by
	// the one under this page (docs/live-player.md) -- and `ep.query` what that
	// route needs to be told, already encoded, or a function answering it.
	// `extra` is the caller's own, the audio it can play.
	function videoUrl(stream, ep, extra) {
		const e = endpoint(ep);
		const q = ep && ep.path ? (typeof ep.query === 'function' ? ep.query() : ep.query) : '';
		return e.base + ((ep && ep.path) || '/ws/video') + '?' + streamQuery(stream) +
			(extra || '') + e.query + (q ? '&' + q : '');
	}

	function url(stream, ep) {
		const e = endpoint(ep);
		return e.base + '/ws/webrtc?' + streamQuery(stream) + e.query;
	}

	// Open one socket for `stream`. `on` maps what the camera sends to the
	// caller's handlers, each optional:
	//   open()                 the socket is up: offer now
	//   answer(sdp)            the camera's SDP answer
	//   candidate(line, mid)   a trickled ICE candidate and its m-line
	//   stats(line)            the camera's own counters, once a second
	//   served(reply)          which channel is served (#240), the whole reply
	//   busy(text)             every session slot is taken — try again later
	//   error(text)            the camera could not answer this offer
	//   closed(text)           the session ended, with the camera's reason
	//   close()                the socket closed, for any reason
	// Returns a handle: send(req, data), close(), live(), and the socket
	// itself for whoever needs to look at it.
	function open(stream, on, ep) {
		on = on || {};
		const sock = new WebSocket(url(stream, ep));
		sock.onopen = function () { if (on.open) on.open(); };
		sock.onmessage = function (e) {
			let m; try { m = JSON.parse(e.data); } catch (_) { return; }
			if (!m || typeof m.reply !== 'string') return;
			const h = on[m.reply];
			if (typeof h !== 'function') return;
			if (m.reply === 'candidate') h(m.data, m.mid);
			else if (m.reply === 'served') h(m);
			else h(m.data);
		};
		sock.onclose = function () { if (on.close) on.close(); };
		sock.onerror = function () { try { sock.close(); } catch (e) {} };
		return {
			socket: sock,
			send: function (req, data) {
				if (sock.readyState !== 1) return false;
				sock.send(JSON.stringify({ req: req, data: data === undefined ? '' : data }));
				return true;
			},
			live: function () { return sock.readyState === 1; },
			// Detach before closing: a socket closes asynchronously, and until
			// it does its handlers are still live on a connection nobody wants
			// any more — including the close that would start a reconnect on
			// top of the attempt that replaced it.
			close: function () {
				try { sock.onopen = sock.onmessage = sock.onclose = sock.onerror = null; } catch (e) {}
				try { sock.close(); } catch (e) {}
			},
		};
	}

	// The camera's stats line is `key=value` pairs separated by spaces, with
	// a couple of composites (`rtcp=recv/rejected`, `pli=n(+suppressed)`).
	// Split on the first `=` only and hand the values over as text: the page
	// renders them, and inventing a schema here would mean changing two files
	// every time the camera adds a counter.
	function parseCam(line) {
		const out = {};
		(line || '').split(' ').forEach(function (kv) {
			const i = kv.indexOf('=');
			if (i > 0) out[kv.slice(0, i)] = kv.slice(i + 1);
		});
		return out;
	}

	// The port an SDP gives a media section (`m=<media> <port> ...`), or -1
	// when the section is absent. Zero is how a camera declines a section it
	// does not serve — the one fact a caller wants before applying an answer.
	function sdpPort(sdp, media) {
		const m = new RegExp('^m=' + media + '\\s+(\\d+)\\s', 'm').exec(sdp || '');
		return m ? parseInt(m[1], 10) : -1;
	}

	// The share page this page runs inside, if any: a share's guest sees the
	// camera's pages in a frame of the share page, which announces itself as
	// window.__share. Same origin; anything else -- no parent, a parent this
	// page may not read -- is not a share.
	function shareOf(win) {
		try {
			const p = win && win.parent;
			return p && p !== win && p.__share ? p.__share : null;
		} catch (e) { return null; }
	}

	// The ICE servers a caller was given: a list, or a function returning one
	// (the page fetches the camera's list and the first attach can win the
	// race against it, so it is read at every open rather than once).
	//
	// Inside a share the share's own servers go first: they carry the relay's
	// TURN with this share's credentials, which the camera's list lacks. With
	// the camera's alone a guest off a direct path -- a phone on 4G behind
	// carrier NAT -- had every peer connection sit in checking until the player
	// fell back to MSE through the tunnel.
	function iceOf(opts, win) {
		let own = [];
		try {
			const v = typeof opts.iceServers === 'function' ? opts.iceServers() : opts.iceServers;
			own = v || [];
		} catch (e) { own = []; }
		const share = shareOf(win === undefined ? (typeof window !== 'undefined' ? window : null) : win);
		const theirs = share && Array.isArray(share.ice) ? share.ice : [];
		return theirs.length ? theirs.concat(own) : own;
	}

	// A line in the share's diagnostics, when this page runs inside a share:
	// what the guest copies when the picture does not come. Nothing otherwise.
	function shareTrace(what, detail, win) {
		const share = shareOf(win === undefined ? (typeof window !== 'undefined' ? window : null) : win);
		if (!share || typeof share.trace !== 'function') return;
		try { share.trace(what, detail); } catch (e) { /* the share page's, not ours */ }
	}

	return { open: open, url: url, streamQuery: streamQuery, endpoint: endpoint, videoUrl: videoUrl, parseCam: parseCam, sdpPort: sdpPort, iceOf: iceOf,
		shareTrace: shareTrace };
})();
