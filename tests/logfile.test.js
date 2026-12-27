// What j/logfile.cgi serves, and everything it refuses.
//
// The refusals are checked end to end: every one happens before any file is
// opened, so they run the same on a machine that keeps no /var/log at all.
// The accepting side needs a file to read, and /var/log belongs to the
// machine, so the decision itself is checked the way cgi-guards.test.js
// checks setnetwork's is_ipv4: the two functions that are the whole decision
// are taken from the script as it ships and run against a table. Where this
// machine does keep a syslog in /var/log, the served tail is also compared
// byte for byte with what tail answers for the same file.
//
// The scripts that ship are run under busybox `sh`, the shell they run under
// on a camera.
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { check, group, done } = require('./assert');

const ROOT = path.join(__dirname, '..');
const FILE = path.join(ROOT, 'www/cgi-bin/j/logfile.cgi');
const SH = ['busybox', 'sh'];

function run(env) {
	const r = spawnSync(SH[0], [SH[1], FILE], {
		env: { PATH: process.env.PATH, ...env },
		encoding: 'utf8',
	});
	return { status: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

function shellFn(src, name) {
	const start = src.indexOf(name + '() {');
	check(name + '() is in logfile.cgi (otherwise this tests nothing)', start >= 0);
	return src.slice(start, src.indexOf('\n}\n', start) + 3);
}

function sh1(script, arg) {
	return spawnSync(SH[0], [SH[1], '-c', script, 'sh', arg], { encoding: 'utf8' }).stdout;
}

const src = fs.readFileSync(FILE, 'utf8');

group('the whitelist is the whole decision about which file is read');
{
	const fn = shellFn(src, 'log_path');
	const of = (v) => sh1(fn + 'log_path "$1"', v);
	for (const n of ['messages', 'messages.1', 'messages.2', 'messages.3', 'messages.4'])
		check(n + ' maps to /var/log/' + n, of(n) === '/var/log/' + n + '\n', JSON.stringify(of(n)));
	for (const v of ['', '/var/log/messages', '../../etc/shadow', 'MESSAGES', 'messages.5',
			'messages.0', 'messages.10', 'wtmp', 'messages ', ' messages', 'messages\n',
			'messages;id', 'messages$(id)', 'messages\r\nX-Injected: 1', '*', '..', '.'])
		check(JSON.stringify(v) + ' maps to nothing', of(v) === '', JSON.stringify(of(v)));
}

group('the line count folds into 1..10000, 2000 when unusable');
{
	const fn = shellFn(src, 'clamp_lines');
	const cl = (v) => sh1(fn + 'clamp_lines "$1"', v).trim();
	for (const [given, want] of [
			['', '2000'], ['garbage', '2000'], [' 2000', '2000'], ['2000 ', '2000'], ['-1', '2000'],
			['+1', '2000'], ['1x', '2000'], ['200\n0', '2000'],
			['0', '1'], ['0000', '1'], ['0000000000000000000000', '1'], ['1', '1'],
			['2000', '2000'], ['0099', '99'], ['0000000000000000000009', '9'],
			// A zero-padded count is stripped and then capped by shape: what is
			// left of a padded monster must never reach test as a long string,
			// which answers "out of range" and lets the count through unclamped.
			['00099', '99'], ['099999', '10000'],
			['00000000000000000000099999', '10000'],
			['00000000000000000000099999999999999999999999', '10000'],
			['9999', '9999'], ['10000', '10000'], ['10001', '10000'], ['99999', '10000'],
			['123456', '10000'], ['99999999999999999999999', '10000']])
		check(JSON.stringify(given) + ' -> ' + want, cl(given) === want, JSON.stringify(cl(given)));
}

group('the endpoint refuses before it opens anything');
{
	let r = run({ REQUEST_METHOD: 'POST', GET_file: 'messages' });
	check('a POST is answered 405', /^HTTP\/1\.1 405\b/.test(r.out), r.out);
	check('...naming GET as the method to use', /^Allow: GET$/m.test(r.out), r.out);
	r = run({ REQUEST_METHOD: 'PUT', GET_file: 'messages' });
	check('a PUT is a 405 too', /^HTTP\/1\.1 405\b/.test(r.out), r.out);
	r = run({});
	check('no method at all is a 405 too', /^HTTP\/1\.1 405\b/.test(r.out), r.out);

	// Request data reaches no header and no path: a name off the whitelist is
	// one fixed 400, whatever the query tried to spell.
	for (const v of ['', '/var/log/messages', '../../etc/passwd', 'messages.5',
			'messages\nHTTP/1.1 200 OK', '*']) {
		r = run({ REQUEST_METHOD: 'GET', GET_file: v });
		check(JSON.stringify(v) + ' is answered 400', /^HTTP\/1\.1 400\b/.test(r.out), r.out);
		check('...and never a second status line', (r.out.match(/^HTTP\//gm) || []).length === 1, r.out);
	}
}

group('a whitelisted name serves the tail of the file this machine keeps there');
{
	for (const n of ['messages', 'messages.1', 'messages.4']) {
		const there = spawnSync(SH[0], [SH[1], '-c', '[ -r "$1" ]', 'sh', '/var/log/' + n]).status === 0;
		const r = run({ REQUEST_METHOD: 'GET', GET_file: n, GET_lines: '7' });
		if (!there) {
			check('/var/log/' + n + ' is not here, so a 404', /^HTTP\/1\.1 404\b/.test(r.out), r.out);
			continue;
		}
		check('/var/log/' + n + ' is served 200', /^HTTP\/1\.1 200\b/.test(r.out), r.out);
		check('...as uncached plain text',
			/^Content-Type: text\/plain; charset=UTF-8$/m.test(r.out) && /^Cache-Control: no-store$/m.test(r.out), r.out);
		const body = r.out.slice(r.out.indexOf('\n\n') + 2);
		const want = spawnSync(SH[0], [SH[1], '-c', 'tail -n 7 "$1"', 'sh', '/var/log/' + n], { encoding: 'utf8' }).stdout;
		check('...byte for byte the last 7 lines tail gives', body === want,
			JSON.stringify(body.slice(0, 80)) + ' vs ' + JSON.stringify(want.slice(0, 80)));
	}
}

done();
