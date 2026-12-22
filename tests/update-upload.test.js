// Installing a file from this computer (OpenIPC/firmware#3135).
//
// The page asks the camera how it wants the file, and three cameras answer
// differently: one with room stores it, one without takes it in pieces while
// installing it, and one whose majestic is older calls the question invalid
// parameters. A page that reads any of those wrong either never installs, or
// tells the owner their camera refused an image it never saw.
//
// What is pinned about the pieces: in order, one at a time, the whole file and
// nothing twice; sent again when the network lost the answer; and stopped, with
// the camera's own words left on the screen, when the camera stops taking them.
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { check, group, done } = require('./assert');

const A = (f) => path.join(__dirname, '..', 'www', 'a', f);

function makeEl(id) {
	return {
		id, innerHTML: '', hidden: false, className: '', style: {}, dataset: {},
		children: [], textContent: '', _on: {},
		classList: { add() {}, remove() {}, contains() { return false; } },
		appendChild(c) { this.children.push(c); return c; },
		get firstElementChild() { return this.children[0] || null; },
		addEventListener(ev, fn) { (this._on[ev] = this._on[ev] || []).push(fn); },
		setAttribute() {}, getAttribute() { return null; },
	};
}

const settle = async () => { for (let i = 0; i < 200; i++) await null; await new Promise(setImmediate); };

