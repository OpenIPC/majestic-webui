// The colour chart arithmetic (lab/www/a/compare-color.js). It fails silently in
// the plainest sense: every mistake still fills the table with numbers.
'use strict';
const { check, group, done } = require('./assert');
const C = require('../lab/www/a/compare-color.js');

const near = (a, b, eps) => Math.abs(a - b) <= eps;

group('CIEDE2000 against the published pairs');
[
	[[50, 2.6772, -79.7751], [50, 0, -82.7485], 2.0425],
	[[50, 3.1571, -77.2803], [50, 0, -82.7485], 2.8615],
	[[50, 2.49, -0.001], [50, -2.49, 0.0009], 7.1792],
	[[50, 2.5, 0], [73, 25, -18], 27.1492],
	[[60.2574, -34.0099, 36.2677], [60.4626, -34.1751, 39.4387], 1.2644],
	[[2.0776, 0.0795, -1.1350], [0.9033, -0.0636, -0.5514], 0.9082],
].forEach((p) => {
	const d = C.deltaE(p[0], p[1]);
	check(p[2] + ' both ways', near(d, p[2], 1e-4) && near(C.deltaE(p[1], p[0]), p[2], 1e-4), 'got ' + d);
});

group('sRGB to Lab');
{
	const w = C.labOf([1, 1, 1]);
	check('white is 100, 0, 0', near(w[0], 100, 0.01) && near(w[1], 0, 0.02) && near(w[2], 0, 0.02), w.join());
	const r = C.labOf([1, 0, 0]);
	check('red is 53.24, 80.09, 67.20', near(r[0], 53.24, 0.02) && near(r[1], 80.09, 0.05) && near(r[2], 67.2, 0.05), r.join());
}

// A chart painted into a picture through a perspective, read back.
const W = 640, H = 360;
function paint(marks, colourOf) {
	const img = { width: W, height: H, data: new Uint8ClampedArray(W * H * 4).fill(9) };
	const at = C.square(marks);
	for (let i = 0; i < 24; i++) {
		const c = i % 6, r = Math.floor(i / 6), rgb = colourOf(i);
		for (let a = -0.42; a <= 0.42; a += 0.004) {
			for (let b = -0.42; b <= 0.42; b += 0.004) {
				const p = at((c + a) / 5, (r + b) / 3);
				const o = (Math.floor(p.y * H) * W + Math.floor(p.x * W)) * 4;
				img.data[o] = rgb[0]; img.data[o + 1] = rgb[1]; img.data[o + 2] = rgb[2];
			}
		}
	}
	return img;
}
const read = (img, marks) => C.report(C.accumulate(null, img, 0, 0, W, H, C.patchQuads(marks)));
const TILTED = [{ x: 0.2, y: 0.2 }, { x: 0.75, y: 0.28 }, { x: 0.7, y: 0.75 }, { x: 0.24, y: 0.85 }];

group('patches are found through a perspective');
{
	const at = C.square(TILTED);
	const c = at(1, 1);
	check('a corner maps to its own mark', near(c.x, 0.7, 1e-9) && near(c.y, 0.75, 1e-9));
	const r = read(paint(TILTED, (i) => C.PATCHES[i].rgb), TILTED);
	check('a perfect chart has no error anywhere', r.worst < 0.01, 'worst ' + r.worst);
	check('and needs no gain', near(r.gain, 1, 1e-6));
	check('and has a neutral white', Math.abs(r.white.a) < 0.3 && Math.abs(r.white.b) < 0.3);
}

group('a chart hung another way up');
{
	const upside = [TILTED[2], TILTED[3], TILTED[0], TILTED[1]];
	const img = paint(upside, (i) => C.PATCHES[i].rgb);
	check('each mark on its own patch reads right', read(img, upside).worst < 0.01);
	check('marks left where an upright chart would be do not', read(img, TILTED).mean > 10);
}

group('exposure is told from colour');
{
	const dim = (rgb) => rgb.map((v) => {
		const l = C.toLinear(v) / 2;
		return Math.round(255 * (l <= 0.0031308 ? l * 12.92 : 1.055 * Math.pow(l, 1 / 2.4) - 0.055));
	});
	const r = read(paint(TILTED, (i) => dim(C.PATCHES[i].rgb)), TILTED);
	check('half the light is a large error as shown', r.mean > 8, 'mean ' + r.mean);
	check('and almost none once levelled', r.meanLevel < 0.6, 'levelled ' + r.meanLevel);
	check('the gain says how much', near(r.gain, 2, 0.05), 'gain ' + r.gain);
}

group('what could not be read is not read');
{
	const off = TILTED.map((p) => ({ x: p.x + 2, y: p.y }));
	const r = read(paint(TILTED, (i) => C.PATCHES[i].rgb), off);
	check('a chart outside the picture has no numbers', r.mean === null && r.gain === null && r.patches.every((p) => p === null));
	const b = read(paint(TILTED, (i) => (i === 18 ? [255, 255, 255] : C.PATCHES[i].rgb)), TILTED);
	check('a blown white says so', b.patches[18].clipped && !b.patches[19].clipped);
	check('marks in one line are refused', C.patchQuads([0, 1, 2, 3].map((v) => ({ x: v, y: v }))) === null);
}

group('a chart is told from anything else on a lattice');
{
	const is = (f) => C.isChart(read(paint(TILTED, f), TILTED));
	check('the chart is one', is((i) => C.PATCHES[i].rgb));
	check('under a strongly blue light too', is((i) => C.PATCHES[i].rgb.map((v, k) => v * [0.7, 0.85, 1][k])));
	// White to black as a lab camera showed them under a lamp (its own white
	// balance far off): the black has none of the tint the greys have.
	const lamp = [[124, 153, 214], [109, 141, 211], [92, 128, 201], [82, 109, 164], [27, 59, 121], [0, 0, 10]];
	check('and with a black that has no tint', is((i) => (i < 18 ? C.PATCHES[i].rgb : lamp[i - 18])));
	check('one grid of one colour is not', !is(() => [120, 120, 120]));
	check('nor the chart read the other way up', !is((i) => C.PATCHES[23 - i].rgb));
	check('nor a row that darkens in colour', !is((i) => (i === 20 ? [200, 60, 60] : C.PATCHES[i].rgb)));
}

const Chart = require('../lab/www/a/compare-chart.js');
group('what the finder is given, and what it gives back');
{
	const img = { data: new Uint8ClampedArray(4 * 2 * 4).fill(255) };
	img.data.fill(0, 4, 7); // the second pixel is black
	const b = Chart.dng(img.data, 4, 2), v = new DataView(b.buffer);
	const tag = (t) => { for (let i = 0, o = 10; i < v.getUint16(8, true); i++, o += 12) if (v.getUint16(o, true) === t) return v.getUint32(o + 8, true); };
	check('the frame is where the file says', tag(273) + tag(279) === b.length && tag(279) === 16 && tag(256) === 4 && tag(257) === 2);
	check('white is white and black is black', v.getUint16(tag(273), true) === 65025 && v.getUint16(tag(273) + 2, true) === 0);

	// The outside corners of a flat chart 600 x 400 at (100, 50).
	const m = Chart.marks([[100, 50], [700, 50], [700, 450], [100, 450]], 1000, 500, C.square);
	const at = [[150, 100], [650, 100], [650, 400], [150, 400]];
	check('outside corners become patch centres', m.every((p, i) => near(p.x * 1000, at[i][0], 1e-6) && near(p.y * 500, at[i][1], 1e-6)), JSON.stringify(m));
}

done();
