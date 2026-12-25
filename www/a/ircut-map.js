// The pin map: the camera's GPIO pads, drawn, clickable, one role each.
//
// It replaces four number fields that asked the owner of a freshly converted
// camera for facts about their board's wiring that nothing on the page could
// help them find. Four inputs can only take an answer; a map can also SHOW
// things — which pads already have an owner, which the scan is walking through
// right now, and which pad a role landed on.
//
// Pads are numbered exactly as majestic's config numbers them: plain running
// integers, the same 11 that goes into nightMode.irCutPin1. The kernel's
// bank_pin form (GPIO1_3) is not shown anywhere — it is a second numbering
// nobody can map to the one they must type into a config file or read off the
// wiki, and having two is worse than having the harder one.
//
// The pad COUNT is never assumed. j/gpio.cgi reports every bank the kernel
// registered, which is 9 banks on most HiSilicon V2/V3, 10 on EV300/DV200, 17
// on a 3516AV100, and pads numbered from 224 on Novatek. The grid grows a row
// per bank rather than laying out a fixed silhouette, which is also why it is a
// pad array and not a chip outline: a package drawing would have to re-pitch
// itself per SoC, and on a BGA its pin numbers would be a fiction anyway.
(function () {
	'use strict';

	const PAD_W = 28, PAD_H = 24, GAP_X = 4, GAP_Y = 4, LABEL_W = 44, INSET = 16;

	// Pure: where every pad sits, given the banks the kernel reported. Split out
	// because it is the part that has to be right on hardware nobody here has —
	// a 17-bank SoC, or one whose pads start at 224.
	function geometry(banks) {
		const rows = [];
		const pads = [];
		let row = 0;
		(banks || []).forEach((b) => {
			// A bank wider than 8 wraps rather than running off the card: the
			// kernel is free to register 16 or 32 in one chip and does on some
			// vendors.
			for (let i = 0; i < b.n; i++) {
				const c = i % 8;
				const r = row + Math.floor(i / 8);
				pads.push({
					pin: b.base + i,
					x: LABEL_W + INSET + c * (PAD_W + GAP_X),
					y: INSET + r * (PAD_H + GAP_Y),
				});
			}
			const used = Math.ceil(b.n / 8);
			for (let k = 0; k < used; k++)
				rows.push({ y: INSET + (row + k) * (PAD_H + GAP_Y), label: String(b.base + k * 8) });
			row += used;
		});
		const bodyW = INSET * 2 + 8 * PAD_W + 7 * GAP_X;
		const bodyH = INSET + row * (PAD_H + GAP_Y) - GAP_Y + INSET + 14;
		return {
			pads: pads, rows: rows,
			bodyX: LABEL_W, bodyW: bodyW, bodyH: bodyH,
			w: LABEL_W + bodyW, h: bodyH,
		};
	}

	// The five things a pad can be. The first four colours are the dashboard's
	// validated series set, so a pad and its row in the list always agree; the
	// white light's is a fifth hue checked the same way (contrast on both card
	// surfaces, and separation from the four under deuteranopia).
	const ROLES = [
		// Which coil is which is majestic's to say, not ours, and it is the
		// opposite of what reads naturally from the key names. With BOTH coils
		// assigned — the pair these two labels are about — switching a camera
		// to night raises irCutPin1 and lowers irCutPin2, and night is the
		// filter swung OUT of the light path. So irCutPin1 is the OPENING coil
		// and irCutPin2 the closing one.
		//
		// Said of the PAIR deliberately. One assigned coil is a different mode:
		// the camera then holds that single pad at a level, and the polarity
		// chip beside it chooses which level means night — so on such a board
		// night can hold irCutPin1 LOW. A blanket "night raises irCutPin1"
		// would be false on exactly the cameras this map has to describe.
		//
		// Measured, not read, on the 85H50AI these were written against, whose
		// config is irCutPin1=11 / irCutPin2=10: driving pad 11 high against 10
		// turns a daylight picture magenta, and driving pad 10 high against 11
		// gives the colour back. Anyone can repeat that on their own camera,
		// which is the point of writing it down this way round.
		//
		// They were the wrong way round here for a release. Nothing broke,
		// because the labels only name what the fields already do -- but every
		// sentence that names a coil inherited the error, and single-pin mode
		// (pin1 set, pin2 unset) was described as putting the pad on the
		// closing coil when it is the opening one (#273). ircut-scan.js has
		// always mapped its measured pads the right way; if these two ever
		// disagree with `irCutPin2: closeHigh` there, that file is right.
		//
		// `polarity` is what the pad does in its ACTIVE state, in the two words
		// a chip on the role row shows: pressing it flips the invert the words
		// name. `single` marks a chip that only exists while ONE coil drives the
		// filter — with both wired there is nothing to invert, which is the
		// daemon's own rule and what its hint spends 375 characters explaining.
		{ key: 'irCutPin1', label: 'IR-cut filter, opening coil', hint: 'swings the filter out of the way at night', color: '#4c60d8',
			polarity: { invert: 'irCutSingleInvert', on: 'night = HIGH', off: 'night = LOW', single: true } },
		{ key: 'irCutPin2', label: 'IR-cut filter, closing coil', hint: 'pulls the filter back in for daylight', color: '#0d9488' },
		// Not "Infrared lamp": majestic drives this pad for NIGHT and does not
		// care what is on the end of it, and plenty of boards carry a white
		// LED ring instead of an IR one. Naming the pad after one of the two
		// tells the owner of the other that this row is not theirs (#273).
		{ key: 'backlightPin', label: 'Night illuminator', hint: 'the light, infrared or white', color: '#c96a2e',
			polarity: { invert: 'backlightInvert', on: 'lamp on = HIGH', off: 'lamp on = LOW' } },
		{ key: 'lightSensorPin', label: 'Daylight sensor', hint: 'photocell that says when it is dark', color: '#8a5cd8',
			polarity: { invert: 'lightSensorInvert', on: 'dark = HIGH', off: 'dark = LOW' } },
		// A second lamp beside the night illuminator, switched on and off
		// (nightMode.whiteLightPin): what lights a colour night, or what
		// whiteLight turns on for movement, a sighting or by hand. A white lamp
		// on a PWM channel is configured as a channel and is not a pad here.
		{ key: 'whiteLightPin', label: 'White light', hint: 'a white lamp beside the night illuminator', color: '#c2417a',
			polarity: { invert: 'whiteLightInvert', on: 'lamp on = HIGH', off: 'lamp on = LOW' } },
	];

	// The same list for a camera whose lenses can have a filter each. `lenses`
	// is their numbers. The coils become one pair for every lens and one pair a
	// lens, keyed as the configuration spells them; `lens` is whose pair it is
	// (0: every lens's) and `way` which coil. A pair has one colour, because a
	// lens's filter is one thing in the list beside the map.
	const LENS_COLORS = ['#0d9488', '#8f7a12', '#5f7d95', '#a3483f'];
	function rolesFor(lenses) {
		if (!lenses || !lenses.length) return ROLES;
		const pair = (n, color) => ROLES.slice(0, 2).map((r, i) => {
			const sec = n ? 'lens' + n + '.' : '';
			return {
				key: sec + r.key, lens: n, way: i ? 'closes' : 'opens', color: color,
				label: (n ? 'Lens ' + n + ' filter' : 'Filter of every lens') +
					(i ? ', closing coil' : ', opening coil'),
				hint: r.hint,
				polarity: r.polarity && Object.assign({}, r.polarity,
					{ invert: sec + r.polarity.invert }),
			};
		});
		return lenses.reduce((out, n, i) =>
			out.concat(pair(n, LENS_COLORS[i % LENS_COLORS.length])),
			pair(0, ROLES[0].color)).concat(ROLES.slice(2));
	}

	// Whether one pad may hold both roles: the same coil of two lenses. Two
	// filters on one pair, or on three wires with one in common, name the pad
	// once a lens. Everything else is one role a pad.
	function shares(a, b) {
		return !!(a && b && a.lens && b.lens && a.lens !== b.lens && a.way === b.way);
	}

	function el(tag, cls) {
		const e = document.createElement(tag);
		if (cls) e.className = cls;
		return e;
	}

	// `opts`: {info} from j/gpio.cgi, {assign} map of role -> pin, and
	// onChange(assign). The map owns no config: it reports, the page saves.
	function mount(host, opts) {
		opts = opts || {};
		let info = opts.info || { banks: [] };
		const geo = geometry(info.banks);
		let assign = Object.assign({}, opts.assign || {});
		const roles = rolesFor(opts.lenses);
		const byKey = {};
		roles.forEach((r) => { byKey[r.key] = r; });
		let sel = null;
		let sweeping = null; /* {a, b} while a pair is being driven */

		// Pads with an owner that is not one of our roles.
		//
		// Two different claims, and only one of them is real ownership.
		// /sys/kernel/debug/gpio names who holds each line: a DRIVER holds
		// hardware somebody wired on purpose — a reset, a regulator enable —
		// and that pad is untouchable. "sysfs" is only an export, which on
		// OpenIPC is majestic's, and majestic never releases a pad when its
		// nightMode key is deleted; treating that as ownership would lock a
		// camera out of the pad a rescan needs most.
		//
		// The roles here are the ones majestic and U-Boot assign OUTSIDE this
		// section. The Day / Night roles are excluded because they are
		// drawn as roles, in their own colours; these have no row of their own
		// on this page, so without a word here their pads would read as free
		// to anyone picking one.
		const FOREIGN = {
			ptz: 'used by the PTZ driver',
			speaker: 'used by the speaker',
			button: 'used by the doorbell button',
		};
		const owned = {};
		(info.assigned || []).forEach((a) => {
			if (FOREIGN[a.role]) owned[a.pin] = FOREIGN[a.role];
			// A lens this map has no role for: without this its pads read free.
			if (a.lens && !byKey['lens' + a.lens + '.irCutPin1'] &&
					!info.assigned.some((x) => x.pin === a.pin && !x.lens))
				owned[a.pin] = 'used by the IR-cut filter of lens ' + a.lens;
			// A DIMMABLE lamp is configured as a PWM channel, and the pad that
			// channel takes over is the SoC's, named in no field on this page.
			// It is exactly as unpickable as the PTZ driver's pad: nothing here
			// can move it, and a coil assigned to it would fight the lamp for
			// the mux.
			//
			// Told by the caller, not worked out from the assignment. The first
			// try owned the pad only where it DIFFERED from backlightPin — an
			// equality standing in for "the field is authoritative", which it
			// is not: with a channel selected the camera ignores that field
			// whatever it holds, so a stale pin that happened to equal the PWM
			// pad handed the lamp's own pad back to the picker. The lamp being
			// on a channel is a fact about the configuration, and the page that
			// reads the configuration is the one that should say so.
			if (a.role === 'backlightPin' && opts.pwmLamp) {
				owned[a.pin] = 'used by the night illuminator';
			}
		});
		(info.held || []).forEach((h) => {
			if (h.owner && h.owner !== 'sysfs') owned[h.pin] = 'held by ' + h.owner;
		});
		// The camera saying it could not find out is not the camera saying
		// nothing is spoken for. Without debugfs it cannot name a line's owner,
		// and without the boot loader's environment it cannot see the PTZ pads
		// at all — so an empty list from either source would draw every pad on
		// the chip as free to pick. The camera refuses to drive a pair in that
		// state; the map has to stop offering it, and say why rather than
		// leaving the refusal to arrive as a failure after the press.
		const blind = [];
		if (info.ownersUnknown) blind.push('which pads the kernel already holds');
		if (info.ptzUnknown) blind.push('which pads the PTZ driver is on');
		// Picking a pad by hand is still allowed — that writes a number into a
		// field and moves nothing. It is the SWEEP that drives, and the page
		// disables it separately. What changes here is only the word: a pad
		// nobody could check is not a pad known to be free.
		const freeWord = blind.length ? 'not checked — see the note below' : 'free';

		const wrap = el('div', 'mj-pinmap');
		const chip = el('div', 'mj-pinmap-chip');
		chip.style.width = geo.w + 'px';
		chip.style.height = geo.h + 'px';

		const body = el('div', 'mj-pinmap-body');
		body.style.left = geo.bodyX + 'px';
		body.style.width = geo.bodyW + 'px';
		body.style.height = geo.bodyH + 'px';
		const cap = el('span', 'mj-pinmap-cap');
		cap.textContent = opts.soc || '';
		body.appendChild(cap);
		chip.appendChild(body);

		geo.rows.forEach((r) => {
			const l = el('span', 'mj-pinmap-row');
			l.style.top = r.y + 'px';
			l.textContent = r.label;
			chip.appendChild(l);
		});

		const padEls = {};
		geo.pads.forEach((p) => {
			const b = el('button', 'mj-pin');
			b.type = 'button';
			b.style.left = p.x + 'px';
			b.style.top = p.y + 'px';
			b.textContent = String(p.pin);
			b.dataset.pin = String(p.pin);
			b.addEventListener('click', () => {
				if (b.disabled) return;
				sel = (sel === p.pin) ? null : p.pin;
				paint();
			});
			padEls[p.pin] = b;
			chip.appendChild(b);
		});

		const pop = el('div', 'mj-pinmap-pop');
		pop.hidden = true;
		chip.appendChild(pop);
		wrap.appendChild(chip);

		function rolesOf(pin) {
			return roles.map((r) => r.key).filter((k) => assign[k] === pin);
		}

		function setRole(pin, key) {
			if (key === null) {
				rolesOf(pin).forEach((k) => { delete assign[k]; });
			} else {
				// One pad per role and one role per pad (but for shares()):
				// assigning a role that already lives somewhere MOVES it rather
				// than duplicating it.
				delete assign[key];
				rolesOf(pin).forEach((k) => {
					if (!shares(byKey[k], byKey[key])) delete assign[k];
				});
				assign[key] = pin;
			}
			sel = null;
			paint();
			if (opts.onChange) opts.onChange(Object.assign({}, assign));
		}

		function close() { sel = null; paint(); }

		function buildPop(pin) {
			pop.innerHTML = '';
			const head = el('div', 'mj-pinmap-pop-head');
			const n = el('b');
			n.textContent = 'Pin ' + pin;
			head.appendChild(n);
			const note = el('span');
			note.textContent = owned[pin] || freeWord;
			head.appendChild(note);
			// Somewhere to press. Clicking the pad again closes it too and
			// Escape works, but neither is discoverable, and a panel with no
			// visible way out reads as stuck.
			const x = el('button', 'mj-pinmap-x');
			x.type = 'button';
			x.setAttribute('aria-label', 'Close');
			x.innerHTML = '&times;';
			x.addEventListener('click', close);
			head.appendChild(x);
			pop.appendChild(head);
			roles.forEach((r) => {
				const b = el('button', 'mj-pinmap-role');
				b.type = 'button';
				const dot = el('span', 'mj-pinmap-dot');
				dot.style.background = r.color;
				b.appendChild(dot);
				const t = el('span');
				t.textContent = r.label;
				b.appendChild(t);
				const tick = el('em');
				tick.textContent = assign[r.key] === pin ? 'set'
					: (assign[r.key] !== undefined ? 'move here' : '');
				b.appendChild(tick);
				b.addEventListener('click', () => setRole(pin, r.key));
				pop.appendChild(b);
			});
			const clr = el('button', 'mj-pinmap-role');
			clr.type = 'button';
			const d0 = el('span', 'mj-pinmap-dot');
			clr.appendChild(d0);
			const t0 = el('span');
			t0.textContent = 'Not connected';
			clr.appendChild(t0);
			clr.addEventListener('click', () => setRole(pin, null));
			pop.appendChild(clr);

			// Ruling a pad out of the scan, next to where its role is set
			// rather than in a separate list of numbers somewhere else. This
			// is the control for the case the camera cannot detect on its own:
			// a pad that takes the network down without troubling the camera.
			if (opts.onAvoid) {
				const av = avoidOf(pin);
				const a = el('button', 'mj-pinmap-role mj-pinmap-avoid');
				a.type = 'button';
				const d1 = el('span', 'mj-pinmap-dot');
				a.appendChild(d1);
				const t1 = el('span');
				t1.textContent = av ? 'Allow the scan to try it' : 'Don\u2019t try this one';
				a.appendChild(t1);
				const tick = el('em');
				// A pad the camera went down on is offered back like any other,
				// as the hunt's own list does with its "try it again". The tick
				// says why it is there, so the press is an informed one.
				tick.textContent = av ? esc0(av) : '';
				a.appendChild(tick);
				a.addEventListener('click', () => opts.onAvoid(pin, !av));
				pop.appendChild(a);
			}
		}

		// The popover builds with textContent everywhere else; this one string
		// is short enough to want shortening rather than escaping.
		function esc0(s) {
			return s.length > 22 ? s.slice(0, 21) + '\u2026' : s;
		}

		// Pads the CAMERA has been told to leave alone, and why. Distinct from
		// `owned` on purpose: owned is the camera's own wiring and is not the
		// owner's to change here, while this list is theirs and must stay one
		// click from being taken back. So an avoided pad is drawn differently
		// and stays ENABLED.
		function avoidOf(pin) {
			const a = ((info && info.avoid) || [])
				.filter((x) => x && x.pin === pin)[0];
			return a ? (a.why === 'asked' ? 'you asked for it to be left alone'
				: 'it stopped the camera') : null;
		}

		function paint() {
			geo.pads.forEach((p) => {
				const b = padEls[p.pin];
				const held = rolesOf(p.pin), role = held[0];
				b.className = 'mj-pin';
				b.style.background = '';
				b.style.borderColor = '';
				b.disabled = false;
				b.title = 'Pin ' + p.pin;
				if (owned[p.pin]) {
					b.classList.add('mj-pin-owned');
					b.disabled = true;
					b.title = 'Pin ' + p.pin + ' — ' + owned[p.pin];
				}
				if (role) {
					b.classList.add('mj-pin-on');
					b.style.background = byKey[role].color;
					b.style.borderColor = byKey[role].color;
					b.title = 'Pin ' + p.pin + ' — ' +
						held.map((k) => byKey[k].label).join('; ');
					// Showing the role does not grant the pad back. A line the
					// kernel hands to a driver stays refused even when the
					// config points a role at it, or the picker would let a
					// second IR-cut role be assigned to a reset or a regulator.
					if (!owned[p.pin]) b.disabled = false;
					else b.title += ' — ' + owned[p.pin];
				}
				const avoid = avoidOf(p.pin);
				if (avoid) {
					// A channel nothing else uses: fill is spoken for three
					// times over (owned, role colour, sweep) and the outer ring
					// twice. A hatch and a struck-through number read as
					// "crossed out", which is what it is.
					b.classList.add('mj-pin-avoid');
					b.title = 'Pin ' + p.pin + ' — not driven, ' + avoid;
				}
				if (sweeping && (sweeping.a === p.pin || sweeping.b === p.pin))
					b.classList.add('mj-pin-try');
				if (sel === p.pin) b.classList.add('mj-pin-sel');
			});
			if (sel === null) { pop.hidden = true; return; }
			const p = geo.pads.filter((x) => x.pin === sel)[0];
			// A pin can be configured that this kernel never reported — a
			// config carried between SoCs, or a hand-edited yaml. It has a row
			// in the role list and no pad on the chip, and selecting it used to
			// dereference the pad that is not there and take the panel down.
			if (!p) { sel = null; pop.hidden = true; return; }
			buildPop(sel);
			// Clamped so the panel never starts off the chip; it is allowed to
			// hang over the column to its right, which is what a popover does.
			pop.style.left = Math.max(0, Math.min(p.x, geo.w - 90)) + 'px';
			pop.style.top = (p.y + PAD_H + 6) + 'px';
			pop.hidden = false;
		}

		// Escape and a click outside, the two things anyone tries first. The
		// listeners live on the document because the click that dismisses is by
		// definition not on the popover; both no-op once the map is gone.
		const onKey = (e) => {
			if (e.key === 'Escape' && sel !== null) { e.stopPropagation(); close(); }
		};
		const onDown = (e) => {
			if (sel === null) return;
			if (pop.contains(e.target)) return;
			// A pad handles its own click, and swallowing it here would make
			// selecting a different pad take two presses.
			if (e.target.closest && e.target.closest('.mj-pin')) return;
			close();
		};
		document.addEventListener('keydown', onKey);
		document.addEventListener('pointerdown', onDown);

		paint();
		host.appendChild(wrap);

		return {
			el: wrap,
			roles: roles,
			// Whether a pin is on this chip at all, so callers can tell a pad
			// apart from a number that merely appears in the config.
			has: (pin) => geo.pads.some((x) => x.pin === pin),
			get: () => Object.assign({}, assign),
			// Fires onChange, because a programmatic set is still an edit — the
			// scan fills these in on the person's behalf. Without it the pads
			// recoloured and the role list beside them did not, which is the
			// sort of half-update that makes someone doubt the whole panel.
			set: (a, o) => {
				assign = Object.assign({}, a || {});
				sel = null;
				paint();
				// `quiet` is for re-syncing from config after a save or a reset.
				// Announcing that would push the values straight back into the
				// fields refresh() has just settled — and on a save that means
				// the form goes dirty again the instant it goes clean.
				if (opts.onChange && !(o && o.quiet)) opts.onChange(Object.assign({}, assign));
			},
			// Called by the scan so the pad being driven lights up on the same
			// map the person is about to click.
			// Both pads of the pair, because a pair is what gets driven: with
			// only the first lit, the drawing disagreed with the sentence
			// above it naming two.
			sweep: (a, b) => { sweeping = { a: a, b: b === undefined ? null : b }; paint(); },
			// A fresh answer from the camera, for the one fact that changes
			// without the map being rebuilt: which pads it has been told to
			// leave alone. Rebuilding would close the popover the press came
			// from, which is exactly where the person still is.
			reinfo: (fresh) => { info = fresh || info; paint(); },
			select: (pin) => { sel = pin; paint(); },
			close: close,
			// The map outlives a section change only if nothing tears it down,
			// so hand the caller the way to unhook the document listeners.
			destroy: () => {
				document.removeEventListener('keydown', onKey);
				document.removeEventListener('pointerdown', onDown);
			},
		};
	}

	const api = { geometry: geometry, mount: mount, ROLES: ROLES,
		rolesFor: rolesFor, shares: shares };
	if (typeof module === 'object' && module.exports) module.exports = api;
	if (typeof window === 'object') window.MajesticIrcutMap = api;
})();