// `answer(url, init, n)` is the camera's HTTP side: a status, or an Error for a
// connection that failed.
async function choose(bytes, answer) {
	const els = {};
	for (const id of ['fw-output', 'fw-installed', 'fw-status', 'fw-controls', 'fw-progress',
		'fw-progress-hl', 'fw-steps', 'fw-meter', 'fw-meter-what', 'fw-meter-pct', 'fw-bar',
		'fw-inflight', 'fw-head', 'fw-file', 'fw_kernel', 'fw_rootfs', 'fw_reset', 'fw_force']) {
		els[id] = makeEl(id);
	}
	els['fw-bar'].appendChild(makeEl('inner'));
	els['fw_kernel'].checked = els['fw_rootfs'].checked = true;
	els['fw-file'].files = [Object.assign(new Blob([bytes]), { name: 'fw.tgz' })];

	const r = { els, sockets: [], posts: [], log: '', beats: 0 };
	function WebSocket() { r.sockets.push(this); this.sent = []; }
	WebSocket.prototype.send = function (m) { this.sent.push(JSON.parse(m)); };
	WebSocket.prototype.close = function () { this.closed = true; if (this.onclose) this.onclose(); };
	const ctx = {
		console, JSON, Object, Set, Date, Math, Number, String, Array, Promise, RegExp, Error,
		TextDecoder, Uint8Array, DataView, AbortController, isNaN, isFinite,
		setTimeout: (fn, ms) => { if (ms < 10000) setImmediate(fn); return 0; }, clearTimeout() {},
		setInterval: () => 0, clearInterval() {},
		window: {}, performance: { now: () => 0 },
		location: { protocol: 'http:', host: 'cam', reload() {} },
		WebSocket, DOMParser: function () {},
		document: { readyState: 'complete', addEventListener() {}, createElement: makeEl },
		$: (sel) => els[String(sel).replace(/^#/, '')] || null,
		termWriter: () => ({ write: (t) => { r.log += t; return t; }, commit() {}, note(s) { r.log += s; } }),
		rawFetch: async (url, init) => {
			if (!init || init.method !== 'POST') throw new Error('not answering');
			const post = { url, headers: init.headers, body: Buffer.from(await init.body.arrayBuffer()) };
			r.posts.push(post);
			const a = await answer(url, r.posts.length);
			if (a instanceof Error) throw a;
			return { ok: a === 200, status: a };
		},
		fetch: () => Promise.reject(new Error('not used here')),
		stopHeartbeat() {}, startHeartbeat() { r.beats++; },
	};
	vm.createContext(ctx);
	for (const f of ['fw-changes.js', 'update.js']) vm.runInContext(fs.readFileSync(A(f), 'utf8'), ctx);
	els['fw-controls']._on.click[0]({ target: { closest: () => ({ id: 'fw-install-upload', dataset: {} }) }, preventDefault() {} });
	r.hidden = els['fw-controls'].hidden || els['fw-controls'].style.display === 'none';
	await settle();
	r.ws = r.sockets[0];
	r.ws.onopen();
	r.text = async (s) => { r.ws.onmessage({ data: s }); await settle(); return r; };
	r.binary = async (s) => { r.ws.onmessage({ data: new TextEncoder().encode(s) }); await settle(); return r; };
	r.status = () => els['fw-status'].textContent;
	return r;
}

const file = Buffer.alloc(2500, 0).map((_, i) => i * 7);
file.writeUInt32LE(29990912, 2496);
const STREAM = '{"upload":"stream","piece":1000}';
const offsets = (r) => r.posts.map((p) => p.url.split('offset=')[1]).join();

(async () => {
	group('the question');
	let r = await choose(file, () => 200);
	check('the size and the unpacked size go with it',
		r.ws.sent.length === 1 && r.ws.sent[0].source === 'upload' && r.ws.sent[0].size === 2500 &&
		r.ws.sent[0].isize === 29990912 && r.ws.sent[0].kernel && r.ws.sent[0].rootfs,
		JSON.stringify(r.ws.sent));
	check('the button is gone before the file is read', r.hidden, r.hidden);
	check('nothing is sent before the answer', r.posts.length === 0, r.posts.length);

	group('a camera that takes it as it arrives');
	await r.text(STREAM);
	check('in order, and nothing twice', offsets(r) === '0,1000,2000', offsets(r));
	check('the whole file', Buffer.concat(r.posts.map((p) => p.body)).equals(file), '');
	check('the answer is not printed as log', !/upload/.test(r.log), r.log);
	await r.binary('Received and unpacked\n');
	check('the log that follows is', /Received and unpacked/.test(r.log), r.log);

	let release;
	r = await choose(file, () => new Promise((go) => { release = () => go(200); }));
	await r.text(STREAM);
	check('a piece waits for the one before', r.posts.length === 1, r.posts.length);
	release(); await settle();
	check('and goes once that is answered', r.posts.length === 2, r.posts.length);

	r = await choose(file, (u, n) => (n === 2 ? new Error('reset') : 200));
	await r.text(STREAM); await settle(); await settle();
	check('a piece whose answer was lost is sent again', offsets(r) === '0,1000,1000,2000', offsets(r));

	r = await choose(file, (u, n) => (n > 1 ? new Error('gone') : 200));
	await r.text(STREAM);
	for (let i = 0; i < 12; i++) await settle();
	check('a network that stays gone ends the run', r.ws.closed && /lost while sending/.test(r.status()), r.status());
	check('and says nothing was written', /Nothing was written/.test(r.status()), r.status());

	r = await choose(file, (u, n) => (n === 2 ? 410 : 200));
	await r.text(STREAM);
	check('a camera that stops taking it is sent no more', offsets(r) === '0,1000', offsets(r));
	check('and the page leaves the reason to its log', !/lost|failed/i.test(r.status()), r.status());

	r = await choose(file, (u, n) => (n === 2 ? 409 : 200));
	await r.text(STREAM); await settle(); await settle();
	check('a camera still holding the first copy is asked again', offsets(r) === '0,1000,1000,2000', offsets(r));

	r = await choose(file, (u, n) => (n > 1 ? 401 : 200));
	await r.text(STREAM);
	for (let i = 0; i < 12; i++) await settle();
	check('any other refusal ends the run, by its number', r.ws.closed && /stopped taking the file \(401\)/.test(r.status()), r.status());

	r = await choose(file, (u, n) => (n === 3 ? new Error('reset') : 200));
	await r.text(STREAM); await settle(); await settle();
	check('the last piece is sent again too', offsets(r) === '0,1000,2000,2000', offsets(r));

	r = await choose(file, (u, n) => (n > 2 ? new Error('majestic stopped') : 200));
	await r.text(STREAM);
	for (let i = 0; i < 12; i++) await settle();
	check('silence after the last piece is not called a failure', r.posts.length === 7 && !r.ws.closed && !/lost|stopped/.test(r.status()), r.posts.length + ' ' + r.status());

	r = await choose(file, () => 200);
	await r.text('{"upload":"stream","piece":0}');
	check('a piece of no size sends nothing', r.posts.length === 0, r.posts.length);

	for (const [who, reply, kind] of [
		['a camera with room', '{"upload":"store"}', 'text'],
		['an older majestic, in binary', 'ERROR: invalid upgrade parameters\r\n', 'binary'],
		['an older majestic, in text', 'ERROR: invalid upgrade parameters\r\n', 'text']]) {
		group(who);
		r = await choose(file, () => 200);
		await r[kind](reply);
		check('the file is stored', r.posts.length === 1 && r.posts[0].url === '/upload' &&
			r.posts[0].headers['File-Location'] === '/tmp/firmware.tgz' && r.posts[0].body.equals(file), offsets(r));
		check('after the first socket is closed', r.ws.closed === true, r.ws.closed);
		check('then installed over a second', r.sockets.length === 2, r.sockets.length);
		r.sockets[1].onopen();
		check('by its name', r.sockets[1].sent[0].source === '/tmp/firmware.tgz', JSON.stringify(r.sockets[1].sent));
		check('and nothing is called refused', !/could not start/i.test(r.status()) && !/invalid/.test(r.log), r.status());
	}

	r = await choose(file, () => 413);
	await r.text('{"upload":"store"}');
	check('an upload the camera refuses is reported', /Upload failed \(413\)/.test(r.status()) && r.beats === 1, r.status());

	group('a camera that hangs up on the question');
	r = await choose(file, () => 200);
	r.ws.onclose(); await settle();
	check('is not taken for one that is rebooting', /closed the connection before/.test(r.status()) && r.beats === 1, r.status());

	group('a refusal');
	r = await choose(file, () => 200);
	await r.binary('ERROR: another upgrade is in progress\r\n');
	check('is shown, and nothing is sent', /another upgrade/.test(r.log) && r.posts.length === 0, r.log);

	done();
})();
