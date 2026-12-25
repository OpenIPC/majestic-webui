// Finding the IR-cut wiring by driving pairs of pads, and holding single ones.
//
// This exists because the subject drives hardware blind and reports a verdict
// nobody can check by eye. Two GPIO numbers written into majestic's config look
// exactly as plausible when they are wrong as when they are right.
//
// The cautionary history is worth stating, because the tests are shaped by it.
// The first version pulsed ONE pad at a time and reported a hit — and the hit
// was an artefact: handing a pad back floating springs a brake-held filter
// open, and that change got credited to whichever pad was under the sweep. It
// named a real IR-cut pad by luck. So the fixtures below model the mechanism
// measured on a XiongMai 85H50AI, not a convenient abstraction of it:
//
//   float either pad       -> OPEN
//   both low (braked)      -> holds position, zero current
//   a high against b low   -> moves one way
//   b high against a low   -> moves the other way
'use strict';

const path = require('path');
const { check, group, done } = require('./assert');

const scan = require(path.join(__dirname, '..', 'www', 'a', 'ircut-scan.js'));

const banks = (n, base) => {
	const b = { banks: [], assigned: [], held: [] };
	for (let i = 0; i < n; i++) b.banks.push({ base: (base || 0) + i * 8, n: 8 });
	return b;
};
const B10 = banks(10);
// n and lit as ircut-check's stats() gives them: a lit frame with pixels.
const OPEN = { gmin: 1.0, n: 9000, lit: 0.9 }, CLOSED = { gmin: 0.03, n: 9000, lit: 0.9 };
const DARK = { gmin: 0, n: 0, lit: 0 };
const at = (g) => ({ gmin: g, n: 9000, lit: 0.9 });
// A camera's answer to a hold that was done.
const HELD = { done: true, ms: 2000, floated: true, found: [], partial: false };

// A filter on pads `pa`/`pb`, brake-held or latching, driven through the same
// io the real scan uses.
function camera(pa, pb, opts) {
	opts = opts || {};
	const log = [];
	let closed = !!opts.startClosed;
	let braked = true;
	return {
		log: log,
		get closed() { return closed; },
		io: {
			drive: (a, b) => {
				log.push('drive ' + a + ',' + b);
				braked = true;
				if ((a === pb && b === pa)) closed = true;      // pb high closes
				else if ((a === pa && b === pb)) closed = false; // pa high opens
				return Promise.resolve({ done: true });
			},
			release: (a, b) => {
				log.push('release ' + a + ',' + b);
				// Floating the FILTER's pads springs a brake-held one open.
				if (opts.latching) return Promise.resolve({ done: true });
				if ((a === pa || a === pb) && (b === pa || b === pb)) {
					braked = false;
					closed = false;
				}
				return Promise.resolve({ done: true });
			},
			look: () => Promise.resolve(closed ? CLOSED : OPEN),
			wait: () => Promise.resolve(),
		},
	};
}

// ---------------------------------------------------------------------------
group('pairs: the search space, narrowest tier first');
{
	const p = scan.pairs(B10);
	check('the commonest wiki pair is tried first',
		p[0][0] === 11 && p[0][1] === 10, JSON.stringify(p[0]));
	const adj = p.findIndex((x) => x[0] === 16 && x[1] === 17);
	const far = p.findIndex((x) => x[0] === 16 && x[1] === 20);
	check('neighbours in a bank come before distant ones in it', adj < far, adj + ' vs ' + far);
	// An H-bridge takes both inputs from one place, and every wiki pair but
	// Anjoy's SSC377 (11 and 80) is same-bank. Cross-bank is thousands of
	// trials, so it is opt-in rather than default.
	const cross = p.filter((x) => Math.floor(x[0] / 8) !== Math.floor(x[1] / 8) &&
		!scan.KNOWN_PAIRS.some((k) => k[0] === x[0] && k[1] === x[1]));
	check('cross-bank pairs are not in the default list', cross.length === 0, cross.length);
	check('...but exhaustive asks for them',
		scan.pairs(B10, { exhaustive: true }).length > p.length * 10);
	check('no pair is repeated',
		new Set(p.map((x) => Math.min(...x) + ':' + Math.max(...x))).size === p.length);
	check('no pad is paired with itself', p.every((x) => x[0] !== x[1]));
}

