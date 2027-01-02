'use strict';

// What is sent when the camera recognises someone or counts a crossing, the
// daily count, and the hook that starts the first of them.
//
// The real scripts against a server that plays the camera, with the senders
// stubbed to write down what they were handed, under dash and under busybox:
// the camera's shell and awk are busybox's.

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFile, execFileSync } = require('child_process');
const { check, group, done } = require('./assert');

const ROOT = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'event-'));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
const conf = path.join(tmp, 'conf');
fs.mkdirSync(conf);

const clips = [];
const asked = [];
let clipStatus = 200;
let clipDelay = 0;
let clipBody = 'CLIP';
let clipStart = () => {};
let clipEnd = () => {};
let history = '';
const server = http.createServer((req, res) => {
	if (req.url.startsWith('/video.mp4')) {
		clips.push(req.url);
		clipStart(req.url);
		setTimeout(() => { clipEnd(); res.writeHead(clipStatus).end(clipBody); }, clipDelay);
		return;
	}
	asked.push(req.url);
	if (!history) res.writeHead(500).end();
	else res.writeHead(200).end(history);
});

const exe = (p, s) => { fs.writeFileSync(p, s, { mode: 0o755 }); return p; };

function rewrite(src, subs, out) {
	let s = fs.readFileSync(path.join(ROOT, src), 'utf8');
	for (const [from, to] of subs) {
		if (!s.includes(from)) throw new Error(src + ' no longer contains ' + JSON.stringify(from));
		s = s.split(from).join(to);
	}
	return exe(path.join(tmp, out), s);
}

const sent = path.join(tmp, 'sent');
const said = path.join(tmp, 'said');
// A record per call: the arguments, then stdin for a text, between markers.
const stub = (name) => exe(path.join(tmp, name), [
	'#!/bin/sh',
	'{ echo "<<' + name + '"; for a in "$@"; do echo "[$a]"; done',
	'[ "$1" = --text ] && cat; echo ">>"; } > ' + tmp + '/one.$$',
	'cat ' + tmp + '/one.$$ >> ' + sent,
	'rm -f ' + tmp + '/one.$$',
	'[ ! -e ' + tmp + '/refuse ]', ''].join('\n'));
const messages = () => (fs.existsSync(sent) ? fs.readFileSync(sent, 'utf8') : '')
	.split('<<').slice(1).map((m) => m.split('\n>>')[0]);
const log = () => (fs.existsSync(said) ? fs.readFileSync(said, 'utf8') : '');

const SHELLS = [['dash', ['sh'], '']];
try {
	const list = execFileSync('busybox', ['--list'], { encoding: 'utf8' }).split('\n');
	if (list.includes('ash') && list.includes('awk')) {
		const d = path.join(tmp, 'bb');
		fs.mkdirSync(d);
		const bb = execFileSync('sh', ['-c', 'command -v busybox'], { encoding: 'utf8' }).trim();
		for (const a of ['awk', 'sed', 'cat', 'mkdir', 'rmdir', 'mv', 'rm', 'date', 'sleep', 'du', 'cut']) {
			if (list.includes(a)) fs.symlinkSync(bb, path.join(d, a));
		}
		SHELLS.push(['busybox', ['busybox', 'ash'], d + ':']);
	}
} catch (e) { /* no busybox on this machine: dash alone */ }

const bin = path.join(tmp, 'bin');
fs.mkdirSync(bin);
exe(path.join(bin, 'hostname'), '#!/bin/sh\necho lab-cam\n');
exe(path.join(bin, 'logger'), '#!/bin/sh\nprintf "%s\\n" "$3" >> ' + said + '\n');

