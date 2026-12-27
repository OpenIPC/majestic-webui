// The IR-cut diagnosis: the decision table, the two colour statistics and the
// probe sequence.
//
// This exists because every part of it fails silently and none of it can be
// reproduced on demand. The decision table renders a confident sentence
// whichever branch it takes, so a wrong branch reads exactly like a right one.
// The statistics produce a plausible number from any frame at all. And the
// probe moves a physical part of the camera — the one bug that matters there is
// a path that forgets to put the filter back, which leaves the camera in the
// state this whole feature exists to warn about, and which you would only find
// by watching a real camera at the moment a fetch happened to fail.
//
// Reproducing any of it for real needs a camera, a filter that moves and
// daylight. Here the frames are built by construction and the I/O is stubbed,
// which is the point.
//
// The thresholds the statistics are compared against were set from a paired
// capture of one scene on a XiongMai 85H50AI, minutes apart, filter open vs
// closed: gmin 1.000 open against 0.03-0.07 closed, magenta excess p25 +0.40
// against -0.11. Those numbers are recorded here rather than the frames — the
// pixels are a picture of somebody's window and this repository is public.
'use strict';

const path = require('path');
const { check, group, done } = require('./assert');

const ic = require(path.join(__dirname, '..', 'www', 'a', 'ircut-check.js'));

// An RGBA buffer of w*h pixels, each filled by px(i) -> [r, g, b].
function frame(w, h, px) {
	const d = new Uint8ClampedArray(w * h * 4);
	for (let i = 0; i < w * h; i++) {
		const c = px(i);
		d[i * 4] = c[0]; d[i * 4 + 1] = c[1]; d[i * 4 + 2] = c[2]; d[i * 4 + 3] = 255;
	}
	return d;
}
const flat = (c) => (w, h) => frame(w, h, () => c);
const near = (a, b, eps) => Math.abs(a - b) <= (eps || 1e-9);

const MAGENTA = [200, 40, 190];   // an open filter in daylight, exaggerated
const GREENY = [40, 200, 40];     // an ordinary scene with foliage in it
const GREY = [128, 128, 128];     // colorToGray night
// Below the DARK floor, so every pixel is discarded and the frame yields no
// usable statistic at all: a lens cap, an unlit scene, a capture caught while
// the filter was still swinging. look() calls it 'none', and 'none' is a frame
// that says nothing rather than a frame that says something different.
const DARK = [5, 5, 5];

const st = (c, w, h) => ic.stats(flat(c)(w || 20, h || 20), w || 20, h || 20);

// ---------------------------------------------------------------------------
group('stats: green as the valley, and magenta excess');
{
	const m = st(MAGENTA);
	check('magenta puts green at the minimum in every pixel', m.gmin === 1, m.gmin);
	// ((200+190)/2 - 40) / ((200+40+190)/3) = 155 / 143.333…
	check('magenta excess is the brightness-normalised (R+B)/2 - G',
		near(m.mex25, 155 / (430 / 3), 1e-9), m.mex25);

	const g = st(GREENY);
	check('a green frame never has green at the minimum', g.gmin === 0, g.gmin);
	check('a green frame has negative magenta excess', g.mex25 < 0, g.mex25);

	const y = st(GREY);
	check('grey trivially satisfies green-is-the-valley', y.gmin === 1, y.gmin);
	check('grey has exactly zero magenta excess', y.mex25 === 0, y.mex25);
}

group('stats: pixels that carry no colour are not counted');
{
	check('a near-black frame yields no usable pixels', st([10, 10, 10]).n === 0);
	check('a clipped frame yields no usable pixels', st([250, 252, 251]).n === 0);
	check('an empty sample reports zeroes, not NaN',
		st([0, 0, 0]).gmin === 0 && st([0, 0, 0]).mex25 === 0);
	// The gate is on the max channel: a dark pixel with one bright channel is
	// still a colour, and dropping it would bias the statistic toward greys.
	const mixed = ic.stats(frame(20, 20, i => (i < 200 ? [200, 40, 190] : [5, 5, 5])), 20, 20);
	check('only the lit half is counted', mixed.n === 200, mixed.n);
	check('and the verdict comes from that half alone', mixed.gmin === 1, mixed.gmin);
}

group('stats: the percentile describes the whole frame, not its loudest part');
{
	// 30% green, 70% magenta. The 25th percentile sits inside the green run,
	// so a magenta object — even a big one — cannot carry the statistic.
	const mixed = ic.stats(
		frame(20, 20, i => (i < 120 ? GREENY : MAGENTA)), 20, 20);
	check('p25 lands in the green run with 30% green', mixed.mex25 < 0, mixed.mex25);
	check('...while the mean would have been positive', mixed.gmin === 0.7, mixed.gmin);

	// The exact boundary, because it is the one worth knowing: p25 crosses
	// into the magenta run the moment green drops below a quarter of the
	// frame. So the percentile alone survives a magenta object up to 75% and
	// no further, and everything above that is held by gmin instead.
	const at75 = ic.stats(frame(20, 20, i => (i < 100 ? GREENY : MAGENTA)), 20, 20);
	check('at exactly 75% magenta the percentile has crossed', at75.mex25 > 0, at75.mex25);
	check('...and gmin is what refuses it', ic.irLook(at75) === false, at75.gmin);
	// Which sets the real limit on the pair: a magenta object has to cover
	// nine tenths of the picture before both statistics agree, and at that
	// point the frame IS a magenta frame.
	const at89 = ic.stats(frame(20, 20, i => (i < 44 ? GREENY : MAGENTA)), 20, 20);
	check('89% magenta is still refused', ic.irLook(at89) === false, at89.gmin);
	const at90 = ic.stats(frame(20, 20, i => (i < 40 ? GREENY : MAGENTA)), 20, 20);
	check('90% magenta is where the pair finally fires', ic.irLook(at90) === true, at90.gmin);
}

// ---------------------------------------------------------------------------
group('irLook needs BOTH statistics, or a night frame fires it');
{
	check('magenta reads as an open filter', ic.irLook(st(MAGENTA)) === true);
	// The regression this pair of conditions exists for: under colorToGray a
	// night frame is R=G=B, so green is the minimum in 100% of pixels and gmin
	// alone would convict a perfectly healthy camera every night.
	check('a colorToGray night frame does NOT read as an open filter',
		ic.irLook(st(GREY)) === false, st(GREY).gmin);
	check('an ordinary frame does not read as an open filter',
		ic.irLook(st(GREENY)) === false);
	check('an ordinary frame reads as coloured', ic.colourLook(st(GREENY)) === true);
	check('a magenta frame does not read as coloured', ic.colourLook(st(MAGENTA)) === false);
	check('a grey frame reads as neither',
		!ic.irLook(st(GREY)) && !ic.colourLook(st(GREY)));
}

group('irLook refuses to answer from a frame with no picture in it');
{
	// The floor is a SHARE of the frame, so the sample's size cannot outvote
	// it. It used to be a count — 200 — against a 14,400-pixel sample, which
	// let 1.4% of a frame speak for all of it: the thing the count's own
	// comment said must never happen.
	const mostlyDark = ic.stats(
		frame(160, 90, i => (i < 1440 ? MAGENTA : DARK)), 160, 90);
	check('a tenth of the frame lit is enough pixels to count',
		mostlyDark.n === 1440, mostlyDark.n);
	check('...and still no verdict either way',
		!ic.irLook(mostlyDark) && !ic.colourLook(mostlyDark), mostlyDark.lit);
	// Where the line is: half the frame lit is a frame, and it answers.
	const half = ic.stats(frame(160, 90, i => (i % 2 ? MAGENTA : DARK)), 160, 90);
	check('half a frame of magenta does read as an open filter',
		ic.irLook(half) === true, half.lit);

	// THE REGRESSION, and it is the whole of #492. A camera with no
	// illumination shows a black picture at night, and a black picture is not
	// black: it is the sensor's noise floor with the white-balance gains on
	// it, a few counts of red and blue above green. The magenta excess is
	// normalised by the pixel's own brightness, so those few counts ARE a
	// magenta frame at a luminance of 21 — 0.23 against a bar of 0.15 — and
	// green is the minimum in every pixel of it. Both statistics fired, on a
	// picture its owner would describe as completely black, and the dashboard
	// warned that the IR-cut filter was open. It could not be dismissed
	// because nothing about it was dismissible: it was wrong.
	const NOISE = [24, 18, 22];
	const noise = st(NOISE);
	check('a noise floor puts green at the minimum everywhere',
		noise.gmin === 1, noise.gmin);
	check('...and clears the magenta bar on three counts of imbalance',
		noise.mex25 >= 0.15, noise.mex25);
	check('...and is refused anyway, because none of it is lit',
		ic.irLook(noise) === false && ic.look(noise) === 'none', noise.lit);
}

// ---------------------------------------------------------------------------
group('verdict: four outcomes, and the fourth is "could not look"');
{
	const open = st(MAGENTA), colour = st(GREENY), grey = st(GREY);
	check('closed in day, open at night is correct',
		ic.verdict(colour, open).id === 'ok');
	check('open in day is wired backwards',
		ic.verdict(open, colour).id === 'inverted');
	check('magenta in both positions is stuck open',
		ic.verdict(open, open).id === 'stuck-open');
	check('coloured in both positions is stuck closed',
		ic.verdict(colour, colour).id === 'stuck-closed');
	// Two grey frames differ in nothing measurable. Calling that "stuck" would
	// convict a camera on a test that could not see, which is the one verdict
	// this must never reach.
	check('two mono frames reach no verdict',
		ic.verdict(grey, grey).id === 'unclear');
	check('a dark frame reaches no verdict',
		ic.verdict(st([8, 8, 8]), st([8, 8, 8])).id === 'unclear');
	check('only "ok" is not a fault', ic.verdict(colour, open).level === 'ok' &&
		ic.verdict(open, colour).level === 'danger');

	// A filter that will not move is often a CONFIGURATION, not a wire. With
	// two coils assigned the camera pulses the pair and then releases both
	// pads — right for a filter with two windings, and wrong for a board where
	// one pad's level IS the position, because the release then parks it in the
	// same place whichever direction was asked for. Day and night settle
	// together and the test sees one picture twice.
	//
	// That was a reporter's camera, and the old wording sent him to "check
	// which pads the two coils are connected to" — the one thing that was not
	// wrong. He spent days on it.
	const stuck2 = ic.verdict(open, open, { twoCoil: true });
	check('a stuck filter with two coils assigned names the one-pad case',
		/one pad|second pad/i.test(stuck2.detail), stuck2.detail);
	check('and gives the test that settles it',
		/by hand/i.test(stuck2.detail), stuck2.detail);
	check('and the action, on the control that carries it',
		/pin map/i.test(stuck2.detail), stuck2.detail);
	// Still the same fault, so it must not be softened into advice.
	check('without losing the verdict itself',
		stuck2.id === 'stuck-open' && stuck2.level === 'danger');

	// Stuck CLOSED is the same cause and the same fix. It is also the one that
	// looks perfect until nightfall, so it must not be the branch that misses
	// the explanation.
	const shut2 = ic.verdict(colour, colour, { twoCoil: true });
	check('stuck closed carries the same explanation',
		/one pad|second pad/i.test(shut2.detail), shut2.detail);

	// With one coil assigned there is no pair to blame, and the two-coil
	// paragraph would be nonsense. Nothing about releasing a pair may appear.
	const stuck1 = ic.verdict(open, open, { twoCoil: false });
	check('a one-coil camera is not told about releasing a pair',
		!/releases both|second pad/i.test(stuck1.detail), stuck1.detail);
	check('it is pointed at its single pad instead',
		/which pad the coil/i.test(stuck1.detail), stuck1.detail);
	check('and no options at all behaves as one coil',
		ic.verdict(open, open).detail === stuck1.detail);

	// The wording only ever rides on a stuck verdict: a working filter must not
	// be handed a paragraph about boards it is not.
	check('a correct verdict says nothing about pads',
		!/second pad|pin map/i.test(ic.verdict(colour, open, { twoCoil: true }).detail));
	check('nor does an unclear one',
		!/second pad/i.test(ic.verdict(grey, grey, { twoCoil: true }).detail));
}