group('pairs: the pad list is the SoC\'s, never a constant');
{
	check('a 17-bank SoC yields more pairs than a 10-bank one',
		scan.pairs(banks(17)).length > scan.pairs(B10).length);
	// Novatek numbers its pads in the 200s.
	const nt = scan.pairs({ banks: [{ base: 224, n: 16 }], assigned: [], held: [] });
	check('a non-zero base is honoured', nt.every((x) => x[0] >= 224 && x[1] >= 224));
	const owned = scan.pairs(Object.assign({}, B10, { assigned: [{ pin: 11 }] }));
	check('an assigned pad is in no pair', !owned.some((x) => x.indexOf(11) >= 0));
	// A driver's claim is hardware wired on purpose; a sysfs export is only
	// majestic's, and on a brake-held board it holds the filter.
	const h = scan.pairs(Object.assign({}, banks(1), {
		held: [{ pin: 3, owner: 'reset' }, { pin: 1, owner: 'sysfs' }],
	}));
	check('a driver-held line is in no pair', !h.some((x) => x.indexOf(3) >= 0));
	check('a sysfs export stays a candidate', h.some((x) => x.indexOf(1) >= 0));

	// The two coils are what this sweep is FOR. Skipping a pad already on one
	// of them made a camera with one coil assigned unable to find the pair
	// containing it: every pair that could have been the answer was absent from
	// the list, the sweep ran to the end, and it reported nothing (#273).
	const half = scan.pairs(Object.assign({}, B10, {
		assigned: [{ pin: 11, role: 'irCutPin1' }, { pin: 52, role: 'backlightPin' },
			{ pin: 66, role: 'lightSensorPin' }],
	}));
	check('a pad already on a coil is still a candidate',
		half.some((x) => x.indexOf(11) >= 0));
	check('and the pair it belongs to is still tried first',
		half[0][0] === 11 && half[0][1] === 10, JSON.stringify(half[0]));
	// Not a blanket un-skip: these two are deliberate assignments to another
	// function, and driving the lamp mid-sweep would change the very picture
	// the scan reads its answer off.
	check('the illuminator is not a candidate', !half.some((x) => x.indexOf(52) >= 0));
	check('nor is the daylight sensor', !half.some((x) => x.indexOf(66) >= 0));
}

// ---------------------------------------------------------------------------
// The reason this group exists, in one sentence: on an SSC338Q the sweep used
// to drive the board's RESET pad on trial 1 and USB_ENA on trial 2, nineteen
// trials before it reached the coils — and both of those pads are named in the
// very wiki row the pair list was harvested from. A reporter's camera froze and
// lost its picture there.
group('pairs: what the part is known for goes first, and what it is known to ' +
	'need goes last');
{
	// The SSC338Q row of en/gpio-settings.md, as ircut-pads.js reduces it.
	const SSC338Q = { coils: [[23, 24]], busy: [8, 10, 39, 59, 60], known: true };
	const B16 = banks(16);
	const at = (list, pin) => list.findIndex((x) => x.indexOf(pin) >= 0);

	const before = scan.pairs(B16);
	const after = scan.pairs(B16, { part: SSC338Q });

	check('without a part, the flat wiki list still leads', before[0][0] === 11);
	check('the coils this part is recorded with are tried first',
		after[0][0] === 23 && after[0][1] === 24, JSON.stringify(after[0]));

	check('its reset pad used to be trial one', at(before, 10) === 0, at(before, 10));
	check('and is now near the end',
		at(after, 10) > after.length * 0.9, at(after, 10) + ' of ' + after.length);
	check('its USB enable moves with it',
		at(after, 8) > after.length * 0.9, at(after, 8));
	// The lamp exclusion elsewhere in this file reads the CONFIGURATION, and
	// the camera that runs a sweep is the one nobody has configured — so on the
	// cameras it matters on, the lamp was unassigned and driven like any other
	// pad, changing the picture the scan reads its answer off.
	check('so do the illuminator pads, which no configuration has named yet',
		at(after, 59) > after.length * 0.9 && at(after, 60) > after.length * 0.9,
		at(after, 59) + ', ' + at(after, 60));

	// Demoted, never dropped. These rows are per BOARD: a board the table has
	// not seen may put a coil exactly where another one with the same part puts
	// its reset, and that board must still be scannable — slowly.
	const key = (l) => l.map((x) => Math.min(...x) + ':' + Math.max(...x)).sort().join(' ');
	check('no pair is lost by the reordering', key(before) === key(after));

	// An unknown part must behave exactly as it did before any of this existed.
	check('a part the table has never seen is ordered as before',
		JSON.stringify(scan.pairs(B16, { part: { coils: [], busy: [] } })) ===
		JSON.stringify(before));
	check('and so is one with no part at all',
		JSON.stringify(scan.pairs(B16, {})) === JSON.stringify(before));

	// A pad that is a coil somewhere must never be demoted, or a board whose
	// coils are another board's reset is scanned last on its own hardware.
	const clash = scan.pairs(B16, { part: { coils: [[10, 11]], busy: [10] } });
	check('a pad named as a coil outranks the same pad named as busy',
		clash[0][0] === 10 && clash[0][1] === 11, JSON.stringify(clash[0]));
}

// OpenIPC/majestic#490. On NT98566 the flat wiki list carries 225/226 from the
// IVG-N8S, and on a Tapo C530WS, the same part, 225 is the WiFi enable: the
// sweep drove it on trial one and took a WiFi-only camera off the network.
group('pairs: a pad the part\'s boards dispute is neither promoted nor demoted');
{
	const NT = { banks: [{ base: 192, n: 32 }, { base: 224, n: 16 }], assigned: [], held: [] };
	const at = (list, a, b) => list.findIndex((x) =>
		(x[0] === a && x[1] === b) || (x[0] === b && x[1] === a));
	const part = { coils: [], busy: [232, 233], disputed: [225] };
	const before = scan.pairs(NT, { part: { coils: [], busy: [232, 233] } });
	const after = scan.pairs(NT, { part: part });
	check('without the dispute the flat list puts 225/226 first',
		at(before, 225, 226) === 0, at(before, 225, 226));
	check('with it, 225/226 is not among the first pairs',
		at(after, 225, 226) > 20, at(after, 225, 226));
	check('it is still reached before the pads the part needs',
		at(after, 225, 226) < after.findIndex((x) => x.indexOf(232) >= 0),
		at(after, 225, 226));
	const key = (l) => l.map((x) => Math.min(...x) + ':' + Math.max(...x)).sort().join(' ');
	check('and no pair is lost', key(before) === key(after));
}

