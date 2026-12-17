// The PTZ pads, on the video. Loaded only via p/motor.cgi, which live.cgi
// includes only when the camera has motors. `$` and `apiFetch` are globals
// from main.js.
//
// Two protocols behind one pad, and two doors. Stepped backends (gpio-motors,
// the motor profiles) are binaries on the camera, so they go through
// j/ptz.cgi as ?h=&v= magnitudes and their buttons carry data-dir. The serial
// backends are majestic's — it owns that UART — so those go straight to
// POST /ptz?move=, and their buttons carry data-act. The markup decides which
// kind this camera has; this file just reads what the buttons say, which is
// why the door needs no flag of its own.
//
// The pads are emitted after the player (the stage is already closed when
// the include runs) and moved into the stage's #mj-ptz mount here.
// Press-and-hold uses Pointer Events with capture: drifting off a small
// button mid-hold must not stop the pan. Arrow keys drive it too, but only
// while the stage itself has focus — inside the bar the arrows belong to the
// volume slider and the radio groups.
(function () {
	const pad = $('#mj-ptz-pad'), fn = $('#mj-ptz-fn');
	const mount = $('#mj-ptz'), stage = $('#mj-stage');
	function stored(name, fallback) {
		try {
			const value = localStorage.getItem(name);
			return value == null ? fallback : value;
		} catch (e) { return fallback; }
	}
	function storedMs(name, fallback, min, max) {
		const value = parseInt(stored(name, String(fallback)), 10);
		return Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
	}
	const why = $('#mj-ptz-why'), toasts = $('#mj-toasts');
	if (why && toasts) { toasts.appendChild(why); why.hidden = false; }
	const afLine = $('#mj-af-say');
	if (afLine && toasts) toasts.appendChild(afLine);
	// Either piece may be absent on its own: ptz_caps can leave a camera
	// with only the zoom/focus group (an XM zoom block has no pan/tilt) —
	// the pad must not be the thing the whole mount hinges on.
	if (!mount || (!pad && !fn)) return;
	if (stored('openipc.motor.controls', 'auto') === 'hidden') return;
	const xyLabel = $('#mj-ptz-xy-label');
	if (fn) { mount.appendChild(fn); fn.hidden = false; }
	if (xyLabel) { mount.appendChild(xyLabel); xyLabel.hidden = false; }
	if (pad) { mount.appendChild(pad); pad.hidden = false; }
	// The pad's nine cells in the grid's order, as drawn, before anything here
	// replaces the middle one or adds controls of its own. The axes the head
	// has are the arrows the camera drew: a pan-only head has empty cells
	// where up and down would be. Read once, here, because lay() below moves
	// a lone pair of arrows onto the other axis.
	const slots = pad ? Array.from(pad.children) : [];
	const ptzControl = (pad && pad.dataset.ptzControl) || (fn && fn.dataset.ptzControl) || '';
	const AXIS_SEL = { pan: '[data-act="left"],[data-act="right"],[data-dir="lc"],[data-dir="rc"]',
		tilt: '[data-act="up"],[data-act="down"],[data-dir="uc"],[data-dir="dc"]' };
	const headPan = !!(pad && pad.querySelector(AXIS_SEL.pan));
	const headTilt = !!(pad && pad.querySelector(AXIS_SEL.tilt));
	// There is no speed control: on the stick, how far the thumb goes is the
	// speed (ptz-stick.js), and anything else moves at the motor's own rate.
	const PS = window.MajesticPtzSpeed;
	// The capability line: the stick and Follow read it. A
	// failed ask is not a line that offers nothing -- it rejects, and is asked
	// again the next time someone wants it (caps()), rather than leaving the
	// stick on four slow directions for the life of the page.
	let capsP = null;
	const caps = () => {
		if (!capsP) {
			capsP = apiFetch('/ptz', { credentials: 'same-origin' })
				.then(r => (r.ok ? r.text() : Promise.reject(r.status)));
			capsP.catch(() => { capsP = null; });
		}
		return capsP;
	};
	// How the picture is turned (ptz-orient.js), for every way this page
	// steers: an arrow, a key or the stick names a direction on the picture,
	// and a mirrored, upside-down or sideways picture's right is not the
	// head's (#691). Read fresh, never the page-lifetime mjConfig() copy:
	// mirror and flip are set on the Settings page, so a change made there in
	// another tab is read when this one comes back into view.
	//
	// Not known is not upright. Until it has been read, and after a read that
	// failed, a direction is not sent: it asks again instead, and the press
	// after the answer moves the head. Sending the upright guess turned a
	// mirrored camera's head away from the arrow pressed, which is the fault
	// this exists for. Stop, zoom and focus are not directions and never wait.
	// One read at a time: a second asker is given the one under way.
	const PO = window.MajesticPtzOrient;
	let turn = null, turnP = null;
	const learnTurn = () => {
		if (!turnP) {
			turnP = apiFetch('/api/v1/config.json', { credentials: 'same-origin', cache: 'no-store' })
				.then(r => (r.ok ? r.json() : Promise.reject(r.status)))
				.then((c) => {
					// A missing or malformed image section is a camera not heard
					// from, not one that is upright.
					const img = c && c.image;
					const uprightHead = !!(pad && pad.dataset.ptzOrient === 'upright');
					const orientImg = uprightHead && img
						? { mirror: false, flip: false, rotate: img.rotate === undefined ? '0' : img.rotate }
						: (img && img.rotate === undefined ? Object.assign({ mirror: false, flip: false }, img, { rotate: '0' }) : img);
					const t = PO ? PO.of(orientImg) : null;
					if (!t) return Promise.reject(new Error('no orientation'));
					turn = t;
					lay();
					return turn;
				})
				// Any read that did not end in a reading forgets the last one:
				// the picture may have been turned since, and that is what the
				// read was asked to find out.
				.catch((e) => { turn = null; return Promise.reject(e); })
				.finally(() => { turnP = null; });
		}
		return turnP;
	};
	// A direction can go to the head only once the picture's turn is known.
	learnTurn().catch(() => {});
	const steerable = () => {
		if (!PO || turn) return true;
		learnTurn().catch(() => {});
		return false;
	};
	// The picture's axes the head can follow.
	const screenAxes = () => (PO ? PO.axes(headPan, headTilt, turn) : { across: headPan, down: headTilt });

	// The arrows sit on the picture's axes the head can follow. A head with
	// both axes needs nothing moved; a pan-only or tilt-only head on a picture
	// lying on its side has its pair moved to the other axis, because there
	// its pan moves the picture up and down. Left in place, the left and right
	// arrows asked a pan-only head to tilt.
	const LOOK = {
		up: { dir: 'uc', label: 'Tilt up', d: 'M5.4 12.4 10 7.6l4.6 4.8' },
		down: { dir: 'dc', label: 'Tilt down', d: 'M5.4 7.6 10 12.4l4.6-4.8' },
		left: { dir: 'lc', label: 'Pan left', d: 'M12.4 5.4 7.6 10l4.8 4.6' },
		right: { dir: 'rc', label: 'Pan right', d: 'M7.6 5.4 12.4 10l-4.8 4.6' },
	};
	const SLOT = { up: 1, left: 3, right: 5, down: 7 };
	function lay() {
		if (!pad || slots.length !== 9 || headPan === headTilt || !turn) return;
		const want = screenAxes().across ? ['left', 'right'] : ['up', 'down'];
		const had = want[0] === 'left' ? ['up', 'down'] : ['left', 'right'];
		if (!slots[SLOT[had[0]]].matches('.mj-ptz-btn')) return;   // already there
		had.forEach((from, i) => {
			const to = want[i], a = SLOT[from], b = SLOT[to];
			const btn = slots[a], gap = slots[b];
			const m = document.createComment('');
			btn.replaceWith(m);
			gap.replaceWith(btn);
			m.replaceWith(gap);
			slots[a] = gap;
			slots[b] = btn;
			if (btn.dataset.act) btn.dataset.act = to;
			else btn.dataset.dir = LOOK[to].dir;
			btn.setAttribute('aria-label', LOOK[to].label);
			const path = btn.querySelector('path');
			if (path) path.setAttribute('d', LOOK[to].d);
		});
	}
	learnTurn().catch(() => {});
	document.addEventListener('visibilitychange', () => { if (!document.hidden) learnTurn().catch(() => {}); });
	// Follow, the same way: hidden until the camera says its motor counts steps
	// and that it can detect something to follow (ptz-follow.js). The switch
	// is the camera's setting, ptz.track, not a per-browser one, and another
	// operator can change it while this page is open. So
	// it is read fresh -- never the page-lifetime mjConfig() copy -- at mount,
	// whenever the page comes back into view, and after each write, and both
	// whether it shows and how it is set follow what came back.
	const followBox = $('#mj-ptz-follow'), followIn = $('#mj-ptz-follow-in');
	const PF = window.MajesticPtzFollow;
	if (followBox && followIn && PF) {
		let followGen = 0;   // a read that started before a later one, or a write, is dropped
		const followRefresh = () => {
			const gen = ++followGen;
			Promise.all([
				apiFetch('/ptz', { credentials: 'same-origin', cache: 'no-store' })
					.then(r => (r.ok ? r.text() : '')),
				apiFetch('/api/v1/config.json', { credentials: 'same-origin', cache: 'no-store' })
					.then(r => (r.ok ? r.json() : Promise.reject(r.status))),
			]).then(([caps, cfg]) => {
				if (gen !== followGen || followIn.disabled) return;
				const v = PF.view(caps, cfg);
				followIn.checked = v.on;
				followBox.hidden = !v.show;
				if (v.show) placeExtras();
				else showGear();
			}).catch(() => { /* no answer: leave it as it was */ });
		};
		followRefresh();
		document.addEventListener('visibilitychange', () => {
			if (document.visibilityState === 'visible') followRefresh();
		});
		followIn.addEventListener('change', () => {
			const want = followIn.checked;
			followIn.disabled = true;
			followGen++;   // whatever a read in flight says predates this write
			apiFetch('/api/v1/config', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				credentials: 'same-origin',
				body: PF.body(want),
			}).then(r => { if (!r.ok) followIn.checked = !want; })
				.catch(() => { followIn.checked = !want; })
				.then(() => { followIn.disabled = false; followRefresh(); });
		});
	}
	// Set while the head says a calibration runs (below): every way this page
	// turns the head stands aside until it is over.
	let calibratingNow = false, calAsked = false;
	// From the press, not only from the head's answer: a move sent while the
	// command is on its way would make the head refuse it.
	const calHolds = () => calibratingNow || calAsked;
	// Presets, the head's stored positions (ptz-presets.js): hidden unless the
	// camera says the head has them (" presets=1-N"). The list is the camera's
	// own rows of names, read fresh -- another operator may store or forget one
	// while this page is open -- at mount, when the page comes back into view,
	// and after each command. Go, Save and Delete are single presses: a preset
	// is a place to go, not a move to hold.
	const presetBox = $('#mj-ptz-presets'), presetSel = $('#mj-ptz-preset-sel');
	const PP = window.MajesticPtzPresets;
	if (presetBox && presetSel && PP) {
		let presetGen = 0, presetMax = 0, presetCfg = null, presetWant = null;
		const NEW = 'new';
		const presetRefresh = () => {
			const gen = ++presetGen;
			// A failed read is no answer, not a head without presets: the box
			// stays as it was rather than vanishing on one dropped request.
			return Promise.all([
				apiFetch('/ptz', { credentials: 'same-origin', cache: 'no-store' })
					.then(r => (r.ok ? r.text() : Promise.reject(r.status))),
				apiFetch('/api/v1/config.json', { credentials: 'same-origin', cache: 'no-store' })
					.then(r => (r.ok ? r.json() : Promise.reject(r.status))),
			]).then(([caps, cfg]) => {
				if (gen !== presetGen) return;
				presetMax = PP.offered(caps);
				presetCfg = cfg;
				presetBox.hidden = !presetMax;
				if (!presetMax) { showGear(); return; }
				const keep = presetWant || presetSel.value;
				presetWant = null;
				presetSel.replaceChildren();
				for (const p of PP.list(cfg, presetMax)) {
					const o = document.createElement('option');
					o.value = String(p.number);
					o.textContent = p.name;
					presetSel.appendChild(o);
				}
				const o = document.createElement('option');
				o.value = NEW;
				o.textContent = 'New preset\u2026';
				presetSel.appendChild(o);
				if ([...presetSel.options].some(x => x.value === keep)) presetSel.value = keep;
				placeExtras();
			}).catch(() => { /* no answer: leave it as it was */ });
		};
		// One command at a time: the buttons are off until the camera has
		// answered and the list is read back, so two quick "New preset" saves
		// cannot both pick the same free number. A held move is stopped first
		// and its stop answered before the preset goes out -- a stop that
		// arrived second would halt the head on its way to the preset.
		const presetBtns = presetBox.querySelectorAll('[data-preset]');
		const presetBusy = (on) => presetBtns.forEach(b => { b.disabled = on || calHolds(); });
		const presetSend = (op, n, name, want) => {
			if (calHolds()) return Promise.resolve(false);
			presetBusy(true);
			return Promise.resolve(stopHold(null)).catch(() => {})
				.then(() => apiFetch(PP.query(op, n, name), { method: 'POST', credentials: 'same-origin' }))
				.then(r => (r.ok ? r.text() : Promise.reject(r.status)))
				// The body decides, as in move(): a bodyless 200 is a camera
				// whose sensor driver did not come up, not a stored preset.
				.then(t => {
					const body = t.trim();
					if (body === 'unavailable') { say(LENS_SHUT); return false; }
					if (!body) return Promise.reject(new Error('empty'));
					if (want) presetWant = want;
					return true;
				})
				.catch(() => { say('The camera did not take the preset command.', true); return false; })
				.then(ok => presetRefresh().catch(() => {}).then(() => ok))
				.then(ok => { presetBusy(false); return ok; });
		};
		// A name given after the save, written into the configuration: the
		// head is not told again (see PP.renamed).
		// The rows are read again just before the write, not taken from the
		// list the dialog was opened over: another operator may have stored
		// or deleted a preset meanwhile, and the write replaces the whole list.
		const presetRename = (n, name) => {
			presetBusy(true);
			return apiFetch('/api/v1/config.json', { credentials: 'same-origin', cache: 'no-store' })
				.then(r => (r.ok ? r.json() : Promise.reject(r.status)))
				.then(cfg => apiFetch('/api/v1/config', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					credentials: 'same-origin',
					body: PP.renamed(cfg, n, name),
				}))
				.then(r => { if (!r.ok) say('The preset is stored, but its name was not saved.', true); })
				.catch(() => say('The preset is stored, but its name was not saved.', true))
				.then(() => presetRefresh().catch(() => {}))
				.then(() => presetBusy(false));
		};
		presetBtns.forEach(btn => btn.addEventListener('click', () => {
			const op = btn.dataset.preset, sel = presetSel.value;
			if (!sel) return;
			const label = presetSel.selectedOptions[0] ? presetSel.selectedOptions[0].textContent : '';
			if (op === 'go') {
				if (sel !== NEW) presetSend('go', Number(sel));
				return;
			}
			if (op === 'set') {
				// Stored first, asked after: a base that drives itself home a
				// few seconds after the last move is already on its way there
				// while a dialog waits.
				if (sel === NEW) {
					const n = PP.freeNumber(presetCfg, presetMax);
					if (!n) { say('Every preset the head offers is in use: delete one first.', true); return; }
					presetSend('set', n, '', String(n)).then(ok => {
						if (!ok) return;
						const name = prompt('Stored as preset ' + n + '. Name it:', 'Preset ' + n);
						if (name !== null && PP.cleanName(name) && PP.cleanName(name) !== 'Preset ' + n)
							presetRename(n, name);
					});
					return;
				}
				const n = Number(sel);
				// Home alone asks: it is where the base returns by itself, so
				// storing over it moves that for good.
				if (n === 1 && !confirm('Store where the head is now as Home? The head returns there by itself after a while.'))
					return;
				presetSend('set', n, '');
				return;
			}
			if (op === 'clear' && sel !== NEW) {
				const n = Number(sel);
				const ask = n === 1
					? 'Forget Home? The head may have no position to return to.'
					: 'Forget \u201c' + label + '\u201d?';
				if (confirm(ask)) presetSend('clear', n);
			}
		}));
		presetRefresh();
		document.addEventListener('visibilitychange', () => {
			if (document.visibilityState === 'visible') presetRefresh();
		});
	}
	// Calibration (ptz-presets.js): a head that counts steps loses its place
	// with every missed one, and driving into both stops puts it right. The
	// button shows where the camera says the head can (" calibrate=1"). It
	// asks first, because the head swings through its whole travel for about
	// half a minute, and once the head has taken it the box says so and polls
	// the line until " calibrating=1" is gone. The same word marks a
	// calibration the head began by itself, so a page opened mid-way shows it
	// too. While it runs the arrows send nothing: the head refuses a move then,
	// and the pad would read the refusal as a motor the camera is not driving.
	const calBox = $('#mj-ptz-calibrate'), calBtn = $('#mj-ptz-calibrate-btn');
	if (calBox && calBtn && PP) {
		const CAL_POLL_MS = 2000;
		// Well past the half minute it takes, for a head that never says it is
		// done: the box stops waiting and says so, rather than spin for ever.
		const CAL_MAX_MS = 180000;
		let calGen = 0, calTimer = null, calSince = 0;
		const calPaint = (running) => {
			calibratingNow = running;
			calBtn.disabled = running || calAsked;
			calBtn.textContent = running ? 'Calibrating\u2026' : 'Calibrate';
			calBox.setAttribute('aria-busy', String(running));
			const busy = running || calAsked;
			if (pad) pad.querySelectorAll('[data-act]:not([data-act="stop"])')
				.forEach(b => { b.disabled = busy; });
			// Presets too: a go-to, a store or a delete is a command to the
			// head that is busy finding its stops.
			if (presetBox) presetBox.querySelectorAll('[data-preset]')
				.forEach(b => { b.disabled = busy; });
		};
		// The arrows come back too: a head still busy refuses them itself,
		// and one that only forgot to say so should not leave the pad dead
		// until a reload.
		const calExpired = () => {
			if (Date.now() - calSince < CAL_MAX_MS) return false;
			calPaint(false);
			say('The head has not said it finished calibrating. Reload the page to ask again.', true);
			return true;
		};
		const calRefresh = () => {
			const gen = ++calGen;
			if (calTimer) { clearTimeout(calTimer); calTimer = null; }
			// A failed read is no answer: the box stays as it was, and a
			// calibration already being watched is asked about again.
			return apiFetch('/ptz', { credentials: 'same-origin', cache: 'no-store' })
				.then(r => (r.ok ? r.text() : Promise.reject(r.status)))
				.then((caps) => {
					if (gen !== calGen) return;
					const v = PP.calibrateView(caps);
					const was = calibratingNow;
					calBox.hidden = !v.show;
					if (v.show) placeExtras();
					else showGear();
					if (v.running && !was) calSince = Date.now();
					calPaint(v.running);
					if (was && !v.running) say('The head is calibrated.', true);
					if (v.running && calExpired()) return;
					if (v.running) calTimer = setTimeout(calRefresh, CAL_POLL_MS);
				}, () => {
					if (gen !== calGen) return;
					// Not knowing is not done: keep asking, but no longer
					// than an answer would have been waited for.
					if (calibratingNow && !calExpired()) calTimer = setTimeout(calRefresh, CAL_POLL_MS);
					else calPaint(calibratingNow);
				});
		};
		calBtn.addEventListener('click', () => {
			if (calibratingNow || calAsked) return;
			if (!confirm('Calibrate the pan/tilt head? It drives the head into both of ' +
				'its stops and back, which takes about 30 seconds, and the picture ' +
				'swings across the whole travel meanwhile. The head ends at Home.')) return;
			calAsked = true;
			calPaint(false);
			// A held move is stopped, and its stop answered, before the
			// command goes: the head takes no calibration while it moves.
			Promise.resolve(stopHold(null)).catch(() => {})
				.then(() => apiFetch(PP.CALIBRATE, { method: 'POST', credentials: 'same-origin' }))
				.then(r => (r.ok ? r.text() : Promise.reject(r.status)))
				.then((t) => {
					const how = PP.calibrateReply(t);
					if (how === 'unavailable') say(LENS_SHUT);
					else if (how !== 'started') say('The head did not take the calibration.', true);
					else { calSince = Date.now(); calPaint(true); }
				})
				.catch(() => say('The camera did not take the calibration.', true))
				.then(() => {
					calAsked = false;
					calPaint(calibratingNow);
					return calRefresh();
				});
		});
		calRefresh();
		document.addEventListener('visibilitychange', () => {
			if (document.visibilityState === 'visible') calRefresh();
		});
	}
	// Folded on a small stage. The pad is about 140px square and the zoom/focus
	// cluster as tall again, so on a phone they covered a sixth of the picture or
	// more for somebody who came to look at it -- and a share's guest, who rarely
	// steers at all, met that before anything else. Behind one button there, the
	// same size as a pad button and in the same corner; open, the button stays
	// at the top of the column to fold it back. Whether it is open is
	// remembered per browser, so whoever does steer opens it once. A window
	// large enough for the pad never folds it and shows no button.
	//
	// LAST in the column, so at its foot: where the stage is too short for the
	// open column (a phone in landscape: 192px of stage, 355px of Pelco
	// cluster) the stylesheet's clamp keeps the bottom on screen and lets the
	// top run under the navbar. At the top, the button that closes the pads
	// went there with it, and the open state is remembered.
	const SMALL = '(max-width: 575.98px), (max-height: 480px)';
	const small = window.matchMedia ? window.matchMedia(SMALL) : null;
	const fold = document.createElement('button');
	fold.type = 'button';
	fold.className = 'mj-ptz-fold';
	fold.innerHTML = '<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" ' +
		'stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
		'<path class="mj-ptz-fold-open" d="M10 2.5v15M2.5 10h15M7.5 5 10 2.5 12.5 5M7.5 15l2.5 2.5 2.5-2.5' +
		'M5 7.5 2.5 10 5 12.5M15 7.5l2.5 2.5-2.5 2.5"></path>' +
		'<path class="mj-ptz-fold-close" d="M5 5l10 10M15 5 5 15"></path></svg>';
	const OPEN_KEY = 'mj-ptz-open';
	let open = !(small && small.matches);
	try {
		const saved = localStorage.getItem(OPEN_KEY);
		if (saved === '1' || saved === '0') open = saved === '1';
	} catch (e) { /* ignore */ }
	// Follow is a setting of the pad, not a control on it: on a small
	// stage it waits behind a gear, in a popover beside the column, so the
	// open pad is the arrows alone -- four stacked panels covered half a phone
	// (measured on an iPhone). On a larger stage it sits in the
	// column as before.
	const gear = document.createElement('button');
	gear.type = 'button';
	gear.className = 'mj-ptz-gear';
	gear.hidden = true;
	gear.setAttribute('aria-label', 'Pan and tilt settings');
	gear.title = 'Pan and tilt settings';
	gear.setAttribute('aria-expanded', 'false');
	gear.innerHTML = '<svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" ' +
		'stroke-width="1.5" stroke-linecap="round" aria-hidden="true">' +
		'<path d="M3.5 6h6M13.5 6h3M3.5 14h3M10.5 14h6"></path>' +
		'<circle cx="11.5" cy="6" r="2"></circle><circle cx="8.5" cy="14" r="2"></circle></svg>';
	const more = document.createElement('div');
	more.className = 'mj-ptz-more';
	more.id = 'mj-ptz-more';
	more.hidden = true;
	gear.setAttribute('aria-controls', more.id);
	const head = document.createElement('div');
	head.className = 'mj-ptz-head';
	// The Pelco pad's top corners are empty cells: the gear and the fold go
	// there and the open pad is no taller than its arrows. The eight-way pad
	// has diagonals in them, so there the two sit in a strip at its foot.
	const corners = !!(slots.length > 2 &&
		slots[0].classList.contains('mj-ptz-void') &&
		slots[2].classList.contains('mj-ptz-void'));
	const isSmall = () => !!(small && small.matches);
	// Its bottom-left cell, for a handle that has no centre to take.
	const gripCorner = !!(slots.length > 6 && slots[6].classList.contains('mj-ptz-void'));
	const hasExtras = () => [followBox, $('#mj-ptz-presets'), $('#mj-ptz-calibrate')].some(b => !!(b && !b.hidden && b.isConnected));
	const popOpen = (on) => {
		more.hidden = !on;
		gear.setAttribute('aria-expanded', String(on));
		gear.classList.toggle('mj-ptz-gear-on', on);
	};
	function showGear() {
		gear.hidden = !(isSmall() && open && hasExtras());
		if (gear.hidden) popOpen(false);
	}
	// Follow to where it belongs at this size, and the gear shown
	// only when the popover would hold something.
	function placeExtras() {
		const home = isSmall() ? more : mount;
		for (const box of [followBox, $('#mj-ptz-presets'), $('#mj-ptz-calibrate')]) {
			if (!box || box.hidden) continue;
			if (box.parentNode !== home) {
				if (home === mount) mount.insertBefore(box, fold.parentNode === mount ? fold : null);
				else home.appendChild(box);
			}
		}
		showGear();
	}
	gear.addEventListener('click', (e) => { e.stopPropagation(); popOpen(more.hidden); });
	document.addEventListener('pointerdown', (e) => {
		if (!more.hidden && !more.contains(e.target) && e.target !== gear && !gear.contains(e.target)) popOpen(false);
	});
	document.addEventListener('keydown', (e) => {
		if (e.key === 'Escape' && !more.hidden) { popOpen(false); gear.focus(); }
	});
	mount.appendChild(more);

	// ---- moving the pad --------------------------------------------------
	//
	// The pad covers a corner of the picture, and what is in that corner is
	// sometimes what the operator came to see. It moves: dragged by its
	// handle anywhere on the stage, it settles in the nearest corner, and the
	// corner is remembered per browser. The Pelco pad's centre was Stop, which
	// nothing needs -- every hold already stops on release -- and is the
	// stick's knob now (below), so its handle takes the empty bottom-left
	// corner; the eight-way pad keeps its Centre (home) and has its handle in
	// the strip with the gear and the fold.
	const CORNERS = ['br', 'bl', 'tl', 'tr'];
	const CORNER_KEY = 'mj-ptz-corner';
	const grip = document.createElement('button');
	grip.type = 'button';
	grip.className = 'mj-ptz-grip';
	grip.setAttribute('aria-label', 'Move the pad to another corner');
	grip.title = 'Drag to move the pad';
	grip.innerHTML = '<svg viewBox="0 0 20 20" width="18" height="18" fill="currentColor" aria-hidden="true">' +
		'<circle cx="7" cy="5" r="1.4"></circle><circle cx="13" cy="5" r="1.4"></circle>' +
		'<circle cx="7" cy="10" r="1.4"></circle><circle cx="13" cy="10" r="1.4"></circle>' +
		'<circle cx="7" cy="15" r="1.4"></circle><circle cx="13" cy="15" r="1.4"></circle></svg>';
	const stopBtn = pad ? pad.querySelector('[data-act="stop"]') : null;
	const PK = window.MajesticPtzStick;
	const stick = !!(stopBtn && PK);
	const knob = stopBtn || document.createElement('span');
	if (stopBtn && !stick) stopBtn.replaceWith(grip);
	if (stick) pad.classList.add('mj-ptz-stick');
	const gripInPad = !!stopBtn && !stick;
	let corner = 'br';
	try { if (CORNERS.indexOf(localStorage.getItem(CORNER_KEY)) >= 0) corner = localStorage.getItem(CORNER_KEY); } catch (e) { /* ignore */ }
	const setCorner = (c) => {
		corner = c;
		for (const k of CORNERS) stage.classList.toggle('mj-ptz-' + k, k === c && c !== 'br');
		try { localStorage.setItem(CORNER_KEY, c); } catch (e) { /* ignore */ }
		window.dispatchEvent(new Event('resize'));
	};
	setCorner(corner);
	let drag = null;
	grip.addEventListener('touchstart', (e) => { if (e.cancelable) e.preventDefault(); }, { passive: false });
	grip.addEventListener('pointerdown', (e) => {
		e.preventDefault();
		e.stopPropagation();
		try { grip.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
		drag = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
		mount.classList.add('mj-ptz-dragging');
	});
	grip.addEventListener('pointermove', (e) => {
		if (!drag || e.pointerId !== drag.id) return;
		const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
		if (Math.abs(dx) + Math.abs(dy) > 6) drag.moved = true;
		mount.style.transform = `translate(${dx}px, ${dy}px)`;
	});
	const endDrag = (e) => {
		if (!drag || e.pointerId !== drag.id) return;
		const moved = drag.moved;
		drag = null;
		mount.classList.remove('mj-ptz-dragging');
		if (moved) {
			const m = mount.getBoundingClientRect(), st = stage.getBoundingClientRect();
			const cx = m.left + m.width / 2 - st.left, cy = m.top + m.height / 2 - st.top;
			mount.style.transform = '';
			setCorner((cy < st.height / 2 ? 't' : 'b') + (cx < st.width / 2 ? 'l' : 'r'));
		} else {
			mount.style.transform = '';
		}
	};
	grip.addEventListener('pointerup', endDrag);
	grip.addEventListener('pointercancel', endDrag);
	// From the keyboard: Enter or Space takes it round the corners.
	grip.addEventListener('click', (e) => {
		if (e.detail !== 0) return;
		setCorner(CORNERS[(CORNERS.indexOf(corner) + 1) % CORNERS.length]);
	});

	const applyFold = () => {
		const folded = !open;
		mount.classList.toggle('mj-ptz-folded', folded);
		mount.classList.toggle('mj-ptz-foldable', true);
		// Where the fold and the gear stand: folded, the fold alone in the
		// mount; open on a small stage, in the pad's corners or the strip.
		if (folded) {
			mount.appendChild(fold);
			// The handle where the Pelco pad has none of its own: first in the
			// column on a large stage.
			if (!gripInPad) mount.insertBefore(grip, mount.firstChild);
		} else if (corners) {
			if (isSmall()) pad.appendChild(gear);
			pad.appendChild(fold);
			// A pad with empty corners but no Stop of its own (an eight-way
			// pad missing its diagonals): the handle takes the bottom-left
			// corner where that is empty too, else the strip below.
			if (!gripInPad) {
				if (gripCorner) { grip.classList.add('mj-ptz-grip-corner'); pad.appendChild(grip); }
				else { head.appendChild(grip); mount.appendChild(head); }
			}
		} else {
			head.appendChild(gear);
			if (!gripInPad) head.appendChild(grip);
			head.appendChild(fold);
			mount.appendChild(head);
		}
		if (folded) popOpen(false);
		showGear();
		fold.setAttribute('aria-expanded', String(!folded));
		const say = folded ? 'Show camera controls' : 'Hide camera controls';
		fold.setAttribute('aria-label', say);
		fold.title = say;
	};
	fold.addEventListener('pointerdown', (e) => {
		e.stopPropagation();
	});
	fold.addEventListener('click', (e) => {
		e.stopPropagation();
		e.preventDefault();
		open = mount.classList.contains('mj-ptz-folded');
		try { localStorage.setItem(OPEN_KEY, open ? '1' : '0'); } catch (err) { /* ignore */ }
		applyFold();
	});
	mount.appendChild(fold);
	applyFold();
	if (small) {
		if (small.addEventListener) small.addEventListener('change', placeExtras);
		else if (small.addListener) small.addListener(placeExtras);
	}
	if (small) {
		if (small.addEventListener) small.addEventListener('change', applyFold);
		else if (small.addListener) small.addListener(applyFold);
	}
	mount.hidden = false;

	let afOverlay = null, afPollTimer = null, afHideTimer = null;
	let afSeenRunning = false, afWatchUntil = 0;
	function showAf(text, state) {
		if (stored('openipc.af.overlay', 'active') === 'off') return;
		if (!afOverlay) {
			afOverlay = document.createElement('div');
			afOverlay.className = 'mj-af-overlay';
			afOverlay.setAttribute('role', 'status');
			afOverlay.setAttribute('aria-live', 'polite');
			stage.appendChild(afOverlay);
		}
		afOverlay.textContent = text;
		afOverlay.dataset.state = state || 'running';
		afOverlay.hidden = false;
	}
	function hideAfLater() {
		clearTimeout(afHideTimer);
		afHideTimer = setTimeout(() => { if (afOverlay) afOverlay.hidden = true; }, 2000);
	}
	let currentZoomMag = 1.0;
	try {
		const savedMag = parseFloat(localStorage.getItem('openipc.zoom.lastMag'));
		if (isFinite(savedMag) && savedMag >= 1.0) currentZoomMag = savedMag;
	} catch (e) {}
	let baseSpeedPct = 100;
	let zoomScaleOn = true;
	try {
		const savedSpd = parseInt(localStorage.getItem('openipc.ptz.speedPct'), 10);
		if (isFinite(savedSpd) && savedSpd >= 20 && savedSpd <= 100) baseSpeedPct = savedSpd;
		if (localStorage.getItem('openipc.ptz.zoomScale') === '0') zoomScaleOn = false;
	} catch (e) {}
	function effectiveSpeedScale() {
		const zScale = (zoomScaleOn && currentZoomMag > 1.0)
			? Math.max(0.04, Math.min(1.0, 1.0 / Math.pow(currentZoomMag, 0.72)))
			: 1.0;
		return (baseSpeedPct / 100) * zScale;
	}
	let spdLabelEl = null;
	let spdMinusBtn = null;
	let spdPlusBtn = null;
	function refreshSpeedLabel() {
		if (!spdLabelEl) return;
		const eff = Math.max(4, Math.round(effectiveSpeedScale() * 100));
		spdLabelEl.textContent = zoomScaleOn && eff !== baseSpeedPct ? `${eff}/${baseSpeedPct}%` : `${baseSpeedPct}%`;
		spdLabelEl.title = `PTZ speed ${baseSpeedPct}%` +
			(zoomScaleOn ? ` · Zoom-scaled ${eff}% (click to toggle auto zoom scale)` : ' · Zoom scaling off (click to enable)');
		spdLabelEl.style.opacity = zoomScaleOn ? '1' : '0.65';
		if (spdMinusBtn) {
			spdMinusBtn.disabled = baseSpeedPct <= 20;
			spdMinusBtn.style.opacity = spdMinusBtn.disabled ? '0.35' : '1';
		}
		if (spdPlusBtn) {
			spdPlusBtn.disabled = baseSpeedPct >= 100;
			spdPlusBtn.style.opacity = spdPlusBtn.disabled ? '0.35' : '1';
		}
	}

	function updateZoomLabel(mag) {
		const el = $('#mj-ptz-zoom-label');
		if (!el) return;
		if (Number.isFinite(mag) && mag >= 1.0) {
			const clamped = Math.min(Math.max(mag, 1.0), 100.0);
			currentZoomMag = clamped;
			const formatted = clamped >= 10.0 ? clamped.toFixed(0) : clamped.toFixed(1);
			el.textContent = 'Zoom ' + formatted + '×';
			try { localStorage.setItem('openipc.zoom.lastMag', formatted); } catch (e) {}
			refreshSpeedLabel();
		} else {
			el.textContent = 'Zoom';
		}
	}
	let lastFv = null;
	function updateFocusLabel(fv, isRunning, manualDir) {
		const el = $('#mj-ptz-focus-label');
		if (!el) return;
		if (fv != null && fv !== '' && fv !== '0') lastFv = fv;
		if (isRunning) {
			el.textContent = 'Focus AF…' + (lastFv ? ' (' + lastFv + ')' : '');
		} else if (manualDir) {
			el.textContent = 'Focus ' + manualDir + (lastFv ? ' (' + lastFv + ')' : '');
		} else if (lastFv) {
			el.textContent = 'Focus FV ' + lastFv;
		} else {
			el.textContent = 'Focus';
		}
	}
	let irisJog = 0;
	function updateIrisLabel(state) {
		const el = $('#mj-ptz-iris-label');
		if (!el) return;
		if (state) {
			el.textContent = 'Iris ' + state;
		} else if (irisJog !== 0) {
			el.textContent = 'Iris (' + (irisJog > 0 ? '+' : '') + irisJog + ')';
		} else {
			el.textContent = 'Iris';
		}
	}
	let panJog = 0, tiltJog = 0;
	function updateXyLabel(state) {
		const els = [$('#mj-ptz-xy-label'), $('#mj-ptz-xy-label-alt')];
		els.forEach(el => {
			if (!el) return;
			el.style.whiteSpace = 'pre-line';
			if (state) {
				el.textContent = state;
			} else {
				el.textContent = 'Pan/Tilt\n(X: ' + panJog.toFixed(1) + ' Y: ' + tiltJog.toFixed(1) + ')';
			}
		});
	}
	function trackPanTilt(verb, label, step) {
		if (!verb) return;
		const delta = typeof step === 'number' && step > 0 ? step : 0.2;
		if (verb.indexOf('left') >= 0) panJog -= delta;
		if (verb.indexOf('right') >= 0) panJog += delta;
		if (verb.indexOf('up') >= 0) tiltJog += delta;
		if (verb.indexOf('down') >= 0) tiltJog -= delta;
		updateXyLabel(label || null);
	}

	function parseLiveMag(str) {
		if (!str) return null;
		const live = /(?:^| )live_mag=([0-9.]+)/.exec(str);
		if (live) return +live[1];
		const matches = [...str.matchAll(/(?:^| )mag=([0-9.]+)/g)];
		return matches.length ? +matches[matches.length - 1][1] : null;
	}
	function fetchZoom() {
		apiFetch('/zoom', { credentials: 'same-origin' })
			.then(r => r.ok ? r.text() : '')
			.then(t => {
				const mag = parseLiveMag(t);
				updateZoomLabel(mag);
			})
			.catch(() => updateZoomLabel(null));
	}
	updateZoomLabel(null);
	updateIrisLabel();
	updateXyLabel();
	fetchZoom();

	function pollAf() {
		afPollTimer = null;
		apiFetch('/autofocus/status', { credentials: 'same-origin' })
			.then(r => r.ok ? r.text() : Promise.reject())
			.then(body => {
				const status = body.trim();
				const currentMag = parseLiveMag(status);
				const liveMagMatch = /(?:^| )live_mag=([0-9.]+)/.exec(status);
				if (liveMagMatch) updateZoomLabel(+liveMagMatch[1]);
				else fetchZoom();

				const fvMatch = status.match(/(?:^| )metric_fv=(\d+)/) || status.match(/(?:^| )fv=(\d+)/);
				const currentFv = fvMatch ? fvMatch[1] : null;

				const running = status.match(/^running(?: step=([^ ]+) fv=(\d+) peak=(\d+))?/);
				if (running) {
					afSeenRunning = true;
					updateFocusLabel(currentFv, true);
					const step = running[1] ? running[1].replace(/-/g, ' ') : 'starting';
					const metric = running[2] && running[2] !== '0' ? ' · FV ' + running[2] : '';
					const peak = running[3] && running[3] !== '0' ? ' · peak ' + running[3] : '';
					showAf('AF · ' + step + metric + peak, 'running');
					afPollTimer = setTimeout(pollAf, 250);
					return;
				}

				updateFocusLabel(currentFv, false);

				if (afSeenRunning) {
					afSeenRunning = false;
					const done = status.match(/^done fv=(\d+) peak=(\d+)/);
					if (done) {
						const magStr = currentMag != null ? ' · ' + currentMag.toFixed(1) + '×' : '';
						showAf('AF done' + magStr + ' · FV ' + done[1] + ' · peak ' + done[2], 'done');
					}
					else if (/^preempted(?: |$)/.test(status)) {
						// Zoom preempts the old AF pass before it starts a new one.
						// Do not present that expected handoff as an AF failure.
						if (Date.now() < afWatchUntil) {
							if (afOverlay) afOverlay.hidden = true;
							afPollTimer = setTimeout(pollAf, 250);
							return;
						}
						showAf('AF stopped', 'stopped');
					}
					else if (/^idle(?: |$)/.test(status) || /^cancelled(?: |$)/.test(status)) {
						if (afOverlay) afOverlay.hidden = true;
						return;
					}
					else showAf('AF · ' + (status || 'status unavailable'), 'failed');
					hideAfLater();
					return;
				}

				if (status.startsWith('idle') && afOverlay && !afOverlay.hidden) {
					afOverlay.hidden = true;
				} else if (afOverlay && !afOverlay.hidden && !afSeenRunning) {
					hideAfLater();
				}

				// A zoom pulse starts AF only after its motor request completes.
				// Ignore the previous pass result during that short gap.
				if (Date.now() < afWatchUntil) afPollTimer = setTimeout(pollAf, 250);
			})
			.catch(() => {
				fetchZoom();
				if (Date.now() < afWatchUntil || afSeenRunning)
					afPollTimer = setTimeout(pollAf, 500);
			});
	}
	pollAf();
	setInterval(() => { if (!afPollTimer && !afSeenRunning) pollAf(); }, 3000);

	let afTriggerMode = 'ptz';
	apiFetch('/cgi-bin/j/af_triggers.cgi', { credentials: 'same-origin' })
		.then(r => r.ok ? r.json() : null)
		.then(d => { if (d && d.trigger_mode) afTriggerMode = d.trigger_mode; })
		.catch(() => {});

	function shouldWatchAfAfter(axis) {
		if (afTriggerMode === 'manual') return false;
		if (afTriggerMode === 'zoom_only') return axis === 'zoom';
		if (afTriggerMode === 'pan_tilt_only') return axis === 'pan' || axis === 'tilt';
		return axis === 'zoom' || axis === 'pan' || axis === 'tilt';
	}

	function watchAf(durationMs) {
		afWatchUntil = Date.now() + (durationMs || 10000);
		afSeenRunning = false;
		clearTimeout(afHideTimer);
		if (!afPollTimer) afPollTimer = setTimeout(pollAf, 100);
	}
	document.addEventListener('mj-ptz-move', e => {
		const ms = e && e.detail && e.detail.durationMs ? Number(e.detail.durationMs) : 12000;
		watchAf(ms);
	});

	const STEP = 5, TICK_MS = 250;
	const PULSE_MS = {
		focus: storedMs('openipc.motor.focusClickMs', 70, 20, 1000),
		motor: storedMs('openipc.motor.moveClickMs', 150, 20, 1000),
		maximum: storedMs('openipc.motor.maxHoldMs', 5000, 500, 10000),
	};
	const HOLD_MS = 1500;
	const DIRS = {
		ul: [-1, 1], uc: [0, 1], ur: [1, 1],
		lc: [-1, 0], cc: [0, 0], rc: [1, 0],
		dl: [-1, -1], dc: [0, -1], dr: [1, -1],
	};
	let inflight = false, activeKind = null, activeAbort = null, activeTimeout = null;
	let queuedCommand = null, holdTimer = null, queuedStop = null;
	let holdBtn = null, holdOwner = null, holdKick = null, holdStart = 0;

	// Keep one normal request in flight. A manual move can cancel the AF HTTP
	// request and wait behind it. Axis stop requests use separate connections,
	// so pointer release does not wait behind the active movement request.
	// apiFetch also sends an expired session to the login page.
	function req(query, kind) {
		// A release must stop its axis while the movement request is open.
		// Use a second connection because the service accepts an authorized
		// stop independently of the current lease owner.
		if (kind === 'stop') {
			apiFetch('/cgi-bin/j/ptz.cgi?' + query,
				{ method: 'POST', credentials: 'same-origin' })
				.then(r => r.text()).catch(() => {});
			return;
		}
		if (inflight) {
			if (activeKind === 'af') {
				queuedCommand = { query, kind };
				if (activeKind === 'af' && activeAbort) activeAbort.abort();
			}
			return;
		}
		inflight = true;
		activeKind = kind;
		activeAbort = new AbortController();
		// A movement is limited to five seconds. Do not let a lost CGI reply
		// disable this pad for the rest of the page session. AF has its own
		// longer server-side wait budget.
		activeTimeout = setTimeout(() => activeAbort && activeAbort.abort(),
			kind === 'af' ? 65000 : 8000);
		apiFetch('/cgi-bin/j/ptz.cgi?' + query, {
			method: 'POST',
			credentials: 'same-origin',
			signal: activeAbort.signal,
		})
			// The body, not just the headers: j/ptz.cgi answers 200 before it
			// does anything, so the headers arrive in milliseconds. Reading
			// to the end of the body is what keeps one request in flight at
			// a time — the stepped backends still block for the length of
			// their step.
			.then(r => r.text())
			.catch(() => {})
			.finally(() => {
				clearTimeout(activeTimeout);
				activeTimeout = null;
				inflight = false;
				activeKind = null;
				activeAbort = null;
				const next = queuedCommand;
				queuedCommand = null;
				if (next) req(next.query, next.kind);
			});
	}

	// The serial backends are majestic's: it owns that UART and serves the
	// verbs at POST /ptz?move=…, so the browser asks it rather than forking a
	// shell to relay the same words over loopback. Which door a button uses is
	// not a new flag — the markup already decides it, and always did:
	// `data-act` is the serial pad, `data-dir` the stepped one.
	//
	// The duration rides as its own query parameter. The camera parses `move`
	// and `ms` as parameters rather than sniffing the URL for a word, so a verb
	// cannot be smuggled inside another value, and it is the camera that
	// decides how to pass the pair on to the motor.
	//
	// Held ticks are NOT gated on a request being in flight, and that inversion
	// is the point. j/ptz.cgi's exit marked the end of a pulse, so dropping a
	// tick while one was outstanding was how a hold measured itself out. /ptz
	// answers in about 30 ms (measured on an hi3516ev300, for a move asked to
	// run two seconds) because the motor's deadline lives in the daemon, so a
	// tick now exists only to re-arm that deadline — and the moment one request
	// is outstanding is the moment the next one matters most. Dropped, the
	// deadline expires and the sweep stalls mid-press: measured over the lab
	// link, a 250 ms ticker against a ~500 ms round trip left ONE coarse
	// request in a 1.2 s hold, and the release landed 376 ms late.
	//
	// Bounded rather than free: past a few outstanding requests the link, not
	// the ticker, is the problem, and piling on cannot help. `stop` is never
	// bounded and never dropped — a stop that vanished leaves a motor running
	// to its deadline, which is the one failure with a physical cost.
	let outstanding = 0;
	let pendingTrackPan = 0, pendingTrackTilt = 0, pendingTrackFocus = 0, trackFlushTimer = 0, activeTrack = null;
	function flushTrackPos() {
		clearTimeout(trackFlushTimer);
		trackFlushTimer = 0;
		const dp = Math.round(pendingTrackPan);
		const dt = Math.round(pendingTrackTilt);
		const df = Math.round(pendingTrackFocus);
		if (!dp && !dt && !df) return;
		pendingTrackPan = 0;
		pendingTrackTilt = 0;
		pendingTrackFocus = 0;
		tracksInFlight++;
		apiFetch('/cgi-bin/j/ptz_presets.cgi?act=track&pan_ms=' + dp + '&tilt_ms=' + dt + '&focus_ms=' + df, {
			method: 'POST',
			credentials: 'same-origin'
		}).catch(() => {}).finally(() => { tracksInFlight--; });
		schedulePersist();
	}
	// `track` keeps the position in RAM. Once the pad has rested for a few
	// seconds, one `persist` copies it to flash, so a spell of steering costs
	// one write instead of one per move, and a reboot still finds the head
	// where it was left. It waits for every `track` sent to land, or it
	// would commit a position one move short.
	let persistTimer = 0, tracksInFlight = 0;
	function schedulePersist() {
		if (persistTimer) clearTimeout(persistTimer);
		persistTimer = setTimeout(() => {
			persistTimer = 0;
			if (activeTrack || trackFlushTimer || tracksInFlight) { schedulePersist(); return; }
			apiFetch('/cgi-bin/j/ptz_presets.cgi?act=persist', {
				method: 'POST',
				credentials: 'same-origin'
			})
				.then(r => (r.ok ? r.json() : null))
				.then(d => { if (d && !d.ok && d.error) toast(d.error); })
				.catch(() => {});
		}, 3000);
	}
	// Leaving the page inside that rest would drop the commit with the timer.
	// One keepalive request carries the last delta and the flash copy
	// together, so they cannot arrive out of order.
	window.addEventListener('pagehide', () => {
		commitActiveTrack();
		if (trackFlushTimer) { clearTimeout(trackFlushTimer); trackFlushTimer = 0; }
		const dp = Math.round(pendingTrackPan);
		const dt = Math.round(pendingTrackTilt);
		const df = Math.round(pendingTrackFocus);
		pendingTrackPan = pendingTrackTilt = pendingTrackFocus = 0;
		if (!dp && !dt && !df && !persistTimer) return;
		if (persistTimer) { clearTimeout(persistTimer); persistTimer = 0; }
		const url = (dp || dt || df)
			? '/cgi-bin/j/ptz_presets.cgi?act=track&persist=1&pan_ms=' + dp + '&tilt_ms=' + dt + '&focus_ms=' + df
			: '/cgi-bin/j/ptz_presets.cgi?act=persist';
		try {
			apiFetch(url, { method: 'POST', credentials: 'same-origin', keepalive: true }).catch(() => {});
		} catch (e) {}
	});
	// A line in the page's toast stack, for news the pad has no place for.
	function toast(text) {
		const box = $('#mj-toasts');
		if (!box) return;
		const p = document.createElement('p');
		p.className = 'mj-adapt-toast small';
		p.setAttribute('role', 'status');
		p.textContent = text;
		p.addEventListener('click', () => p.remove());
		box.appendChild(p);
		setTimeout(() => p.remove(), 6000);
	}
	function scheduleTrackFlush() {
		if (trackFlushTimer) clearTimeout(trackFlushTimer);
		trackFlushTimer = setTimeout(flushTrackPos, 200);
	}
	function commitActiveTrack() {
		if (!activeTrack) return;
		const elapsed = Math.max(30, Math.min(Date.now() - activeTrack.startMs, 5000));
		pendingTrackPan += activeTrack.dp * elapsed * activeTrack.scale;
		pendingTrackTilt += activeTrack.dt * elapsed * activeTrack.scale;
		pendingTrackFocus += (activeTrack.df || 0) * elapsed;
		activeTrack = null;
	}
	// `pct`, when given, is this move's speed (the stick's); without it the
	// motor runs at its own rate.
	const PT_VERB = /^(?:up|down|left|right|upleft|upright|downleft|downright)$/;
	function move(verb, ms, isStop, pct) {
		// The picture's direction to the head's, before the speed is picked:
		// on its side, the picture's across is the head's tilt.
		if (PO && PO.direction(verb)) {
			if (!steerable()) return;
			verb = PO.verb(verb, turn);
		}
		if (!isStop && outstanding >= 3) return;
		if (!isStop && calHolds() && PT_VERB.test(verb)) return;
		const useCgi = !isStop && (ptzControl === 'motorsd' || ptzControl === 'anjoy') &&
			/^(?:up|down|left|right)$/.test(verb) && pct != null && pct < 100;
		if (!isStop && /^(?:up|down|left|right|upleft|upright|downleft|downright)$/.test(verb)) {
			const sc = effectiveSpeedScale();
			pct = Math.max(4, Math.round((pct != null ? pct : 100) * sc));
			if (ms && sc < 1.0) ms = Math.max(25, Math.round(ms * Math.max(0.08, sc)));
			const dp = verb.indexOf('right') >= 0 ? 1 : (verb.indexOf('left') >= 0 ? -1 : 0);
			const dt = verb.indexOf('up') >= 0 ? 1 : (verb.indexOf('down') >= 0 ? -1 : 0);
			const spdScale = pct / 100;
			// Every move is tracked, whichever path carries it: a pad tap
			// that went to /ptz moved the head as surely as a stick tick
			// that went to ptz.cgi, and an untracked one leaves every preset
			// recall driving from a place the head is not.
			if (ms > 0) {
				commitActiveTrack();
				pendingTrackPan += dp * ms * spdScale;
				pendingTrackTilt += dt * ms * spdScale;
				scheduleTrackFlush();
			} else {
				if (!activeTrack || activeTrack.dp !== dp || activeTrack.dt !== dt || activeTrack.df) {
					commitActiveTrack();
					activeTrack = { dp, dt, df: 0, startMs: Date.now(), scale: spdScale };
				} else {
					activeTrack.scale = spdScale;
				}
			}
			try { window.dispatchEvent(new CustomEvent('mj:ptz-moving', { detail: { dp, dt, df: 0, scale: useCgi ? spdScale : 1, durationMs: ms || 0, stop: false } })); } catch (e) {}
		} else if (!isStop && (verb === 'near' || verb === 'far')) {
			const df = verb === 'far' ? 1 : -1;
			if (ms > 0) {
				commitActiveTrack();
				pendingTrackFocus += df * ms;
				scheduleTrackFlush();
			} else if (!activeTrack || activeTrack.df !== df) {
				commitActiveTrack();
				activeTrack = { dp: 0, dt: 0, df, startMs: Date.now(), scale: 1 };
			}
			try { window.dispatchEvent(new CustomEvent('mj:ptz-moving', { detail: { dp: 0, dt: 0, df, scale: 1, durationMs: ms || 0, stop: false } })); } catch (e) {}
		} else if (isStop) {
			commitActiveTrack();
			flushTrackPos();
			try { window.dispatchEvent(new CustomEvent('mj:ptz-moving', { detail: { dp: 0, dt: 0, df: 0, scale: 1, durationMs: 0, stop: true } })); } catch (e) {}
		}
		let url = '/ptz?move=' + encodeURIComponent(verb);
		if (ms) url += '&ms=' + ms;
		if (pct != null && PS) url += PS.query(verb, pct);
		if (useCgi) {
			url = '/cgi-bin/j/ptz.cgi?act=' + encodeURIComponent(verb) + '&ms=' + (ms || 250) + '&speed=' + pct;
		}
		if (!isStop && /(?:left|right|up|down|wide|tele)/.test(verb)) {
			try { window.dispatchEvent(new CustomEvent('mj:ptz-moved', { detail: { verb } })); } catch (e) {}
		}
		outstanding++;
		return apiFetch(url, { method: 'POST', credentials: 'same-origin' })
			// The body decides, not the status. majestic answers /ptz with a
			// BODYLESS 200 when the sensor driver did not come up, and the
			// plugin answers `unavailable` — also 200 — when the focus port is
			// closed, which is the state a camera lands in after the motorized
			// lens setting is toggled without a restart. A status-code check
			// calls both of those a move.
			.then(r => (r.ok ? r.text() : Promise.reject(r.status)))
			.then(t => {
				const body = t.trim();
				if (body === 'unavailable') say(LENS_SHUT);
				else if (body && afLine && afLine.textContent === LENS_SHUT) say('');
			})
			.catch(() => {})
			.finally(() => { outstanding--; });
	}
	const LENS_SHUT = 'The camera is not driving the lens. Restart majestic to ' +
		'load the motor driver.';
	// ---- Autofocus -------------------------------------------------------
	//
	// The engine is majestic's, so the browser asks majestic: `GET /autofocus`
	// to trigger and `GET /autofocus/status` to watch. Both are served on this
	// same origin, which is the standing rule — a CGI carries only what the
	// daemon cannot answer, and this is the daemon's own business.
	//
	// The status path is fetched EXACTLY, with no query string of any kind.
	// The camera answers the status only for that precise path and treats
	// anything else beginning `/autofocus` as a request to RUN one — so
	// `/autofocus/status?t=1` is not a poll, and a cache buster appended here
	// would start a focus pass every time it fired.
	const AF_URL = '/autofocus';
	const AF_STATUS_URL = '/autofocus/status';
	const afSay = $('#mj-af-say');
	const afState = window.MajesticAfState ? window.MajesticAfState.create() : null;
	let afTimer = null, zoomTouched = false;

	// A result is news, not a standing condition: "Autofocus finished" that
	// never leaves is clutter over the picture within a minute of using the
	// pad. Outcomes clear themselves; only a `failed:` — which describes
	// something still true about the camera — stays until the next pass
	// replaces it.
	let sayTimer = null;
	function say(text, transient) {
		if (!afSay) return;
		if (sayTimer) { clearTimeout(sayTimer); sayTimer = null; }
		afSay.textContent = text || '';
		afSay.hidden = !text;
		if (text && transient) {
			sayTimer = setTimeout(() => {
				sayTimer = null;
				afSay.textContent = '';
				afSay.hidden = true;
			}, 4000);
		}
	}
	// majestic answers /autofocus and /ptz with a bodyless 200 when the sensor
	// driver did not come up, so the status code alone is not an answer. Every
	// caller here judges the body.
	function afText(url) {
		return apiFetch(url, { credentials: 'same-origin' })
			.then(r => (r.ok ? r.text() : Promise.reject(r.status)))
			.then(t => t.trim());
	}
	function afStop() {
		if (afTimer) { clearTimeout(afTimer); afTimer = null; }
	}
	function afTick(delay) {
		afStop();
		if (!afState) return;
		afTimer = setTimeout(() => {
			afTimer = null;
			afText(AF_STATUS_URL).then(s => {
				const r = afState.step(s, Date.now());
				if (r.say !== null && r.say !== undefined) say(r.say, r.transient);
				if (r.poll) afTick(1000);
			}, () => {
				// A failed poll is not a verdict about the pass. Keep watching
				// on a longer beat; the budget inside the reducer ends it.
				if (afState.armed()) afTick(2000);
			});
		}, delay);
	}
	function triggerAf() {
		if (!afState) return;
		afText(AF_URL).then(reply => {
			// No status read here on purpose. The baseline has to be what stood
			// BEFORE this pass — read after the trigger it would be this pass's
			// own `running`, i.e. the generation comparing itself against
			// itself. `observe()` keeps the last idle sighting, and passing
			// undefined keeps it.
			const r = afState.trigger(reply, undefined, Date.now());
			say(r.say, r.transient);
			if (r.withdraw) {
				const b = mount.querySelector('[data-act="af"]');
				if (b) b.hidden = true;
			}
			if (r.poll) afTick(200);
		}, () => say('The camera did not answer.'));
	}
	// "Best sharpness since you started focusing" is only meaningful within one
	// scene at one zoom, so the stats panel's high-water mark is cleared
	// whenever either moves. Guarded: the panel is a separate module and may
	// not be loaded at all.
	function focusReset() {
		const st = window.MajesticStats;
		if (st && typeof st.focusReset === 'function') st.focusReset();
		// Focus by ear measures against the same best, and preview-focus.js
		// loads after this file: an event rather than a lookup, so the two
		// cannot disagree about when a scene changed.
		if (typeof CustomEvent === 'function')
			window.dispatchEvent(new CustomEvent('mj-focus-reset'));
	}
	function afManual(verb) {
		if (!afState) return;
		afState.manual(verb, Date.now());
		if (!afState.armed()) { afStop(); say(''); }
	}
	// One status read at mount, doing two jobs.
	//
	// The reply is the sticky residue the reducer has to recognise in order to
	// ignore it — without it the first press would take whatever was standing
	// (a `preempted` from days ago) as its own generation's starting point.
	//
	// And whether there IS a reply is the capability answer. majestic 404s
	// /autofocus and /ptz outright when ptz.enabled is off, so a
	// definite 404 withdraws the control and the focus caption stays plain. An
	// answer promotes the caption to "Manual focus", because now there is
	// something automatic to contrast it with. Anything else — a timeout, a
	// proxy, a camera mid-restart — changes nothing: could not ask is not an
	// answer about the hardware, and this is exactly the camera where the
	// operator has just turned the setting on and is waiting to see it.
	if (afState && afSay) {
		apiFetch(AF_STATUS_URL, { credentials: 'same-origin' }).then((r) => {
			if (r.status === 404) {
				const cap = $('#mj-af-cap');
				const btn = mount.querySelector('[data-act="af"]');
				if (cap) cap.hidden = true;
				if (btn) btn.hidden = true;
				return;
			}
			if (!r.ok) return;
			const fc = $('#mj-focus-cap');
			if (fc) fc.textContent = 'Manual focus';
			return r.text().then((s) => afState.observe(s.trim()));
		}, () => {});
	}

	// A tap is a nudge, a hold is a sweep — the same split Axis's optics API
	// makes with ±smallStep and ±bigStep, and the reason manual focus on a
	// 500 ms step is unusable for anything delicate. The COARSE step is the
	// operator's own ptz.pulse: send no duration and the camera uses
	// it, so anyone who tuned that keeps exactly what they tuned. The FINE step
	// is a fifth of it, floored at the key's own minimum. No new setting, and
	// nothing in localStorage — the camera already stores this, and a step that
	// lived in one browser would not be the step the next operator got.
	let fineMs = 100;
	if (typeof mjConfig === 'function') {
		mjConfig().then((c) => {
			const n = parseInt(c && c.ptz && c.ptz.pulse, 10);
			if (n >= 50) fineMs = Math.max(50, Math.round(n / 5));
		}, () => {});
	}

	// What one press of this button means, from its own dataset.
	function axisFor(action) {
		if (action === 'left' || action === 'right') return 'pan';
		if (action === 'up' || action === 'down') return 'tilt';
		if (action === 'wide' || action === 'tele') return 'zoom';
		if (action === 'near' || action === 'far') return 'focus';
		if (action === 'open' || action === 'close') return 'iris';
		return 'all';
	}
	function fire(btn, ms) {
		if (btn.dataset.act) {
			const act = btn.dataset.act;
			if (act === 'af') { watchAf(); triggerAf(); focusReset(); return; }
			if (act === 'stop' || act === 'near' || act === 'far') {
				afWatchUntil = 0;
				afSeenRunning = false;
				if (afOverlay) afOverlay.hidden = true;
			}
			move(act, ms, act === 'stop');
			if (act === 'wide' || act === 'tele') {
				zoomTouched = true;
				focusReset();
				afManual(act);
			}
			else if (act === 'near' || act === 'far') afManual(act);
			return;
		}
		const d = DIRS[btn.dataset.dir];
		if (!d) return;
		if ((d[0] || d[1]) && !steerable()) return;
		const h = PO ? PO.vec(d[0], d[1], turn) : { x: d[0], y: d[1] };
		req('h=' + h.x * STEP + '&v=' + h.y * STEP);
	}
	function startHold(btn, owner) {
		clearHold();
		holdBtn = btn;
		holdOwner = owner;
		holdStart = Date.now();
		const act = btn.dataset.act;
		if (act === 'open') updateIrisLabel('Open…');
		else if (act === 'close') updateIrisLabel('Close…');
		else if (act === 'near') updateFocusLabel(lastFv, false, 'Near…');
		else if (act === 'far') updateFocusLabel(lastFv, false, 'Far…');
		else if (act === 'left') trackPanTilt('left', 'Pan Left…');
		else if (act === 'right') trackPanTilt('right', 'Pan Right…');
		else if (act === 'up') trackPanTilt('up', 'Tilt Up…');
		else if (act === 'down') trackPanTilt('down', 'Tilt Down…');
		if (act === 'wide' || act === 'tele') {
			fire(btn, HOLD_MS);
			holdTimer = setInterval(() => fire(btn, HOLD_MS), TICK_MS);
			return;
		}
		const fine = (act && act !== 'stop') ? fineMs : 0;
		fire(btn, fine);
		holdKick = setTimeout(() => {
			holdKick = null;
			fire(btn);
			holdTimer = setInterval(() => fire(btn), TICK_MS);
		}, fine || TICK_MS);
	}
	function clearHold() {
		if (holdTimer) { clearInterval(holdTimer); holdTimer = null; }
		if (holdKick) { clearTimeout(holdKick); holdKick = null; }
		holdBtn = null;
		holdOwner = null;
	}
	function stopHold(owner) {
		if (owner != null && owner !== holdOwner) return;
		const btn = holdBtn;
		const heldMs = Date.now() - holdStart;
		clearHold();
		const isZoom = btn && (btn.dataset.act === 'wide' || btn.dataset.act === 'tele');
		let stopped;
		if (btn && btn.dataset.act && (isZoom || heldMs >= fineMs)) stopped = move('stop', 0, true);
		if (btn && btn.dataset.act) {
			const act = btn.dataset.act;
			const axis = axisFor(act);
			if (axis === 'zoom' || axis === 'pan' || axis === 'tilt') {
				if (shouldWatchAfAfter(axis)) watchAf();
				if (axis === 'zoom') {
					setTimeout(fetchZoom, 300);
					setTimeout(fetchZoom, 800);
				}
			} else if (axis === 'focus') {
				flushTrackPos();
				setTimeout(pollAf, 300);
				setTimeout(pollAf, 800);
			} else if (axis === 'iris') {
				if (act === 'open') irisJog++;
				else if (act === 'close') irisJog--;
				updateIrisLabel();
			}
			updateXyLabel();
		}
		if (btn && zoomTouched &&
			(btn.dataset.act === 'wide' || btn.dataset.act === 'tele')) {
			zoomTouched = false;
			if (afState && afSay) {
				afState.zoomReleased(undefined, Date.now());
				afTick(1200);
			}
		}
		if (afState) { afState.release(); }
		return stopped;
	}

	// The centre is a single press on both pads: the stepped backends call it
	// home/park (board-defined), Pelco calls it stop. AF is single-press for
	// the opposite reason: a pass takes seconds, and a held button would
	// queue a fresh pass the moment each one finished — "one shot" must
	// mean one, however long the finger stays down.
	const isSingle = btn => btn.dataset.dir === 'cc' ||
		btn.dataset.act === 'stop' || btn.dataset.act === 'af';

	mount.addEventListener('pointerdown', e => e.stopPropagation());
	mount.addEventListener('pointerup', e => e.stopPropagation());
	mount.addEventListener('click', e => e.stopPropagation());
	mount.addEventListener('dblclick', e => e.stopPropagation());
	mount.addEventListener('selectstart', e => e.preventDefault());
	mount.addEventListener('contextmenu', e => { e.stopPropagation(); e.preventDefault(); });

	// The fold and the gear are the mount's own, not moves.
	if (pad) {
		const spdRow = document.createElement('div');
		spdRow.className = 'mj-ptz-spd';
		spdRow.style.cssText = 'width:100%;align-self:stretch;display:flex;align-items:center;justify-content:space-between;gap:2px;padding:2px 2px 3px;margin-bottom:2px;border-bottom:1px solid rgba(255,255,255,.08);';
		const mkSpdBtn = (txt, title, delta) => {
			const b = document.createElement('button');
			b.type = 'button';
			b.className = 'mj-ptz-btn mj-ptz-spd';
			b.style.cssText = 'width:1.75rem;height:1.45rem;font-size:.8rem;font-weight:700;line-height:1;';
			b.textContent = txt;
			b.title = title;
			b.setAttribute('aria-label', title);
			b.addEventListener('pointerdown', e => e.stopPropagation());
			b.addEventListener('click', e => {
				e.stopPropagation();
				baseSpeedPct = Math.max(20, Math.min(100, baseSpeedPct + delta));
				try { localStorage.setItem('openipc.ptz.speedPct', String(baseSpeedPct)); } catch (err) {}
				refreshSpeedLabel();
			});
			return b;
		};
		spdLabelEl = document.createElement('button');
		spdLabelEl.type = 'button';
		spdLabelEl.className = 'mj-ptz-btn mj-ptz-spd';
		spdLabelEl.style.cssText = 'flex:1;height:1.45rem;font-size:.66rem;font-weight:600;padding:0 2px;';
		spdLabelEl.addEventListener('pointerdown', e => e.stopPropagation());
		spdLabelEl.addEventListener('click', e => {
			e.stopPropagation();
			zoomScaleOn = !zoomScaleOn;
			try { localStorage.setItem('openipc.ptz.zoomScale', zoomScaleOn ? '1' : '0'); } catch (err) {}
			refreshSpeedLabel();
		});
		spdMinusBtn = mkSpdBtn('−', 'Decrease PTZ speed', -20);
		spdPlusBtn = mkSpdBtn('+', 'Increase PTZ speed', 20);
		spdRow.appendChild(spdMinusBtn);
		spdRow.appendChild(spdLabelEl);
		spdRow.appendChild(spdPlusBtn);
		mount.insertBefore(spdRow, pad);
		refreshSpeedLabel();
	}

	mount.querySelectorAll('button:not(.mj-ptz-fold):not(.mj-ptz-gear):not(.mj-ptz-grip):not(.mj-ptz-spd):not([data-preset])').forEach(btn => {
		if (isSingle(btn)) {
			// Stop first kills any hold still ticking (a keyboard hold can be
			// live while the mouse presses Stop), then fires — and for Pelco
			// the request itself is the un-droppable kind.
			btn.addEventListener('click', (e) => {
				e.stopPropagation();
				e.preventDefault();
				if (btn.dataset.act === 'stop' || btn.dataset.dir === 'cc') {
					panJog = 0;
					tiltJog = 0;
					updateXyLabel();
				}
				stopHold(null);
				fire(btn);
			});
			return;
		}
		// The stick's arrows are the stick's: a finger on one is a thumb on
		// the stick (below), and only the keyboard presses them as buttons.
		if (!(stick && pad.contains(btn))) {
			btn.addEventListener('touchstart', e => { if (e.cancelable) e.preventDefault(); }, { passive: false });
			btn.addEventListener('pointerdown', e => {
				e.stopPropagation();
				e.preventDefault();
				try { btn.setPointerCapture(e.pointerId); } catch (err) {}
				startHold(btn, 'p' + e.pointerId);
			});
			btn.addEventListener('pointerup', e => { e.stopPropagation(); stopHold('p' + e.pointerId); });
			btn.addEventListener('pointercancel', e => { e.stopPropagation(); stopHold('p' + e.pointerId); });
		}
		btn.addEventListener('click', e => {
			if (e.detail !== 0) return;
			startHold(btn, 'kb');
			stopHold('kb');
		});
	});

	if (stage && pad) {
		// Arrows resolve to whatever button the pad actually has for that
		// direction, so the same keys drive both protocols. No pad — a
		// zoom/focus-only camera — means the arrows have nothing to say.
		const KEYS = {
			ArrowUp: '[data-dir="uc"],[data-act="up"]',
			ArrowDown: '[data-dir="dc"],[data-act="down"]',
			ArrowLeft: '[data-dir="lc"],[data-act="left"]',
			ArrowRight: '[data-dir="rc"],[data-act="right"]',
		};
		stage.addEventListener('keydown', e => {
			// Only when the stage ITSELF is focused — focus on any control in
			// the bar means the arrows are that control's. Shift is not ours
			// either: on a camera with a pad the plain arrows steer and shift
			// asks preview-zoom.js for the picture instead, so the keyboard
			// keeps both without either taking the other's keys.
			if (e.target !== stage || e.shiftKey || !KEYS[e.key]) return;
			e.preventDefault();
			if (e.repeat) return;
			const btn = pad.querySelector(KEYS[e.key]);
			if (btn) startHold(btn, 'k' + e.key);
		});
		stage.addEventListener('keyup', e => {
			if (KEYS[e.key]) stopHold('k' + e.key);
		});
	}
	// ---- the stick -------------------------------------------------------
	//
	// On the Pelco pad a finger anywhere on the arrows is a thumb on a stick:
	// the head turns towards it for as long as it is down and follows it as it
	// slides, so steering round means sliding, not lifting the finger to press
	// another arrow. Near the centre is slow and the rim fast, where the motor
	// keeps a speed (ptz-stick.js); back on the centre it stands still. The
	// diagonals go where the camera lists them, and the corners of the plus are
	// part of the stick too. A quick tap on an arrow is still a nudge: the
	// first move of a press is the fine pulse, as a held arrow's is.
	if (stick) {
		// Until the camera has said, four directions at the pad's speed; a
		// press asks again if it has not.
		let diag = false, speeds = false, known = false;
		const learn = () => {
			if (known) return;
			caps().then((t) => {
				diag = PK.diagonals(t);
				speeds = !!(PS && PS.offered(t));
				known = true;
			}, () => {});
		};
		learn();
		// The arrows by direction, read each time: lay() can move them.
		const arrowsNow = () => {
			const a = {};
			pad.querySelectorAll('[data-act]').forEach((b) => { a[b.dataset.act] = b; });
			return a;
		};
		let s = null;
		// The arrows a verb is made of, lit while the head turns that way.
		const light = (verb) => {
			const arrows = arrowsNow();
			for (const k in arrows) arrows[k].classList.toggle('mj-ptz-on', !!verb && verb.indexOf(k) >= 0);
		};
		const send = (ms) => {
			if (!s || !s.verb) return;
			if (!ms) s.long = true;
			trackPanTilt(s.verb, null, ms ? ms / 500 : 0.5);
			move(s.verb, ms, false, s.pct);
		};
		const steer = (e) => {
			const dx = e.clientX - s.cx, dy = e.clientY - s.cy;
			const d = Math.hypot(dx, dy), k = d > s.r ? s.r / d : 1;
			knob.style.transform = `translate(${dx * k}px, ${dy * k}px)`;
			const ax = screenAxes();
			const a = PK.aim(dx, dy, { radius: s.r, dead: s.r * 0.22, diagonals: diag, prev: s.verb, pan: ax.across, tilt: ax.down });
			const verb = a ? a.verb : null;
			const pct = a && speeds ? PK.pct(a.frac) : null;
			if (verb === s.verb && pct === s.pct) return;
			const was = s.verb;
			s.verb = verb;
			s.pct = pct;
			light(verb);
			if (!verb) {
				// Back on the centre: still, and ready to go again -- the fine
				// pulse included, which would otherwise run out its time.
				if (was) {
					move('stop', 0, true);
					s.long = true;   // a release from here is not a tap
				}
				return;
			}
			if (s.first) { send(); return; }
			s.first = Date.now();
			send(fineMs);
			s.kick = setTimeout(() => {
				if (!s) return;
				s.kick = null;
				send();
				s.timer = setInterval(() => send(), TICK_MS);
			}, fineMs);
		};
		const letGo = (e) => {
			if (!s || (e && e.pointerId !== s.id)) return;
			clearTimeout(s.kick);
			clearInterval(s.timer);
			// A tap shorter than the fine pulse is a nudge, and the pulse ends
			// it; anything longer was a sweep and is told to stop.
			if (s.verb && (s.long || Date.now() - s.first >= fineMs)) move('stop', 0, true);
			s = null;
			knob.style.transform = '';
			pad.classList.remove('mj-ptz-sticking');
			if (stage) stage.classList.remove('mj-steering');
			light(null);
			updateXyLabel();
		};
		// The settings, the fold and the handle are buttons on the pad, not
		// part of the stick.
		const own = (t) => !!(t && t.closest && t.closest('.mj-ptz-gear, .mj-ptz-fold, .mj-ptz-grip, .mj-ptz-spd'));
		pad.addEventListener('touchstart', (e) => { if (!own(e.target) && e.cancelable) e.preventDefault(); }, { passive: false });
		pad.addEventListener('pointerdown', (e) => {
			if (own(e.target) || (e.pointerType === 'mouse' && e.button !== 0)) return;
			e.preventDefault();
			letGo();
			stopHold(null);
			learn();
			try { pad.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
			// The rim is where the arrows are: measured, since the pad's size
			// is the stylesheet's and changes with the screen.
			const kb = knob.getBoundingClientRect();
			const cx = kb.left + kb.width / 2, cy = kb.top + kb.height / 2;
			const arrows = arrowsNow();
			const ref = arrows.right || arrows.up;
			const rb = ref ? ref.getBoundingClientRect() : null;
			const r = rb ? Math.max(24, Math.hypot(rb.left + rb.width / 2 - cx, rb.top + rb.height / 2 - cy)) : 44;
			s = { id: e.pointerId, cx: cx, cy: cy, r: r, verb: null, pct: null, first: 0, long: false, kick: null, timer: null };
			pad.classList.add('mj-ptz-sticking');
			if (stage) stage.classList.add('mj-steering');
			steer(e);
		});
		pad.addEventListener('pointermove', (e) => { if (s && e.pointerId === s.id) steer(e); });
		pad.addEventListener('pointerup', letGo);
		pad.addEventListener('pointercancel', letGo);
		window.addEventListener('blur', () => letGo());
		document.addEventListener('visibilitychange', () => { if (document.hidden) letGo(); });
	}

	// ---- centre on a point -------------------------------------------------
	//
	// Double-tap (or double-click) a point of the picture and the head turns
	// to put it in the middle (ptz-centre.js): one counted move per axis, so
	// nothing to hold and nothing to stop, however slow the link. A ring at
	// the point glides to the middle of the picture over about the time the
	// head takes, so what was asked is on screen before the picture catches
	// up. Only where the camera says how many steps make a frame; there the
	// double-click is this, and Fit/Fill stays in the bar.
	const PC = window.MajesticPtzCentre;
	if (stage && PC && pad && pad.querySelector('[data-act]')) {
		// Neither is assumed: until the camera has said how many steps make a
		// frame and how its picture is turned, a double-tap does nothing (and
		// asks again). A picture taken for upright that is mirrored would send
		// the head away from the point.
		// A line in the toast stack. Not `say`: that is the autofocus line's,
		// and a block-level function of the same name would replace it.
		const tell = (text, ms) => {
			const box = $('#mj-toasts');
			if (!box) return;
			const p = document.createElement('p');
			p.className = 'mj-adapt-toast small';
			p.setAttribute('role', 'status');
			p.textContent = text;
			p.addEventListener('click', () => p.remove());
			box.appendChild(p);
			setTimeout(() => p.remove(), ms || 6000);
		};
		// Said once per browser, when it first becomes possible: a gesture
		// nobody is told about is one nobody finds.
		const HINT_KEY = 'mj-ptz-steer-hint';
		const hint = () => {
			let seen = false;
			try { seen = localStorage.getItem(HINT_KEY) === '1'; } catch (e) { /* show it */ }
			if (seen) return;
			try { localStorage.setItem(HINT_KEY, '1'); } catch (e) { /* once a page then */ }
			tell('Drag the picture to turn the camera; double-tap to centre a spot.', 8000);
		};
		let frame = null;
		const ready = () => !!(frame && turn);
		// A read that failed is asked again, a little later each time, and at
		// the next touch of the picture: a camera that did not answer at load
		// is not one without the gestures for the life of the page.
		const AGAIN_MS = [2000, 5000, 15000, 30000, 60000];
		let again = 0, againTimer = null;
		const retry = () => {
			if (againTimer || again >= AGAIN_MS.length) return;
			againTimer = setTimeout(() => {
				againTimer = null;
				again++;
				if (!frame) learnFrame();
				if (!turn) learnTurnHere();
			}, AGAIN_MS[again]);
		};
		// The frame is read fresh, never from the page's copy of the line (caps()):
		// on a zoom lens it is the frame at the zoom the lens is at, narrower
		// zoomed in, and gone while the lens has not said where it is. A gesture
		// reads it when it is let go and moves by what that read says (fresh());
		// `frame` is only what the last read said, which decides whether the
		// gestures are offered at all. A read answered after a newer one changes
		// nothing, and a failed one leaves no frame to steer by.
		let frameSeq = 0;
		const learnFrame = () => {
			const seq = ++frameSeq;
			const p = apiFetch('/ptz', { credentials: 'same-origin', cache: 'no-store' })
				.then((r) => (r.ok ? r.text() : Promise.reject(r.status)))
				.then((t) => {
					const f = PC.frame(t);
					if (seq === frameSeq) {
						const was = ready();
						frame = f;
						if (!was && ready()) arrive();
					}
					return f;
				}, (err) => {
					if (seq === frameSeq) frame = null;
					retry();
					throw err;
				});
			p.catch(() => {});
			return p;
		};
		const learnTurnHere = () => learnTurn().then(() => { if (ready()) arrive(); }, retry);
		learnFrame();
		learnTurnHere();
		stage.addEventListener('pointerdown', () => {
			if (ready()) return;
			if (!frame) learnFrame();
			if (!turn) learnTurnHere();
		}, true);
		// A picture standing still is not the live one: the uncompressed still
		// over it, or the snapshot under tap-to-play. Neither a drag nor a
		// double-tap turns the head for a picture that would not show the turn.
		const visible = (sel) => { const e = $(sel); return !!(e && !e.hidden); };
		const paused = () => stage.classList.contains('mj-stilled') || visible('#mj-snapshot') || visible('#mj-tap-play');
		const hasPan = headPan, hasTilt = headTilt;
		// One counted move per axis, both at once: the head runs a pan count
		// and a tilt count together. Rejects when either is refused -- or the
		// lens driver is absent, which answers 200 'unavailable'.
		const sendSteps = (moves) => calHolds() ? Promise.reject(new Error('calibrating')) : Promise.all(moves.map((mv) =>
			apiFetch('/ptz?move=' + mv.verb + '&steps=' + mv.steps, { method: 'POST', credentials: 'same-origin' })
				.then((res) => (res.ok ? res.text() : Promise.reject(res.status)))
				.then((t) => { if (t.trim() === 'unavailable') throw new Error('unavailable'); })
		));
		const OVER = '.mj-bar, .mj-ptz, #mj-stats, #mj-toasts, #mj-tap-play, .mj-more-sheet';
		const media = () => {
			for (const m of stage.querySelectorAll('.mj-stage-media')) {
				if (!m.hidden && m.getBoundingClientRect().width > 0) return m;
			}
			return null;
		};
		const ring = (x, y, cx, cy, ms) => {
			const st = stage.getBoundingClientRect();
			const el = document.createElement('div');
			el.className = 'mj-centre-ring';
			el.setAttribute('aria-hidden', 'true');
			el.style.left = (x - st.left) + 'px';
			el.style.top = (y - st.top) + 'px';
			stage.appendChild(el);
			const glide = Math.max(250, Math.min(ms, 4000));
			const still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
			el.style.transitionDuration = still ? '0ms' : glide + 'ms';
			requestAnimationFrame(() => requestAnimationFrame(() => {
				el.style.transform = `translate(${cx - x}px, ${cy - y}px)`;
				el.classList.add('mj-centre-going');
			}));
			let gone = false;
			const vanish = () => {
				if (gone) return;
				gone = true;
				el.style.transitionDuration = '0ms, 400ms';
				el.classList.add('mj-centre-done');
				setTimeout(() => el.remove(), 450);
			};
			setTimeout(vanish, (still ? 600 : glide) + 150);
			// The camera refused, or never answered: the ring says so where it
			// stands, rather than finishing a journey the head is not making.
			return {
				fail: () => {
					el.classList.add('mj-centre-failed');
					el.style.transitionDuration = '0ms';
					el.style.transform = getComputedStyle(el).transform;
					setTimeout(vanish, 500);
				},
			};
		};
		// Where the point is in the frame: the media element is the whole
		// frame as drawn, the letterbox, a Fill crop and a zoom included.
		//
		// The point goes to the middle of what is on screen -- the stage --
		// which in Fill or a zoom is not the middle of the frame: moved to the
		// frame's middle it could land off screen.
		const centreAt = (x, y) => {
			if (!frame) { learnFrame(); return false; }
			if (!turn) { learnTurnHere(); return false; }
			if (paused()) return false;
			// Not before the picture is laid out: until then the media box is
			// the stage's own, not a frame.
			const Z = window.MajesticZoom;
			if (!(Z && typeof Z.view === 'function' && Z.view())) return false;
			const m = media();
			if (!m) return false;
			const r = m.getBoundingClientRect();
			const nx = (x - r.left) / r.width, ny = (y - r.top) / r.height;
			if (!(nx >= 0 && nx <= 1 && ny >= 0 && ny <= 1)) return false;
			const st = stage.getBoundingClientRect();
			let vx = st.left + st.width / 2, vy = st.top + st.height / 2;
			// A middle off the frame (it cannot be, laid out, but) falls back to
			// the frame's own, as plan() does.
			if (!(vx >= r.left && vx <= r.right)) vx = r.left + r.width / 2;
			if (!(vy >= r.top && vy <= r.bottom)) vy = r.top + r.height / 2;
			const tx = (vx - r.left) / r.width, ty = (vy - r.top) / r.height;
			// By the frame the camera says now, read for this tap: the one read
			// before a zoom would turn the head too far or not far enough.
			learnFrame().then((f) => {
				if (!f) {
					tell('The camera cannot centre a spot at this zoom.');
					return;
				}
				const p = PC.plan(nx, ny, f, { turn: turn, pan: hasPan, tilt: hasTilt, tx: tx, ty: ty });
				if (!p.moves.length) return;
				stopHold(null);
				// The ring moves along the picture's axes the head is turning: on
				// its side, a pan moves it up or down.
				const side = turn.rotate === 90 || turn.rotate === 270;
				const across = side ? p.tilt : p.pan, down = side ? p.pan : p.tilt;
				const shown = ring(x, y, across ? vx : x, down ? vy : y, p.ms);
				// Both at once: the head runs a pan count and a tilt count
				// together. Either refused -- or the lens driver absent, which
				// answers 200 'unavailable' -- and the ring stops where it is.
				sendSteps(p.moves).catch(() => {
					shown.fail();
					tell('The camera did not turn. Try again.');
				});
			}, () => tell('The camera did not answer. Try again.'));
			return true;
		};

		// ---- drag the picture to steer ---------------------------------
		//
		// In Fit and Fill a drag on the picture is handed here (preview-zoom's
		// setSteer()). The picture slides under the finger at once, showing
		// where the head will end up; on release the head turns that far, one
		// counted move per axis, and the picture eases back as the live one
		// arrives where the slide left it. Nothing is held and nothing has to
		// be stopped, so a slow link costs only the wait. Like a map: the
		// content under the finger follows it.
		const SLIDE_MIN = 8;   // px: under it the press was a tap (the bar, a double-tap)
		const reduced = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
		let slideTimer = null;
		// The picture's offset, eased over `ms` (0: at once). The inline
		// transition is taken off once it is done: preview-zoom eases the
		// media's own position, and a transition left here would replace it.
		const slide = (dx, dy, ms) => {
			clearTimeout(slideTimer);
			for (const m of stage.querySelectorAll('.mj-stage-media')) {
				m.style.transition = ms ? 'transform ' + ms + 'ms cubic-bezier(0.4, 0, 0.2, 1)' : 'none';
				m.style.transform = dx || dy ? 'translate(' + dx + 'px, ' + dy + 'px)' : '';
			}
			if (!dx && !dy) {
				slideTimer = setTimeout(() => {
					for (const m of stage.querySelectorAll('.mj-stage-media')) m.style.transition = '';
				}, ms + 50);
			}
		};
		let held = null;
		// Which drag is the latest: an earlier one's ease back and its answer
		// leave a newer drag's picture alone.
		let steerGen = 0;
		const steerer = {
			wants: (e) => {
				if (e.target.closest && e.target.closest(OVER)) return false;
				const Z = window.MajesticZoom;
				return ready() && !paused() && !!media() && !!(Z && typeof Z.view === 'function' && Z.view());
			},
			start: (e) => {
				steerGen++;
				held = { x: e.clientX, y: e.clientY, lx: e.clientX, ly: e.clientY, dx: 0, dy: 0, on: false,
					r: media().getBoundingClientRect() };
			},
			move: (e) => {
				if (!held) return;
				held.lx = e.clientX;
				held.ly = e.clientY;
				const ax = screenAxes();
				let dx = ax.across ? e.clientX - held.x : 0, dy = ax.down ? e.clientY - held.y : 0;
				if (!held.on) {
					if (Math.hypot(e.clientX - held.x, e.clientY - held.y) <= SLIDE_MIN) return;
					held.on = true;
					stage.classList.add('mj-steering');
					stopHold(null);
				}
				// No further than one move can turn the head.
				// The frame's steps are the head's, measured upright: on its
				// side the picture's across takes the tilt's.
				const side = turn.rotate === 90 || turn.rotate === 270;
				const fw = side ? frame.h : frame.w, fh = side ? frame.w : frame.h;
				const mx = PC.MAX / fw * held.r.width, my = PC.MAX / fh * held.r.height;
				dx = Math.max(-mx, Math.min(mx, dx));
				dy = Math.max(-my, Math.min(my, dy));
				held.dx = dx;
				held.dy = dy;
				slide(dx, dy, 0);
			},
			end: (e, commit) => {
				const d = held;
				held = null;
				stage.classList.remove('mj-steering');
				if (!d || !d.on) return;
				if (!commit) { slide(0, 0, 200); return; }
				// The slide was held to the frame the gestures were offered with;
				// the move is by the one the camera says now, read for this drag.
				const g0 = steerGen;
				learnFrame().then((f) => {
					if (g0 !== steerGen || held) return;   // another drag took over
					const p = f ? PC.drag(d.dx / d.r.width, d.dy / d.r.height, f, {
						turn: turn, pan: hasPan, tilt: hasTilt,
					}) : null;
					if (!f) tell('The camera cannot turn by a drag at this zoom.');
					go(p);
				}, () => {
					if (g0 === steerGen && !held) slide(0, 0, 200);
					tell('The camera did not answer. Try again.');
				});
			},
			cancel: () => {
				const d = held;
				held = null;
				stage.classList.remove('mj-steering');
				if (d && d.on) slide(0, 0, 200);
				return d ? { x: d.lx, y: d.ly } : null;
			},
		};
		// A drag's move, once the frame for it is read.
		const go = (p) => {
			if (!p || !p.moves.length) { slide(0, 0, 200); return; }
			// Held where it was let go for a moment -- the move is on its
			// way -- then eased back over about the head's time.
			const glide = Math.max(250, Math.min(p.ms, 4000));
			const still = reduced();
			const g = steerGen;
			const mine = () => g === steerGen && !held;
			const back = setTimeout(() => { if (mine()) slide(0, 0, still ? 0 : glide); }, still ? glide : 150);
			sendSteps(p.moves).catch(() => {
				clearTimeout(back);
				if (mine()) slide(0, 0, 200);
				tell('The camera did not turn. Try again.');
			});
		};
		// Once the camera has said how far a frame is and how its picture is
		// turned: the hint, and the drag.
		//
		// preview-zoom.js loads after this file, and the camera's answers can
		// land while the browser is still fetching it: then the drag is handed
		// over once the document has loaded, not dropped.
		const register = () => {
			const Z = window.MajesticZoom;
			if (!Z || typeof Z.setSteer !== 'function') return false;
			Z.setSteer(steerer);
			return true;
		};
		const arrive = () => {
			hint();
			if (register()) return;
			if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', register, { once: true });
			else setTimeout(register, 0);
		};
		// The pointer's double-click, ahead of preview-zoom.js's Fit/Fill
		// toggle (capture on the stage runs first), and only when it centred.
		let lastTouch = 0;
		stage.addEventListener('dblclick', (e) => {
			if (Date.now() - lastTouch < 800) return;
			if (e.target.closest && e.target.closest(OVER)) return;
			if (centreAt(e.clientX, e.clientY)) {
				e.preventDefault();
				e.stopImmediatePropagation();
			}
		}, true);
		// A finger's double-tap: two short taps close together. The first has
		// already shown (or hidden) the bar and the second puts it back, so
		// the bar ends as it was. A second finger makes it a pinch, not a tap.
		let down = null, prev = null, fingers = 0;
		stage.addEventListener('pointerdown', (e) => {
			if (e.pointerType !== 'touch') return;
			lastTouch = Date.now();
			fingers++;
			down = fingers === 1 && !(e.target.closest && e.target.closest(OVER))
				? { id: e.pointerId, x: e.clientX, y: e.clientY, t: Date.now() } : null;
			if (fingers > 1) prev = null;
		});
		const up = (e) => {
			if (e.pointerType !== 'touch') return;
			fingers = Math.max(0, fingers - 1);
			const d = down;
			down = null;
			if (!d || e.pointerId !== d.id || e.type === 'pointercancel') return;
			const now = Date.now();
			// The same bound the drag starts at: past it the press was a steer,
			// and it is no half of a double-tap.
			if (now - d.t > 300 || Math.hypot(e.clientX - d.x, e.clientY - d.y) > SLIDE_MIN) { prev = null; return; }
			if (prev && now - prev.t < 400 && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) < 40) {
				prev = null;
				centreAt(e.clientX, e.clientY);
				return;
			}
			prev = { x: e.clientX, y: e.clientY, t: now };
		};
		stage.addEventListener('pointerup', up);
		stage.addEventListener('pointercancel', up);
	}

	// A hold must not outlive the page's attention: keyup and pointerup never
	// arrive in a window that lost focus mid-hold.
	window.addEventListener('blur', () => stopHold(null));
	document.addEventListener('visibilitychange', () => {
		if (document.hidden) stopHold(null);
	});
})();
