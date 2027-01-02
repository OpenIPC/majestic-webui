// What the Recordings page says about why there is no new footage.
//
// The page's own doctrine, written into cardWritable(): positive claims need
// positive evidence, and an unknown card must never be painted green. It was
// only ever asking the filesystem, though, and the filesystem cannot see the
// failure that matters most — a card mounted read-write with room on it, which
// majestic is writing nothing to. Every one of those states reads back as
// `health: "ok"` from the SD-card endpoint.
//
// So the page now asks majestic as well, through /metrics/records, and this
// pins what it does with the answer. The failure being guarded against is a
// green "Recording" badge over an archive that stopped growing an hour ago —
// silent by construction, and not reproducible without a failing SD card.
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { check, group, done } = require('./assert');

const A = (f) => path.join(__dirname, '..', 'www', 'a', f);

// ---- a recording, as majestic writes them ------------------------------
//
// Its own copy, for the reason recordings-pump.test.js gives for having one: a
// fixture shared between two tests is a fixture neither can change. Cut to the
// minimum this needs, which is a clip the page can index and then leave alone.

function box(type, payload) {
	const b = Buffer.alloc(8 + payload.length);
	b.writeUInt32BE(8 + payload.length, 0);
	b.write(type, 4, 'latin1');
	payload.copy(b, 8);
	return b;
}
function u32(...vals) {
	const b = Buffer.alloc(4 * vals.length);
	vals.forEach((v, i) => b.writeUInt32BE(v >>> 0, i * 4));
	return b;
}
function clip(seconds) {
	const p = Buffer.alloc(28);
	p.write('isom', 0, 'latin1');
	p.writeUInt32BE(0x200, 4);
	p.write('isomiso2avc1iso6', 8, 'latin1');
	const mdhd = box('mdhd', Buffer.concat([u32(0, 0, 0, 1000000, 0), u32(0)]));
	const parts = [box('ftyp', p), box('moov', box('trak', box('mdia', mdhd)))];
	for (let i = 0; i < seconds; i++) {
		const tfdt = Buffer.alloc(12);
		tfdt.writeUInt32BE(0x01000000, 0);
		tfdt.writeBigUInt64BE(BigInt(i * 1000000), 4);
		const per = Buffer.alloc(20 * 8);
		for (let k = 0; k < 20; k++) {
			per.writeUInt32BE(50000, k * 8);
			per.writeUInt32BE(1000, k * 8 + 4);
		}
		const traf = box('traf', Buffer.concat([
			box('tfhd', u32(0x020030, 1)),
			box('tfdt', tfdt),
			box('trun', Buffer.concat([u32(0x000305, 20, 0, 0x02000000), per])),
		]));
		parts.push(box('moof', Buffer.concat([box('mfhd', u32(0, i)), traf])));
		parts.push(box('mdat', Buffer.alloc(2000, 0x41)));
	}
	return Buffer.concat(parts);
}
const CLIP = clip(4);

// ---- the browser, in as much as this needs one -------------------------

function makeEl(id) {
	return {
		id: id, innerHTML: '', textContent: '', value: '', hidden: false,
		className: '', style: {}, dataset: {}, disabled: false,
		classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
		handlers: {},
		addEventListener(ev, fn) { (this.handlers[ev] = this.handlers[ev] || []).push(fn); },
		removeEventListener() {}, appendChild() {}, removeChild() {}, remove() {},
		setAttribute() {}, removeAttribute() {}, getAttribute() { return null; },
		querySelector() { return null; }, querySelectorAll() { return []; },
		closest() { return null; }, insertAdjacentHTML() {},
		getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 60 }; },
		load() {}, play() { return Promise.resolve(); },
	};
}

// `cardHealth` is what the SD-card endpoint reports; `metrics` is the body
// /metrics/records answers with, or null for a majestic too old to have it.
/* `dayIndex` is what /api/v1/analytics/day answers: an object, null for a
 * camera too old to have the endpoint, or 'refused' for one that could not be
 * reached. The default is an empty but WATCHED day — the camera answered and
 * saw nothing — because that is the ordinary case every other assertion here
 * runs against. */