group('the harvested pad table');
{
	const pads = require(path.join(__dirname, '..', 'www', 'a', 'ircut-pads.js'));

	const s = pads.forSoc('ssc338q');
	check('the part the report came from is in the table', s.known);
	check('its coils are the pair its wiki row records',
		s.coils.length === 1 && s.coils[0][0] === 23 && s.coils[0][1] === 24,
		JSON.stringify(s.coils));
	check('its reset pad is busy', s.busy.indexOf(10) >= 0, JSON.stringify(s.busy));
	check('its USB enable is busy', s.busy.indexOf(8) >= 0);
	check('neither coil is', s.busy.indexOf(23) < 0 && s.busy.indexOf(24) < 0);

	// The camera spells the part in sysinfo's case, the wiki in its own.
	check('the lookup does not care how the part is spelled',
		pads.forSoc('SSC338Q').known && pads.forSoc('Hi3516Ev300').known);
	// An hi3516ev300 row names pad 63 as a UART line, and a different board
	// with the same part puts a coil there. Coils win, on both boards.
	const ev300 = pads.forSoc('hi3516ev300');
	check('a pad that is a coil on one board is not demoted on another',
		ev300.busy.indexOf(63) < 0, JSON.stringify(ev300.busy));

	// majestic#490: 225 is a coil on the IVG-N8S and the WiFi enable on the
	// Tapo C530WS.
	const nt = pads.forSoc('nt98566');
	check('nt98566 promotes no pair through 225', !nt.coils.some((q) => q.indexOf(225) >= 0),
		JSON.stringify(nt.coils));
	check('and disputes 225 rather than demoting it',
		nt.disputed.indexOf(225) >= 0 && nt.busy.indexOf(225) < 0, JSON.stringify(nt));

	// An unknown part is an ordinary answer, not an error: every caller reads
	// .coils and .busy without testing first.
	const none = pads.forSoc('wharrgarbl');
	check('an unknown part answers with empty lists, not null',
		none && !none.known && none.coils.length === 0 && none.busy.length === 0);
	check('and so does no part at all',
		pads.forSoc('').coils.length === 0 && pads.forSoc(undefined).busy.length === 0);

	// The file is generated; a caller mutating what it hands back would poison
	// the next lookup for the life of the page.
	pads.forSoc('ssc338q').busy.push(999);
	check('what it hands back is a copy',
		pads.forSoc('ssc338q').busy.indexOf(999) < 0);
}

// ---------------------------------------------------------------------------
group('classify: a change, not an absolute');
{
	check('open to closed is a hit', scan.classify(1.0, 0.03) !== null);
	check('closed to open is a hit, the other way',
		scan.classify(0.03, 1.0).opens === true);
	check('a still scene is not a hit', scan.classify(0.05, 0.06) === null);
	check('noise under the bar is not a hit',
		scan.classify(0.4, 0.4 + scan.HIT_DELTA - 0.01) === null);
}

