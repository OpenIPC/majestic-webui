// Offline QR code encoder and Wi-Fi payload escaping (www/a/qr.js).
//
// What fails silently: a QR code with a wrong format bit, finder pattern,
// alignment offset or unescaped semicolon renders as a plausible-looking square
// that phones silently refuse to scan.
const { check, done } = require('./assert.js');
const Q = require('../www/a/qr.js');

check('WPA2 Wi-Fi payload formats cleanly',
	Q.wifiPayload('OpenIPC_13bd', 'qnkw2b5jaryj', 'wpa2') === 'WIFI:T:WPA;S:OpenIPC_13bd;P:qnkw2b5jaryj;;');

check('open Wi-Fi payload uses nopass and omits P:',
	Q.wifiPayload('OpenIPC_13bd', 'ignored', 'open') === 'WIFI:T:nopass;S:OpenIPC_13bd;;');

check('special characters in SSID and password are backslash-escaped',
	Q.wifiPayload('My;Net:1', 'a\\b,c"d', 'wpa-wpa2') === 'WIFI:T:WPA;S:My\\;Net\\:1;P:a\\\\b\\,c\\"d;;');

const v1 = Q.encode('OpenIPC_13bd');
check('short payload picks Version 1 (21x21)', v1 && v1.version === 1 && v1.size === 21);

// Check all three 7x7 finder outer rings and 3x3 centers.
function finderOk(q, tr, tc) {
	for (let r = 0; r < 7; r++) {
		for (let c = 0; c < 7; c++) {
			const want = (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4)) ? 1 : 0;
			if (q.modules[tr + r][tc + c] !== want) return false;
		}
	}
	return true;
}
check('top-left finder pattern matches ISO/IEC 18004', finderOk(v1, 0, 0));
check('top-right finder pattern matches ISO/IEC 18004', finderOk(v1, 0, v1.size - 7));
check('bottom-left finder pattern matches ISO/IEC 18004', finderOk(v1, v1.size - 7, 0));
check('dark module is set at (size-8, 8)', v1.modules[v1.size - 8][8] === 1);

const typical = Q.wifiPayload('OpenIPC_13bd', 'qnkw2b5jaryj', 'wpa2');
const q3 = Q.encode(typical);
check('typical 41-byte Wi-Fi payload fits Version 3 (29x29)', q3 && q3.version === 3 && q3.size === 29);

const maxWifi = Q.wifiPayload('a'.repeat(32), 'b'.repeat(63), 'wpa2');
const q6 = Q.encode(maxWifi);
check('max 32-byte SSID + 63-byte passphrase fits Version 6 (41x41)', q6 && q6.version === 6 && q6.size === 41);
check('Version 6 finder patterns intact', finderOk(q6, 0, 0) && finderOk(q6, 0, 34) && finderOk(q6, 34, 0));

check('payload beyond Version 6 returns null cleanly', Q.encode('x'.repeat(200)) === null);

const markup = Q.svg(typical, { size: 160, quiet: 2 });
check('svg() produces crisp white-background SVG with path',
	markup.startsWith('<svg ') && markup.includes('viewBox="0 0 33 33"') && markup.includes('<path d="M'));

// End-to-end ISO/IEC 18004 verification across Versions 1..6:
// extract format strips, unmask data+EC codewords, verify every Reed-Solomon
// syndrome is zero in GF(256), and decode the byte stream back to the exact input.
const GF_EXP = new Uint8Array(512), GF_LOG = new Uint8Array(256);
let gx = 1;
for (let i = 0; i < 255; i++) { GF_EXP[i] = gx; GF_LOG[gx] = i; gx <<= 1; if (gx & 0x100) gx ^= 0x11d; }
for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
const gmul = (a, b) => (a && b) ? GF_EXP[GF_LOG[a] + GF_LOG[b]] : 0;
const formatTableL = [0x77c4, 0x72f3, 0x7daa, 0x789d, 0x662f, 0x6318, 0x6c41, 0x6976];
const vSpecs = {
	1: [19, 7, 1, []], 2: [34, 10, 1, [6, 18]], 3: [55, 15, 1, [6, 22]],
	4: [80, 20, 1, [6, 26]], 5: [108, 26, 1, [6, 30]], 6: [136, 18, 2, [6, 34]],
};

function verifyRoundTrip(input) {
	const q = Q.encode(input);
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

	const fn = Array.from({ length: n }, () => new Uint8Array(n));
	const mark = (r, c) => { if (r >= 0 && r < n && c >= 0 && c < n) fn[r][c] = 1; };
	for (const [tr, tc] of [[0, 0], [0, n - 7], [n - 7, 0]])
		for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) mark(tr + r, tc + c);
	for (let i = 8; i < n - 8; i++) { mark(6, i); mark(i, 6); }
	const [totalData, ecLen, blocks, align] = vSpecs[q.version];
	for (const ar of align) for (const ac of align) {
		if (fn[ar][ac]) continue;
		for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) mark(ar + dr, ac + dc);
	}
	mark(n - 8, 8);
	for (let i = 0; i <= 8; i++) if (i !== 6) { mark(8, i); mark(i, 8); }
	for (let i = 0; i < 8; i++) mark(8, n - 1 - i);
	for (let i = 0; i < 7; i++) mark(n - 1 - i, 8);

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

for (const sample of [
	'OpenIPC_13bd',
	Q.wifiPayload('OpenIPC_13bd', '', 'open'),
	typical,
	Q.wifiPayload('My;Net:1', 'a\\b,c"d1234', 'wpa-wpa2'),
	maxWifi,
]) {
	const err = verifyRoundTrip(sample);
	check('round-trip + zero RS syndromes for ' + sample.length + 'B payload', err === '', err);
}

done();
