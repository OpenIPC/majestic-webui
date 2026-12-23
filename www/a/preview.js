// Low-latency H.264/H.265 MSE player over the majestic /ws/video WebSocket —
// or over an RTCDataChannel carrying the same messages, when the camera has
// one and this browser can open it (preview-datachannel.js). The channel is
// a FEED inside this player, not a transport of its own: it is tried first,
// the WebSocket is the fallback within the same attach, and whichever one
// carries the bytes, everything from the init onward is handled here the
// same way. What the channel adds is what a socket cannot say — that a frame
// is a keyframe, that frames were lost before it, when the camera captured
// it — and that reaches this player through the feed's onmeta.
window.MajesticVideo = (function () {
	const MAX_QUEUE = 240;
	// How many capture-to-arrival samples to keep for the stats tick: the
	// producer reference time the camera puts before a fragment, against
	// this clock at arrival. Both ends' clocks, so the absolute figure
	// carries the camera's offset; the spread is exact.
	const LAG_KEEP = 240;
	const DC = () => window.MajesticDataChannel;
	// The buffered-video API the browser exposes. iPhone Safari has ONLY
	// ManagedMediaSource — window.MediaSource is undefined there — and it decodes
	// H.265 all the same, so use whichever exists rather than treating the iPhone
	// as a browser with no player and dropping it to MJPEG (majestic-webui#335).
	// Managed Media Source is fed the same way, with two additions handled below:
	// the element opts out of remote playback, and appends are gated on the
	// source's streaming state (it tells the page when to feed and when to hold).
	const MSImpl = window.MediaSource || window.ManagedMediaSource;
	const usingMMS = !!MSImpl && MSImpl !== window.MediaSource;
	// Safari wedges its MSE SourceBuffer on high-frequency per-frame appendBuffer
	// calls for HEVC: /ws/video delivers one fMP4 fragment per frame (~20-30/s),
	// and appending each on its own froze Safari after a few seconds with NO
	// decode error — the silent stall DECODE_MAX below never catches, which the
	// rebuild then surfaces as the ~2s flash of majestic-webui#335. Coalescing a
	// few fragments into one append keeps its decoder fed. Proven on macOS 15
	// Safari 26.6.1 in OpenIPC/safari-hevc-qa: per-frame stalls at ~3s, batches of
	// five play the stream through. Only HEVC is batched — H.264 stays per-frame,
	// so its low-latency live path is unchanged — and the wait is bounded so a
	// slow or ending stream still flushes what it has.
	const APPEND_BATCH = 5;
	const APPEND_MAX_WAIT = 200;
	// Consecutive decode failures on one player before we stop rebuilding it
	// and fall through the chain. A browser whose decoder cannot take this
	// stream (a Safari that rejects a conformant HEVC, majestic-webui#335) fails
	// again on every rebuild, so retrying forever is the ~2s flash; two strikes
	// is enough to tell a permanent inability from a one-off glitch.
	const DECODE_MAX = 2;
	const DECODE_RESET_MS = 30000;
	// How far playback may fall behind where it was seen to run before the
	// player seeks it back to the live edge. A budget for DRIFT, not a
	// latency: see syncLive() for why the two are not the same thing.
	const LIVE_EDGE = 1.0;
	// Below that budget, the excess is drained by playing slightly fast rather
	// than by seeking: see catchUp(). CATCHUP_TARGET is how much buffer ahead
	// of the playhead is left alone; catch-up starts a fragment's duration (at
	// least CATCHUP_SLACK) above it, so a frame arriving does not by itself
	// start one.
	const CATCHUP_TARGET = 0.04;
	const CATCHUP_SLACK = 0.01;
	const CATCHUP_RATE = 1.1;
	// A catch-up that has not shortened the lag by CATCHUP_PROGRESS over
	// CATCHUP_WINDOW seconds of playback is draining a pipeline that needs
	// what it holds; at CATCHUP_RATE a drainable one sheds ~0.2 s in that time.
	const CATCHUP_WINDOW = 2.0;
	const CATCHUP_PROGRESS = 0.02;

	// Audio is opt-in per connection: the camera only encodes it while someone
	// is listening, so unmuting reconnects with &audio=<what this browser can
	// decode>. The list is probed rather than sniffed from the user agent,
	// because the answer is a browser-version detail: Opus in MP4 plays in
	// Chrome and Firefox, Safari needs AAC. Order is only a hint — the camera
	// prefers whichever of these it is already encoding.
	const AUDIO_CODECS = ['opus', 'mp4a.40.2'];
	const audioPrefs = (function () {
		if (!MSImpl) return '';
		return AUDIO_CODECS.filter(function (c) {
			return MSImpl.isTypeSupported('audio/mp4; codecs="' + c + '"');
		}).join(',');
	})();

	// Why a session ended, as a code rather than a sentence — the same
	// division the camera's `served` reply uses (#240): this file names the
	// cause, the page words it for the viewer, and a code it does not know
	// still gets an honest generic line. `undecodable` carries the codec
	// after a space, because "which codec" is the one actionable part of it.
	//
	//   undecodable <codec>  the browser will not take this stream's mime
	//   no-mse               no Media Source Extensions in this browser
	//   unreachable          /ws/video would not stay open
	//   mse-error            MediaSource refused a mime it said it supported
	//
	// The last one is deliberately vague, because so is the fact: it is only
	// reached AFTER isTypeSupported() returned true, so the throw is a source
	// buffer limit, a MediaSource that is no longer open, quota — anything but
	// the decoder. Reporting it as `undecodable` would have the page state
	// something false about the browser, which is the failure this whole
	// vocabulary exists to prevent.
	function attach(video, opts) {
		opts = opts || {};
		const onState = opts.onState || function () {};
		const onCodec = opts.onCodec || function () {};
		const onAudio = opts.onAudio || function () {};
		const onStats = opts.onStats || null;
		let stream = opts.stream | 0;
		let ws = null, ms = null, sb = null, objUrl = null;
		let queue = [], started = false, mime = null;
		// Which feed carries the current session: 'datachannel' or
		// 'websocket'. A channel that fails — before a picture or after —
		// blocks the channel for this player's lifetime and the very next
		// open takes the WebSocket, with no reconnect counted: the camera
		// was never unreachable, only that path was.
		let feed = 'websocket', dcBlocked = false;
		// Why the channel ended on this player, when it did: the page says so
		// where it says which feed is in use, since `loss` is a fallback the
		// viewer would otherwise only see as the picture getting better.
		let dcEnded = null;
		// Frames dropped between a gap and the keyframe that mends it, and
		// the lag samples the fragments' producer reference times gave.
		let discarded = 0, awaitKey = false;
		let lagMs = [];
		// The channel's word on the next binary message (onmeta precedes
		// onmessage), so an init segment is known from a fragment by what the
		// camera said rather than by counting.
		let nextMeta = null;
		// HEVC append-coalescing state (see APPEND_BATCH above); pumpTimer bounds
		// the wait for a full batch. hevc is set from the mime on each (re)init.
		let pumpTimer = null, hevc = false;
		let skipInitBinary = false;
		// The running stream's dimensions. The fallback mime carries the codec
		// but not the resolution, so a re-init that changes only width/height
		// has to be told from a true re-announcement by these.
		let lastW = 0, lastH = 0;
		let closed = false, reconnectTimer = null, backoff = 1000;
		let gotSignal = false, signalTimer = null, failCount = 0;
		// Decode failures (MediaError code 3), and the codec to name when we give
		// up on the browser's own decoder and ask the page for the next rung.
		let decodeErrs = 0, lastDecodeAt = 0, lastCodec = '';
		// From the caller: this player is also staged as a replacement now, and
		// a session that proved itself must not be reopened just to turn on the
		// audio the outgoing one already had. See preview-swap.js.
		let wantAudio = !!opts.audio;
		let volume = opts.volume === undefined ? 1 : opts.volume;
		// No picture to carry: no video channel is turned on, and the
		// camera answers /ws/video with the audio alone -- but only a socket
		// that asks for audio, so this one
		// always does. Listening is then the element's mute, not a reconnect:
		// without the audio there is no session at all.
		const audioOnly = !!opts.audioOnly && !!audioPrefs;
		let listening = !!opts.audio;
		if (audioOnly) wantAudio = true;
		// Player-lifetime counters for the stats panel, deliberately NOT
		// reset on the internal reconnects: the panel differences them and
		// treats a regression as "the session was rebuilt".
		let statsTimer = null;
		let rxBytes = 0;
		let stallCount = 0;
		function onWaiting() { stallCount++; }
		// The live-edge rule's memory (syncLive): how far behind the newest
		// appended frame this pipeline runs when it is running, the playhead
		// at the last look (so that its advance can be told from its being
		// moved), whether the next advance is the first since a seek, and
		// whether play() has been refused since the pipeline was built.
		let lagFloor = 0, lagLearn = true, lastCt = null, playRefused = false;
		// The catch-up rule's memory (catchUp): whether a catch-up is running;
		// whether this pipeline was found unable to drain; and, for the running
		// one, the smallest lag it has reached, and the playhead and smallest
		// lag at the start of the current progress window.
		let catching = false, catchOff = false;
		let catchMin = 0, markCt = 0, markMin = 0;
		// How far the buffer's end moves per append, smoothed: a frame's
		// duration, or a batch's (APPEND_BATCH) -- the step the buffer grows
		// by. Appends are counted as they complete, so two that land between
		// two looks are averaged rather than taken for one long fragment.
		let lastEnd = 0, fragDur = 0, appendPending = false, appendsDone = 0;

		const mseOk = !!MSImpl;
		// ManagedMediaSource only accepts appends while it is "streaming"; it
		// raises and lowers this through start/endstreaming events (below). Plain
		// MediaSource has no such notion, so this stays true and gates nothing.
		let mmsStreaming = true;
		const NO_SIGNAL_MS = 4000;

		function armSignalTimer() {
			clearTimeout(signalTimer);
			signalTimer = setTimeout(function () {
				if (!gotSignal && !closed) onState('nosignal');
			}, NO_SIGNAL_MS);
		}
		function markSignal() { gotSignal = true; clearTimeout(signalTimer); }

		function pump() {
			if (!sb || sb.updating || !queue.length || !mmsStreaming) return;
			// H.264 keeps its per-frame append. HEVC coalesces: wait briefly for a
			// full batch (bounded by APPEND_MAX_WAIT so a slow/ending stream still
			// plays), then append the batch as one buffer.
			if (hevc && queue.length < APPEND_BATCH) {
				if (!pumpTimer) pumpTimer = setTimeout(function () {
					pumpTimer = null; flushAppend();
				}, APPEND_MAX_WAIT);
				return;
			}
			flushAppend();
		}
		function onUpdateEnd() {
			// remove() (trim) ends in 'updateend' too, and moves no end.
			if (appendPending) { appendPending = false; appendsDone++; }
			pump();
		}
		function flushAppend() {
			if (pumpTimer) { clearTimeout(pumpTimer); pumpTimer = null; }
			if (!sb || sb.updating || !queue.length || !mmsStreaming) return;
			const n = hevc ? Math.min(queue.length, APPEND_BATCH) : 1;
			let buf;
			if (n === 1) {
				buf = queue[0];
			} else {
				let total = 0, i;
				for (i = 0; i < n; i++) total += queue[i].byteLength;
				buf = new Uint8Array(total);
				for (i = 0, total = 0; i < n; i++) { buf.set(queue[i], total); total += queue[i].byteLength; }
			}
			// Consume only on a clean append: appendBuffer throws synchronously
			// only on quota or a bad SourceBuffer state, and trim() frees the quota
			// so the next pump retries the same fragments rather than dropping them.
			try { sb.appendBuffer(buf); queue.splice(0, n); appendPending = true; }
			catch (e) { trim(); }
		}
		function trim() {
			try {
				if (sb && !sb.updating && sb.buffered.length) {
					const end = sb.buffered.end(sb.buffered.length - 1);
					// Behind the playhead, which sits lagFloor (plus up to a
					// budget of drift) back from the end: cutting under it would
					// force the seek that syncLive() exists not to make.
					const keep = Math.max(4, lagFloor + LIVE_EDGE + 1);
					if (end > keep + 4) sb.remove(0, end - keep);
				}
			} catch (e) {}
		}

		// Autoplay of the muted MSE picture is refused on some browsers, and Opera
		// for Android resolves play() without actually starting it, so the
		// per-frame retry never gets the picture moving and it sits on one frozen
		// frame (majestic-webui#317). Arm a one-shot document gesture that plays
		// it, so the first tap anywhere starts playback. Only armed while paused,
		// so a browser that autoplays never adds the listener.
		// Announcing the affordance is held back until the picture has been
		// parked this long. A picture that goes on to play by itself a moment
		// later -- a browser that grants muted autoplay after a short delay, or
		// the picture a transport switch brought up -- must never flash the
		// button, so the announcement waits to see that the pause is the settled
		// state and not a step on the way to playing (#317).
		const GESTURE_ANNOUNCE_MS = 500;
		let gestureRetry = null, gestureArmed = false, gestureTimer = null;
		// 'click' leads: it is the event that actually grants a muted play() on the
		// first tap on WebKit, where a pointerdown retry needed a second (#317).
		const gestureEvs = ['click', 'pointerdown', 'touchstart', 'keydown'];
		function armPlayGesture() {
			if (typeof document === 'undefined') return;
			// Arm the retry at once, so the very first tap starts playback even
			// before the affordance is announced.
			if (!gestureRetry) {
				const retry = function () {
					// Not disarmed on the tap: on WebKit a pointerdown does not grant
					// a muted play() but the same tap's trusted click does, and
					// disarming on the pointerdown would take the click listener down
					// before it fires -- the click then reaches nothing and playback
					// waits for another gesture (#317). Stay armed; onPlaying disarms
					// once the picture truly plays. onBinary re-arms on each paused
					// frame, and armPlayGesture is a no-op while already armed, so
					// this does not stack listeners.
					try { const p = video.play(); if (p && p.catch) p.catch(function () {}); } catch (e) {}
				};
				gestureRetry = retry;
				gestureEvs.forEach(function (t) { try { document.addEventListener(t, retry, true); } catch (e) {} });
			}
			// Then wait out the debounce before telling the page the picture is
			// waiting for a tap. The frame handler calls this on every paused
			// frame; the timer is started once and confirms the picture is still
			// muted and paused before it announces, so the page hears 'gesture'
			// once and only for a picture that really is stuck.
			if (!gestureArmed && !gestureTimer) {
				gestureTimer = setTimeout(function () {
					gestureTimer = null;
					if (!gestureArmed && video.muted && video.paused) { gestureArmed = true; onState('gesture'); }
				}, GESTURE_ANNOUNCE_MS);
			}
		}
		function disarmPlayGesture() {
			if (gestureTimer) { clearTimeout(gestureTimer); gestureTimer = null; }
			if (gestureRetry && typeof document !== 'undefined')
				gestureEvs.forEach(function (t) { try { document.removeEventListener(t, gestureRetry, true); } catch (e) {} });
			gestureRetry = null;
		}
		// The muted picture actually started moving. Only the element's own
		// 'playing' event says so — play() resolving does not, because Opera
		// resolves it on a picture that never starts (#317). It cancels a pending
		// announcement (the picture played before the debounce was out, so the
		// button never shows) and, if the button was already up, takes it down.
		function onPlaying() {
			if (gestureTimer) { clearTimeout(gestureTimer); gestureTimer = null; }
			// Playback truly started, so the retry has done its job and comes down
			// here rather than on the tap -- a tap that does not start the picture
			// must leave it armed for the next one (#317).
			disarmPlayGesture();
			if (!gestureArmed) return;
			gestureArmed = false;
			onState('resumed');
		}

		function teardownMse() {
			started = false; queue = [];
			// The retry and the pending announcement go (disarmPlayGesture), but
			// NOT gestureArmed: it records that the page is showing the invitation
			// and is still owed a 'resumed' to take it back down. A rebuild -- a
			// reconnect, a codec change -- keeps that debt, so when the picture
			// this pipeline brings up finally plays, onPlaying still emits
			// 'resumed'; clearing it here left the button stranded over a picture
			// that reconnected and played (#317). It is cleared only by that
			// 'resumed', and dies with the player on destroy.
			disarmPlayGesture();
			if (pumpTimer) { clearTimeout(pumpTimer); pumpTimer = null; }
			// The lag floor describes the pipeline being torn down; the next
			// one learns its own.
			lagFloor = 0; lagLearn = true; lastCt = null; playRefused = false;
			catching = false; catchOff = false; setRate(1);
			lastEnd = 0; fragDur = 0; appendPending = false; appendsDone = 0;
			// A redundant init may have armed this for a moov that never arrived
			// (the socket dropped first). Clear it, or the next connection's real
			// init segment would be dropped and playback could not start.
			skipInitBinary = false;
			try { if (sb && sb.updating) sb.abort(); } catch (e) {}
			try { if (sb && ms && ms.readyState === 'open') ms.removeSourceBuffer(sb); } catch (e) {}
			sb = null;
			try { if (ms && ms.readyState === 'open') ms.endOfStream(); } catch (e) {}
			ms = null;
			if (objUrl) { try { URL.revokeObjectURL(objUrl); } catch (e) {} objUrl = null; }
		}

		// Give up a socket, for good. Both halves of this matter, and for
		// different reasons.
		//
		// Closing it is what stops the camera serving it. An abandoned
		// /ws/video session is a live subscription: the camera goes on
		// encoding for it and sending to it for as long as the tab is open,
		// and counts it among the viewers it is serving. That is #298 — ten
		// sessions, one per blink, on a link that could not carry two, each
		// new one competing with the ones it was meant to replace.
		//
		// Dropping the handlers is what stops a socket speaking for the player
		// after it has been replaced. They close over `ws`, the slot, and not
		// over the socket they belong to, so a close event that lands after
		// the slot has moved on nulls the socket now carrying the picture and
		// starts a reconnect on top of it — orphaning that one in turn. On a
		// LAN the close lands well inside reopen()'s 300 ms gap and nothing
		// shows; add a second of latency and pressing Main/Sub leaks a session
		// every other press.
		function discard(sock) {
			if (!sock) return;
			sock.onopen = null;
			sock.onmessage = null;
			sock.onclose = null;
			sock.onerror = null;
			try { sock.close(); } catch (e) {}
		}

		function onVideoError(e) {
			if (closed || e.target !== video) return;
			// A decode error (MEDIA_ERR_DECODE) that keeps coming back is the
			// browser telling us its decoder cannot play this stream -- a Safari
			// that rejects a conformant HEVC (#335). Rebuilding the same decoder
			// only reproduces it (the ~2s flash), so after DECODE_MAX strikes stop
			// and hand the page an `undecodable` verdict, the same one onInit gives
			// for a mime MSE will not take: the chain then tries the software
			// decoder (which can play what the hardware one refused) or MJPEG.
			// Strikes far apart in time are a one-off, not an inability, so a gap
			// longer than DECODE_RESET_MS starts the count over.
			var code = video.error && video.error.code;
			if (code === 3) {
				var now = Date.now();
				if (now - lastDecodeAt > DECODE_RESET_MS) decodeErrs = 0;
				lastDecodeAt = now;
				if (++decodeErrs >= DECODE_MAX) {
					onState('mjpeg', 'undecodable ' + (lastCodec || 'h265'));
					stop();
					return;
				}
			}
			reconnect();
		}
		// Reset the media element for a fresh (re)connect. Reuse the element in
		// place and clear its source — do NOT replace it with a clone. A freshly
		// cloned <video> attached to a MediaSource faults Safari's hardware
		// VideoToolbox HEVC decoder: MEDIA_ERR_DECODE within the first GOP, which
		// the DECODE_MAX rebuild loop then turns into the ~2 s flash of
		// majestic-webui#335 (it never reproduced on the software decode of the
		// safari-hevc-qa CI runners, only on a real Mac's hardware decoder).
		// Clearing src/srcObject and calling load() gives the same clean reset
		// without a new element for the decoder to choke on. mute and volume are
		// re-applied because a reconnect may have changed them, and defaulting to
		// muted would silence the stream the user just asked to hear.
		function freshVideo() {
			try { video.removeAttribute('src'); video.srcObject = null; video.load(); } catch (e) {}
			video.muted = !wantAudio;
			video.volume = volume;
			video.removeEventListener('error', onVideoError);
			video.removeEventListener('waiting', onWaiting);
			video.removeEventListener('playing', onPlaying);
			video.addEventListener('error', onVideoError);
			// A stall is the shape TCP loss takes on this transport: the
			// picture waits for the retransmission WebRTC would have skipped.
			video.addEventListener('waiting', onWaiting);
			// Watched so the tap affordance comes down the moment the picture
			// truly starts moving (#317); onPlaying ignores the event unless a
			// gesture was armed, so an ordinary autoplay start costs nothing.
			video.addEventListener('playing', onPlaying);
		}

		function onInit(info) {
			markSignal();
			failCount = 0;
			lastCodec = info.codec;
			onCodec(info.codec, info.codecString, info.width, info.height);
			// Null when we asked for audio and the camera has none to give —
			// a mic that is off or not producing. Report it either way so the
			// page can say so rather than leave a dead unmute button.
			onAudio(wantAudio ? (info.audioCodec || null) : null);
			if (audioOnly) video.muted = !listening;
			// We asked for audio and got a video-only stream: stop wanting it, so
			// state stays consistent with the (now video-only) connection and a
			// later unmute actually flips wantAudio and reconnects rather than
			// no-opping. No reconnect here — this stream is already what a mute
			// would have produced.
			if (wantAudio && !info.audioCodec) { wantAudio = false; video.muted = true; }
			const newMime = info.mime || ('video/mp4; codecs="' + info.codecString + '"');
			if (!mseOk || !MSImpl.isTypeSupported(newMime)) {
				onState('mjpeg', 'undecodable ' + info.codec);
				stop();
				return;
			}
			// A re-sent init identical to the one already playing is a
			// re-announcement, not a reconfigure. Some encoders emit the parameter
			// sets on every keyframe, so the camera re-sends the init each time;
			// rebuilding MediaSource for it resets the decoder and blanks the
			// picture once per keyframe -- the Safari flash and the jerky H.265 of
			// OpenIPC/majestic-webui#269 / #335. Keep the running decoder and drop
			// the redundant init segment (this message and the binary moov that
			// follows it): the camera's fragment timeline is continuous across the
			// re-announcement, so the fragments after it keep appending to the
			// existing buffer.
			//
			// The identity has to include the resolution, not just the mime: the
			// fallback mime is built from codecString alone, so a channel resized
			// without a codec change (e.g. 1080p -> 720p at the same H.265 level)
			// keeps the same mime while genuinely needing a new decoder. Compare
			// width and height too, or that reconfigure would be swallowed here
			// and its fragments would reach a buffer set up for the old size. A
			// real reconfigure -- codec, resolution or audio -- takes the rebuild
			// path below.
			if (started && sb && ms && ms.readyState === 'open' &&
					newMime === mime && (info.width | 0) === lastW &&
					(info.height | 0) === lastH) {
				skipInitBinary = true;
				return;
			}
			mime = newMime;
			hevc = /hvc1|hev1/i.test(newMime);
			lastW = info.width | 0;
			lastH = info.height | 0;
			teardownMse();
			ms = new MSImpl();
			objUrl = URL.createObjectURL(ms);
			// Managed Media Source: a fresh source starts able to stream, and the
			// element must opt out of remote playback or the source can be handed
			// to AirPlay and stop feeding. Harmless (and skipped) on plain
			// MediaSource, which has neither the events nor the property to mind.
			mmsStreaming = true;
			if (usingMMS) {
				// Bound to THIS source: a rebuild makes a new one, and a delayed
				// endstreaming from the retired source must not lower the gate on
				// its replacement and wedge every later append. `ms === src` is
				// false once ms has moved on, so a stale event does nothing.
				const src = ms;
				try { video.disableRemotePlayback = true; } catch (e) {}
				src.addEventListener('startstreaming', function () { if (ms === src) { mmsStreaming = true; pump(); } });
				src.addEventListener('endstreaming', function () { if (ms === src) mmsStreaming = false; });
			}
			video.src = objUrl;
			ms.addEventListener('sourceopen', function () {
				try { sb = ms.addSourceBuffer(mime); }
				catch (e) { onState('mjpeg', 'mse-error'); stop(); return; }
				// This is a live feed with no end. Say so, by setting the
				// duration to Infinity: without it the source has no duration of
				// its own, so the browser takes the end of the buffered range as
				// the media's duration and moves it forward on every append. On
				// Safari that finite, growing duration makes an unrecoverable
				// trap at the live edge -- when the playhead reaches the last
				// buffered frame (which it does at startup, on a 0.13 s buffer,
				// and whenever a hardware decoder drains faster than fragments
				// arrive) currentTime equals duration, the element fires 'ended'
				// and rewinds to zero, and the picture flashes black until the
				// next syncLive() seek jumps it back to the edge (#335). An
				// infinite duration is never reached, so 'ended' never fires and
				// the buffer's end stays what syncLive() seeks toward, not what
				// the clock counts down to. Set once, before any append: a
				// smaller value than what is already buffered would throw, and
				// Infinity is above every finite append so the browser never
				// lowers it back.
				try { ms.duration = Infinity; } catch (e) {}
				// Over the channel, frames can be lost and the fragment
				// timeline then has holes: in 'segments' mode a hole is a
				// stall until the playhead is seeked across it, in
				// 'sequence' mode each appended fragment simply follows the
				// last, and a lost frame costs one frame of time, which is
				// the whole point of the channel. The socket loses nothing,
				// so its timeline stays as the camera wrote it.
				try { sb.mode = feed === 'datachannel' ? 'sequence' : 'segments'; } catch (e) {}
				sb.addEventListener('updateend', onUpdateEnd);
				started = true;
				onState('playing', info.codec);
				pump();
			}, { once: true });
		}

		// Keep playback at the live edge -- by seeking it forward when it has
		// fallen behind, and ONLY then.
		//
		// This used to seek whenever the buffer ran more than LIVE_EDGE ahead
		// of the playhead, whether or not the playhead was moving. That reads
		// the gap as latency to be cut, and it is not always that: part of it
		// is what the browser's decoder needs before it will output anything.
		// Chrome's hardware H.264 path sizes its reorder window from the SPS,
		// and when the SPS carries no bitstream_restriction it takes the
		// level's whole DPB -- 16 frames for a level 5.1 1080p stream, which
		// is what an Ingenic T31 emits. At the ~9 fps that camera delivers,
		// 16 frames is 1.7 s: the decoder cannot produce a frame inside the
		// 1.0 s budget, so every seek flushed it before it had produced one,
		// the next fragment found the buffer 1.0 s ahead again and seeked
		// again, and nothing reached the screen except the four frames an IDR
		// flushes out of the DPB -- once per GOP, every 12.6 s. Measured in
		// Chrome with VA-API on the lab T31: 12 frames and 46 seeks in 46 s.
		// WebRTC on the same camera and browser plays from the first second,
		// because nothing there seeks. The HiSilicon next to it never
		// showed this because its level 5.0 at 2592x1520 gives a 7-frame
		// window, 0.35 s at 20 fps, under the budget -- the same rule, one
		// camera on each side of the cliff.
		//
		// So the seek is decided on DRIFT: how much further behind playback
		// has fallen than this pipeline was seen to run. Three parts.
		//
		//  1. Nothing is seeked while nothing is moving. A pipeline that has
		//     produced no frame since it was built or last seeked is not
		//     behind, it is starting; a seek now only starts it over. The
		//     playhead advancing (past where the last look, or the last
		//     seek, left it) is the one sign that means frames are on screen
		//     in every browser -- a decoded-frame count can rise for frames a
		//     seek then discards, so it is not used.
		//
		//  2. The lag the pipeline runs at is learned, not assumed. The first
		//     time the playhead is seen moving -- at the start, and again
		//     after every seek -- the gap to the buffer's end is what this
		//     decoder and renderer need: the floor, tightened by any smaller
		//     gap seen later. A seek is made when the gap exceeds the floor
		//     by LIVE_EDGE: after a stall, a tab in the background, a link
		//     that delivered a burst. The T31 above runs 2 s behind under a
		//     hardware decoder and is never seeked for it, because no seek
		//     can shorten it: measured, seeking it once at the start cost a
		//     1.3 s blackout right after the first picture and bought 0.2 s.
		//
		//  3. The one start whose lag is not the pipeline's is a start that
		//     autoplay refused: the buffer fills while play() waits for a
		//     click, and the seconds it fills with would be learned as if a
		//     decoder needed them. A refusal is remembered, and the first
		//     movement after one is judged against a floor of zero -- the
		//     absolute budget the rule always had -- so it is seeked to the
		//     edge, and the floor is learned from where playback resumes.
		//
		// Two corrections stay unconditional, because they are not about
		// latency: a playhead under the buffer's start (the buffer was
		// trimmed under it) or past its end can only be moved.
		function syncLive() {
			try {
				if (!video.buffered.length) return;
				const start = video.buffered.start(0);
				const end = video.buffered.end(video.buffered.length - 1);
				const ct = video.currentTime;
				if (end > lastEnd) {
					if (lastEnd > 0 && appendsDone > 0) {
						const d = (end - lastEnd) / appendsDone;
						fragDur = fragDur ? fragDur * 0.9 + d * 0.1 : d;
					}
					lastEnd = end;
					appendsDone = 0;
				}
				if (ct < start || ct > end + 0.25) { seekLive(start, end); return; }
				const moving = lastCt !== null && ct > lastCt + 0.001;
				lastCt = ct;
				if (!moving) return;
				const lag = end - ct;
				if (lagLearn) { lagFloor = lag; lagLearn = false; }
				else if (lag < lagFloor) lagFloor = lag;
				if (playRefused) { playRefused = false; lagFloor = 0; }
				if (lag - lagFloor > LIVE_EDGE) seekLive(start, end);
				else catchUp(lag, ct);
			} catch (e) {}
		}
		function seekLive(start, end) {
			// A seek starts the pipeline's lag over, so catch-up gets to judge
			// it afresh.
			catching = false; catchOff = false;
			setRate(1);
			video.currentTime = Math.max(start, end - 0.1);
			// Read back rather than assumed: the browser may clamp it, and the
			// jump itself must not count as the playhead advancing.
			lastCt = video.currentTime;
			lagLearn = true;
		}

		// Drain what the start left in the buffer, by playing slightly fast.
		//
		// The floor syncLive() learns is the gap at the first frame on screen,
		// and that is mostly how much had been appended by the time play() got
		// going, not what the decoder needs. At 1x nothing ever drains it, so
		// every frame was shown that much later than WebRTC shows it (#644).
		// Playing at CATCHUP_RATE while more than CATCHUP_TARGET is buffered
		// drains it with no seek -- a seek is a blackout (see syncLive()), a
		// rate change is not.
		//
		// A pipeline that really needs the lag cannot be drained, and that is
		// told by progress, not by 'waiting': Chromium fires 'waiting' for
		// every brief underrun of a thin buffer (hundreds a minute) and shows
		// the frames all the same. When a window of CATCHUP_WINDOW seconds of
		// playback has not shortened the lag by CATCHUP_PROGRESS, catch-up is
		// off for this pipeline until it is rebuilt or seeked -- however its lag
		// moves afterwards, a pipeline that could not be drained once is not
		// tried again: a T31 under a hardware decoder, 1.7 s behind by
		// necessity, plays 2 s slightly fast and is then left alone.
		//
		// A catch-up starts only when more than one fragment's worth is
		// buffered beyond the target. With frames longer than the target -- 5M
		// at 15 fps is 67 ms a frame -- every arrival would otherwise start
		// one, the playhead would run dry just before each next frame, and the
		// picture would judder: measured, intervals of up to 115 ms where 1x
		// held 66.7 ms exactly.
		function catchUp(lag, ct) {
			if (!catching) {
				if (!catchOff && lag > CATCHUP_TARGET + Math.max(CATCHUP_SLACK, fragDur)) {
					catching = true;
					catchMin = markMin = lag;
					markCt = ct;
					setRate(CATCHUP_RATE);
				}
				return;
			}
			if (lag <= CATCHUP_TARGET) {
				catching = false;
				setRate(1);
				return;
			}
			if (lag < catchMin) catchMin = lag;
			if (ct - markCt < CATCHUP_WINDOW) return;
			if (markMin - catchMin < CATCHUP_PROGRESS) {
				catching = false;
				catchOff = true;
				setRate(1);
				return;
			}
			markCt = ct;
			markMin = catchMin;
		}
		function setRate(r) {
			try { if (video.playbackRate !== r) video.playbackRate = r; } catch (e) {}
		}

		// A fragment that starts with a producer reference time (the camera's
		// capture instant, ISO 14496-12 prft): sample the lag and append from
		// the moof, which is what the browser's byte-stream parser expects
		// first. A view, not a copy. Anything else is appended as it came.
		function readPrft(u8) {
			if (u8.length < 32 || u8[4] !== 0x70 || u8[5] !== 0x72 || u8[6] !== 0x66 || u8[7] !== 0x74) return u8;
			const size = ((u8[0] << 24) | (u8[1] << 16) | (u8[2] << 8) | u8[3]) >>> 0;
			if (size < 32 || size > u8.length) return u8;
			const secs = (((u8[16] << 24) | (u8[17] << 16) | (u8[18] << 8) | u8[19]) >>> 0) - 2208988800;
			const frac = ((u8[20] << 24) | (u8[21] << 16) | (u8[22] << 8) | u8[23]) >>> 0;
			const wallMs = secs * 1000 + Math.round(frac / 4294967.296);
			lagMs.push(Date.now() - wallMs);
			if (lagMs.length > LAG_KEEP) lagMs.shift();
			return u8.subarray(size);
		}

		function onBinary(buf) {
			const meta = nextMeta;
			nextMeta = null;
			// The channel names its messages; a fragment before any init, or
			// while the picture waits for the keyframe after a gap, is not
			// appended — the decoder would have nothing to decode it against.
			if (meta && meta.kind === 3) {
				if (!started && !ms) {
					discarded++;
					requestIdrLimited();
					return;
				}
				if (meta.gap) awaitKey = true;
				if (awaitKey) {
					if (!meta.key) { discarded++; return; }
					awaitKey = false;
				}
			}
			// A redundant init (see onInit) is followed by its binary moov; drop
			// that one segment so it is not re-appended to the running buffer.
			if (skipInitBinary) { skipInitBinary = false; return; }
			rxBytes += buf.byteLength || 0;
			queue.push(readPrft(new Uint8Array(buf)));
			if (queue.length > MAX_QUEUE) queue.splice(0, queue.length - MAX_QUEUE);
			pump();
			syncLive();
			// A refusal is remembered for syncLive(): the seconds that pile up
			// in the buffer while autoplay waits for a click are not what the
			// pipeline needs, and must not be learned as if they were.
			if (video.paused) {
				video.play().catch(function () { playRefused = true; });
				// Whatever play() reported, if it is still a muted paused picture
				// the first user gesture must be able to start it (#317).
				if (video.muted) armPlayGesture();
			}
		}

		// A keyframe request of this end's own, rate-limited the way the
		// software rung limits its: a fragment with nothing to decode it
		// against is worth one request, not one per fragment.
		let lastIdrAt = 0;
		function requestIdrLimited() {
			const now = Date.now();
			if (now - lastIdrAt < 3000) return;
			lastIdrAt = now;
			requestIdr();
		}

		// Whether this open goes over the channel: only for a video-only
		// session (the channel carries no audio track), only when the
		// channel module says it is worth trying, and never after it failed
		// on this player.
		function useChannel() {
			const D = DC();
			return !wantAudio && !dcBlocked && !!(D && D.eligible && D.eligible());
		}

		function open() {
			if (closed) return;
			// One socket per player, held where the sockets are made rather
			// than trusted of every caller that leads here.
			discard(ws);
			freshVideo();
			const proto = location.protocol === 'https:' ? 'wss' : 'ws';
			onState('connecting');
			awaitKey = false;
			nextMeta = null;
			gotSignal = false;
			// The feed: the channel when it can be, else the socket. Both
			// present the same handlers, so from here on nothing cares.
			let sock;
			if (useChannel()) {
				feed = 'datachannel';
				sock = DC().open({ stream: stream, iceServers: opts.iceServers,
					origin: opts.origin, session: opts.session });
				sock.onmeta = function (m) { nextMeta = m; };
			} else {
				feed = 'websocket';
				// The camera this player watches: this page's own, or the
				// one `opts.origin` names with the session it brokered
				// (preview-signal.js says how the two are spelt).
				const ep = window.MajesticSignal && window.MajesticSignal.endpoint
					? window.MajesticSignal.endpoint(opts)
					: { base: proto + '://' + location.host, query: '' };
				// majestic's spelling of the stream id (preview-signal.js)
				const sq = window.MajesticSignal && window.MajesticSignal.streamQuery
					? window.MajesticSignal.streamQuery(stream)
					: 'stream=' + (stream % 3) + (stream >= 3 ? '&camera=' + Math.floor(stream / 3) : '');
				let url = ep.base + '/ws/video?' + sq;
				if (wantAudio && audioPrefs) url += '&audio=' + audioPrefs;
				url += ep.query;
				sock = new WebSocket(url);
			}
			// Each handler is bound to its own socket, so an error late in a
			// session's life closes the session that raised it and not
			// whichever one happens to be in the slot by then.
			ws = sock;
			sock.binaryType = 'arraybuffer';
			sock.onopen = function () { backoff = 1000; armSignalTimer(); };
			sock.onmessage = function (e) {
				if (typeof e.data === 'string') {
					let info; try { info = JSON.parse(e.data); } catch (_) { return; }
					if (info && info.type === 'init') onInit(info);
					return;
				}
				onBinary(e.data);
			};
			sock.onclose = function (ev) {
				if (ws !== sock) return;
				ws = null;
				if (closed) return;
				if (feed === 'datachannel') {
					dcEnded = (ev && ev.reason) || 'closed';
					// The channel is gone, for whatever reason: not a
					// reconnect, which counts toward `unreachable`, but the
					// same open over the socket, now. The camera was never
					// out of reach — this path was. Silenced like any retired
					// socket, so nothing it says later reaches this player.
					dcBlocked = true;
					discard(sock);
					teardownMse();
					open();
					return;
				}
				reconnect();
			};
			sock.onerror = function () { try { sock.close(); } catch (e) {} };
		}

		function reconnect() {
			// Before the backoff rather than after it: until this socket is
			// closed the camera is still encoding and sending for it, and the
			// reconnect is about to ask for a second one. The video element
			// raising an error is the path that used to skip this.
			discard(ws);
			ws = null;
			teardownMse();
			if (closed || reconnectTimer) return;
			if (++failCount >= 6) { onState('mjpeg', 'unreachable'); stop(); return; }
			reconnectTimer = setTimeout(function () {
				reconnectTimer = null;
				backoff = Math.min(backoff * 2, 8000);
				open();
			}, backoff);
		}

		function stop() {
			clearTimeout(signalTimer);
			discard(ws);
			ws = null;
			teardownMse();
		}

		function requestIdr() {
			if (ws && ws.readyState === 1) ws.send(JSON.stringify({ request: 'idr' }));
		}

		function reopen() {
			backoff = 1000;
			failCount = 0;
			// A deliberate switch (Main/Sub, audio) is a fresh decode context:
			// the new stream must not inherit the old one's decode strikes, or a
			// single error on it within DECODE_RESET_MS of an earlier one would
			// route it straight to software/MJPEG (only reconnect(), the error
			// path, keeps the count).
			decodeErrs = 0; lastDecodeAt = 0;
			stop();
			if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
			reconnectTimer = setTimeout(function () { reconnectTimer = null; open(); }, 300);
		}

		function setStream(n) {
			n = n | 0;
			if (n === stream) return;
			stream = n;
			reopen();
		}

		// Whether the stream carries an audio track is fixed when the socket
		// opens, so toggling it reconnects — the same brief cut as switching
		// Main/Sub. Muting is not just an element flag: it drops the
		// subscription so the camera stops encoding audio for nobody. Must be
		// called from a click, or autoplay policy blocks unmuted playback.
		function setAudio(on) {
			on = !!on && !!audioPrefs;
			if (audioOnly) {
				// From the click, so the browser lets the sound play.
				listening = on;
				video.muted = !on;
				if (on) video.play().catch(function () {});
				return;
			}
			if (on === wantAudio) return;
			wantAudio = on;
			video.muted = !on;
			reopen();
		}

		function setVolume(v) {
			volume = Math.max(0, Math.min(1, +v || 0));
			try { video.volume = volume; } catch (e) {}
		}

		function audioSupported() { return !!audioPrefs; }

		// What this transport can honestly measure about itself, once a
		// second: the bytes the socket delivered, how much decoded future the
		// element is sitting on (the number that separates it from WebRTC's
		// jitter buffer), the element's own dropped-frame accounting, and how
		// often playback had to wait. No RTT, no loss counter, no capacity
		// estimate — TCP hides all three, which is not a measurement gap but
		// the finding.
		function statsTick() {
			if (!started || closed) return;
			const s = { transport: 'mse', feed: feed, rxBytes: rxBytes, stalls: stallCount, discarded: discarded, dcEnded: dcEnded };
			// Capture-to-arrival from the fragments' producer reference times,
			// when the camera sends them: the summary and the raw samples
			// since the last tick, for whoever wants its own percentiles.
			if (lagMs.length) {
				const sorted = lagMs.slice().sort(function (a, b) { return a - b; });
				const at = function (p) { return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]; };
				s.lag = { n: sorted.length, p50: at(0.5), p95: at(0.95), max: sorted[sorted.length - 1] };
				s.lagMs = lagMs;
				lagMs = [];
			}
			// What the channel measured about itself, beside the element's
			// own accounting. Only while it is the feed: a socket has none of
			// these, and absent is not zero.
			if (feed === 'datachannel' && ws && ws.stats) s.dc = ws.stats();
			try {
				const q = video.getVideoPlaybackQuality &&
					video.getVideoPlaybackQuality();
				if (q) {
					s.totalFrames = q.totalVideoFrames;
					s.droppedFrames = q.droppedVideoFrames;
				}
			} catch (e) {}
			try {
				if (video.buffered.length) {
					s.bufferedMs = Math.max(0,
						(video.buffered.end(video.buffered.length - 1) -
							video.currentTime) * 1000);
				}
			} catch (e) {}
			s.width = video.videoWidth || 0;
			s.height = video.videoHeight || 0;
			onStats(s);
		}

		function destroy() {
			closed = true;
			if (statsTimer) { clearInterval(statsTimer); statsTimer = null; }
			if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
			stop();
		}

		if (!mseOk) {
			onState('mjpeg', 'no-mse');
			return {
				setStream: function () {}, requestIdr: function () {},
				setAudio: function () {}, setVolume: function () {},
				audioSupported: function () { return false; },
				setMic: function () {}, micSupported: function () { return false; },
				destroy: function () {}, supported: false,
			};
		}

		open();
		if (onStats) statsTimer = setInterval(statsTick, 1000);
		return {
			setStream: setStream, requestIdr: requestIdr,
			setAudio: setAudio, setVolume: setVolume,
			audioSupported: audioSupported,
			// MSE carries one direction only: there is no way to send a
			// microphone up a media-source stream. The façade keeps the shape
			// so the page never asks which transport it attached.
			setMic: function () {}, micSupported: function () { return false; },
			destroy: destroy, supported: true,
		};
	}

	return { attach: attach };
})();
