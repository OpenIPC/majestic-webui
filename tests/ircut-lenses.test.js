// The filter scan on a camera with several lenses.
//
// Which pads move which lens's filter is a claim about hardware no page can
// check by eye: pins credited to the wrong lens look exactly as right as the
// others, and saving them leaves one lens pink by day. So the fixture is a
// board: each filter has a lens, two pads and a position, and the scan is only
// told what the pictures look like.
'use strict';

const path = require('path');
const { check, group, done } = require('./assert');
const scan = require(path.join(__dirname, '..', 'www', 'a', 'ircut-scan.js'));

const pic = (open) => ({ gmin: open ? 0.98 : 0.03, n: 9000, lit: 0.9 });

// filters: {lens, open, close, spring, isOpen}. `close` null is a one-pad
// filter, open while `open` is held high (or closed, with `inverted`). `alone`
// is a driver chip: either pad high moves the filter, whatever the other one is.
function board(lenses, filters) {
	const log = [];
	let held = null;
	const f = filters.map((x) => Object.assign({ isOpen: false }, x));
	const isOpen = (i) => f.some((x) => x.lens === i &&
		(x.close === null ? (held === x.open) !== !!x.inverted : x.isOpen));
	return {
		log: log, f: f,
		io: {
			drive: (hi, lo) => {
				log.push(hi + '>' + lo);
				f.forEach((x) => {
					if (x.close === null) return;
					if (hi === x.open && (x.alone || lo === x.close)) x.isOpen = true;
					if (hi === x.close && (x.alone || lo === x.open)) x.isOpen = false;
				});
				return Promise.resolve({ done: true });
			},
			release: (a, b) => {
				log.push('float ' + a + ',' + b);
				f.forEach((x) => {
					if (x.spring && [a, b].some((p) => p === x.open || p === x.close))
						x.isOpen = true;
				});
				return Promise.resolve({ done: true });
			},
			hold: (p) => new Promise((res) => {
				held = p;
				setTimeout(() => { held = null; res({ done: true, ms: 2000 }); }, 5);
			}),
			look: () => Promise.resolve(Array.from({ length: lenses },
				(_, i) => pic(isOpen(i)))),
			wait: () => Promise.resolve(),
		},
	};
}
const said = (r) => r.finds.map((x) => x.lenses.map((i) => i + 1).join('+') + ':' +
	x.pins.irCutPin1 + '/' + x.pins.irCutPin2 +
	(x.against.length ? ' against ' + x.against.map((i) => i + 1) : '')).join(' ');
const LIST = [[1, 2], [10, 11], [5, 6], [12, 13], [20, 21]];
const go = (b, list, opts) => scan.run(b.io, list || LIST,
	Object.assign({ settleMs: 0, lenses: 2 }, opts));

const cases = [];
const it = (name, fn) => cases.push([name, fn]);

it('one pair moves both lenses', () => {
	const b = board(2, [{ lens: 0, open: 10, close: 11 }, { lens: 1, open: 10, close: 11 }]);
	return go(b).then((r) => {
		check('found once, for both', said(r) === '1+2:10/11', said(r));
		check('and nothing is tried after it', !b.log.some((l) => /^5>|^12>/.test(l)));
		const a = scan.assign(r.finds, 2, {});
		check('it is the camera\'s wiring', a.nightMode.irCutPin1 === 10 &&
			a.nightMode.irCutPin2 === 11 && a.lens1.irCutPin1 === null, JSON.stringify(a));
		check('both are left closed', b.f.every((x) => !x.isOpen));
	});
});

it('each lens has pads of its own', () => {
	const b = board(2, [{ lens: 0, open: 11, close: 10, isOpen: true },
		{ lens: 1, open: 12, close: 13 }]);
	const heard = [];
	b.io.onFind = (f, waiting) => heard.push(f.lenses + '|' + waiting);
	return go(b).then((r) => {
		check('each pair is credited to its own lens', said(r) === '1:11/10 2:12/13', said(r));
		check('the page hears of each, and who is left', heard.join(' ') === '0|1 1|',
			heard.join(' '));
		const a = scan.assign(r.finds, 2, {});
		check('each goes to its own section', a.lens1.irCutPin1 === 11 &&
			a.lens2.irCutPin2 === 13 && !a.nightMode, JSON.stringify(a));
		check('both are left closed', b.f.every((x) => !x.isOpen));
	});
});

// One ordering moves only the lens that is not already there.
it('one pair, with the filters standing opposite', () => {
	const b = board(2, [{ lens: 0, open: 10, close: 11, isOpen: true },
		{ lens: 1, open: 10, close: 11 }]);
	return go(b).then((r) =>
		check('is still one pair for both lenses', said(r) === '1+2:10/11', said(r)));
});

it('two filters wired against each other on one pair', () => {
	const b = board(2, [{ lens: 0, open: 10, close: 11 }, { lens: 1, open: 11, close: 10 }]);
	return go(b).then((r) => {
		check('are told apart', r.finds.length === 1 && r.finds[0].lenses.length === 1 &&
			r.finds[0].against.length === 1, said(r));
		check('and the pads are not staged for both',
			Object.keys(scan.assign(r.finds, 2, {})).length === 1);
	});
});