function load(cardHealth, metrics, mode, dayIndex, opt) {
	opt = opt || {};
	if (dayIndex === undefined) {
		dayIndex = { day: '2026-09-14', source: 'memory', spans: [],
			watched: [], events: 0, seconds: 0, merged: 0, capped: false,
			torn: false };
	}
	const recPath = opt.path || '/rec/%F';
	const prefix = opt.prefix || '/rec';
	const enabled = opt.enabled === undefined ? true : opt.enabled;
	const days = opt.days || [{ name: '2026-09-04', clips: 1, mtime: 0 }];
	const els = {};
	const $ = (id) => (els[id] = els[id] || makeEl(id));
	// The card poll is a 30-second setInterval. Captured rather than waited on,
	// so a test can say "and now another poll happens" without the suite taking
	// half a minute per case — and so the poll's own early-return, which is
	// what decides whether a changed verdict ever reaches the screen, is
	// exercised at all.
	const env = { $: $, asked: [], polls: [] };

	const video = $('rec-video');
	video.buffered = { length: 0, start() { return 0; }, end() { return 0; } };
	video.canPlayType = () => '';       // no MSE, no playback: this is about the banner

	const json = (o) => Promise.resolve({ ok: true, json: () => Promise.resolve(o) });
	function apiFetch(url, opts) {
		env.asked.push(url);
		const range = opts && opts.headers && opts.headers.Range;
		if (range) {
			const m = /bytes=(\d+)-(\d+)/.exec(range);
			const a = +m[1], b = Math.min(+m[2], CLIP.length - 1);
			const slice = CLIP.subarray(a, b + 1);
			return Promise.resolve({
				ok: true,
				arrayBuffer: () => Promise.resolve(
					slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.length)),
			});
		}
		if (url.indexOf('/metrics/records') === 0) {
			// A camera running an older majestic answers 404 — a known
			// absence. A refused connection is an unknown, and the page has to
			// tell those two apart.
			if (metrics === null) return Promise.resolve({ ok: false, status: 404 });
			if (metrics === 'refused') return Promise.reject(new Error('refused'));
			const body = typeof metrics === 'function' ? metrics() : metrics;
			return Promise.resolve({ ok: true, text: () => Promise.resolve(body) });
		}
		if (url.indexOf('/api/v1/config.json') === 0) {
			return json({ records: { enabled: enabled, path: recPath, split: 2,
				mode: mode || 'continuous' } });
		}
		if (url.indexOf('/api/v1/analytics/day') === 0) {
			// The camera's motion index. `dayIndex` lets a case choose what it
			// answered: an object, null for a camera too old to have the
			// endpoint, or 'refused' for one that could not be reached — and
			// the lane has to tell those apart, because two of them mean
			// "nothing is known" and none of them means "nothing moved".
			if (dayIndex === null) return Promise.resolve({ ok: false, status: 404 });
			if (dayIndex === 'refused') return Promise.reject(new Error('refused'));
			return json(dayIndex);
		}
		if (url.indexOf('/cgi-bin/j/pulse.cgi') === 0) {
			return json({ utc_offset: '+0000', timezone: 'UTC', time_now: 0 });
		}
		if (url.indexOf('/cgi-bin/j/sdcard.cgi') === 0) {
			// The mountpoint agrees with records.path above, as it does on a
			// camera: the card's own verdict is an answer about recording only
			// where the recording goes, so a fixture that mounts the card
			// somewhere the clips are not is a fixture describing a camera
			// recording to a USB stick — which is exactly the case that must
			// NOT raise a card banner.
			if (opt.cardFailed) return Promise.reject(new Error('refused'));
			return json(opt.card || { health: cardHealth, mountpoint: '/rec',
				totalKb: 1e7, usedKb: 5e6, availKb: 5e6, recBytes: 1e9, fsErrors: [] });
		}
		if (url.indexOf('/cgi-bin/j/recordings.cgi?days=1') === 0) {
			return json({ prefix: prefix, days: days });
		}
		if (url.indexOf('/cgi-bin/j/recordings.cgi?day=') === 0) {
			return json({ path: prefix + '/2026-09-04',
				clips: days.length ? [{ name: '12-00.mp4', size: CLIP.length, mtime: 0 }] : [] });
		}
		return Promise.reject(new Error('unstubbed ' + url));
	}

	const win = { console: console };   // no MediaSource: the page falls back
	const ctx = {
		window: win,
		document: {
			getElementById: (id) => $(id),
			createElement: () => makeEl('made'),
			querySelectorAll: () => [], addEventListener() {},
			body: makeEl('body'), hidden: false,
		},
		URL: { createObjectURL: () => 'blob:stub', revokeObjectURL() {} },
		location: { search: '', pathname: '/cgi-bin/recordings.cgi' },
		apiFetch: apiFetch,
		// The one main.js global this page now leans on for the recorder.
		parseMetrics: parseMetrics,
		// The real notice builder, for the same reason parseMetrics is the real
		// parser: the card banner IS its output, so a stub here would be this
		// file quietly asserting against markup the page does not emit.
		mjNotice: (...a) => mainGlobal('mjNotice')(...a),
		mjNoticeIcon: (...a) => mainGlobal('mjNoticeIcon')(...a),
		mjGet: (cfg, dot) => dot.split('.').reduce((o, k) => (o == null ? undefined : o[k]), cfg),
		parseTzOffsetMs: () => 0,
		ianaZone: () => null,
		console: console, JSON: JSON, Promise: Promise, Date: Date, Math: Math,
		Intl: Intl, isFinite: isFinite, parseInt: parseInt, parseFloat: parseFloat,
		Uint8Array: Uint8Array, encodeURIComponent: encodeURIComponent,
		decodeURIComponent: decodeURIComponent, String: String, Number: Number,
		Array: Array, Object: Object, Error: Error, RegExp: RegExp,
		setTimeout, clearTimeout, clearInterval,
		setInterval: (fn) => { env.polls.push(fn); return 0; },
	};
	ctx.window.document = ctx.document;
	vm.createContext(ctx);
	// The page loads these in this order, and so does the browser: recordings.js
	// takes the crypto modules at module scope, the way it takes the index.
	// storage-verdict.js first, as p/header.cgi loads it: recordings.js takes
	// it at module scope, the way it takes the index and the crypto.
	for (const f of ['storage-verdict.js', 'timeline.js', 'mp4index.js',
		'mjcrypto.js', 'mp4crypt.js', 'reckeys.js', 'recordings.js']) {
		vm.runInContext(fs.readFileSync(A(f), 'utf8'), ctx);
	}
	return env;
}

