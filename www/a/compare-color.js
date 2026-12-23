// Reading a ColorChecker Classic off a picture: where its patches are, what
// colour each one is, and how far that is from the colour it was printed as.
//
// Arithmetic only, with no page in it, because none of it can be seen to be
// wrong: a sampler one patch over and a difference formula with a sign swapped
// both draw a full table of plausible numbers. tests/compare-color.test.js
// holds it to the published figures.
//
// The reference is the chart maker's own sRGB values (D65), and a picture's
// pixels are read as the sRGB a browser shows, so both sides of every
// comparison are the colours a person would see on that screen. Cyan lies
// outside sRGB and its published value is already clipped: no camera reaches
// zero on it.
(function () {
	'use strict';

	const COLS = 6, ROWS = 4;
	const PATCHES = [
		['Dark skin', 115, 82, 68], ['Light skin', 194, 150, 130], ['Blue sky', 98, 122, 157],
		['Foliage', 87, 108, 67], ['Blue flower', 133, 128, 177], ['Bluish green', 103, 189, 170],
		['Orange', 214, 126, 44], ['Purplish blue', 80, 91, 166], ['Moderate red', 193, 90, 99],
		['Purple', 94, 60, 108], ['Yellow green', 157, 188, 64], ['Orange yellow', 224, 163, 46],
		['Blue', 56, 61, 150], ['Green', 70, 148, 73], ['Red', 175, 54, 60],
		['Yellow', 231, 199, 31], ['Magenta', 187, 86, 149], ['Cyan', 8, 133, 161],
		['White', 243, 243, 242], ['Neutral 8', 200, 200, 200], ['Neutral 6.5', 160, 160, 160],
		['Neutral 5', 122, 122, 121], ['Neutral 3.5', 85, 85, 85], ['Black', 52, 52, 52],
	].map((p) => ({ name: p[0], rgb: p.slice(1) }));
	const NEUTRAL = 18; // the first of the six greys

	function toLinear(v) {
		const c = v / 255;
		return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
	}
	function fromLinear(l) {
		const c = Math.max(0, Math.min(1, l));
		return 255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
	}
	const luminance = (l) => 0.2126729 * l[0] + 0.7151522 * l[1] + 0.0721750 * l[2];

	// Linear sRGB to CIE Lab under D65.
	function labOf(l) {
		const x = (0.4124564 * l[0] + 0.3575761 * l[1] + 0.1804375 * l[2]) / 0.95047;
		const y = luminance(l);
		const z = (0.0193339 * l[0] + 0.1191920 * l[1] + 0.9503041 * l[2]) / 1.08883;
		const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
		return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
	}

	// CIEDE2000, after Sharma, Wu and Dalal (2005).
	function deltaE(a, b) {
		const rad = Math.PI / 180;
		const cm = (Math.hypot(a[1], a[2]) + Math.hypot(b[1], b[2])) / 2;
		const p7 = (c) => Math.sqrt(Math.pow(c, 7) / (Math.pow(c, 7) + Math.pow(25, 7)));
		const g = 1 + 0.5 * (1 - p7(cm));
		const a1 = a[1] * g, a2 = b[1] * g;
		const c1 = Math.hypot(a1, a[2]), c2 = Math.hypot(a2, b[2]);
		const hue = (x, y) => (x === 0 && y === 0 ? 0 : (Math.atan2(y, x) / rad + 360) % 360);
		const h1 = hue(a1, a[2]), h2 = hue(a2, b[2]);
		const grey = c1 * c2 === 0;
		let dh = grey ? 0 : h2 - h1;
		if (dh > 180) dh -= 360;
		else if (dh < -180) dh += 360;
		let hm = h1 + h2;
		if (!grey) {
			if (Math.abs(h1 - h2) <= 180) hm /= 2;
			else hm = (hm < 360 ? hm + 360 : hm - 360) / 2;
		}
		const dL = b[0] - a[0], dC = c2 - c1;
		const dH = 2 * Math.sqrt(c1 * c2) * Math.sin(dh / 2 * rad);
		const lm = (a[0] + b[0]) / 2, cpm = (c1 + c2) / 2;
		const t = 1 - 0.17 * Math.cos((hm - 30) * rad) + 0.24 * Math.cos(2 * hm * rad) +
			0.32 * Math.cos((3 * hm + 6) * rad) - 0.20 * Math.cos((4 * hm - 63) * rad);
		const l50 = (lm - 50) * (lm - 50);
		const sL = 1 + 0.015 * l50 / Math.sqrt(20 + l50);
		const sC = 1 + 0.045 * cpm, sH = 1 + 0.015 * cpm * t;
		const rT = -2 * p7(cpm) * Math.sin(60 * Math.exp(-Math.pow((hm - 275) / 25, 2)) * rad);
		const l = dL / sL, c = dC / sC, h = dH / sH;
		return Math.sqrt(l * l + c * c + h * h + rT * c * h);
	}

	// The projective map taking the unit square's corners (0,0) (1,0) (1,1)
	// (0,1) to four points, as a function. A chart is seen at an angle, and
	// dividing its sides evenly would drift off the patches at the far end.
	// Null for four points that enclose nothing.
	function square(q) {
		const [p0, p1, p2, p3] = q;
		const sx = p0.x - p1.x + p2.x - p3.x, sy = p0.y - p1.y + p2.y - p3.y;
		const dx1 = p1.x - p2.x, dx2 = p3.x - p2.x, dy1 = p1.y - p2.y, dy2 = p3.y - p2.y;
		const det = dx1 * dy2 - dx2 * dy1;
		if (Math.abs(det) < 1e-9) return null;
		const g = (sx * dy2 - dx2 * sy) / det, h = (dx1 * sy - sx * dy1) / det;
		const a = p1.x - p0.x + g * p1.x, b = p3.x - p0.x + h * p3.x;
		const d = p1.y - p0.y + g * p1.y, e = p3.y - p0.y + h * p3.y;
		return (u, v) => {
			const w = g * u + h * v + 1;
			return { x: (a * u + b * v + p0.x) / w, y: (d * u + e * v + p0.y) / w };
		};
	}

	// The four marks sit on the CENTRES of the corner patches, in the order
	// dark skin, bluish green, black, white. So a chart hung upside down or on
	// its side reads correctly as long as each mark is on its own patch.
	// Each patch comes back as its middle half: four corners, in the marks'
	// own units.
	function patchQuads(marks) {
		const at = square(marks);
		if (!at) return null;
		const du = 0.25 / (COLS - 1) * 0.85, dv = 0.25 / (ROWS - 1) * 0.85;
		const out = [];
		for (let r = 0; r < ROWS; r++) {
			for (let c = 0; c < COLS; c++) {
				const u = c / (COLS - 1), v = r / (ROWS - 1);
				out.push([at(u - du, v - dv), at(u + du, v - dv), at(u + du, v + dv), at(u - du, v + dv)]);
			}
		}
		return out;
	}

	// Add one frame's pixels to a running total. `img` is an ImageData whose
	// top left is at (x0, y0) of a w x h picture; the quads are in fractions
	// of that picture. Averaged as light rather than as code values, or noise
	// would darken every patch it touches.
	const STEPS = 12;
	function accumulate(sum, img, x0, y0, w, h, quads) {
		sum = sum || quads.map(() => ({ n: 0, r: 0, g: 0, b: 0, clipped: 0 }));
		quads.forEach((q, i) => {
			const at = square(q);
			if (!at) return;
			const s = sum[i];
			for (let a = 0; a < STEPS; a++) {
				for (let b = 0; b < STEPS; b++) {
					const p = at((a + 0.5) / STEPS, (b + 0.5) / STEPS);
					const x = Math.floor(p.x * w) - x0, y = Math.floor(p.y * h) - y0;
					if (x < 0 || y < 0 || x >= img.width || y >= img.height) continue;
					const o = (y * img.width + x) * 4, d = img.data;
					s.n++;
					s.r += toLinear(d[o]);
					s.g += toLinear(d[o + 1]);
					s.b += toLinear(d[o + 2]);
					// A channel at the top has lost its reading; at the bottom
					// only all three together have, since a saturated colour
					// honestly has none of one primary.
					if (Math.max(d[o], d[o + 1], d[o + 2]) >= 254 ||
						Math.max(d[o], d[o + 1], d[o + 2]) <= 1) s.clipped++;
				}
			}
		});
		return sum;
	}

	const mean = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);

	// What the totals say. A patch that fell outside the picture is null, not
	// black. `de` is as shown; `deLevel` is after one gain has brought the
	// greys to the reference's brightness, so a picture that is merely darker
	// is not reported as having wrong colours.
	function report(sum) {
		const read = sum.map((s) => (s.n ? {
			lin: [s.r / s.n, s.g / s.n, s.b / s.n], clipped: s.clipped / s.n > 0.05,
		} : null));
		const refLin = PATCHES.map((p) => p.rgb.map(toLinear));
		// Least squares over the middle greys: white clips first and black
		// is mostly the lens's own flare.
		let top = 0, bottom = 0;
		for (let i = NEUTRAL + 1; i < NEUTRAL + 5; i++) {
			if (!read[i] || read[i].clipped) continue;
			const y = luminance(read[i].lin);
			top += y * luminance(refLin[i]);
			bottom += y * y;
		}
		const gain = bottom > 0 ? top / bottom : null;
		const patches = read.map((r, i) => {
			if (!r) return null;
			const lab = labOf(r.lin), ref = labOf(refLin[i]);
			return {
				name: PATCHES[i].name, rgb: r.lin.map((v) => Math.round(fromLinear(v))),
				lab: lab, refLab: ref, clipped: r.clipped, de: deltaE(ref, lab),
				deLevel: gain === null ? null : deltaE(ref, labOf(r.lin.map((v) => v * gain))),
			};
		});
		const good = patches.filter(Boolean);
		const levelled = good.map((p) => p.deLevel).filter((v) => v !== null);
		const greys = patches.slice(NEUTRAL, NEUTRAL + 5).filter((p) => p && !p.clipped);
		return {
			patches: patches,
			gain: gain,
			mean: mean(good.map((p) => p.de)),
			worst: good.length ? Math.max.apply(null, good.map((p) => p.de)) : null,
			meanLevel: mean(levelled),
			worstLevel: levelled.length ? Math.max.apply(null, levelled) : null,
			white: greys.length ? { a: mean(greys.map((p) => p.lab[1])), b: mean(greys.map((p) => p.lab[2])) } : null,
		};
	}

	// Whether what was read can be the chart at all. The finder goes by shape,
	// and a lattice of anything else -- window panes, a keypad -- has shape.
	// The bottom row runs from white to black whatever the light, so it must
	// darken at every step; and no grey may be a strong colour next to the
	// rest of them, however far off white the light is. Black is left out of
	// that: with no light on it there is no tint to share.
	function isChart(r) {
		const g = r.patches.slice(NEUTRAL);
		if (!g.every(Boolean)) return false;
		for (let i = 1; i < g.length; i++) if (!(g[i].lab[0] < g[i - 1].lab[0])) return false;
		const lit = g.slice(0, 5), mid = [1, 2].map((k) => mean(lit.map((p) => p.lab[k])));
		return g[0].lab[0] - g[5].lab[0] > 25 &&
			lit.every((p) => Math.hypot(p.lab[1] - mid[0], p.lab[2] - mid[1]) < 25);
	}

	const api = {
		PATCHES: PATCHES, COLS: COLS, ROWS: ROWS, NEUTRAL: NEUTRAL,
		toLinear: toLinear, labOf: labOf, deltaE: deltaE, square: square,
		patchQuads: patchQuads, accumulate: accumulate, report: report, isChart: isChart,
	};
	if (typeof module === 'object' && module.exports) module.exports = api;
	if (typeof window === 'object') window.CompareColor = api;
})();