// ---------------------------------------------------------------------------
group('probe: the sequence, and which frame was the day one');
{
	const io = (opts) => {
		const log = [];
		const base = {
			log: log,
			snap: function () { log.push('snap'); return Promise.resolve(opts.frames.shift()); },
			toggle: function () { log.push('toggle'); return Promise.resolve(1); },
			wait: function () { log.push('wait'); return Promise.resolve(); },
			settleMs: 0,
		};
		return Object.assign(base, opts.over || {});
	};

	const a = io({ frames: [st(GREENY), st(MAGENTA)] });
	ic.probe(a, 0).then(r => {
		check('starting closed: coloured then magenta is correct wiring',
			r.verdict.id === 'ok', r.verdict.id);
		check('the filter is put back', a.log.join(',') === 'snap,toggle,wait,snap,toggle',
			a.log.join(','));

		// Same two frames, opposite starting position: the SECOND capture is
		// the day one now, so the identical pair must reach the opposite
		// verdict. Reading the order instead of the state is the bug here.
		const b = io({ frames: [st(GREENY), st(MAGENTA)] });
		return ic.probe(b, 1).then(r2 => {
			check('starting open: the same pair is wired backwards',
				r2.verdict.id === 'inverted', r2.verdict.id);
		});
	}).then(() => {
		// A snapshot that fails after the filter has moved is exactly when a
		// naive implementation walks away leaving the camera open.
		const c = io({
			frames: [st(GREENY)],
			over: { snap: null },
		});
		let n = 0;
		c.snap = function () {
			c.log.push('snap');
			return ++n === 1 ? Promise.resolve(st(GREENY))
				: Promise.reject(new Error('camera busy'));
		};
		return ic.probe(c, 0).then(
			() => check('a failed second snapshot must not resolve', false),
			() => {
				check('a failed second snapshot still puts the filter back',
					c.log.join(',') === 'snap,toggle,wait,snap,toggle', c.log.join(','));
			});
	}).then(() => {
		// The mirror image: the toggle itself failed, so nothing moved and a
		// "restore" would be the thing that moves it.
		const d = io({ frames: [st(GREENY)] });
		d.toggle = function () { d.log.push('toggle'); return Promise.reject(new Error('no')); };
		return ic.probe(d, 0).then(
			() => check('a failed toggle must not resolve', false),
			() => check('a toggle that never moved is not "restored"',
				d.log.join(',') === 'snap,toggle', d.log.join(',')));
	}).then(() => {
		const e = io({ frames: [st(GREENY)] });
		e.snap = function () { e.log.push('snap'); return Promise.reject(new Error('no')); };
		return ic.probe(e, 0).then(
			() => check('a failed first snapshot must not resolve', false),
			() => check('a failed first snapshot touches nothing',
				e.log.join(',') === 'snap', e.log.join(',')));
	}).then(next5);

	function next5() {
		group('probe: where the filter started is read, not assumed');
		// The caller's guess is the 2s heartbeat's last sample, which can be
		// absent or stale. Which capture is the DAY one turns on it, so a wrong
		// answer does not mis-word the verdict — it swaps the two frames and
		// calls correct wiring backwards.
		const frames = [st(MAGENTA), st(GREENY)];   // open first, then closed
		const mk = (live) => ({
			snap: () => Promise.resolve(frames.shift()),
			toggle: () => Promise.resolve(1),
			wait: () => Promise.resolve(),
			state: () => Promise.resolve(live),
			settleMs: 0,
		});
		// Camera says it started OPEN, so the SECOND capture is the day one:
		// coloured in day, magenta at night = correct.
		return ic.probe(mk(1), 0).then((r) => {
			check('the live reading decides, not the caller\'s guess',
				r.verdict.id === 'ok', r.verdict.id);
			// Same frames, same wrong guess, but no live reading available:
			// the guess is all there is and the verdict flips.
			const f2 = [st(MAGENTA), st(GREENY)];
			const io2 = {
				snap: () => Promise.resolve(f2.shift()),
				toggle: () => Promise.resolve(1),
				wait: () => Promise.resolve(),
				settleMs: 0,
			};
			return ic.probe(io2, 0).then((r2) => {
				check('with no live reading the caller\'s guess is the fallback',
					r2.verdict.id === 'inverted', r2.verdict.id);
				// A camera that cannot answer must not abort the test.
				const f3 = [st(GREENY), st(MAGENTA)];
				const io3 = {
					snap: () => Promise.resolve(f3.shift()),
					toggle: () => Promise.resolve(1),
					wait: () => Promise.resolve(),
					state: () => Promise.reject(new Error('down')),
					settleMs: 0,
				};
				return ic.probe(io3, 0).then((r3) => {
					check('a failed state read falls back rather than throwing',
						r3.verdict.id === 'ok', r3.verdict.id);
					return next6();
				});
			});
		});
	}

	function next6() {
		group('probe: a restore that failed is part of the answer');
		// The filter has been moved. If it cannot be moved back, the camera is
		// sitting in the wrong position RIGHT NOW — on a board that holds its
		// filter electrically, that is daylight rendered magenta. Reporting
		// "wired correctly" and nothing else would be a lie of omission.
		let n = 0;
		const io = {
			snap: () => Promise.resolve(n++ === 0 ? st(GREENY) : st(MAGENTA)),
			toggle: () => (n >= 2 ? Promise.reject(new Error('busy')) : Promise.resolve(1)),
			wait: () => Promise.resolve(),
			state: () => Promise.resolve(0),
			settleMs: 0,
		};
		return ic.probe(io, 0).then((r) => {
			check('the verdict still comes back', r.verdict.id === 'ok', r.verdict.id);
			check('but the failed restore is reported', r.restored === false, String(r.restored));
			// The happy path must say so too, or the caller cannot tell the
			// difference between "restored" and "never asked".
			// A filter that MOVES, so one toggle happens and a real restore is
			// owed. (Two identical frames no longer take this path: they are
			// the ambiguous case and get a third trial, which comes back to an
			// even number of moves and nothing to put back.)
			const f = [st(GREENY), st(MAGENTA)];
			const ok = {
				snap: () => Promise.resolve(f.shift()),
				toggle: () => Promise.resolve(1),
				wait: () => Promise.resolve(),
				state: () => Promise.resolve(0),
				settleMs: 0,
			};
			return ic.probe(ok, 0).then((r2) => {
				check('a successful restore is reported as such', r2.restored === true);
				next7();
			});
		});
	}

	function next7() {
		group('probe: two agreeing frames are not a stuck filter yet');
		// The camera keeps a RECORD of where the filter is; nothing on it can
		// see the filter. Change which pads the coils are on and that record
		// survives, describing a position reached under the old assignment — so
		// the next drive to the "other" position can put the pads exactly where
		// the filter already is. Nothing moves, both captures match, and the
		// old code called that a stuck solenoid on correct wiring.
		//
		// Reproduced on an hi3516ev300 before this existed, and the wording it
		// produced is the wording a reporter sent in.
		const mk = (frames, live) => {
			const f = frames.slice();
			const log = [];
			return {
				log: log,
				snap: () => { log.push('snap'); return Promise.resolve(f.shift()); },
				toggle: () => { log.push('toggle'); return Promise.resolve(1); },
				wait: () => Promise.resolve(),
				state: () => Promise.resolve(live),
				settleMs: 0,
			};
		};

		// Started open with the camera saying DAY. First drive goes to night =
		// open, where it already is, so frames 1 and 2 match. The third drive
		// closes it.
		const a = mk([st(MAGENTA), st(MAGENTA), st(GREENY)], 0);
		return ic.probe(a, 0).then((ra) => {
			check('a filter that only looked stuck is judged on the extra trial',
				ra.verdict.id === 'ok', ra.verdict.id);
			check('and the caller is told the camera had lost track of it',
				ra.resynced === true, String(ra.resynced));
			// Two moves put the record back where it began AND the filter now
			// genuinely matches it, so there is nothing to put back. A third
			// move here would leave daylight magenta.
			check('two moves need no restore',
				a.log.join(',') === 'snap,toggle,snap,toggle,snap', a.log.join(','));

			// The same shape the other way up: the record said night, the
			// filter was closed.
			const b = mk([st(GREENY), st(GREENY), st(MAGENTA)], 1);
			return ic.probe(b, 1).then((rb) => {
				check('and the same holds starting from the night position',
					rb.verdict.id === 'ok', rb.verdict.id);
				check('resynced there too', rb.resynced === true);

				// A filter that really is stuck: three frames, no change. The
				// verdict stands, and it is the one the operator needs.
				const c = mk([st(MAGENTA), st(MAGENTA), st(MAGENTA)], 0);
				return ic.probe(c, 0).then((rc) => {
					check('a filter that never moves is still reported stuck',
						rc.verdict.id === 'stuck-open', rc.verdict.id);
					check('and is NOT claimed to have been resynced',
						rc.resynced === false, String(rc.resynced));
					check('the extra trial was actually taken',
						c.log.join(',') === 'snap,toggle,snap,toggle,snap',
						c.log.join(','));

					// Stuck closed is the same case and must not be skipped:
					// it is the one that looks fine until nightfall.
					const d = mk([st(GREENY), st(GREENY), st(GREENY)], 0);
					return ic.probe(d, 0).then((rd) => {
						check('a filter stuck closed gets the extra trial too',
							rd.verdict.id === 'stuck-closed', rd.verdict.id);
						check('and no resync is claimed', rd.resynced === false);

						// An ordinary decisive pair must NOT pay for an extra
						// move: the filter is physical and every trial is wear.
						const e = mk([st(GREENY), st(MAGENTA)], 0);
						return ic.probe(e, 0).then((re) => {
							check('a decisive pair takes no third frame',
								re.verdict.id === 'ok', re.verdict.id);
							check('and moves the filter exactly twice',
								e.log.join(',') === 'snap,toggle,snap,toggle',
								e.log.join(','));
							check('reporting no resync', re.resynced === false);
							return next8();
						});
					});
				});
			});
		});
	}

	function next8() {
		group('probe: the extra trial must not be believed on an unreadable frame');
		// look() maps a frame it cannot read to 'none', and 'none' differs from
		// 'open' without saying anything. Counting that as movement would
		// announce that the filter works and the camera is back in step on the
		// strength of a frame nobody could read — the one thing this file exists
		// not to do.
		const mk = (frames, live) => {
			const f = frames.slice();
			const log = [];
			return {
				log: log,
				snap: () => { log.push('snap'); return Promise.resolve(f.shift()); },
				toggle: () => { log.push('toggle'); return Promise.resolve(1); },
				wait: () => Promise.resolve(),
				state: () => Promise.resolve(live),
				settleMs: 0,
			};
		};
		// probe() has TWO verdict() calls — the ordinary one and the one after
		// the extra trial — and the configuration has to reach both, or a
		// genuinely stuck filter found the long way round loses the paragraph
		// that names its likeliest cause. That second call is the one a stuck
		// camera actually lands on, since a stuck pair is exactly what sends it
		// down the extra trial.
		const t = mk([st(MAGENTA), st(MAGENTA), st(MAGENTA)], 0);
		return ic.probe(t, 0, { twoCoil: true }).then((rt) => {
			check('a stuck verdict reached through the extra trial keeps the ' +
				'two-coil explanation',
				/second pad/i.test(rt.verdict.detail), rt.verdict.detail);
			return unreadable();
		});

		function unreadable() {
		// DARK is what a lens cap, a night scene or a capture caught mid-swing
		// gives: too few usable pixels for either statistic to mean anything.
		const a = mk([st(MAGENTA), st(MAGENTA), st(DARK)], 0);
		return ic.probe(a, 0).then((ra) => {
			check('an unreadable third frame claims no resync',
				ra.resynced === false, String(ra.resynced));
			// And it must not leave the earlier "stuck" standing either: that
			// reading rests on the very assumption this trial went to test, and
			// the trial came back unreadable.
			check('and answers that it could not tell',
				ra.verdict.id === 'unclear', ra.verdict.id);

			// A third snapshot that FAILS after the second toggle. The record is
			// back where it began so restore() correctly drives nothing — but in
			// the out-of-step case the first drive moves nothing and the second
			// moves the filter, so it is NOT where it started and the caller
			// must be told how many drives went out.
			const f = [st(MAGENTA), st(MAGENTA)];
			let n = 0;
			const b = {
				log: [],
				snap: function () {
					b.log.push('snap');
					return ++n <= 2 ? Promise.resolve(f.shift())
						: Promise.reject(new Error('camera busy'));
				},
				toggle: function () { b.log.push('toggle'); return Promise.resolve(1); },
				wait: () => Promise.resolve(),
				state: () => Promise.resolve(0),
				settleMs: 0,
			};
			return ic.probe(b, 0).then(
				() => check('a failed third snapshot must not resolve', false),
				(err) => {
					check('the failure carries how many drives went out',
						err.moves === 2, String(err.moves));
					check('and no restore was attempted on an even count',
						b.log.join(',') === 'snap,toggle,snap,toggle,snap',
						b.log.join(','));
					// The mirror: nothing was driven at all, so the caller may
					// say so.
					const c = {
						log: [],
						snap: function () {
							c.log.push('snap');
							return Promise.reject(new Error('no camera'));
						},
						toggle: function () { c.log.push('toggle'); return Promise.resolve(1); },
						wait: () => Promise.resolve(),
						state: () => Promise.resolve(0),
						settleMs: 0,
					};
					return ic.probe(c, 0).then(
						() => check('a failed first snapshot must not resolve', false),
						(e2) => {
							check('a run that drove nothing reports no moves',
								!e2.moves, String(e2.moves));
							return failingSecondToggle();
						});
				});
		});
		}

		// The extra trial lives inside a .then handler, and a handler's own
		// rejection is NOT caught by the onRejected argument of that same .then.
		// Written that way, a toggle failing mid-trial sailed past the restore
		// and left the filter wherever the last drive put it — which is the one
		// outcome probe() is written around. A trailing .catch is what makes the
		// restore cover the whole sequence rather than its first half.
		function failingSecondToggle() {
			const f = [st(MAGENTA), st(MAGENTA)];
			let t = 0;
			const d = {
				log: [],
				snap: function () { d.log.push('snap'); return Promise.resolve(f.shift()); },
				toggle: function () {
					d.log.push('toggle');
					// Only the trial's own second drive fails; the restore that
					// follows must still be attempted, and must succeed.
					return ++t === 2 ? Promise.reject(new Error('pads busy'))
						: Promise.resolve(1);
				},
				wait: () => Promise.resolve(),
				state: () => Promise.resolve(0),
				settleMs: 0,
			};
			return ic.probe(d, 0).then(
				() => check('a failed second toggle must not resolve', false),
				(err) => {
					check('a toggle failing inside the extra trial still restores',
						d.log.join(',') === 'snap,toggle,snap,toggle,toggle',
						d.log.join(','));
					check('and the odd move count is what asked for that restore',
						err.moves === 1, String(err.moves));
					runRest();
				});
		}
	}
}