it('three wires: the opening pad is common', () => {
	const b = board(2, [{ lens: 0, open: 10, close: 11 }, { lens: 1, open: 10, close: 12 }]);
	return go(b, [[10, 11], [11, 12], [10, 12]]).then((r) => {
		check('both are found', said(r) === '1:10/11 2:10/12', said(r));
		check('and both are left closed', b.f.every((x) => !x.isOpen));
	});
});

it('only one lens has a filter', () => {
	const b = board(2, [{ lens: 1, open: 12, close: 13, spring: true }]);
	return go(b).then((r) => {
		check('it is found', said(r) === '2:12/13', said(r));
		check('the scan went on to the end for the other', r.done === true &&
			b.log.indexOf('20>21') >= 0);
		check('a brake-held filter is still left closed', !b.f[0].isOpen);
	});
});

it('a filter held by one pad beside a pulsed one', () => {
	const b = board(2, [{ lens: 0, open: 10, close: 11 },
		{ lens: 1, open: 20, close: null, inverted: true }]);
	return go(b).then((r) => {
		check('both are found', said(r) === '1:10/11 2:20/null', said(r));
		const a = scan.assign(r.finds, 2, {});
		check('with the polarity measured', a.lens2.irCutSingleInvert === true &&
			a.lens2.irCutPin2 === null, JSON.stringify(a));
	});
});

it('carrying on: a lens already answered', () => {
	const b = board(2, [{ lens: 0, open: 10, close: 11 }, { lens: 1, open: 12, close: 13 }]);
	return go(b, LIST, { answered: [0] }).then((r) =>
		check('is not found again', said(r) === '2:12/13', said(r)));
});

it('what is configured already', () => {
	const f = [{ lenses: [0], against: [], pins: { irCutPin1: 10, irCutPin2: 11 } }];
	const a = scan.assign(f, 2, { nightMode: { irCutPin1: 11, irCutPin2: 10 } });
	check('coils a lens has taken leave Day / Night', a.nightMode &&
		a.nightMode.irCutPin1 === null && a.nightMode.irCutPin2 === null, JSON.stringify(a));
	check('others stay', !scan.assign(f, 2,
		{ nightMode: { irCutPin1: 30, irCutPin2: 31 } }).nightMode);
	check('pad 0 is a pad', !!scan.assign(
		[{ lenses: [0], against: [], pins: { irCutPin1: 0, irCutPin2: 1 } }], 2,
		{ nightMode: { irCutPin1: 0, irCutPin2: 1 } }).nightMode);
	return Promise.resolve();
});

// Measured on an HI3519DV500: opening shows after 0.6 s, closing after 4.2 s,
// because the white balance lets go of the infrared picture slowly. The clock
// is the test's own, advanced by the scan's waits.
function slow(b) {
	let now = 0;
	const shown = [], coming = [];
	// What the picture will show, and from when, counted from the drive.
	const after = (r) => b.io.look().then((v) => {
		v.forEach((st, i) => {
			const last = coming[i] ? coming[i].st : shown[i];
			if (st.gmin === last.gmin) return;
			coming[i] = { st: st, at: now + (st.gmin > last.gmin ? 600 : 4200) };
		});
		return r;
	});
	const first = b.io.look().then((v) => v.forEach((st, i) => { shown[i] = st; }));
	return Object.assign({}, b.io, {
		wait: (ms) => { now += ms; return Promise.resolve(); },
		drive: (x, y) => first.then(() => b.io.drive(x, y)).then(after),
		release: (x, y) => first.then(() => b.io.release(x, y)).then(after),
		look: () => first.then(() => shown.map((st, i) => {
			if (coming[i] && now >= coming[i].at) {
				shown[i] = coming[i].st;
				coming[i] = null;
			}
			return shown[i];
		})),
		hold: undefined,
	});
}
// The same board's second lens: 36 opens, 39 closes, each on its own. A filter
// found open made every pair with 39 in it look like the answer.
[false, true].forEach((open) => {
	[(b) => b.io, slow].forEach((clock, i) => {
		it('pads that work alone, filter ' + (open ? 'open' : 'closed') +
				(i ? ', shown late' : ''), () => {
			const b = board(2, [{ lens: 1, open: 36, close: 39, alone: true, isOpen: open }]);
			const bank = [[38, 39], [36, 37], [37, 38], [36, 38], [37, 39], [36, 39]];
			return scan.run(clock(b), bank, { lenses: 2 }).then((r) => {
				check('the pair is the one that does both', said(r) === '2:36/39', said(r));
				check('and it is left closed', !b.f[0].isOpen);
			});
		});
	});
});

