// Firmware update over the robust /ws/upgrade WebSocket.
// majestic stops video (frees RAM) and streams download+verify here until the
// updater hands PID 1 to a RAM root, which ends majestic and this socket. From
// there the flash log is only on the updater's own follower, which takes over
// port 80, so the page reads it from there (see pollBack). Once the camera has
// really restarted the page checks the version it came back on — sysupgrade
// reboots on failure too, so coming back is not by itself evidence of anything.
// A local .tgz is POSTed to /upload and then flashed via sysupgrade --archive,
// or sent in pieces as sysupgrade takes them where /tmp cannot hold it (see
// upload). Vanilla JS; `$` is the querySelector helper from main.js.
(function () {
	const out = $('#fw-output');
	const dec = new TextDecoder('utf-8');

	// sysupgrade prints "Protected: flashing continues…" at its point of no
	// return, immediately before the first erase, and the "… updated" lines once a
	// partition has been written. Seeing one tells a real flash apart from a
	// socket that dropped during the quiet download.
	//
	// Nothing printed EARLIER belongs here. "Unmounting SD card" comes from
	// check_sdcard and "Received and unpacked" from the end of the download —
	// both run before the flash, so listing them meant sawFlash was already true
	// before the download even started, and the "may have failed" diagnosis below
	// was unreachable for the whole life of the feature (issue #120).
	const flashMarker = /Protected: flashing|Stopping web server before flashing|Flashing from RAM|Kernel updated|RootFS updated/i;
	let sawFlash = false;

	// A write that has actually begun. "Protected: flashing" is not one: the
	// updater prints it before moving its flash phase into RAM, and that move
	// can fail with nothing written -- on a 92 MB SSC338Q the OOM killer takes
	// the updater right there and the camera reports "Upgrade did not complete"
	// (#404 in the majestic tracker).
	//
	// A write has begun once the updater prints what it prints on the way into
	// one: the heading of a partition it is about to write (a whole line, unlike
	// the "Kernel<TAB>…" rows of the table the run opens with), flashcp's three
	// passes, flash_eraseall's and ubiupdatevol's progress, an "… updated" line,
	// or the RAM root's own "flashing from RAM". Only this gates what the camera
	// says about its own ending: once a write has begun, a sentence is not worth
	// standing a reader down beside a flash that may still be running.
	const writeMarker = new RegExp([
		String.raw`(?:^|\n)(?:Kernel|RootFS|OverlayFS|Firmware \((?:split NOR|combined) image\))[ \t\r]*(?=\n)`,
		String.raw`Erasing block: *\d|Writing kb: *\d|Verifying kb: *\d|Erasing +\d+ +Kibyte|Written: \d`,
		String.raw`Kernel updated|RootFS updated|Firmware updated|Flashing from RAM`,
	].join('|'), 'i');
	let sawWrite = false;

	// sysupgrade's die() prints "<reason> Aborting.". For a failure before the
	// first write it now exits without rebooting, which leaves this socket open on
	// a `tail -F` that will never emit another line — so notice it here rather
	// than sitting on "Upgrading…" forever.
	const abortMarker = /Aborting\./;
	let aborted = false;

	// compare_versions() prints this when the image on offer is the one already
	// installed, and then nothing is written. Reflashing the same build is a
	// reasonable thing to do, but the version check below cannot tell that apart
	// from a flash that silently did nothing — both end on the version they
	// started on. Without this, "nothing needed doing" is reported as "the update
	// did not apply", which reads as a failure (issue #120).
	const noopMarker = /Same version, nothing to update/i;
	let noop = false;
	// Which partition sysupgrade said it skipped as already at the same
	// version (under Verify/RootFS vs Kernel), so a legitimate single-partition
	// skip is not misread as a partial flash failure after reboot.
	let skipKernel = false, skipRootfs = false;
	let section = '', sectionTail = '';
	function trackSection(chunk) {
		const lines = (sectionTail + chunk).split('\n');
		sectionTail = lines.pop();
		for (const raw of lines) {
			const line = raw.replace(/\u001b\[[0-9;]*m/g, '').replace(/\r/g, '').trim();
			if (/^Kernel$/i.test(line)) section = 'kernel';
			else if (/^(?:Verify|RootFS)$/i.test(line)) section = 'rootfs';
			else if (/^(?:OverlayFS|Firmware(?: \((?:combined|split NOR) image\))?)$/i.test(line)) section = '';
			else if (noopMarker.test(line)) {
				if (section === 'kernel') skipKernel = true;
				else if (section === 'rootfs') skipRootfs = true;
			}
		}
	}

	// sysupgrade announces the reboot before taking it. That announcement is the
	// earliest honest moment to start watching for the camera to come back, and
	// waiting for anything later is what made this page sit doing nothing while
	// the camera was already serving again in another tab.
	const rebootMarker = /Unconditional reboot|Rebooting now/i;
	// Sticky, like sawFlash and for the same reason: `recent` is a 512-character
	// rolling window, so an announcement followed by enough further output scrolls
	// out of it. Every read of this used to ask the expression directly, which
	// left them one long transcript away from forgetting a reboot they had already
	// seen. factory-reset.js, the same machinery against the same updater, has
	// latched it all along.
	let sawReboot = false;

	// The camera's own account of the ending, and the only DEFINITIVE one here.
	// Everything above is sysupgrade's output read over its shoulder; this is the
	// daemon that ran it, reporting that the updater exited WITHOUT rebooting —
	// either after restarting video, or having failed to. It arrives on a text
	// frame, which is why none of it reached a browser before #477.
	const incompleteMarker = /Upgrade did not complete/i;
	const videoLostMarker = /video could not be restarted/i;

	// sysupgrade saying, ahead of time, that this socket is about to end. Both
	// are sticky for the reason sawReboot is.
	//
	// logLost: a small camera stops majestic to free memory before the download,
	// so the socket ends with the whole run still ahead of it and nothing past
	// this line is visible until the flash starts.
	// sawHandoff: the flash phase is moving to the RAM root, and with PID 1 going
	// too every process on the camera ends. The socket closing after this is the
	// plan working. "Moving" as well as "Handing", because the kill can beat the
	// second one to the socket; measured both ways on one camera.
	// handoffFailed: PID 1 did not take it. The updater reboots with nothing
	// written, and this is the only place that fact is ever stated.
	const logLostMarker = /This page loses the log here/i;
	const handoffMarker = /Handing PID 1 over to the RAM root|Moving the flash phase into RAM/i;
	const handoffFailedMarker = /PID 1 did not hand over/i;
	let logLost = false, sawHandoff = false, handoffFailed = false;

	// The refusals the camera answers with when it will not start the upgrade at
	// all. Nothing is spawned on those paths, so there is no transcript: this one
	// line is the whole of the output there will ever be, which is exactly the
	// report this came from — an upload line, and then the page's own guess that
	// the camera was rebooting (#474).
	//
	// Enumerated and anchored, never "any line beginning ERROR:". The transcript
	// is other people's tool output — curl, tar, flashcp — and a pattern loose
	// enough to catch one of their lines would end a run while a flash was under
	// way. A refusal this list has not heard of falls through to the old
	// behaviour, which is the safe direction to be wrong in.
	const refusedMarker = /^ERROR: (?:invalid upgrade parameters|cannot start sysupgrade|cannot stream upgrade log|cannot watch the upgrade)/mi;

	// The things a flash does, and the line sysupgrade prints when each one is
	// behind it. Every marker here is one this file already had to recognise for
	// another reason — nothing new is being parsed out of the log, so the strip
	// can only ever say what the transcript already said.
	//
	// Sticky, like sawFlash: `recent` is a 512-character rolling window and an
	// early marker scrolls out of it, so a phase that has been seen is never
	// unseen.
	//
	// The overlay wipe ends into the reboot rather than announcing itself, so it
	// has no done-marker of its own; the reboot rule below is what closes it.
	const PHASES = [
		{ step: 'download', done: /Received and unpacked/i },
		{ step: 'verify', done: /Protected: flashing|Stopping web server before flashing|Flashing from RAM/i },
		// The split NOR layout writes kernel and rootfs as one image and reports
		// that once.
		{ step: 'kernel', done: /Kernel updated|Firmware updated/i },
		{ step: 'rootfs', done: /RootFS updated|Firmware updated/i },
		{ step: 'overlay', done: null },
		{ step: 'reboot', done: null },
	];
	const seen = {};

	// ── the meter ────────────────────────────────────────────────────────────
	//
	// Only ever a percentage sysupgrade itself printed, and never one this page
	// worked out for itself: a bar that invents its own progress is worse than
	// no bar, because it is believed. Three tools in one run print one, each
	// redrawing a single line with a bare \r so the number arrives many times a
	// second:
	//
	//   curl -#          the download       a row of hashes ending "<pct>%"
	//   flashcp -v       every partition    "Erasing block: <n>/<total> (<pct>%)",
	//                                       then "Writing kb: …", then
	//                                       "Verifying kb: …" — busybox's own three
	//                                       passes over a partition, in that order
	//   flash_eraseall   the overlay wipe   "Erasing <n> Kibyte @ <offset> - <pct>% complete."
	//
	// So one upgrade drives the bar from zero seven times, and eight when the
	// overlay is wiped as well. That is why the caption exists rather than the
	// bar standing alone: measured on a hi3516ev300 with a 2 MB kernel and a
	// 5 MB rootfs, the flash is 40 of the 50 seconds and the download is 1.6 of
	// them, and an unlabelled bar restarting through all of it reads as one
	// going backwards.
	const FLASH_PASS = {
		'Erasing block': 'Erasing', 'Writing kb': 'Writing', 'Verifying kb': 'Verifying',
	};
	const PART_WORD = {
		Kernel: 'kernel', RootFS: 'rootfs', OverlayFS: 'the overlay',
		'Firmware (combined image)': 'firmware',
	};

	// One expression over all of it, walked in the order the camera printed it,
	// because a heading and the first reading under it must not be applied the
	// other way round — that would put the partition about to be written on the
	// number the one before it finished at.
	//
	// The headings are matched as whole lines, and the trailing class takes a
	// carriage return as well as spaces and tabs: this is a terminal stream and
	// every meter in it redraws with a bare \r. Matching whole lines is what
	// separates a heading from the information table the run opens with, which
	// has "Kernel" and "RootFS" down its left column too — those carry a tab and
	// a value after them instead of ending the line.
	const METER = new RegExp([
		String.raw`(?:^|\n)(Kernel|RootFS|OverlayFS|Firmware \(combined image\))[ \t\r]*(?=\n)`,
		String.raw`(Erasing block|Writing kb|Verifying kb): *\d+/\d+ *\((\d{1,3})%\)`,
		String.raw`Erasing +\d+ +Kibyte +@ *[0-9a-f]+ *- *(\d{1,3})% *complete`,
	].join('|'), 'g');
	const DL_METER = /(\d{1,3}(?:\.\d+)?) *%/g;

	// Read from the newly arrived text, not from `recent`. `recent` is half a
	// kilobyte of history — long enough for the kernel's closing "100%" to still
	// be in it while the rootfs section is being announced — and a reading has to
	// be judged against the pass it arrived in. The carry-over is only what it
	// takes to rejoin a line the socket split in two, which it does: measured
	// frames have cut "Verifying" in half.
	let meterTail = '';
	// Which partition the readings are about, in sysupgrade's own words.
	let part = '';
	// What the bar is already saying, so a reading that has not changed does not
	// touch the DOM several times a second.
	let meterWhat = '', meterPct = -1;

	function showMeter(pass, pct) {
		const box = $('#fw-meter');
		if (!box) return;
		pct = Math.max(0, Math.min(100, Math.round(pct)));
		const what = pass + (part ? ' ' + part : '');
		if (what !== meterWhat) {
			meterWhat = what;
			const w = $('#fw-meter-what');
			if (w) w.textContent = what;
			const bar = $('#fw-bar');
			// The caption is the bar's label rather than a live region: a meter
			// that announced itself at every redraw would be unusable.
			if (bar) bar.setAttribute('aria-label', what);
			box.classList.remove('mj-meter-stale');
		}
		if (pct !== meterPct) {
			meterPct = pct;
			const p = $('#fw-meter-pct');
			if (p) p.textContent = pct + '%';
			const bar = $('#fw-bar');
			if (bar) {
				bar.setAttribute('aria-valuenow', String(pct));
				if (bar.firstElementChild) bar.firstElementChild.style.width = pct + '%';
			}
		}
		box.hidden = false;
	}

	function hideMeter() {
		const box = $('#fw-meter');
		if (box) { box.hidden = true; box.classList.remove('mj-meter-stale'); }
		meterWhat = ''; meterPct = -1;
	}

	// The transcript can stop with a pass still in flight: majestic streams it
	// while its own text is being paged in from the partition flashcp is
	// overwriting, so on some boards the log simply ends mid-meter. The last
	// reading is still worth keeping — it is where the write actually got to —
	// but it is not live any more, so it stops looking it. Left addressable
	// afterwards: if output does resume, the next reading repaints the caption
	// and takes the class off again.
	function staleMeter() {
		const box = $('#fw-meter');
		if (!box || box.hidden) return;
		box.classList.add('mj-meter-stale');
		const w = $('#fw-meter-what');
		if (w && meterWhat) w.textContent = meterWhat + ' — no longer reporting';
		meterWhat = '';
	}

	// The last reading in the window rather than the first: one frame carries
	// dozens of redraws of the same meter, and the first of them is the stalest
	// number in it.
	function trackMeter(chunk) {
		const win = meterTail + chunk;
		meterTail = win.slice(-64);

		let pass = null, pct = -1, m;
		METER.lastIndex = 0;
		while ((m = METER.exec(win))) {
			if (m[1]) {
				// A partition announced. Anything read before it in this frame
				// belongs to the pass that has just ENDED, so show it under the
				// partition still in force and only then move on — the closing
				// "100%" of a pass shares a frame with the next heading, and
				// carrying it forward would put this partition's name on it while
				// dropping it would leave the bar short of where the write got to.
				if (pass) { showMeter(pass, pct); pass = null; pct = -1; }
				part = PART_WORD[m[1]] || '';
			} else if (m[2]) {
				pass = FLASH_PASS[m[2]]; pct = Number(m[3]);
			} else {
				pass = 'Erasing'; pct = Number(m[4]);
			}
		}
		if (pass) { showMeter(pass, pct); return; }
		// Before the first partition is announced, a percentage in the stream is
		// curl's. Gated on that rather than on the download being finished: the
		// frame carrying "100.0%" carries "Received and unpacked" with it, so a
		// gate on the phase would mark the download done and then refuse to read
		// the number that says so — leaving the bar short of the end it reached.
		if (!part) {
			DL_METER.lastIndex = 0;
			let d = null, x;
			while ((x = DL_METER.exec(win))) d = x;
			if (d) showMeter('Downloading', Number(d[1]));
		}
		// Anything else leaves the bar alone. Most frames during a flash carry a
		// line of prose between two passes — "Kernel updated to …" — and taking
		// the meter down for each of them would make the card jump; the second or
		// so between the download's 100% and the first erase is the same case,
		// and "Downloading 100%" is still true across it. What ends the meter is
		// the run ending: the reboot, or an abort.
	}

	// The follower turns every \r into \n so a browser can show it, which would
	// lay each of flashcp's redraws out as a line of its own: thousands of them
	// over one partition. Put the carriage returns back before the meter lines so
	// the pane shows them as the socket's log does. Whole lines only -- a meter
	// the network split would otherwise be redrawn twice -- and a new pass starts
	// a new line, so the 100% of the one before stays readable.
	function meterRedraws() {
		const METER_LINE = /^(Erasing block|Writing kb|Verifying kb):|^(Erasing) +\d+ +Kibyte/;
		let tail = '', pass = '';
		const convert = chunk => {
			const lines = (tail + chunk).split('\n');
			tail = lines.pop();
			let out = '';
			for (const line of lines) {
				const m = METER_LINE.exec(line);
				const now = m ? (m[1] || m[2]) : '';
				if (now) {
					out += (pass && pass !== now ? '\n' : '\r') + line;
				} else {
					out += (pass ? '\n' : '') + line + '\n';
				}
				pass = now;
			}
			return out;
		};
		// The text held back when the stream stops mid-line. It may be the last
		// thing the camera said, so it is shown rather than dropped.
		convert.flush = () => {
			const rest = tail;
			tail = '';
			if (!rest) return '';
			const out = (pass ? '\n' : '') + rest;
			pass = '';
			return out;
		};
		return convert;
	}

	function paintPhases() {
		const list = $('#fw-steps');
		if (!list) return;
		// A step for something this run is not writing would be a lie about what
		// is happening, so the row is built from what was actually requested.
		const live = Array.prototype.filter.call(
			list.children, li => li.style.display !== 'none');
		let now = true;
		for (const li of live) {
			const step = li.dataset.step;
			li.classList.remove('mj-step-done', 'mj-step-now');
			if (seen[step]) { li.classList.add('mj-step-done'); continue; }
			if (now) { li.classList.add('mj-step-now'); now = false; }
		}
	}

	function trackPhases(chunk) {
		let moved = false;
		for (const p of PHASES) {
			if (p.done && !seen[p.step] && p.done.test(recent)) { seen[p.step] = true; moved = true; }
		}
		// A step is behind us once any later one has been reported. The socket can
		// end before "Received and unpacked" and the follower only starts at the
		// flash, so a run can see "Kernel updated" without ever seeing the download
		// finish -- and the first step left unseen is the one painted as current.
		let later = false;
		for (let i = PHASES.length - 1; i >= 0; i--) {
			const step = PHASES[i].step;
			if (later && !seen[step]) { seen[step] = true; moved = true; }
			if (seen[step]) later = true;
		}
		// Whatever the log says, a reboot announcement means every write that was
		// going to happen has happened.
		if (sawReboot) {
			for (const p of PHASES) {
				if (p.step !== 'reboot' && !seen[p.step]) { seen[p.step] = true; moved = true; }
			}
		}
		trackMeter(chunk);
		if (moved) paintPhases();
	}

	// Whether --force_ver was requested. It reflashes the same version on purpose,
	// so an unchanged version afterwards is a success, not a failure.
	let forced = false;

	// Whether this run attached to an upgrade already in progress (a page
	// reloaded mid-flash) rather than starting one. We never saw its parameters,
	// so confirmUpgrade cannot judge the version it comes back on as pass or
	// fail — it just reports what is running and moves on.
	let reattached = false;
	let wantKernel = false, wantRootfs = false;

	// When this run began, so a camera's own uptime can be read as "it booted
	// during this upgrade". See rebootedAlready().
	//
	// performance.now(), not Date.now(): this is a duration, and the wall clock
	// is the one thing that cannot be trusted to hold still here. sysupgrade
	// synchronises time mid-run, and the browser's own clock can be stepped by
	// NTP at any moment — either would move this baseline under us and turn the
	// comparison into a false "it rebooted" or a missed one.
	let startedAt = 0;

	// When the last byte of log arrived, and whether the watch for the camera's
	// return has already been started. See beginPollBack().
	let lastData = 0;
	let polling = false;
	let quietTimer = null;
	// Whether any log byte has arrived on this run's socket. attachToRunning uses
	// it to tell a real attach (majestic replays the transcript at once) from an
	// upgrade that had already ended by the time the socket opened.
	let sawData = false;
	// How long the log may go silent, once the flash is under way, before the
	// camera is assumed to have gone. Generous, because a quiet stretch is normal
	// during the download and the time sync — but those happen before any write,
	// so this only ever arms itself after sawFlash.
	const QUIET_MS = 15000;

	// The version and per-partition build identity this page was rendered with,
	// compared against the rebooted camera's. A failed sysupgrade reboots too,
	// so "it answered again" is not evidence that anything was flashed (issue
	// #120, t31x). Rootfs (data-build/data-stamp) and kernel (data-kernel) stay
	// separate so same-day nightlies, kernel-only flashes and partial failures
	// are told apart honestly.
	function readAttr(el, prop, attr) {
		if (!el) return '';
		const v = (el.dataset && el.dataset[prop]) ||
			(typeof el.getAttribute === 'function' && el.getAttribute(attr)) || '';
		return String(v).trim();
	}
	function readInstalled(el) {
		if (!el) return null;
		return {
			version: el.textContent.trim(),
			build: readAttr(el, 'build', 'data-build'),
			stamp: readAttr(el, 'stamp', 'data-stamp'),
			kernel: readAttr(el, 'kernel', 'data-kernel'),
		};
	}
	const installedBefore = readInstalled($('#fw-installed')) ||
		{ version: '', build: '', stamp: '', kernel: '' };

	function status(cls, msg) {
		const s = $('#fw-status');
		s.className = 'alert alert-' + cls;
		s.textContent = msg;
	}
	// Give the header widgets back to a page that is going to stay put. Called on
	// every outcome that leaves the user on this page with a camera that is idle
	// again — but deliberately NOT when we last saw it mid-flash, where polling it
	// is the thing we were trying to avoid.
	function resumeHeartbeat() {
		if (typeof startHeartbeat === 'function') startHeartbeat();
	}
	// Rendered through the shared <pre>-as-terminal writer in main.js: the meters
	// sysupgrade streams redraw one line in place with a bare \r, which a bare
	// <pre> smears across the pane unless something plays the cursor back
	// (issue #134).
	const term = termWriter(out);

	// Markers can straddle two frames, so match against a rolling window of the
	// recent stream rather than each chunk in isolation.
	let recent = '';
	// Only ws.onclose knows the stream is really over. The reboot announcement
	// and the silence heuristic both start the watch while the socket may still
	// deliver more, so writing this there would let genuine output land
	// underneath a note claiming the connection had already ended.
	let logClosed = false;
	function endLog() {
		if (logClosed) return;
		logClosed = true;
		// Only what was observed. A flash marker means the camera is going down
		// whatever happens next, and the announcement says so outright — with
		// either behind it the reboot is a fact about the run. With neither, a
		// socket that closed is a socket that closed, and the note claiming
		// otherwise was the whole of what the reporter of #474 had to go on.
		term.note(sawHandoff && !sawReboot && !handoffFailed
			? '--- majestic has gone; the flash carries on from RAM ---'
			: sawFlash || sawReboot
				? '--- connection to the camera ended here; it is rebooting ---'
				: '--- connection to the camera ended here ---');
	}

	// Nothing more is coming, and the CAMERA is what said so. Every ending it
	// states outright arrives here — the pre-flash abort, its own "Upgrade did not
	// complete", and the refusals it answers before the updater is spawned — so
	// the log above is the whole story and there is nothing left to wait for.
	//
	// A socket that merely closed must never call this. "The camera said it is
	// over" and "the camera stopped talking" are the two states this file exists
	// to keep apart, and only the first of them is evidence.
	let over = false;
	function stopWaiting(cls, msg) {
		if (over) return;
		over = true;
		// The quiet timer is armed before the socket is, and these are the exits
		// that can leave the socket open — a log nothing will append to again means
		// ws.onclose may never fire, and this would tick for the life of the tab.
		if (quietTimer) { clearInterval(quietTimer); quietTimer = null; }
		term.commit();
		hideMeter();
		status(cls, msg);
		resumeHeartbeat();
	}

	// Start watching for the camera to come back. Three things can get us here
	// and whichever happens first wins: sysupgrade announced the reboot, the log
	// went quiet after the flash had started, or the socket closed.
	//
	// Waiting on the socket alone was the mistake. A reboot that never disturbs
	// majestic — a same-version run writes nothing — closes no sockets, so the
	// browser is not told until the rebooted camera resets the stale connection,
	// about 30s later. Starting early costs nothing when the camera is still
	// working: pollBack only watches, and rebootedAlready() keeps answering false
	// while the reported uptime is older than this run.
	function beginPollBack(quiet) {
		// `over` as well as `polling`: once the camera has stated the run is over,
		// no caller may start a watch for a reboot it said is not coming.
		if (polling || over) return;
		polling = true;
		if (quietTimer) { clearInterval(quietTimer); quietTimer = null; }
		// Tidy the half-drawn meter, but do NOT declare the stream over: the
		// socket can still be open here and more output may yet arrive.
		term.commit();
		// Getting here on silence rather than on a reboot announcement means the
		// transcript stops mid-flash, at whatever byte the camera reached — issue
		// #120 has it ending on "Verifying kb: 1056/4844 (21%)". That is expected:
		// majestic streams this log while its own text is paged in from the rootfs
		// partition sysupgrade is overwriting, and free_resources dropped the page
		// cache first, so the next fault it takes reads the new image at a stale
		// offset and kills it. The upgrade is fine — sysupgrade is detached and
		// carries on from RAM — but a pane that just freezes looks like one that
		// has hung, so mark the gap rather than leaving it unexplained.
		//
		// Worded as a gap, not as an ending: the socket may still be open, and
		// output that resumes must not land under a note saying it had stopped.
		if (quiet) {
			term.note('--- no output for ' + (QUIET_MS / 1000) +
				's; the camera is busy flashing ---');
		}
		// Nothing is measuring anything from here on. Where sysupgrade announced
		// the reboot the passes are all behind us and the bar has nothing left to
		// say; where the transcript simply stopped, the last reading is where the
		// write got to and stays on screen, marked as no longer live.
		if (sawReboot) hideMeter(); else staleMeter();
		// "do not power off" is a warning about an interrupted flash, so do not
		// say it when sysupgrade has already told us it wrote nothing.
		// And "waiting for the camera to reboot" is itself a claim about what the
		// camera is doing. It is earned by a flash marker, by the announcement, or
		// by update.cgi having found the upgrade-in-progress marker before this
		// page was drawn. With none of those, all that is known is that the stream
		// ended — the flash may be running unseen, so the warning stays, but the
		// sentence in front of it stops asserting a reboot (#478).
		status('warning', noop
			? 'Already up to date — waiting for the camera to come back…'
			: handoffFailed
				? 'The camera could not start writing and is rebooting. Nothing was written — waiting for it to come back…'
				: sawHandoff && !sawReboot
					? 'The camera is writing its flash from RAM and cannot report progress on this connection. It restarts by itself when done — do not power off…'
					: logLost
						? 'The camera stopped its web server to free memory for this update, so there is no log until the flash starts. It restarts by itself when done — do not power off…'
						: (sawFlash || sawReboot || reattached)
							? 'Waiting for the camera to reboot — do not power off…'
							: 'The connection ended before any flash was reported — waiting in case the camera reboots anyway. Do not power off…');
		pollBack();
	}

	function append(t) {
		lastData = performance.now();
		sawData = true;
		// term.write() hands back the chunk with ANSI stripped and nothing else
		// done to it. Deliberately the raw stream, not what ended up on screen:
		// the markers below are whole-line messages, and matching them on what was
		// received rather than on what survived the redraws keeps this decoupled
		// from the rendering.
		const chunk = term.write(t);
		recent = (recent + chunk).slice(-512);
		// Latch every marker FIRST, then let the readers below run off the flags
		// rather than off a window that is about to scroll out from under them.
		if (!sawFlash && flashMarker.test(recent)) sawFlash = true;
		if (!sawWrite && writeMarker.test(recent)) sawWrite = true;
		if (!noop && noopMarker.test(recent)) noop = true;
		if (!sawReboot && rebootMarker.test(recent)) sawReboot = true;
		if (!logLost && logLostMarker.test(recent)) logLost = true;
		if (!sawHandoff && handoffMarker.test(recent)) sawHandoff = true;
		if (!handoffFailed && handoffFailedMarker.test(recent)) handoffFailed = true;
		trackSection(chunk);
		trackPhases(chunk);
		// Said out loud by sysupgrade immediately before it reboots, so there is
		// nothing left to wait for.
		if (sawReboot || handoffFailed) beginPollBack();
		if (!aborted && abortMarker.test(recent)) {
			aborted = true;
			if (sawFlash) {
				// Already past the first erase. sysupgrade still reboots from here —
				// the partition is written either way — so let pollBack run and
				// report whatever the camera comes back as.
				status('danger', 'The upgrade failed after flashing had started — see the log below. Waiting for the camera…');
			} else {
				// Nothing reached flash, so no reboot is coming and the log above is
				// the whole story. Say so now instead of waiting out pollBack.
				stopWaiting('danger', 'The upgrade was aborted — see the log below. Nothing was written to flash, so the camera is unchanged.');
			}
		}
		// The camera's own two endings, and the refusals it answers before an
		// updater exists. Only where nothing has said a write began: past that
		// point the camera is going down whatever a message claims, and no
		// sentence is worth standing a reader down beside a flash that may still
		// be running.
		if (!sawWrite && incompleteMarker.test(recent)) {
			stopWaiting('danger', videoLostMarker.test(recent)
				? 'The upgrade did not complete and the camera could not restart its video — see the log below. Reboot the camera.'
				: 'The upgrade did not complete — see the log below. The camera restarted its video and is still on the firmware it started with.');
		}
		// A refusal, and never on a reattached run: there the page was drawn from a
		// camera that had already reported an upgrade in progress, so being refused
		// a second view of it says nothing about the flash. That is the reasoning
		// attachToRunning's own error path is built on, and it must not be undone
		// from here.
		if (!sawFlash && !reattached && refusedMarker.test(recent)) {
			stopWaiting('danger', 'The camera could not start the upgrade — see the log below. Nothing was written to flash, so the camera is unchanged.');
		}
	}
	function showProgress(p, resuming) {
		$('#fw-controls').style.display = 'none';
		$('#fw-progress').style.display = '';
		const hl = $('#fw-progress-hl');
		// Reattaching to an upgrade this page did not start: we do not know the
		// target build or which partitions it is writing, so name neither. The
		// steps stay all-visible for the same reason — hiding one would be a claim
		// about a run whose parameters we never saw.
		if (resuming) {
			if (hl) hl.textContent = 'Firmware upgrade in progress';
			paintPhases();
			if (typeof stopHeartbeat === 'function') stopHeartbeat();
			return;
		}
		const head = $('#fw-head');
		const target = (p && p.source === 'github' && head) ? head.dataset.fwLatest : '';
		if (hl) {
			hl.textContent = 'Writing ';
			const b = document.createElement('span');
			b.className = 'mj-mono';
			b.textContent = target || 'the uploaded image';
			hl.appendChild(b);
		}
		const list = $('#fw-steps');
		if (list && p) {
			for (const li of list.children) {
				if (li.dataset.step === 'kernel' && !p.kernel) li.style.display = 'none';
				if (li.dataset.step === 'rootfs' && !p.rootfs) li.style.display = 'none';
				if (li.dataset.step === 'overlay' && !p.reset) li.style.display = 'none';
			}
		}
		paintPhases();
		// The camera is about to spend minutes downloading and flashing, often on
		// one core. Stop the heartbeat at it — every request it can skip is one
		// less thing asked of the majestic that is streaming this log
		// (issue #120).
		if (typeof stopHeartbeat === 'function') stopHeartbeat();
	}
	// `force` has two sources and they mean the same thing. The switch under
	// Advanced options is one; the other is the hero's own button on a camera
	// that is already current, where "Reinstall" can only mean writing the same
	// build again — without it sysupgrade answers "same version, nothing to
	// update" and writes nothing, which is a button that does nothing by
	// another road.
	function params(source, force) {
		const on = id => { const el = $('#' + id); return !!(el && el.checked); };
		return { source, kernel: on('fw_kernel'), rootfs: on('fw_rootfs'),
			reset: on('fw_reset'), force: on('fw_force') || !!force };
	}

	// Shared by the two ways into a flash — starting one, and attaching to one
	// already running — so both watch the transcript, the reboot and the socket
	// the same way. Only the run-specific state (force, reattached) is left to
	// the callers.
	function resetRunState() {
		sawFlash = false;
		sawWrite = false;
		sawReboot = false;
		logLost = false;
		sawHandoff = false;
		handoffFailed = false;
		aborted = false;
		recent = '';
		meterTail = '';
		part = '';
		hideMeter();
		for (const k of Object.keys(seen)) delete seen[k];
		noop = false;
		skipKernel = false;
		skipRootfs = false;
		section = '';
		sectionTail = '';
		sawData = false;
		startedAt = performance.now();
		lastData = startedAt;
		polling = false;
		logClosed = false;
		over = false;
		if (quietTimer) clearInterval(quietTimer);
		// The log dying mid-flash is the other way the camera leaves without
		// saying so — majestic is simply overwritten, and "Unconditional reboot"
		// never reaches us. Only armed once a write has actually started, so the
		// naturally quiet download and time-sync phases cannot trip it.
		quietTimer = setInterval(() => {
			if (polling) { clearInterval(quietTimer); quietTimer = null; return; }
			if (sawFlash && performance.now() - lastData > QUIET_MS) beginPollBack(true);
		}, 3000);
	}

	// Open /ws/upgrade and wire the log, reboot watch and error handling. onOpen
	// runs once the socket is up (opened is already set) and is the one thing the
	// two flows differ by: starting an upgrade sends the JSON params, attaching
	// to one sends nothing. onError, if given, replaces the default pre-open
	// failure handling — the attach flow needs its own, because a failed open
	// there does not mean "could not start" and must not drop the safety warning.
	// onAnswer, if given, is offered the first frame's text: that is the camera's
	// reply to what onOpen asked (see upload). False hands it on to the log.
	function connectUpgrade(onOpen, onError, onAnswer) {
		const proto = location.protocol === 'https:' ? 'wss' : 'ws';
		const ws = new WebSocket(proto + '://' + location.host + '/ws/upgrade');
		ws.binaryType = 'arraybuffer';
		let opened = false;
		ws.onopen = () => { opened = true; onOpen(ws); };
		// Decode by frame type, never by assumption. `binaryType` above governs
		// BINARY frames only: a text frame always arrives as a DOMString, and
		// `new Uint8Array(aString)` is a ZERO-LENGTH array rather than a throw —
		// the typed-array constructor takes the iterable path only for an object,
		// so a primitive string goes down the length path, where ToIndex of it is
		// NaN and therefore 0. A handler written for bytes alone therefore renders
		// every text frame as the empty string and reports nothing.
		//
		// Text is the frame type the camera says things ON: the refusals it answers
		// a bad or unstartable upgrade with, and the two endings it sends when the
		// updater exits without rebooting. None of them reached a browser until
		// #477 — the pane simply stopped after the updater's last line.
		ws.onmessage = e => {
			if (onAnswer) {
				const said = typeof e.data === 'string' ? e.data : new TextDecoder().decode(new Uint8Array(e.data));
				const ask = onAnswer;
				onAnswer = null;
				if (ask(ws, said)) return;
			}
			if (typeof e.data !== 'string') {
				append(dec.decode(new Uint8Array(e.data), { stream: true }));
				return;
			}
			// A text frame cannot continue a UTF-8 sequence split across binary
			// frames, so flush what the decoder still holds in front of it rather
			// than leave it to prefix whatever arrives next.
			append(dec.decode() + e.data);
		};
		// The socket can close because majestic was killed at the reboot, or
		// because it idled out during a quiet phase (download / time-sync). Either
		// way the flash may still be running, so confirm an actual reboot
		// (down-then-up) before declaring anything — never assume a close means
		// success. (Keeping the socket alive through the quiet phases is a
		// server-side concern: majestic pings /ws/upgrade while the child is idle.)
		ws.onclose = () => {
			if (!opened) return;   // handshake failed → onerror reports it
			// Closed on a question it never answered: nothing was started, so there
			// is no reboot to watch for.
			if (onAnswer) {
				stopWaiting('danger', 'The camera closed the connection before taking the file. Nothing was written to flash.');
				return;
			}
			// The same boundary as the text branch above, at the other end of the
			// stream. A frame carries however much of the log a read returned, so the
			// last one need not end on a character; what the decoder is still holding
			// is bytes the camera sent, and they belong in the pane as the
			// replacement character rather than disappearing with the socket.
			const tail = dec.decode();
			if (tail) append(tail);
			if (over) {
				// The camera already said the run was over — the pre-flash abort, its
				// own "Upgrade did not complete", or a refusal. No reboot is coming,
				// the status already says why, and nothing may be written under the
				// camera's last word. All that is left is to tidy whatever the closing
				// frame was half-way through.
				if (quietTimer) { clearInterval(quietTimer); quietTimer = null; }
				term.commit();
				hideMeter();
				return;
			}
			// Usually last of the three triggers rather than first — by the time a
			// hard reboot resets this socket, beginPollBack() has normally already
			// run. Kept because it is the only one that fires when the camera goes
			// without a word.
			// The socket is genuinely closed now, so the transcript can be
			// closed off too — whichever trigger already started the watch.
			endLog();
			beginPollBack();
		};
		// Same cleanup as the pre-flash abort above: the timer is armed before the
		// socket is, so a handshake that never completes would leave it ticking.
		ws.onerror = () => {
			if (opened) return;
			if (quietTimer) { clearInterval(quietTimer); quietTimer = null; }
			if (onError) { onError(); return; }
			status('danger', 'Could not start the upgrade. Another session may be in progress, or the camera is unreachable.');
			resumeHeartbeat();
		};
	}

	// Everything between the button and the socket. Null, having said why, when
	// there is nothing selected to write.
	function beginRun(source, force) {
		const p = params(source, force);
		if (!p.kernel && !p.rootfs) { status('danger', 'Select kernel and/or rootfs.'); return null; }
		showProgress(p);
		resetRunState();
		forced = p.force;
		reattached = false;
		wantKernel = !!p.kernel;
		wantRootfs = !!p.rootfs;
		return p;
	}

	function startUpgrade(source, force) {
		const p = beginRun(source, force);
		if (!p) return;
		status('warning', 'Preparing — freeing memory…');
		connectUpgrade(ws => {
			ws.send(JSON.stringify(p));
			status('warning', 'Upgrading — do not power off…');
		});
	}

	// A page loaded while the camera is already flashing (update.cgi found the
	// upgrade-in-progress marker). Attach to the running /ws/upgrade instead of
	// starting a new one: the camera replays the transcript from the top and
	// leads it with a "do not power off" banner, so the reload lands on the live
	// log rather than a bare Update card. No JSON frame is sent — sending one is
	// what starts an upgrade, and one is already running.
	function attachToRunning() {
		showProgress(null, true);
		resetRunState();
		forced = false;
		reattached = true;
		wantKernel = false;
		wantRootfs = false;
		status('warning', 'An upgrade is in progress — do not power off…');
		connectUpgrade(() => {
			// If the socket opens but nothing arrives, the upgrade ended between the
			// page render and now (the camera was not in progress, so it did not
			// replay anything and is waiting for a frame we will never send). Reload
			// to a fresh page rather than sit on a progress view that will never
			// move; the reboot/normal state is what the new render shows. A real
			// attach replays immediately, so this only fires when there was nothing
			// to attach to.
			setTimeout(() => { if (!sawData && !polling) location.reload(); }, 5000);
		}, () => {
			// The socket would not open, but the page was rendered from a camera
			// that reported an upgrade in progress — the likeliest cause is an
			// older firmware that keeps a single upgrade session and refuses this
			// second connection with 503. The flash is still running and will
			// reboot when it finishes, so the "do not power off" warning MUST NOT
			// be replaced with "could not start"; watch for the reboot instead,
			// which keeps that warning up and then carries on when the camera
			// returns. We just cannot show the transcript on this firmware.
			beginPollBack();
		});
	}

	// Read the version the camera is running NOW. Re-fetches this page instead of
	// adding an endpoint — update.cgi already renders it, and the value has to
	// come from the rebooted camera rather than from this stale document.
	// Returns an object:
	//   { needsAuth: true }  — reachable but the session is gone (the reboot
	//                          cleared it); the caller must send the user to log in.
	//   { version: string }  — the version string it came back on.
	//   { version: null }    — reachable but the version couldn't be established
	//                          (camera still coming up), which callers treat as
	//                          "unknown", not "failed".
	async function installedNow() {
		const ctl = new AbortController();
		const to = setTimeout(() => ctl.abort(), 5000);
		try {
			const r = await rawFetch('update.cgi?_=' + Date.now(), { cache: 'no-store', signal: ctl.signal });
			// Reachable, but our session no longer authenticates: the reboot cleared
			// it and a form login left no Basic to fall back on. That is itself proof
			// the camera came back — report it so the caller sends us to sign in,
			// rather than treating it as "still unknown" like an unreachable camera.
			if (r.status === 401 || r.status === 403) return { needsAuth: true };
			if (!r.ok) return { version: null, info: null };
			const doc = new DOMParser().parseFromString(await r.text(), 'text/html');
			const info = readInstalled(doc.getElementById('fw-installed'));
			return { version: info ? info.version : null, info };
		} catch (err) {
			return { version: null, info: null };
		} finally {
			clearTimeout(to);
		}
	}

	// The camera answered again. Decide success on the version it came back on,
	// not on the fact that it answered: sysupgrade's die() reboots on failure
	// too, so down-then-up is exactly what a failed upgrade looks like as well
	// (issue #120, t31x — "the page refreshes, but the firmware is not updated").
	async function confirmUpgrade() {
		// The updater said so before it rebooted, so there is no version to ask
		// about, and asking would only meet the sign-in the reboot has just caused
		// and send the reader away from the log that explains this. The heartbeat
		// stays off for the same reason: its first 401 would do the same.
		if (handoffFailed) {
			status('danger', 'The camera could not hand over to its flash phase, so nothing was written and it is still on the firmware it started with. See the log below, then try again.');
			return;
		}
		status('warning', 'Camera is back — checking the installed version…');
		// It answers / as soon as majestic is up, which can be before the CGI is
		// ready, so give the version a few tries before settling for "unknown".
		let now = null, after = null;
		for (let i = 0; i < 5 && now === null; i++) {
			if (i) await new Promise(r => setTimeout(r, 2000));
			const res = await installedNow();
			// We only get here once a reboot is established, and the reboot cleared
			// the session (majestic keeps them in RAM), so the version page will not
			// load until the user signs in again. Send them to the form. Deliberately
			// neutral wording, not "Updated": a failed sysupgrade reboots too, and
			// with the session gone we cannot read the version to tell which — the
			// status page will show what actually installed once they are back in.
			if (res.needsAuth) {
				status('warning', 'Camera is back — please sign in again to continue.');
				setTimeout(() => location.href =
					'/login.html?next=' + encodeURIComponent('/cgi-bin/dashboard.cgi'), 1500);
				return;
			}
			now = res.version;
			after = res.info || null;
		}
		// sysupgrade reported an abort after flashing began: never replace that
		// failure with "Updated" or navigate away from the transcript.
		if (aborted) {
			status('danger', now
				? 'The upgrade aborted after flashing began — the camera rebooted on ' + now + '. Check the log above.'
				: 'The upgrade aborted after flashing began — check the log above.');
			resumeHeartbeat();
			return;
		}
		// Attached to an upgrade this page did not start: we never saw whether it
		// was an update, a reinstall or a reset, so we cannot call the version it
		// came back on pass or fail. Report what is running and let the dashboard
		// (and the transcript above) be the record.
		if (reattached) {
			status('success', now ? 'Camera is back — now running ' + now + '.' : 'Camera is back online.');
			setTimeout(() => location.href = 'dashboard.cgi', 1500);
			return;
		}
		if (now && after && !forced) {
			const b = installedBefore;
			let kState = (b.kernel && after.kernel)
				? (after.kernel !== b.kernel ? 'changed' : 'same')
				: 'unknown';
			let rState = 'unknown';
			if ((b.version && after.version !== b.version) ||
				(b.build && after.build && after.build !== b.build)) {
				rState = 'changed';
			} else if (b.stamp && after.stamp) {
				rState = after.stamp !== b.stamp ? 'changed' : 'same';
			}
			// A partition sysupgrade explicitly skipped as identical is expected
			// to be unchanged and must not count as the half that failed.
			if (skipKernel && kState !== 'changed') kState = 'skipped';
			if (skipRootfs && rState !== 'changed') rState = 'skipped';
			const states = [];
			if (wantKernel) states.push(kState);
			if (wantRootfs) states.push(rState);
			const anyChanged = states.some(s => s === 'changed');
			const anySame = states.some(s => s === 'same');
			const unattributedNoop = noop && !skipKernel && !skipRootfs;
			if (states.length && (states.every(s => s === 'skipped') ||
				(unattributedNoop && !anyChanged))) {
				// sysupgrade said so itself: the image offered was the one already
				// installed, so it wrote nothing. Nothing failed — so lead with the
				// good news. "Already running X — nothing to update" put the negative
				// first and read as a refusal to somebody who had just asked for an
				// upgrade (issue #120).
				status('success', 'Already up to date — running ' + now + '.');
				setTimeout(() => location.href = 'dashboard.cgi', 1500);
				return;
			}
			if (states.length && states.every(s => s === 'same' || s === 'skipped')) {
				status('danger', 'The camera rebooted but is still running ' + now +
					' — the update did not apply. Check the log above and try again.');
				resumeHeartbeat();
				return;
			}
			if (anyChanged && anySame) {
				const what = kState === 'changed' ? 'the kernel' : 'the root filesystem';
				status('warning', 'The camera rebooted on ' + now + ', but only ' + what +
					' changed — check the log above.');
				resumeHeartbeat();
				return;
			}
			if (states.length && !anyChanged) {
				status('warning', 'Camera is back on ' + now +
					', but the build could not be verified — check the log above.');
				resumeHeartbeat();
				return;
			}
		}
		status('success', now ? 'Updated — now running ' + now + '.' : 'Camera is back online.');
		setTimeout(() => location.href = 'dashboard.cgi', 1500);
	}

	// Positive evidence that the camera restarted, instead of inferring it from a
	// gap in our own polling. The camera's uptime is compared against how long
	// this run has been going: anything smaller means it booted during the
	// upgrade, and anything larger means the boot predates it.
	//
	// The down-then-up watch below cannot see a reboot it was not awake for. When
	// nothing is flashed (a same-version run) majestic is never disturbed, so the
	// hard `reboot -f` closes no sockets: the browser only learns the connection
	// died when the REBOOTED camera resets it — measured at 30s after
	// "Unconditional reboot" on an av300, by which point the camera is already
	// back. downSeen then never flips, and a perfectly good upgrade was reported
	// as "the camera never rebooted".
	//
	// Returns false, never throws. The uptime is read from majestic's /metrics
	// (node_time − node_boot) rather than a CGI: the CGI's answer came from the
	// same /proc, one fork-chain later. Extracted with a line match, not the
	// full parser — this path runs against a camera in an unknown state and
	// must stay dumb. On a majestic too old to export node_* this is simply
	// unavailable, and the watch below still applies.
	async function rebootedAlready() {
		const ctl = new AbortController();
		const to = setTimeout(() => ctl.abort(), 2500);
		try {
			// No ?_= cache-buster here: majestic's /metrics routes query params
			// into its value filter and answers 200 with an EMPTY body for an
			// unknown key, so the buster would blind this check. cache:'no-store'
			// alone keeps the read fresh.
			const r = await rawFetch('/metrics', { cache: 'no-store', signal: ctl.signal });
			// A 401 here is ambiguous — the session can be dropped without a reboot
			// (it expires, or another tab signs out) — so it is not proof of one.
			// Treat it as "can't tell" and let the unauthenticated / ping below be
			// the reboot detector; confirmUpgrade() handles the lost session once a
			// reboot is actually established.
			if (!r.ok) return false;
			const txt = await r.text();
			const num = name => {
				const m = txt.match(new RegExp('^' + name + ' ([0-9.]+)$', 'm'));
				return m ? Number(m[1]) : NaN;
			};
			const up = num('node_time_seconds') - num('node_boot_time_seconds');
			if (!isFinite(up)) return false;
			// 5s of slack so a camera that booted moments before this page loaded
			// is not mistaken for one that rebooted just now.
			return up < (performance.now() - startedAt) / 1000 - 5;
		} catch (err) {
			return false;
		} finally {
			clearTimeout(to);
		}
	}

	// Confirm a real reboot before reporting done: the camera must either go
	// UNREACHABLE and come back, or tell us its uptime is younger than this run —
	// and then confirmUpgrade checks what it came back as.
	function pollBack() {
		// The open log stream's abort, while there is one, and when it was last
		// worth asking whether port 80 is still the follower.
		let following = null, askedAt = 0;
		// Bytes of the follower's log already shown, and whether the watch that
		// reads it is still running.
		let shown = 0, watching = true;
		function endWatch() {
			watching = false;
			if (following) following.abort();
		}
		const restore = meterRedraws();
		// Returns { up, follower } or, when the updater's own log follower answers
		// and nothing is reading it, also { res, ctl } with the response left open
		// to be read.
		//
		// "/" is one of the few paths majestic serves without auth, so any answer
		// at all — including a 401 — means majestic is back. With one exception.
		// A flash run from the RAM root puts a follower of its log on port 80 once
		// majestic is gone, and it answers every path with a text/plain stream
		// that never ends. majestic never answers "/" in text/plain. Taken for the
		// camera, that follower reads as "back" in the middle of the flash.
		//
		// Every other answer is aborted the moment its headers are in. The follower
		// runs a process chain per connection for as long as the connection stays
		// open, on a camera short of RAM with its flash half erased.
		// rawFetch all the same: it costs nothing, and it leaves no bare same-origin
		// fetch in this file for the next reader to copy.
		function ping() {
			const ctl = new AbortController();
			const to = setTimeout(() => ctl.abort(), 2500);
			return rawFetch('/?_=' + Date.now(), { cache: 'no-store', signal: ctl.signal })
				.then(r => {
					clearTimeout(to);
					const follower = /^text\/plain/i.test(r.headers.get('content-type') || '');
					if (follower && !following && !sawReboot) return { res: r, ctl, up: false, follower };
					ctl.abort();
					return { up: !follower, follower };
				})
				.catch(() => { clearTimeout(to); return { up: false }; });
		}
		// Read the flash log through the same path as the socket's, so the
		// transcript, the steps and the meter carry on as if nothing had changed.
		// One stream at a time, since each costs the camera processes. A connection
		// that drops while the follower is still there is opened again, and as the
		// follower replays from the top on every connection, what has been shown
		// already is skipped by its length.
		//
		// Ending it is this side's job. `reboot -f` sends no FIN, so a read on a
		// camera that has rebooted waits for the new system to reset the connection,
		// about 30s later. The reboot announcement ends it, and otherwise tick()
		// does on finding port 80 is no longer the follower. Silence alone proves
		// nothing: the split NOR layout writes its whole image without a word for
		// minutes, and the end of the log comes after that.
		async function followLog(res, ctl) {
			following = ctl;
			// The reading left over is the download's, not this write's.
			hideMeter();
			status('warning', 'Writing the flash from RAM — do not power off…');
			const decode = new TextDecoder('utf-8');
			let skip = shown;
			try {
				const reader = res.body.getReader();
				while (!sawReboot && !over) {
					const { done, value } = await reader.read();
					if (done) break;
					if (skip >= value.length) { skip -= value.length; continue; }
					const fresh = value.subarray(skip);
					skip = 0;
					shown += fresh.length;
					append(restore(decode.decode(fresh, { stream: true })));
				}
			} catch (err) { /* aborted, or the camera went */ }
			following = null;
			ctl.abort();
			if (over) return;
			const rest = restore(decode.decode()) + restore.flush();
			if (rest) append(rest);
			if (watching) status('warning', sawReboot
				? 'Camera is rebooting — waiting for it to come back…'
				: 'The flash log stopped — waiting for the camera to come back. Do not power off…');
		}
		let downSeen = false, tries = 0;
		const DOWN_TRIES = 160;   // ~8 min: silent download (≤2 min) + verify + flash + reboot
		const UP_TRIES = 200;     // ~10 min: a stale-clock first boot can fsck and take minutes
		// A same-version run writes nothing, so there is no download or flash to
		// wait out — only the reboot itself. Giving that the full 8 minutes would
		// leave the page sitting on a camera that finished in seconds.
		const downTries = noop ? 20 : DOWN_TRIES;   // ~60s when nothing is being written
		async function tick() {
			// A log that is moving is the answer. Each ping starts a process chain
			// on the camera, so a silent one is only asked about now and then.
			if (following && performance.now() - Math.max(lastData, askedAt) < QUIET_MS) {
				setTimeout(tick, 3000);
				return;
			}
			askedAt = performance.now();
			const answer = await ping();
			if (over) return;
			if (answer.res) {
				// majestic is gone and the camera has not rebooted: down, and not
				// yet up.
				if (!downSeen) { downSeen = true; tries = 0; }
				followLog(answer.res, answer.ctl);
			}
			// Port 80 is something else now, so the stream is talking to nothing.
			if (following && !answer.follower) following.abort();
			const up = answer.up;
			if (!downSeen) {
				if (!up) {
					downSeen = true; tries = 0;
					// With either of these the status already says what is happening,
					// and it is not a reboot yet: the download and the flash are ahead.
					if (sawReboot || (!logLost && !sawHandoff)) status('warning', 'Camera is rebooting — waiting for it to come back…');
				}
				// It is answering, which is either "has not rebooted yet" or "already
				// finished and came back while we were not looking". Ask it directly,
				// but not on every tick — a camera mid-flash should be disturbed as
				// little as possible, which is why stopHeartbeat() ran at all.
				else if (tries % 4 === 0 && await rebootedAlready()) { confirmUpgrade(); return; }
				else if (++tries > downTries) {
					if (sawFlash) status('warning', 'Still flashing — the camera has not rebooted yet. Give it a few minutes, then reload.');
					// Nothing was written, so "we never saw it go down" is not evidence
					// of a failure — there was nothing that could have failed. Take
					// sysupgrade at its word rather than crying wolf.
					else if (noop) { confirmUpgrade(); }
					else { status('danger', 'The camera never rebooted — the update may have failed. Check the log above and try again.'); resumeHeartbeat(); }
					return;
				}
			} else {
				if (up) { endWatch(); confirmUpgrade(); return; }
				if (++tries > UP_TRIES) { endWatch(); status('danger', 'The camera has not returned. Check it manually.'); resumeHeartbeat(); return; }
			}
			setTimeout(tick, 3000);
		}
		tick();
	}

	// ── what the update is worth ─────────────────────────────────────────────
	//
	// The site-wide "N builds behind" banner is not rendered on this page — its
	// own button is how a reader gets here, and the same sentence waiting for
	// them on arrival is a summons answered twice. What that banner knows is
	// said here instead, as the page's own subject: the counts beside the
	// Install button, and the changes in a card of their own, open rather than
	// collapsed, because here they are what the reader came for.
	//
	// The counting is fw-changes.js's, shared with the banner, so the two can
	// never disagree about the same camera on the same day. Everything below
	// fails to silence: a browser that cannot reach the feed leaves the pills
	// absent and the card hidden, and the page is complete without either.
	const FEED_TIMEOUT_MS = 6000;

	function pill(cls, text) {
		const el = document.createElement('span');
		el.className = 'mj-pill' + (cls ? ' mj-pill-' + cls : '');
		el.textContent = text;
		return el;
	}

	function renderCounts(box, C, d) {
		const t = d.totals;
		// "at least" belongs to the whole row, not to each count in it: below the
		// ledger's horizon the totals are a floor rather than a tally, and the
		// build count is where the banner says so too.
		box.appendChild(pill('', (d.atLeast ? 'at least ' : '') +
			C.plural(d.builds, 'build behind', 'builds behind')));
		if (t.security) box.appendChild(pill('security', C.plural(t.security, 'security fix', 'security fixes')));
		if (t.feature) box.appendChild(pill('feature', C.plural(t.feature, 'new feature', 'new features')));
		if (t.fix) box.appendChild(pill('fix', C.plural(t.fix, 'fix', 'fixes')));
		box.hidden = false;
	}

	// Grouped, and deliberately with no count on a group heading. The list is
	// routinely shorter than the totals — a change whose sentence was withheld is
	// still counted and simply not described — and a "3" beside a group while the
	// pills say five is how a page draws attention to a gap it is not supposed to
	// discuss. The pills carry the counts; the groups carry the sentences.
	const GROUPS = [
		['security', 'Security'],
		['feature', 'New features'],
		['fix', 'Fixes'],
	];

	function renderNews(body, C, said, vendor) {
		const listed = C.applies(said, vendor);
		if (!listed.length) return false;
		let wrote = false;
		for (const [cat, label] of GROUPS) {
			const items = listed.filter(n => n.cat === cat);
			if (!items.length) continue;
			// Built rather than written as markup: p/common.cgi's group_head emits
			// exactly this, and a label going in through innerHTML would be the one
			// string on this card that is not plain text.
			const head = document.createElement('div');
			head.className = 'mj-live-grp-head';
			const cap = document.createElement('span');
			cap.className = 'mj-cap';
			cap.textContent = label;
			const rule = document.createElement('span');
			rule.className = 'mj-live-rule';
			head.appendChild(cap);
			head.appendChild(rule);
			body.appendChild(head);

			const ul = document.createElement('ul');
			ul.className = 'mj-chg';
			for (const n of items) {
				const li = document.createElement('li');
				// textContent, not innerHTML: these sentences are model-written and
				// published with nobody reading them, so they get the same treatment
				// as any other remote string.
				li.textContent = n.text;
				// A note carrying a vendor reached this list only because it is THIS
				// camera's vendor — fw-changes.js drops every other one — so the mark
				// needs no comparison of its own.
				if (n.vendor) {
					const tag = document.createElement('span');
					tag.className = 'mj-chg-tag';
					tag.textContent = 'This camera';
					li.appendChild(tag);
				}
				ul.appendChild(li);
			}
			body.appendChild(ul);
			wrote = true;
		}
		return wrote;
	}

	function loadChanges() {
		const head = $('#fw-head');
		const C = window.MajesticChanges;
		// Only where there is an image to install. On a camera that is current, or
		// one that could not ask, a list of changes it is not being offered would
		// be the contradiction j/fw-latest.cgi exists to prevent (#348).
		if (!head || !C || head.dataset.fwState !== 'available') return;
		const build = C.parseBuild(head.dataset.mjVersion);
		if (!build) return;

		const ctl = ('AbortController' in window) ? new AbortController() : null;
		const timer = setTimeout(() => ctl && ctl.abort(), FEED_TIMEOUT_MS);
		C.load(ctl ? ctl.signal : undefined).then(feed => {
			const d = C.delta(feed, build.rev, build.date);
			if (!d || d.builds === 0) return;
			const counts = $('#fw-counts');
			if (counts) renderCounts(counts, C, d);
			const news = $('#fw-news');
			const body = $('#fw-news-body');
			if (news && body &&
				renderNews(body, C, d.said, (head.dataset.socVendor || '').toLowerCase())) {
				news.hidden = false;
			}
		}).catch(() => { /* offline, blocked, or malformed: say nothing */ })
			.then(() => clearTimeout(timer));
	}

	// The offer, asked once the page is already up. update.cgi draws the blocks
	// that depend on the build check in a "checking" state and leaves the check
	// to this second request, update.cgi?part=offer, which runs it live and
	// returns those blocks rendered from the same template functions (#683).
	// Each comes back under the data-fw-part name of the node it replaces.
	//
	// The bound is above the camera's own: fw_latest_build gives up at 15
	// seconds, so an answer later than this is not coming. Running out is this
	// page failing to reach the camera, which is all the fallback text says.
	const OFFER_TIMEOUT_MS = 25000;

	function swapOffer(html) {
		const doc = new DOMParser().parseFromString(html, 'text/html');
		const parts = doc.querySelectorAll('[data-fw-part]');
		// A body with none of the blocks in it is not an answer: a login page,
		// a redirect to Access, an error page. Treated as no answer at all.
		if (!parts.length) return false;
		// The file route is open while the check runs, so somebody may have
		// chosen an image already. A block drawn the same either way is left
		// alone, and when the image picker moves (no image on offer makes it
		// the wide card) the chosen file moves with it.
		const was = $('#fw-file');
		const chosen = was && was.files && was.files.length ? was.files : null;
		for (const part of parts) {
			const here = document.querySelector('[data-fw-part="' + part.dataset.fwPart + '"]');
			if (here && here.outerHTML !== part.outerHTML) here.replaceWith(document.importNode(part, true));
		}
		const now = $('#fw-file');
		if (chosen && now && now !== was) {
			try { now.files = chosen; } catch (e) { /* an older browser: pick it again */ }
		}
		return true;
	}

	function unasked() {
		const head = $('#fw-head');
		if (!head) return;
		const asking = head.querySelector('[data-fw-asking]');
		const failed = head.querySelector('[data-fw-unasked]');
		const again = $('#fw-recheck');
		if (asking) asking.hidden = true;
		if (failed) failed.hidden = false;
		if (again) { again.hidden = false; again.disabled = false; }
	}

	function askOffer() {
		const head = $('#fw-head');
		if (!head || head.dataset.fwState !== 'checking') return;
		const asking = head.querySelector('[data-fw-asking]');
		const failed = head.querySelector('[data-fw-unasked]');
		const again = $('#fw-recheck');
		if (asking) asking.hidden = false;
		if (failed) failed.hidden = true;
		if (again) { again.hidden = true; again.disabled = true; }

		// Each ask has a number, and only the newest one that has not timed out
		// may change the page. The timer gives up on its own rather than through
		// the abort, which a browser without AbortController never delivers --
		// and an answer that then arrives anyway is ignored rather than painted
		// over the fallback, as is one overtaken by Try again.
		const n = ++asked;
		const mine = () => n === asked && !busy();
		const ctl = ('AbortController' in window) ? new AbortController() : null;
		const timer = setTimeout(() => {
			if (ctl) ctl.abort();
			if (mine()) { asked++; unasked(); }
		}, OFFER_TIMEOUT_MS);
		return apiFetch('update.cgi?part=offer',
			{ cache: 'no-store', signal: ctl ? ctl.signal : undefined })
			.then(r => r.ok ? r.text() : Promise.reject(r.status))
			.then(html => {
				// busy(): a flash started from the file card while this was in
				// flight owns the page now; an answer arriving under it is not news.
				if (!mine()) return;
				// A flash this page did not start -- the scheduled install, another
				// tab -- began after the page was drawn. The offer has no blocks
				// for that; a fresh page attaches to it, as any page drawn during
				// one does.
				if (/data-fw-active/.test(html)) { location.reload(); return; }
				if (swapOffer(html)) loadChanges(); else unasked();
			})
			.catch(() => { if (mine()) unasked(); })
			.then(() => clearTimeout(timer));
	}
	let asked = 0;

	// Whether #fw-controls has given way to a flash: showProgress hides it.
	function busy() {
		const c = $('#fw-controls');
		return !!c && c.style.display === 'none';
	}

	// fw-changes.js is deferred and this file is not, so it has not run yet:
	// deferred scripts execute after the document is parsed and before this
	// event, which is the earliest moment window.MajesticChanges exists. On a
	// page still checking, loadChanges finds no image on offer and does nothing;
	// askOffer runs it again once there is an answer.
	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', loadChanges);
	} else {
		loadChanges();
	}

	// If the camera is already flashing when this page loads, attach to it before
	// wiring the buttons — the running upgrade is the only thing on this page,
	// and the transcript and warning come back with it. update.cgi sets
	// data-active on #fw-inflight from the upgrade-in-progress marker. This
	// script is not deferred and sits at the end of the body, so the node above
	// it already exists. See attachToRunning.
	const inflight = $('#fw-inflight');
	if (inflight && inflight.dataset.active === '1') attachToRunning();
	else askOffer();

	// Delegated from #fw-controls rather than bound to the buttons, because
	// askOffer replaces the blocks they live in: a listener on the node drawn
	// while checking would be on a node no longer in the page.
	const controls = $('#fw-controls');
	if (controls) controls.addEventListener('click', e => {
		const t = e.target.closest('button');
		if (!t) return;
		if (t.id === 'fw-install-github') {
			e.preventDefault();
			// Asked here rather than through main.js's .btn-danger/.confirm hook:
			// that one wires on `load`, and this listener is registered while the
			// document is still parsing, so it would run first and the question
			// would arrive after the flash had already begun.
			const ask = t.dataset.confirm;
			if (ask && !confirm(ask)) return;
			startUpgrade('github', t.dataset.force === '1');
		} else if (t.id === 'fw-install-upload') {
			e.preventDefault();
			upload();
		} else if (t.id === 'fw-recheck') {
			e.preventDefault();
			askOffer();
		}
	});

	// Copy-log button in the progress box: always selects the whole <pre> so
	// even if clipboard access is refused (plain HTTP / strict browser) the
	// user is left with a full selection ready for a system Copy.
	let copyLogTimer = null;
	const copyLogBtn = $('#fw-copy-log');
	if (copyLogBtn) copyLogBtn.addEventListener('click', () => {
		const out = $('#fw-output');
		const text = out ? out.textContent || '' : '';
		if (!text) return;
		let logRange = null;
		if (typeof window.getSelection === 'function' && typeof document.createRange === 'function') {
			logRange = document.createRange();
			logRange.selectNodeContents(out);
			const sel = window.getSelection();
			if (sel) {
				sel.removeAllRanges();
				sel.addRange(logRange);
			}
		}
		const flash = (copied, msg) => {
			clearTimeout(copyLogTimer);
			if (copied) copyLogBtn.classList.add('is-copied');
			else copyLogBtn.classList.remove('is-copied');
			const label = msg || (copied ? 'Copied' : 'Log selected — press Ctrl+C / Cmd+C to copy');
			copyLogBtn.title = label;
			copyLogBtn.setAttribute('aria-label', label);
			copyLogTimer = setTimeout(() => {
				copyLogBtn.classList.remove('is-copied');
				copyLogBtn.title = 'Copy log';
				copyLogBtn.setAttribute('aria-label', 'Copy log');
			}, 1500);
		};
		const selectionOnLog = () => {
			if (!logRange || typeof window.getSelection !== 'function') return false;
			const sel = window.getSelection();
			if (!sel || !sel.rangeCount) return false;
			const cur = typeof sel.getRangeAt === 'function' ? sel.getRangeAt(0) : null;
			if (cur === logRange) return true;
			return !!(cur && cur.commonAncestorContainer === out &&
				typeof sel.toString === 'function' &&
				String(sel.toString()).trim() === text.trim());
		};
		const tryExec = (asyncFallback) => {
			if (asyncFallback && !selectionOnLog()) {
				flash(false, 'Copy failed — click again to copy log');
				return;
			}
			let ok = false;
			try { ok = typeof document.execCommand === 'function' && !!document.execCommand('copy'); } catch (e) {}
			flash(ok);
		};
		if (typeof navigator !== 'undefined' && navigator.clipboard &&
			typeof navigator.clipboard.writeText === 'function' && window.isSecureContext) {
			navigator.clipboard.writeText(text).then(() => flash(true), () => tryExec(true));
		} else {
			tryExec(false);
		}
	});

	// A file from this computer. The camera is asked first how it wants it: where
	// /tmp has room for the package and for what it unpacks to, it is stored and
	// then installed, as it always was. Where it has not, the camera installs it
	// as it arrives and never holds the whole of it (OpenIPC/firmware#3135). A
	// majestic that knows nothing of the question calls it invalid parameters,
	// and gets the file the only way it takes one.
	async function upload() {
		const f = $('#fw-file').files[0];
		if (!f) { status('danger', 'Choose a firmware .tgz first.'); return; }
		// Before anything is waited for: it takes the button away.
		const p = beginRun('upload');
		if (!p) return;
		status('warning', 'Preparing…');
		// The last four bytes of a gzip file are its unpacked size, which is what
		// the camera has to find room for.
		let isize = 0;
		try { isize = new DataView(await f.slice(-4).arrayBuffer()).getUint32(0, true); } catch (e) {}
		connectUpgrade(ws => ws.send(JSON.stringify(Object.assign({ size: f.size, isize }, p))), null, (ws, said) => {
			let how = null;
			try { how = JSON.parse(said); } catch (e) {}
			if (how && how.upload === 'stream' && how.piece > 0) {
				sendPieces(f, how.piece, ws);
				return true;
			}
			const old = /invalid upgrade parameters/.test(said);
			if (!old && !(how && how.upload === 'store')) return false;
			// This socket's part is over, and the camera takes one at a time: the
			// upload starts once it is closed.
			ws.onmessage = null;
			ws.onclose = () => storeAndInstall(f);
			ws.close();
			return true;
		});
	}

	async function storeAndInstall(f) {
		status('warning', 'Uploading firmware…');
		try {
			const r = await rawFetch('/upload', { method: 'POST', headers: { 'File-Location': '/tmp/firmware.tgz' }, body: f });
			if (!r.ok) { stopWaiting('danger', 'Upload failed (' + r.status + ').'); return; }
			append('Uploaded ' + f.name + ' (' + f.size + ' bytes)\n');
			startUpgrade('/tmp/firmware.tgz');
		} catch (err) {
			stopWaiting('danger', 'Upload error: ' + err);
		}
	}

	// One piece at a time, each answered once the camera has passed it on, so the
	// next waits for the one before. 410 means the camera has stopped taking the
	// file, and the log on the socket is where it says why. Anything else but 200,
	// or no answer at all, is tried again: the camera allows for a piece sent
	// twice, and answers 409 while it still holds the first copy. If that keeps
	// failing the socket is closed, which ends the run with nothing written.
	async function sendPieces(f, size, ws) {
		status('warning', 'Sending the firmware — keep this page open…');
		for (let at = 0; at < f.size; at += size) {
			for (let tries = 1; ; tries++) {
				if (over || polling) return;
				let why = 'The connection to the camera was lost while sending the file.';
				let answered = false;
				try {
					const r = await rawFetch('/api/v1/upgrade/image?offset=' + at, { method: 'POST', body: f.slice(at, at + size) });
					if (r.ok) break;
					if (r.status === 410) return;
					answered = true;
					why = 'The camera stopped taking the file (' + r.status + ').';
				} catch (err) {}
				if (tries < 5) { await new Promise(go => setTimeout(go, 1000 * tries)); continue; }
				if (over || polling) return;
				// The camera may stop majestic as soon as it has it all, so silence
				// after the last piece is not a failure: the socket says how it ends.
				if (!answered && at + size >= f.size) return;
				stopWaiting('danger', why + ' Nothing was written to flash.');
				ws.close();
				return;
			}
		}
		if (!over && !polling) status('warning', 'Upgrading — do not power off…');
	}
})();