// ---------------------------------------------------------------------------
function runRest() {
	group('diagnose: the missing pin is the headline');
	{
		const f = ic.diagnose({}, null, null);
		check('an empty nightMode reports no-pins', f[0].id === 'no-pins', f[0] && f[0].id);
		check('and reports it as a fault', f[0].level === 'danger');
		check('with nothing to add about a monitor that is off',
			f.filter(x => /^(auto-active|auto-retired)$/.test(x.id)).length === 0);
	}

	group('diagnose: GPIO 0 is a pin, not an absence');
	{
		// Several XM boards in the wiki use GPIO 0. Testing a pin for
		// truthiness would report a correctly configured camera as broken.
		const f = ic.diagnose({ irCutPin1: 0, irCutPin2: 1 }, null, null);
		check('pin 0 counts as configured',
			f.filter(x => x.id === 'no-pins').length === 0, JSON.stringify(f.map(x => x.id)));
		check('a single-pin board is not a fault either',
			ic.diagnose({ irCutPin1: 8 }, null, null)
				.filter(x => x.id === 'no-pins').length === 0);
	}

	group('diagnose: one coil is a mode, not half a fault');
	{
		// majestic drives a single assigned pad as a LEVEL rather than as half
		// of an H-bridge, so one coil is a working configuration on a board
		// wired for it — and a coil left carrying current on a board that is
		// not. Nothing here can tell those two boards apart, which is why this
		// is stated rather than judged, and why it is `info`: the dashboard
		// drops that level, and a single-pin board would otherwise wear an
		// undismissable banner for ever (#273).
		const one = ic.diagnose({ irCutPin1: 11 }, null, null);
		const f = one.filter(x => x.id === 'single-coil')[0];
		check('one assigned coil says so', !!f, JSON.stringify(one.map(x => x.id)));
		check('as an observation, not a fault', f && f.level === 'info');
		check('it names the switch that picks which level is night',
			f && /Single IRcut is inverted/.test(f.detail));
		// The pad majestic single-pins is irCutPin1, which is the OPENING coil
		// — it raises it for night. Both of these read the other way round for
		// a release, and nothing caught it because the labels are only text
		// (#273).
		check('and it is the opening coil that is named as the assigned one',
			f && /Only the opening coil is assigned/.test(f.detail), f && f.detail);
		check('and says what it does to a filter that has two coils',
			f && /carrying current/.test(f.detail));
		check('both coils assigned says nothing',
			!ic.diagnose({ irCutPin1: 11, irCutPin2: 10 }, null, null)
				.some(x => x.id === 'single-coil'));

		// The closing coil on its own drives nothing at all — majestic returns
		// early without the opening coil's pad, which is the one it raises for
		// night — so it is the same fault. But "nothing is connected to the
		// filter" is a plain untruth on a camera where something is, and the
		// sentence has to name what is missing.
		const half = ic.diagnose({ irCutPin2: 10 }, null, null);
		check('the closing coil alone is still the no-pins fault',
			half[0].id === 'no-pins' && half[0].level === 'danger',
			JSON.stringify(half.map(x => x.id)));
		check('and not a single-coil observation',
			!half.some(x => x.id === 'single-coil'));
		check('it does not claim nothing is connected',
			!/Nothing is connected/.test(half[0].detail), half[0].detail);
		check('it names the coil that is missing instead',
			/opening coil/.test(half[0].detail), half[0].detail);
	}

	group('only a filter the camera can drive is a configured one');
	{
		// The opening coil is what majestic returns early without, so a camera
		// holding only the other one moves nothing and gets the same banner.
		// Asking about EITHER coil was wrong and had a visible cost while the
		// Dashboard still offered a dismissal: it made that button unusable on
		// the very camera showing the banner (#273).
		const raised = (nm) =>
			ic.diagnose(nm, null, null).some((f) => f.id === 'no-pins');
		check('nothing assigned raises it', raised({}) === true);
		check('the opening coil settles it', raised({ irCutPin1: 11 }) === false);
		check('the closing coil alone does not', raised({ irCutPin2: 10 }) === true);
		check('pad 0 is a pad here too', raised({ irCutPin1: 0 }) === false);
	}

	group('a filter the motor chip moves is a driven one (OpenIPC/majestic#405)');
	{
		// The Reolink E340's pan/tilt chip drives its IR-cut coil, and the
		// camera moves it there at each switch of day and night. No pin says
		// so; the motor driver's capability line does, with " ircut=night".
		const LINE = 'actuator=ms32006 pulse=500 state=ready verbs=up,down,left,right,stop,day,night ' +
			'speeds=1-100 steps=1 ircut=night position=1 presets=1-32';
		const PELCO = 'actuator=pelco-d port=/dev/ttyAMA0 speed=9600 addr=1 pulse=500 ' +
			'state=ready verbs=up,down,left,right,tele,wide,near,far,stop,day,night';
		const ids = (nm, caps, sample, pic) =>
			ic.diagnose(nm, sample || null, null, pic || null, null, caps).map(f => f.id);
		check('the token is read as a whole word',
			ic.motorDriven(LINE) && ic.motorDriven('ircut=night') &&
			!ic.motorDriven('xircut=night') && !ic.motorDriven('ircut=nightly') &&
			!ic.motorDriven('ircut=day'));
		check('nothing but a string is a line', !ic.motorDriven(null) &&
			!ic.motorDriven(undefined) && !ic.motorDriven(''));
		// day and night on the line are not the token: a Pelco lens carries
		// them as aux commands to its MCU, which may move no filter at all.
		check('day and night among the verbs are not the token', !ic.motorDriven(PELCO));
		check('with the token, no pins is not "cannot move"',
			!ids({}, LINE).includes('no-pins'), JSON.stringify(ids({}, LINE)));
		check('nor is the closing coil alone',
			!ids({ irCutPin2: 10 }, LINE).includes('no-pins'));
		check('a Pelco line still gets the finding',
			ids({}, PELCO)[0] === 'no-pins');
		check('so does a camera that said it has no motor driver',
			ids({}, '')[0] === 'no-pins');
		check('a camera not yet asked is not accused',
			!ids({}, null).includes('no-pins'));
		check('and left out, the pins decide as before', ids({}, undefined)[0] === 'no-pins');
		check('one coil is a pad fact: no single-coil observation for the motor',
			!ids({}, LINE).includes('single-coil'));
		check('nor a parked-pins sentence about pins nobody set',
			!ids({ irCut: 'off' }, LINE).includes('ircut-parked'));

		// The picture checks keep working: the filter is driven, so a picture
		// that looks open in daylight is a reason to look.
		const day = { night: 0, ircut: 0 };
		const open = { look: 'open', streak: ic.PIC_STREAK };
		const pic = ic.diagnose({}, day, null, open, null, LINE)
			.filter(f => f.id === 'picture-open')[0];
		check('an open-looking picture is still reported', !!pic,
			JSON.stringify(ids({}, LINE, day, open)));
		check('without sending anyone to a test that pulses pads it has not got',
			pic && !/run the IR-cut test/.test(pic.detail) && /night and back/.test(pic.detail),
			pic && pic.detail);
		const manualPic = ic.diagnose({ irCut: 'manual' }, day, null, open, null, LINE)
			.filter(f => f.id === 'picture-open')[0];
		check('a filter set not to follow day and night is not sent to switch them',
			manualPic && !/night and back/.test(manualPic.detail), manualPic && manualPic.detail);
		check('and not before the line is in: no pins, no claim that they are set',
			!ids({}, null, day, open).includes('picture-open'));
		// Driven, so the rest of the table applies: dusk does not move a
		// filter whose camera is switched by hand.
		check('the manual-only observation applies',
			ids({ lightMonitor: false }, LINE).includes('manual-only'));
		check('and the opening pin, where there is one, still decides alone',
			ids({ irCutPin1: 11 }, LINE).includes('single-coil'));
	}

	group('motorLine: what a reply says about the motor driver');
	{
		check('a 200 is the line', ic.motorLine(200, 'a=b ircut=night') === 'a=b ircut=night');
		check('404 is a camera with no motor', ic.motorLine(404, 'x') === '');
		check('503 is a camera with no driver loaded', ic.motorLine(503, 'x') === '');
		check('anything else is not knowing', ic.motorLine(500, 'x') === null &&
			ic.motorLine(0, '') === null && ic.motorLine(200, undefined) === null);
	}

	group('diagnose: a switch that is doing nothing says so');
	{
		const both = ic.diagnose(
			{ irCutPin1: 11, irCutPin2: 10, irCutSingleInvert: true }, null, null);
		const f = both.filter(x => x.id === 'invert-inert')[0];
		check('the invert switch is called out when both coils are assigned',
			!!f, JSON.stringify(both.map(x => x.id)));
		check('as an observation, not a fault', f && f.level === 'info');
		check('and it names the coil a single-pad filter goes on',
			f && /opening coil/.test(f.detail));
		check('one coil assigned IS the mode, so nothing is inert',
			!ic.diagnose({ irCutPin1: 11, irCutSingleInvert: true }, null, null)
				.some(x => x.id === 'invert-inert'));
		check('and with the switch off there is nothing to say',
			!ic.diagnose({ irCutPin1: 11, irCutPin2: 10 }, null, null)
				.some(x => x.id === 'invert-inert'));
	}

	group('diagnose: the light monitor');
	{
		// The daemon says who decides via night_mode_source (sample.src).
		// Source 4 is automatic mode running and is an observation; source 0
		// is the SoC declining to answer, which is a fault with a way out.
		// Anything else — including no sample at all — is not knowing, and
		// carries no finding: the Dashboard passes null while the heartbeat
		// is down and passed a sample with no src at all until #325, so the
		// old third arm accused every working automatic camera of having
		// nothing to watch.
		check('a monitor nothing has reported on yet says nothing',
			!ic.diagnose({ irCutPin1: 11, lightMonitor: true }, null, null)
				.some(x => /^(auto-active|auto-retired)$/.test(x.id)));
		check('...and no finding claims the firmware is too old for it',
			!ic.diagnose({ irCutPin1: 11, lightMonitor: true },
				{ night: 0, ircut: 0, light: 0, src: null }, null)
				.some(x => /firmware/.test(x.detail || '')));
		check('pins wired but no monitor is only an observation',
			ic.diagnose({ irCutPin1: 11 }, null, null)
				.some(x => x.id === 'manual-only' && x.level === 'info'));
		// But not about a filter nobody can drive. That observation offers the
		// API as the thing moving the filter instead of dusk, and a filter set
		// to off is not the API's to move either — so on a parked filter it
		// contradicted the finding printed directly above it (#555).
		const parkedManual = ic.diagnose({ irCutPin1: 11, irCut: 'off' },
			null, null);
		check('...but a parked filter is not offered the API as a way out',
			!parkedManual.some(x => x.id === 'manual-only'),
			parkedManual.map(x => x.id).join(', '));
		check('...while still saying it is switched off',
			parkedManual.some(x => x.id === 'ircut-parked'));
		check('manual mode is still driveable, so it keeps the observation',
			ic.diagnose({ irCutPin1: 11, irCut: 'manual' }, null, null)
				.some(x => x.id === 'manual-only'));
		const auto = ic.diagnose({ irCutPin1: 11, lightMonitor: true },
			{ night: 0, ircut: 0, light: 0, src: 4 }, null);
		check('an automatic monitor is an observation, not a fault',
			auto.some(x => x.id === 'auto-active' && x.level === 'info') &&
			!auto.some(x => /^(auto-retired|threshold-half)$/.test(x.id)));
		// A string "true" reaches here from a hand-edited majestic.yaml.
		check('lightMonitor as a string still counts as on',
			ic.diagnose({ irCutPin1: 11, lightMonitor: 'true' },
				{ night: 0, ircut: 0, light: 0, src: 4 }, null)
				.some(x => x.id === 'auto-active'));
		check('a monitor the SoC could not feed is flagged as retired',
			ic.diagnose({ irCutPin1: 11, lightMonitor: true },
				{ night: 0, ircut: 0, light: 0, src: 0 }, null)
				.some(x => x.id === 'auto-retired' && x.level === 'warning'));
		check('a sensor pin is neither of those',
			!ic.diagnose({ irCutPin1: 11, lightMonitor: true, lightSensorPin: 66 },
				{ night: 0, ircut: 0, light: 0, src: 1 }, null)
				.some(x => /^(auto-active|auto-retired)$/.test(x.id)));
		check('nor is a threshold pair',
			!ic.diagnose({ irCutPin1: 11, lightMonitor: true,
				minThreshold: 1500, maxThreshold: 4000 },
			{ night: 0, ircut: 0, light: 0, src: 2 }, null)
				.some(x => /^(auto-active|auto-retired)$/.test(x.id)));

		// One threshold is a half-finished configuration, and the camera
		// answers it by setting up no monitor at all rather than falling
		// through to automatic mode. It then reports source 0 — the SAME
		// number a camera whose SoC has no exposure to offer reports, which
		// is what made this branch accuse the SoC and tell the owner to go
		// and wire a daylight sensor, on a camera whose exposure gauges were
		// working perfectly (#370). Settled from the configuration, which
		// knows which of the two it is, before the gauge is consulted.
		const halfHi = ic.diagnose(
			{ irCutPin1: 11, lightMonitor: true, maxThreshold: 14000 },
			{ night: 0, ircut: 0, light: 0, src: 0 }, null);
		check('one threshold alone is called out as half-finished',
			halfHi.some(x => x.id === 'threshold-half' && x.level === 'warning'));
		check('...and the SoC is not blamed for it',
			!halfHi.some(x => x.id === 'auto-retired'));
		check('...nor is the owner sent to wire a sensor',
			!/daylight sensor to a GPIO pad/.test(
				halfHi.filter(x => x.id === 'threshold-half')[0].detail));
		check('it names the one to fill in and the one to clear',
			/Fill in "Minimum sensor threshold for day"/.test(
				halfHi.filter(x => x.id === 'threshold-half')[0].detail) &&
			/clear "Maximum sensor threshold for night"/.test(
				halfHi.filter(x => x.id === 'threshold-half')[0].detail));
		// And the other way round, since either half can be the one that is set.
		const halfLo = ic.diagnose(
			{ irCutPin1: 11, lightMonitor: true, minThreshold: 5000 },
			{ night: 0, ircut: 0, light: 0, src: 0 }, null);
		check('the mirror case names the mirror controls',
			/Fill in "Maximum sensor threshold for night"/.test(
				halfLo.filter(x => x.id === 'threshold-half')[0].detail));
		// The SoC case is real and must survive: no thresholds at all, and the
		// camera says nothing is deciding.
		check('a genuinely blind SoC is still called out as one',
			ic.diagnose({ irCutPin1: 11, lightMonitor: true },
				{ night: 0, ircut: 0, light: 0, src: 0 }, null)
				.some(x => x.id === 'auto-retired'));
		check('and a half-set pair is not reported where a sensor decides',
			!ic.diagnose({ irCutPin1: 11, lightMonitor: true,
				lightSensorPin: 15, maxThreshold: 14000 },
			{ night: 0, ircut: 0, light: 0, src: 1 }, null)
				.some(x => x.id === 'threshold-half'));
	}

	group('monitorView: the sun and the set times');
	{
		// Neither has a reading of the scene to plot, so the whole of what the
		// panel can say is who decides and when the next switch is -- and a
		// countdown the camera did not publish must not turn into one.
		const sun = ic.monitorView({ lightMonitor: true, switchBy: 'sun' }, {
			night_mode_source: 5, night_enabled: 1,
			night_sun_elevation_millidegrees: -23400, night_sun_next_day_seconds: 15811,
		});
		check('the sun decides, and is drawn as a sentence', sun.mode === 'sun' && !sun.chart, sun.mode);
		check('where it is, below the horizon', /23\.4° below the horizon/.test(sun.line), sun.line);
		check('day again in hours, not hundreds of minutes', /Day again in 4 h 24 min/.test(sun.line), sun.line);

		const white = ic.monitorView({ lightMonitor: true, switchBy: 'sun' }, {
			night_mode_source: 5, night_enabled: 0, night_sun_elevation_millidegrees: 4100,
		});
		check('a night that does not come within the lookahead is not given a time',
			!/Night in/.test(white.line) && /4\.1° above/.test(white.line), white.line);

		const clock = ic.monitorView({ lightMonitor: true, switchBy: 'clock' }, {
			night_mode_source: 6, night_enabled: 0, night_clock_next_night_seconds: 3546,
		});
		check('the set times decide', clock.mode === 'clock' && /Night in 59 min/.test(clock.line), clock.line);
		const unsure = ic.monitorView({ lightMonitor: true, switchBy: 'sun' }, {
			night_mode_source: 5, night_sun_elevation_millidegrees: -23400,
			night_sun_next_day_seconds: 15811, night_sun_next_night_seconds: 60000,
		}).line;
		check('no countdown when day or night is itself unknown', !/ in \d/.test(unsure), unsure);
	}

	group('monitorView: the picture, when the sun or the clock hands back');
	{
		const handed = (st) => ic.monitorView({ lightMonitor: true, switchBy: 'sun' }, {
			night_mode_source: 4, night_enabled: 0, night_auto_gain_milli: 1500,
			night_sun_state: st,
		}).line;
		check('no place is said', /has not been said/.test(handed(1)), handed(1));
		check('no clock is said', /clock is not set/.test(handed(2)), handed(2));
		check('a night the sun does not reach is said', /does not get down/.test(handed(3)), handed(3));
		check('a sun that could answer adds nothing', !/sun is not deciding/.test(handed(0)), handed(0));

		const gated = (closed, n) => ic.monitorView({ lightMonitor: true, switchBy: 'pictureNearSun' }, {
			night_mode_source: 4, night_enabled: 1, night_auto_gain_milli: 1100,
			night_window_closed: closed, night_days_refused_total: n,
		}).line;
		check('a closed window is said, with the count since start', /No day until the window around dawn opens — refused 5 times since the camera started/.test(gated(1, 5)), gated(1, 5));
		const byDay = ic.monitorView({ lightMonitor: true, switchBy: 'pictureNearSun' }, {
			night_mode_source: 4, night_enabled: 0, night_auto_gain_milli: 1100,
			night_window_closed: 1, night_days_refused_total: 5,
		}).line;
		check('a camera still in day is not being held by the window', !/window/.test(byDay), byDay);
		check('an open window says nothing', !/window/.test(gated(0, 5)), gated(0, 5));
		check('an absent window gauge says nothing either', !/window/.test(gated(undefined, undefined)));
	}

	group('monitorView: automatic mode says what night is waiting for');
	{
		// Uncalibrated, night is not decided by gain at all — it waits for the
		// exposure to run out and for the picture to be dark with it. The panel
		// said so and then plotted the gain, which answers neither, so a camera
		// sitting in day at 22x gain had nothing further on the page to read
		// (#370).
		const auto = (extra) => ic.monitorView({ lightMonitor: true },
			Object.assign({ night_mode_source: 4, night_enabled: 0,
				night_auto_gain_milli: 22386, isp_again: 22924 }, extra)).line;

		const waiting = auto({ isp_exposureismax: 0, isp_avelum: 40 });
		check('not run out yet is said out loud',
			/exposure has not run out yet/.test(waiting), waiting);

		const dark = auto({ isp_exposureismax: 1, isp_avelum: 40 });
		check('run out, and dark with it',
			/run out and the picture is dark with it/.test(dark), dark);

		// The half of the rule nothing on the page could show: the exposure is
		// finished but the veto still holds day, which is indistinguishable
		// from "nothing is happening" without saying it.
		const bright = auto({ isp_exposureismax: 1, isp_avelum: 200 });
		check('run out but vetoed by a bright picture, with the reading',
			/still too bright to call it night \(200 of 255\)/.test(bright), bright);

		// A missing reading is not a "no". Saying the exposure has not run out
		// about a camera that never said would be exactly the confident wrong
		// answer this panel exists to avoid.
		const quiet = auto({});
		check('a camera that does not publish it is not accused either way',
			!/run out/.test(quiet.replace('runs out', '')), quiet);

		// With an explicit night threshold the gain IS the rule, and the
		// sentence must not start describing a mechanism that is not running.
		const byGain = ic.monitorView({ lightMonitor: true, autoNightGain: 8 },
			{ night_mode_source: 4, night_enabled: 0, night_auto_gain_milli: 3000,
				isp_exposureismax: 1, isp_avelum: 200 }).line;
		check('an explicit night gain keeps the old sentence',
			!/run out/.test(byGain), byGain);

		// In night the camera waits for the OTHER door. Saying "night comes
		// when the exposure runs out" under the word "Night." reads as a
		// switch that has not happened on a camera where it has, and the
		// appendix made it an outright contradiction.
		const atNight = (extra) => ic.monitorView({ lightMonitor: true },
			Object.assign({ night_mode_source: 4, night_enabled: 1,
				night_auto_gain_milli: 1400 }, extra)).line;

		const settled = atNight({ isp_exposureismax: 0, isp_avelum: 40 });
		check('night is not told how night arrives',
			/^Night\./.test(settled) && !/night comes when/.test(settled), settled);
		check('...it is told how day does',
			/day comes when the gain settles back down/.test(settled), settled);
		check('...and nothing is said about a ceiling it is off',
			!/still at its ceiling/.test(settled), settled);

		// The half the plot cannot show: gain under the day mark, and day
		// still will not come, because the exposure is pinned.
		const pinned = atNight({ isp_exposureismax: 1, isp_avelum: 40 });
		check('a pinned exposure is named as what day is waiting on',
			/still at its ceiling, so day waits/.test(pinned), pinned);

		// Direction unknown: the sentence stops at the mechanism rather than
		// claiming a door. Naming the wrong one is the bug above.
		const unknown = ic.monitorView({ lightMonitor: true },
			{ night_mode_source: 4, night_auto_gain_milli: 1400,
				isp_exposureismax: 0, isp_avelum: 40 }).line;
		check('with no reported side, neither appendix is spoken',
			!/has not run out yet/.test(unknown) &&
				!/day comes when/.test(unknown), unknown);
	}

	group('monitorView: the lamp-down check has a verdict, and it is said');
	{
		// The state the whole day probe exists for, and the one the page could
		// not show: a room lit by the camera's own illuminator reads under the
		// day threshold on every tick, the camera checks with the lamp down
		// and correctly refuses, and every gauge on this page goes on
		// promising a day that never comes (#370). The verdict is a gauge now,
		// so the sentence can say what happened instead of leaving the
		// countdown to be believed.
		const lit = (extra) => ic.monitorView({ lightMonitor: true },
			Object.assign({ night_mode_source: 4, night_enabled: 1,
				night_auto_gain_milli: 1620 }, extra)).line;

		const refused = lit({ night_probe_verdict: 0,
			night_probe_gain_milli: 15500, night_probe_age_seconds: 120,
			night_probe_wait_seconds: 300 });
		check('a standing refusal is said, with what the scene needed',
			/dropped the lamp 2 min ago and found 16x/.test(refused), refused);
		check('...and named as the camera\'s own light',
			/the light in view is the camera's own, so night holds/.test(refused),
			refused);
		check('...and says when it will look again',
			/it looks again in 5 min/.test(refused), refused);

		// A countdown under a standing refusal is a promise already broken
		// once. The number is honest; what happens at the end of it is a
		// check, not a switch.
		const counting = lit({ night_auto_pending: 2,
			night_auto_dwell_seconds: 60, night_auto_streak_seconds: 20,
			night_probe_verdict: 0, night_probe_gain_milli: 15500,
			night_probe_age_seconds: 30, night_probe_wait_seconds: 0 });
		check('the countdown says what the camera will actually do',
			/checking again in 40 s/.test(counting) &&
				!/switching in/.test(counting), counting);

		// Two explanations for one held night, and the refusal is the
		// specific one: it says what is in view, where the ceiling clause
		// only says the exposure has nothing left.
		const both = lit({ isp_exposureismax: 1, night_probe_verdict: 0,
			night_probe_gain_milli: 15500, night_probe_age_seconds: 30 });
		check('the refusal silences the ceiling clause rather than joining it',
			!/still at its ceiling/.test(both) &&
				/the light in view is the camera's own/.test(both), both);
		// And with no refusal standing the ceiling clause is still spoken —
		// otherwise the check above passes on a sentence that never had one.
		const ceiling = lit({ isp_exposureismax: 1 });
		check('...and is otherwise still spoken',
			/still at its ceiling/.test(ceiling), ceiling);

		// The other direction needs no permission from the check: night is
		// not what it stands between the camera and, and "checking again"
		// under "Dark enough for night" describes a step that is not in that
		// path.
		const toNight = lit({ night_enabled: 0, night_auto_pending: 1,
			night_auto_dwell_seconds: 15, night_auto_streak_seconds: 5,
			night_probe_verdict: 0, night_probe_gain_milli: 15500,
			night_probe_age_seconds: 30 });
		check('the night countdown is left alone',
			/switching in 10 s if it stays/.test(toNight), toNight);

		// The camera that has never run one — no lamp, or a door that does not
		// decide day on its own gain — publishes nothing, and an absence is
		// not a refusal.
		const quiet = lit({});
		check('no check, nothing said', !/dropped the lamp/.test(quiet), quiet);

		// A confirmation explains a switch that already happened. It is worth
		// a line while it is what just happened, and by mid-afternoon it is
		// an old sentence holding the space.
		const dawn = lit({ night_enabled: 0, night_probe_verdict: 1,
			night_probe_gain_milli: 1400, night_probe_age_seconds: 90 });
		check('a fresh confirmation is said', /real daylight/.test(dawn), dawn);
		const stale = lit({ night_enabled: 0, night_probe_verdict: 1,
			night_probe_gain_milli: 1400, night_probe_age_seconds: 7200 });
		check('a stale one is not', !/real daylight/.test(stale), stale);

		const blind = lit({ night_probe_verdict: 2,
			night_probe_gain_milli: -1, night_probe_age_seconds: 10 });
		check('a check that could not read says that instead',
			/could not read the sensor with the lamp down/.test(blind), blind);

		// -1 is the camera saying it could not read the gain. Printing it as a
		// gain, or as nothing at all, both invent a number it did not give.
		const nogain = lit({ night_probe_verdict: 0,
			night_probe_gain_milli: -1, night_probe_age_seconds: 30,
			night_probe_wait_seconds: 0 });
		check('a refusal with no readable gain still holds the night',
			!/and found/.test(nogain) && /so night holds/.test(nogain), nogain);

		// The countdown's projection measures time since the MONITOR's gauges
		// last changed, which on a settled night is minutes — it exists
		// because the streak only moves on the camera's own tick. These two
		// are recomputed on every scrape, so reading them forward by that
		// same number ages a check by however long the monitor sat still and
		// floors the next one to nothing while its stand-off is still
		// running. The camera's numbers, as given.
		const settled = ic.monitorView({ lightMonitor: true },
			{ night_mode_source: 4, night_enabled: 1,
				night_auto_gain_milli: 1620, night_probe_verdict: 0,
				night_probe_gain_milli: 15500, night_probe_age_seconds: 120,
				night_probe_wait_seconds: 300 }, 240).line;
		check('a monitor that has sat still does not age the check with it',
			/dropped the lamp 2 min ago/.test(settled) &&
				/looks again in 5 min/.test(settled), settled);

		// A verdict with no age is half a verdict. The refusal survives it —
		// it explains the night the camera is in now, whenever it was reached
		// — but a confirmation is only worth saying while it is fresh, and an
		// unageable one cannot be known to be. Neither may leave the gap where
		// the time phrase would have gone.
		const ageless = lit({ night_probe_verdict: 0,
			night_probe_gain_milli: 15500 });
		check('a refusal with no age still holds the night, and reads',
			/dropped the lamp and found 16x/.test(ageless), ageless);
		const agelessDay = lit({ night_enabled: 0, night_probe_verdict: 1,
			night_probe_gain_milli: 1400 });
		check('a confirmation that cannot be dated is not called fresh',
			!/real daylight/.test(agelessDay), agelessDay);

		// The legacy threshold pair goes through the same check — it is the
		// door the report came from — so it gets the same sentence.
		const thr = ic.monitorView(
			{ lightMonitor: true, minThreshold: 2000, maxThreshold: 14000 },
			{ night_mode_source: 2, night_enabled: 1, isp_again: 1500,
				night_probe_verdict: 0, night_probe_gain_milli: 15500,
				night_probe_age_seconds: 60 }).line;
		check('the legacy door says it too',
			/the light in view is the camera's own/.test(thr), thr);
	}

	group('monitorView: source 0 has two causes and says which');
	{
		// The same collision the finding above disentangles, in the panel's own
		// sentence. A half-set threshold pair gets no monitor at all, on purpose;
		// describing it as a camera with no exposure to watch and no threshold
		// set is wrong twice over on a camera where one plainly is (#370).
		const half = ic.monitorView({ lightMonitor: true, maxThreshold: 14000 },
			{ night_mode_source: 0, night_enabled: 0 });
		check('a half-set pair is named as the reason',
			/one of the two sensor thresholds is filled in/.test(half.line), half.line);
		check('...and the camera is not said to be reporting no exposure',
			!/reports no exposure to watch/.test(half.line), half.line);
		const none = ic.monitorView({ lightMonitor: true },
			{ night_mode_source: 0, night_enabled: 0 });
		check('with neither set the original sentence stands',
			/reports no exposure to watch/.test(none.line), none.line);
		check('and both are the idle mode either way',
			half.mode === 'idle' && none.mode === 'idle');
	}

	group('monitorView: what the panel charts');
	{
		const nmAuto = { lightMonitor: true, autoDayGain: 2 };
		const vAuto = {
			night_mode_source: 4, night_enabled: 0,
			night_auto_gain_milli: 2567, night_auto_pending: 0,
			night_auto_streak_seconds: 0, night_auto_dwell_seconds: 15,
		};
		const auto = ic.monitorView(nmAuto, vAuto);
		check('auto mode charts gain in multiples',
			auto && auto.mode === 'auto' && auto.value === 2.567,
			auto && JSON.stringify(auto.value));
		// A threshold is a LEVEL, so it is a rule at its own value rather than
		// a shaded region whose size follows the scale — which is what made
		// the only marker on the plot shrink away as the gain rose (#325).
		check('the day threshold is a rule at autoDayGain',
			auto.marks.length === 1 && auto.marks[0].v === 2 &&
			auto.marks[0].label === 'day');
		check('no night rule without an explicit autoNightGain',
			!auto.marks.some(m => m.label === 'night'));
		check('an explicit autoNightGain draws one',
			ic.monitorView({ lightMonitor: true, autoNightGain: 16 }, vAuto)
				.marks.some(m => m.v === 16 && m.label === 'night'));
		const counting = ic.monitorView(nmAuto, Object.assign({}, vAuto, {
			night_auto_pending: 2, night_auto_streak_seconds: 20,
			night_auto_dwell_seconds: 60,
		}));
		check('a pending switch counts down',
			/switching in 40 s/.test(counting.line), counting.line);
		// The camera's streak gauge advances on the camera's schedule, the page
		// polls on another, and the two beat against each other — so the same
		// sample is read forward by a local clock between polls. It is the
		// camera's number carried forward, never a number of the page's own:
		// every poll resyncs, and neither end of it may run away.
		const aged = (age) => ic.monitorView(nmAuto, Object.assign({}, vAuto, {
			night_auto_pending: 2, night_auto_streak_seconds: 20,
			night_auto_dwell_seconds: 60,
		}), age);
		check('and falls a second at a time between polls',
			/switching in 37 s/.test(aged(3).line), aged(3).line);
		// Rounded rather than floored: a retell landing just short of a whole
		// second must still advance, or it reprints the number it just
		// printed and the countdown stutters instead of counting.
		check('a retell just short of a second still advances it',
			/switching in 39 s/.test(aged(0.9).line), aged(0.9).line);
		check('a sample stamped in the future does not make it climb',
			/switching in 40 s/.test(aged(-5).line), aged(-5).line);
		check('and a switch the camera is late making does not go negative',
			/switching in 0 s/.test(aged(900).line), aged(900).line);
		// A streak gauge that has gone negative — a stepped clock under a
		// "seconds held" counter — subtracts into a wait LONGER than the one
		// configured, which is how a 60 s setting was shown as 250 s. The
		// countdown cannot outlast its own dwell.
		const stepped = ic.monitorView(nmAuto, Object.assign({}, vAuto, {
			night_auto_pending: 2, night_auto_streak_seconds: -190,
			night_auto_dwell_seconds: 60,
		}), 0);
		check('a stepped clock cannot stretch the wait past the dwell',
			/switching in 60 s/.test(stepped.line), stepped.line);

		const nmThr = { lightMonitor: true, minThreshold: 1500, maxThreshold: 4000 };
		const thr = ic.monitorView(nmThr,
			{ night_mode_source: 2, night_enabled: 1, isp_again: 6000 });
		check('threshold mode charts raw isp_again with both rules',
			thr && thr.mode === 'thresholds' && thr.value === 6000 &&
			thr.marks.length === 2);
		check('an old daemon with thresholds still gets the chart',
			ic.monitorView(nmThr, { isp_again: 2000 }).mode === 'thresholds');
		// An older daemon publishes no source, so this file has to reproduce
		// the precedence rather than read it: a daylight sensor pin decides
		// before the thresholds do. Charting the gain there would draw a
		// confident line under a gauge that is not driving anything, on a
		// firmware/wiring pair nothing here can go and look at.
		check('and a sensor pin outranks them on that daemon, as on the camera',
			ic.monitorView(
				{ lightMonitor: true, lightSensorPin: 66,
					minThreshold: 1500, maxThreshold: 4000 },
				{ isp_again: 2000, night_enabled: 0 }).mode === 'sensor');
		// Why there is no countdown, on the one mechanism that has none. It
		// has to name the interval it is actually checking at, which is the
		// camera's floor of five where nothing is configured, not the 0 the
		// config holds (#325).
		check('the threshold line says there is no countdown',
			/no countdown/.test(thr.line) && !/switching in/.test(thr.line),
			thr.line);
		check('...at the camera\'s floor when nothing is set',
			/every 5 s/.test(thr.line), thr.line);
		check('...and at the configured interval when there is one',
			/every 30 s/.test(ic.monitorView(
				Object.assign({ monitorDelay: 30 }, nmThr),
				{ night_mode_source: 2, isp_again: 6000 }).line));
		check('...and a zero is the floor, not a zero',
			/every 5 s/.test(ic.monitorView(
				Object.assign({ monitorDelay: 0 }, nmThr),
				{ night_mode_source: 2, isp_again: 6000 }).line));
		check('the night rule sits at maxThreshold',
			thr.marks[1].v === 4000 && thr.marks[1].label === 'night');
		check('and the day rule at minThreshold',
			thr.marks[0].v === 1500 && thr.marks[0].label === 'day');

		// Every state answers. A view with nothing continuous behind it says
		// so with chart:false instead of vanishing — the block is the only
		// place on the page that names the switch, so a camera in any of these
		// states used to have no section to find (#325).
		const gpio = ic.monitorView({ lightMonitor: true, lightSensorPin: 66 },
			{ night_mode_source: 1, night_enabled: 0 });
		check('a GPIO source has nothing continuous to chart',
			gpio.chart === false && gpio.value === null && !gpio.marks.length);
		check('and says which way the sensor is pointing',
			/^Day\. The daylight sensor decides/.test(gpio.line), gpio.line);
		// It waits out the delays before the mode follows it -- where this
		// camera's majestic says it does -- and says how long, at the
		// configured values or majestic's defaults.
		const DW = { dwell: { pin: true, adc: true } };
		const pinView = (nm, opts) => ic.monitorView(
			Object.assign({ lightMonitor: true, lightSensorPin: 66 }, nm),
			{ night_mode_source: 1, night_enabled: 0 }, 0, opts).line;
		check('the sensor line names the delays it waits out',
			/15 s into night or 60 s back to day/.test(pinView({}, DW)), pinView({}, DW));
		check('...at the configured values when they are set',
			/8 s into night or 12 s back to day/.test(
				pinView({ autoNightDelay: 8, autoDayDelay: 12 }, DW)));
		check('...and does not promise more than the delay',
			/shorter than that does not switch it/.test(pinView({}, DW)) &&
			!/headlight/.test(pinView({}, DW)));
		// An older majestic ignores the delays under a pin, and with no schema
		// to ask nothing is known: neither prints a wait.
		check('no wait on a majestic that ignores the delays under a pin',
			!/ s into night/.test(pinView({}, { dwell: { pin: false } })));
		check('no wait when there is no schema to ask',
			!/ s into night/.test(pinView({})));
		// Delays majestic would not take are no numbers to print.
		['-5', 2.5, 'x', 9999, Infinity, true].forEach((bad) => {
			check('no wait printed for a delay of ' + String(bad),
				!/ s into night/.test(pinView({ autoNightDelay: bad }, DW)),
				pinView({ autoNightDelay: bad }, DW));
		});
		// The ADC reading is published now, so this source charts like the
		// gain pair rather than apologising for having nothing. It must chart
		// ITS OWN gauge: isp_again is in view on the same camera and is a
		// different quantity in different units, so reading it here would put a
		// confident line under the wrong measurement.
		const adc = ic.monitorView(
			{ lightMonitor: true, minThreshold: 100, maxThreshold: 400 },
			{ night_mode_source: 3, night_adc_raw: 271, isp_again: 200 });
		check('an ADC source charts its own reading, not the gain',
			adc.chart === true && adc.mode === 'adc' && adc.value === 271,
			JSON.stringify([adc.chart, adc.value]));
		// 0 is a real darkness reading on this pad — the reporter measured 11
		// with the sensor covered — so an absent gauge cannot be coerced to one.
		// And charts.js draws nothing at all until a point is pushed, so a view
		// that says chart:true with no reading behind it reserves 110px of empty
		// frame under a sentence promising a comparison. Measured on a t31 held
		// in ADC mode: an empty box, no rules, no axis. That state is the
		// first check on any camera, and permanent on one whose ADC node answers
		// ioctls but not read() — which is the failure the reporter's board is
		// most at risk of, and the one where an empty frame would be read as the
		// page working.
		const adcQuiet = ic.monitorView({ lightMonitor: true, minThreshold: 100,
			maxThreshold: 400 }, { night_mode_source: 3 });
		check('...and a reading it has not taken yet is a gap, not a zero',
			adcQuiet.value === null);
		check('...which claims no plot, rather than an empty frame',
			adcQuiet.chart === false && !adcQuiet.marks.length,
			JSON.stringify([adcQuiet.chart, adcQuiet.marks.length]));
		check('...and says so instead of leaving the gap unexplained',
			/nothing to plot/.test(adcQuiet.line), adcQuiet.line);
		check('...while a genuine zero is charted as zero',
			ic.monitorView({ lightMonitor: true, minThreshold: 100,
				maxThreshold: 400 },
			{ night_mode_source: 3, night_adc_raw: 0 }).value === 0);
		// Unwired, the pad reads LOW in daylight and the two thresholds mean
		// what their names say.
		check('the plain sense labels the lower rule day',
			adc.marks[0].v === 100 && adc.marks[0].label === 'day' &&
			adc.marks[1].v === 400 && adc.marks[1].label === 'night',
			JSON.stringify(adc.marks));
		check('...and says which way it reads',
			/reads low in daylight, so day is below the lower threshold/.test(adc.line),
			adc.line);
		// The reported fault in one assertion. With the photocell reading high
		// in the light the camera's comparison reverses, so the lower rule is
		// the one it goes to NIGHT at. Labelling these off the key names would
		// print "day" across it, which is the page stating the opposite of what
		// the camera does — and stating it most confidently on the wiring this
		// setting exists for.
		const adcHi = ic.monitorView(
			{ lightMonitor: true, minThreshold: 40, maxThreshold: 120,
				adcReadout: true, adcInvert: true },
			{ night_mode_source: 3, night_adc_raw: 14, night_enabled: 1 });
		check('an inverted pad labels the lower rule night, and the upper day',
			adcHi.marks[0].v === 40 && adcHi.marks[0].label === 'night' &&
			adcHi.marks[1].v === 120 && adcHi.marks[1].label === 'day',
			JSON.stringify(adcHi.marks));
		// The legend says the side in words (OpenIPC/majestic#359), and the
		// side follows the rule, not the name: whichever state the lower rule
		// names lies below it, in either sense of the pad.
		check('the lower rule\'s state lies below it and the upper\'s above, either way round',
			adc.marks[0].side === 'below' && adc.marks[1].side === 'above' &&
			adcHi.marks[0].side === 'below' && adcHi.marks[1].side === 'above',
			JSON.stringify([adc.marks, adcHi.marks]));
		check('...and the sentence reverses with it',
			/reads high in daylight, so night is below the lower threshold/
				.test(adcHi.line), adcHi.line);
		// Checked like the gain pair, at the camera's floor of five where
		// nothing is configured, but switched only after the automatic mode's
		// delays (OpenIPC/majestic#436): there is a countdown here now.
		const adcAs = (opts) => ic.monitorView(
			{ lightMonitor: true, minThreshold: 100, maxThreshold: 400 },
			{ night_mode_source: 3, night_adc_raw: 271 }, 0, opts).line;
		const adcNew = adcAs({ dwell: { adc: true } });
		check('the ADC line names the check period and the delays',
			/every 5 s/.test(adcNew) && /15 s into night or 60 s back to day/
				.test(adcNew) && !/no countdown/.test(adcNew), adcNew);
		// A majestic from before the ADC kept the delays switches on the
		// first check, and its schema says so; with no schema, the period
		// alone.
		check('...an older one says there is no countdown',
			/no countdown/.test(adcAs({ dwell: { adc: false } })));
		check('...and with nothing to ask, only the period',
			/every 5 s/.test(adc.line) && !/countdown|into night/.test(adc.line),
			adc.line);
		check('...at the configured interval when there is one',
			/every 30 s/.test(ic.monitorView(
				{ lightMonitor: true, minThreshold: 100, maxThreshold: 400,
					monitorDelay: 30 },
				{ night_mode_source: 3, night_adc_raw: 271 }).line));
		// This source never probes — majestic runs the lamp-down check for the
		// gain sources only — and the probe gauges outlive the configuration
		// that produced them, so reading them here would report a check that
		// is not running from a verdict reached under another mechanism.
		check('and no lamp-down verdict is repeated under a source that never probes',
			!/dropped the lamp/.test(ic.monitorView(
				{ lightMonitor: true, minThreshold: 100, maxThreshold: 400 },
				{ night_mode_source: 3, night_adc_raw: 271, night_enabled: 1,
					night_probe_verdict: 1, night_probe_gain_milli: 4000,
					night_probe_age_seconds: 10 }).line));
		// The control for that one: the SAME gauges under the gain pair, which
		// does probe, are printed. Without this the assertion above would pass
		// just as well on a fixture that says nothing.
		check('...and the gain pair, which does probe, still prints it',
			/dropped the lamp/.test(ic.monitorView(
				{ lightMonitor: true, minThreshold: 100, maxThreshold: 400 },
				{ night_mode_source: 2, isp_again: 200, night_enabled: 1,
					night_probe_verdict: 1, night_probe_gain_milli: 4000,
					night_probe_age_seconds: 10 }).line));
		const off = ic.monitorView({}, vAuto);
		check('monitor off charts nothing', off.chart === false);
		check('and points at the switch by the name the page prints on it',
			/Turn on Automatic day\/night below/.test(off.line), off.line);
		const retired = ic.monitorView({ lightMonitor: true },
			{ night_mode_source: 0, night_enabled: 0 });
		check('a monitor that stood down still has a sentence',
			retired.chart === false && /Nothing is deciding/.test(retired.line),
			retired.line);
		check('and an older daemon that names no source has one too',
			ic.monitorView({ lightMonitor: true }, { night_enabled: 0 })
				.mode === 'unknown');
		check('only a camera that has not answered hides the block',
			ic.monitorView({ lightMonitor: true }, null) === null);
		check('a charted view says so',
			auto.chart === true && thr.chart === true);
		// Missing gauges stay unknown: no countdown made of coerced zeros,
		// and no "Day" invented for a camera that never said.
		const noTimers = ic.monitorView(nmAuto, {
			night_mode_source: 4, night_enabled: 1,
			night_auto_gain_milli: 8000, night_auto_pending: 2,
		});
		check('a countdown with no gauges behind it is not spoken',
			!/switching in \d+ s/.test(noTimers.line), noTimers.line);
		const noNight = ic.monitorView(nmAuto,
			{ night_mode_source: 4, night_auto_gain_milli: 2000 });
		check('an absent night_enabled is not called Day',
			!/^Day/.test(noNight.line) && !/^Night/.test(noNight.line),
			noNight.line);
		// A dimmable lamp speaks its duty; a switched one is never given a
		// percentage, and a parked dimmer (0) is a reading, not an absence.
		const dimmer = ic.monitorView(nmAuto, Object.assign({}, vAuto,
			{ night_light_duty: 45 }));
		check('a dimmable lamp reports its duty in the sentence',
			/Lamp at 45%\.$/.test(dimmer.line), dimmer.line);
		const parked = ic.monitorView(nmAuto, Object.assign({}, vAuto,
			{ night_light_duty: 0 }));
		check('a parked dimmer still says 0%',
			/Lamp at 0%\.$/.test(parked.line), parked.line);
		check('a switched lamp gets no invented percentage',
			!/Lamp at/.test(ic.monitorView(nmAuto, vAuto).line));
		const thrLamp = ic.monitorView(
			{ lightMonitor: true, minThreshold: 1500, maxThreshold: 4000 },
			{ night_mode_source: 2, night_enabled: 1, isp_again: 6000,
				night_light_duty: 80 });
		check('threshold mode carries the lamp note too',
			/Lamp at 80%\.$/.test(thrLamp.line), thrLamp.line);
	}

	group('diagnose: parked actuators are decisions, not defects');
	{
		const wired = { irCutPin1: 11, irCutPin2: 10 };
		const parked = Object.assign({ irCut: 'off' }, wired);
		const f = ic.diagnose(parked, { night: 1, ircut: 0, light: 0 },
			{ conflictS: 999, flips: 0 });
		check('a parked filter is an observation',
			f.some(x => x.id === 'ircut-parked' && x.level === 'info'));
		check('a parked filter is never "cannot move"',
			!f.some(x => x.id === 'no-pins'));
		check('a parked filter cannot be convicted of a conflict',
			!f.some(x => x.id === 'conflict'));
		check('an open-looking picture does not accuse a parked filter',
			!ic.diagnose(parked, { night: 0, ircut: 0, light: 0 }, {},
				{ look: 'open', streak: 9 })
				.some(x => x.id === 'picture-open'));
		check('an absent key on an older daemon is not "parked"',
			!ic.diagnose(wired, null, null)
				.some(x => x.id === 'ircut-parked'));

		// The switch off with NO pads is a camera that has no filter fitted,
		// and this silence is the only thing that says so. It is load-bearing:
		// it is what an owner of such a camera does instead of dismissing a
		// banner, since the Dashboard's × — which recorded the same statement
		// in a file of its own — is gone with everything that went wrong with
		// it (#367). Nothing here says it out loud, so nothing but this test
		// would notice it coming back.
		const unfitted = { irCut: 'off' };
		check('switched off with nothing wired says nothing at all',
			ic.diagnose(unfitted, { night: 0, ircut: 0, light: 0 },
				{ conflictS: 999, flips: 0 }).length === 0);
		check('...not even the picture, which cannot tell either',
			ic.diagnose(unfitted, { night: 0, ircut: 0, light: 0 }, {},
				{ look: 'open', streak: 99 }).length === 0);
		// And the same camera with the switch left ON is the one the banner is
		// for: nothing is wired and the owner has not said the filter is absent.
		check('but with the switch on it is still "cannot move"',
			ic.diagnose({}, null, null).some(x => x.id === 'no-pins'));
		const noPins = (nm) =>
			ic.diagnose(nm, null, null).filter(x => x.id === 'no-pins')[0].detail;
		check('and that finding names the setting that answers it',
			/set "IR-cut filter" to off/.test(noPins({})));
		check('alongside the fault itself',
			/Nothing is connected to the filter/.test(noPins({})));
		// The Dashboard's "No IR-cut filter fitted" button sets exactly that
		// switch, so it may stand only where the switch would be true to set,
		// and only beside the finding it answers (#736).
		const offer = (nm) => ic.unfittedOffer(nm, ic.diagnose(nm, null, null)[0]);
		check('the button is offered on a camera with nothing wired',
			offer({}) === true);
		check('...and pressing it leaves nothing for it to stand beside',
			ic.diagnose({ irCut: 'off' }, null, null).length === 0);
		// The closing coil on a pad means a filter was wired. Off there is
		// parked, which would hide a coil that cannot be driven.
		check('not where the closing coil has a pad',
			offer({ irCutPin2: 6 }) === false);
		check('...even when that pad is GPIO 0',
			offer({ irCutPin2: 0 }) === false);
		check('not on a wired camera',
			offer({ irCutPin1: 5, irCutPin2: 6 }) === false);
		check('not beside a finding about something else',
			ic.unfittedOffer({}, { id: 'picture-open' }) === false);
		check('not with no finding at all',
			ic.unfittedOffer({}, undefined) === false);
		check('not where it is already off (YAML\'s unquoted off included)',
			ic.unfittedOffer({ irCut: false }, { id: 'no-pins' }) === false);

		// The way back is BOTH modes, and in the words the select prints.
		// auto hands the actuator to dusk and manual hands it to the operator
		// — a sentence offering only auto tells a manual-mode owner the wrong
		// thing, and the Live toggle stays live in manual precisely because it
		// is a way to move the filter. Nothing pinned these sentences before,
		// which is how they went on naming a switch the daemon had removed.
		const parkedSaid = f.filter(x => x.id === 'ircut-parked')[0].detail;
		check('a parked filter offers both ways back, as the page spells them',
			/set back to auto/.test(parkedSaid) && /manual/.test(parkedSaid),
			parkedSaid);
		check('...and names no control the daemon has taken away',
			!/Drive the /.test(parkedSaid), parkedSaid);

		check('a parked lamp with wiring says so',
			ic.diagnose({ backlight: 'off', backlightPin: 52 },
				null, null)
				.some(x => x.id === 'light-parked' && x.level === 'info'));
		const lampSaid = ic.diagnose({ backlight: 'off', backlightPin: 52 },
			null, null).filter(x => x.id === 'light-parked')[0].detail;
		check('and the lamp offers both ways back too',
			/set back to auto/.test(lampSaid) && /manual/.test(lampSaid),
			lampSaid);
		check('...naming the row rather than a switch that is gone',
			/"Camera light"/.test(lampSaid) && !/Drive the /.test(lampSaid),
			lampSaid);
		check('a parked lamp on a PWM channel says so too',
			ic.diagnose({ backlight: 'off', irLightPwmChannel: 'pwm1' },
				null, null)
				.some(x => x.id === 'light-parked'));
		check('...and so does one with only a white lamp',
			ic.diagnose({ backlight: 'off', whiteLightPwmChannel: 'pwm3' },
				null, null)
				.some(x => x.id === 'light-parked'));
		check('a lamp with no wiring at all stays silent',
			!ic.diagnose({ backlight: 'off' }, null, null)
				.some(x => x.id === 'light-parked'));
		check('channel "none" is not wiring',
			!ic.diagnose({ backlight: 'off', irLightPwmChannel: 'none',
				whiteLightPwmChannel: 'none' },
				null, null)
				.some(x => x.id === 'light-parked'));
	}

	group('diagnose: thresholds need a band, not a point');
	{
		const bad = (lo, hi) => ic.diagnose(
			{ irCutPin1: 11, minThreshold: lo, maxThreshold: hi }, null, null)
			.some(x => x.id === 'thresholds');
		check('min above max is flagged', bad(4000, 1500));
		check('min equal to max is flagged too', bad(2000, 2000));
		check('min below max is fine', !bad(1500, 4000));
		check('one threshold alone says nothing', !bad(1500, undefined));
	}

	group('diagnose: a disagreement is only a fault when the monitor owns both');
	{
		const cfg = { irCutPin1: 11, lightSensorPin: 66, lightMonitor: true };
		const conflicted = { night: 0, ircut: 1 };
		check('day with an open filter, held, is a fault',
			ic.diagnose(cfg, conflicted, { conflictS: 60, flips: 0 })
				.some(x => x.id === 'conflict' && x.level === 'danger'));
		// The heartbeat is 2s, so a disagreement seen once is a filter caught
		// mid-swing, not a fault.
		check('a disagreement seen for a moment is not',
			!ic.diagnose(cfg, conflicted, { conflictS: 4, flips: 0 })
				.some(x => x.id === 'conflict'));
		// With the monitor off every switch on the Live tab is manual, and
		// someone holding the filter open to check an IR lamp is not a bug.
		// Same rule for the disagreement check: two absent gauges coerced to 0
		// agree with each other perfectly and mean nothing.
		check('a camera reporting neither gauge raises no conflict',
			!ic.diagnose(cfg, { night: null, ircut: null }, { conflictS: 600, flips: 0 })
				.some(x => x.id === 'conflict'));
		check('a manual disagreement is never a fault',
			!ic.diagnose({ irCutPin1: 11 }, conflicted, { conflictS: 600, flips: 0 })
				.some(x => x.id === 'conflict'));
		check('night with an open filter agrees',
			!ic.diagnose(cfg, { night: 1, ircut: 1 }, { conflictS: 600, flips: 0 })
				.some(x => x.id === 'conflict'));
		check('day with a closed filter agrees',
			!ic.diagnose(cfg, { night: 0, ircut: 0 }, { conflictS: 600, flips: 0 })
				.some(x => x.id === 'conflict'));

		// A filter told not to follow day/night is not merely allowed to
		// disagree with the mode — disagreeing IS the setting working. The
		// camera goes to night, the filter stays where its owner put it, and
		// the two gauges differ for as long as that lasts, which is for ever.
		// Convicting on it would make the one configuration that asks for this
		// unusable, which is how it reached the daemon in the first place.
		const notFollowing = Object.assign({ irCut: 'manual' }, cfg);
		check('a filter that does not follow day/night may disagree with it',
			!ic.diagnose(notFollowing, conflicted, { conflictS: 600, flips: 0 })
				.some(x => x.id === 'conflict'));
		// Absent is not off: every camera before this key followed.
		check('...while an absent switch still means it follows',
			ic.diagnose(cfg, conflicted, { conflictS: 600, flips: 0 })
				.some(x => x.id === 'conflict'));
		check('...and so does an explicit true',
			ic.diagnose(Object.assign({ irCut: 'auto' }, cfg), conflicted,
				{ conflictS: 600, flips: 0 }).some(x => x.id === 'conflict'));
		// It is the conflict rule that stands down, not the whole section: a
		// camera hunting between day and night is hunting whatever the filter
		// is doing.
		check('the hunting finding is untouched by it',
			ic.diagnose(notFollowing, conflicted, { conflictS: 0, flips: 9 })
				.some(x => x.id === 'hunting'));

		// An unquoted `off` in a hand-edited majestic.yaml is YAML's boolean
		// false by the time it reaches a browser, and nothing on the way in
		// retypes it. Reading that as following would raise the banner on
		// exactly the camera the mode exists for.
		check('an off that arrived as a boolean is still off',
			!ic.diagnose(Object.assign({ irCut: false }, cfg), conflicted,
				{ conflictS: 600, flips: 0 }).some(x => x.id === 'conflict'));
		check('...and the string spelling of it too',
			!ic.diagnose(Object.assign({ irCut: 'false' }, cfg), conflicted,
				{ conflictS: 600, flips: 0 }).some(x => x.id === 'conflict'));
		// A mode nobody recognises — a typo, or a value a newer daemon has
		// learnt — reads as auto. That is the state every camera was in before
		// the key existed, and the one that keeps ASKING: reading it as off
		// would stand a real fault down on a misspelling.
		check('an unreadable mode still follows day/night',
			ic.diagnose(Object.assign({ irCut: 'atuo' }, cfg), conflicted,
				{ conflictS: 600, flips: 0 }).some(x => x.id === 'conflict'));

		// The clock, not just the sentence. Disagreement while the filter is
		// not following is not a fault being tolerated, it is not a fault —
		// so it must not be BANKED either, or turning following back on hands
		// the finding an hour it was never entitled to.
		const tr = ic.tracker();
		tr.push(conflicted, 0, false);
		const banked = tr.push(conflicted, 600, false);
		check('time does not accrue while the filter may disagree',
			banked.conflictS === 0, banked.conflictS);
		const after = tr.push(conflicted, 601, true);
		check('and the clock starts from when it began to matter',
			after.conflictS === 0, after.conflictS);
		check('...then runs normally', tr.push(conflicted, 661, true).conflictS === 60);
		// Flips are the camera swinging between day and night, which it does
		// whatever the filter follows.
		const fl = ic.tracker();
		fl.push({ night: 0, ircut: 0 }, 0, false);
		fl.push({ night: 1, ircut: 1 }, 1, false);
		check('flips are counted either way', fl.push({ night: 0, ircut: 0 }, 2, false).flips === 2);
	}

	group('projector: the local clock the countdown is read forward by');
	{
		// A pending switch, sampled by a heartbeat that polls faster than the
		// camera's own gauge ticks. Both bugs below produce a fluent, moving
		// sentence — one that counts the wrong way, one that counts for a
		// camera that has stopped answering — and neither raises anything.
		const at = (streak) => ({
			night_auto_pending: 2, night_auto_dwell_seconds: 60,
			night_auto_streak_seconds: streak,
		});
		const p = ic.projector(6);
		check('a first sample is read as it stands', p.push(at(10), 100) === 0);
		check('and a tick between polls ages it', p.age(101) === 1);
		// The camera repeating itself is not the countdown standing still and
		// is certainly not it going backwards: re-anchoring on a repeat threw
		// away the second just counted and put the number back up.
		check('a poll repeating the same reading keeps the projection',
			p.push(at(10), 102) === 2, String(p.push(at(10), 102)));
		check('and the camera moving on re-anchors to what it says',
			p.push(at(15), 105) === 0);
		// A streak that restarts is a change like any other; only an identical
		// reading means "no news".
		check('a restarted streak re-anchors too', p.push(at(0), 106) === 0);

		// Past the stale window there is nothing honest left to count from.
		const q = ic.projector(6);
		q.push(at(10), 200);
		check('a sample inside the window is still projected', q.age(205) === 5);
		check('and one past it is not projected at all', q.age(207) === null);
		check('a successful poll starts the window again',
			q.push(at(10), 208) === 8 && q.age(209) !== null);
		check('nothing is projected before the camera has answered',
			ic.projector(6).age(1) === null);
	}

	group('diagnose: a mechanism that is filled in but not deciding');
	{
		// Three mechanisms decide the same thing and the camera picks one. The
		// reporter of #325 filled in a night gain multiple and both automatic
		// delays while a legacy threshold pair kept the wheel, and nothing said
		// so — four live-looking controls doing nothing, and no countdown,
		// because the mechanism that has no countdown was the one running.
		//
		// The page answers half of that itself now. The Legacy settings switch
		// is on exactly when the camera is deciding on the thresholds, and the
		// automatic controls are off the page while it is, so there are no
		// live-looking controls left to explain and this finding stays quiet —
		// the same reporter, testing the redesign, read it as being told his
		// deliberate choice was a fault. What the switch cannot cover is a
		// wired daylight sensor: it outranks BOTH on-screen sets and nothing
		// else mentions it, so that is the case this finding is now for.
		// Reachable only with a camera configured two ways at once.
		const both = { lightMonitor: true, irCutPin1: 11,
			minThreshold: 2000, maxThreshold: 14000,
			autoNightGain: 33, autoNightDelay: 15, autoDayDelay: 60 };
		const said = (nm, src) => ic.diagnose(nm, { night: 0, ircut: 0, src: src },
			{ flips: 0, conflictS: 0 }).filter(x => x.id === 'mech-shadowed')[0];
		check('thresholds winning is left to the Legacy switch, not repeated here',
			!said(both, 2));
		check('a wired sensor winning over both is named as the sensor',
			/daylight sensor is wired/.test(said(both, 1).detail));
		// The delays are the sensor's own too now (OpenIPC/majestic#447): it
		// waits them out, so they are neither named as ignored nor blamed for
		// a missing countdown.
		// A majestic whose schema says the pin ignores the delays gets them
		// named again, and the countdown explained.
		const saidOld = ic.diagnose(both, { night: 0, ircut: 0, src: 1 },
			{ flips: 0, conflictS: 0 }, null, null, null, { dwell: { pin: false } })
			.filter(x => x.id === 'mech-shadowed')[0];
		check('an older majestic still has the delays named as ignored',
			/gain multiples and delays/.test(saidOld.detail) &&
			/no countdown appears/.test(saidOld.detail), saidOld.detail);
		check('the delays are not named as ignored under a sensor',
			!/delays/.test(said(both, 1).detail) &&
			!/countdown/.test(said(both, 1).detail), said(both, 1).detail);
		// The rows this names move on and off the page with the Legacy switch,
		// so it must not claim where they are. "below" outlived the layout it
		// described.
		check('it does not say where the ignored controls are',
			!/below/.test(said(both, 1).detail), said(both, 1).detail);
		// Nothing filled in, nothing being ignored, nothing to say.
		check('automatic mode deciding says nothing',
			!said(both, 4));
		// src 3 is the ADC pad, and the camera reads it only with both
		// thresholds set: they are what its reading is compared against. So
		// an ADC camera is a threshold camera in the ADC's units — the Legacy
		// switch is on and the automatic rows are off the page, exactly as
		// for src 2. It used to be treated like the pin, which first called
		// the levels a working photocell switches at "ignored"
		// (OpenIPC/majestic#367), then named hidden automatic rows and said
		// turning the ADC off would hand day/night to them, when it hands it
		// to the same pair read as gain.
		check('the ADC deciding is left to the Legacy switch as well',
			!said(both, 3), said(both, 3) && said(both, 3).detail);
		// A camera that has not reported a source is not accused of anything.
		check('an unknown source says nothing either', !said(both, null));

		// What it NAMES has to be what is there. The first cut named the
		// automatic multiples and delays whatever was set, on a path that
		// could fire with no automatic value at all — silence traded for a
		// confident wrong account of somebody's configuration.
		const thrOnly = { lightMonitor: true, minThreshold: 2000,
			maxThreshold: 14000 };
		check('a shadowed threshold pair is named without inventing the rest',
			/the day and night thresholds set but ignored/
				.test(said(thrOnly, 1).detail.replace(/\s+/g, ' ')) &&
			!/gain multiples/.test(said(thrOnly, 1).detail),
			said(thrOnly, 1).detail);
		check('and the countdown clause is only spoken about automatic mode',
			!/no countdown/.test(said(thrOnly, 1).detail));
		check('under the ADC a threshold pair alone is not reported as ignored',
			!said(thrOnly, 3));
		check('both shadowed sets are named together',
			/gain multiples and the day and night thresholds/
				.test(said(both, 1).detail.replace(/\s+/g, ' ')),
			said(both, 1).detail);
		// The day gain multiple and both delays ship with defaults and are
		// seeded on every camera, so their presence is not evidence anyone
		// asked for automatic mode — that is the difference between saying it
		// and shouting it.
		// No threshold pair here, deliberately: a typed pair being overruled is
		// itself somebody's setting going unused, so including one would make
		// this warn for a reason that has nothing to do with the seeded
		// automatic values it is about.
		const seeded = { lightMonitor: true, lightSensorPin: 66,
			autoDayGain: 2, autoNightDelay: 15, autoDayDelay: 60 };
		check('defaults alone are stated, not warned about',
			said(seeded, 1).level === 'info', said(seeded, 1).level);
		check('a threshold pair overruled by the sensor is a warning',
			said({ lightMonitor: true, lightSensorPin: 66, minThreshold: 2000,
				maxThreshold: 14000 }, 1).level === 'warning');
		check('a night gain multiple somebody typed is a warning',
			said(both, 1).level === 'warning');
		// The day gain multiple is an automatic control too; leaving it out of
		// the set meant a camera holding only that one got a row note and no
		// section explanation at all.
		check('the day gain multiple counts as an automatic setting',
			!!said({ lightMonitor: true, minThreshold: 1, maxThreshold: 2,
				autoDayGain: 2 }, 1));
	}

	group('diagnose: hunting, and the ordering of what it all reports');
	{
		const cfg = { irCutPin1: 11, lightSensorPin: 66, lightMonitor: true };
		check('repeated switching is flagged',
			ic.diagnose(cfg, { night: 0, ircut: 0 }, { flips: 3, conflictS: 0 })
				.some(x => x.id === 'hunting'));
		check('two switches in the window is not',
			!ic.diagnose(cfg, { night: 0, ircut: 0 }, { flips: 2, conflictS: 0 })
				.some(x => x.id === 'hunting'));

		// The finding used to state that automatic mode backs off after each
		// flip. Nothing had measured that, and the daemon publishes the very
		// number that would show it — so the sentence is now read off the
		// gauge. It appears only when the camera is genuinely waiting longer
		// than it was asked to, and stays silent otherwise, which is the whole
		// difference between a reading and a claim. Testable only here: it
		// takes a camera hunting at dusk, which is not a thing that can be
		// arranged on demand.
		const auto = { lightMonitor: true, irCutPin1: 11,
			autoNightDelay: 15, autoDayDelay: 60 };
		const hunt = (s) => ic.diagnose(auto, s, { flips: 3, conflictS: 0 })
			.filter(x => x.id === 'hunting')[0].detail;
		check('a stretched wait is reported as the camera\'s own number',
			/stretched its wait to 240 s, up from the 60 s/.test(
				hunt({ night: 1, ircut: 1, src: 4, dwell: 240 })),
			hunt({ night: 1, ircut: 1, src: 4, dwell: 240 }));
		check('a dwell equal to what was asked claims no backoff',
			!/stretched/.test(hunt({ night: 1, ircut: 1, src: 4, dwell: 60 })),
			hunt({ night: 1, ircut: 1, src: 4, dwell: 60 }));
		check('and the direction decides which delay it is compared against',
			!/stretched/.test(hunt({ night: 0, ircut: 0, src: 4, dwell: 15 })) &&
			/up from the 15 s/.test(hunt({ night: 0, ircut: 0, src: 4, dwell: 40 })),
			hunt({ night: 0, ircut: 0, src: 4, dwell: 40 }));
		check('a camera that publishes no dwell gauge is not spoken for',
			!/stretched/.test(hunt({ night: 1, ircut: 1, src: 4, dwell: null })));
		const many = ic.diagnose(
			{ lightMonitor: true, minThreshold: 9, maxThreshold: 9 },
			{ night: 0, ircut: 1 }, { flips: 9, conflictS: 600 });
		check('the fault outranks the warnings', many[0].level === 'danger', many[0].level);
		check('and every level is sorted below the one before it',
			many.every((f, i) => i === 0 ||
				({ danger: 3, warning: 2, info: 1 })[f.level] <=
				({ danger: 3, warning: 2, info: 1 })[many[i - 1].level]),
			many.map(x => x.level).join(','));
	}

	group('diagnose: the config that cannot settle, before anything is seen');
	{
		// The configuration a gk7205v300 + IMX335 flaps on. Every runtime
		// check in this file needed somebody to be watching; these need
		// nothing but the config, which is what a distant owner opening this
		// page for ten seconds actually has.
		const bad = { lightMonitor: true, irCutPin1: 11, irCutPin2: 10,
			autoNightDelay: 5, autoDayDelay: 5,
			autoNightGain: 1, autoDayGain: 200 };
		const f = ic.diagnose(bad, null, null);
		const taut = f.filter(x => x.id === 'nightgain-tautology')[0];
		check('a 1x night threshold is called out with no sample at all',
			!!taut);
		check('and as a fault, not a nuisance',
			taut && taut.level === 'danger', taut && taut.level);
		check('it says why raising the delays will not help',
			taut && /only makes the cycle slower/.test(taut.detail),
			taut && taut.detail);
		check('the out-of-range day gain is reported too',
			f.some(x => x.id === 'range-autoDayGain'));
		check('and the in-range night gain is not',
			!f.some(x => x.id === 'range-autoNightGain'));

		// 2x is the lowest threshold that can ever be false. A camera
		// deliberately switching at the first doubling of gain is a normal
		// setup and must sail through.
		check('2x is a workable threshold and is left alone',
			!ic.diagnose(Object.assign({}, bad, { autoNightGain: 2,
				autoDayGain: 2 }), null, null)
				.some(x => x.id === 'nightgain-tautology'));

		// Which mechanism is live is the camera's to say, not something to
		// rebuild out of config keys -- the settings page states that rule
		// for the notes it puts under these same fields. It matters here
		// because the ADC source has no control on this page at all: a
		// config-only test cannot name it, so a camera on its light sensor
		// pad would be read as running on gain and accused of a fault that
		// is not deciding anything.
		const withSrc = (src) => ic.diagnose(
			{ lightMonitor: true, irCutPin1: 11, autoNightGain: 1 },
			{ night: 0, ircut: 0, src: src }, null);
		check('the camera saying "automatic" is what raises it',
			withSrc(4).some(x => x.id === 'nightgain-tautology'));
		check('a camera on its ADC pad is not accused',
			!withSrc(3).some(x => x.id === 'nightgain-tautology'));
		check('nor one on a sensor pin it reported itself',
			!withSrc(1).some(x => x.id === 'nightgain-tautology'));
		check('nor one on thresholds it reported itself',
			!withSrc(2).some(x => x.id === 'nightgain-tautology'));
		// The fallback is the whole value of this finding: it must still
		// answer before the first heartbeat, and on a daemon too old to
		// publish the gauge at all.
		check('with no sample yet the config still answers',
			ic.diagnose({ lightMonitor: true, irCutPin1: 11,
				autoNightGain: 1 }, null, null)
				.some(x => x.id === 'nightgain-tautology'));

		// The key is inert under any other source, and a finding about a
		// setting that is not running sends someone to fix the wrong thing.
		check('a camera on a light sensor pin is not accused of it',
			!ic.diagnose({ lightMonitor: true, irCutPin1: 11,
				lightSensorPin: 66, autoNightGain: 1 }, null, null)
				.some(x => x.id === 'nightgain-tautology'));

		// Both are declared as whole numbers. 2.5 sits inside the bounds and
		// is still not a value the form or the API would take, so a bounds
		// test alone lets through exactly the shape a hand edit produces.
		const dec = ic.diagnose({ lightMonitor: true, irCutPin1: 11,
			autoNightGain: 2.5 }, { night: 0, ircut: 0, src: 4 }, null)
			.filter(x => x.id === 'range-autoNightGain')[0];
		check('a fractional gain is caught even though it is in range', !!dec);
		check('and is named as the fraction it is, not as out of range',
			dec && /not a whole number/.test(dec.detail), dec && dec.detail);

		// The range is the camera's own where the page has its schema: a
		// build that stops at 64 and 16 is told so, one that takes 256 and
		// 128 is not, and without a schema only what no build takes is said.
		const high = { lightMonitor: true, irCutPin1: 11,
			autoNightGain: 100, autoDayGain: 80 };
		const ranged = (nm, ranges) => ic.diagnose(nm, null, null, null, null,
			undefined, { ranges: ranges }).filter(x => /^range-/.test(x.id));
		const older = ranged(high, { autoNightGain: [1, 64], autoDayGain: [1, 16] });
		check('a high gain is out of range on a camera that stops at 64 and 16',
			older.length === 2);
		check('and the sentence names that camera\'s own limit',
			older.some(x => /1–64/.test(x.detail)) &&
			older.some(x => /1–16/.test(x.detail)));
		check('and is fine on one that takes 256 and 128',
			!ranged(high, { autoNightGain: [1, 256], autoDayGain: [1, 128] }).length);
		check('with no schema it is not faulted', !ranged(high).length);
		const read = ic.gainRanges({ properties: { nightMode: { properties: {
			autoNightGain: { minimum: 1, maximum: 64 }, autoDayGain: {} } } } });
		check('the ranges are read from the schema, and only where it has them',
			JSON.stringify(read) === '{"autoNightGain":[1,64]}', JSON.stringify(read));
		check('no schema reads as no ranges',
			JSON.stringify(ic.gainRanges(null)) === '{}');
		check('with no schema 257x still is',
			ranged(Object.assign({}, high, { autoNightGain: 257 })).length === 1);

		// One boot must not say a value is both shadowed and in use.
		const shadowed = ic.diagnose({ lightMonitor: true, irCutPin1: 11,
			autoDayGain: 200 }, { night: 0, ircut: 0, src: 1 }, null)
			.filter(x => x.id === 'range-autoDayGain')[0];
		check('a shadowed out-of-range value is still reported', !!shadowed);
		check('but not as one the camera is running on',
			shadowed && !/running on it/.test(shadowed.detail),
			shadowed && shadowed.detail);
		check('and it says when it would bite instead',
			shadowed && /would be used as written if/.test(shadowed.detail));
		check('nor one on a threshold pair',
			!ic.diagnose({ lightMonitor: true, irCutPin1: 11,
				minThreshold: 100, maxThreshold: 200, autoNightGain: 1 },
			null, null).some(x => x.id === 'nightgain-tautology'));
		check('nor one with automatic day/night switched off',
			!ic.diagnose({ lightMonitor: false, irCutPin1: 11,
				autoNightGain: 1 }, null, null)
				.some(x => x.id === 'nightgain-tautology'));
	}

	group('diagnose: the camera\'s own hour beats the browser\'s five minutes');
	{
		const cfg = { irCutPin1: 11, irCutPin2: 10, lightMonitor: true,
			autoNightGain: 8, autoDayGain: 2 };
		const at = (flips1h, trackFlips) => ic.diagnose(cfg,
			{ night: 0, ircut: 0, src: 4, flips1h: flips1h },
			{ flips: trackFlips, conflictS: 0 })
			.filter(x => x.id === 'hunting')[0];

		// The whole point: the tracker has seen nothing, because this page
		// has only just loaded. The camera has been counting the entire time.
		check('a flap is caught on a freshly opened page',
			!!at(40, 0));
		check('and reported as wear, not a nuisance',
			at(40, 0).level === 'danger', at(40, 0).level);
		check('the count is attributed to the camera, not to us',
			/40 switches in the last hour, counted by the camera itself/
				.test(at(40, 0).detail), at(40, 0).detail);
		check('a settled camera says nothing however long we watch',
			!at(0, 9));
		check('and two honest switches in an hour are not a flap',
			!at(2, 0));

		// The fallback has to keep working, or every camera running a daemon
		// older than these gauges silently loses the check it already had.
		const old = ic.diagnose(cfg, { night: 0, ircut: 0, src: 4 },
			{ flips: 3, conflictS: 0 }).filter(x => x.id === 'hunting')[0];
		check('a daemon that publishes no count falls back to the tracker',
			!!old);
		check('and is still only a warning, since five minutes is weaker',
			old.level === 'warning', old.level);
		check('with the count worded as ours',
			/3 switches in the last 5 minutes/.test(old.detail), old.detail);

		// Two banners for one fault, with contradictory advice, is worse than
		// one: sitting out a passing security lamp is the fix for a scene
		// problem and is exactly wrong for a config that can never settle.
		const both = ic.diagnose(
			Object.assign({}, cfg, { autoNightGain: 1 }),
			{ night: 0, ircut: 0, src: 4, flips1h: 40 },
			{ flips: 0, conflictS: 0 });
		const h = both.filter(x => x.id === 'hunting')[0];
		check('with the cause already named, the advice defers to it',
			!/security lamp/.test(h.detail), h.detail);
		check('and says what the flapping is costing',
			/wearing it out/.test(h.detail), h.detail);
		check('the fault sorts above the symptom',
			both[0].id === 'nightgain-tautology', both[0].id);
	}

	group('tracker: durations from the clock, never from a sample count');
	{
		const t = ic.tracker();
		// The heartbeat skips ticks on a busy camera, so counting samples would
		// call a 30s disagreement 6s long, or the reverse.
		t.push({ night: 0, ircut: 1 }, 100);
		check('a disagreement starts at zero', t.push({ night: 0, ircut: 1 }, 100).conflictS === 0);
		check('and is measured off the clock',
			t.push({ night: 0, ircut: 1 }, 140).conflictS === 40);
		check('agreement clears it',
			t.push({ night: 0, ircut: 0 }, 150).conflictS === 0);
		check('and it starts again from there',
			t.push({ night: 1, ircut: 0 }, 160).conflictS === 0 &&
			t.push({ night: 1, ircut: 0 }, 170).conflictS === 10);
	}

	group('tracker: an outage is not something that was observed');
	{
		const t = ic.tracker();
		// A disagreement standing when the camera went away, then a gap, then
		// the same disagreement back. Carrying the timer across would bill the
		// whole offline stretch as one continuing fault and alert immediately.
		t.push({ night: 0, ircut: 1 }, 100);
		check('the conflict starts accruing', t.push({ night: 0, ircut: 1 }, 120).conflictS === 20);
		t.push(null, 130);
		check('an unreachable camera clears it',
			t.push({ night: 0, ircut: 1 }, 400).conflictS === 0);
		// And a state that differed across the gap is not a switch anybody saw.
		const t2 = ic.tracker();
		t2.push({ night: 0, ircut: 0 }, 0);
		t2.push(null, 10);
		check('nor does the gap invent a flip',
			t2.push({ night: 1, ircut: 1 }, 20).flips === 0);
	}

	group('diagnose: a boolean is not GPIO zero');
	{
		// Number(false) is 0 and GPIO 0 is a real pin, so a hand-edited yaml
		// carrying `irCutPin1: false` used to read as a configured pad and
		// silence the very finding that would have explained the picture.
		check('false does not count as a configured pin',
			ic.diagnose({ irCutPin1: false }, null, null).some(x => x.id === 'no-pins'));
		check('true does not either',
			ic.diagnose({ irCutPin1: true }, null, null).some(x => x.id === 'no-pins'));
		check('but pin 0 still does count',
			!ic.diagnose({ irCutPin1: 0 }, null, null).some(x => x.id === 'no-pins'));
		check('and a numeric string counts',
			!ic.diagnose({ irCutPin1: '11' }, null, null).some(x => x.id === 'no-pins'));
	}

	group('tracker: flips age out of the window');
	{
		const t = ic.tracker();
		let r = t.push({ night: 0, ircut: 0 }, 0);
		check('the first sample is not a flip', r.flips === 0);
		[1, 2, 3].forEach(i => { r = t.push({ night: i % 2, ircut: i % 2 }, i * 10); });
		check('three switches inside the window count three', r.flips === 3, r.flips);
		// 300s later the same three are history and must not still be raising
		// an alarm about a dusk that has long since passed.
		r = t.push({ night: 1, ircut: 1 }, 400);
		check('they age out of the window', r.flips === 0, r.flips);
	}

	group('look: three answers, because "cannot tell" is one of them');
	{
		check('magenta looks open', ic.look(st(MAGENTA)) === 'open');
		check('an ordinary frame looks coloured', ic.look(st(GREENY)) === 'colour');
		check('a mono frame answers neither', ic.look(st(GREY)) === 'none');
		check('a dark frame answers neither', ic.look(st([8, 8, 8])) === 'none');
	}

	group('tracker: a picture that stopped agreeing is not still agreeing');
	{
		const t = ic.tracker();
		check('one open frame is a run of one', t.picture('open') === 1);
		check('and it accumulates', t.picture('open') === 2 && t.picture('open') === 3);
		// Reset, not decrement: an ordinary frame in the middle means the run
		// of magenta frames ended, and starting again from 2 would let an
		// alternating sequence reach the threshold it never actually held.
		check('an ordinary frame resets it', t.picture('colour') === 0);
		check('a frame that could not tell resets it too',
			t.picture('open') === 1 && t.picture('none') === 0);
	}

	group('diagnose: the picture corroborates, it does not accuse');
	{
		const day = { night: 0, ircut: 0 };
		const opened = (n) => ({ look: 'open', streak: n });
		const wired = { irCutPin1: 11, irCutPin2: 10 };

		// With no pins the picture only sharpens a finding that already stands
		// on the configuration alone — one banner, two agreeing signals.
		const bare = ic.diagnose({}, day, {}, opened(6));
		check('it is still the no-pins finding', bare[0].id === 'no-pins');
		check('and it says the picture agrees', /picture agrees/.test(bare[0].detail));
		check('while without the picture it does not',
			!/picture agrees/.test(ic.diagnose({}, day, {}, null)[0].detail));

		// With pins set the configuration looks right, so the picture may only
		// ask for a measurement.
		const w = ic.diagnose(wired, day, {}, opened(6));
		check('configured pins get their own finding',
			w.some(x => x.id === 'picture-open' && x.level === 'warning'),
			JSON.stringify(w.map(x => x.id)));
		check('worded as a prompt to run the test',
			/run the IR-cut test/.test(w.find(x => x.id === 'picture-open').detail));
		// The innocent readings have to be named, or the banner is an
		// accusation dressed as an observation.
		check('and it names what it cannot rule out',
			/IR lamp|magenta light/.test(w.find(x => x.id === 'picture-open').detail));
	}

	group('diagnose: when the picture is not allowed to speak');
	{
		const day = { night: 0, ircut: 0 };
		const wired = { irCutPin1: 11 };
		const said = (nm, s, pic) => ic.diagnose(nm, s, {}, pic)
			.some(x => x.id === 'picture-open');

		check('one open frame is not enough', !said(wired, day, { look: 'open', streak: 1 }));
		check('nor is a run one short of the bar',
			!said(wired, day, { look: 'open', streak: ic.PIC_STREAK - 1 }));
		check('the bar itself is enough',
			said(wired, day, { look: 'open', streak: ic.PIC_STREAK }));
		// An open filter at night is the filter doing its job.
		check('a magenta picture in NIGHT mode says nothing',
			!said(wired, { night: 1, ircut: 1 }, { look: 'open', streak: 9 }));
		// Without a sample there is no way to know it is not night, and
		// guessing would turn every unreachable camera into a warning.
		check('with no sample at all it says nothing',
			!said(wired, null, { look: 'open', streak: 9 }));
		check('an ordinary picture says nothing', !said(wired, day, { look: 'colour', streak: 9 }));
		// An absent gauge is not a camera reporting day. main.js publishes null
		// for a majestic that does not emit night_enabled, and coercing that to
		// 0 would let the picture warn about an open filter on a camera that
		// never reported day or night at all.
		check('a camera that reports no day/night state says nothing',
			!said(wired, { night: null, ircut: null }, { look: 'open', streak: 9 }));
		check('...nor one reporting undefined',
			!said(wired, { ircut: 0 }, { look: 'open', streak: 9 }));
		check('a frame that could not tell says nothing',
			!said(wired, day, { look: 'none', streak: 9 }));
		// And it must never be reported as health: there is no "the filter is
		// fine" finding for a good-looking frame to produce.
		check('a good picture produces no reassurance either',
			ic.diagnose(wired, day, {}, { look: 'colour', streak: 99 })
				.every(x => x.level !== 'ok'));
	}

	// -----------------------------------------------------------------------
	// The picture raises a suspicion and says so; the test is the measurement
	// that answers it. A page that goes on asking after the answer is a page
	// with no way out of a question it asked — which is what sent the reporter
	// of #492 looking for a dismiss button (#498).
	group('diagnose: a verdict settles what the picture only suspected');
	{
		const day = { night: 0, ircut: 0 };
		const wired = { irCutPin1: 11, irCutPin2: 10 };
		const open = { look: 'open', streak: 9 };
		const said = (nm, tested) => ic.diagnose(nm, day, {}, open, tested)
			.some(x => x.id === 'picture-open');
		const ok = (nm) => ({ id: 'ok', wiring: ic.wiringKey(nm), at: 1 });

		check('with no test on record the picture is still asked about',
			said(wired, null));
		check('a test that found the filter moves settles it',
			!said(wired, ok(wired)));

		// Each of the four settings a verdict depends on, because a verdict
		// about one wiring is not a verdict about another. The daylight sensor
		// and the lamp are deliberately NOT in that set: moving them changes
		// nothing about what a pulse does.
		check('...but not after the coils are swapped',
			said(wired, ok({ irCutPin1: 10, irCutPin2: 11 })));
		check('...nor after a coil is cleared',
			said(wired, ok({ irCutPin1: 11 })));
		check('...nor after the single-pad invert is turned on',
			said(wired, ok({ irCutPin1: 11, irCutPin2: 10, irCutSingleInvert: true })));
		check('...nor after the filter is parked and driven again',
			said(wired, ok({ irCutPin1: 11, irCutPin2: 10, irCut: 'off' })));
		check('while moving the daylight sensor keeps it',
			!said(Object.assign({ lightSensorPin: 66 }, wired), ok(wired)));

		// A verdict that found a FAULT is not an answer that silences: the
		// fault is the news. The page forgets rather than storing those, and
		// one arriving here from an older store must not silence either.
		['inverted', 'stuck-open', 'stuck-closed', 'unclear'].forEach((id) =>
			check('a verdict of "' + id + '" does not silence the picture',
				said(wired, { id: id, wiring: ic.wiringKey(wired), at: 1 })));

		// Shape, because the record comes out of a store anyone can edit.
		check('a record with no wiring silences nothing',
			said(wired, { id: 'ok' }));
		check('an empty record silences nothing', said(wired, {}));

		// It settles the PICTURE, and nothing else. A camera that cannot move
		// its filter at all is a configuration fault, and no measurement of a
		// different wiring speaks to it.
		const noPins = ic.diagnose({}, day, {}, open,
			{ id: 'ok', wiring: ic.wiringKey({}), at: 1 });
		check('a settled verdict does not silence the missing-pin finding',
			noPins.some(x => x.id === 'no-pins'), noPins.map(x => x.id).join(','));
	}

	group('wiringKey: what a verdict is about');
	{
		const k = ic.wiringKey;
		check('two spellings of the same wiring agree',
			k({ irCutPin1: 11, irCutPin2: 10 }) === k({ irCutPin1: '11', irCutPin2: '10' }));
		// Absent and parked are different states of the same camera, and a
		// verdict taken in one says nothing about the other.
		check('an absent key is not the same as a set one',
			k({ irCutPin1: 11 }) !== k({ irCutPin1: 11, irCutPin2: 0 }));
		// GPIO 0 is a real pad, so it must not read as "no pad".
		check('pad 0 is a pad', k({ irCutPin1: 0 }) !== k({}));
		// Absent means the daemon drives the filter: an older majestic has no
		// such key, and reading that as parked would discard every verdict
		// taken on one.
		check('an absent drive switch reads as on',
			k({ irCutPin1: 11 }) === k({ irCutPin1: 11, irCut: 'auto' }));

		// The stamp is whether the filter is DRIVEN, not which of the two
		// driven modes it is in. A verdict says the filter moves when the
		// camera pulses the pads; moving day/night in or out of the job does
		// not change what a pulse does, and stamping the mode itself would
		// throw a good measurement away the moment somebody turned automatic
		// switching on.
		check('manual and auto are the same wiring to a verdict',
			k({ irCutPin1: 11, irCut: 'manual' }) === k({ irCutPin1: 11, irCut: 'auto' }));
		check('...and off is not',
			k({ irCutPin1: 11, irCut: 'off' }) !== k({ irCutPin1: 11, irCut: 'auto' }));
		check('an unreadable mode reads as driven',
			k({ irCutPin1: 11, irCut: 'atuo' }) === k({ irCutPin1: 11, irCut: 'auto' }));
	}

	// -----------------------------------------------------------------------
	// A refused snapshot used to arrive as `HTTP 503` and nothing else, which
	// is true, useless, and reads exactly like the camera being off. majestic
	// answers with a sentence naming the cause and the way out; this is the
	// only thing standing between that sentence and the person reading it.
	group('refusal: the camera\'s own words survive the status code');
	{
		const res = (status, body, fail) => ({
			status: status,
			text: () => (fail ? Promise.reject(new Error('no body'))
				: Promise.resolve(body)),
		});
		const MJ = '<html><head><title>503 Service Unavailable</title></head>' +
			'<body><h1>503 Service Unavailable</h1>the JPEG encoder is not ' +
			'running; check the streamer log</body></html>';

		ic.refusal(res(503, MJ)).then((e) => {
			check('the sentence after the heading is the message',
				e.message === 'the JPEG encoder is not running; check the streamer log',
				e.message);
			check('the status rides along', e.status === 503);
			check('and the reason is separable from the message',
				e.reason === e.message);
			// Taking the whole body would read the status line back twice.
			check('the heading is not repeated into it',
				e.message.indexOf('Service Unavailable') < 0);

			// Everything below is a body that is not majestic's: a proxy's
			// error page, a captive portal, a truncated response. None of them
			// proves anything about the camera, so none of them may be quoted
			// at somebody as if the camera had said it.
			return ic.refusal(res(503, '<html><body>' + 'x'.repeat(900) + '</body></html>'));
		}).then((e) => {
			check('an implausibly long body falls back to the status',
				e.message === 'HTTP 503', e.message);
			return ic.refusal(res(502, '<html><head></head><body></body></html>'));
		}).then((e) => {
			check('so does an empty one', e.message === 'HTTP 502', e.message);
			return ic.refusal(res(500, '', true));
		}).then((e) => {
			check('and a body that could not be read at all',
				e.message === 'HTTP 500', e.message);
			// It is going into textContent, so it must come back as text. A
			// body echoing markup must not arrive still carrying it.
			return ic.refusal(res(503, '<h1>503</h1>no scaler <b>left</b> for it'));
		}).then((e) => {
			check('the tags are stripped rather than passed on',
				e.message === 'no scaler left for it', e.message);
			done();
		});
	}
}

// What majestic's schema says about the delays and each light sensor.
{
	const ic = require('../www/a/ircut-check.js');
	const schemaWith = (all) => ({ properties: { nightMode: { properties: {
		autoNightDelay: { 'x-requires': { all: all } } } } } });
	// Current majestic: a set pin, and the ADC on, each satisfy a clause.
	const now = schemaWith([
		{ any: [{ field: 'nightMode.minThreshold', unset: true },
			{ field: 'nightMode.adcReadout', equals: 'true' },
			{ field: 'nightMode.lightSensorPin', unset: false }] },
	]);
	// Before OpenIPC/majestic#447: the pin had to be unset.
	const old = schemaWith([
		{ field: 'nightMode.lightSensorPin', message: 'pin outranks' },
		{ any: [{ field: 'nightMode.minThreshold', unset: true },
			{ field: 'nightMode.adcReadout', equals: 'true' }] },
	]);
	const ok = (name, cond, got) => check(name, cond, got === undefined ? '' : JSON.stringify(got));
	console.log('sensorDwell: what the schema says about the delays');
	ok('current majestic: the pin keeps the delays', ic.sensorDwell(now, 'lightSensorPin') === true);
	ok('current majestic: the ADC keeps them', ic.sensorDwell(now, 'adcReadout') === true);
	ok('older majestic: not the pin', ic.sensorDwell(old, 'lightSensorPin') === false);
	ok('older majestic: still the ADC', ic.sensorDwell(old, 'adcReadout') === true);
	ok('no schema: unknown', ic.sensorDwell(null, 'lightSensorPin') === null);
	ok('no x-requires: unknown', ic.sensorDwell({ properties: {} }, 'adcReadout') === null);
}

// What the page calls a photocell read from the ADC (#815). Every branch prints
// a confident name, and the wrong one sends the camera the other way at dusk.
{
	const ic = require('../www/a/ircut-check.js');
	const ok = (name, cond, got) => check(name, cond, got === undefined ? '' : JSON.stringify(got));
	const says = (hint) => ({ properties: { nightMode: { properties: { adcChannel: { hint: hint } } } } });
	const MV = says('The SAR ADC input the photocell is wired to: 0 for AIN0, 1 for AIN1. Readings are in millivolts.');
	const RAW = says('The SADC input the photocell is wired to. Readings are 0-1023.');
	// The HeimVision PE3020-W as its firmware configures it.
	const PE = { lightMonitor: true, adcReadout: true, adcInvert: true, adcChannel: 0,
		minThreshold: 300, maxThreshold: 1500 };
	const of = (o, schema) => ic.lightAdc(Object.assign({}, PE, o), schema || MV);
	console.log('lightAdc: the photocell on the ADC');
	ok('the PE3020-W: decides, on AIN0, in mV',
		of().decides && of().input === 'AIN0' && of().unit === 'mV', of());
	ok('high in daylight: night is below the lower level, day above the upper',
		/^Night below/.test(of().min.title) && /^Day above/.test(of().max.title) &&
		/to night .* under/.test(of().min.hint) && /to day .* over/.test(of().max.hint), of());
	const dark = of({ adcInvert: false });
	ok('low in daylight: the other way round',
		/^Day below/.test(dark.min.title) && /^Night above/.test(dark.max.title), dark);
	ok('the names agree with the marks on the chart', [true, false].every((inv) => {
		const nm = Object.assign({}, PE, { adcInvert: inv });
		const m = ic.monitorView(nm, { night_mode_source: 3, night_adc_raw: 1 }).marks;
		const a = ic.lightAdc(nm, MV);
		return a.min.title.toLowerCase().indexOf(m[0].label + ' ' + m[0].side) === 0 &&
			a.max.title.toLowerCase().indexOf(m[1].label + ' ' + m[1].side) === 0;
	}));
	ok('the page\'s own controls hold text', of({ adcReadout: 'true', adcInvert: 'true',
		adcChannel: '1', minThreshold: '300', maxThreshold: '1500', lightSensorPin: '' }).decides);
	ok('ADC off: no photocell', of({ adcReadout: false }) === null && of({ adcReadout: 'false' }) === null);
	ok('a sensor pin outranks it', !of({ lightSensorPin: 66 }).decides);
	ok('...and GPIO 0 is a pin, typed or as text',
		!of({ lightSensorPin: 0 }).decides && !of({ lightSensorPin: '0' }).decides);
	ok('one level missing decides nothing', !of({ minThreshold: '' }).decides && !of({ minThreshold: '' }).both);
	ok('a level of 0 is a level', of({ minThreshold: 0 }).decides);
	ok('levels crossed or equal decide nothing',
		!of({ minThreshold: 1500, maxThreshold: 300 }).decides && !of({ maxThreshold: 300 }).decides);
	ok('raw counts are not called millivolts, nor the input AIN',
		of({}, RAW).unit === '' && of({}, RAW).input === 'ADC 0' &&
		/own units/.test(of({}, RAW).min.hint), of({}, RAW));
	ok('a part with one input names no channel', of({ adcChannel: undefined }).input === 'ADC');
	ok('no schema: no unit', ic.lightAdc(PE, null).unit === '');
	const line = (o) => ic.monitorView(PE, { night_mode_source: 3, night_adc_raw: 40 }, 0, o);
	ok('the live line uses the unit it is given', /in millivolts\. /.test(line({ adcUnit: 'mV' }).line) &&
		line({ adcUnit: 'mV' }).unit === 'mV' && /own units/.test(line({}).line));
	const find = (nm, id) => ic.diagnose(Object.assign({}, PE, nm), null, null, {}).filter((f) => f.id === id)[0];
	const half = find({ minThreshold: undefined }, 'threshold-half');
	ok('a missing level is asked for by the name on its row',
		!!half && half.detail.indexOf('Fill in "' + of().min.title + '"') > 0 &&
		/or clear "Day above/.test(half.detail) && !/gain/.test(half.detail), half);
	const idle = ic.diagnose({ lightMonitor: true, adcReadout: true }, { src: 4 }, null, {})
		.filter((f) => f.id === 'auto-active')[0];
	ok('a photocell with no levels is not "no sensor"',
		!!idle && !/No sensor is wired/.test(idle.detail) && /photocell/.test(idle.detail), idle);
	const crossed = find({ minThreshold: 1500, maxThreshold: 300 }, 'thresholds');
	ok('crossed levels are named the same way',
		!!crossed && crossed.detail.indexOf(of().max.title) > 0 && !/night threshold/.test(crossed.detail), crossed);
}