[1, 2].forEach((n) => {
	[false, true].forEach((open) => {
		it('a closing move that shows late, ' + n + ' lens(es), filter ' +
				(open ? 'open' : 'closed'), () => {
			const b = board(n, [{ lens: 0, open: 11, close: 10, isOpen: open }]);
			return scan.run(slow(b), [[10, 11], [12, 13], [1, 2], [5, 6]], { lenses: n })
				.then((r) => {
					const p = n === 1 ? r.pins : (r.finds[0] || {}).pins;
					check('is credited to the pair that made it, the right way round',
						!!p && p.irCutPin1 === 11 && p.irCutPin2 === 10, String(JSON.stringify(p)));
					check('and the filter is left closed', !b.f[0].isOpen);
				});
		});
	});
});

it('an open filter, its pair anywhere in the list and either way round', () => {
	const many = [];
	for (let p = 20; p < 48; p += 2) many.push([p, p + 1]);
	const wrong = [];
	let p = Promise.resolve();
	many.forEach((pair) => [[pair[0], pair[1]], [pair[1], pair[0]]].forEach((w) => {
		p = p.then(() => {
			const b = board(2, [{ lens: 1, open: w[0], close: w[1], isOpen: true }]);
			return scan.run(slow(b), many, { lenses: 2 }).then((r) => {
				if (said(r) !== '2:' + w[0] + '/' + w[1] || b.f[0].isOpen)
					wrong.push(w + ' gave ' + (said(r) || 'nothing'));
			});
		});
	}));
	return p.then(() => check('is found every time', !wrong.length, wrong.join('; ')));
});

it('a pair still to be gone over again', () => {
	const b = board(1, [{ lens: 0, open: 99, close: 98, isOpen: true }]);
	const io = slow(b), marks = {};
	const release = io.release;
	io.release = (x, y, o) => {
		const k = Math.min(x, y);
		(marks[k] = marks[k] || []).push(!!(o && o.again));
		return release(x, y);
	};
	return scan.run(io, LIST, {}).then((r) => {
		check('is handed back as not done, then as done', r.done === true &&
			LIST.every((q) => String(marks[Math.min(q[0], q[1])]) === 'true,false'),
			JSON.stringify(marks));
	});
});

it('the light changes while a pair is tried', () => {
	const b = board(1, []);
	let looks = 0;
	const io = Object.assign({}, b.io, { hold: undefined,
		look: () => Promise.resolve([pic(++looks > 3)]) });
	return scan.run(io, LIST, { settleMs: 0 }).then((r) => {
		check('is not a find', !r.found && r.done === true, JSON.stringify(r));
		check('and the scan goes on', b.log.indexOf('21>20') >= 0);
	});
});

it('the lenses to look through, from the camera\'s sources', () => {
	const eye = require(path.join(__dirname, '..', 'www', 'a', 'lens-eye.js'));
	const main = (camera, id, codec) => ({ camera: camera, kind: 'sensor', streams: [
		{ id: id, subtype: 'main', codec: codec || 'h265', present: true }] });
	// An HI3519DV500: no combined picture, camera 1 is camera 0 again.
	const two = eye.lenses([main(0, 0), main(1, 0), main(2, 6)]);
	check('two sensors are two lenses', two.map((l) => l.camera + ':' + l.stream.id)
		.join(' ') === '1:0 2:6', JSON.stringify(two));
	check('with no still to ask for', two.every((l) => !l.still));
	const jpeg = [main(0, 0), main(1, 3), main(2, 6)];
	jpeg[1].streams.push({ id: 5, subtype: 'mjpeg', codec: 'mjpeg', present: true });
	jpeg[2].streams.push({ id: 7, subtype: 'sub', codec: 'h264', present: true });
	const m = eye.lenses(jpeg);
	check('a still is used where there is one', m[0].still && !m[1].still);
	check('and the substream before the main one', m[1].stream.id === 7);
	check('one sensor is not a camera with lenses', !eye.lenses([main(0, 0)]).length);
	check('nor is a sensor beside a USB webcam', !eye.lenses([main(0, 0),
		Object.assign(main(1, 3), { kind: 'external' })]).length);
	const dark = [main(0, 0), main(1, 0), main(2, 6)];
	dark[2].streams[0].present = false;
	check('a lens with no picture cannot be judged', !eye.lenses(dark).length);
	check('and no answer is no lenses', !eye.lenses(null).length);
	return Promise.resolve();
});

it('the filter rules, on a camera wired lens by lens', () => {
	const ic = require(path.join(__dirname, '..', 'www', 'a', 'ircut-check.js'));
	const ids = (cfg) => ic.diagnose(ic.wired(cfg), null, null, null).map((f) => f.id);
	check('it is not a camera with no filter', ids({ nightMode: {},
		lens2: { irCutPin1: 12, irCutPin2: 13 } }).indexOf('no-pins') < 0);
	check('one with no pins anywhere still is',
		ids({ nightMode: {}, lens1: {} }).indexOf('no-pins') >= 0);
	const w = ic.wired({ nightMode: { irCutPin1: 1, irCutPin2: 2 }, lens1: { irCutPin1: 9 } });
	check('Day / Night\'s own pins come first', w.irCutPin1 === 1 && !w.lens);
	return Promise.resolve();
});

cases.reduce((p, c) => p.then(() => { group(c[0]); return c[1](); }), Promise.resolve())
	.then(done);