// The real parser, lifted out of main.js the same way metrics-parse.test.js
// reaches it — so a change to the format is caught there rather than being
// re-implemented differently here.
// main.js compiled once, so the functions this file borrows are the ones the
// browser runs rather than a second implementation that can drift from them.
let mainCtx = null;
function mainGlobal(name) {
	if (!mainCtx) {
		const src = fs.readFileSync(A('main.js'), 'utf8');
		mainCtx = {
			console: console, JSON: JSON, Object: Object, isNaN: isNaN,
			document: { addEventListener() {}, getElementById: () => null,
				querySelector: () => null, querySelectorAll: () => [] },
			window: { addEventListener() {} },
			setTimeout, clearTimeout, setInterval, clearInterval,
			fetch: () => Promise.reject(new Error('no network')),
			location: { pathname: '/', search: '' },
			navigator: {}, localStorage: { getItem: () => null, setItem() {} },
		};
		vm.createContext(mainCtx);
		vm.runInContext(src +
			'\n;this.__lift = { parseMetrics, mjNotice, mjNoticeIcon };', mainCtx);
	}
	return mainCtx.__lift[name];
}

function parseMetrics(text) {
	parseMetrics = mainGlobal('parseMetrics');    // then use the real one
	return parseMetrics(text);
}

const PATIENCE = 10000;
async function waitFor(pred, ms) {
	const end = Date.now() + (ms || PATIENCE);
	while (Date.now() < end) {
		if (pred()) return true;
		await new Promise((r) => setTimeout(r, 10));
	}
	return false;
}

function banner(env) { return env.$('rec-health').innerHTML || ''; }

// `lostSec` is footage dropped, in seconds. majestic reports it as
// records_dropped_ticks_total, in the media timescale — microseconds — beside
// a COUNT of fragments that is not the same thing, because records.fragmentMs
// is configurable.
const metricsWith = (state, lostSec) =>
	'# HELP records_state Recorder verdict\n' +
	'# TYPE records_state gauge\n' +
	'records_state ' + state + '\n' +
	'records_fragments_dropped_total ' + Math.round(lostSec || 0) + '\n' +
	'records_dropped_ticks_total ' + Math.round((lostSec || 0) * 1e6) + '\n' +
	'records_fragments_written_total 4200\n';

