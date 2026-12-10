// Minimal offline QR Code (ISO/IEC 18004) SVG encoder for Wi-Fi AP onboarding.
//
// Byte mode, Error Correction Level L, Versions 1..9 (up to 230 UTF-8 bytes --
// covers even the worst-case 32-byte SSID + 63-byte passphrase where every
// character is backslash-escaped in the WIFI: payload). Zero runtime
// dependencies so the Access Point card works offline at 192.168.42.1.
//
// Exported as window.MajesticQr in browsers and module.exports for tests/qr.test.js.
(function (root, factory) {
	const api = factory();
	root.MajesticQr = api;
	if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	// [version, size, totalDataBytes, ecPerBlock, blocks, alignmentCenters]
	const VERSIONS = [
		[1, 21, 19, 7, 1, []],
		[2, 25, 34, 10, 1, [6, 18]],
		[3, 29, 55, 15, 1, [6, 22]],
		[4, 33, 80, 20, 1, [6, 26]],
		[5, 37, 108, 26, 1, [6, 30]],
		[6, 41, 136, 18, 2, [6, 34]],
		[7, 45, 156, 20, 2, [6, 22, 38]],
		[8, 49, 194, 24, 2, [6, 24, 42]],
		[9, 53, 232, 30, 2, [6, 26, 46]],
	];

	// Precomputed GF(256) log/exp tables with primitive polynomial 0x11d.
	const GF_EXP = new Uint8Array(512);
	const GF_LOG = new Uint8Array(256);
	(function initGf() {
		let x = 1;
		for (let i = 0; i < 255; i++) {
			GF_EXP[i] = x;
			GF_LOG[x] = i;
			x <<= 1;
			if (x & 0x100) x ^= 0x11d;
		}
		for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
	})();

	function gfMul(a, b) {
		return (a === 0 || b === 0) ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
	}

	function rsGenerator(degree) {
		let poly = [1];
		for (let i = 0; i < degree; i++) {
			const next = new Array(poly.length + 1).fill(0);
			const factor = GF_EXP[i];
			for (let j = 0; j < poly.length; j++) {
				next[j] ^= poly[j];
				next[j + 1] ^= gfMul(poly[j], factor);
			}
			poly = next;
		}
		return poly;
	}

	function rsRemainder(data, ecLen) {
		const gen = rsGenerator(ecLen);
		const rem = new Uint8Array(ecLen);
		for (let i = 0; i < data.length; i++) {
			const factor = data[i] ^ rem[0];
			for (let j = 0; j < ecLen - 1; j++) rem[j] = rem[j + 1];
			rem[ecLen - 1] = 0;
			if (factor !== 0) {
				for (let j = 0; j < ecLen; j++) rem[j] ^= gfMul(gen[j + 1], factor);
			}
		}
		return rem;
	}

	function utf8Bytes(str) {
		if (typeof TextEncoder !== 'undefined') return Array.from(new TextEncoder().encode(str));
		const out = [];
		for (let i = 0; i < str.length; i++) {
			let c = str.charCodeAt(i);
			if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
				const lo = str.charCodeAt(i + 1);
				if (lo >= 0xdc00 && lo <= 0xdfff) {
					c = 0x10000 + ((c - 0xd800) << 10) + (lo - 0xdc00);
					i++;
				}
			}
			if (c < 0x80) out.push(c);
			else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
			else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
			else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 0x3f), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
		}
		return out;
	}

	function formatBits(mask) {
		// ECC level L = 01 (binary) -> 5-bit data = (1 << 3) | mask.
		const data = (1 << 3) | mask;
		let rem = data << 10;
		for (let i = 14; i >= 10; i--) {
			if ((rem >> i) & 1) rem ^= 0x537 << (i - 10);
		}
		return ((data << 10) | rem) ^ 0x5412;
	}

	// 18-bit BCH(18, 6) version information for Versions >= 7.
	function versionBits(ver) {
		let rem = ver << 12;
		for (let i = 17; i >= 12; i--) {
			if ((rem >> i) & 1) rem ^= 0x1f25 << (i - 12);
		}
		return (ver << 12) | rem;
	}

	function maskBit(mask, r, c) {
		switch (mask) {
			case 0: return ((r + c) % 2) === 0;
			case 1: return (r % 2) === 0;
			case 2: return (c % 3) === 0;
			case 3: return ((r + c) % 3) === 0;
			case 4: return (((r >> 1) + Math.floor(c / 3)) % 2) === 0;
			case 5: return (((r * c) % 2) + ((r * c) % 3)) === 0;
			case 6: return ((((r * c) % 2) + ((r * c) % 3)) % 2) === 0;
			default: return ((((r + c) % 2) + ((r * c) % 3)) % 2) === 0;
		}
	}

	function penalty(mat, n) {
		let score = 0;
		for (let r = 0; r < n; r++) {
			let run = 1;
			for (let c = 1; c < n; c++) {
				if (mat[r][c] === mat[r][c - 1]) {
					run++;
					if (run === 5) score += 3;
					else if (run > 5) score += 1;
				} else run = 1;
			}
		}
		for (let c = 0; c < n; c++) {
			let run = 1;
			for (let r = 1; r < n; r++) {
				if (mat[r][c] === mat[r - 1][c]) {
					run++;
					if (run === 5) score += 3;
					else if (run > 5) score += 1;
				} else run = 1;
			}
		}
		for (let r = 0; r < n - 1; r++) {
			for (let c = 0; c < n - 1; c++) {
				const v = mat[r][c];
				if (v === mat[r][c + 1] && v === mat[r + 1][c] && v === mat[r + 1][c + 1]) score += 3;
			}
		}
		return score;
	}

	function encode(text) {
		const bytes = utf8Bytes(String(text || ''));
		// Byte mode header for V1..V9: 4-bit mode (0100) + 8-bit length + bytes.
		const spec = VERSIONS.find((v) => bytes.length + 2 <= v[2]);
		if (!spec) return null;
		const ver = spec[0], size = spec[1], totalData = spec[2], ecLen = spec[3], blocks = spec[4], align = spec[5];

		const bits = [];
		const pushBits = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1); };
		pushBits(0x4, 4);
		pushBits(bytes.length, 8);
		for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);
		const capBits = totalData * 8;
		pushBits(0, Math.min(4, capBits - bits.length));
		while (bits.length % 8 !== 0) bits.push(0);

		const codewords = [];
		for (let i = 0; i < bits.length; i += 8) {
			let b = 0;
			for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
			codewords.push(b);
		}
		let pad = 0xec;
		while (codewords.length < totalData) {
			codewords.push(pad);
			pad = pad === 0xec ? 0x11 : 0xec;
		}

		// Split into blocks, compute Reed-Solomon EC codewords, and interleave.
		const dataPerBlock = totalData / blocks;
		const dataBlocks = [], ecBlocks = [];
		for (let b = 0; b < blocks; b++) {
			const slice = codewords.slice(b * dataPerBlock, (b + 1) * dataPerBlock);
			dataBlocks.push(slice);
			ecBlocks.push(rsRemainder(slice, ecLen));
		}
		const stream = [];
		for (let i = 0; i < dataPerBlock; i++) for (let b = 0; b < blocks; b++) stream.push(dataBlocks[b][i]);
		for (let i = 0; i < ecLen; i++) for (let b = 0; b < blocks; b++) stream.push(ecBlocks[b][i]);

		// Build base matrix and function-module mask.
		const base = Array.from({ length: size }, () => new Uint8Array(size));
		const fn = Array.from({ length: size }, () => new Uint8Array(size));
		const setFn = (r, c, dark) => {
			if (r < 0 || r >= size || c < 0 || c >= size) return;
			base[r][c] = dark ? 1 : 0;
			fn[r][c] = 1;
		};

		const drawFinder = (tr, tc) => {
			for (let r = -1; r <= 7; r++) {
				for (let c = -1; c <= 7; c++) {
					const dark = (r >= 0 && r <= 6 && c >= 0 && c <= 6) &&
						(r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
					setFn(tr + r, tc + c, dark);
				}
			}
		};
		drawFinder(0, 0);
		drawFinder(0, size - 7);
		drawFinder(size - 7, 0);

		for (let i = 8; i < size - 8; i++) {
			setFn(6, i, (i % 2) === 0);
			setFn(i, 6, (i % 2) === 0);
		}
		for (let i = 0; i < align.length; i++) {
			for (let j = 0; j < align.length; j++) {
				if ((i === 0 && j === 0) || (i === 0 && j === align.length - 1) || (i === align.length - 1 && j === 0)) continue;
				const ar = align[i], ac = align[j];
				for (let dr = -2; dr <= 2; dr++) {
					for (let dc = -2; dc <= 2; dc++) {
						const d = Math.max(Math.abs(dr), Math.abs(dc));
						setFn(ar + dr, ac + dc, d !== 1);
					}
				}
			}
		}
		// Dark module and format-info reservation.
		setFn(size - 8, 8, true);
		for (let i = 0; i <= 8; i++) {
			if (i !== 6) { setFn(8, i, false); setFn(i, 8, false); }
		}
		for (let i = 0; i < 8; i++) setFn(8, size - 1 - i, false);
		for (let i = 0; i < 7; i++) setFn(size - 1 - i, 8, false);

		// Version information areas for Versions 7..9.
		if (ver >= 7) {
			const vbits = versionBits(ver);
			for (let i = 0; i < 18; i++) {
				const bit = ((vbits >> i) & 1) === 1;
				const a = Math.floor(i / 3), b = size - 11 + (i % 3);
				setFn(a, b, bit);
				setFn(b, a, bit);
			}
		}

		// Place data + EC bits in standard two-column upward/downward zigzag.
		let bitIdx = 0;
		const totalBits = stream.length * 8;
		for (let col = size - 1; col >= 1; col -= 2) {
			if (col === 6) col--;
			const up = (((size - 1 - col) >> 1) % 2) === 0;
			for (let step = 0; step < size; step++) {
				const r = up ? size - 1 - step : step;
				for (let dx = 0; dx < 2; dx++) {
					const c = col - dx;
					if (fn[r][c]) continue;
					const bit = bitIdx < totalBits ? ((stream[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1) : 0;
					base[r][c] = bit;
					bitIdx++;
				}
			}
		}

		// Pick the lowest-penalty mask among masks 0..7.
		let bestMat = null, bestScore = Infinity;
		for (let mask = 0; mask < 8; mask++) {
			const mat = base.map((row, r) => {
				const out = new Uint8Array(size);
				for (let c = 0; c < size; c++) out[c] = fn[r][c] ? row[c] : (row[c] ^ (maskBit(mask, r, c) ? 1 : 0));
				return out;
			});
			const fmt = formatBits(mask);
			const fBit = (i) => (fmt >> i) & 1;
			// Top-left format strip (bits 14..0).
			for (let i = 0; i <= 5; i++) mat[8][i] = fBit(14 - i);
			mat[8][7] = fBit(8);
			mat[8][8] = fBit(7);
			mat[7][8] = fBit(6);
			for (let i = 0; i <= 5; i++) mat[5 - i][8] = fBit(5 - i);
			// Split format strip (bottom-left + top-right).
			for (let i = 0; i < 7; i++) mat[size - 1 - i][8] = fBit(14 - i);
			for (let i = 0; i < 8; i++) mat[8][size - 8 + i] = fBit(7 - i);

			const sc = penalty(mat, size);
			if (sc < bestScore) { bestScore = sc; bestMat = mat; }
		}

		return { version: ver, size: size, modules: bestMat };
	}

	function escapeWifiField(s) {
		return String(s == null ? '' : s).replace(/([\\;,:"])/g, '\\$1');
	}

	// Standard ZXing / iOS / Android Wi-Fi QR payload.
	function wifiPayload(ssid, pass, sec) {
		const isOpen = sec === 'open';
		const t = isOpen ? 'nopass' : 'WPA';
		const p = isOpen ? '' : ('P:' + escapeWifiField(pass) + ';');
		return 'WIFI:T:' + t + ';S:' + escapeWifiField(ssid) + ';' + p + ';';
	}

	function svg(text, opts) {
		const qr = encode(text);
		if (!qr) return '';
		// ISO/IEC 18004 requires a 4-module quiet zone around QR symbols.
		const quiet = (opts && opts.quiet != null) ? opts.quiet : 4;
		const dim = qr.size + quiet * 2;
		const px = (opts && opts.size) ? opts.size : 168;
		let path = '';
		for (let r = 0; r < qr.size; r++) {
			for (let c = 0; c < qr.size; c++) {
				if (qr.modules[r][c]) path += 'M' + (c + quiet) + ',' + (r + quiet) + 'h1v1h-1z';
			}
		}
		return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + dim + ' ' + dim +
			'" width="' + px + '" height="' + px + '" role="img" aria-label="Wi-Fi QR code" shape-rendering="crispEdges">' +
			'<rect width="' + dim + '" height="' + dim + '" fill="#fff"/>' +
			'<path d="' + path + '" fill="#000"/></svg>';
	}

	return { encode: encode, wifiPayload: wifiPayload, svg: svg, escapeWifiField: escapeWifiField, utf8Bytes: utf8Bytes };
});
