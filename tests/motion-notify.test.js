'use strict';

// What happens the moment something moves on a camera with no memory card.
//
// This one subject cannot be reproduced by reading the script. It decides
// between two mechanisms by asking the daemon a question, captures at most one
// clip for two senders, and must stand down entirely when the recorder is
// going to do the job properly — and every one of those decisions fails
// SILENTLY when it goes wrong: a duplicate message, a missed event, or two
// simultaneous captures on a camera that can barely afford one. Nothing
// reads the script's exit status in production, so nothing on a camera would
// ever tell you.
//
// So: a server that plays both the camera's clip endpoint and its config API,
// the real script run against it, senders stubbed to record what they were
// handed, and assertions about which requests were made. The script and the
// config helper are REWRITTEN rather than re-typed, and a substitution that no
// longer matches is a failure rather than a skip — the same rule
// delivery.test.js follows, for the same reason.

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFile } = require('child_process');
const { check, group, done } = require('./assert');

const ROOT = path.join(__dirname, '..');
const CLIP = Buffer.from('\x00\x00\x00\x18ftypisomCLIP-FROM-THE-CAMERA', 'binary');

// ---------------------------------------------------------------- server ---

const clips = [];
const asked = [];
// What the camera says about itself. `null` means the key is not set, which
// the config helper reports as a different answer from "could not ask".
let config = { 'records.enabled': null, 'records.mode': null };
// What the recorder says it is DOING, which is the question the script asks:
// state 0 is the only one in which a clip can be written, and a recorder that
// has written nothing yet is not taken to be covering anything.
let recorder = { state: 0, written: 0 };
let clipPlan = { status: 200, body: CLIP, truncate: false };

const server = http.createServer((req, res) => {
	const [url, query] = req.url.split('?');

	if (url === '/api/v1/get') {
		const key = new URLSearchParams(query || '').get('key');
		asked.push(key);
		const val = config[key];
		if (val === undefined || val === null) {
			res.writeHead(404).end('');
			return;
		}
		res.writeHead(200, { 'Content-Type': 'text/plain' }).end(String(val));
		return;
	}

	if (url === '/metrics/records') {
		asked.push('metrics');
		let body = '';
		if (recorder.state !== null) body += 'records_state ' + recorder.state + '\n';
		if (recorder.written !== null)
			body += 'records_fragments_written_total ' + recorder.written + '\n';
		// Never empty: an empty body is "could not ask", which is a different
		// case with its own test.
		res.writeHead(200, { 'Content-Type': 'text/plain' }).end(body || '# no records metrics\n');
		return;
	}

	if (url === '/video.mp4') {
		clips.push(req.url);
		if (clipPlan.onAsk) {
			res.writeHead(200, { 'Content-Type': 'video/mp4' });
			res.write(clipPlan.body);
			clipPlan.onAsk();
			return;
		}
		if (clipPlan.truncate) {
			res.writeHead(200, {
				'Content-Type': 'video/mp4',
				'Content-Length': String(clipPlan.body.length + 4096),
			});
			res.write(clipPlan.body);
			setTimeout(() => req.socket.destroy(), 30);
			return;
		}
		res.writeHead(clipPlan.status, { 'Content-Type': 'video/mp4' });
		res.end(clipPlan.body);
		return;
	}

	res.writeHead(404).end('');
});

// ------------------------------------------------------------------ rig ---

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'motion-'));
const bin = path.join(tmp, 'bin');
const conf = path.join(tmp, 'conf');
fs.mkdirSync(bin);
fs.mkdirSync(conf);

fs.writeFileSync(path.join(bin, 'hostname'), '#!/bin/sh\necho lab-cam\n', { mode: 0o755 });

// What the script said out loud. say() goes to `logger -t motion-notify "$1"`,
// which nothing captured before, so every claim about which sender gets blamed
// for a failure was untestable.
const said = path.join(tmp, 'said.log');
fs.writeFileSync(path.join(bin, 'logger'),
	'#!/bin/sh\nprintf "%s\\n" "$3" >> ' + JSON.stringify(said) + '\n', { mode: 0o755 });
function saidLines() {
	if (!fs.existsSync(said)) return [];
	return fs.readFileSync(said, 'utf8').trim().split('\n').filter(Boolean);
}