server.listen(0, '127.0.0.1', async () => {
	const cam = '127.0.0.1:' + server.address().port;
	// By path: busybox's shell runs its own logger and hostname before PATH's.
	const senders = [
		['logger -t', path.join(bin, 'logger') + ' -t'],
		['hostname -s', path.join(bin, 'hostname') + ' -s'],
		['/usr/sbin/telegram', stub('telegram')],
		['/usr/bin/ntfy.sh', stub('ntfy')],
		['/usr/sbin/max', stub('max')],
	];
	const dir = path.join(tmp, 'spool');
	const meminfo = path.join(tmp, 'meminfo');
	const memory = (free, cached, shmem, cma) => fs.writeFileSync(meminfo,
		'MemTotal: 30448 kB\nMemFree: ' + free + ' kB\nBuffers: 0 kB\nCached: ' + cached +
		' kB\nSwapCached: 0 kB\nShmem: ' + shmem + ' kB\nSwapFree: 0 kB\nCmaFree: ' + (cma || 0) + ' kB\n');
	const memoryAfter = (...m) => { memory(...m); fs.renameSync(meminfo, meminfo + '.after'); };
	memory(5000, 12000, 1000);
	const record = rewrite('sbin/record-clip', [
		['MEMINFO=/proc/meminfo', 'MEMINFO=' + meminfo],
		// Memory comes back as the recorder drops the clip, not when this
		// server hears about it: that could be after the next look.
		['short() {\n\trm -f "$file" "$file.http"\n', 'short() {\n\trm -f "$file" "$file.http"\n' +
			'\t[ -e ' + meminfo + '.after ] && mv ' + meminfo + '.after ' + meminfo + '\n'],
		['FILES=/tmp', 'FILES=' + dir],
		['localhost/video.mp4', cam + '/video.mp4'],
	], 'record-clip');
	const notify = rewrite('sbin/event-notify.sh', [
		['CONF_DIR=/etc/webui', 'CONF_DIR=' + conf],
		['DIR=/tmp/event-notify', 'DIR=' + dir],
		['RECORD=/usr/sbin/record-clip', 'RECORD=' + record],
	].concat(senders), 'event-notify.sh');
	const report = rewrite('sbin/count-report',
		[['URL=localhost', 'URL=' + cam]].concat(senders), 'count-report');

	for (const [name, sh, first] of SHELLS) {
		const run = (script, ...args) => new Promise((resolve) => {
			execFile(sh[0], sh.slice(1).concat([script], args), {
				encoding: 'utf8',
				timeout: 30000,
				env: Object.assign({}, process.env, { PATH: bin + ':' + first + process.env.PATH }),
			}, (err, stdout) => resolve({ status: err ? err.code : 0, stdout }));
		});
		const reset = (confs) => {
			clips.length = 0;
			asked.length = 0;
			clipStatus = 200;
			clipDelay = 0;
			for (const f of [sent, said, dir, path.join(tmp, 'refuse')]) {
				fs.rmSync(f, { recursive: true, force: true });
			}
			for (const n of ['telegram', 'ntfy', 'max']) {
				fs.rmSync(path.join(conf, n + '.conf'), { force: true });
				if (confs[n]) {
					fs.writeFileSync(path.join(conf, n + '.conf'),
						['enabled'].concat(confs[n]).map((k) => {
							const [key, v] = k.split('=');
							return n + '_' + key + '="' + (v || 'true') + '"\n';
						}).join(''));
				}
			}
		};

		group(name + ' — only what the page asks for');
		reset({ telegram: ['people'], ntfy: ['lines'] });
		await run(notify, 'object', 'human');
		let m = messages();
		check('a person reaches the one that asked', m.length === 1 && m[0].startsWith('telegram'), m.join('|'));
		check('as a picture that says so', /\[--caption\]\n\[Person seen\]\n\[--image\]/.test(m[0]), m[0]);
		await run(notify, 'object', 'animal');
		await run(notify, 'enter', 'human', 'yard');
		await run(notify, 'dwell', 'human', 'yard');
		check('what no page offers is sent nowhere', messages().length === 1);
		await run(notify, 'in', 'human', 'side door');
		m = messages();
		check('a crossing names the line and the way',
			m.length === 2 && m[1].startsWith('ntfy') && m[1].includes('[side door: in]'), m[1]);
		reset({ telegram: ['people'] });
		fs.writeFileSync(path.join(conf, 'telegram.conf'), 'telegram_enabled="false"\ntelegram_people="true"\n');
		await run(notify, 'object', 'human');
		check('a sender switched off gets nothing', messages().length === 0);

		group(name + ' — a clip');
		reset({ telegram: ['lines', 'video', 'video_seconds=7'], max: ['lines', 'video', 'video_seconds=7'] });
		await run(notify, 'out', 'vehicle', 'Въезд');
		m = messages();
		check('one capture for both', clips.join() === '/video.mp4?duration=7', clips.join());
		check('each in its own language', m.length === 2 && m[0].includes('[Въезд: vehicle out]') &&
			m[1].includes('[Въезд: выезд]'), m.join('|'));
		check('and the file is gone afterwards',
			!fs.readdirSync(dir).some((f) => f.endsWith('.mp4')), fs.readdirSync(dir).join());
		reset({ telegram: ['lines', 'video'] });
		clipStatus = 503;
		await run(notify, 'in', 'human', 'door');
		m = messages();
		check('a clip refused leaves the words', m.length === 1 && /\[--text\]\ndoor: in\nlab-cam, /.test(m[0]), m[0]);
		check('and the log says why', /HTTP 503/.test(log()), log());

		group(name + ' — a clip there is no memory for');
		reset({ telegram: ['people', 'video'], max: ['people', 'video'] });
		memory(1100, 13000, 9000);
		await run(notify, 'object', 'human');
		m = messages();
		check('is not asked for', clips.length === 0, clips.join());
		check('nor a picture, which takes megabytes to make', m.length === 2 &&
			m.every((x) => x.includes('[--text]')), m.join('|'));
		check('and the log says why', /memory for a clip/.test(log()) && /memory for a picture/.test(log()), log());
		reset({ telegram: ['people'] });
		await run(notify, 'object', 'human');
		m = messages();
		check('also where no clip is asked for', m.length === 1 && m[0].includes('[--text]\nPerson seen'), m.join('|'));
		memory(5000, 12000, 1000);
		reset({ telegram: ['people', 'video'] });
		clipDelay = 6000;
		const short = Date.now();
		const filling = run(notify, 'object', 'human');
		for (let i = 0; i < 100 && !clips.length; i++) await new Promise((r) => setTimeout(r, 20));
		memoryAfter(5000, 12000, 1000);
		memory(1100, 13000, 9000);
		await filling;
		m = messages();
		check('one that runs out is stopped', Date.now() - short < 4000, Date.now() - short);
		check('and a picture goes instead, in the memory it gave back', m.length === 1 && m[0].includes('[--image]') &&
			m[0].includes('[Person seen]'), m.join('|'));
		check('and nothing is left behind', !fs.readdirSync(dir).some((f) => /mp4|short/.test(f)),
			fs.readdirSync(dir).join());
		memory(5000, 12000, 1000);
		clips.length = 0;
		clipDelay = 0;
		await run(notify, 'object', 'human');
		check('the next has its clip again', clips.length === 1, clips.join());

		reset({ telegram: ['people', 'video'] });
		clipDelay = 300;
		clipEnd = () => memory(1100, 13000, 9000);
		await run(notify, 'object', 'human');
		clipEnd = () => {};
		m = messages();
		check('one that filled it at the very end is dropped too', m.length === 1 && !/mp4/.test(m[0]), m.join('|'));

		memory(5000, 12000, 1000);
		reset({ telegram: ['people', 'video', 'video_seconds=30'], max: ['people', 'video', 'video_seconds=5'] });
		clipDelay = 1500;
		clipStart = (url) => (/=30/.test(url) ? memory(1100, 13000, 9000) : 0);
		const two = run(notify, 'object', 'human');
		for (let i = 0; i < 200 && !messages().length; i++) await new Promise((r) => setTimeout(r, 20));
		await two;
		m = messages();
		check('with too little left, both get the words', m.length === 2 && m.every((x) => x.includes('[--text]')), m.join('|'));
		memory(5000, 12000, 1000);
		reset({ telegram: ['people', 'video', 'video_seconds=30'], max: ['people', 'video', 'video_seconds=5'] });
		clipDelay = 200;
		clipStart = (url) => (/=30/.test(url) ? memory(1100, 13000, 9000) : 0);
		const stubbed = fs.readFileSync(path.join(tmp, 'telegram'), 'utf8');
		exe(path.join(tmp, 'telegram'), stubbed + 'cp ' + meminfo + '.roomy ' + meminfo + '\n');
		memory(5000, 12000, 1000);
		fs.copyFileSync(meminfo, meminfo + '.roomy');
		await run(notify, 'object', 'human');
		clipStart = () => {};
		exe(path.join(tmp, 'telegram'), stubbed);
		m = messages();
		check('a shorter one that fits is still sent', m.length === 2 && m[0].includes('[--text]') &&
			/clip-5\.mp4\]/.test(m[1]), m.join('|'));

		// No Shmem to go by: the cache looks full of room and is the clip.
		memory(1000, 11000, 0);
		reset({ telegram: ['people', 'video'] });
		clipDelay = 100;
		clipBody = Buffer.alloc(5 * 1024 * 1024, 1);
		await run(notify, 'object', 'human');
		clipBody = 'CLIP';
		m = messages();
		check('where /tmp is not counted, the clip is', m.length === 1 && m[0].includes('[--image]'), m.join('|'));
		const other = path.join(dir, 'of-another-sender');
		reset({ telegram: ['people', 'video'] });
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(other, Buffer.alloc(5 * 1024 * 1024, 1));
		await run(notify, 'object', 'human');
		fs.unlinkSync(other);
		m = messages();
		check('and so is one another sender holds', clips.length === 0 && m.length === 1 && m[0].includes('[--text]'), m.join('|'));
		memory(8000, 4000, 0, 6000);
		reset({ telegram: ['people', 'video'] });
		await run(notify, 'object', 'human');
		check('and memory no file there can use is not room', clips.length === 0, clips.join());
		memory(8000, 4000, 1000, 6000);
		reset({ telegram: ['people', 'video'] });
		await run(notify, 'object', 'human');
		check('which it is where /tmp is counted', clips.length === 1, clips.join());

		// Killed outright, the recorder has no say in what it leaves.
		const whole = fs.readFileSync(record, 'utf8');
		exe(record, '#!/bin/sh\n[ "$1" = --room ] && exit 0\necho half > "$2"\nkill -9 $$\n');
		memory(5000, 12000, 1000);
		reset({ telegram: ['people', 'video'] });
		await run(notify, 'object', 'human');
		exe(record, whole);
		m = messages();
		check('half a clip is never sent', m.length === 1 && m[0].includes('[--text]'), m.join('|'));
		memory(5000, 12000, 1000);

		reset({ telegram: ['people', 'video'] });
		clipDelay = 0;
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(path.join(dir, 'clip-10.mp4'), 'half of another');
		await run(notify, 'object', 'human');
		check('what a dead worker recorded is not sent', clips.length === 1, clips.join());

		group(name + ' — events during a send');
		reset({ telegram: ['people', 'lines', 'video', 'video_seconds=5'] });
		clipDelay = 700;
		const one = run(notify, 'object', 'human');
		await new Promise((r) => setTimeout(r, 300));
		const t0 = Date.now();
		await Promise.all([
			run(notify, 'in', 'human', 'door'), run(notify, 'in', 'human', 'door'),
			run(notify, 'out', 'human', 'door'),
		]);
		check('they do not wait for it', Date.now() - t0 < 350, Date.now() - t0);
		await one;
		m = messages();
		check('two messages, one capture', m.length === 2 && clips.length === 1, m.join('|'));
		check('the second is text and has them all', m.length === 2 && m[1].includes('[--text]') &&
			/door: in ×2/.test(m[1]) && /door: out/.test(m[1]), m[1]);

		group(name + ' — a sender that died');
		reset({ telegram: ['people'] });
		fs.mkdirSync(path.join(dir, 'lock'), { recursive: true });
		fs.writeFileSync(path.join(dir, 'lock', 'pid'), '4194999\n');
		fs.writeFileSync(path.join(dir, 'queue'), 'object human \n');
		await run(notify, 'object', 'human');
		check('what it left is sent with the next', /Person seen ×2/.test(messages().join()), messages().join('|'));
		reset({ telegram: ['people', 'lines'] });
		fs.mkdirSync(path.join(dir, 'lock'), { recursive: true });
		fs.writeFileSync(path.join(dir, 'lock', 'pid'), '4194999\n');
		fs.writeFileSync(path.join(dir, 'batch'), 'in human door\n');
		await run(notify, 'object', 'human');
		m = messages();
		check('and so is what it was in the middle of', m.length === 1 && /door: in/.test(m[0]) &&
			/Person seen/.test(m[0]), m.join('|'));
		check('and nothing is left of it', !fs.readdirSync(dir).some((f) => /lock|batch/.test(f)),
			fs.readdirSync(dir).join());

		group(name + ' — an event written as the batch is taken');
		reset({ telegram: ['people', 'lines', 'video', 'video_seconds=5'] });
		clipDelay = 700;
		const taken = run(notify, 'object', 'human');
		for (let i = 0; i < 100 && !clips.length; i++) await new Promise((r) => setTimeout(r, 20));
		fs.appendFileSync(path.join(dir, 'batch'), 'out human door\n');
		await taken;
		m = messages();
		check('goes out next, and once', m.length === 2 && !/door/.test(m[0]) && /door: out/.test(m[1]) &&
			!/×/.test(m[1]), m.join('|'));

		reset({ telegram: ['people'] });
		fs.writeFileSync(path.join(tmp, 'refuse'), '');
		const bad = await run(notify, 'object', 'human');
		check('a refusal is an exit status and a line in the log', bad.status === 1 && /telegram:/.test(log()), log());

		group(name + ' — the daily count');
		const hour = (t, a, b, z) => '{"t":' + t + ',"covered":3600,"lines":[{"in":' + a[0] + ',"out":' + a[1] +
			'},{"in":' + b[0] + ',"out":' + b[1] + '}],"zones":[{"entered":' + z[0] + ',"peak":' + z[1] +
			',"mean":0.40,"dwell":[1,0]}]}';
		const now = Math.floor(Date.now() / 1000);
		const answer = (tail) => '{"step":"hour","rules":"1a","dwellEdges":[10],"lines":["door","Въезд"],' +
			'"zones":["yard"],"buckets":[' + hour(1, [2, 1], [0, 4], [3, 2]) + ',' +
			hour(2, [10, 0], [1, 0], [5, 4]) + '],' + tail + '}';
		reset({});
		history = answer('"otherRules":0');
		let r = await run(report, 'telegram');
		m = messages()[0] || '';
		check('sums each line and zone', /door: 12 in, 1 out\nВъезд: 1 in, 4 out\nyard: 8 entered, at most 4 at once/.test(m), m);
		check('names the camera', /lab-cam, last 24 hours/.test(m), m);
		check('and adds nothing it need not', r.status === 0 && !/since|left out/.test(m), m);
		const q = new URLSearchParams(asked[0].split('?')[1]);
		check('asks for 24 whole hours', q.get('step') === 'hour' && +q.get('from') % 3600 === 0 &&
			q.get('to') - q.get('from') === 86399 && +q.get('to') < now, asked[0]);
		reset({});
		history = answer('"otherRules":2,"since":' + (now - 7200));
		await run(report, 'max');
		m = messages()[0] || '';
		check('a restart and other lines are owned up to, in Russian on MAX',
			/за сутки/.test(m) && /вошли 12, вышли 1/.test(m) && /Подсчёт только с \d{4}-/.test(m) &&
			/не вошли\./.test(m) && !/^since/m.test(m), m);
		reset({});
		history = answer('"otherRules":0,"since":' + now);
		await run(report, 'telegram');
		m = messages()[0] || '';
		check('counting begun this hour is not a row of zeros', /No full hour counted yet/.test(m) &&
			/Counted only since/.test(m) && !/door/.test(m), m);
		reset({});
		history = answer('"otherRules":0,"since":' + (now - 864000));
		await run(report, 'ntfy');
		check('a start before the 24 hours is no news', !/since/.test(messages()[0] || 'since'), messages()[0]);
		for (const [what, buckets] of [['no hour', ''], ['hours nobody watched',
			hour(1, [0, 0], [0, 0], [0, 0]).replace('3600', '0')]]) {
			reset({});
			history = answer('"otherRules":0').replace(/"buckets":\[.*\],"other/, '"buckets":[' + buckets + '],"other');
			await run(report, 'telegram');
			m = messages()[0] || '';
			check(what + ' is not a row of zeros either', /Counting did not run/.test(m) && !/door/.test(m), m);
		}
		reset({});
		history = answer('"otherRules":5').replace(/"buckets":\[.*\],"other/, '"buckets":[],"other');
		await run(report, 'telegram');
		m = messages()[0] || '';
		check('hours under other lines alone did run', /left out/.test(m) && !/did not run|door/.test(m), m);
		reset({});
		history = '{"step":"hour","rules":"1","dwellEdges":[10],"lines":["a","b","c"],"only":["","in","out"],"zones":[],' +
			'"buckets":[{"t":1,"covered":3600,"lines":[{"in":1,"out":2},{"in":3,"out":0},{"in":0,"out":4}],"zones":[]}],"otherRules":0}';
		await run(report, 'telegram');
		m = messages()[0] || '';
		check('a direction that is not counted is not a zero', /a: 1 in, 2 out\nb: 3 in\nc: 4 out/.test(m), m);
		reset({});
		history = '{"step":"hour","rules":"","dwellEdges":[],"lines":[],"zones":[],"buckets":[],"otherRules":0}';
		r = await run(report, 'telegram');
		check('counting off sends nothing and says so', r.status === 1 && messages().length === 0 &&
			/counting is off/.test(r.stdout), r.stdout);
		history = '';
		r = await run(report, 'telegram');
		check('nor does a camera that does not answer', r.status === 1 && messages().length === 0, r.stdout);
	}

	group('the hook and the cron line');
	{
		const cgi = fs.readFileSync(path.join(ROOT, 'www/cgi-bin/p/common.cgi'), 'utf8');
		const fn = (n) => {
			const f = cgi.match(new RegExp('^' + n + '\\(\\) \\{[\\s\\S]*?^\\}', 'm'));
			if (!f) throw new Error('common.cgi no longer defines ' + n);
			return f[0];
		};
		const hook = path.join(tmp, 'event.sh');
		const cron = path.join(tmp, 'cron');
		const mark = cgi.match(/^motion_hook_mark=.*$/m)[0];
		const sync = (tail) => execFileSync('sh', ['-c', [mark,
			'event_hook_path=' + hook, 'event_hook_worker=' + notify,
			'hook_say() { echo "$1"; }',
			fn('event_hook_wanted'), fn('event_hook_sync'), fn('count_report_sync'),
			].join('\n').split('/etc/webui').join(conf).split('/etc/crontabs/root').join(cron) + '\n' + tail],
			{ encoding: 'utf8' }).trim();
		const set = (s) => fs.writeFileSync(path.join(conf, 'ntfy.conf'), s);

		set('ntfy_enabled="true"\nntfy_lines="true"\n');
		sync('event_hook_sync');
		check('asked for, it is written and runs the worker',
			fs.readFileSync(hook, 'utf8').includes('exec ' + notify + ' "$@"') &&
			!!(fs.statSync(hook).mode & 0o100), fs.readFileSync(hook, 'utf8'));
		set('ntfy_enabled="true"\nntfy_lines="false"\n');
		sync('event_hook_sync');
		check('not asked for, it is taken away', !fs.existsSync(hook));
		fs.writeFileSync(hook, '#!/bin/sh\necho mine\n');
		set('ntfy_enabled="true"\nntfy_people="true"\n');
		const why = sync('event_hook_sync; echo "$? $event_hook_msg"');
		check('somebody\'s own script is left, and the page says so',
			why === '1 event_taken' && fs.readFileSync(hook, 'utf8').includes('mine'), why);

		fs.writeFileSync(cron, '0 * * * * /usr/sbin/max\n0 9 * * * /usr/sbin/count-report ntfy\n');
		sync('ntfy_enabled=true; ntfy_report=true; ntfy_report_hour=7; count_report_sync ntfy;' +
			'max_enabled=true; max_report=true; max_report_hour=99; count_report_sync max');
		check('one line a sender, at its hour', fs.readFileSync(cron, 'utf8') ===
			'0 * * * * /usr/sbin/max\n0 7 * * * /usr/sbin/count-report ntfy\n0 20 * * * /usr/sbin/count-report max\n',
			fs.readFileSync(cron, 'utf8'));
		sync('ntfy_enabled=false; ntfy_report=true; count_report_sync ntfy');
		check('and none once it is off', !/report ntfy/.test(fs.readFileSync(cron, 'utf8')));
	}

	server.close();
	done();
});
