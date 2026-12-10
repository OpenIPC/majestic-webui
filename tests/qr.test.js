// Offline QR code encoder and Wi-Fi payload escaping (www/a/qr.js).
//
// What fails silently: a QR code with a wrong format bit, version bit, finder
// pattern, alignment offset or unescaped semicolon renders as a plausible
// square that phones silently refuse to scan.
const crypto = require('crypto');
const { check, done } = require('./assert.js');
const Q = require('../www/a/qr.js');

check('WPA2 Wi-Fi payload formats cleanly',
	Q.wifiPayload('OpenIPC_13bd', 'qnkw2b5jaryj', 'wpa2') === 'WIFI:T:WPA;S:OpenIPC_13bd;P:qnkw2b5jaryj;;');

check('open Wi-Fi payload uses nopass and omits P:',
	Q.wifiPayload('OpenIPC_13bd', 'ignored', 'open') === 'WIFI:T:nopass;S:OpenIPC_13bd;;');

check('special characters in SSID and password are backslash-escaped',
	Q.wifiPayload('My;Net:1', 'a\\b,c"d', 'wpa-wpa2') === 'WIFI:T:WPA;S:My\\;Net\\:1;P:a\\\\b\\,c\\"d;;');

// Non-BMP emoji UTF-8 encoding even without TextEncoder.
const savedTE = global.TextEncoder;
global.TextEncoder = undefined;
const emojiBytes = Q.utf8Bytes('A\u{1F4F7}');
global.TextEncoder = savedTE;
check('utf8Bytes fallback encodes surrogate pairs as 4-byte UTF-8',
	JSON.stringify(emojiBytes) === JSON.stringify([0x41, 0xf0, 0x9f, 0x93, 0xb7]));

function finderOk(q, tr, tc) {
	for (let r = 0; r < 7; r++) {
		for (let c = 0; c < 7; c++) {
			const want = (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4)) ? 1 : 0;
			if (q.modules[tr + r][tc + c] !== want) return false;
		}
	}
	return true;
}

const v1 = Q.encode('OpenIPC_13bd');
check('short payload picks Version 1 (21x21)', v1 && v1.version === 1 && v1.size === 21);
check('finder patterns match ISO/IEC 18004', finderOk(v1, 0, 0) && finderOk(v1, 0, 14) && finderOk(v1, 14, 0));
check('dark module is set at (size-8, 8)', v1.modules[v1.size - 8][8] === 1);

const typical = Q.wifiPayload('OpenIPC_13bd', 'qnkw2b5jaryj', 'wpa2');
const markup = Q.svg(typical, { size: 168 });
check('default svg() includes 4-module ISO quiet zone (29 + 8 = 37)',
	markup.startsWith('<svg ') && markup.includes('viewBox="0 0 37 37"') && markup.includes('<path d="M'));

// Worst-case escaped 32-byte SSID + 63-byte password (all escapable chars -> 208 bytes -> Version 9).
const worstWifi = Q.wifiPayload(';'.repeat(32), '\\'.repeat(63), 'wpa2');
const q9 = Q.encode(worstWifi);
check('worst-case fully escaped 32B SSID + 63B pass fits Version 9 (53x53)', q9 && q9.version === 9 && q9.size === 53);
check('payload beyond Version 9 returns null cleanly', Q.encode('x'.repeat(250)) === null);

// Independent ISO/IEC 18004 verification across EVERY supported Version 1..9:
// verify format strips against Table C.1, version info strips against Table D.1
// (for V7..V9), GF(256) Reed-Solomon zero syndromes on every block, and exact
// byte-mode round-trip decode.
const GF_EXP = new Uint8Array(512), GF_LOG = new Uint8Array(256);
let gx = 1;
for (let i = 0; i < 255; i++) { GF_EXP[i] = gx; GF_LOG[gx] = i; gx <<= 1; if (gx & 0x100) gx ^= 0x11d; }
for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
const gmul = (a, b) => (a && b) ? GF_EXP[GF_LOG[a] + GF_LOG[b]] : 0;