// The senders, stubbed to write down what they were handed. They must be
// handed a path to a real file, and the SAME path as each other.
const sent = path.join(tmp, 'sent.log');
function sender(name, code) {
	const p = path.join(bin, name);
	fs.writeFileSync(p,
		'#!/bin/sh\n' +
		'printf "%s\\t%s\\t%s\\n" ' + name + ' "$1" "$(wc -c < "$1" 2>/dev/null || echo missing)" >> ' +
		JSON.stringify(sent) + '\n' +
		'exit ' + code + '\n', { mode: 0o755 });
	return p;
}

function rewrite(src, subs, out) {
	let s = fs.readFileSync(path.join(ROOT, src), 'utf8');
	for (const [from, to] of subs) {
		if (!s.includes(from)) {
			throw new Error(src + ' no longer contains ' + JSON.stringify(from) +
				' — this test is rewriting something that has moved.');
		}
		s = s.split(from).join(to);
	}
	const dst = path.join(tmp, out);
	fs.writeFileSync(dst, s, { mode: 0o755 });
	return dst;
}

function run(script) {
	return new Promise((resolve) => {
		execFile('sh', [script, '100', '120', '260', '300'], {
			encoding: 'utf8',
			timeout: 30000,
			env: Object.assign({}, process.env, { PATH: bin + ':' + process.env.PATH }),
		}, (err, stdout, stderr) => {
			resolve({
				status: err ? (typeof err.code === 'number' ? err.code : -1) : 0,
				stdout: stdout || '',
				stderr: stderr || '',
			});
		});
	});
}

function writeConf(name, lines) {
	fs.writeFileSync(path.join(conf, name + '.conf'), lines.join('\n') + '\n');
}

function sentLines() {
	if (!fs.existsSync(sent)) return [];
	return fs.readFileSync(sent, 'utf8').trim().split('\n').filter(Boolean)
		.map((l) => { const [who, file, size] = l.split('\t'); return { who, file, size }; });
}

