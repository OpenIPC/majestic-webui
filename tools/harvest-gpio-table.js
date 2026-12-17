#!/usr/bin/env node
// Turn the wiki's board GPIO table into the prior the pin sweep drives by.
//
// www/a/ircut-scan.js has always taken its candidate ORDER from the IRCUT1 /
// IRCUT2 columns of OpenIPC/wiki en/gpio-settings.md, as a flat list with no
// SoC attached. The same table names each board's RESET, USB_ENA, illuminator
// and strap pads in the columns beside them, and none of that was read — so on
// an SSC338Q the sweep drove the board's RESET pad on its first trial and
// USB_ENA on its second, nineteen trials before it reached the pair it was
// looking for. Harvesting the whole row instead of two columns of it is the
// fix, and doing it mechanically is what keeps the data honest as the table
// grows.
//
// Usage: node tools/harvest-gpio-table.js <path to wiki checkout> [> out.js]
// Writes www/a/ircut-pads.js on stdout.
//
// A cell counts as a pad only when it parses as a number, which is what drops
// board names, model strings and the prose some cells carry without having to
// enumerate which columns hold what. An `i` suffix (the table's mark for an
// active-low pad) and `a/b` (two pads for one function) are both read.
//
// KNOWN GAP, and it is stated rather than papered over: a table is read only
// where a column names the part, which is every board table but not the
// per-function map some pages carry (the GK7205V510 `Function | GPIO / PWM`
// block is the one today). Those name exactly the pads worth demoting — an
// ethernet PHY reset, a sensor power-down — and this harvester does not see
// them, so those parts get the behaviour the sweep had before this file. A
// second shape is worth teaching it when there are two of them, not one.

'use strict';

const fs = require('fs');
const path = require('path');

const wiki = process.argv[2];
if (!wiki) {
	process.stderr.write('usage: harvest-gpio-table.js <wiki checkout>\n');
	process.exit(2);
}
const src = path.join(wiki, 'en', 'gpio-settings.md');
const md = fs.readFileSync(src, 'utf8');

// The column that names the part, and the columns that are prose about the
// board rather than a pad. Everything else is read for numbers.
const SOC_COLS = ['processor'];
const COIL_COLS = ['ircut1', 'ircut2'];
// Pads that take the camera away when driven: a reset, or the enable of the
// USB bus or WiFi module the camera's network hangs off. On the Tapo C530WS
// (NT98566) pad 225 is the WiFi enable, and the IVG-N8S, with the same part,
// has an IR-cut coil on it, so "coils win" made the sweep's first trial on a
// WiFi-only C530WS the one that takes it off the network (OpenIPC/majestic#490).
// GK7205V200 has the same split: 9 is a coil on Xiongmai boards and the USB
// enable on CamHi ones.
const STOP_COLS = ['reset', 'usbena', 'wifiena'];

const norm = (s) => String(s || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
const cells = (line) => line.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());

// Every integer in a cell. `9i` is pad 9 held low for its active state, `60/59`
// is two pads for one function, `[MS-J10](…)` and `2M-M2103` are not pads at
// all and must not contribute the digits they happen to contain — hence the
// anchored form rather than a scan for /\d+/.
function pads(cell) {
	if (!cell) return [];
	const out = [];
	cell.split('/').forEach((part) => {
		const m = /^\s*(\d{1,3})\s*i?\s*(\[\^\d+\])?\s*$/.exec(part);
		if (m) out.push(Number(m[1]));
	});
	return out;
}

const coils = {};   // soc -> [[a,b], …] the pairs to try first
const busy = {};    // soc -> Set of pads the table names as something else
// soc -> Set of every pad named in a COIL column on any board with this part,
// which is a superset of the pads in `coils`: a cell may name two, and a
// single-coil board names one without making a pair at all. This is what the
// busy list is filtered against, so it has to be the wider set — a pad left out
// of it is a coil that gets scanned last on its own hardware.
const safe = {};
// soc -> Set of pads some board with this part names in a STOP column.
const stop = {};
const rows = { total: 0, kept: 0 };

let head = null;
md.split('\n').forEach((line) => {
	if (line.indexOf('|') < 0) { head = null; return; }
	const c = cells(line);
	// A header row is one carrying the column that names the part.
	if (c.some((x) => SOC_COLS.indexOf(norm(x)) >= 0)) { head = c.map(norm); return; }
	// The |---|---| rule under a header, and any table this does not understand.
	if (!head || /^[-: ]+$/.test(c.join(''))) return;

	rows.total++;
	const socIdx = head.findIndex((h) => SOC_COLS.indexOf(h) >= 0);
	const soc = norm(c[socIdx]);
	if (!soc) return;
	rows.kept++;

	const pair = [];
	c.forEach((cell, i) => {
		const col = head[i];
		if (col === undefined) return;
		const p = pads(cell);
		if (!p.length) return;
		if (COIL_COLS.indexOf(col) >= 0) {
			// The PAIR takes the first pad, because a pair is two pads and a
			// cell naming more does not say which of them the other column is
			// wired against. But EVERY pad named in a coil column goes into
			// `safe`: a cell reading `60/59` says both are coils on that
			// board, and a pad that is a coil anywhere must never be demoted
			// on a board that calls it something else.
			pair[COIL_COLS.indexOf(col)] = p[0];
			safe[soc] = safe[soc] || new Set();
			p.forEach((n) => safe[soc].add(n));
		} else if (SOC_COLS.indexOf(col) < 0) {
			busy[soc] = busy[soc] || new Set();
			p.forEach((n) => busy[soc].add(n));
			if (STOP_COLS.indexOf(col) >= 0) {
				stop[soc] = stop[soc] || new Set();
				p.forEach((n) => stop[soc].add(n));
			}
		}
	});
	if (pair.length === 2 && pair[0] !== undefined && pair[1] !== undefined) {
		coils[soc] = coils[soc] || [];
		if (!coils[soc].some((q) => q[0] === pair[0] && q[1] === pair[1]))
			coils[soc].push([pair[0], pair[1]]);
	}
});

