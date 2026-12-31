// preview-lens.js — on which picture the lens control belongs.
//
// Wrong either way is silent: a control over the fixed sensor's picture changes
// a lens nobody watching can see, and a missing one is a lens the owner is never
// told they have (OpenIPC/majestic#496). Reaching both needs a board with a
// two-lens head.
//
// And that what is lit is what the camera says: the wrong lens lit looks exactly
// like the right one.
'use strict';

const path = require('path');
const fs = require('fs');
const vm = require('vm');
const { check, group, done } = require('./assert');

const FILE = path.join(__dirname, '..', 'www', 'a', 'preview-lens.js');
global.window = {};
require(FILE);
const L = global.window.MajesticLens;

// As an IPG-X6-WEQ2 answers: a fixed lens, a head with two, and camera 0.
const main = (id) => ({ id: id, subtype: 'main', codec: 'h265', configured: true, present: true, rtsp: true });
const sensor = (camera, id) => ({ camera: camera, kind: 'sensor', streams: [main(id)] });
const COMBINED = [sensor(0, 0), sensor(1, 3), sensor(2, 6)];
// The combined picture off: camera 1 carries camera 0's own stream.
const APART = [sensor(0, 0), sensor(1, 0), sensor(2, 6)];
const USB = { camera: 3, kind: 'external', streams: [main(9)] };
const HEAD = [{ camera: 2, lens: 0, lenses: 2 }];

const at = (shown, cameras, sources) => {
	const e = L.entryFor(shown, cameras, sources);
	return e ? e.camera : null;
};

group('the picture on screen');
{
	check('the head itself', at(2, HEAD, COMBINED) === 2);
	check('the head, sources unknown', at(2, HEAD, null) === 2);
	check('the fixed lens has none', at(1, HEAD, COMBINED) === null);
	check('a combined picture contains the head', at(0, HEAD, COMBINED) === 2);
	check('a USB camera beside them changes nothing', at(0, HEAD, COMBINED.concat(USB)) === 2);
	check('the USB camera has none', at(3, HEAD, COMBINED.concat(USB)) === null);
}

group('a sensor with nothing to watch');
{
	const off = { camera: 1, kind: 'sensor', streams: [Object.assign(main(3), { present: false })] };
	check('does not take the combined picture\u2019s control', at(0, HEAD, [sensor(0, 0), off, sensor(2, 6)]) === 2);
	check('one that says nothing is no evidence',
		at(0, HEAD, [sensor(0, 0), { camera: 1, kind: 'sensor', streams: [] }, sensor(2, 6)]) === null);
}

group('camera 0 with the combined picture off is the fixed lens');
{
	check('no control', at(0, HEAD, APART) === null);
	check('the head keeps its own', at(2, HEAD, APART) === 2);
	check('nor with a USB camera', at(0, HEAD, APART.concat(USB)) === null);
}

group('no evidence, no control');
{
	check('sources nobody answered for', at(0, HEAD, null) === null);
	check('no camera with two lenses', at(0, [], COMBINED) === null);
	check('one lens is nothing to choose', at(2, [{ camera: 2, lens: 0, lenses: 1 }], COMBINED) === null);
	check('an answer without the list', at(2, undefined, COMBINED) === null);
}

group('names');
{
	check('two are the wide and the tele', L.name(0, 2) === 'Wide' && L.name(1, 2) === 'Tele');
	check('more are only counted', L.name(0, 3) === 'Lens 1' && L.name(2, 3) === 'Lens 3');
}

// The control itself, over a camera that answers when the test says so.
function page(cam, sources) {
	const el = () => ({ hidden: true, checked: false, disabled: false, textContent: '', kids: [], on: {},
		setAttribute() {}, focus() {},
		append(...k) { this.kids.push(...k); },
		addEventListener(ev, f) { this.on[ev] = f; } });
	const box = el(), note = el(), on = {}, asked = [];
	const env = { shown: 2, box: box, note: note, on: on, asked: asked, poll: null,
		radios: () => box.kids.filter((k) => k.type === 'radio'),
		lit: () => env.radios().findIndex((r) => r.checked) };
	const document = { hidden: false, body: {}, activeElement: null, createElement: el, addEventListener() {} };
	vm.runInNewContext(fs.readFileSync(FILE, 'utf8'), {
		window: { MajesticLiveCamera: () => env.shown, addEventListener: (ev, f) => { on[ev] = f; } },
		document: document,
		$: (id) => (id === '#mj-lens' ? box : note),
		apiFetch: (url, o) => new Promise((ok, no) => {
			asked.push({ post: !!(o && o.method === 'POST'), url: url,
				answer: (status) => ok({ ok: status === 200, status: status, json: () => Promise.resolve({
					cameras: [{ camera: 2, lens: cam.lens, lenses: 2 }] }) }), fail: no });
		}),
		mjSources: () => Promise.resolve(sources),
		setTimeout: () => 0, clearTimeout() {}, setInterval: (f) => { env.poll = f; },
	});
	return env;
}
const turn = () => new Promise((r) => setImmediate(r));

(async () => {
	group('what is lit is what the camera says');
	{
		const cam = { lens: 0 };
		const p = page(cam, COMBINED);
		check('nothing before it answers', p.box.hidden === true);
		p.asked.pop().answer(200); await turn();
		check('then its lens', !p.box.hidden && p.lit() === 0, String(p.lit()));

		p.radios()[0].checked = false; p.radios()[1].checked = true;	// as a browser does
		p.radios()[1].on.change();
		const post = p.asked.pop();
		check('a press asks the camera', post.post && /camera=2&lens=1$/.test(post.url), post.url);
		check('and lights nothing yet', p.lit() === 0, String(p.lit()));
		check('nor takes a second press', p.radios().every((r) => r.disabled));
		cam.lens = 1; post.answer(200); await turn();
		p.asked.pop().answer(200); await turn(); await turn();
		check('lit once the camera has it', p.lit() === 1 && !p.radios()[1].disabled, String(p.lit()));

		p.radios()[1].checked = false; p.radios()[0].checked = true;
		p.radios()[0].on.change();
		p.asked.pop().answer(503); await turn();
		check('a refusal is said', p.note.hidden === false && /No picture/.test(p.note.textContent));
		check('with the lens that films lit', p.lit() === 1, String(p.lit()));
	}

	group('leaving the head takes its control along at once');
	{
		const p = page({ lens: 0 }, COMBINED);
		p.asked.pop().answer(200); await turn();
		p.shown = 1; p.on['mj-source-changed']();
		check('before the camera has replied', p.box.hidden === true);
		p.asked.pop().fail(new Error('gone')); await turn();
		check('and if it never does', p.box.hidden === true);
		p.shown = 0; p.on['mj-source-changed']();
		check('back on the combined picture', p.box.hidden === false);
	}

	group('how often the camera is asked');
	{
		const none = page({}, COMBINED);
		none.asked.pop().answer(404); await turn();
		none.poll();
		check('once, where there is no such thing', none.asked.length === 0);
		const down = page({}, COMBINED);
		down.asked.pop().answer(500); await turn();
		down.poll();
		check('again after a failure', down.asked.length === 1);
	}

	done();
})();