server.listen(0, '127.0.0.1', async () => {
	const port = server.address().port;

	// The REAL config helper, pointed at the fake camera. Rewriting it here
	// rather than stubbing mj_cfg is the point: the script's stand-down
	// decision rests on that helper's three-valued answer, so the test has to
	// exercise the helper itself.
	const mjsh = rewrite('www/cgi-bin/p/majestic.sh', [
		['http://127.0.0.1/api/v1/get', 'http://127.0.0.1:' + port + '/api/v1/get'],
	], 'majestic.sh');

	const lock = path.join(tmp, 'lock');
	const tg = sender('telegram-stub', 0);
	const nf = sender('ntfy-stub', 0);
	const tgFails = sender('telegram-fails', 1);
	const mx = sender('max-stub', 0);
	const mxFails = sender('max-fails', 1);

	const meminfo = path.join(tmp, 'meminfo');
	const memory = (free) => fs.writeFileSync(meminfo,
		'MemFree: ' + free + ' kB\nBuffers: 0 kB\nCached: 0 kB\nShmem: 1 kB\n');
	const memoryAfter = (free) => { memory(free); fs.renameSync(meminfo, meminfo + '.after'); };
	memory(20000);
	const held = path.join(tmp, 'held');
	fs.mkdirSync(held, { recursive: true });
	const record = rewrite('sbin/record-clip', [
		['MEMINFO=/proc/meminfo', 'MEMINFO=' + meminfo],
		// Memory comes back as the recorder drops the clip, not when this
		// server hears about it: that could be after the next look.
		['short() {\n\trm -f "$file" "$file.http"\n', 'short() {\n\trm -f "$file" "$file.http"\n' +
			'\t[ -e ' + meminfo + '.after ] && mv ' + meminfo + '.after ' + meminfo + '\n'],
		['FILES=/tmp', 'FILES=' + held],
		['localhost/video.mp4', '127.0.0.1:' + port + '/video.mp4'],
	], 'record-clip');

	const build = (opts) => rewrite('sbin/motion-notify.sh', [
		['CONF_DIR=/etc/webui', 'CONF_DIR=' + conf],
		['MJ_SH=/var/www/cgi-bin/p/majestic.sh', 'MJ_SH=' + ((opts || {}).mj === false ? '/nonexistent' : mjsh)],
		['LOCK=/tmp/motion-notify.lock', 'LOCK=' + lock],
		['RECORD=/usr/sbin/record-clip', 'RECORD=' + record],
		['localhost/metrics/records', '127.0.0.1:' + port + '/metrics/records'],
		['/usr/sbin/telegram', (opts || {}).tg || tg],
		['/usr/bin/ntfy.sh', nf],
		['/usr/sbin/max', (opts || {}).max || mx],
	], (opts || {}).out || 'motion-notify.sh');

	const reset = () => {
		clips.length = 0;
		asked.length = 0;
		fs.rmSync(sent, { force: true });
		// Only this one. reset() deliberately leaves the other configs behind
		// -- a later group rewrites telegram.conf and relies on a disabled
		// ntfy.conf an earlier one left -- so clearing them all would change
		// what those cases mean. Clearing max.conf keeps the third sender out
		// of every group written before it existed.
		fs.rmSync(path.join(conf, 'max.conf'), { force: true });
		fs.rmSync(said, { force: true });
		fs.rmSync(lock, { recursive: true, force: true });
		config = { 'records.enabled': null, 'records.mode': null };
		recorder = { state: 0, written: 0 };
		clipPlan = { status: 200, body: CLIP, truncate: false };
	};

	const all3 = (tgs, nfs, mxs) => {
		writeConf('telegram', ['telegram_enabled="true"', 'telegram_clips="true"', 'telegram_video_seconds="' + tgs + '"']);
		writeConf('ntfy', ['ntfy_enabled="true"', 'ntfy_clips="true"', 'ntfy_video_seconds="' + nfs + '"']);
		writeConf('max', ['max_enabled="true"', 'max_clips="true"', 'max_video_seconds="' + mxs + '"']);
	};

	const both = () => {
		writeConf('telegram', ['telegram_enabled="true"', 'telegram_clips="true"', 'telegram_video_seconds="10"']);
		writeConf('ntfy', ['ntfy_enabled="true"', 'ntfy_clips="true"', 'ntfy_video_seconds="15"']);
	};

	group('one capture where both want the same length');
	{
		reset();
		writeConf('telegram', ['telegram_enabled="true"', 'telegram_clips="true"', 'telegram_video_seconds="10"']);
		writeConf('ntfy', ['ntfy_enabled="true"', 'ntfy_clips="true"', 'ntfy_video_seconds="10"']);
		const r = await run(build());
		const out = sentLines();
		check('asked the camera once', clips.length === 1, clips.join(','));
		check('for that length', clips[0] === '/video.mp4?duration=10', clips[0]);
		check('handed it to both senders', out.length === 2, JSON.stringify(out));
		check('and handed them the same file',
			out.length === 2 && out[0].file === out[1].file,
			out.map((o) => o.file).join(' vs '));
		check('which held the clip', out.every((o) => o.size === String(CLIP.length)),
			out.map((o) => o.size).join(','));
		check('exits 0', r.status === 0, 'status ' + r.status);
	}

	group('two captures where they want different lengths');
	{
		// Handing both the longer clip would silently lengthen one service's
		// video because the other was switched on, while its own page went on
		// showing the shorter figure.
		reset();
		both();   // telegram 10, ntfy 15
		const r = await run(build());
		const out = sentLines();
		check('asked the camera twice', clips.length === 2, clips.join(','));
		check('each for what its own page promised',
			clips.includes('/video.mp4?duration=10') &&
			clips.includes('/video.mp4?duration=15'), clips.join(','));
		check('one clip each', out.length === 2, JSON.stringify(out));
		check('and they are different files',
			out.length === 2 && out[0].file !== out[1].file,
			out.map((o) => o.file).join(' vs '));
		check('exits 0', r.status === 0, 'status ' + r.status);
	}

	group('it stands aside when the recorder is demonstrably doing it');
	{
		reset();
		both();
		config = { 'records.enabled': 'true', 'records.mode': 'motion' };
		recorder = { state: 0, written: 412 };
		const r = await run(build());
		check('asked the camera what it records', asked.includes('records.mode'), asked.join(','));
		check('and what the recorder is doing', asked.includes('metrics'), asked.join(','));
		check('recorded nothing itself', clips.length === 0, clips.join(','));
		check('and sent nothing', sentLines().length === 0, JSON.stringify(sentLines()));
		check('exits 0 — there is nothing wrong here', r.status === 0, 'status ' + r.status);
	}

	group('a recorder that cannot write is not cover');
	{
		// The camera this whole script exists for: no card, and settings that
		// still say motion recording is on. The recorder reports itself ok
		// until it tries, so only what it has actually DONE can be trusted.
		reset();
		both();
		config = { 'records.enabled': 'true', 'records.mode': 'motion' };
		recorder = { state: 3, written: 0 };
		const offline = await run(build());
		check('sends anyway when the recorder is offline', clips.length === 2, clips.join(','));
		check('to both senders', sentLines().length === 2, JSON.stringify(sentLines()));
		check('exits 0', offline.status === 0, 'status ' + offline.status);

		// Freshly restarted with a perfectly good card: nothing written yet,
		// so this one event may arrive twice. A duplicate is the right way to
		// be wrong here.
		reset();
		both();
		config = { 'records.enabled': 'true', 'records.mode': 'motion' };
		recorder = { state: 0, written: 0 };
		const fresh = await run(build());
		check('sends when the recorder has recorded nothing yet', clips.length === 2, clips.join(','));
		check('exits 0', fresh.status === 0, 'status ' + fresh.status);
	}

	group('recording switched off is not cover, however healthy it looks');
	{
		// records.mode keeps saying motion after recording is turned off, the
		// health gauge stays at 0 because nothing has tried, and the write
		// counter keeps whatever it reached before. All three can look like a
		// working recorder on a camera that will never finish another clip.
		reset();
		both();
		config = { 'records.enabled': 'false', 'records.mode': 'motion' };
		recorder = { state: 0, written: 8123 };
		const r = await run(build());
		check('sends anyway', clips.length === 2, clips.join(','));
		check('exits 0', r.status === 0, 'status ' + r.status);
	}

	group('recording, but not on movement, is not cover');
	{
		// A camera recording continuously never closes a clip when movement
		// stops, so the clip hook never fires for an event and this path is
		// the only one that will say anything.
		reset();
		both();
		config = { 'records.enabled': 'true', 'records.mode': 'continuous' };
		recorder = { state: 0, written: 9000 };
		const r = await run(build());
		check('records its own clip', clips.length === 2, clips.join(','));
		check('and sends it', sentLines().length === 2, JSON.stringify(sentLines()));
		check('exits 0', r.status === 0, 'status ' + r.status);
	}

	group('a metrics endpoint that says nothing is not an answer');
	{
		// A build that publishes no such gauge has told us nothing about its
		// recorder, which is a different thing from telling us it is idle.
		reset();
		both();
		config = { 'records.enabled': 'true', 'records.mode': 'motion' };
		recorder = { state: null, written: null };
		const quiet = await run(build());
		check('sends rather than assuming', clips.length === 2, clips.join(','));
		check('exits 0', quiet.status === 0, 'status ' + quiet.status);
	}

	group('a camera that cannot be asked is given the benefit of the doubt');
	{
		// A missed event is worse than a duplicate, and a camera that will not
		// answer is usually one that is restarting.
		reset();
		both();
		const r = await run(build({ mj: false, out: 'motion-no-helper.sh' }));
		check('goes ahead', clips.length === 2, clips.join(','));
		check('and sends', sentLines().length === 2, JSON.stringify(sentLines()));
		check('exits 0', r.status === 0, 'status ' + r.status);
	}

	group('nobody wants it');
	{
		reset();
		writeConf('telegram', ['telegram_enabled="true"', 'telegram_clips="false"']);
		writeConf('ntfy', ['ntfy_enabled="false"', 'ntfy_clips="true"']);
		const r = await run(build());
		check('asks the camera for nothing', clips.length === 0, clips.join(','));
		check('sends nothing', sentLines().length === 0, JSON.stringify(sentLines()));
		check('and does not even ask what it records', asked.length === 0, asked.join(','));
		check('exits 0', r.status === 0, 'status ' + r.status);
	}

	group('one sender only, and its own length');
	{
		reset();
		writeConf('telegram', ['telegram_enabled="true"', 'telegram_clips="true"', 'telegram_video_seconds="30"']);
		writeConf('ntfy', ['ntfy_enabled="false"', 'ntfy_clips="true"', 'ntfy_video_seconds="60"']);
		await run(build());
		check('asks for the wanting sender\'s length',
			clips[0] === '/video.mp4?duration=30', clips[0]);
		check('and sends to it alone',
			sentLines().length === 1 && sentLines()[0].who === 'telegram-stub',
			JSON.stringify(sentLines()));
	}

	group('a length that is not one is clamped, as the sender clamps it');
	{
		reset();
		writeConf('telegram', ['telegram_enabled="true"', 'telegram_clips="true"', 'telegram_video_seconds="600"']);
		writeConf('ntfy', ['ntfy_enabled="false"', 'ntfy_clips="false"']);
		await run(build());
		check('cut to a minute', clips[0] === '/video.mp4?duration=60', clips[0]);

		reset();
		writeConf('telegram', ['telegram_enabled="true"', 'telegram_clips="true"', 'telegram_video_seconds="ten"']);
		await run(build());
		check('a word falls back to the default', clips[0] === '/video.mp4?duration=10', clips[0]);
	}

	group('a clip that did not arrive whole is not sent');
	{
		reset();
		both();
		clipPlan = { status: 503, body: Buffer.alloc(0), truncate: false };
		const refused = await run(build());
		check('nothing sent on a refusal', sentLines().length === 0, JSON.stringify(sentLines()));
		check('and it says so', refused.status !== 0, 'status ' + refused.status);

		reset();
		both();
		clipPlan = { status: 200, body: CLIP, truncate: true };
		const cut = await run(build());
		check('nothing sent on a cut transfer', sentLines().length === 0, JSON.stringify(sentLines()));
		check('and it says so', cut.status !== 0, 'status ' + cut.status);

		reset();
		both();
		clipPlan = { status: 200, body: Buffer.alloc(0), truncate: false };
		const empty = await run(build());
		check('nothing sent on an empty clip', sentLines().length === 0, JSON.stringify(sentLines()));
		check('and it says so', empty.status !== 0, 'status ' + empty.status);
	}

	group('too little memory for a clip');
	{
		reset();
		all3(10, 10, 10);
		memory(8000);
		const r = await run(build());
		check('no clip is asked for', clips.length === 0, clips.join(','));
		check('each sender gets the words alone', sentLines().map((o) => o.file).join() === '--text,--text,--text',
			JSON.stringify(sentLines()));
		check('the log says why', saidLines().includes('Too little memory for a clip of 10 s'), saidLines().join('|'));
		check('and the event was delivered', r.status === 0, 'status ' + r.status);

		// Filled by the clip itself: dropped, it leaves room for a picture.
		reset();
		all3(10, 10, 10);
		memoryAfter(20000);
		memory(20000);
		clipPlan = { status: 200, body: CLIP, onAsk: () => memory(8000) };
		await run(build());
		check('a clip that fills it becomes a picture', sentLines().map((o) => o.file).join() === '--image,--image,--image',
			JSON.stringify(sentLines()));
		memory(20000);
	}

	group('a sender that fails is reported, and does not stop the other');
	{
		reset();
		both();
		const r = await run(build({ tg: tgFails, out: 'motion-tg-fails.sh' }));
		const out = sentLines();
		check('both were tried', out.length === 2, JSON.stringify(out));
		check('and the failure is the exit status', r.status !== 0, 'status ' + r.status);
	}

	group('one at a time, camera-wide');
	{
		// A live holder keeps the lock however long it runs: a capture plus two
		// uploads over a slow link is minutes, and any age short enough to
		// recover from a kill -9 is short enough to expire under a delivery
		// that is still going.
		reset();
		both();
		fs.mkdirSync(lock);
		fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
		const held = await run(build());
		check('a live holder means no second capture', clips.length === 0, clips.join(','));
		check('and no send', sentLines().length === 0, JSON.stringify(sentLines()));
		check('exits 0', held.status === 0, 'status ' + held.status);
		fs.rmSync(lock, { recursive: true, force: true });

		// A holder that is gone is proof, and needs no waiting: a run killed
		// outright must not silence the camera until somebody reboots it.
		reset();
		both();
		fs.mkdirSync(lock);
		fs.writeFileSync(path.join(lock, 'pid'), '999999');
		const dead = await run(build());
		check('a dead holder is taken over at once', clips.length === 2, clips.join(','));
		check('and the event is sent', sentLines().length === 2, JSON.stringify(sentLines()));
		check('exits 0', dead.status === 0, 'status ' + dead.status);

		// And the run whose lock was taken from it must not take away the one
		// its successor is holding.
		reset();
		both();
		fs.mkdirSync(lock);
		fs.writeFileSync(path.join(lock, 'pid'), '999998');
		await run(build());
		check('the successor still holds a lock of its own',
			!fs.existsSync(lock) || fs.readFileSync(path.join(lock, 'pid'), 'utf8').trim() !== '999998',
			'the stale pid file survived');
	}

	group('it leaves nothing behind');
	{
		reset();
		both();
		await run(build());
		const leftovers = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('motion.'));
		check('no working directory survives', leftovers.length === 0, leftovers.join(','));
		check('and the lock is released', !fs.existsSync(lock), 'lock still held');
	}

	// --- three senders, which is what the fan-out was rewritten for --------
	//
	// The two-sender rule was a branch comparing two lengths. Written as a
	// branch it does not survive a third sender, and the thing it protects is
	// worth protecting: one capture per DISTINCT length, so that switching on
	// a second service cannot silently lengthen the first one's video.

	group('three senders that agree still take one capture');
	{
		reset();
		all3(10, 10, 10);
		const r = await run(build());
		const out = sentLines();
		check('one capture, not three', clips.length === 1, JSON.stringify(clips));
		check('and it asked for the agreed length',
			clips[0] === '/video.mp4?duration=10', clips[0]);
		check('all three were handed something', out.length === 3, JSON.stringify(out));
		check('and it was the same file for each',
			out.length === 3 && out[0].file === out[1].file && out[1].file === out[2].file,
			JSON.stringify(out.map((o) => o.file)));
		check('each got the whole clip',
			out.every((o) => Number(o.size) === CLIP.length), JSON.stringify(out));
		check('and the run succeeded', r.status === 0, 'exit ' + r.status);
	}

	group('a length two of them share is still shared');
	{
		// telegram 10, ntfy 15, max 10: two captures, and the pair on 10 must
		// get the same file rather than a capture each.
		reset();
		all3(10, 15, 10);
		const r = await run(build());
		const out = sentLines();
		check('two captures, one per distinct length',
			clips.length === 2, JSON.stringify(clips));
		check('and the shared length went first, as the table orders it',
			clips[0] === '/video.mp4?duration=10', clips[0]);
		check('the other asked for its own length',
			clips[1] === '/video.mp4?duration=15', clips[1]);

		const byWho = {};
		out.forEach((o) => { byWho[o.who] = o.file; });
		check('all three still got one',
			Object.keys(byWho).length === 3, JSON.stringify(byWho));
		check('the two that agreed share a file',
			byWho['telegram-stub'] === byWho['max-stub'], JSON.stringify(byWho));
		check('and the one that differed got its own',
			byWho['ntfy-stub'] !== byWho['telegram-stub'], JSON.stringify(byWho));
		check('the run succeeded', r.status === 0, 'exit ' + r.status);
	}

	group('a sender this build does not ship is passed over');
	{
		// The FPV case: the page and its config are there, the program is not.
		// Nothing had covered the executable test before.
		reset();
		all3(10, 10, 10);
		const r = await run(build({ max: '/nonexistent/max', out: 'motion-no-max.sh' }));
		const out = sentLines();
		check('the others still went', out.length === 2, JSON.stringify(out));
		check('and the missing one is not among them',
			!out.some((o) => o.who === 'max-stub'), JSON.stringify(out));
		check('one capture still served them', clips.length === 1, JSON.stringify(clips));
		check('and nothing was reported as a failure', r.status === 0, 'exit ' + r.status);
	}

	group('a sender that fails is named, and only it');
	{
		// _bad used to be both "this one failed" and "something failed", so the
		// first failure made every LATER sender log too -- printing that
		// sender's own stdout, which says the clip went out, under its name as
		// though it had not.
		//
		// It has to be the FIRST sender that fails, or the fault is invisible:
		// a failure in the last one leaves nobody after it to be mislabelled.
		// The first draft of this test failed `max`, which is last in the
		// table, and passed just as happily with the quirk back in place.
		reset();
		all3(10, 10, 10);
		const r = await run(build({ tg: tgFails, out: 'motion-tg-fails3.sh' }));
		const out = sentLines();
		const log = saidLines();
		check('the other two still got the clip',
			out.filter((o) => o.who !== 'telegram-fails').length === 2, JSON.stringify(out));
		check('exactly one failure was reported', log.length === 1, JSON.stringify(log));
		check('and it names the sender that actually failed',
			log.length === 1 && log[0].indexOf('telegram:') === 0, JSON.stringify(log));
		check('the run reports the failure', r.status !== 0, 'exit ' + r.status);
	}

	server.close();
	fs.rmSync(tmp, { recursive: true, force: true });
	done();
});