// Two boards can share a SoC and disagree about every pad on it, and the cost
// of the two mistakes is not symmetric: a demoted coil costs a slow scan, a
// promoted reset line costs the camera. So a pad that is a coil on ANY board
// with this part is not demoted for being a lamp, a speaker or an LED on
// another; coils win there. One that another board names in a STOP column gets
// no prior either way: its pair is not tried first, where it would take the
// other board off the network on trial one, and it is not tried last either,
// where its own board would wait hundreds of trials for it. The sweep reaches
// it in its ordinary order, after the pairs nobody disputes.
const out = {};
Object.keys(busy).concat(Object.keys(coils)).forEach((soc) => {
	const halt = stop[soc] || new Set();
	const keep = safe[soc] || new Set();
	const b = Array.from(busy[soc] || new Set())
		.filter((n) => !keep.has(n))
		.sort((x, y) => x - y);
	const c = (coils[soc] || [])
		.filter((q) => !halt.has(q[0]) && !halt.has(q[1]))
		.map((q) => [q[0], q[1]]);
	const d = Array.from(keep).filter((n) => halt.has(n)).sort((x, y) => x - y);
	if (!b.length && !c.length && !d.length) return;
	out[soc] = d.length ? { coils: c, busy: b, disputed: d } : { coils: c, busy: b };
});

const socs = Object.keys(out).sort();
const lit = (v) => JSON.stringify(v);

process.stderr.write(
	`harvested ${rows.kept} of ${rows.total} table rows, ${socs.length} parts\n`);

process.stdout.write(`// GENERATED by tools/harvest-gpio-table.js — do not edit by hand.
// Source: OpenIPC/wiki en/gpio-settings.md. Re-run after that table changes:
//
//   node tools/harvest-gpio-table.js ../wiki > www/a/ircut-pads.js
//
// What the pin sweep knows about a part before it drives anything. Two lists
// per part, and the difference between them is the difference between a
// measurement and a prior:
//
//   coils  the IR-cut pairs the table records for this part. Tried FIRST, so a
//          listed board is normally found on trial one instead of trial twenty.
//   disputed  pads that are a coil on one board and a reset, USB or WiFi
//          enable on another. No prior either way: the sweep does not try
//          their pairs first, and does not leave them for last.
//   busy   the pads the same rows name as something that is not an IR-cut
//          coil — reset lines, USB enables, illuminators, strap pins. Tried
//          LAST, never skipped: these rows are per BOARD, and a board this
//          table has never seen may put a coil exactly where another one puts
//          its reset. Demotion costs such a board a slow scan; exclusion would
//          cost it the scan altogether.
//
// A pad listed as a coil on any board with this part is absent from busy, even
// where another board with the same part uses it for something else. Where
// that something is a reset or a USB or WiFi enable, its pair is not in coils
// either: driving it first would take that other board off the network.
(function () {
	'use strict';

	const TABLE = {
`);
socs.forEach((soc) => {
	const d = out[soc].disputed ? `, disputed: ${lit(out[soc].disputed)}` : '';
	process.stdout.write(`\t\t${soc}: { coils: ${lit(out[soc].coils)}, busy: ${lit(out[soc].busy)}${d} },\n`);
});
process.stdout.write(`	};

	// The part as the camera spells it — sysinfo's \`soc\`, which is ipcinfo's
	// chip name on most vendors and the boot loader's \`soc\` on SigmaStar — is
	// not spelled the way the wiki's first column is (\`Hi3516Ev300\` against
	// \`hi3516ev300\`, \`Gk7205v200\` against \`gk7205v200\`). Both ends are
	// reduced to letters and digits so neither has to be authoritative.
	function norm(soc) {
		return String(soc || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
	}

	// Always an object, never null: a caller that has to test before reading is
	// a caller that will one day forget, and "this part is not in the table" is
	// an ordinary answer rather than an error. An unknown part gets the
	// behaviour the sweep had before this file existed.
	function forSoc(soc) {
		const e = TABLE[norm(soc)];
		return {
			coils: e ? e.coils.map((p) => [p[0], p[1]]) : [],
			busy: e ? e.busy.slice() : [],
			disputed: e && e.disputed ? e.disputed.slice() : [],
			known: !!e,
		};
	}

	const api = { forSoc: forSoc, TABLE: TABLE };
	if (typeof module === 'object' && module.exports) module.exports = api;
	if (typeof window === 'object') window.MajesticIrcutPads = api;
})();
`);