// ISO/IEC 18004 Table C.1 (ECC Level L, masks 0..7) and Table D.1 (Versions 7..9).
const formatTableL = [0x77c4, 0x72f3, 0x7daa, 0x789d, 0x662f, 0x6318, 0x6c41, 0x6976];
const versionTable = { 7: 0x07c94, 8: 0x085bc, 9: 0x09a99 };
const vSpecs = {
	1: [19, 7, 1, []],
	2: [34, 10, 1, [6, 18]],
	3: [55, 15, 1, [6, 22]],
	4: [80, 20, 1, [6, 26]],
	5: [108, 26, 1, [6, 30]],
	6: [136, 18, 2, [6, 34]],
	7: [156, 20, 2, [6, 22, 38]],
	8: [194, 24, 2, [6, 24, 42]],
	9: [232, 30, 2, [6, 26, 46]],
};

function verifyRoundTrip(input, expectedVersion) {
	const q = Q.encode(input);
	if (!q) return 'encode returned null';
	if (q.version !== expectedVersion) return 'expected V' + expectedVersion + ', got V' + q.version;
	const n = q.size, m = q.modules;

	let fmt = 0;
	for (let i = 0; i <= 5; i++) fmt = (fmt << 1) | m[8][i];
	fmt = (fmt << 1) | m[8][7];
	fmt = (fmt << 1) | m[8][8];
	fmt = (fmt << 1) | m[7][8];
	for (let i = 5; i >= 0; i--) fmt = (fmt << 1) | m[i][8];
	const mask = formatTableL.indexOf(fmt);
	if (mask < 0) return 'invalid format ' + fmt.toString(16);
	let fmt2 = 0;
	for (let i = 0; i < 7; i++) fmt2 = (fmt2 << 1) | m[n - 1 - i][8];
	for (let i = 0; i < 8; i++) fmt2 = (fmt2 << 1) | m[8][n - 8 + i];
	if (fmt2 !== fmt) return 'split format mismatch';

	if (q.version >= 7) {
		let vb1 = 0, vb2 = 0;
		for (let i = 17; i >= 0; i--) {
			const a = Math.floor(i / 3), b = n - 11 + (i % 3);
			vb1 = (vb1 << 1) | m[a][b];
			vb2 = (vb2 << 1) | m[b][a];
		}
		if (vb1 !== versionTable[q.version] || vb2 !== versionTable[q.version])
			return 'version bits mismatch: ' + vb1.toString(16) + '/' + vb2.toString(16);
	}

	const fn = Array.from({ length: n }, () => new Uint8Array(n));
	const mark = (r, c) => { if (r >= 0 && r < n && c >= 0 && c < n) fn[r][c] = 1; };
	for (const [tr, tc] of [[0, 0], [0, n - 7], [n - 7, 0]])
		for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) mark(tr + r, tc + c);
	for (let i = 8; i < n - 8; i++) { mark(6, i); mark(i, 6); }
	const [totalData, ecLen, blocks, align] = vSpecs[q.version];
	for (let i = 0; i < align.length; i++) for (let j = 0; j < align.length; j++) {
		if ((i === 0 && j === 0) || (i === 0 && j === align.length - 1) || (i === align.length - 1 && j === 0)) continue;
		const ar = align[i], ac = align[j];
		for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) mark(ar + dr, ac + dc);
	}
	mark(n - 8, 8);
	for (let i = 0; i <= 8; i++) if (i !== 6) { mark(8, i); mark(i, 8); }
	for (let i = 0; i < 8; i++) mark(8, n - 1 - i);
	for (let i = 0; i < 7; i++) mark(n - 1 - i, 8);
	if (q.version >= 7) {
		for (let i = 0; i < 18; i++) {
			const a = Math.floor(i / 3), b = n - 11 + (i % 3);
			mark(a, b); mark(b, a);
		}
	}

	const maskFn = (r, c) => [
		(r + c) % 2 === 0, r % 2 === 0, c % 3 === 0, (r + c) % 3 === 0,
		((r >> 1) + Math.floor(c / 3)) % 2 === 0, ((r * c) % 2 + (r * c) % 3) === 0,
		(((r * c) % 2 + (r * c) % 3) % 2) === 0, (((r + c) % 2 + (r * c) % 3) % 2) === 0,
	][mask];

	const bits = [];
	for (let col = n - 1; col >= 1; col -= 2) {
		if (col === 6) col--;
		const up = (((n - 1 - col) >> 1) % 2) === 0;
		for (let step = 0; step < n; step++) {
			const r = up ? n - 1 - step : step;
			for (let dx = 0; dx < 2; dx++) {
				const c = col - dx;
				if (fn[r][c]) continue;
				bits.push(m[r][c] ^ (maskFn(r, c) ? 1 : 0));
			}
		}
	}
	const cw = [];
	for (let i = 0; i + 8 <= bits.length; i += 8) {
		let b = 0;
		for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
		cw.push(b);
	}
	const dpb = totalData / blocks;
	const decoded = [];
	for (let b = 0; b < blocks; b++) {
		const poly = [];
		for (let i = 0; i < dpb; i++) poly.push(cw[i * blocks + b]);
		for (let i = 0; i < ecLen; i++) poly.push(cw[totalData + i * blocks + b]);
		for (let k = 0; k < ecLen; k++) {
			let syn = 0;
			const a = GF_EXP[k];
			for (const coeff of poly) syn = gmul(syn, a) ^ coeff;
			if (syn !== 0) return 'non-zero RS syndrome v=' + q.version + ' b=' + b + ' k=' + k;
		}
		decoded.push(...poly.slice(0, dpb));
	}
	const mode = decoded[0] >> 4;
	const len = ((decoded[0] & 0xf) << 4) | (decoded[1] >> 4);
	const out = [];
	for (let i = 0; i < len; i++) out.push(((decoded[i + 1] & 0xf) << 4) | (decoded[i + 2] >> 4));
	const roundTrip = Buffer.from(out).toString('utf8');
	return (mode === 4 && roundTrip === input) ? '' : 'decode mismatch: ' + roundTrip;
}