async function main() {
	group('the page asks majestic what it makes of the card, not only the kernel');

	{
		const env = load('ok', metricsWith(0, 0));
		await waitFor(() => env.asked.some((u) => u.indexOf('/cgi-bin/j/recordings.cgi?day=') === 0));
		await new Promise((r) => setTimeout(r, 50));
		check('a healthy card and a happy recorder say nothing',
			banner(env) === '', JSON.stringify(banner(env)).slice(0, 120));
		check('and the recorder really was asked',
			env.asked.some((u) => u.indexOf('/metrics/records') === 0));
	}

	// The whole point. Every one of these reads back from the SD-card endpoint
	// as a healthy filesystem with free space on it.
	const cases = [
		[3, 'cannot open', 'the camera has given up on the card'],
		[2, 'failing', 'writes are failing outright'],
		[1, 'intermittently', 'writes are failing now and then'],
	];
	for (const [st, needle, what] of cases) {
		const env = load('ok', metricsWith(st, 0));
		const ok = await waitFor(() => banner(env).indexOf(needle) >= 0);
		check('a card the filesystem calls healthy still warns when ' + what,
			ok, JSON.stringify(banner(env)).slice(0, 160));
	}

	{
		// The counter runs from boot. A card that dropped a second last Tuesday
		// and has been perfect since must not hold the banner red for ever —
		// "footage is being lost" is a claim about now.
		const env = load('ok', metricsWith(0, 37));
		await waitFor(() => env.polls.length > 0);
		await new Promise((r) => setTimeout(r, 50));
		check('drops that happened before this page opened are history, not news',
			banner(env) === '', JSON.stringify(banner(env)).slice(0, 160));
	}

	{
		// State 0 and losing footage NOW: nothing is wrong with the filesystem
		// and nothing is wrong with the writes — the card simply cannot take
		// the bitrate. The page would otherwise be green.
		let lost = 37;
		const env = load('ok', () => metricsWith(0, lost));
		await waitFor(() => env.polls.length > 0);
		await new Promise((r) => setTimeout(r, 50));
		check('nothing said while the counter is standing still', banner(env) === '');

		lost = 39.5;                       // two and a half more seconds gone
		env.polls[0]();
		const ok = await waitFor(() => banner(env).indexOf('cannot keep up') >= 0);
		check('but a card losing footage while you watch is not a healthy card',
			ok, JSON.stringify(banner(env)).slice(0, 200));
		check('and what it reports is the footage lost since, not since boot',
			banner(env).indexOf('37') < 0 && banner(env).indexOf('39') < 0,
			JSON.stringify(banner(env)).slice(0, 200));
	}

	group('a majestic too old to ask is not a majestic in trouble');

	for (const [m, how] of [[null, 'answers 404'], ['refused', 'cannot be reached']]) {
		const env = load('ok', m);
		await waitFor(() => env.asked.some((u) => u.indexOf('/cgi-bin/j/recordings.cgi?day=') === 0));
		await new Promise((r) => setTimeout(r, 50));
		check('nothing is claimed when /metrics/records ' + how,
			banner(env) === '', JSON.stringify(banner(env)).slice(0, 120));
	}

	// But the two are not the same, and the badge is where the difference
	// shows: a camera that answered and has no such endpoint is as known as it
	// can be, and gets the green it got before these metrics existed. A camera
	// that could not be asked is not known, and green is a claim.
	{
		const env = load('ok', null);
		await waitFor(() => env.$('rec-daynav').innerHTML.indexOf('badge') >= 0);
		check('an older majestic still gets its Recording badge',
			env.$('rec-daynav').innerHTML.indexOf('text-bg-success') >= 0,
			env.$('rec-daynav').innerHTML.slice(0, 200));
	}
	{
		const env = load('ok', 'refused');
		await waitFor(() => env.$('rec-daynav').innerHTML.indexOf('badge') >= 0);
		check('a camera that could not be asked does not',
			env.$('rec-daynav').innerHTML.indexOf('text-bg-success') < 0,
			env.$('rec-daynav').innerHTML.slice(0, 200));
	}

	group('a gap means different things in the two recording modes');

	// The page's whole job is explaining why footage is missing, so this is
	// not cosmetic. Recording continuously, a gap between clips is footage
	// that should be there and is not. Recording on motion it is the camera
	// doing exactly what was asked, and calling it "not recording" sends
	// somebody to look for a fault they do not have.
	{
		const env = load('ok', metricsWith(0, 0), 'continuous');
		const ok = await waitFor(() => env.$('rec-clips').innerHTML.indexOf('rec-clip') >= 0);
		check('recording continuously, the clip list is drawn', ok);
		// The lane used to promise it would "light up once the camera records
		// detection events". It does now, so what it has to say instead is
		// which of the three silences this is.
		check('and the motion lane says the camera was not watching',
			env.$('rec-motion-note').textContent.indexOf('not watching') >= 0,
			env.$('rec-motion-note').textContent);
	}

	{
		const env = load('ok', metricsWith(0, 0), 'motion', {
			day: '2026-09-14', source: 'memory',
			// Spanning the day so the assertion does not depend on which
			// fifteen minutes the page happens to have zoomed to.
			spans: [[0, 86400, 2]], watched: [[0, 86400]],
			events: 2, seconds: 30, merged: 0, capped: false, torn: false,
		});
		await waitFor(() => env.$('rec-motion-note').textContent.indexOf('event') >= 0);
		check('recording on motion, the lane still says the clips ARE the events',
			env.$('rec-motion-note').textContent.indexOf('each clip above is one of them') >= 0,
			env.$('rec-motion-note').textContent);
		check('and it draws what the camera reported',
			env.$('rec-motion').innerHTML.indexOf('blip') >= 0);
	}

	{
		// The distinction the whole lane rests on. A camera that could not be
		// asked has told us NOTHING, and a lane that drew that as an empty day
		// would report a blind camera as a quiet one.
		const env = load('ok', metricsWith(0, 0), 'continuous', 'refused');
		await waitFor(() => env.$('rec-motion-note').textContent.indexOf('did not answer') >= 0);
		check('a camera that did not answer is not a quiet one',
			env.$('rec-motion').className.indexOf('unknown') >= 0,
			env.$('rec-motion').className);
	}

	{
		const env = load('ok', metricsWith(0, 0), 'continuous', null);
		await waitFor(() => env.$('rec-motion-note').textContent.indexOf('too old') >= 0);
		check('and neither is one too old to have the endpoint',
			env.$('rec-motion').className.indexOf('unknown') >= 0,
			env.$('rec-motion').className);
	}

	group('the card still speaks for itself');

	{
		// A recorder that is perfectly happy does not overrule a card that is
		// plainly not: majestic reports state 0 until it next tries to write.
		const env = load('readonly', metricsWith(0, 0));
		const ok = await waitFor(() => banner(env).indexOf('read-only') >= 0);
		check('a read-only card is still reported through the filesystem', ok,
			JSON.stringify(banner(env)).slice(0, 160));
	}

	group('recording to storage other than the SD slot');

	{
		// The BS-F 015 case: no card in the slot (j/sdcard.cgi answers absent
		// for a name that is not a device at all) and records.path on the
		// internal eMMC partition. The archive is browsable, and nothing about
		// the empty slot may raise a card banner over it.
		const env = load('absent', metricsWith(0, 0), 'motion', undefined, {
			path: '/mnt/mmcblk0p11/%F', prefix: '/mnt/mmcblk0p11',
			card: { present: false, health: 'absent',
				mountpoint: '/mnt/no-sd-cardp1', fsErrors: [], mkfs: ['vfat', 'ext4'] },
		});
		const ok = await waitFor(() => env.$('rec-clips').innerHTML.indexOf('rec-clip') >= 0);
		check('the clips on the configured path are drawn without an SD card', ok,
			env.$('rec-clips').innerHTML.slice(0, 200));
		check('and the absent slot raises no banner', banner(env) === '',
			JSON.stringify(banner(env)).slice(0, 160));
		check('and the badge still says Recording',
			env.$('rec-daynav').innerHTML.indexOf('text-bg-success') >= 0,
			env.$('rec-daynav').innerHTML.slice(0, 200));
		check('and the SD-card storage bar stays hidden rather than inventing numbers',
			env.$('rec-storage-card').hidden === true);
	}

	// The bar with a card in the slot and the archive somewhere else. A card
	// mounted and healthy is exactly what the endpoint describes; drawing its
	// usage beside clips that are on a network share, and estimating footage
	// left from its free space, would describe the wrong disk.
	{
		const card = { present: true, mounted: true, health: 'ok', mountpoint: '/rec',
			totalKb: 1e7, usedKb: 5e6, availKb: 5e6, recBytes: 1e9, fsErrors: [] };
		const env = load('ok', metricsWith(0, 0), 'continuous', undefined, {
			path: '/mnt/nfs/rec/%F', prefix: '/mnt/nfs/rec', card: card,
		});
		const ok = await waitFor(() => env.$('rec-clips').innerHTML.indexOf('rec-clip') >= 0);
		check('a card in the slot does not put its usage beside a share\'s clips', ok);
		check('so the storage bar is hidden', env.$('rec-storage-card').hidden === true);
		check('and nothing of the card\'s numbers is drawn',
			env.$('rec-storage').innerHTML === '',
			env.$('rec-storage').innerHTML.slice(0, 160));
	}
	{
		// The other half of the same rule: with the archive on the card, the bar
		// is still the card's bar and has to be drawn.
		const env = load('ok', metricsWith(0, 0), 'continuous', undefined, {
			path: '/rec/%F', prefix: '/rec',
			card: { present: true, mounted: true, health: 'ok', mountpoint: '/rec',
				totalKb: 1e7, usedKb: 5e6, availKb: 5e6, recBytes: 1e9, fsErrors: [] },
		});
		const ok = await waitFor(() => env.$('rec-storage-card').hidden === false);
		check('a card that holds the archive still gets its storage bar', ok);
	}

	{
		// The empty archive has to speak about the storage the camera is
		// actually configured to use, not send the operator to a page that
		// only manages a card that is not there.
		const env = load('absent', metricsWith(0, 0), 'continuous', undefined, {
			path: '/mnt/mmcblk0p11/%F', prefix: '/mnt/mmcblk0p11',
			enabled: false, days: [],
			card: { present: false, health: 'absent',
				mountpoint: '/mnt/no-sd-cardp1', fsErrors: [], mkfs: ['vfat', 'ext4'] },
		});
		const ok = await waitFor(() => env.$('rec-note').innerHTML.indexOf('Recording is off') >= 0);
		const note = env.$('rec-note').innerHTML;
		check('the empty state names the recording storage, not the card', ok &&
			/recording storage/.test(note) && !/href="sdcard\.cgi"/.test(note) &&
			!/\bSD card\b/.test(note), note.slice(0, 240));
	}

	// A KNOWN card mounted somewhere else is not the archive's storage, and the
	// page must not call it that, nor print the slot's kernel errors over a
	// sentence about a network share. This is the case the review asked for.
	{
		const card = { present: true, mounted: true, health: 'ok', mountpoint: '/rec',
			totalKb: 1e7, usedKb: 5e6, availKb: 5e6, recBytes: 1e9,
			fsErrors: ['mmc0: error -110 whilst initialising SD card'] };
		const env = load('ok', metricsWith(3, 0), 'continuous', undefined, {
			path: '/mnt/nfs/rec/%F', prefix: '/mnt/nfs/rec', card: card,
		});
		const ok = await waitFor(() => banner(env).indexOf('cannot open') >= 0);
		const b = banner(env);
		check('a recorder that cannot open a share says so about the storage', ok &&
			/cannot open the recording storage/.test(b) && !/\bSD card\b/.test(b),
			b.slice(0, 240));
		check('and offers no SD-card page for it', !/href="sdcard\.cgi"/.test(b),
			b.slice(0, 240));
		check('and does not print the slot\'s kernel errors under it',
			b.indexOf('Recent kernel messages about this card') < 0, b.slice(0, 240));
	}

	// A camera whose card endpoint failed is not a camera known to record
	// elsewhere: the shared verdict calls the card unknown and speaks about the
	// SD card, so the page must offer the SD-card page too. Without that the
	// banner said "cannot open the SD card" with no way to look at it.
	{
		const env = load('ok', metricsWith(3, 0), 'continuous', undefined,
			{ cardFailed: true });
		const ok = await waitFor(() => banner(env).indexOf('cannot open the SD card') >= 0);
		check('a card endpoint that failed still leaves the sentence about the SD card',
			ok, JSON.stringify(banner(env)).slice(0, 240));
		check('and the SD-card page button goes with it',
			/href="sdcard\.cgi"/.test(banner(env)),
			JSON.stringify(banner(env)).slice(0, 300));
	}

	// The same unknown card in an empty archive: the wording follows the shared
	// verdict there as well, so the note and the banner name the same storage.
	{
		const env = load('absent', metricsWith(0, 0), 'continuous', undefined, {
			path: '/mnt/mmcblk0p11/%F', prefix: '/mnt/mmcblk0p11',
			enabled: false, days: [], cardFailed: true,
		});
		const ok = await waitFor(() => env.$('rec-note').innerHTML.indexOf('Recording is off') >= 0);
		const note = env.$('rec-note').innerHTML;
		check('an unaskable card makes the empty state speak of the card, like the banner does',
			ok && /the card/.test(note) && /href="sdcard\.cgi"/.test(note),
			note.slice(0, 260));
	}

	done();
}

main();
