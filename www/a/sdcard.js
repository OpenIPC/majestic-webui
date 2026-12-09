// SD-card page: JSON status + format/mount/fsck ops + recording integration.
(function () {
	const SD = $('#sd');
	let state = null, cfg = {}, timer = null;
	// The recorder half, which the SD endpoint cannot see: a card can be mounted
	// read-write with room on it and still be losing footage, and nothing in the
	// filesystem says so.
	//
	//   { v: … }         a reading
	//   { absent: true } majestic answered and has no such endpoint
	//   null             not asked yet, or the ask failed
	let recorder = null;
	// Achieved write rate, derived from the heartbeat's own snapshot of the
	// previous poll rather than from bookkeeping of our own — that snapshot and
	// its `dt` are there for exactly this, and main.js explains why the window
	// is the browser's monotonic clock and not the camera's.
	let rateBps = null;
	let speed = null, speedBusy = false, speedErr = '', speedRec = false;
	// In-flight presses, and errors from them. Module scope for the reason
	// everything else here is: load() re-renders the page every five seconds
	// underneath whatever the operator is doing, so anything a render has to
	// put back must survive one.
	let scanBusy = false, scanErr = '', checkBusy = false, checkErr = '';
	// Has the recorder been behind for long enough to be worth saying so?
	//
	// The claim is about a WINDOW, and only this side can define one: the
	// counters are since-boot, so a single queued clip during a thunderstorm
	// last Tuesday would otherwise leave the page warning for ever. Two
	// consecutive heartbeats with something waiting is the shortest window
	// that is not just one sample's noise, and it clears itself the moment the
	// queue drains — which is what makes it an early warning rather than
	// another flag nothing can turn off.
	let queuedTicks = 0;
	let dropping = false;
	let sawPrev = false;
	// Module scope, not per-invocation: the dialog's close listener is
	// attached once, so a flag living inside openSwap() would go on setting
	// the first swap's variable for the life of the page. Only one swap can
	// run at a time, which is what makes one flag the right shape.
	let swapStopped = false;
	// The last markup drawn with its live chunks blanked, and the last chunks
	// actually written. Together they are what lets a poll that changed nothing
	// leave the page alone -- see render().
	let lastShape = null, lastLive = null;
	// Did the last status poll fail? It has to be a state rather than something
	// written straight to the page, because render() decides what is on screen
	// by comparing against what it last drew -- and anything that writes behind
	// its back leaves that comparison describing a page nobody can see. A
	// failure that did so left the notice up for good: the next poll to succeed
	// found the shape unchanged, painted into blocks the notice had replaced,
	// and painted into nothing at all.
	let loadErr = false;
	// Which panel is showing. A module variable rather than localStorage, which
	// throws outright in some privacy configurations -- and this is a choice
	// worth keeping across a poll, not across a visit.
	let tab = 'perf';
	// The two traces on the Performance panel. Handles rather than samples:
	// MjCharts keeps its own history against its own host, so a rebuild -- rare,
	// and only when the page really changed -- starts them again rather than
	// replaying points at timestamps they did not have.
	let chRate = null, chQueue = null;

	function esc(s) { return String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])); }
	// esc() above does not touch quotes, which is fine everywhere it is used --
	// between tags. A value going into a quoted attribute needs the quote as
	// well, and using the wrong one there is how a title attribute ends and
	// markup begins.
	function attrEsc(s) { return esc(s).replace(/"/g, '&quot;'); }
	function humanBytes(n) {
		n = +n || 0;
		if (n >= 1073741824) return (n / 1073741824).toFixed(1) + ' GB';
		if (n >= 1048576) return (n / 1048576).toFixed(0) + ' MB';
		if (n >= 1024) return (n / 1024).toFixed(0) + ' KB';
		return n + ' B';
	}
	function recPrefix() { return (mjGet(cfg, 'records.path') || '').split('%')[0].replace(/\/+$/, ''); }

	function api(qs) { return apiFetch('/cgi-bin/j/sdcard.cgi' + (qs ? '?' + qs : ''), { credentials: 'same-origin' }).then(r => r.json()); }
	function op(p) {
		return apiFetch('/cgi-bin/j/sdcard.cgi', {
			method: 'POST', credentials: 'same-origin',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams(p).toString(),
		}).then(r => r.json());
	}
	function setConfig(obj) {
		return apiFetch('/api/v1/config', {
			method: 'POST', credentials: 'same-origin',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(obj),
		}).then(r => r.ok);
	}

	function load() {
		// fetch config fresh each time (so record-toggle changes show immediately)
		return apiFetch('/api/v1/config.json', { credentials: 'same-origin' })
			.then(r => r.ok ? r.json() : {}).catch(() => ({}))
			.then(c => { cfg = c; const rp = recPrefix(); return api(rp ? 'rec=' + encodeURIComponent(rp) : ''); })
			.then(d => { state = d; loadErr = false; render(); })
			.catch(() => { loadErr = true; render(); });
	}

	// `ok` is spelled out rather than left as the default: render() calls this
	// with {} before the first fetch lands and after a failed one, and an
	// unknown card must not be badged as a healthy one.
	function badge(d) {
		switch (d.health) {
		case 'ok': return '<span class="badge text-bg-success">Mounted</span>';
		case 'readonly': return '<span class="badge text-bg-danger">Read-only</span>';
		case 'unreadable': return '<span class="badge text-bg-danger">No filesystem</span>';
		case 'unformatted': return '<span class="badge text-bg-danger">Unformatted</span>';
		case 'unmounted': return '<span class="badge text-bg-warning">Not mounted</span>';
		default: return '<span class="badge text-bg-secondary">No card</span>';
		}
	}

	// What to do about a card that cannot be recorded to. `fsck` is the right
	// answer where the firmware has the helper for this filesystem, and is not
	// an answer at all where it does not: busybox ships the generic `fsck`
	// wrapper on every build, but it only execs `fsck.<fs>`, and a build
	// without dosfstools has no fsck.vfat for it to find. Saying "run Check"
	// there would send people after a button the page has not drawn.
	function remedy(d) {
		if (d.canFsck) {
			return {
				text: 'Checking the filesystem is the next step: it unmounts the card, repairs what it can and mounts it back.',
				btn: '<button class="btn btn-sm btn-danger" data-act="fsck">Check and repair</button>',
			};
		}
		return {
			text: (d.fs
				? 'This firmware ships no <code>fsck.' + esc(d.fs) + '</code>, so there is no repair to offer: ' +
					'copy off anything you still need, then reformat.'
				: 'With no filesystem to read there is nothing a repair tool could work on — the card has to be reformatted.') +
				' A card that goes bad again soon afterwards is worn out; replace it.',
			btn: '<button class="btn btn-sm btn-danger" data-act="format">Format the card…</button>',
		};
	}

	// Kernel messages, when there are any. Shown as corroboration and never as
	// a verdict: the ring buffer is small and chatty, so the errors that
	// stopped a recording hours ago have usually scrolled out of it. An empty
	// list means nothing was found, not that nothing happened — which is why
	// this renders nothing at all rather than "no errors".
	function kernelLines(d) {
		if (!d.fsErrors || !d.fsErrors.length) return '';
		return '<div class="mt-2"><div class="x-small text-secondary mb-1">Recent kernel messages about this card:</div>' +
			'<pre class="x-small mb-0" style="white-space:pre-wrap">' + esc(d.fsErrors.join('\n')) + '</pre></div>';
	}

	// The one thing the rest of the page cannot tell you. Everything else here
	// — capacity, free space, the storage bar — reads exactly the same on a
	// card that has been read-only since lunchtime as on a healthy one.
	function health(d) {
		let title, body;
		if (d.health === 'readonly') {
			title = 'This card is mounted read-only.';
			body = 'Nothing can be written to it, so recording is not running — whatever the free space below says. ' +
				'The kernel drops a card to read-only the moment its filesystem stops making sense ' +
				'(<code>errors=remount-ro</code>), so treat this as a damaged filesystem. ';
		} else if (d.health === 'unreadable') {
			title = 'No filesystem can be read from this card.';
			body = 'The partition is there, but nothing on the camera recognises what is inside it — ' +
				'it was either never formatted, or the filesystem is damaged past recognition. ';
		} else {
			return '';
		}
		const fix = remedy(d);
		// The verdict is the sentence; what to do about it, the kernel's
		// corroboration and the button go in the notice's body row. This is the
		// one call site in the tree that needs that row -- everything else the
		// component carries is one line and an action.
		return mjNotice('danger', '<strong>' + title + '</strong> ' + body, {
			body: fix.text + kernelLines(d) + '<div class="mt-2">' + fix.btn + '</div>',
		});
	}

	function storageBar(d) {
		if (!d.mounted || !d.totalKb) return '';
		const total = d.totalKb * 1024, used = d.usedKb * 1024;
		const rec = Math.min(d.recBytes || 0, used), other = Math.max(0, used - rec), free = Math.max(0, total - used);
		const segs = [];
		if (rec > 0) segs.push({ name: 'Recordings', b: rec, c: '#4c60d8' });
		if (other > 0) segs.push({ name: 'Other', b: other, c: '#e08a3c' });
		const bar = segs.map(s => '<div class="seg" style="width:' + (s.b / total * 100).toFixed(2) + '%;background:' + s.c + '" title="' + s.name + ' ' + humanBytes(s.b) + '"></div>').join('');
		const leg = segs.map(s => '<span><i class="dot" style="background:' + s.c + '"></i>' + s.name + ' <span class="text-secondary">' + humanBytes(s.b) + '</span></span>').join('')
			+ '<span><i class="dot dot-free"></i>Free <span class="text-secondary">' + humanBytes(free) + '</span></span>';
		// The free figure is what df reports, and df keeps reporting the space
		// that was free at the moment the kernel stopped letting anything use
		// it. Left unqualified it is the single most misleading number on this
		// page — the reason a dead card reads as healthy.
		const cap = d.health === 'readonly'
			? '<span class="text-danger">' + humanBytes(free) + ' free, but nothing can be written</span>'
			: '<span class="text-secondary">' + humanBytes(used) + ' of ' + humanBytes(total) + ' used</span>';
		// Where the recorder starts deleting the oldest clip to make room. It
		// is the number that explains why a card sits at 94% for ever and is
		// not filling up, which is the commonest thing people read as a fault.
		//
		// It is also a promise about future writes, so it is not drawn where
		// there are none: a read-only card, or one the span probe found
		// smaller than it claims, reports free space that is fiction, and a
		// line saying when deletion starts would be the same fiction twice.
		// It also needs something to be deleting. records.maxUsage is one global
		// threshold, and a card the recorder is not pointed at is never swept
		// by it -- a spare card in the slot would otherwise be told its oldest
		// clips go at 95% when nothing will ever touch them.
		const maxUse = +mjGet(cfg, 'records.maxUsage');
		const trusted = d.health === 'ok' && configuredHere(d)
			&& !(d.probe && (d.probe.state === 'wrapped' || d.probe.state === 'unstored'));
		const mark = (trusted && maxUse > 0 && maxUse < 100) ? maxUse : 0;
		return '<div class="d-flex justify-content-between x-small mb-1"><span class="fw-semibold">Storage</span>' + cap + '</div>'
			+ '<div class="mj-ret"><div class="storage-bar">' + bar + '</div>'
			+ (mark ? '<div class="mj-ret-mark" style="left:' + mark + '%"></div>' : '')
			+ '</div>'
			// Past the middle of the bar the caption is hung by its right edge
			// from the mark, before it by its left, so it always grows back into
			// the bar instead of off the side of the card. See the rule in the
			// stylesheet for what centring it used to cost a phone (#566).
			+ (mark ? '<div class="mj-ret-cap"><span style="'
				+ (mark > 50 ? 'right:' + (100 - mark) : 'left:' + mark)
				+ '%">oldest clips deleted at '
				+ esc(String(mark)) + '%</span></div>' : '<div class="mb-2"></div>')
			+ '<div class="storage-legend x-small mb-2">' + leg + '</div>';
	}

	// Video rates are read in Mbit/s from about 1 Mbit/s up, which is where the
	// switch belongs — on the figure being shown, not on the bytes behind it.
	// Deciding at 1e6 BYTES put the changeover at 8 Mbit/s and printed an
	// ordinary stream as "3439 kbit/s".
	function bitrate(bps) {
		const bits = bps * 8;
		if (bits >= 1e6) return (bits / 1e6).toFixed(1) + ' Mbit/s';
		return Math.round(bits / 1e3) + ' kbit/s';
	}
	// A latency, not a length of footage — which is why this is here and not
	// the verdict file's duration(). A pause is worth reading to the
	// millisecond and never rounds up to a friendly word; footage lost is the
	// opposite, and the two must not be formatted by the same function just
	// because both are made of seconds.
	function pause(n) {
		if (n >= 60) return Math.floor(n / 60) + ' min ' + Math.round(n % 60) + ' s';
		if (n >= 10) return n.toFixed(0) + ' s';
		if (n >= 1) return n.toFixed(2) + ' s';
		return Math.round(n * 1000) + ' ms';
	}
	// Footage, in the words every other page uses for it.
	function lostFootage(sec) {
		const V = window.MajesticStorageVerdict;
		return V ? V.duration(sec) : Math.round(sec) + ' s';
	}
	function num(v, k) { return (v && typeof v[k] === 'number') ? v[k] : null; }

	function ratingNote(d) {
		const r = d.rating;
		if (!r || r.appClass) return '';
		return '<div class="x-small text-secondary mb-3">' +
			'The Class, U and V marks on a card are all measured on one long uninterrupted write. ' +
			'<strong>A1 and A2 are the only ones that promise anything about many small reads and writes at once</strong> — ' +
			'which is what this camera does when it deletes old clips to make room while it is still recording. ' +
			'A card without one can meet every number on its label and still pause long enough to lose footage.' +
			'</div>';
	}

	// What the card is actually doing, which is the half no filesystem check
	// can reach. Every figure is gated on having been read: a counter this
	// majestic does not publish is left out, never drawn as a zero, because a
	// zero here reads as "nothing has gone wrong".
	function liveRows() {
		if (!recorder || recorder.absent || !recorder.v) return '';
		const v = recorder.v;
		// A recorder that has written nothing has measured nothing, and its
		// counters all sit at zero. Drawing them would answer "has this card
		// kept up?" with a row of reassuring noughts on a camera that has never
		// asked the card for anything.
		if (num(v, 'records_fragments_written_total') === 0) return '';
		const rows = [];
		if (rateBps !== null) {
			rows.push('<dt>Writing now</dt><dd>' + (rateBps > 1000
				? esc(bitrate(rateBps))
				: '<span class="text-secondary">nothing is being written</span>') + '</dd>');
		}
		const worst = num(v, 'records_fsync_us_max');
		if (worst !== null) {
			rows.push('<dt>Longest pause</dt><dd>' + esc(pause(worst / 1e6)) + '</dd>');
		}
		// Ticks are microseconds of presentation time — the same derivation the
		// Recordings page makes. The fragment count beside it is not seconds:
		// fragment length is configurable, so counting fragments and calling
		// them seconds is right only at the default.
		const frags = num(v, 'records_fragments_dropped_total');
		const ticks = num(v, 'records_dropped_ticks_total');
		if (frags !== null) {
			rows.push('<dt>Footage dropped</dt><dd>' + (frags > 0
				// text-warning, and deliberately not the -emphasis variant of
				// it: that is a real Bootstrap 5.3 class, but it appears
				// nowhere else in this tree, so the purged stylesheet carries
				// no rule for it and the value would have drawn in the body
				// colour. Naming it even in a comment is enough to pull the
				// rule back in and fail the purgecss job — the extractor reads
				// this file as raw text and cannot tell a comment from markup.
				// (Writing the name here to illustrate that is, of course, how
				// this comment first failed the job itself.)
				? '<span class="text-warning">' + frags + (frags === 1 ? ' fragment' : ' fragments') +
					(ticks !== null ? ' (' + esc(lostFootage(ticks / 1e6)) + ' of video)' : '') + '</span>'
				: 'none') + '</dd>');
		}
		// Both error counters in one row: they are the same fault caught at
		// different depths, and listing them apart invites reading two zeroes
		// as twice the reassurance. records_short_writes_total is deliberately
		// not among them — a write that took more than one call succeeded.
		const errs = ['records_write_errors_total', 'records_sync_errors_total']
			.map(k => num(v, k)).filter(n => n !== null);
		if (errs.length) {
			const total = errs.reduce((a, b) => a + b, 0);
			rows.push('<dt>Write errors</dt><dd>' + (total > 0
				? '<span class="text-danger">' + total + '</span>' : 'none') + '</dd>');
		}
		const q = num(v, 'records_queue_fragments');
		if (q !== null) {
			const qb = num(v, 'records_queue_bytes');
			rows.push('<dt>Waiting to be written</dt><dd>' + q +
				(q > 0 && qb ? ' <span class="text-secondary">(' + humanBytes(qb) + ')</span>' : '') + '</dd>');
		}
		// Counters majestic has always published and nothing read. Each one is
		// a fact about the card that the four above cannot show: a reopen is
		// the recorder having had to start the file again, a skip is a fragment
		// it never attempted, and a cleanup is a clip deleted to make room --
		// which on a card that is quietly smaller than it claims is the number
		// that climbs while everything else stays at zero.
		const reopens = num(v, 'records_reopens_total');
		if (reopens) rows.push('<dt>Files reopened</dt><dd>' + reopens + '</dd>');
		const skipped = num(v, 'records_fragments_skipped_total');
		if (skipped) rows.push('<dt>Fragments skipped</dt><dd>' + skipped + '</dd>');
		const unlinks = num(v, 'records_cleanup_unlinks_total');
		if (unlinks) rows.push('<dt>Old clips deleted for room</dt><dd>' + unlinks + '</dd>');
		return rows.join('');
	}

	// The measured half, for a camera that is not recording yet — which is
	// exactly the camera whose owner has come here to find out whether the card
	// is the problem. The counters above are silent until recording has worked
	// at least once.
	// The sequential floor the card's own marks promise, in MB/s, or 0 when it
	// claims none. Class N and UHS U1/U3 and V-classes are all minimum
	// sustained sequential write rates, so the highest of them is the number
	// the card is holding itself to.
	function ratedFloor(r) {
		if (!r) return 0;
		const uhs = r.uhsGrade === 3 ? 30 : (r.uhsGrade === 1 ? 10 : 0);
		return Math.max(r.speedClass || 0, uhs, r.videoClass || 0);
	}

	// Measured well under what the card promises — and the card is not
	// necessarily the one at fault.
	//
	// Written after measuring a Class 10 card at 4.7 MB/s on an hi3518ev200 +
	// jxf22, where a RAW read straight off the block device managed the same
	// 4.7 MB/s against a CPU that copies 40 MB/s: the host controller was the
	// ceiling, not the card. Printing "claims 10, delivers 4.7" there invites somebody
	// to replace a perfectly good card and measure exactly the same figure
	// again. The rated floors are quoted for a card reader, not for a camera
	// built around a 440 MHz ARM926.
	//
	// So this says the two numbers disagree and declines to say which is
	// wrong, which is all the page actually knows.
	function shortfallNote(d, mbs) {
		const floor = ratedFloor(d.rating);
		if (!floor || mbs >= floor * 0.8) return '';
		return '<div class="x-small text-secondary mb-2">' +
			'That is below the ' + floor + ' MB/s this card’s markings promise — but the rating is quoted for a ' +
			'card reader, and on some cameras the slot itself is the slower half. A figure under the rating ' +
			'does not on its own mean the card is at fault.</div>';
	}

	function speedBlock(d) {
		let out = '';
		if (speed) {
			const bytes = num(speed, 'bytes'), wms = num(speed, 'writeMs');
			const rms = num(speed, 'readMs'), worst = num(speed, 'worstMs');
			const rows = [];
			let mbs = null;
			// Every figure gated on the pair it is made of. A duration of zero
			// is not a fast card, it is a clock that was not read — and
			// dividing by it puts "Infinity MB/s" on the page as a measurement.
			if (bytes !== null && wms !== null && wms > 0) {
				mbs = bytes / (wms / 1000) / 1048576;
				rows.push('<dt>Sequential write</dt><dd>' + esc(mbs.toFixed(1)) + ' MB/s'
					+ ' <span class="text-secondary">(' + esc((bytes / 1048576).toFixed(0)) + ' MB)</span></dd>');
			}
			if (bytes !== null && rms !== null && rms > 0) {
				rows.push('<dt>Read back</dt><dd>'
					+ esc((bytes / (rms / 1000) / 1048576).toFixed(1)) + ' MB/s</dd>');
			}
			if (worst !== null) {
				rows.push('<dt>Longest pause</dt><dd>' + esc(pause(worst / 1000)) + '</dd>');
			}
			if (rows.length) out += '<dl class="small list mb-2">' + rows.join('') + '</dl>';
			// Measured against a card that had a second writer on it. Saying so
			// is the difference between a figure and a misleading one: a test
			// run beside a live recorder reads slower than the card is, and
			// somebody would otherwise replace a card that was fine.
			//
			// Known here rather than asked of the endpoint: the configured
			// destination is in the config this page already holds and whether
			// bytes are moving is in the heartbeat it already receives, so
			// nothing needs to fetch it back out of the daemon.
			if (speedRec) {
				out += '<div class="x-small text-secondary mb-2">The camera was recording to this card while it was measured, ' +
					'so both were writing at once — the card on its own is faster than this.</div>';
			}
			if (mbs !== null) out += shortfallNote(d, mbs);
		}
		if (speedErr) out += mjNotice('warn', esc(speedErr));
		const dis = (!d.mounted || d.health === 'readonly' || speedBusy) ? ' disabled' : '';
		out += '<button class="btn btn-sm btn-outline-secondary" id="sd-speed"' + dis + '>'
			+ (speedBusy ? '<span class="spinner-border spinner-border-sm"></span> Measuring…' : 'Measure this card')
			+ '</button>';
		return out;
	}

	// Why there are no figures, when there are none — and the three reasons are
	// not one sentence.
	//
	//   null            the heartbeat has not landed, or failed. Nothing is
	//                   established, so nothing is said: an unknown may not be
	//                   turned into a fact, here as anywhere else.
	//   { absent }      majestic answered and publishes no recording counters.
	//                   That is a fact about this build, not about this card,
	//                   and the measurement below still works.
	//   nothing written the counters exist and are empty because the camera has
	//                   never asked this card for anything.
	function liveNote() {
		if (recorder === null) return '';
		if (recorder.absent) {
			return '<div class="x-small text-secondary mb-3">' +
				'This camera does not report what its recorder is doing, so the measurement below is the only ' +
				'thing that can speak for the card here.</div>';
		}
		if (num(recorder.v, 'records_fragments_written_total') !== 0) return '';
		return '<div class="x-small text-secondary mb-3">' +
			'Nothing has been recorded to this card since the camera started, so there is nothing measured to ' +
			'show. The test below writes to the card itself and times it.</div>';
	}

	// Can this camera pause its recorder on request?
	//
	// Every step of the swap is downstream of that one, so a camera that
	// cannot do it is offered a wizard that fails on its first operation and
	// tells the operator their camera is broken -- it is not, it is older.
	// The capability is read from the heartbeat rather than guessed from a
	// version string: the gauge exists exactly when the endpoints do, because
	// the same change added both.
	//
	// Three answers. Before the first heartbeat nothing is known, and drawing
	// a disabled button then would be a verdict on evidence that has not
	// arrived yet -- the button appears a moment later instead.
	function swapSupport() {
		if (!recorder) return 'unknown';
		if (recorder.absent) return 'no';
		return typeof recorder.v.records_stood_down === 'number' ? 'yes' : 'no';
	}

	// Is the recorder writing to THIS card right now?
	//
	// Both halves are already on this page: where the clips are configured to
	// go, from the config it fetches every five seconds, and whether bytes are
	// actually moving, from the heartbeat every page receives. Asking the
	// endpoint to work it out and hand the answer back would be a CGI relaying
	// what the daemon already tells the browser directly — and a relay can be
	// wrong about it in a way the daemon never is.
	// Is the recorder CONFIGURED to write to this card? Enabled, and pointed at
	// the mountpoint or somewhere under it -- records.path is a strftime
	// template, so the directory it starts in is the part that names a card.
	//
	// Its own function because three things ask it and they must not disagree:
	// whether to say "recording to this card", whether to offer the button
	// that makes it so, and whether the storage bar may draw the line the
	// recorder deletes at. A second card in a reader is mounted and healthy
	// and nothing deletes from it.
	function configuredHere(d) {
		if (!d || !d.mounted || !d.mountpoint) return false;
		if (mjGet(cfg, 'records.enabled') !== true) return false;
		const pre = recPrefix();
		if (!pre) return false;
		return pre === d.mountpoint || pre.lastIndexOf(d.mountpoint + '/', 0) === 0;
	}

	function recordingHere() {
		if (!configuredHere(state)) return false;
		// Configured here is not the same as writing here. A rate that has not
		// been derived yet is not evidence of either.
		return rateBps !== null && rateBps > 1000;
	}

	// ------------------------------------------------------ Card health ---
	//
	// Three kinds of evidence about one card, in one place, each saying which
	// state its own evidence is in. The wording is MajesticSdHealth's, which is
	// pure and tested; what lives here is the markup and the two buttons.
	//
	// Without that module the block simply does not render -- the page keeps
	// everything else it had, rather than showing three empty rows.
	const HEALTH_ICON = { ok: '✓', warn: '!', bad: '✕', unknown: '?', none: '–' };
	const HEALTH_CLS = {
		ok: 'text-success', warn: 'text-warning', bad: 'text-danger',
		unknown: 'text-secondary', none: 'text-secondary',
	};

	// One line of evidence: a mark, a label, the action that settles it, and
	// the sentence. The action shares the label's line rather than sitting
	// under the sentence, which is where it used to be -- furthest from the
	// words telling you to press it, and below a paragraph that on the
	// counterfeit verdict runs to four lines.
	function healthLine(label, line, opts) {
		const o = opts || {};
		return '<div class="mj-health-row">'
			+ '<div class="mj-health-mark ' + HEALTH_CLS[line.level] + '">'
			+ esc(HEALTH_ICON[line.level] || '–') + '</div>'
			+ '<div><div class="mj-ev-head"><span class="mj-cap">' + esc(label) + '</span>'
			+ '<span class="mj-live-rule"></span>' + (o.btn || '') + '</div>'
			+ '<div class="mj-ev-txt">' + esc(line.text) + '</div>'
			+ (o.below || '') + '</div></div>';
	}

	// What the scan is doing, as a bar and a sentence -- and the bar is only
	// ever the worker's own two numbers. A page that works out its own
	// percentage is worse than one with no bar at all, because it is believed.
	function scanProgress(d) {
		const sc = d.scan;
		if (!sc || sc.state !== 'running') return '';
		const total = +sc.total || 0, got = +sc.bytes || 0;
		const pct = total > 0 ? Math.min(100, Math.round(got * 100 / total)) : 0;
		return '<div class="progress mt-2" style="height:.5rem">'
			+ '<div class="progress-bar" style="width:' + pct + '%"></div></div>'
			+ '<div class="x-small text-secondary mt-1">'
			+ humanBytes(got) + ' of ' + humanBytes(total) + ' — '
			+ (sc.phase === 2
				// Says what the sweep actually does. It starts at the beginning
				// of the device and runs to the end, so it covers the
				// recordings again on its way through -- describing it as only
				// the space between them would be a claim about work that is
				// not being done, and would not account for the progress total.
				? 'now sweeping the whole card, including the parts already read.'
				: 'reading the recordings.')
			+ (sc.direct === false
				? ' This camera cannot read past its own cache, so the check is slower and the '
					+ 'camera’s memory is being used for it.'
				: '')
			+ '</div>';
	}

	// Where an unreadable piece is. A filename and an offset, because that is
	// what phase one can give and what somebody can act on; phase two can only
	// give an address, and says so by naming the device instead of a clip.
	function scanFindings(d) {
		const sc = d.scan;
		const f = (sc && sc.findings) || [];
		if (!f.length) return '';
		return '<ul class="small mt-2 mb-0">'
			+ f.map(x => '<li><code>' + esc(x.where || '') + '</code> — '
				+ humanBytes(+x.len || 0) + ' at ' + humanBytes(+x.offset || 0)
				+ (x.why === 'timeout' ? ' (the card stopped answering)' : ' (came back short)')
				+ '</li>').join('')
			+ (sc.moreFindings ? '<li class="text-secondary">and ' + sc.moreFindings + ' more</li>' : '')
			+ '</ul>';
	}

	// How long a full pass will take on THIS card, from a rate this page has
	// actually measured -- the read-back figure from the speed test, or the one
	// a previous scan achieved. With neither, it says nothing rather than
	// quoting a number from somewhere else's hardware.
	function scanEstimate(d) {
		const total = (+d.sizeBytes || 0) + (+d.usedKb || 0) * 1024;
		let bps = 0;
		if (speed && +speed.readMs > 0) bps = (+speed.bytes) / (+speed.readMs / 1000);
		const sc = d.scan;
		if (!bps && sc && +sc.bytes > 0 && +sc.updatedAt > +sc.startedAt) {
			bps = (+sc.bytes) / (+sc.updatedAt - +sc.startedAt);
		}
		if (!bps || !total) return '';
		const mins = Math.round(total / bps / 60);
		return mins < 1 ? 'about a minute' : 'about ' + mins + ' minute' + (mins === 1 ? '' : 's');
	}

	// Split into the button and the words about it, because they no longer sit
	// together: the button belongs on the line's own head, the explanation
	// under its sentence.
	function scanControls(d) {
		if (d.canScan === false) {
			return { btn: '', note: '<div class="x-small text-secondary mt-2">This camera does not have the card '
				+ 'checker installed, so the card cannot be read back here.</div>' };
		}
		if (d.scanRunning) {
			return { btn: '<button class="btn btn-sm btn-outline-secondary" data-act="scanstop"'
				+ (scanBusy ? ' disabled' : '') + '>Stop the check</button>', note: '' };
		}
		if (!d.mounted) return { btn: '', note: '' };
		const est = scanEstimate(d);
		// The cost is stated before the press, not discovered after it. Both
		// halves are real: the pass competes with the recorder for the card,
		// and it takes as long as it takes.
		const title = 'Reads every byte on the card and reports what cannot be read'
			+ (est ? ', taking ' + est : '')
			+ '. The camera goes on recording throughout, and may lose a few seconds of footage.';
		return {
			btn: '<button class="btn btn-sm btn-outline-secondary" data-act="scanstart"'
				+ ' title="' + attrEsc(title) + '"' + (scanBusy ? ' disabled' : '') + '>'
				+ (scanBusy ? '<span class="spinner-border spinner-border-sm"></span> Starting…' : 'Read the card back')
				+ '</button>',
			note: '<div class="x-small text-secondary mt-2">' + esc(title) + '</div>',
		};
	}

	// Offered only where there is nothing to lose. A card with a filesystem on
	// it is somebody's archive, mounted or not, and this erases the card -- so
	// on any other card there is no button at all rather than a disabled one
	// with an explanation nobody asked for. Format runs the same check anyway.
	function checkControls(d) {
		// Everywhere else, say where the check DOES happen. "Never checked"
		// with no way forward is a dead end on the one line whose whole job is
		// to tell somebody what they have not established yet.
		if (d.health !== 'unformatted' && d.health !== 'unreadable') {
			return { btn: '', note: d.probe ? '' : '<div class="x-small text-secondary mt-2">'
				+ 'This check erases the card, so it runs as part of Format rather than on its own.</div>' };
		}
		return {
			btn: '<button class="btn btn-sm btn-outline-danger" data-act="cardcheck"'
				+ (checkBusy ? ' disabled' : '') + '>'
				+ (checkBusy ? '<span class="spinner-border spinner-border-sm"></span> Checking…' : 'Check this card')
				+ '</button>',
			note: '<div class="x-small text-secondary mt-2">Writes a marker to a few dozen places across '
				+ 'the whole card and reads them back, which is what catches a card that is smaller than it '
				+ 'says. It takes seconds, and it erases the card.</div>',
		};
	}

	// What the card IS, said on one line. This replaced a five-row dl of model,
	// capacity, filesystem, mount and manufacture date: those are five facts
	// nobody reads one at a time, and as a grid across a full-width card they
	// were five labels at one edge and five values at the other.
	function identity(d) {
		const bits = [];
		// The maker, where the card's two identity fields agree on one. They
		// have been read on every poll since this page existed and shown to
		// nobody (#546). Absent where they disagree or the id is unknown --
		// silence rather than a guessed brand.
		const SH = window.MajesticSdHealth;
		const maker = SH && SH.vendorOf ? SH.vendorOf(d) : null;
		bits.push(esc((maker ? maker + ' ' : '') + (d.model || '\u2014'))
			+ ' <span class="mj-mono">' + humanBytes(d.sizeBytes) + '</span>');
		bits.push('<span class="mj-mono">' + (d.fs
			? esc(d.fs) + (d.mounted ? ' on ' + esc(d.mountpoint) : '')
			: '<span class="text-danger">' + (d.health === 'unreadable' ? 'no filesystem readable' : 'unformatted') + '</span>')
			+ '</span>');
		if (d.date) bits.push('made ' + esc(d.date));
		const r = ratingPills(d);
		if (r) bits.push(r);
		return '<div class="mj-verdict-id">'
			+ bits.join('<span class="mj-sep">\u00b7</span>') + '</div>';
	}

	// What is printed on the card, and what it is worth.
	//
	// The C, U and V classes are all measured the same way — one long
	// uninterrupted sequential write — and a camera that only ever streamed to
	// the card would be well served by them. It does not: it deletes old clips
	// to make room while it is still writing new ones, which is small scattered
	// I/O against the same flash. A1/A2 is the only rating that promises
	// anything about that, and a card without one can pass every sequential
	// test on the box and still stall long enough to lose footage.
	//
	// So the absence of an A rating is the line worth spelling out, and it is
	// the one thing an owner can act on before buying the next card. Chips
	// rather than a run of text: the same words, and the missing rating gets a
	// colour of its own instead of arriving as a phrase at the end of a
	// sentence.
	function ratingPills(d) {
		const r = d.rating;
		if (!r) {
			// WHY there is no rating decides who is at fault, and getting that
			// backwards is the easy mistake here. The sysfs attribute does not
			// exist on every platform — it is absent on the Ingenic 3.10
			// kernels and present on HiSilicon's 4.9 — so the same card reads
			// as unrated on one camera and A2 on another. Saying "this card
			// does not report its ratings" on the first blames the card for
			// something only the camera is short of.
			//
			// An SD structure asked of an eMMC has no answer worth printing at
			// all, so nothing is drawn.
			if (d.ratingWhy === 'notsd') return '';
			return '<span class="text-secondary">' + (d.ratingWhy === 'platform'
				? 'this camera cannot read card speed ratings'
				: 'this card\u2019s speed ratings could not be read') + '</span>';
		}
		const pills = [];
		if (r.speedClass) pills.push('<span class="mj-pill">Class ' + esc(String(r.speedClass)) + '</span>');
		if (r.uhsGrade) pills.push('<span class="mj-pill">U' + esc(String(r.uhsGrade)) + '</span>');
		if (r.videoClass) pills.push('<span class="mj-pill">V' + esc(String(r.videoClass)) + '</span>');
		pills.push(r.appClass
			? '<span class="mj-pill">A' + esc(String(r.appClass)) + '</span>'
			: '<span class="mj-pill mj-pill-security">no A1/A2 rating</span>');
		return '<span class="mj-pills">' + pills.join('') + '</span>'
			+ (r.appClass ? '' : ' <span class="badge text-bg-warning">sequential only</span>');
	}

	// The verdict, and everything that is evidence for it, in one card at the
	// top of the page.
	//
	// The three lines and the headline need the health module; the identity,
	// the badge and the storage bar do not, and must not go with it. A build
	// that has not shipped sdcard-health.js is not a camera whose card has no
	// model number -- the same reason the pin map's fields render hidden rather
	// than not at all.
	function heroCard(d, L) {
		const H = window.MajesticSdHealth;
		const v = H ? H.verdict({
			recorder: recorder,
			card: d,
			probe: d.probe,
			scan: d.scan,
			// Four seconds of a fragment waiting -- two heartbeats at the 2 s
			// pace, one at a share guest's 10 s (main.js mjHeartbeatTicks).
			queued: queuedTicks >= (typeof mjHeartbeatTicks === 'function'
				? mjHeartbeatTicks(4000) : 2),
			dropping: dropping,
		}) : null;
		const chk = checkControls(d), scn = scanControls(d);
		return '<div class="col-12"><div class="card"><div class="card-body">'
			+ '<div class="mj-verdict">'
			+ '<div class="mj-verdict-mark mj-lv-' + (v ? v.head.level : 'none') + '">'
			+ esc(v ? (HEALTH_ICON[v.head.level] || '\u2013') : '\u2013') + '</div>'
			+ '<div class="mj-verdict-txt">'
			+ (v ? '<h3 class="mj-verdict-h">' + esc(v.head.text) + '</h3>' : '')
			+ identity(d)
			+ '</div>'
			+ badge(d)
			+ '</div>'
			+ '<div class="mt-4" data-mj="storage">' + L.storage + '</div>'
			+ (v ? '<div class="mj-evidence mj-health">'
				+ healthLine('Keeping up with the recorder', v.keeping)
				+ healthLine('Stores what it is given', v.stores, {
					btn: chk.btn,
					// Under THIS line because the check on it is the action the
					// sentence points at. It carries no mark and no level of its
					// own: a card can describe itself oddly and be perfectly
					// genuine, and one in this lab does.
					below: (v.provenance
						? '<div class="x-small text-secondary mt-2">' + esc(v.provenance.text) + '</div>'
						: '')
						+ chk.note + (checkErr ? mjNotice('warn', esc(checkErr)) : ''),
				})
				+ healthLine('Reads back what it holds', v.reads, {
					btn: scn.btn,
					below: '<div data-mj="scan">' + L.scan + '</div>' + scanFindings(d) + scn.note
						+ (scanErr ? mjNotice('warn', esc(scanErr)) : ''),
				})
				// Fourth, and last, because it is the only one of the four that
				// is not a finding: how hard this camera has worked the card,
				// not whether anything is wrong with it. Absent entirely on a
				// build whose majestic does not publish the durable total --
				// an empty row would suggest a reading that was never taken.
				+ (v.written
					? healthLine('Written by this camera', v.written)
					: '')
				+ '</div>' : '')
			+ '</div></div></div>';
	}

	// One panel at a time, and all three in the markup.
	//
	// Hidden rather than unbuilt, for two reasons: switching is then a `hidden`
	// toggle that rebuilds nothing and so loses nothing, and everything the
	// page can say stays findable with the browser's own find.
	const TABS = [
		{ id: 'perf', name: 'Performance' },
		{ id: 'rec', name: 'Recording' },
		{ id: 'card', name: 'Card & slot' },
	];

	// Which tab is open is deliberately NOT in the markup build() produces, and
	// so is not part of the page's shape. If it were, clicking a tab would
	// change the shape, and the next heartbeat two seconds later would rebuild
	// the page -- taking the focus off the tab just pressed. It is applied to
	// the DOM instead, after every draw and on every click, and render() never
	// hears about it.
	function tabStrip() {
		return '<ul class="nav nav-pills mb-3" id="sd-tabs">'
			+ TABS.map((t) => '<li class="nav-item"><button type="button" class="nav-link"'
				+ ' data-tab="' + t.id + '">' + esc(t.name) + '</button></li>').join('')
			+ '</ul>';
	}

	function panel(id, body) {
		return '<div class="card mb-4" data-panel="' + id + '">'
			+ '<div class="card-body">' + body + '</div></div>';
	}

	// Built after every draw, because a draw replaced the hosts they were
	// attached to. Dropped first, or the module's registry accumulates detached
	// hosts and their history for the life of the tab.
	function mountCharts() {
		const MC = window.MjCharts;
		if (!MC) return;
		if (chRate) MC.dropChart(chRate);
		if (chQueue) MC.dropChart(chQueue);
		chRate = SD.querySelector('#sd-ch-rate')
			? MC.makeChart('#sd-ch-rate', { h: 84, lo: 0, hi: null, colors: ['#5c70e8'] }) : null;
		chQueue = SD.querySelector('#sd-ch-queue')
			? MC.makeChart('#sd-ch-queue', { h: 84, lo: 0, hi: null, colors: ['#d1793a'] }) : null;
	}

	// A pixel-space chart renders nothing while its host is zero wide, which is
	// exactly what a hidden panel is. The frame after it opens is the first one
	// that can measure.
	function wakeCharts() {
		const MC = window.MjCharts;
		if (!MC || tab !== 'perf') return;
		if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => MC.renderAll());
		else MC.renderAll();
	}

	function applyTab() {
		const panels = SD.querySelectorAll('[data-panel]');
		for (let i = 0; i < panels.length; i++) {
			panels[i].hidden = panels[i].getAttribute('data-panel') !== tab;
		}
		const btns = SD.querySelectorAll('#sd-tabs .nav-link');
		for (let i = 0; i < btns.length; i++) {
			btns[i].classList.toggle('active', btns[i].getAttribute('data-tab') === tab);
			btns[i].setAttribute('aria-current', btns[i].getAttribute('data-tab') === tab ? 'true' : 'false');
		}
	}

	// What the card is doing, as a shape rather than a number.
	//
	// Two traces, and neither is the longest pause: records_fsync_us_max is a
	// high-water mark since boot, so plotting it over time draws a staircase
	// that only ever goes up and says nothing about now. It stays a figure in
	// the rows below. What does move is how fast the camera is writing, and how
	// many clips are waiting to be -- and the queue is the one warning that
	// arrives while there is still time to act on it, before anything is lost.
	// Each trace is gated on the counter that feeds it, not on the recorder
	// being reportable at all. A build that publishes records_state but not the
	// byte total, or not the queue gauge, would otherwise get a labelled panel
	// that never draws a line -- which is the same mistake as printing a zero
	// for a reading nobody took, made in a bigger box.
	function chartBoxes() {
		const v = (recorder && !recorder.absent) ? recorder.v : null;
		if (!v) return '';
		const box = (id, cap) => '<div class="col-12 col-lg-6"><div class="st-panel">'
			+ '<div class="st-chart-head"><span class="mj-cap">' + cap + '</span></div>'
			+ '<div class="mj-chart" id="' + id + '"></div></div></div>';
		let out = '';
		if (typeof v.records_bytes_written_total === 'number') out += box('sd-ch-rate', 'Write rate');
		if (typeof v.records_queue_fragments === 'number') out += box('sd-ch-queue', 'Clips waiting to be written');
		return out ? '<div class="row g-3 mb-3">' + out + '</div>' : '';
	}

	function perfPanel(d, L) {
		return '<div class="mj-live-head"><h3 class="mj-cap">Performance</h3>'
			+ '<span class="mj-live-rule"></span></div>'
			+ chartBoxes()
			+ '<dl class="small list mb-2" data-mj="perfrows">' + L.perfrows + '</dl>'
			// Presence, not value: the note belongs to rows that exist at all,
			// so it reads `hasLive` -- which survives blanking -- rather than
			// the chunk, which does not.
			+ (L.hasLive ? '<div class="x-small text-secondary mb-3">Pauses, dropped footage and errors are '
				+ 'counted since the camera last started.</div>' : '')
			+ ratingNote(d)
			+ liveNote()
			+ speedBlock(d);
	}

	function recPanel(d) {
		const recEnabled = mjGet(cfg, 'records.enabled') === true;
		const onThisCard = configuredHere(d);
		return '<div class="mj-live-head"><h3 class="mj-cap">Recording</h3>'
			+ '<span class="mj-live-rule"></span>'
			+ '<div class="form-check form-switch m-0"><input class="form-check-input" type="checkbox" id="sd-rec-toggle"'
			+ (recEnabled ? ' checked' : '') + '></div></div>'
			+ '<dl class="small list mb-3">'
			+ '<dt>Status</dt><dd>' + (recEnabled ? '<span class="badge text-bg-success">Enabled</span>' : '<span class="badge text-bg-secondary">Disabled</span>') + '</dd>'
			+ '<dt>Path</dt><dd class="text-break">' + esc(mjGet(cfg, 'records.path') || '\u2014') + '</dd>'
			+ '<dt>Split</dt><dd>' + (mjGet(cfg, 'records.split') || '\u2014') + ' min</dd>'
			+ '<dt>Max usage</dt><dd>' + (mjGet(cfg, 'records.maxUsage') || '\u2014') + ' %</dd>'
			+ '</dl>'
			+ (onThisCard
				// "Recording to this card" is a claim about what is happening,
				// not about what is configured, so it has to know the card is
				// writable before it makes it.
				? (d.health === 'readonly'
					? '<div class="x-small text-danger mb-3">Configured to record here, but the card is read-only \u2014 nothing is being written.</div>'
					: '<div class="x-small text-success mb-3">\u2713 Recording to this card</div>')
				: (d.mounted && d.health !== 'readonly'
					? '<button class="btn btn-sm btn-primary mb-3" id="sd-use">Use this card for recording</button>' : ''))
			+ '<div><a class="small" href="camera.cgi?tab=records">Recording settings \u2192</a></div>';
	}

	function cardPanel(d) {
		let acts = '<button class="btn btn-sm btn-outline-secondary" data-act="browse"' + (d.mounted ? '' : ' disabled') + '>Browse files</button>';
		if (d.mounted) acts += '<button class="btn btn-sm btn-outline-secondary" data-act="unmount">Unmount</button>';
		else if (d.fs) acts += '<button class="btn btn-sm btn-outline-secondary" data-act="mount">Mount</button>';
		if (d.mounted && d.health !== 'readonly' && swapSupport() !== 'unknown')
			acts += '<button class="btn btn-sm btn-outline-secondary" data-act="swap"'
				+ (swapSupport() === 'yes' ? '' : ' disabled title="This camera\'s majestic cannot pause '
					+ 'recording on request, which is the first thing changing a card needs. Unmount, '
					+ 'change the card and mount it again instead."')
				+ '>Change the card\u2026</button>';
		if (d.canFsck) acts += '<button class="btn btn-sm btn-outline-secondary" data-act="fsck">Check</button>';
		acts += '<button class="btn btn-sm btn-outline-danger" data-act="format">Format\u2026</button>';
		return '<div class="mj-live-head"><h3 class="mj-cap">Card &amp; slot</h3>'
			+ '<span class="mj-live-rule"></span></div>'
			+ '<dl class="small list mb-3">'
			+ '<dt>Model</dt><dd>' + esc(d.model || '\u2014') + ' <span class="text-secondary">(' + esc(d.cardtype || 'SD') + ')</span></dd>'
			+ '<dt>Capacity</dt><dd>' + humanBytes(d.sizeBytes) + '</dd>'
			+ '<dt>Filesystem</dt><dd>' + (d.fs ? esc(d.fs)
				: '<span class="text-danger">' + (d.health === 'unreadable' ? 'none readable' : 'unformatted') + '</span>') + '</dd>'
			+ '<dt>Mount</dt><dd>' + (d.mounted
				? esc(d.mountpoint) + (d.health === 'readonly' ? ' <span class="text-danger">\u2014 read-only</span>' : '')
				: 'not mounted') + '</dd>'
			+ '<dt>Manufactured</dt><dd class="text-secondary">' + esc(d.date || '\u2014') + '</dd>'
			+ '</dl>'
			+ '<div class="d-flex flex-wrap gap-2" id="sd-actions">' + acts + '</div>';
	}

	// The page as one string. Pure: everything it varies on arrives in `d` and
	// `L`, so it can be run twice -- once with the live chunks blanked, to ask
	// whether anything structural moved -- without touching the DOM either time.
	function build(d, L) {
		// Drawn without the page's own head, as it always has been: this is the
		// whole page replaced by the reason there isn't one.
		if (loadErr) return mjNotice('danger', 'Failed to read SD-card status.');
		const head = '<h2 class="mj-page-title">SD Card</h2>';
		if (!d || !d.present) {
			return head + mjNotice('info', 'No SD card detected. Insert a card and reload.');
		}
		return head + health(d)
			+ '<div class="row g-4 mb-4">' + heroCard(d, L) + '</div>'
			+ tabStrip()
			+ panel('perf', perfPanel(d, L))
			+ panel('rec', recPanel(d))
			+ panel('card', cardPanel(d));
	}

	// The three blocks that move on their own while nothing about the page's
	// shape does: the storage figures, the recorder's counters, and a running
	// scan's bar. Everything else here changes only when the camera does
	// something -- a card appears, a button becomes available, a verdict turns.
	//
	// `hasLive` rides along because it is presence rather than value: blanking
	// the chunks must not take the note that belongs to them with it.
	const LIVE = ['storage', 'perfrows', 'scan'];
	function chunks(d) {
		const rows = liveRows();
		return {
			storage: storageBar(d),
			perfrows: rows,
			scan: scanProgress(d),
			hasLive: !!rows,
		};
	}
	function blanked(L) {
		const out = { hasLive: L.hasLive };
		LIVE.forEach((k) => { out[k] = ''; });
		return out;
	}

	// Write the live chunks into the page that is already there. Only the ones
	// that actually differ, so a value nobody is watching does not throw away a
	// selection inside its own block.
	function paint(L) {
		LIVE.forEach((k) => {
			if (lastLive && lastLive[k] === L[k]) return;
			const n = SD.querySelector('[data-mj="' + k + '"]');
			if (n) n.innerHTML = L[k];
		});
		lastLive = L;
	}

	// Draw, but only as much as is actually needed.
	//
	// This runs on every five-second poll and on every two-second heartbeat,
	// and the page it draws is usually identical to the one already on screen.
	// Rewriting it anyway is what used to take the focus off a button, drop a
	// selection being read, close a title tooltip mid-hover and restart the
	// scan bar's transition -- once every five seconds, for ever.
	//
	// So the shape is compared first: the same markup with the live chunks
	// blanked. Unchanged, and only those chunks are written. Changed -- a card
	// went away, a button became available, a verdict turned -- and the page is
	// rebuilt, which is honest, because something really is different.
	function render() {
		const d = state;
		const L = chunks(d || {});
		const shape = build(d, blanked(L));
		if (shape !== lastShape) {
			SD.innerHTML = build(d, L);
			lastShape = shape;
			lastLive = L;
			applyTab();
			mountCharts();
			wakeCharts();
			return;
		}
		paint(L);
	}

	// Starting, stopping and checking. Each one renders immediately so the
	// press is acknowledged, then lets the five-second poll take over -- the
	// scan's progress lives in the worker's journal and arrives through the
	// ordinary status request, so there is nothing for this side to track.
	function startScan(d) {
		const est = scanEstimate(d);
		if (!confirm('Read the whole card back?\n\n'
			+ 'This reads every recording and then the rest of the card'
			+ (est ? ', which will take ' + est : '') + '. '
			+ 'The camera keeps recording throughout, but the two share the card, '
			+ 'so a few seconds of footage may be lost.\n\n'
			+ 'You can stop it at any point and keep what it found.')) return;
		scanBusy = true; scanErr = ''; render();
		op({ op: 'scanstart' }).then(r => {
			scanBusy = false;
			if (!r || r.ok === false) scanErr = (r && r.error) || 'The check could not be started.';
			return load();
		}).catch(() => { scanBusy = false; scanErr = 'The check could not be started.'; render(); });
	}

	function stopScan() {
		scanBusy = true; scanErr = ''; render();
		op({ op: 'scanstop' }).then(r => {
			scanBusy = false;
			if (!r || r.ok === false) scanErr = (r && r.error) || 'The check could not be stopped.';
			return load();
		}).catch(() => { scanBusy = false; scanErr = 'The check could not be stopped.'; render(); });
	}

	function startCheck() {
		if (!confirm('Check this card?\n\n'
			+ 'This writes markers across the whole card and reads them back, which is what '
			+ 'catches a card that is smaller than it claims to be.\n\n'
			+ 'IT ERASES EVERYTHING ON THE CARD.')) return;
		checkBusy = true; checkErr = ''; render();
		op({ op: 'cardcheck' }).then(r => {
			checkBusy = false;
			if (!r || r.ok === false) checkErr = (r && r.error) || 'The card could not be checked.';
			return load();
		}).catch(() => { checkBusy = false; checkErr = 'The card could not be checked.'; render(); });
	}

	function busy(btn) { if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner-border spinner-border-sm"></span>'; } }
	function after(r) { if (r && r.ok === false) alert('Failed: ' + (r.error || '')); load(); }

	// Bound once, to the container the page never replaces. It used to be bound
	// per render to #sd-actions, which was safe only because that element was
	// thrown away each time; #sd is not, and this page re-renders every five
	// seconds. Delegating from here also lets the health alert offer the same
	// data-act buttons as the actions row.
	function wire() {
		// The tab strip. Nothing is rebuilt: all three panels are already in
		// the page, so switching is showing one and hiding two, and anything
		// the others hold -- a selection, a scroll position -- is still there
		// when you come back.
		SD.addEventListener('click', e => {
			const t = e.target.closest('[data-tab]'); if (!t) return;
			const id = t.getAttribute('data-tab');
			if (!id || id === tab) return;
			tab = id;
			applyTab();
			wakeCharts();
		});
		SD.addEventListener('click', e => {
			const b = e.target.closest('[data-act]'); if (!b) return;
			const act = b.dataset.act;
			const d0 = state || {};
			if (act === 'browse') { location = 'files.cgi?cd=' + encodeURIComponent(state.mountpoint); return; }
			if (act === 'format') { openFormat(); return; }
			if (act === 'swap') { openSwap(); return; }
			if (act === 'fsck' && !confirm('Unmount and check the filesystem?')) return;
			// These three report inline rather than through after()'s alert().
			// A scan runs for a long time and its outcome belongs beside the
			// line it is about, and the capacity check's refusals are
			// sentences somebody has to be able to read twice.
			//
			// The confirms are here rather than on the class main.js hangs
			// confirm() off: that runs once on load, and #sd is rebuilt every
			// five seconds, so a button drawn by a later render would never
			// have been wired. The same reason fsck's confirm is above.
			if (act === 'scanstart') { startScan(d0); return; }
			if (act === 'scanstop') { stopScan(); return; }
			if (act === 'cardcheck') { startCheck(); return; }
			busy(b); op({ op: act }).then(after);
		});
		SD.addEventListener('click', e => {
			const use = e.target.closest('#sd-use'); if (!use) return;
			busy(use); setConfig({ records: { path: state.mountpoint + '/%F', enabled: true } }).then(load);
		});
		SD.addEventListener('click', e => {
			const b = e.target.closest('#sd-speed'); if (!b || speedBusy) return;
			// Asked only while the recorder is actually writing here, because
			// then it is a real question: the test and the recorder compete for
			// the same card, and on one with little headroom left the test is
			// enough to make the recorder drop footage. Measured on an
			// hi3516av300 + imx415 recording its 4K main stream to a Class 10
			// card — a 32 MB run beside the live recorder took the worst flush
			// from 2 s to 13 s and lost five fragments doing it.
			const rec = recordingHere();
			if (rec &&
				!confirm('The camera is recording to this card now. Measuring it makes both write at once, ' +
					'which can drop a few seconds of footage. Measure anyway?')) return;
			speedBusy = true; speedErr = ''; speed = null; speedRec = rec; render();
			op({ op: 'speedtest' }).then(r => {
				speedBusy = false;
				if (r && r.ok && r.speed) speed = r.speed;
				else speedErr = (r && r.error) || 'The measurement did not complete.';
				render();
			}).catch(() => { speedBusy = false; speedErr = 'The measurement did not complete.'; render(); });
		});
		SD.addEventListener('change', e => {
			const tog = e.target.closest('#sd-rec-toggle'); if (!tog) return;
			tog.disabled = true; setConfig({ records: { enabled: tog.checked } }).then(load);
		});
	}

	// Drive the swap engine, and draw what it reports.
	//
	// The engine is in a/sdcard-swap.js and knows nothing about any of this:
	// everything the camera does arrives through `io`, which is what lets the
	// flow be tested without a hand on a card slot. What lives here is the
	// half that cannot be: which endpoint each verb is, and what the words on
	// screen are.
	//
	// Note which side talks to whom. Pausing and resuming the recorder go
	// straight to majestic, because majestic is what owns the recorder and the
	// browser can reach it. Mounting, unmounting and re-probing go to the CGI,
	// because they are the camera around the daemon rather than the daemon —
	// the filesystem and the SD host controller — and the daemon cannot do
	// them.
	const SWAP_WORDS = {
		pausing: 'Pausing the recorder…',
		releasing: 'Letting go of the card…',
		remove: 'Take the old card out now.',
		waiting: 'Waiting for the new card…',
		reprobe: 'Asking the camera to look again…',
		mounting: 'Making the new card ready…',
		resuming: 'Starting recording again…',
		done: 'Recording to the new card.',
	};

	function openSwap() {
		const head = $('#sd-swap-head'), st = $('#sd-swap-status');
		const go = $('#sd-swap-go'), stopBtn = $('#sd-swap-stop');
		const steps = $('#sd-swap-steps');
		let running = false;

		const paint = (name) => {
			const order = ['pausing', 'releasing', 'remove', 'waiting', 'mounting', 'resuming'];
			const at = order.indexOf(name === 'reprobe' ? 'waiting' : name);
			const lis = steps ? steps.querySelectorAll('li') : [];
			for (let i = 0; i < lis.length; i++) {
				const k = lis[i].getAttribute('data-step');
				const j = order.indexOf(k);
				const isDone = name === 'done' || (at >= 0 && j < at);
				const isNow = j === at;
				lis[i].className = isDone ? 'mj-step-done' : (isNow ? 'mj-step-now' : '');
				// A step that has happened is ticked; one that has not still
				// says which number it is, so the list reads as a sequence
				// with a position in it rather than as six identical bullets.
				const pip = lis[i].querySelector('.mj-pip');
				if (pip) pip.textContent = isDone ? '\u2713' : String(j + 1);
				// The words for the step in flight go against the step, not
				// only in the footer -- that is where somebody holding a card
				// is looking.
				const sub = lis[i].querySelector('.mj-step-sub');
				if (sub) sub.textContent = isNow ? (SWAP_WORDS[name] || '') : '';
			}
		};

		// The one step that waits on a person gets the whole notice, because
		// it is the only moment where doing the wrong thing costs a recording.
		const say = (name, extra) => {
			st.textContent = SWAP_WORDS[name] || '';
			head.innerHTML = name === 'remove'
				? mjNotice('ok', '<strong>Safe to remove the card.</strong> ' +
					'The camera has closed the recording and let go of ' +
					esc((extra && extra.mountpoint) || 'the card') +
					'. Take it out and put the new one in.')
				: '';
			paint(name);
		};

		// This run's name, so the camera can tell one swap from another. The
		// lock the CGI keeps is owned rather than anonymous: an anonymous one
		// cannot tell "somebody else is mid-swap" from "my own earlier
		// request", and would refuse the second half of this very flow.
		const token = 'sw' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);

		const io = {
			now: () => Date.now(),
			wait: (ms) => new Promise((r) => setTimeout(r, ms)),
			stopped: () => swapStopped,
			// Camera-wide, not tab-wide: this is the heartbeat every page
			// receives, so a swap started in another browser is visible here.
			swapping: () => !!(recorder && recorder.v && recorder.v.records_stood_down === 1),
			onStep: (e) => say(e.step, e),
			// The poll carries the token because it is also what keeps the
			// lock alive -- see the CGI. A swap whose browser goes away stops
			// polling and stops holding the slot.
			look: () => api('swap=' + encodeURIComponent(token)),
			unmount: () => op({ op: 'unmount', swap: token }),
			mount: () => op({ op: 'mount', swap: token }),
			reprobe: () => op({ op: 'reprobe', swap: token }),
			release: () => op({ op: 'swaprelease', swap: token }),
			standDown: () => apiFetch('/api/v1/records/standdown', {
				method: 'POST', credentials: 'same-origin',
			}).then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); }),
			resume: () => apiFetch('/api/v1/records/resume', {
				method: 'POST', credentials: 'same-origin',
			}).then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); }),
		};

		// What each ending says. `done` is the only one that claims the camera
		// is recording, and even it does not say so when the resume or the
		// remount failed — a notice that opens "the camera is recording to it"
		// and then admits recording could not be started tells the operator
		// both things and neither.
		const ENDINGS = {
			done: ['ok', 'The new card is in and the camera is recording to it.'],
			stillthere: ['warn', 'The card never came out, so recording has been started again on it.'],
			nonewcard: ['warn', 'No new card arrived, so recording has been started again with the slot as it is.'],
			cannotdetect: ['warn', 'This camera cannot be asked to look for a card again, so a card put in now may not be noticed until it restarts. Recording has been started again with the slot as it is.'],
			unknown: ['warn', 'The camera stopped answering, so what happened to the card is not known from here. Recording has been started again.'],
			elsewhere: ['danger', 'The new card mounted somewhere else, which is what a card with no partition table does — the recording path still points at the old place, so nothing would be recorded. Close this and use Format on the card, then change it again.'],
			mountfailed: ['danger', 'The new card could not be mounted.'],
			unmountfailed: ['danger', 'The card could not be released, so nothing was changed and recording has been started again.'],
			pausefailed: ['danger', 'The recorder could not be paused, so nothing was changed. This camera may be running a majestic that does not know how.'],
			nocard: ['warn', 'There is no mounted card to change.'],
			busy: ['warn', 'This camera is already having its card changed, somewhere else. Finish that one first — two at once is how a card gets pulled while the camera has started writing to it again.'],
			stopped: ['warn', 'Stopped. Recording has been started again.'],
		};

		const reset = () => {
			head.innerHTML = ''; st.textContent = '';
			paint(''); go.disabled = false; go.textContent = 'Start';
			stopBtn.textContent = 'Cancel'; running = false; swapStopped = false;
		};
		reset();
		head.innerHTML = mjNotice('info',
			'<strong>Recording pauses while you do this.</strong> The camera closes what it is ' +
			'writing, lets go of the card, and tells you when it is safe to take out. It starts ' +
			'recording again as soon as the new card is in — and on its own within ten minutes ' +
			'if you walk away.');

		const modal = bootstrap.Modal.getOrCreateInstance('#sd-swap');
		// The footer Stop is not the only way out of this dialog: the header
		// close button carries data-bs-dismiss, and Escape and the backdrop
		// close it too. Without this a swap goes on polling for minutes with
		// its status line and its Stop button gone from the screen, and a
		// second one can be started on top of it.
		const dlg = $('#sd-swap');
		if (dlg && !dlg.dataset.swapClose) {
			dlg.dataset.swapClose = '1';
			dlg.addEventListener('close', () => { swapStopped = true; });
		}
		stopBtn.onclick = () => {
			if (!running) { modal.hide(); return; }
			swapStopped = true;
			st.textContent = 'Stopping…';
		};
		go.onclick = () => {
			if (running) return;
			running = true; swapStopped = false;
			go.disabled = true; go.textContent = 'Changing…';
			stopBtn.textContent = 'Stop';
			window.MajesticSdSwap.run(io).then((r) => {
				let [lvl, msg] = ENDINGS[r.outcome] || ['danger', 'The swap did not finish.'];
				// The card is back but nothing can be written to it, or the
				// recorder was never started again. Either way the camera is
				// NOT recording, so no ending may say that it is.
				if (r.remountFailed) {
					lvl = 'danger';
					msg = 'The card could not be mounted again, so the camera has nowhere to record. ' +
						'Try Mount on this page, and Format if that is refused.';
				} else if (r.resumeFailed) {
					lvl = 'warn';
					msg = 'The card is back, but recording could not be started again from here. ' +
						'The camera does it on its own within ten minutes.';
				}
				const extra = (r.error ? ' ' + esc(r.error) : '') +
					(r.sameCard ? ' That looks like the same card going back in.' : '');
				// No action button in here. The page's own Format button is
				// the one that works: this dialog lives outside #sd, which is
				// where the delegated data-act handler listens, so a copy of
				// it here would have looked like a way forward and done
				// nothing at all. It is also the class main.js hangs confirm()
				// off, and that wiring does not reach in here either.
				head.innerHTML = mjNotice(lvl, msg + extra);
				st.textContent = '';
				paint(r.outcome === 'done' ? 'done' : '');
				go.disabled = false; go.textContent = 'Start again';
				stopBtn.textContent = 'Close'; running = false;
				load();
			});
		};
		modal.show();
	}

	function openFormat() {
		const sel = $('#sd-format-fs'), log = $('#sd-format-log'), st = $('#sd-format-status'), go = $('#sd-format-go');
		const ack = $('#sd-format-ack'), ackTxt = $('#sd-format-ack-txt');
		// The camera's list is authoritative even when empty; only a reply with
		// no list at all falls back to FAT32. The advice is optional: a page
		// whose health module is missing or older still formats, it just
		// says nothing about FAT32.
		const H = window.MajesticSdHealth;
		const hasAdvice = !!(H && typeof H.formatAdvice === 'function');
		const fss = Array.isArray(state.mkfs) ? state.mkfs : ['vfat'];
		sel.innerHTML = fss.map(f => '<option value="' + f + '">' + f.toUpperCase() + (f === 'vfat' ? ' (FAT32)' : '') + '</option>').join('');
		// FAT32 stays on offer -- a card that must be read on a PC, or an image
		// with no exFAT at all -- but it is not the default on a card this
		// camera may not be able to check after a power cut, and choosing it
		// says why.
		const adv = hasAdvice ? H.formatAdvice(state) : { first: fss[0] || '', none: !fss.length };
		if (adv.first) sel.value = adv.first;
		const advice = $('#sd-format-advice');
		const mb = (kb) => Math.round(kb / 1024) + ' MB';
		const paintAdvice = () => {
			if (!advice) return;
			if (adv.none) {
				advice.innerHTML = mjNotice('warn', '<b>This camera cannot format a card.</b> ' +
					'It has no formatter for a filesystem its kernel can mount.');
				return;
			}
			advice.innerHTML = (sel.value === 'vfat' && adv.fatTooBig)
				? mjNotice('warn', '<b>A FAT32 card this size may not be checked after a power cut.</b> ' +
					'Checking it needs about ' + mb(adv.needKb) + ' of memory, an estimate that is more than ' +
					'this camera (' + mb(adv.memTotalKb) + ' in all) is likely to have free at boot, so the ' +
					'firmware may skip the check and mount a damaged card as it is. ' +
					(adv.exfat ? 'exFAT on the same card needs a small fraction of that.' : 'A smaller card needs less.'))
				: '';
		};
		sel.onchange = paintAdvice;
		paintAdvice();
		log.classList.add('d-none'); log.textContent = ''; st.textContent = '';
		// Name what is about to go, where the camera knows. "Everything on the
		// card" is true and abstract; "the 24.1 GB of recordings on this card"
		// is the same sentence about something somebody can picture.
		if (ackTxt) {
			ackTxt.textContent = (state && state.recBytes > 0)
				? 'I understand this erases the ' + humanBytes(state.recBytes) + ' of recordings on this card.'
				: 'I understand this erases everything on the card.';
		}
		// Re-armed on every open, so a dialog closed and reopened asks again.
		if (ack) {
			ack.checked = false;
			ack.onchange = () => { go.disabled = adv.none || !ack.checked; };
		}
		go.disabled = adv.none || !!ack;
		go.textContent = 'Format';
		const modal = bootstrap.Modal.getOrCreateInstance('#sd-format');
		// No confirm() box: the acknowledgement is in the dialog the press was
		// launched from, where it can name what is being erased.
		go.onclick = () => {
			if (adv.none || (ack && !ack.checked)) return;
			go.disabled = true; st.textContent = 'Formatting… do not power off';
			op({ op: 'format', fs: sel.value }).then(r => {
				st.textContent = r.ok ? 'Done' : ('Failed: ' + (r.error || ''));
				if (r.log) { log.classList.remove('d-none'); log.textContent = r.log; }
				// A failed format re-arms the acknowledgement rather than leaving
				// the button live: the next press is a second destructive act,
				// and it is asked for the same way the first was.
				if (r.ok) { setTimeout(() => { modal.hide(); load(); }, 800); } else { reArm(); }
			}).catch(() => { st.textContent = 'Request failed'; reArm(); });
		};
		function reArm() {
			if (ack) { ack.checked = false; go.disabled = true; } else { go.disabled = false; }
		}
		modal.show();
	}

	// The recorder's half rides the 2 s heartbeat every page already runs, so
	// this page adds no request for it — the same bargain storage-check.js
	// makes, and the reason j/pulse.cgi was cut back to what /metrics cannot
	// answer.
	//
	// Rendering IS driven from here, every two seconds. It used to be left to
	// the five-second cycle below, because a render rebuilt the whole page and
	// doing that twice as often would have restarted every transition and
	// dropped anything being read mid-selection. render() now decides for
	// itself whether the page moved, and the counters this hands it are exactly
	// the ones that can move without it -- so the fast half of the page follows
	// the heartbeat, and the rest is left alone.
	function onMetrics(s) {
		// A poll that failed ends the run of consecutive samples. The warning
		// below says the queue has not drained over a window of them, and a
		// window with a hole in it is not that window -- two queued readings
		// either side of an unanswered poll would otherwise raise it, or hold
		// it up, on evidence that was never continuous.
		if (!s || !s.ok || !s.m) { recorder = null; rateBps = null; queuedTicks = 0; dropping = false; sawPrev = false; return; }
		const v = s.m.v;
		recorder = typeof v.records_state === 'number' ? { v: v } : { absent: true };
		// Two readings and the interval between them. A counter that went
		// backwards is majestic having restarted, not a negative rate.
		const pv = s.prev && s.prev.v;
		const b = v.records_bytes_written_total, pb = pv && pv.records_bytes_written_total;
		rateBps = (typeof b === 'number' && typeof pb === 'number' && s.dt > 0 && b >= pb)
			? (b - pb) / s.dt : null;
		// Two consecutive samples with something waiting is the window the
		// health block's early warning is made over. Counted here because this
		// is where the samples arrive, and cleared the moment the queue drains
		// -- a warning that could not turn itself off would be another flag
		// nothing clears, which is the shape this tree keeps removing.
		const qn = v.records_queue_fragments;
		queuedTicks = (typeof qn === 'number' && qn > 0) ? queuedTicks + 1 : 0;
		// Is the dropped count still MOVING? The total is cumulative for the
		// life of the daemon, so on its own it says clips were lost once, never
		// that they are being lost now -- and read as the second it pins the
		// health block to an alarm nothing can clear (#545). Judged here, over
		// the same two samples rateBps uses, because this is where the window
		// exists; the health module is handed the answer rather than the
		// counter, exactly as it is for the queue above.
		// `s.prev` is the heartbeat's own last sample and SURVIVES a failed
		// poll, so on the first success after a gap it is the reading from
		// before the gap. A counter that moved somewhere in that unobserved
		// interval would then be read as "clips are being lost right now" and
		// raise the alarm on two samples that were never consecutive -- the
		// same hole the queue window above refuses, and this one has to refuse
		// it too. `sawPrev` is that refusal: it is cleared on every failure and
		// only set once a sample has actually been observed.
		const dn = v.records_fragments_dropped_total, pd = pv && pv.records_fragments_dropped_total;
		dropping = sawPrev && typeof dn === 'number' && typeof pd === 'number' && dn > pd;
		sawPrev = true;
		// Only readings that were actually taken. A counter this build does not
		// publish must not be plotted as a zero -- a flat line at the bottom of
		// a chart is a claim that nothing is queued, not that nobody asked.
		const MC = window.MjCharts;
		if (MC) {
			if (chRate && rateBps !== null) MC.pushChart(chRate, [rateBps * 8 / 1e6]);
			if (chQueue && typeof qn === 'number') MC.pushChart(chQueue, [qn]);
		}
		if (state) render();
	}

	wire();
	if (window.mjMetricsSubscribe) window.mjMetricsSubscribe(onMetrics);
	load().then(() => { clearInterval(timer); timer = setInterval(() => { if (!document.hidden) load(); }, 5000); });
})();