const versionSamples = [
	[1, 'OpenIPC_13bd'],
	[2, Q.wifiPayload('OpenIPC_13bd', '', 'open')],
	[3, typical],
	[4, Q.wifiPayload('OpenIPC_Camera_Office', 'abcdefgh123456789012345678', 'wpa2')],
	[5, Q.wifiPayload('OpenIPC_Camera_Office_Long', 'a'.repeat(52), 'wpa2')],
	[6, Q.wifiPayload('a'.repeat(32), 'b'.repeat(63), 'wpa2')],
	[7, Q.wifiPayload('a'.repeat(32), ';'.repeat(50), 'wpa2')],
	[8, Q.wifiPayload(';'.repeat(25), '\\'.repeat(55), 'wpa2')],
	[9, worstWifi],
];
for (const [ver, sample] of versionSamples) {
	const err = verifyRoundTrip(sample, ver);
	check('V' + ver + ' round-trip + Table C.1/D.1 + zero RS syndromes (' + sample.length + 'B)', err === '', err);
}

// Known-answer vectors verified against libqrencode (qrencode -l L -8):
// SHA-256 of the full canonical module matrix (all function patterns excluding
// format strips, plus unmasked data+EC modules) so any placement, alignment,
// version-info, interleaving, or RS error fails independently of our decoder.
function canonicalSha256(q) {
	const n = q.size, m = q.modules;
	let fmt = 0;
	for (let i = 0; i <= 5; i++) fmt = (fmt << 1) | m[8][i];
	fmt = (fmt << 1) | m[8][7];
	fmt = (fmt << 1) | m[8][8];
	fmt = (fmt << 1) | m[7][8];
	for (let i = 5; i >= 0; i--) fmt = (fmt << 1) | m[i][8];
	const mask = formatTableL.indexOf(fmt);
	if (mask < 0) return '';
	const fn = Array.from({ length: n }, () => new Uint8Array(n));
	const mark = (r, c) => { if (r >= 0 && r < n && c >= 0 && c < n) fn[r][c] = 1; };
	for (const [tr, tc] of [[0, 0], [0, n - 7], [n - 7, 0]])
		for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) mark(tr + r, tc + c);
	for (let i = 8; i < n - 8; i++) { mark(6, i); mark(i, 6); }
	const align = vSpecs[q.version][3];
	for (let i = 0; i < align.length; i++) for (let j = 0; j < align.length; j++) {
		if ((i === 0 && j === 0) || (i === 0 && j === align.length - 1) || (i === align.length - 1 && j === 0)) continue;
		for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) mark(align[i] + dr, align[j] + dc);
	}
	mark(n - 8, 8);
	for (let i = 0; i <= 8; i++) if (i !== 6) { mark(8, i); mark(i, 8); }
	for (let i = 0; i < 8; i++) mark(8, n - 1 - i);
	for (let i = 0; i < 7; i++) mark(n - 1 - i, 8);
	if (q.version >= 7) {
		for (let i = 0; i < 18; i++) {
			const a = Math.floor(i / 3), b = n - 11 + (i % 3);
			mark(a, b); mark(b, a);
		}
	}
	const maskFn = (r, c) => [
		(r + c) % 2 === 0, r % 2 === 0, c % 3 === 0, (r + c) % 3 === 0,
		((r >> 1) + Math.floor(c / 3)) % 2 === 0, ((r * c) % 2 + (r * c) % 3) === 0,
		(((r * c) % 2 + (r * c) % 3) % 2) === 0, (((r + c) % 2 + (r * c) % 3) % 2) === 0,
	][mask];
	const isFmt = (r, c) => (r === 8 && (c <= 8 || c >= n - 8)) || (c === 8 && (r <= 8 || r >= n - 7));
	const buf = new Uint8Array(n * n);
	for (let r = 0; r < n; r++) {
		for (let c = 0; c < n; c++) {
			buf[r * n + c] = isFmt(r, c) ? 0 : (fn[r][c] ? m[r][c] : (m[r][c] ^ (maskFn(r, c) ? 1 : 0)));
		}
	}
	return crypto.createHash('sha256').update(buf).digest('hex');
}

