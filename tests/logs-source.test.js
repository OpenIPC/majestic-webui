// The Logs page moving between the live stream and a saved file, and the
// buffer-size form beside it. Each of these fails silently: a log shown twice
// still reads as a log, and a size that saves while switching the saved log off
// is noticed only when the missing file is needed.
//
// logs.js runs as it ships against a stub page and a socket that opens with the
// whole backlog, which is what /ws/logs does on every connection.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { check, group, done } = require('./assert');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

function page() {
	const node = () => ({
		value: '', children: [], hidden: false, on: {}, text: '', scrollTop: 0, clientHeight: 1,
		get scrollHeight() { return this.children.length; },
		set textContent(v) { this.children = []; this.text = v; },
		get textContent() { return this.text; },
		appendChild(c) { this.children.push(...(c.frag ? c.children : [c])); },
		removeChild() { this.children.shift(); },
		get firstChild() { return this.children[0]; },
		get childElementCount() { return this.children.length; },
		addEventListener(e, f) { this.on[e] = f; },
	});
	const els = {};
	const $ = (s) => els[s] || (els[s] = node());
	const p = { backlog: [], sockets: [], reads: 0, answer: () => ({ ok: true, text: async () => 'saved\n' }) };
	$('#log-source').value = 'all';
	class WS {
		constructor() { p.sockets.push(this); }
		close() {}
		open() {
			if (this.onopen) this.onopen();
			if (this.onmessage) this.onmessage({ data: Buffer.from(p.backlog.map((l) => l + '\n').join('')) });
		}
	}
	const fetch = async (u) => {
		if (u.includes('logmeta')) throw new Error('no meta');
		p.reads++;
		return p.answer();
	};
	new Function('$', 'document', 'location', 'WebSocket', 'apiFetch', 'mjTimeOpts', 'parseTzOffsetMs', read('www/a/logs.js'))(
		$, { createElement: node, createDocumentFragment: () => Object.assign(node(), { frag: true }) },
		{ protocol: 'http:', host: 'cam' }, WS, fetch, () => ({}), () => null);
	p.$ = $;
	p.shown = () => $('#log').children.map((c) => c.text).join('|');
	p.pick = async (v) => { $('#log-source').value = v; $('#log-source').on.change(); await p.settle(); };
	p.click = async (id) => { $(id).on.click(); await p.settle(); };
	p.settle = () => new Promise((r) => setTimeout(r, 0));
	p.last = () => p.sockets[p.sockets.length - 1];
	return p;
}

(async () => {
	group('coming back from a saved file shows the live log once');
	{
		const p = page();
		p.backlog = ['one', 'two'];
		p.last().open();
		await p.pick('file:messages');
		check('the file replaces the stream', p.shown() === 'saved', p.shown());
		p.backlog.push('three');
		p.$('#log').scrollTop = -50; // scrolled up in the file
		await p.pick('all');
		check('until the camera answers, the lines already here stay', p.shown() === 'one|two', p.shown());
		check('...followed from the end', p.$('#log').scrollTop === 2, p.$('#log').scrollTop);
		p.last().open();
		check('then each line once, with the one logged meanwhile', p.shown() === 'one|two|three', p.shown());
	}

	group('a stream that closed is not doubled by changing the source');
	{
		const p = page();
		p.backlog = ['one', 'two'];
		p.last().open();
		p.last().onclose();
		await p.pick('kernel');
		await p.pick('all');
		check('one new connection, not one per change', p.sockets.length === 2, p.sockets.length);
		p.last().open();
		check('each line once', p.shown() === 'one|two', p.shown());
	}

	group('Reload reads the file again');
	{
		const p = page();
		check('it is not offered on the live log', p.$('#log-reload').hidden === true);
		p.answer = () => ({ ok: false, status: 500 });
		await p.pick('file:messages');
		check('it is offered on a file', p.$('#log-reload').hidden === false);
		check('a failed read says so', /answered 500/.test(p.shown()), p.shown());
		p.answer = () => ({ ok: true, text: async () => 'saved\n' });
		await p.click('#log-reload');
		check('Reload recovers from it', p.shown() === 'saved', p.shown());
		await p.click('#log-clear');
		check('Clear empties the view', p.shown() === '', p.shown());
		await p.click('#log-reload');
		check('Reload brings the file back', p.shown() === 'saved' && p.reads === 3, p.shown() + ' ' + p.reads);
	}

	group('setting the buffer size keeps every other setting');
	{
		const src = read('www/cgi-bin/logs.cgi');
		const at = src.indexOf('syslog_set_size() {');
		check('syslog_set_size() is in logs.cgi (otherwise this tests nothing)', at >= 0);
		const fn = src.slice(at, src.indexOf('\n}\n', at) + 3);
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'syslogd-'));
		const f = path.join(dir, 'syslogd');
		const set = (n) => spawnSync('busybox', ['sh', '-c', fn + 'syslog_set_size "$1" "$2"', 'sh', f, n]).status;
		check('it writes a file that is not there yet', set('64') === 0 && fs.readFileSync(f, 'utf8') === 'SYSLOG_SIZE=64\n');
		fs.writeFileSync(f, '#SYSLOG_SIZE=64\nSYSLOG_SIZE=64\nSYSLOG_REMOTE=10.0.0.1:514\nSYSLOG_FILE=/var/log/messages');
		check('it succeeds on one that is', set('128') === 0);
		const now = fs.readFileSync(f, 'utf8');
		check('the file and collector settings survive, the size is replaced once',
			now === '#SYSLOG_SIZE=64\nSYSLOG_REMOTE=10.0.0.1:514\nSYSLOG_FILE=/var/log/messages\nSYSLOG_SIZE=128\n', JSON.stringify(now));
		check('nothing is left beside it', fs.readdirSync(dir).join() === 'syslogd');
		fs.rmSync(dir, { recursive: true });
	}

	done();
})();
