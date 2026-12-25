// Finding the IR-cut wiring by driving it.
//
// The camera cannot tell you which pads its filter is on. On a camera still
// running vendor firmware it nearly could — the stock app leaves those pads
// configured as driven outputs, which is how ipctool's gpio_possible_ircut()
// spots them — but that evidence dies with the flash. After conversion a
// default majestic.yaml claims no pins, nothing has ever touched those pads,
// and the registers know nothing. What is left is to drive them and watch.
//
// PAIRS, NOT PADS, and this is the whole shape of the thing. The first version
// of this file pulsed one pad at a time, which cannot work: an IR-cut filter is
// driven by an H-bridge across TWO pads, and no single-pad operation actuates
// it. Measured on a XiongMai 85H50AI, every state reachable with one pad:
//
//   float either pad          -> filter OPEN (the brake is released)
//   both pads low             -> holds its position, no current
//   pad A high, pad B low     -> moves one way
//   pad B high, pad A low     -> moves the other way
//
// The single-pad sweep still reported a hit, and that is the cautionary part:
// what it saw was the filter springing open because a pad had been handed back
// floating — a change the pulse did not cause, credited to whichever pad
// happened to be under the sweep at the time. It named a real IR-cut pad by
// luck. A scan that can be right by accident is not a scan.
//
// Two more consequences of the same measurement:
//
//   THE BRAKE HOLDS THE RESULT. Both pads low is zero current and holds
//   whatever position the actuation reached, so j/gpio.cgi leaves a pair braked
//   rather than handing it back. Restoring the pads as found would discard the
//   actuation before anything could look at it.
//
//   THE FILTER TYPE IS DISCOVERABLE. Float the pads after a successful close: a
//   filter that springs open is brake-held and its pads must stay driven, one
//   that stays closed is a latching type. That is worth knowing and costs one
//   extra trial.
//
// AND YET SOME FILTERS ARE ON ONE PAD (majestic#468). An AK3918EV200 board's
// owner measured theirs: GPIO 42 held high swings the filter out and keeps it
// there, and let go, a spring brings it back. A pulse across any pair is two
// clicks that leave the filter where it was, so by the time the picture is
// read nothing has moved, and the pair sweep ran to the end and reported
// nothing. So once the pairs are exhausted, each pad is HELD instead -- the
// camera's own hold, bounded to two seconds by majestic for exactly the case
// of a pad that turns out to be a coil -- and the picture is read WHILE it is
// held. The single-pad sweep above went wrong by crediting a pad with a
// change the release caused; this one cannot, because a hit has to show all
// three things only a spring-return filter on that pad does: the picture
// moves while the pad is held, comes BACK when it is let go, and does both
// again on a second hold. A brake-held bridge springs open on the release and
// stays open, and a latching filter stays where it went: neither comes back.
// It runs after the pairs, never before, so a bridge is still found as one.
(function () {
	'use strict';

	// How much of the frame's colour has to move before a pair is a candidate.
	// Far above frame-to-frame noise on a still scene (under 0.02) and far below
	// the ~0.98 a real filter produces between open and closed.
	const HIT_DELTA = 0.25;
	// Settle between actuating and believing the picture: the filter is
	// mechanical and the encoder is a couple of frames behind it.
	const SETTLE_MS = 900;
	// The same, for an answer that has to be right rather than quick. The
	// colour follows the white balance, and that can be slow to let go of an
	// infrared picture: measured on an HI3519DV500, opening the
	// filter showed after 0.6 s and closing it after 4.2 s. Read at SETTLE_MS the
	// closing move was still invisible, so it was credited to the NEXT drive --
	// the pair the other way round, or another pair altogether.
	const PROVE_MS = 5500;
	// How many pairs back such a late change can have come from.
	const PROVE_BACK = 4;
	// A filter that stands OPEN is the hard one: if the first ordering of its
	// pair closes it, the second opens it again before the picture has said
	// anything, and the right pair goes by unseen. So while a lens that is
	// waited for does not look like daylight (gmin at or over LOOKS_OPEN, the
	// bound ircut-check.js day() uses), pairs are taken in groups of this many
	// and each group once more with the orderings swapped: one of the two goes
	// leaves the filter closed, with time to show it.
	const GROUP = 6;
	const LOOKS_OPEN = 0.6;
	// A held pad: how long the camera holds it, and when into the hold the
	// picture is read. The read has to land before the hold ends, snapshot
	// and all, so it is taken well inside it; majestic will not hold a pad
	// for longer than 2000 ms whatever is asked.
	const HOLD_MS = 2000;
	const HOLD_LOOK_MS = 700;
	// ircut-check.js's floor for a frame with a picture in it (MIN_LIT): the
	// share of the frame lit enough for its colour to mean anything.
	const MIN_LIT = 0.5;

	// Pairs that carry an IR-cut somewhere in the OpenIPC wiki's GPIO table,
	// commonest first. A prior over PAIRS of numbers — no vendor is named and
	// none has to be, because the same pairs recur across unrelated makers. It
	// only decides the order things are tried; nothing is excluded by it.
	const KNOWN_PAIRS = [
		[11, 10], [8, 9], [12, 13], [53, 54], [5, 6], [1, 2], [14, 15], [13, 15],
		[33, 34], [38, 39], [43, 44], [50, 51], [52, 53], [58, 57], [60, 59],
		[64, 65], [68, 70], [78, 79], [80, 81], [23, 24], [18, 19], [3, 4],
		[120, 121], [225, 226],
	];

	function key(a, b) { return a < b ? a + ':' + b : b + ':' + a; }

	// Every candidate pair the kernel's pad list allows, ordered by how likely
	// it is to be the filter. Tiers, widening:
	//   0. the pairs this PART is recorded with, when the caller knows which
	//      part this is (opts.part, from a/ircut-pads.js)
	//   1. pairs the wiki has seen on any part, except those touching a pad
	//      the part's own rows dispute (part.disputed)
	//   2. neighbours within one bank — an H-bridge takes both its inputs from
	//      one place, and every wiki pair but one is same-bank
	//   3. any two pads in one bank
	//   4. across banks, only when asked: Anjoy's SSC377 keeps its coils on 11
	//      and 80, so it exists, but it is thousands of trials
	//
	// Then everything touching a pad the table names as something OTHER than a
	// coil on this part moves to the very end, keeping its order. KNOWN_PAIRS
	// is a flat list with no part attached, so before this the sweep drove the
	// same pads in the same order on every camera — and on an SSC338Q, whose
	// row in that same table gives RESET as pad 10 and USB_ENA as pad 8, the
	// first two trials were 11/10 and 8/9. The filter (23/24, in the same row)
	// came twentieth. A reporter's camera froze and lost its picture there.
	//
	// Demoted rather than skipped, and the distinction is the whole reason the
	// two lists are separate in ircut-pads.js. Those rows are per BOARD: a
	// board this table has never seen may put a coil exactly where another one
	// with the same part puts its reset. Demotion costs that board a slow scan
	// and nothing else; exclusion would cost it the scan.
	//
	// `part` is injected rather than looked up, for the reason `io` is in
	// run(): it keeps this file free of siblings and lets the ordering be
	// tested without a table, a camera or a browser.
	// The pads that may be driven at all, per bank -- what both the pair plan
	// and the one-pad plan are built from, so neither can drive a pad the
	// other would have left alone.
	function eligible(info, opts) {
		opts = opts || {};
		const skip = {};
		// Pads with a job that is not this one. The two IR-cut coils are the
		// EXCEPTION and stay candidates: they are what this sweep is looking
		// for, so skipping them made a camera with one coil already assigned
		// unable to find the pair that includes it — every pair containing that
		// pad was simply absent from the list, the sweep ran to the end and
		// reported nothing (#273). The illuminator and the daylight sensor stay
		// skipped: those are deliberate assignments to a different function,
		// and driving the lamp mid-sweep would change the very picture the scan
		// is reading. A pad whose role the camera did not name is skipped as
		// before — an unnamed job is still a job.
		//
		// Note what that rests on: the CAMERA naming the pad, and it names it
		// from the configuration. The camera that runs a sweep is the one
		// nobody has configured yet, so on the cameras this matters on the lamp
		// is unassigned and gets driven like any other pad — flooding the scene
		// with infrared while the scan reads its answer off the picture, which
		// is the very thing the paragraph above says must not happen. What
		// covers that case is the per-part table below, which names the lamp
		// pads whether or not this camera has been told about them.
		(info.assigned || []).forEach((a) => {
			if (a.role !== 'irCutPin1' && a.role !== 'irCutPin2') skip[a.pin] = 1;
		});
		(opts.exclude || []).forEach((p) => { skip[p] = 1; });
		// What the CAMERA has been told to leave alone — a pin that took it
		// down, or one the owner ruled out. It refuses these itself, so a pair
		// containing one would come back refused and cost a round trip for
		// nothing; more to the point, the list outlives this page, which is
		// the whole reason it lives on the camera.
		(info.avoid || []).forEach((a) => {
			if (a && typeof a.pin === 'number') skip[a.pin] = 1;
		});
		// A line a kernel DRIVER holds is wired to something deliberate and is
		// the class of pad that resets a PHY or drops a rail. "sysfs" is only an
		// export — majestic's, and on a brake-held board it keeps those pads
		// driven precisely because that is what holds the filter — so those stay
		// candidates.
		(info.held || []).forEach((h) => {
			if (h.owner && h.owner !== 'sysfs') skip[h.pin] = 1;
		});
		// What the chip says a pad is carrying right now: the camera refuses to
		// drive those, so a pair with one in it can only cost a round trip.
		Object.keys(info.padNow || {}).forEach((p) => { skip[Number(p)] = 1; });

		// A range the owner drew, as a limit on WHICH PADS may be tried rather
		// than where to start.
		//
		// The console script this replaces takes `<from> <to>` and walks
		// straight through, so "start at 14" is the natural way to ask there.
		// It does not translate: this list is prioritised PAIRS, commonest
		// wiring first, and a start index would fight the ordering that makes
		// the scan find things quickly. What somebody actually needs after a
		// pin took their camera down is "leave that one out" (opts.exclude)
		// and "don't redo the forty that already passed" (the caller's
		// progress) — and a range for the case where they already know which
		// end of the chip to look at.
		const only = opts.only;
		const inRange = (pin) => !only ||
			((only.from === undefined || pin >= only.from) &&
				(only.to === undefined || pin <= only.to));

		const banks = (info.banks || []).map((b) => {
			const pads = [];
			for (let i = 0; i < b.n; i++) {
				const pin = b.base + i;
				if (!skip[pin] && inRange(pin)) pads.push(pin);
			}
			return pads;
		});
		return banks;
	}

	function pairs(info, opts) {
		opts = opts || {};
		const banks = eligible(info, opts);
		const all = {};
		banks.forEach((p) => p.forEach((n) => { all[n] = 1; }));

		const out = [];
		const seen = {};
		const add = (a, b) => {
			if (!all[a] || !all[b] || a === b) return;
			const k = key(a, b);
			if (seen[k]) return;
			seen[k] = 1;
			out.push([a, b]);
		};

		const part = opts.part || {};
		(part.coils || []).forEach((p) => add(p[0], p[1]));
		// A pad this part's boards disagree about -- a coil on one, a reset or
		// a USB or WiFi enable on another -- is not promoted by the flat list
		// either. 225/226 is in it from the IVG-N8S, and on a Tapo C530WS,
		// the same part, 225 is the WiFi enable (OpenIPC/majestic#490).
		const disputed = {};
		(part.disputed || []).forEach((n) => { disputed[n] = 1; });
		KNOWN_PAIRS.forEach((p) => {
			if (!disputed[p[0]] && !disputed[p[1]]) add(p[0], p[1]);
		});
		banks.forEach((pads) => {
			for (let i = 0; i + 1 < pads.length; i++)
				if (pads[i + 1] === pads[i] + 1) add(pads[i], pads[i + 1]);
		});
		banks.forEach((pads) => {
			for (let i = 0; i < pads.length; i++)
				for (let j = i + 1; j < pads.length; j++) add(pads[i], pads[j]);
		});
		if (opts.exhaustive) {
			const flat = Object.keys(all).map(Number).sort((x, y) => x - y);
			for (let i = 0; i < flat.length; i++)
				for (let j = i + 1; j < flat.length; j++) add(flat[i], flat[j]);
		}

		// Stable, so every tier above keeps its order within each half and a
		// given pad list always produces the same sweep.
		//
		// A pad this part is recorded as having a COIL on is never demoted,
		// whatever else the table says about it. ircut-pads.js already resolves
		// that overlap when it generates the table, but the rule is the reason
		// the demotion is safe at all and it must hold for whatever builds the
		// lists — otherwise a board whose coils are another board's reset line
		// gets scanned last on its own hardware, which is the one outcome the
		// demotion exists to avoid.
		const busy = {};
		(part.busy || []).forEach((p) => { busy[p] = 1; });
		(part.coils || []).forEach((p) => { delete busy[p[0]]; delete busy[p[1]]; });
		const early = [], late = [];
		out.forEach((p) => {
			(busy[p[0]] || busy[p[1]] ? late : early).push(p);
		});
		return early.concat(late);
	}

	// ── coming back to a scan that was interrupted ───────────────────────────
	//
	// Progress is remembered in the BROWSER, and the asymmetry is deliberate:
	// the camera is the thing that reboots, the browser is not. Recording every
	// tried pair on the camera would mean several hundred growing, synced
	// writes to flash during a single sweep, to remember something the page
	// already knows. What must live on the camera is the far smaller fact that
	// a pin is dangerous — that one has to survive the reboot it caused.

	// A fingerprint of the pad layout. Progress is only meaningful against the
	// chip it was measured on, and a remembered list of pairs replayed against
	// a different board would skip pads that were never tried. Same trick the
	// filter-test verdict plays with its wiring stamp.
	function stamp(info) {
		return ((info && info.banks) || [])
			.map((b) => b.base + ':' + b.n).join(',');
	}

	// What is left of `list` once everything in `done` is taken out. Order is
	// preserved, so a resumed sweep still tries the likeliest wiring first
	// among the pairs it has not reached.
	function remaining(list, done) {
		const seen = {};
		(done || []).forEach((k) => { seen[k] = 1; });
		return (list || []).filter((p) => !seen[key(p[0], p[1])]);
	}

	// What to say to somebody coming back to an interrupted scan.
	//
	// Three different things can have happened and they need three different
	// answers, which is the whole reason this is a function and not an `if`:
	//
	//   'down'   the camera stopped answering. It already knows — the journal
	//            was synced before the pad was touched and the pin is on the
	//            avoid list by now. Nothing to ask; just say so.
	//   'cut'    the camera stayed up, so something else ended the run: the
	//            network, a closed lid, a reload. THIS IS THE CASE NOBODY
	//            COULD ACT ON BEFORE. Toggling a pad can take ethernet down
	//            without troubling the camera at all, and those pins are
	//            exactly the ones an owner wants out — but the camera has no
	//            way to know it happened, because from where it stands nothing
	//            went wrong.
	//   'more'   nothing went wrong, there is simply work left.
	//
	// `saved` is what this browser stored; `info` is what the camera says now.
	function resumeVerdict(info, saved, total) {
		if (!saved || saved.sig !== stamp(info)) return null;
		const done = (saved.done || []).length;

		const dead = casualty(info);
		if (dead) return { kind: 'down', pins: dead.pins, done: done, total: total };

		// A pair is "a:b"; a held pad, from the one-pad pass, is "a".
		if (saved.inflight) {
			const pins = String(saved.inflight).split(':').map(Number);
			if ((pins.length === 2 || pins.length === 1) &&
					pins.every((n) => !isNaN(n) && n >= 0))
				return { kind: 'cut', pins: pins, done: done, total: total };
		}
		// Every pair done with holds begun is a scan in its one-pad pass.
		if (done > 0 && (done < total || (saved.held || []).length > 0))
			return { kind: 'more', pins: null, done: done, total: total };
		return null;
	}

	// Did the picture move, and which way? Rising gmin means the frame gained
	// the infrared cast, so that actuation OPENED the filter.
	function classify(from, to) {
		const d = to - from;
		if (Math.abs(d) < HIT_DELTA) return null;
		return { delta: d, opens: d > 0 };
	}

	// Did the last run leave a pair mid-actuation? j/gpio.cgi writes both pads
	// to flash and syncs BEFORE touching a register, so a journal whose
	// actuation began before this boot is the fingerprint of a pair that took
	// the camera down. `survived` is written after the call returns, so its
	// absence is the tell.
	function casualty(info) {
		const s = info && info.scan;
		if (!s || !s.pins || s.survived) return null;
		if (info.boot !== undefined && s.started !== undefined && s.started < info.boot)
			return { pins: s.pins, at: s.started };
		return null;
	}

	// The pads a one-pad pass holds, in the order the pairs first name them:
	// the pair list is already ordered by likelihood and already has every
	// pad it must not touch taken out, so the pass inherits both.
	function singles(list) {
		const seen = {}, out = [];
		(list || []).forEach((p) => {
			[p[0], p[1]].forEach((n) => {
				if (!seen[n]) { seen[n] = 1; out.push(n); }
			});
		});
		return out;
	}

	// The whole one-pad plan for this camera: every pad the pairs may drive,
	// in the order the FULL pair plan first names them, then any eligible pad
	// no pair names -- a range of one pin has no pair at all, and a pad with
	// no partner in its bank is still a pad a spring filter can be on. Built
	// from the camera, never from a resumed backlog: a scan carried on after
	// the pairs were done had none left to take its pads from.
	function pads(info, opts) {
		const out = singles(pairs(info, opts));
		const seen = {};
		out.forEach((n) => { seen[n] = 1; });
		const rest = [];
		eligible(info, opts).forEach((b) => b.forEach((n) => {
			if (!seen[n]) { seen[n] = 1; rest.push(n); }
		}));
		const busy = {};
		((opts && opts.part && opts.part.busy) || []).forEach((n) => { busy[n] = 1; });
		rest.sort((x, y) => (busy[x] ? 1 : 0) - (busy[y] ? 1 : 0) || x - y);
		return out.concat(rest);
	}

	// The run. `io` is injected so the ordering can be tested without hardware:
	//   io.drive(a, b) -> actuate a high against b low, leaving the pair braked
	//   io.release(a, b) -> float both, undoing the brake
	//   io.hold(p, ms) -> hold p high for ms, resolving when it is let go
	//     (optional: without it there is no one-pad pass); io.heldDone(p)
	//     records a pad the pass has finished with, and opts.held lists the
	//     ones a resumed scan already has. opts.pads is the one-pad plan,
	//     pads(info, ...), when the caller has the camera's pad map
	//   io.look() -> stats from a/ircut-check.js
	//   io.wait(ms), io.onStep({a, b, index, total, single}), io.stopped()
	//
	// On a camera with several lenses io.look() answers an ARRAY, one reading per
	// lens, and opts.lenses is how many. Each lens may have a filter of its own,
	// on the same pads as another's or not, and a pad says nothing about whose
	// it is -- so every lens is watched on every trial, a hit belongs to the
	// lenses whose picture moved, and the run goes on until each has an answer.
	// res.finds holds them: {lenses: [indices], pins: what finish() measured,
	// against: [indices the same pads move the other way]}. io.onFind(find,
	// waiting) hears each as it is made. opts.answered lists lenses a resumed
	// scan has already placed.
	//
	// Nothing is written to the camera's configuration here. The scan proposes;
	// saving and testing are separate, deliberate acts.
	function run(io, list, opts) {
		opts = opts || {};
		const settle = opts.settleMs === undefined ? SETTLE_MS : opts.settleMs;
		const prove = opts.settleMs === undefined ? PROVE_MS : opts.settleMs;
		const lenses = opts.lenses > 1 ? opts.lenses : 1;
		const looks = () => io.look().then((v) => (Array.isArray(v) ? v : [v]));
		const waiting = {};
		for (let i = 0; i < lenses; i++) waiting[i] = 1;
		(opts.answered || []).forEach((i) => { delete waiting[i]; });
		const left = () => Object.keys(waiting).map(Number);
		const finds = [];

		// The baseline is read before anything is driven. Folding the first
		// trial's own result into it would make that pair invisible — and the
		// first pair is not an arbitrary one, it is the likeliest filter in the
		// list, so the scan would be blindest exactly where it should be
		// sharpest.
		let base = null;

		const trial = (a, b) =>
			io.drive(a, b)
				.then((r) => (r && r.done === false) ? null
					: io.wait(settle).then(looks))
				.then((after) => {
					if (!after) return null;
					// Every lens keeps its own baseline, answered or not: a
					// pair sharing a pad with a found filter may move that one
					// again, and it must not be held against the others.
					const moved = [];
					after.forEach((st, i) => {
						const c = classify(base[i].gmin, st.gmin);
						if (!c) return;
						base[i] = st;
						if (waiting[i]) moved.push({ lens: i, opens: c.opens });
					});
					return moved.length
						? { a: a, b: b, opens: moved[0].opens, moved: moved } : null;
				});

		// A change was seen. Which pair made it, and which way round, is settled
		// here and nowhere else: a pair is driven both ways, each given time to
		// show, and the two pictures are compared. A lens whose picture differs
		// has its filter on that pair, wherever the filter stood before. The pair
		// under test is asked first, then the ones before it, because a slow
		// white balance shows a move late (PROVE_MS). None of them answering is a
		// change of light, and no find at all.
		//
		// Then the first way again, and the picture has to come back. Behind a
		// driver chip a pad works alone, whatever its partner: with the filter
		// already open, "39 closes it" read as open one way round and closed the
		// other for every pair with 39 in it, and 38 and 39 were reported where 36
		// was the pad that opens it. Only the filter's own pair does all three.
		//
		// A filter wired across the same pads the other way round is told apart,
		// not lumped in: the two can never be in the same position, and only one
		// can be right.
		const still = (a, b) => io.drive(a, b).then((r) =>
			(r && r.done === false) ? null : io.wait(prove).then(looks));
		const proven = (pairsBack) => {
			if (!pairsBack.length || (io.stopped && io.stopped()))
				return Promise.resolve(null);
			const a = pairsBack[0][0], b = pairsBack[0][1];
			let high = null;
			const opensA = {};
			// Which lenses `v` shows changed from `low`, and which way.
			const differ = (low, v, into) => left().forEach((k) => {
				const c = classify(low[k].gmin, v[k].gmin);
				if (c) into[k] = c.opens;
			});
			return still(a, b).then((v) => {
				high = v;
				return v && still(b, a);
			}).then((low) => {
				if (!low) return null;
				base = low;
				differ(low, high, opensA);
				if (!Object.keys(opensA).length) return low;
				return still(a, b).then((again) => {
					if (!again) return null;
					base = again;
					const twice = {};
					differ(low, again, twice);
					Object.keys(opensA).forEach((k) => {
						if (twice[k] !== opensA[k]) delete opensA[k];
					});
					return again;
				});
			}).then((last) => {
				if (!last) return proven(pairsBack.slice(1));
				const all = Object.keys(opensA).map(Number);
				if (!all.length)
					return io.release(a, b).then(() => proven(pairsBack.slice(1)));
				const opens = opensA[all[0]];
				const same = all.filter((k) => opensA[k] === opens);
				const hit = opens ? { a: a, b: b, opens: true } : { a: b, b: a, opens: true };
				const one = Object.assign({}, io, {
					look: () => looks().then((v) => v[same[0]]),
				});
				return finish(one, hit, base[same[0]], prove).then((pins) => ({
					hit: hit, pair: pairsBack[0], lenses: same, pins: pins,
					against: all.filter((k) => opensA[k] !== opens),
				}));
			});
		};
		const keep = (f) => {
			finds.push({ lenses: f.lenses, against: f.against, pins: f.pins });
			f.lenses.concat(f.against).forEach((i) => { delete waiting[i]; });
			if (io.onFind) io.onFind(finds[finds.length - 1], left());
			// finish() drove the pads after `base` was read.
			return left().length ? looks().then((v) => { base = v; }) : null;
		};

		// A frame a colour statistic can be taken of: enough of it lit
		// (ircut-check.js stats() 'lit'). A dark or blank frame scores gmin 0,
		// which reads as a closed filter, so a pad that blacked the picture
		// out while held -- and back on release -- would pass for an inverted
		// filter on it. Such a frame is no answer either way.
		const usable = (st) => !!st && st.n > 0 && !(st.lit < MIN_LIT);

		// One hold of pad p: the picture at rest just before it, while it is
		// held, and after it is let go; null when the camera refused, the
		// reply was not a hold, or a frame cannot be trusted.
		//
		// "While held" has to be true of the frame, not of when it was asked
		// for. The camera answers the hold when it lets go, so a snapshot that
		// came back after that answer may have been taken after the release:
		// it is thrown away rather than credited to the hold.
		const holdLook = (p) => {
			let rest = null, during = null, let_go = false;
			return looks().then((st) => {
				rest = st;
				if (io.stopped && io.stopped()) return null;
				const held = Promise.resolve(io.hold(p, HOLD_MS)).then(
					(r) => { let_go = true; return r; },
					(e) => { let_go = true; throw e; });
				// Watched from the moment it is sent, so a failure is never
				// an unhandled rejection while the snapshot is still out.
				held.catch(() => {});
				return io.wait(Math.min(HOLD_LOOK_MS, settle))
					.then(looks)
					.then((st) => { during = let_go ? null : st; return held; })
					.then((r) => {
						// Only a reply that says a hold was done is one. A
						// camera that does not know ?hold= answers with the
						// pad map, and taking that for a hold would report
						// every pad as tried and still.
						if (!r || r.done !== true || typeof r.ms !== 'number')
							return { refused: true };
						// Coming back can show late, as closing does; asked
						// of a pad that moved something, so the wait is rare.
						const moved = during && left().some((k) => rest[k] &&
							during[k] && classify(rest[k].gmin, during[k].gmin));
						return io.wait(moved ? prove : settle).then(looks)
							.then((after) => ({ rest: rest, during: during, after: after }));
					});
			});
		};
		// A spring on p: moved while held, and when let go came most of the
		// way back -- to within a third of the change, and to below the hit
		// threshold. Not crossing the threshold on release alone would accept
		// a change that barely cleared it and then stayed.
		const springOf = (h, i) => {
			const at = [h.rest, h.during, h.after].map((v) => v && v[i]);
			if (!at.every(usable)) return { verdict: 'unclear' };
			const c = classify(at[0].gmin, at[1].gmin);
			if (!c) return { verdict: null };
			const off = at[2].gmin - at[0].gmin;
			if (Math.abs(off) >= HIT_DELTA || Math.abs(off) > Math.abs(c.delta) / 3)
				return { verdict: 'unclear' };
			return { verdict: 'spring', opens: c.opens };
		};
		// The same over the lenses still waiting: the ones that sprang, and
		// where none did, whether any of them could not be read.
		const spring = (h) => {
			if (!h || h.refused) return { verdict: h ? 'refused' : null };
			const each = left().map((i) => Object.assign({ lens: i }, springOf(h, i)));
			const sprang = each.filter((e) => e.verdict === 'spring');
			if (sprang.length) return { verdict: 'spring', moved: sprang };
			return { verdict: each.some((e) => e.verdict === 'unclear') ? 'unclear' : null };
		};
		const tally = { refused: 0, unclear: 0, held: 0 };
		const singleTrial = (p) => holdLook(p).then((h) => {
			const s1 = spring(h);
			if (s1.verdict === 'refused') { tally.refused++; return null; }
			if (h) tally.held++;
			if (s1.verdict === 'unclear') { tally.unclear++; return null; }
			if (s1.verdict !== 'spring') return null;
			// Again, against a fresh resting frame: a change that does not
			// repeat was not the pad's. Not if the owner has stopped the scan
			// in the meantime -- a Stop is no more holds.
			if (io.stopped && io.stopped()) return null;
			return holdLook(p).then((h2) => {
				const s2 = spring(h2);
				const twice = s2.verdict !== 'spring' ? [] : s1.moved.filter((m) =>
					s2.moved.some((n) => n.lens === m.lens && n.opens === m.opens));
				if (twice.length) {
					const opens = twice[0].opens;
					const those = (o) => twice.filter((m) => m.opens === o)
						.map((m) => m.lens);
					return { pad: p, opens: opens,
						lenses: those(opens), against: those(!opens) };
				}
				tally.unclear++;
				return null;
			});
		});
		const plan = io.hold ? (opts.pads || singles(list)) : [];
		const skipHeld = {};
		(opts.held || []).forEach((n) => { skipHeld[n] = 1; });
		const holdPads = plan.filter((n) => !skipHeld[n]);
		const holdStep = (j) => {
			if (io.stopped && io.stopped())
				return Promise.resolve({ found: null, done: false, stopped: true });
			if (j >= holdPads.length)
				return Promise.resolve({ found: null, done: true });
			const p = holdPads[j];
			if (io.onStep) {
				io.onStep({ a: p, b: null, single: true, index: j, total: holdPads.length });
			}
			return singleTrial(p).then((hit) => {
				if (hit && lenses === 1) return { found: null, single: hit, done: false };
				if (io.heldDone) io.heldDone(p);
				if (!hit) return holdStep(j + 1);
				return Promise.resolve(keep({ lenses: hit.lenses, against: hit.against,
					pins: onePad(hit) })).then(() => (left().length ? holdStep(j + 1)
					: { found: null, done: true }));
			});
		};

		// The pairs a change could have come from, newest first.
		let recent = [];
		const open = () => left().some((k) => base[k].gmin >= LOOKS_OPEN);
		// `swapped` is a group's second go (GROUP).
		const step = (i, swapped) => {
			if (io.stopped && io.stopped())
				return Promise.resolve({ found: null, done: false, stopped: true });
			if (i >= list.length) return late(() => holdStep(0), () => step(list.length - 1));
			const a = list[i][swapped ? 1 : 0], b = list[i][swapped ? 0 : 1];
			if (io.onStep) io.onStep({ a: a, b: b, index: i, total: list.length });
			const ends = (i + 1) % GROUP === 0 || i === list.length - 1;
			const first = i - i % GROUP;
			const again = () => step(i, swapped);
			const back = () => ({ again: !swapped && open() });
			// Before a group is gone over again, and before it is left, a
			// late change has to be seen: the next drive could undo it.
			const next = () => {
				if (!ends) return step(i + 1, swapped);
				if (swapped) return late(() => step(i + 1), again);
				if (!open()) return step(i + 1);
				return late(() => (open() ? step(first, true) : step(i + 1)), again);
			};
			// Both orderings before moving on: one of them drives the direction
			// the filter is not already in, and only that one changes anything.
			recent = [[a, b]].concat(recent).slice(0, PROVE_BACK);
			return trial(a, b)
				.then((hit) => hit || trial(b, a))
				.then((hit) => (hit ? settleHit(next, again, back) :
					// Ruled out: hand the pads back the way they were found,
					// which for an untouched pad is floating. A pair that is
					// still to be gone over again is not done yet, and must
					// not be recorded as done.
					io.release(a, b, back()).then(next)));
		};
		// `next` goes on past the pair under test, `again` tries it once more:
		// a change that proves to be an earlier pair's says nothing about this
		// one, which was read through it.
		const settleHit = (next, again, back) => {
			const under = recent[0];
			return proven(recent).then((f) => {
				recent = [];
				if (io.stopped && io.stopped() && !f)
					return { found: null, done: false, stopped: true };
				if (!f) return io.release(under[0], under[1], back && back()).then(next);
				if (lenses === 1) return { found: f.hit, pins: f.pins, done: false };
				// The pads of a find stay braked -- letting go of them would
				// spring a brake-held filter open -- so the pair is recorded
				// as done without being released.
				return Promise.resolve(keep(f)).then(() => {
					if (io.pairDone) io.pairDone(f.pair[0], f.pair[1]);
					if (!left().length) return { found: null, done: true };
					return f.pair === under ? next() : again();
				});
			});
		};
		// One more look, once anything late has had time to show.
		const late = (next, again) => {
			if (!recent.length) return next();
			return io.wait(prove).then(looks).then((v) => {
				const moved = left().some((k) => classify(base[k].gmin, v[k].gmin));
				base = v;
				if (moved) return settleHit(next, again);
				recent = [];
				return next();
			});
		};

		// Later trials may have moved a filter found earlier: one that shares a
		// pad with the pair under test, or one that springs open when a pad of
		// its own is let go. Each is left closed, as a find of one lens is.
		const closeAll = () => finds.filter((f) => !f.pins.single)
			.reduce((p, f) => p.then(() =>
				io.drive(f.pins.closesWhenHigh, f.pins.opensWhenHigh)), Promise.resolve());

		return looks().then((first) => {
			base = first;
			return left().length ? step(0) : { found: null, done: true };
		}).then((res) => {
			// What the one-pad pass could not answer: a refused hold is a pad
			// never driven, and an unclear one a change nobody could confirm.
			// A "nothing moved" that hides either would be a claim about pads
			// this run did not settle.
			res.holds = { planned: holdPads.length, held: tally.held,
				refused: tally.refused, unclear: tally.unclear };
			res.finds = finds;
			if (lenses > 1) return closeAll().then(() => res);
			if (res.single) {
				res.pins = onePad(res.single);
				return res;
			}
			return res;
		});
	}

	// A hit tells us the pair and which pad drove which way. Two things are
	// still worth one trial each: leaving the filter CLOSED (the right position
	// for daylight, and the one whose picture is worth showing), and finding out
	// whether the pads have to stay driven to keep it there.
	function finish(io, hit, base, settle) {
		// The actuation that produced the magenta cast opened it, so the other
		// ordering closes it.
		const closeHigh = hit.opens ? hit.b : hit.a;
		const otherPad = hit.opens ? hit.a : hit.b;

		const out = {
			// Named for what was measured, not for a config key: which pad,
			// driven high against the other, closes the filter.
			closesWhenHigh: closeHigh,
			opensWhenHigh: otherPad,
			// The mapping majestic's two keys want. Verified on a XiongMai
			// 85H50AI, where irCutPin1=11 / irCutPin2=10 is correct and driving
			// 10 high is what closes — so the closing pad is irCutPin2. A board
			// that disagrees is caught by the filter test, which already knows
			// how to say "wired backwards".
			irCutPin1: otherPad,
			irCutPin2: closeHigh,
			brakeHeld: null,
			// The pair is a measurement and stands on its own — it was watched
			// moving the picture. Everything after it (classifying the filter,
			// leaving it closed) can still fail, and when it does the caller
			// has to be told rather than shown a clean "Found it".
			settled: false,
		};

		const ensureClosed = () => hit.opens
			? io.drive(closeHigh, otherPad).then(() => io.wait(settle))
			: Promise.resolve();

		// The classification compares the CLOSED picture against the floated
		// one, so it has to read the closed picture rather than reuse the frame
		// the hit produced. When the hit was the opening direction that frame is
		// the OPEN image, and comparing a float against it inverts the answer: a
		// latching filter that stays shut looks like a change and is reported
		// brake-held. It only ever erred one way, towards brake-held, which is
		// what this camera happens to be — so the fixture agreed with the bug.
		return ensureClosed()
			.then(() => io.look())
			.then((closed) => io.release(closeHigh, otherPad)
				.then((rel) => io.wait(settle)
					.then(() => io.look())
					.then((floated) => {
						// Floating releases the brake. A filter that moves was
						// being held there and its pads must stay driven; one
						// that does not is latching and can be let go.
						//
						// Unless the release did not float. A pad majestic
						// already holds on a coil is braked and kept exported
						// instead — floating it would spring a brake-held
						// filter open and unexporting it would take away the
						// path majestic writes through — and the endpoint says
						// so. That is null, never false: "it holds its position
						// on its own" is a claim, and it would be made here
						// from a pad that was never let go of.
						out.brakeHeld = (rel && rel.floated === false)
							? null
							: classify(closed.gmin, floated.gmin) !== null;
						// Put it back where daylight wants it either way.
						return io.drive(closeHigh, otherPad);
					})))
			.then(() => { out.settled = true; return out; })
			.catch(() => out);
	}

	// What a one-pad find means for majestic: that pad on the opening coil and
	// nothing on the other, which is majestic's single-pad mode -- it HOLDS
	// irCutPin1 at a level, high for night unless irCutSingleInvert says low.
	// A pad that CLOSED the filter while held is the inverted kind. The
	// filter is left where its spring puts it, which is where it rests.
	function onePad(hit) {
		return {
			single: true,
			pad: hit.pad,
			opensWhenHigh: hit.opens ? hit.pad : null,
			closesWhenHigh: hit.opens ? null : hit.pad,
			irCutPin1: hit.pad,
			irCutPin2: null,
			irCutSingleInvert: !hit.opens,
			// It springs back when let go, so it has to be held.
			brakeHeld: true,
			settled: true,
		};
	}

	// Where the finds of a run over several lenses go in the configuration, as
	// {section: {irCutPin1, irCutPin2, irCutSingleInvert}}; a null clears.
	//
	// One find that moved every lens is the camera's filter wiring as a whole,
	// and nightMode's pins say exactly that. Anything less belongs to the lenses
	// it moved, each in its own section -- two lenses on one pair name the same
	// pads twice, which majestic counts once.
	//
	// `now` is the configuration as it stands. nightMode's coils are cleared
	// where a lens has taken one of their pads: left there, they would go on
	// driving the old idea of that filter against the measured one.
	function assign(finds, lenses, now) {
		const out = {};
		const pinsOf = (f) => ({
			irCutPin1: f.pins.irCutPin1, irCutPin2: f.pins.irCutPin2,
			irCutSingleInvert: f.pins.single ? f.pins.irCutSingleInvert : null,
		});
		const taken = {};
		(finds || []).forEach((f) => {
			if (f.lenses.length === lenses) {
				out.nightMode = pinsOf(f);
				for (let n = 1; n <= lenses; n++) out['lens' + n] = NONE();
				return;
			}
			[f.pins.irCutPin1, f.pins.irCutPin2].forEach((p) => {
				if (typeof p === 'number') taken[p] = 1;
			});
			f.lenses.forEach((i) => { out['lens' + (i + 1)] = pinsOf(f); });
		});
		const nm = (now && now.nightMode) || {};
		if (!out.nightMode && [nm.irCutPin1, nm.irCutPin2].some((p) => taken[p]))
			out.nightMode = NONE();
		return out;
	}
	function NONE() {
		return { irCutPin1: null, irCutPin2: null, irCutSingleInvert: null };
	}

	const api = {
		assign: assign,
		pairs: pairs, classify: classify, casualty: casualty, run: run, finish: finish,
		singles: singles, pads: pads, eligible: eligible, onePad: onePad, HOLD_MS: HOLD_MS, HOLD_LOOK_MS: HOLD_LOOK_MS,
		stamp: stamp, remaining: remaining, resumeVerdict: resumeVerdict, key: key,
		KNOWN_PAIRS: KNOWN_PAIRS, HIT_DELTA: HIT_DELTA, SETTLE_MS: SETTLE_MS,
		PROVE_MS: PROVE_MS,
	};
	if (typeof module === 'object' && module.exports) module.exports = api;
	if (typeof window === 'object') window.MajesticIrcutScan = api;
})();