const refVectors = [
	[1, 'OpenIPC_13bd', '6bf372a48254506728736e40cb10b35c14d506b5c40326c56bfccd8cf589930b'],
	[3, typical, '26b481a457c4cb65be5087202a219a8ce425b685c6e9c2db614c7deec7a2cbb8'],
	[6, Q.wifiPayload('a'.repeat(32), 'b'.repeat(63), 'wpa2'), 'bbd60a4679218e520497d7450311985f5b995f0d91486e064111469ca7380141'],
	[7, Q.wifiPayload('a'.repeat(32), ';'.repeat(50), 'wpa2'), '6e4d2225e8bf2eb1d8d75743262e8f6a53a358cec2482146c533bb1f8d58c0b7'],
	[8, Q.wifiPayload(';'.repeat(25), '\\'.repeat(55), 'wpa2'), '2480fb0998e1b641c970506dc6df3931a23ebfb28874b36fd1691219fa337184'],
	[9, worstWifi, '1eedb606bc7adc30e42ccb24832bc830e9eb8b393356558bbff5539850ace529'],
];
for (const [ver, sample, wantHash] of refVectors) {
	const got = canonicalSha256(Q.encode(sample));
	check('V' + ver + ' matches libqrencode reference matrix digest', got === wantHash, got);
}

// Explicit check that V7..V9 draw the middle alignment patterns sitting on the timing lines.
for (const [ver, sample, mid] of [
	[7, Q.wifiPayload('a'.repeat(32), ';'.repeat(50), 'wpa2'), 22],
	[8, Q.wifiPayload(';'.repeat(25), '\\'.repeat(55), 'wpa2'), 24],
	[9, worstWifi, 26],
]) {
	const q = Q.encode(sample);
	let ok = true;
	for (const [ar, ac] of [[6, mid], [mid, 6]]) {
		for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) {
			const want = Math.max(Math.abs(dr), Math.abs(dc)) !== 1 ? 1 : 0;
			if (q.modules[ar + dr][ac + dc] !== want) ok = false;
		}
	}
	check('V' + ver + ' draws timing-line alignment patterns at (6,' + mid + ') and (' + mid + ',6)', ok);
}

done();
