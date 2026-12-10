// The live bitstream over an RTCDataChannel: a FEED, not a fourth transport.
//
// The MSE player (preview.js) and the software rung (preview-wasm.js) drink
// the /ws/video stream — one text `init`, the init segment, then one fMP4
// fragment per frame. A camera that can also carry those same messages over
// a WebRTC data channel lets a lost packet cost one frame instead of the
// growing delay a WebSocket turns it into, and
// finds its way to the camera by ICE — through a NAT, or a relay — where a
// WebSocket needs a route. Nothing about the picture changes, so nothing
// about the transport picker does either: this is tried first inside the
// rung that was going to read /ws/video anyway, and the WebSocket is the
// in-rung fallback. The picker keeps naming the transport exactly once.
//
// What open() returns looks like a WebSocket to its consumer — readyState,
// binaryType, onopen/onmessage/onclose/onerror, send(), close() — plus one
// thing a socket cannot say: onmeta(meta), fired BEFORE onmessage with what
// the camera's header said about the message (its kind, whether it is a
// keyframe, whether frames were lost before it, how long it waited on the
// camera). A consumer that ignores onmeta gets exactly the socket's stream.
//
// EVERY CAMERA→BROWSER MESSAGE carries a 16-byte big-endian header:
//   0 magic 0xA5 · 1 version 1 · 2 kind (1 init text, 2 init segment,
//   3 frame, 4 control) · 3 flags (0x01 keyframe, 0x02 frames were lost
//   before this one, 0x08 a prft box precedes the moof) · 4 part index ·
//   6 part count · 8 seq (per frame; an init carries the seq of the
//   keyframe it precedes) · 12 queue_ms on the camera · 14 reserved
// A message larger than the peer's limit arrives in parts sharing a seq.
//
// LOSS IS THE CAMERA'S TO SIGNAL. The flag says frames were dropped or
// abandoned before this one, and the camera has already asked its own
// encoder for the keyframe that mends it — so a consumer discards until
// that keyframe and asks for nothing. A hole in `seq` that the camera did
// not flag is the one case this end asks, and no more than once per three
// seconds, which is the camera's own limit for drop-driven requests.
//
// A CHANNEL THAT STAYS OPEN AND CARRIES LITTLE. A channel that dies is
// easy: it closes, and the consumer goes to the socket. One that stays open
// while most frames never make it — a path too thin for the stream, a camera
// too busy to keep up with the crypto — leaves the picture frozen between
// keyframes indefinitely, with nothing ever ending. So the feed judges what
// it delivered: over the last ten seconds, a frame that arrived and could be
// decoded is usable, and one the link lost, or one arriving before the init
// segment or after a gap before the keyframe that mends it, is not. Frames
// the camera dropped itself, and flagged, were never sent and are not
// counted. When more than half were not usable, for a whole window, the feed
// ends as `loss` and the consumer takes the socket. Ten seconds with no
// frame at all, once anything has arrived, ends it as `silent` — except
// while an ICE restart is recovering the path, which has its own limit.
// Neither is remembered past this page: the next load tries the channel
// again, since a congested minute says nothing about the camera.
//
// WHAT IS REMEMBERED. A camera without the support answers the data
// section with port 0, and that is read off the answer text before it is
// applied — one round trip, then the WebSocket. That and the other ways of
// never getting a picture (the camera refusing, ICE failing, the channel
// never opening, nothing arriving) are remembered for six hours under their
// own key, so a browser is not made to pay the round trip on every load;
// `busy` is never remembered, and a session that worked and then ended is
// blocked for this page's lifetime only. window.MJ_FEED = 'websocket' or
// 'datachannel' overrides the choice, for a harness.
window.MajesticDataChannel = (function () {
	'use strict';

	const HEADER = 16;
	const MAGIC = 0xA5;
	const VERSION = 1;
	const KIND_INIT_JSON = 1, KIND_INIT_SEG = 2, KIND_FRAME = 3, KIND_CONTROL = 4;
	const FLAG_KEYFRAME = 0x01, FLAG_GAP = 0x02, FLAG_PRFT = 0x08;

	// The feed's own demotion memory, apart from the transport's: a
	// WebSocket that failed says nothing about a channel, and the reverse.
	const FEED_KEY = 'mj-feed-auto';
	const FEED_FOR_MS = 6 * 60 * 60 * 1000;
	// ICE and DTLS, then SCTP: on a LAN the channel opens in half a second,
	// through a relay in two. Six is long enough not to give up on a relay
	// and short enough that a camera that will never answer costs one
	// picture's worth of waiting, not a viewer's patience.
	const OPEN_TIMEOUT_MS = 6000;
	// The camera sends the init the moment the channel opens; three seconds
	// of nothing is a channel that is open and carrying nothing.
	const FIRST_MESSAGE_MS = 3000;
	const IDR_MIN_GAP_MS = 3000;
	// A message in parts is at most a 4K keyframe: a few parts of 256 KiB.
	// A reassembly that has grown past either bound is not a message.
	const MAX_PARTS = 64;
	const MAX_MESSAGE_BYTES = 4 << 20;
	const STATS_MS = 1000;
	// Sustained loss, judged over a window (see above). A window must have
	// seen at least LOSS_MIN_FRAMES frames, so a 1 fps stream is judged on
	// what it had to say, not on two frames.
	const LOSS_WINDOW_MS = 10000;
	const LOSS_SHARE = 0.5;
	const LOSS_MIN_FRAMES = 10;

	// Blocked for this page's lifetime: a channel that failed after it had
	// carried a picture. Not remembered — the next load tries again.
	let sessionBlocked = false;

	function available() {
		return typeof window.RTCPeerConnection === 'function' &&
			typeof window.RTCPeerConnection.prototype.createDataChannel === 'function' &&
			!!window.MajesticSignal;
	}

	// Whether to try the channel before the WebSocket on this attach.
	function eligible() {
		if (window.MJ_FEED === 'datachannel') return available();
		if (window.MJ_FEED === 'websocket') return false;
		if (!available() || sessionBlocked) return false;
		const T = window.MajesticTransport;
		return !(T && T.expiring && T.expiring(FEED_KEY, FEED_FOR_MS));
	}

	// The reasons a feed ends, and which are worth six hours of memory.
	// Only the ways of never getting a picture: a session that carried one
	// and then ended is this page's problem, not the camera's, and `busy`
	// says the camera is full now, which it will not be for long.
	function durable(reason) {
		return reason === 'declined' || reason === 'refused' ||
			reason === 'ice-failed' || reason === 'timeout' ||
			reason === 'no-message';
	}
	function demote(reason) {
		if (reason === 'busy') return;
		sessionBlocked = true;
		if (!durable(reason)) return;
		const T = window.MajesticTransport;
		if (T && T.remember) T.remember(FEED_KEY);
	}

	// One message's header and payload, or null for anything that is not
	// ours: a stray text, a short message, another magic. Kinds 1 and 4 are
	// text, decoded here; 2 and 3 stay bytes.
	function unwrap(buf) {
		if (!(buf instanceof ArrayBuffer) || buf.byteLength < HEADER) return null;
		const u8 = new Uint8Array(buf);
		if (u8[0] !== MAGIC || u8[1] !== VERSION) return null;
		const dv = new DataView(buf);
		return {
			kind: u8[2], flags: u8[3],
			part: dv.getUint16(4), parts: dv.getUint16(6),
			seq: dv.getUint32(8), queueMs: dv.getUint16(12),
			payload: buf.slice(HEADER),
		};
	}

	// Parts of one message, keyed by seq and kind, complete when every part
	// is in. Stale partials are evicted when a later seq completes — the
	// camera abandons parts it never sent, and a message whose parts never
	// all arrive is a hole in the sequence like any other; no timers.
	function reassembler() {
		const pending = {};
		let dropped = 0, joined = 0;
		function key(m) { return m.kind + ':' + m.seq; }
		return {
			push(m) {
				if (m.parts > MAX_PARTS || m.part >= m.parts) { dropped++; return null; }
				let out;
				if (m.parts <= 1) {
					out = m.payload;
				} else {
					const k = key(m);
					let p = pending[k];
					if (!p) p = pending[k] = { seq: m.seq, got: 0, bytes: 0, parts: new Array(m.parts) };
					if (!p.parts[m.part]) { p.parts[m.part] = m.payload; p.got++; p.bytes += m.payload.byteLength; }
					if (p.bytes > MAX_MESSAGE_BYTES) { delete pending[k]; dropped++; return null; }
					if (p.got < m.parts) return null;
					delete pending[k];
					const joinedBytes = new Uint8Array(p.bytes);
					let at = 0;
					for (let i = 0; i < m.parts; i++) { joinedBytes.set(new Uint8Array(p.parts[i]), at); at += p.parts[i].byteLength; }
					joined++;
					out = joinedBytes.buffer;
				}
				// The camera sends in order, so anything older than a message
				// that just completed — split or not — is still waiting for
				// parts that will never come; it goes now, not when the next
				// split message happens to complete.
				Object.keys(pending).forEach(function (o) {
					if (pending[o].seq < m.seq) { delete pending[o]; dropped++; }
				});
				return out;
			},
			stats() { return { partsReassembled: joined, partsDropped: dropped, pending: Object.keys(pending).length }; },
		};
	}

	// What the feed delivered over the last `windowMs`, frame by frame:
	// frame(at, missed, usable) records one arrival — `missed` frames lost in
	// the hole before it, and whether it could be decoded — and answers
	// whether the window, fully observed, lost more than `share` of what it
	// was sent. No timers: it is judged as frames arrive.
	function lossJudge(windowMs, share, minFrames) {
		const seen = [];
		let firstAt = null, usable = 0, lost = 0;
		return {
			frame(at, missed, ok) {
				if (firstAt === null) firstAt = at;
				seen.push([at, ok ? 1 : 0, missed + (ok ? 0 : 1)]);
				usable += ok ? 1 : 0; lost += missed + (ok ? 0 : 1);
				while (seen.length && seen[0][0] <= at - windowMs) {
					const o = seen.shift();
					usable -= o[1]; lost -= o[2];
				}
				if (at - firstAt < windowMs) return false;
				const total = usable + lost;
				return total >= minFrames && lost > total * share;
			},
			// The lost share of the window, or null before anything was
			// judged: an unobserved window is not a clean one.
			share() {
				const total = usable + lost;
				return total ? lost / total : null;
			},
		};
	}

	// The camera answered the data section with port 0: a daemon without
	// the support. Read off the text, before setRemoteDescription: one
	// round trip, and no session to tear down.
	function sdpDeclined(sdp) {
		return window.MajesticSignal.sdpPort(sdp, 'application') <= 0;
	}

	// The `sr=<rtp>:<wallMs>` key of the camera's stats line: the wall clock
	// instant the camera captured at, for a page that wants to say what time
	// it is on the camera without trusting this browser's clock.
	function clockOf(cam, atMs) {
		const sr = cam && cam.sr;
		if (!sr) return null;
		const i = sr.indexOf(':');
		const wall = i > 0 ? parseInt(sr.slice(i + 1), 10) : NaN;
		return isFinite(wall) ? { wallMs: wall, atMs: atMs } : null;
	}

	// Open a feed for `stream` (the exact /ws/video stream number). Resolves
	// through the returned object's handlers, never a promise, so the
	// consumer can treat it as the socket it replaces.
	function open(opts) {
		opts = opts || {};
		const stream = opts.stream | 0;
		const S = window.MajesticSignal;
		const trace = function (what, detail) { if (S.shareTrace) S.shareTrace(what, detail); };
		const feed = {
			readyState: 0, binaryType: 'arraybuffer',
			onopen: null, onmessage: null, onmeta: null, onclose: null, onerror: null,
			// What the consumer would have written to the socket: the one
			// line /ws/video takes, {"request":"idr"}, goes both ways a
			// camera listens — on the channel and on the signalling socket.
			send: function (text) {
				if (feed.readyState !== 1) return;
				if (/"idr"/.test(String(text))) {
					try { if (dc && dc.readyState === 'open') dc.send(String(text)); } catch (e) {}
					sig.send('idr', '');
					idrRequests++;
				}
			},
			close: function () { finish(null); },
			stats: stats,
		};
		let pc = null, dc = null, sig = null, ended = false, restart = null;
		let openTimer = null, firstTimer = null, statsTimer = null;
		let rxBytes = 0, msgs = 0, seqGaps = 0, camGaps = 0, late = 0, lastSeq = 0;
		// Frames by count, not by event: a hole of five is five frames, and
		// the stats panel grades the link on the share that never arrived.
		// Only the LINK's holes count — one the camera flagged is its own
		// drop, which says nothing about the path. And the channel is
		// unordered, so a hole may yet be filled: its seqs wait in `holes`,
		// and a frame that turns up late gives its count back. Bounded, so
		// a long outage cannot grow it; the oldest hole is simply final.
		let frames = 0, framesMissed = 0;
		const holes = new Set();
		const HOLES_MAX = 256;
		let idrRequests = 0, lastIdrAt = 0, gotMessage = false;
		let rttMs = null, cam = {}, camAt = 0, served = null, lastQueueMs = 0, keyframes = 0;
		const parts = reassembler();
		// Sustained loss: what was delivered, and whether the picture is
		// waiting for a keyframe since the last hole. `silenceTimer` ends a
		// feed that stopped carrying anything at all.
		// The judge starts afresh when an ICE restart brings the path back,
		// so the outage it already rode out is not held against the channel.
		let loss = lossJudge(LOSS_WINDOW_MS, LOSS_SHARE, LOSS_MIN_FRAMES);
		let broken = false, silenceTimer = null, initSeen = false, pathDown = false;
		// Elapsed time for the judge: a wall clock that is corrected moves
		// the window without the frames having moved.
		const mono = function () {
			return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
		};
		// Re-armed by every frame. While a restart owns the recovery the
		// watchdog stands down and looks again later; the restarter gives
		// up on its own terms.
		function armSilence() {
			clearTimeout(silenceTimer);
			silenceTimer = setTimeout(function () {
				if (restart && restart.recovering()) { armSilence(); return; }
				finish('silent');
			}, LOSS_WINDOW_MS);
		}

		function stats() {
			const ps = parts.stats();
			return {
				feed: 'datachannel', rxBytes: rxBytes, msgs: msgs, keyframes: keyframes,
				frames: frames, framesMissed: framesMissed,
				seqGaps: seqGaps, camGaps: camGaps, late: late, idrRequests: idrRequests,
				partsReassembled: ps.partsReassembled, partsDropped: ps.partsDropped,
				rttMs: rttMs, queueMs: lastQueueMs, cam: cam, served: served,
				lossShare: loss.share(),
				clock: clockOf(cam, camAt),
			};
		}

		// Ends the feed exactly once. `reason` null is the consumer's own
		// close: nothing to remember, nothing to report.
		function finish(reason) {
			if (ended) return;
			ended = true;
			clearTimeout(openTimer); clearTimeout(firstTimer); clearTimeout(silenceTimer); clearInterval(statsTimer);
			if (restart) { restart.stop(); restart = null; }
			if (dc) { try { dc.onopen = dc.onmessage = dc.onclose = dc.onerror = null; dc.close(); } catch (e) {} dc = null; }
			if (pc) { try { pc.onicecandidate = pc.oniceconnectionstatechange = null; pc.close(); } catch (e) {} pc = null; }
			if (sig) { sig.close(); sig = null; }
			const was = feed.readyState;
			feed.readyState = 3;
			if (reason === null) return;
			// Inside a share, where the feed went goes in the guest's report
			// too: the player moves on to the socket feed without a word.
			trace('data-channel feed ended', reason);
			demote(reason);
			if (was !== 1 && feed.onerror) { try { feed.onerror({ reason: reason }); } catch (e) {} }
			if (feed.onclose) { try { feed.onclose({ code: 4000, reason: reason, wasClean: false }); } catch (e) {} }
		}

		function pollRtt() {
			if (!pc || !pc.getStats) return;
			pc.getStats().then(function (report) {
				if (ended) return;
				report.forEach(function (r) {
					if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded' &&
						typeof r.currentRoundTripTime === 'number') {
						rttMs = Math.round(r.currentRoundTripTime * 1000);
					}
				});
			}).catch(function () {});
		}

		function onChannelMessage(ev) {
			if (ended) return;
			if (typeof ev.data === 'string') return; // nothing textual is ours
			const m = unwrap(ev.data);
			if (!m) return;
			rxBytes += ev.data.byteLength;
			// The first message ends the wait for anything at all and
			// starts the wait for frames: an init, a control or the first
			// part of a frame followed by nothing is still nothing.
			if (!gotMessage) { gotMessage = true; clearTimeout(firstTimer); armSilence(); }
			const payload = parts.push(m);
			if (payload === null) return;
			msgs++;
			lastQueueMs = m.queueMs;
			const meta = {
				seq: m.seq, kind: m.kind, flags: m.flags,
				key: !!(m.flags & FLAG_KEYFRAME),
				gap: !!(m.flags & FLAG_GAP),
				prft: !!(m.flags & FLAG_PRFT),
				parts: m.parts, queueMs: m.queueMs,
			};
			if (m.kind === KIND_INIT_SEG) initSeen = true;
			if (m.kind === KIND_FRAME) {
				if (meta.key) keyframes++;
				if (meta.gap) camGaps++;
				if (lastSeq && m.seq > lastSeq + 1) {
					// A hole in the sequence: discard until a keyframe. If
					// the camera flagged this very message, it made the hole
					// itself and has already asked for that keyframe — this
					// is that keyframe, as a rule — and asking again costs
					// the link a second one. Only a hole it did not flag is
					// frames it sent and this end never saw, and is asked
					// for — at most every three seconds.
					seqGaps++;
					if (!(m.flags & FLAG_GAP)) {
						framesMissed += m.seq - lastSeq - 1;
						for (let q = Math.max(lastSeq + 1, m.seq - HOLES_MAX); q < m.seq; q++) holes.add(q);
						while (holes.size > HOLES_MAX) holes.delete(holes.values().next().value);
					}
					meta.gap = true;
					const now = Date.now();
					if (!(m.flags & FLAG_GAP) && now - lastIdrAt > IDR_MIN_GAP_MS) { lastIdrAt = now; feed.send('{"request":"idr"}'); }
				}
				if (lastSeq && m.seq <= lastSeq) {
					late++;
					// Too late for the picture, which moved on to the next
					// keyframe — but the link delivered it.
					if (holes.delete(m.seq)) framesMissed--;
					return;
				}
				// Judged before the frame is passed on, so the frame that
				// tips the window is the last this feed delivers. The
				// consumer discards from a gap — the link's or the camera's
				// — to the keyframe that mends it, and everything before an
				// init segment; so does the judge. Only the link's holes are
				// frames that were sent and lost.
				const missed = lastSeq && !(m.flags & FLAG_GAP) ? Math.max(0, m.seq - lastSeq - 1) : 0;
				if (meta.gap) broken = true;
				if (meta.key) broken = false;
				frames++;
				lastSeq = m.seq;
				armSilence();
				if (loss.frame(mono(), missed, initSeen && !broken)) {
					trace('data-channel feed losing', Math.round(loss.share() * 100) + '%');
					finish('loss');
					return;
				}
			}
			if (feed.onmeta) feed.onmeta(meta);
			if (!feed.onmessage) return;
			if (m.kind === KIND_INIT_JSON || m.kind === KIND_CONTROL) {
				let text;
				try { text = new TextDecoder().decode(payload); } catch (e) { return; }
				feed.onmessage({ data: text });
			} else {
				feed.onmessage({ data: payload });
			}
		}

		const ice = S.iceOf(opts);
		trace('data-channel feed ice servers', ice.map(function (x) {
			return [].concat(x.urls).map(function (u) { return String(u).split(':')[0]; }).join('+');
		}).join(' '));
		try {
			pc = new window.RTCPeerConnection({ iceServers: ice });
			dc = pc.createDataChannel('video', { negotiated: true, id: 0, ordered: false, maxRetransmits: 0 });
		} catch (e) {
			setTimeout(function () { finish('refused'); }, 0);
			return feed;
		}
		dc.binaryType = 'arraybuffer';
		dc.onopen = function () {
			if (ended) return;
			clearTimeout(openTimer);
			feed.readyState = 1;
			firstTimer = setTimeout(function () { if (!gotMessage) finish('no-message'); }, FIRST_MESSAGE_MS);
			statsTimer = setInterval(pollRtt, STATS_MS);
			if (feed.onopen) feed.onopen({});
		};
		dc.onmessage = onChannelMessage;
		dc.onclose = function () { finish('closed'); };
		dc.onerror = function () {};
		pc.onicecandidate = function (ev) { if (ev.candidate && sig) sig.send('candidate', ev.candidate.candidate); };
		// A path that dies under a feed that has carried something is
		// restarted on this peer connection (preview-ice.js): the channel
		// rides the same DTLS association and survives it. Two attempts that
		// do not bring it back end the feed as any other ending of a working
		// one does, and the consumer goes to the socket.
		const R = window.MajesticIce;
		restart = R ? R.restarter({
			pc: function () { return ended ? null : pc; },
			sig: function () { return ended ? null : sig; },
			played: function () { return gotMessage; },
			lost: function () { finish('closed'); },
		}) : null;
		pc.oniceconnectionstatechange = function () {
			if (!pc) return;
			const s = pc.iceConnectionState;
			trace('data-channel feed ice', s);
			if (s === 'closed' || (s === 'failed' && (!gotMessage || !restart))) {
				finish(feed.readyState === 1 ? 'closed' : 'ice-failed');
				return;
			}
			if (restart) restart.state(s);
			// Back up after the path went down: a fresh wait for frames, and
			// a fresh window for the judge.
			const isUp = s === 'connected' || s === 'completed';
			if (s === 'disconnected' || s === 'failed') pathDown = true;
			else if (isUp && pathDown && gotMessage) {
				pathDown = false;
				armSilence();
				loss = lossJudge(LOSS_WINDOW_MS, LOSS_SHARE, LOSS_MIN_FRAMES);
			}
		};
		openTimer = setTimeout(function () { finish('timeout'); }, OPEN_TIMEOUT_MS);

		sig = S.open(stream, {
			open: function () {
				if (ended) return;
				pc.createOffer().then(function (offer) {
					if (ended) return;
					return pc.setLocalDescription(offer).then(function () {
						if (ended) return;
						sig.send('offer', pc.localDescription.sdp);
					});
				}).catch(function () { finish('refused'); });
			},
			answer: function (sdp) {
				if (ended) return;
				// A restart's answer, applied or dropped there.
				if (restart && restart.answer(sdp)) return;
				if (sdpDeclined(sdp)) { finish('declined'); return; }
				pc.setRemoteDescription({ type: 'answer', sdp: sdp }).catch(function () { finish('refused'); });
			},
			candidate: function (line, mid) {
				if (ended) return;
				if (restart && restart.candidate(line, mid)) return;
				pc.addIceCandidate({ candidate: line, sdpMid: mid }).catch(function () {});
			},
			stats: function (line) { cam = S.parseCam(line); camAt = Date.now(); },
			served: function (m) { served = m; },
			busy: function () { finish('busy'); },
			// A refused restart ends a feed that was working, which is not
			// the refusal that is remembered for six hours.
			error: function () {
				if (restart && restart.restarting()) restart.refused();
				else finish('refused');
			},
			closed: function () { finish(feed.readyState === 1 ? 'closed' : 'signal-closed'); },
			close: function () { finish(feed.readyState === 1 ? 'closed' : 'signal-closed'); },
		}, { origin: opts.origin, session: opts.session });
		return feed;
	}

	return {
		open: open,
		available: available,
		eligible: eligible,
		durable: durable,
		unwrap: unwrap,
		reassembler: reassembler,
		lossJudge: lossJudge,
		sdpDeclined: sdpDeclined,
		clockOf: clockOf,
		KIND_INIT_JSON: KIND_INIT_JSON, KIND_INIT_SEG: KIND_INIT_SEG,
		KIND_FRAME: KIND_FRAME, KIND_CONTROL: KIND_CONTROL,
		FLAG_KEYFRAME: FLAG_KEYFRAME, FLAG_GAP: FLAG_GAP, FLAG_PRFT: FLAG_PRFT,
		HEADER: HEADER,
		FEED_KEY: FEED_KEY,
		// For the tests, and for a page that wants a fresh session verdict.
		_reset: function () { sessionBlocked = false; },
	};
})();