// ---------------------------------------------------------------------------
group('run: it finds the pair, and only the pair');
{
	const c = camera(11, 10);          // 10 high closes, 11 high opens
	scan.run(c.io, scan.pairs(B10), { settleMs: 0 }).then((r) => {
		check('a pair is found', !!r.found, JSON.stringify(r.found));
		check('it is the right one',
			r.pins && Math.min(r.pins.irCutPin1, r.pins.irCutPin2) === 10 &&
			Math.max(r.pins.irCutPin1, r.pins.irCutPin2) === 11, JSON.stringify(r.pins));
		check('and it knows which pad closes it', r.pins.closesWhenHigh === 10, r.pins.closesWhenHigh);
		check('the filter is left CLOSED, which is what daylight wants', c.closed === true);
		return second();
	}).catch((e) => check('run threw: ' + e.message, false));

	function second() {
		group('run: a filter buried deep in the list is still found');
		// Pads 20/21 are nobody's known pair — it has to walk into the
		// adjacent-in-bank tier to reach them.
		const c2 = camera(20, 21);
		return scan.run(c2.io, scan.pairs(B10), { settleMs: 0 }).then((r) => {
			check('found beyond the known-pairs tier',
				r.pins && Math.min(r.pins.irCutPin1, r.pins.irCutPin2) === 20, JSON.stringify(r.pins));
			check('nothing else was reported', r.found.a === 21 || r.found.a === 20);
			return third();
		});
	}

	function third() {
		group('run: both orderings are tried before a pair is dismissed');
		// Starting CLOSED, the closing ordering changes nothing — only the
		// opening one does. A scan that tried one ordering would walk past its
		// own filter.
		const c3 = camera(11, 10, { startClosed: true });
		return scan.run(c3.io, [[10, 11]], { settleMs: 0 }).then((r) => {
			check('a pair whose first ordering is a no-op is still caught', !!r.found);
			const drives = c3.log.filter((l) => l.indexOf('drive') === 0);
			check('both orderings were driven',
				drives.some((l) => l === 'drive 10,11') && drives.some((l) => l === 'drive 11,10'),
				drives.join(' | '));
			return fourth();
		});
	}

	function fourth() {
		group('run: a pad that is not the filter is handed back');
		const c4 = camera(11, 10);
		return scan.run(c4.io, [[30, 31], [11, 10]], { settleMs: 0 }).then((r) => {
			check('the ruled-out pair was released',
				c4.log.indexOf('release 30,31') >= 0, c4.log.slice(0, 6).join(' | '));
			check('and the real pair was still found', !!r.found);
			return fifth();
		});
	}

	function fifth() {
		group('run: nothing found');
		const c5 = camera(70, 71);
		return scan.run(c5.io, [[1, 2], [3, 4]], { settleMs: 0 }).then((r) => {
			check('no pair is reported', r.found === null);
			check('and it says it finished the list', r.done === true);
			return sixth();
		});
	}

	function sixth() {
		group('run: stopping');
		let stop = false;
		const c6 = camera(70, 71);
		const io = Object.assign({}, c6.io, { stopped: () => stop });
		const orig = c6.io.drive;
		io.drive = (a, b) => { if (c6.log.length > 3) stop = true; return orig(a, b); };
		return scan.run(io, scan.pairs(B10), { settleMs: 0 }).then((r) => {
			check('a stop request ends the sweep', r.found === null);
			check('and it does not claim to have finished', r.done === false);
			return seventh();
		});
	}

	function seventh() {
		group('finish: the filter type falls out of one extra trial');
		// Brake-held: floating the pads springs it open, so majestic has to keep
		// them driven for the day position to survive.
		const brake = camera(11, 10);
		return scan.run(brake.io, [[11, 10]], { settleMs: 0 }).then((r) => {
			check('a filter that springs open when floated is brake-held',
				r.pins.brakeHeld === true, String(r.pins.brakeHeld));
			check('a clean finish is marked settled', r.pins.settled === true);
			const latch = camera(11, 10, { latching: true });
			return scan.run(latch.io, [[11, 10]], { settleMs: 0 }).then((r2) => {
				check('one that holds through a float is latching',
					r2.pins.brakeHeld === false, String(r2.pins.brakeHeld));
				// The case the lab camera could not catch. Starting CLOSED makes
				// the hit the OPENING direction, and the classification then has
				// to compare against the picture after the filter is closed
				// again — not against the frame the hit left behind. The bug
				// only ever erred towards brake-held, which is what that camera
				// is, so the fixture agreed with it.
				const latchOpen = camera(11, 10, { latching: true, startClosed: true });
				return scan.run(latchOpen.io, [[11, 10]], { settleMs: 0 }).then((r3) => {
					check('a latching filter found by its OPENING direction is still latching',
						r3.pins.brakeHeld === false, String(r3.pins.brakeHeld));
					const brakeOpen = camera(11, 10, { startClosed: true });
					return scan.run(brakeOpen.io, [[11, 10]], { settleMs: 0 }).then((r4) => {
						check('and a brake-held one found the same way is still brake-held',
							r4.pins.brakeHeld === true, String(r4.pins.brakeHeld));
						// A pad majestic already holds on a coil is braked and
						// kept exported rather than floated, so the filter is
						// never let go of and the classification cannot be made.
						// null, not false: "it holds its position on its own"
						// would be a claim about a pad nothing released (#273).
						const held = camera(11, 10);
						const heldIo = Object.assign({}, held.io, {
							release: (a, b) => held.io.release(a, b)
								.then(() => ({ done: true, floated: false })),
						});
						return scan.run(heldIo, [[11, 10]], { settleMs: 0 }).then((r5) => {
							check('a release that did not float reports no classification',
								r5.pins.brakeHeld === null, String(r5.pins.brakeHeld));
							check('and the pair itself is still reported',
								r5.pins.irCutPin1 === 11 && r5.pins.irCutPin2 === 10);
							check('and the run still settles',
								r5.pins.settled === true);
							return eighth();
						});
					});
				});
			});
		});
	}

	function eighth() {
		group('run: a failed request stops the sweep, a refusal does not');
		// The endpoint guards pads with owners and says so with done:false —
		// skip that pair and carry on. A request that never arrives is a camera
		// that has stopped answering; treating it as "this pair moved nothing"
		// kept the scan firing GPIO writes at a dead camera for the rest of the
		// list and then reported that nothing moved.
		const refused = [];
		const ioRefuse = {
			drive: (a, b) => { refused.push(a + ',' + b); return Promise.resolve({ done: false, error: 'pad is already assigned' }); },
			release: () => Promise.resolve({ done: true }),
			look: () => Promise.resolve(OPEN),
			wait: () => Promise.resolve(),
		};
		return scan.run(ioRefuse, [[1, 2], [3, 4]], { settleMs: 0 }).then((r) => {
			check('a refused pair is skipped and the sweep continues',
				r.found === null && r.done === true, JSON.stringify(r));
			check('both pairs were offered', refused.length >= 2, refused.join(' | '));

			let n = 0;
			const ioDead = {
				drive: () => { n++; return n > 1 ? Promise.reject(new Error('HTTP 502')) : Promise.resolve({ done: true }); },
				release: () => Promise.resolve({ done: true }),
				look: () => Promise.resolve(OPEN),
				wait: () => Promise.resolve(),
			};
			return scan.run(ioDead, [[1, 2], [3, 4], [5, 6], [7, 8]], { settleMs: 0 }).then(
				() => check('a dead camera must not resolve as a finished scan', false),
				(e) => {
					check('the failure reaches the caller', /502/.test(e.message), e.message);
					// Four pairs, two orderings each, would be eight drives if
					// the sweep had carried on regardless.
					check('and the sweep stopped rather than working the list', n <= 2, 'drives=' + n);
					return ninth();
				});
		});
	}

	function ninth() {
		group('finish: an unfinished follow-up is not a clean find');
		// The pair was watched moving the picture, so it stands. Classifying the
		// filter and leaving it closed can still fail, and presenting that as
		// "Found it" would stage a mapping whose filter is sitting open.
		const c = camera(11, 10);
		let n = 0;
		const io = Object.assign({}, c.io, {
			release: (a, b) => { n++; return n > 0 ? Promise.reject(new Error('gone')) : c.io.release(a, b); },
		});
		return scan.run(io, [[11, 10]], { settleMs: 0 }).then((r) => {
			check('the pair is still reported', r.pins && r.pins.irCutPin1 === 11,
				JSON.stringify(r.pins));
			check('but it is not marked settled', r.pins.settled === false,
				String(r.pins.settled));
			return tenth();
		});
	}

	function tenth() {
		group('casualty: the pair that stopped the camera answering');
		const hung = scan.casualty({ boot: 2000, scan: { pins: [47, 48], started: 1900 } });
		check('an actuation predating this boot names both pads',
			hung && hung.pins.join(',') === '47,48', JSON.stringify(hung));
		check('a completed actuation is not a casualty',
			scan.casualty({ boot: 2000, scan: { pins: [47, 48], started: 1900, survived: true } }) === null);
		check('one from this boot is not a casualty',
			scan.casualty({ boot: 2000, scan: { pins: [47, 48], started: 2100 } }) === null);
		check('no journal, no casualty', scan.casualty({ boot: 2000, scan: {} }) === null);

		group('pads the scan is told to leave alone');
		// opts.exclude has carried this whole feature since #273 and had no
		// test at all. It is also now the path the camera's own avoid list
		// arrives by, so it is worth pinning in both positions of a pair.
		const ex = scan.pairs(B10, { exclude: [11] });
		check('an excluded pad is in no pair, either way round',
			ex.every((p) => p[0] !== 11 && p[1] !== 11),
			JSON.stringify(ex.filter((p) => p[0] === 11 || p[1] === 11)));
		check('and the rest of the sweep is still there', ex.length > 100);

		// The camera refuses these itself; the page drops them so a refused
		// pair does not cost a round trip, and so the count it shows is true.
		const av = scan.pairs({ ...B10, avoid: [{ pin: 10, why: 'down' }] }, {});
		check('the camera\u2019s own avoid list is honoured',
			av.every((p) => p[0] !== 10 && p[1] !== 10));
		check('a malformed avoid entry is ignored rather than throwing',
			scan.pairs({ ...B10, avoid: [null, {}, { pin: 'x' }] }, {}).length > 100);

		const pn = scan.pairs({ ...B10, padNow: { 10: 'a serial port', 12: '' } }, {});
		check('a pad the chip says is busy is in no pair, named or not',
			pn.length > 100 && pn.every((p) => ![10, 12].includes(p[0]) && ![10, 12].includes(p[1])));

		group('a range limits which pads may be tried');
		const r = scan.pairs(B10, { only: { from: 16, to: 31 } });
		check('no pad outside the range appears',
			r.every((p) => p[0] >= 16 && p[0] <= 31 && p[1] >= 16 && p[1] <= 31),
			JSON.stringify(r.filter((p) => p[0] < 16 || p[1] > 31).slice(0, 3)));
		check('and pads inside it do', r.length > 0);
		check('the prioritised order survives inside the range',
			r[0][0] >= 16 && r[0][1] >= 16);
		// An empty range must yield nothing, not everything — the failure that
		// would quietly scan the whole chip when somebody asked for two pads.
		check('a range with nothing in it yields no pairs',
			scan.pairs(B10, { only: { from: 900, to: 999 } }).length === 0);
		check('an open-ended range is allowed',
			scan.pairs(B10, { only: { from: 64 } }).every((p) => p[0] >= 64 && p[1] >= 64));
		check('no range at all is the whole chip',
			scan.pairs(B10, {}).length === scan.pairs(B10, { only: undefined }).length);

		group('coming back to a scan that was interrupted');
		const sig = scan.stamp(B10);
		check('the stamp describes the pad layout',
			sig === scan.stamp(B10) && sig !== scan.stamp(banks(9)));

		const list = [[1, 2], [3, 4], [5, 6]];
		check('what is left skips what is done',
			JSON.stringify(scan.remaining(list, ['1:2'])) === '[[3,4],[5,6]]',
			JSON.stringify(scan.remaining(list, ['1:2'])));
		check('and order is preserved, so the likeliest wiring is still first',
			scan.remaining(list, ['3:4'])[0][0] === 1);
		check('a pair keys the same either way round',
			scan.remaining([[2, 1]], ['1:2']).length === 0);

		// The three answers, because they need three different things said.
		const live = { boot: 2000, scan: { pins: [9, 9], started: 2100, survived: true } };
		const wentDown = { boot: 2000, banks: B10.banks, scan: { pins: [47, 48], started: 1900 } };
		check('the camera going down is reported, not asked about',
			scan.resumeVerdict(wentDown, { sig: sig, done: ['1:2'] }, 10).kind === 'down');
		check('the camera staying up means something else cut the run',
			scan.resumeVerdict({ ...live, banks: B10.banks },
				{ sig: sig, done: ['1:2'], inflight: '45:46' }, 10).kind === 'cut');
		check('and it names the pair to offer',
			scan.resumeVerdict({ ...live, banks: B10.banks },
				{ sig: sig, done: ['1:2'], inflight: '45:46' }, 10).pins.join(',') === '45,46');
		check('with nothing wrong there is just work left',
			scan.resumeVerdict({ ...live, banks: B10.banks },
				{ sig: sig, done: ['1:2'] }, 10).kind === 'more');
		check('a finished sweep has nothing to resume',
			scan.resumeVerdict({ ...live, banks: B10.banks },
				{ sig: sig, done: ['1:2'] }, 1) === null);
		// The guard that stops progress from one board being replayed on
		// another, where the same pair numbers mean different pads.
		check('progress measured on another chip is discarded',
			scan.resumeVerdict({ ...live, banks: B10.banks },
				{ sig: 'nonsense', done: ['1:2'], inflight: '45:46' }, 10) === null);
		check('and no stored progress resumes nothing',
			scan.resumeVerdict({ ...live, banks: B10.banks }, null, 10) === null);

		return eleventh();
	}

	// The scan measures which pad opens the filter and which closes it, then
	// files those two facts into majestic's two config keys. The pin map puts a
	// NAME on each of those keys. Nothing made the two agree, and for a release
	// they did not: the map called irCutPin1 the closing coil while the scan
	// correctly filed the opening pad there, so every sentence naming a coil —
	// including the one telling someone which coil a single-pad filter goes on —
	// was inverted (#273).
	//
	// It is invisible by construction. A swapped label renders perfectly and
	// reads plausibly; the only way to know is to watch a camera — with both
	// coils assigned, switching to night raises irCutPin1, and night is the
	// filter swung out of the light path. So the check is written here, where
	// the measurement is, rather than trusted to a reader of either file alone.
	function eleventh() {
		group('the measured pad and the name on its field are one fact');
		const map = require(path.join(__dirname, '..', 'www', 'a', 'ircut-map.js'));
		const label = {};
		map.ROLES.forEach((r) => { label[r.key] = r.label; });
		const c = camera(11, 10);
		return scan.run(c.io, [[11, 10]], { settleMs: 0 }).then((r) => {
			const p = r.pins;
			check('the pad that opens the filter is filed as irCutPin1',
				p.irCutPin1 === p.opensWhenHigh, JSON.stringify(p));
			check('and the pad that closes it as irCutPin2',
				p.irCutPin2 === p.closesWhenHigh, JSON.stringify(p));
			check('so irCutPin1 is the field the map calls the opening coil',
				/opening coil/.test(label.irCutPin1 || ''), label.irCutPin1);
			check('and irCutPin2 the one it calls the closing coil',
				/closing coil/.test(label.irCutPin2 || ''), label.irCutPin2);
			return twelfth();
		});
	}

	// A filter on ONE pad with a spring (majestic#468, measured on an
	// AK3918EV200): `pad` held high swings it out of the light path, let go
	// the spring brings it back. A pulse is two clicks that leave it where it
	// was, so no pair ever moves it. `invert`: held high CLOSES it, and it
	// rests open. hold() lets go on a later turn of the loop, after the scan's
	// look inside the hold, which is the order a camera keeps.
	function spring(pad, opts) {
		opts = opts || {};
		const log = [];
		let held = false;
		const restOpen = !!opts.invert;
		return {
			log: log,
			get open() { return held ? !opts.invert : restOpen; },
			io: {
				drive: (a, b) => { log.push('drive ' + a + ',' + b); return Promise.resolve({ done: true }); },
				release: (a, b) => { log.push('release ' + a + ',' + b); return Promise.resolve({ done: true }); },
				hold: (p) => {
					log.push('hold ' + p);
					if (opts.refuse === p) return Promise.resolve({ hold: p, done: false });
					if (p === pad) held = true;
					return new Promise((r) => setTimeout(() => { held = false; r(HELD); }, 0));
				},
				look: () => Promise.resolve((held ? !opts.invert : restOpen) ? OPEN : CLOSED),
				wait: () => Promise.resolve(),
			},
		};
	}

	function twelfth() {
		group('run: a filter on one pad with a spring is found by holding it (#468)');
		const c = spring(42);
		const list = [[41, 42], [43, 44], [40, 41]];
		return scan.run(c.io, list, { settleMs: 0 }).then((r) => {
			check('the pairs found nothing, as they cannot', !r.found, JSON.stringify(r.found));
			check('the pads were held after the pairs, never before',
				c.log.findIndex((l) => /^hold/.test(l)) > c.log.lastIndexOf('release 40,41'),
				c.log.join(' | '));
			const p = r.pins || {};
			check('pad 42 is the filter, on its own', p.single === true && p.pad === 42, JSON.stringify(p));
			check('...filed as irCutPin1 with nothing on irCutPin2',
				p.irCutPin1 === 42 && p.irCutPin2 === null, JSON.stringify(p));
			check('held high it OPENS, so the polarity is not inverted',
				p.opensWhenHigh === 42 && p.irCutSingleInvert === false, JSON.stringify(p));
			check('a hit is held twice: a change that does not repeat is not the pad\'s',
				c.log.filter((l) => l === 'hold 42').length === 2, c.log.join(' | '));
			check('pads are held in the order the pairs name them',
				c.log.filter((l) => /^hold/.test(l)).slice(0, 2).join(',') === 'hold 41,hold 42',
				c.log.join(' | '));
			check('and the filter is left at rest, closed', c.open === false);
			return thirteenth();
		});
	}

	function thirteenth() {
		group('run: a pad that CLOSES the filter while held is the inverted kind');
		const c = spring(7, { invert: true });
		return scan.run(c.io, [[6, 7]], { settleMs: 0 }).then((r) => {
			const p = r.pins || {};
			check('found, and it closes when high', p.single && p.closesWhenHigh === 7, JSON.stringify(p));
			check('so majestic is told irCutSingleInvert', p.irCutSingleInvert === true, JSON.stringify(p));
			return fourteenth();
		});
	}

	// The history at the top of this file: a pad credited with a change the
	// RELEASE caused. A latching filter on 20/21, which no pair in the list
	// reaches, moves when 20 is held against a pulled-down 21 -- and stays
	// there when 20 is let go. That is not a spring and not one pad.
	function fourteenth() {
		group('run: a hold that moves the filter for good is not a one-pad find');
		const log = [];
		let open = false;
		const io = {
			drive: () => Promise.resolve({ done: true }),
			release: () => Promise.resolve({ done: true }),
			hold: (p) => {
				log.push('hold ' + p);
				if (p === 20) open = true;
				return new Promise((r) => setTimeout(() => r(HELD), 0));
			},
			look: () => Promise.resolve(open ? OPEN : CLOSED),
			wait: () => Promise.resolve(),
		};
		return scan.run(io, [[19, 20], [22, 23]], { settleMs: 0 }).then((r) => {
			check('nothing is reported', !r.pins, JSON.stringify(r.pins));
			check('and the sweep ran to the end', r.done === true);
			return fifteenth();
		});
	}

	function fifteenth() {
		group('run: a change that comes and goes once is not a find');
		let n = 0, held = false;
		const io = {
			drive: () => Promise.resolve({ done: true }),
			release: () => Promise.resolve({ done: true }),
			// Something else in the scene flickered on the first hold of 5.
			hold: (p) => {
				if (p === 5) { n++; held = n === 1; }
				return new Promise((r) => setTimeout(() => { held = false; r(HELD); }, 0));
			},
			look: () => Promise.resolve(held ? OPEN : CLOSED),
			wait: () => Promise.resolve(),
		};
		return scan.run(io, [[5, 6]], { settleMs: 0 }).then((r) => {
			check('one unrepeated change is ruled out', !r.pins, JSON.stringify(r.pins));
			return sixteenth();
		});
	}

	function sixteenth() {
		group('run: a hold the camera refuses is skipped, and the next pad held');
		const c = spring(9, { refuse: 8 });
		return scan.run(c.io, [[8, 9]], { settleMs: 0 }).then((r) => {
			check('8 was refused and 9 still found',
				r.pins && r.pins.pad === 9 && c.log.indexOf('hold 8') >= 0, c.log.join(' | '));
			return seventeenth();
		});
	}

	function seventeenth() {
		group('run: a bridge is still found as a pair, and nothing is held');
		const c = camera(11, 10);
		const held = [];
		c.io.hold = (p) => { held.push(p); return Promise.resolve(HELD); };
		return scan.run(c.io, scan.pairs(B10), { settleMs: 0 }).then((r) => {
			check('the pair', r.pins && !r.pins.single && r.pins.irCutPin2 === 10, JSON.stringify(r.pins));
			check('no pad was held', held.length === 0, held.join(','));
			return eighteenth();
		});
	}

	function eighteenth() {
		group('run: without io.hold there is no one-pad pass');
		const c = spring(42);
		delete c.io.hold;
		return scan.run(c.io, [[41, 42]], { settleMs: 0 }).then((r) => {
			check('nothing found, and the sweep is done', !r.pins && r.done === true, JSON.stringify(r));
			check('singles() takes the pads in the order the pairs name them',
				scan.singles([[11, 10], [10, 12], [3, 4]]).join(',') === '11,10,12,3,4');
			return review1();
		});
	}

	// ---- review of the one-pad pass ------------------------------------

	// A held-out filter that answers each look in turn from a script.
	function scripted(frames, reply) {
		const log = [];
		let k = 0;
		return {
			log: log,
			io: {
				drive: () => Promise.resolve({ done: true }),
				release: () => Promise.resolve({ done: true }),
				hold: (p) => {
					log.push('hold ' + p);
					return new Promise((r) => setTimeout(() => r(reply || HELD), 0));
				},
				look: () => Promise.resolve(frames[Math.min(k++, frames.length - 1)]),
				wait: () => Promise.resolve(),
			},
		};
	}

	function review1() {
		group('review: a camera that answers ?hold= with its pad map has held nothing');
		// What a camera without the hold answers: the pad map, no "done".
		const c = scripted([CLOSED, OPEN, CLOSED, CLOSED, OPEN, CLOSED],
			{ banks: [{ base: 0, n: 8 }], held: [] });
		return scan.run(c.io, [], { settleMs: 0, pads: [1] }).then((r) => {
			check('no find', !r.pins, JSON.stringify(r.pins));
			check('and it is counted as a hold that did not happen',
				r.holds && r.holds.refused === 1 && r.holds.held === 0, JSON.stringify(r.holds));
			return review2();
		});
	}

	function review2() {
		group('review: a snapshot that came back after the hold ended is not "held"');
		// The look is slow: the hold's answer (the release) is in before it.
		const log = [];
		let k = 0;
		const frames = [CLOSED, OPEN, CLOSED];
		const io = {
			drive: () => Promise.resolve({ done: true }),
			release: () => Promise.resolve({ done: true }),
			hold: () => { log.push('hold'); return Promise.resolve(HELD); },
			look: () => new Promise((r) => setTimeout(() => r(frames[Math.min(k++, 2)]), 5)),
			wait: () => Promise.resolve(),
		};
		return scan.run(io, [], { settleMs: 0, pads: [3] }).then((r) => {
			check('no find from a frame taken after the release', !r.pins, JSON.stringify(r.pins));
			check('counted unclear', r.holds && r.holds.unclear === 1, JSON.stringify(r.holds));
			return review3();
		});
	}

	function review3() {
		group('review: a pad that blacks the picture out is not an inverted filter');
		// Bright and IR-coloured at rest, dark while held, back on release --
		// twice. gmin falls 1.0 -> 0 each time, which looks like "closed".
		const c = scripted([OPEN, DARK, OPEN, OPEN, DARK, OPEN]);
		return scan.run(c.io, [], { settleMs: 0, pads: [4] }).then((r) => {
			check('no find', !r.pins, JSON.stringify(r.pins));
			check('the dark frame made it unclear', r.holds && r.holds.unclear === 1, JSON.stringify(r.holds));
			return review4();
		});
	}

	function review4() {
		group('review: a change that mostly stays after the release is not a spring');
		// 0.27 at rest, 0.53 held, 0.51 let go: past the threshold while
		// held, under it after, and nearly all of it still there.
		const c = scripted([at(0.27), at(0.53), at(0.51)]);
		return scan.run(c.io, [], { settleMs: 0, pads: [5] }).then((r) => {
			check('no find', !r.pins, JSON.stringify(r.pins));
			check('and it was held once, not confirmed', c.log.length === 1, c.log.join(','));
			return review5();
		});
	}

	function review5() {
		group('review: each hold is judged against the picture just before it');
		// The scene brightened during the pairs: the pre-sweep frame says
		// 0.03, the resting picture by the holds is 0.20. A spring on 6 takes
		// it to 1.0 and back to 0.20 -- found, though 0.20 is no longer the
		// first frame.
		const c = scripted([CLOSED, at(0.20), OPEN, at(0.20), at(0.20), OPEN, at(0.20)]);
		return scan.run(c.io, [], { settleMs: 0, pads: [6] }).then((r) => {
			check('found on the resting picture it had', r.pins && r.pins.pad === 6, JSON.stringify(r.pins));
			return review6();
		});
	}

	function review6() {
		group('review: Stop after a promising first hold sends no second one');
		const c = spring(42);
		let stop = false;
		c.io.stopped = () => stop;
		const hold = c.io.hold;
		c.io.hold = (p) => { const r = hold(p); stop = true; return r; };
		return scan.run(c.io, [], { settleMs: 0, pads: [42] }).then((r) => {
			check('one hold, and the run reports itself stopped',
				c.log.filter((l) => l === 'hold 42').length === 1 && r.stopped === true && !r.pins,
				c.log.join(' | ') + ' ' + JSON.stringify(r));
			return review7();
		});
	}

	function review7() {
		group('review: the one-pad plan is the camera\'s, not the pair backlog');
		const info = { banks: [{ base: 40, n: 8 }], assigned: [], held: [] };
		check('a range of one pin is one pad to hold, though it makes no pair',
			scan.pairs(info, { only: { from: 42, to: 42 } }).length === 0 &&
			scan.pads(info, { only: { from: 42, to: 42 } }).join(',') === '42');
		const full = scan.pads(info, {});
		check('every eligible pad is in it, in the pairs\' order first',
			full.length === 8 && full.slice().sort((a, b) => a - b).join(',') ===
				'40,41,42,43,44,45,46,47', full.join(','));
		// Resumed with every pair done and 40, 41 held already.
		const c = spring(42);
		return scan.run(c.io, [], { settleMs: 0, pads: full, held: [40, 41] }).then((r) => {
			check('carrying on holds what is left, not nothing',
				r.pins && r.pins.pad === 42 && c.log.indexOf('hold 40') < 0 &&
				c.log.indexOf('hold 41') < 0, c.log.join(' | '));
			const marked = [];
			const c2 = spring(99);
			c2.io.heldDone = (p) => marked.push(p);
			return scan.run(c2.io, [], { settleMs: 0, pads: [1, 2] }).then((r2) => {
				check('a pad the pass is done with is handed back for the record',
					marked.join(',') === '1,2' && r2.done === true, marked.join(','));
				check('resume: every pair done with holds begun is "more", not finished',
					scan.resumeVerdict({ banks: [{ base: 0, n: 8 }] },
						{ sig: '0:8', done: ['1:2'], held: [3] }, 1).kind === 'more');
				return review8();
			});
		});
	}

	function review8() {
		group('review: a hold request that fails stops the run, and is not left unhandled');
		const io = {
			drive: () => Promise.resolve({ done: true }),
			release: () => Promise.resolve({ done: true }),
			hold: () => Promise.reject(new Error('HTTP 500')),
			look: () => Promise.resolve(CLOSED),
			wait: () => Promise.resolve(),
		};
		return scan.run(io, [], { settleMs: 0, pads: [1] }).then(
			() => check('the run rejects', false),
			(e) => check('the run rejects with the failure', /HTTP 500/.test(e.message), e.message))
			.then(() => done());
	}
}
