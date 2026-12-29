// What j/ptz.cgi hands gpio-motors for a press (ptz_control=gpio).
//
// The CGI has answered 200 before it does the arithmetic, and the pad never
// reads the body: a press that stops on an error, or that runs past the pad's
// own timeout, looks like any other press.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { check, done } = require('./assert.js');

function eq(name, got, want) { check(name, got === want, 'got ' + got); }

const cgi = path.resolve(__dirname, '../www/cgi-bin/j/ptz.cgi');
const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'ptz-gpio-'));

function stub(name, body) {
	fs.writeFileSync(path.join(bin, name), '#!/bin/sh\n' + body, { mode: 0o755 });
}
stub('fw_printenv', `case "$2" in
	ptz_control) echo gpio ;;
	ptz_gpio) echo '1 2 3 4 5 6 7 8' ;;
	ptz_caps) [ -n "$CAPS" ] && echo "$CAPS" ;;
	ptz_step) [ -n "$STEP" ] && echo "$STEP" ;;
	ptz_step_delay) [ -n "$DELAY" ] && echo "$DELAY" ;;
esac
`);
stub('gpio-motors', 'echo "ran $*"\n');

let caps = '';
let reply = '';
function press(query, step, delay, script) {
	let out;
	try {
		out = execFileSync('/bin/sh', [script || cgi], {
			env: {
				...process.env, PATH: bin + ':' + process.env.PATH,
				REQUEST_METHOD: 'POST', QUERY_STRING: query,
				STEP: step || '', DELAY: delay || '', CAPS: caps,
			},
			encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
		});
	} catch (err) {
		out = err.stdout || '';
	}
	reply = out;
	const m = /^ran (.*)$/m.exec(out);
	return m ? m[1] : 'did not run';
}

eq('unset: five steps at 10 ms', press('h=-5&v=5'), '-5 5 10');
eq('step and delay are used', press('h=-5&v=5', '8', '1'), '-40 40 1');
eq('invalid values are ignored', press('h=-5&v=5', 'x;reboot', '0'), '-5 5 10');
eq('so are out-of-range ones', press('h=-5&v=5', '099', '100'), '-5 5 10');
eq('a valid second line is not a valid value',
	press('h=-5&v=5', 'x\n8', 'x\n1'), '-5 5 10');

eq('a leading zero is decimal', press('h=08&v=-09', '8', '1'), '64 -72 1');
eq('and so without ptz_step', press('h=-09&v=00'), '-9 0 10');

eq('a long move is cut to 5 s', press('h=5&v=0', '99', '10'), '31 0 10');
eq('both axes share it, signs kept', press('h=99&v=-99', '99', '1'), '156 -156 1');
eq('the slowest delay still moves', press('h=-5&v=0', '99', '99'), '-6 0 99');
eq('a delay the 10 ms tick rounds up', press('h=99&v=0', '99', '3'), '62 0 3');

// The centre button on a board that ships /usr/sbin/ptz-home. The path is
// absolute, so this runs a copy of the CGI that looks for the stub instead.
const home = path.join(bin, 'ptz-home');
const log = path.join(bin, 'home.log');
const copy = path.join(bin, 'j', 'ptz.cgi');
const source = fs.readFileSync(cgi, 'utf8');
check('the CGI names /usr/sbin/ptz-home', source.includes('/usr/sbin/ptz-home'));
fs.mkdirSync(path.dirname(copy));
fs.symlinkSync(path.resolve(path.dirname(cgi), '../p'), path.join(bin, 'p'));
fs.writeFileSync(copy, source.split('/usr/sbin/ptz-home').join(home));

function centre(query) {
	fs.rmSync(log, { force: true });
	const moved = press(query, '', '', copy);
	return fs.existsSync(log) ? 'home, ' + moved : moved;
}

eq('no ptz-home: the centre moves nothing', centre('h=0&v=0'), '0 0 10');
stub('ptz-home', `echo called >> '${log}'\necho out\necho err >&2\n`);
eq('ptz-home runs in place of a move', centre('h=0&v=0'), 'home, did not run');
check('its output stays out of the reply', !/^out$/m.test(reply), reply);
eq('an arrow does not run it', centre('h=5&v=0'), '5 0 10');
caps = 'pan';
eq('nor does an axis the head lacks', centre('h=0&v=5'), '0 0 10');
eq('one axis still centres', centre('h=0&v=0'), 'home, did not run');
caps = '';
fs.chmodSync(home, 0o644);
eq('a file that is not executable is ignored', centre('h=0&v=0'), '0 0 10');

fs.rmSync(bin, { recursive: true, force: true });
done();
