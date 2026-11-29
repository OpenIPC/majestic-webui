// The OpenWall upload: what it asks curl for, and what it says when curl fails.
//
// openipc.org answers the networks it cannot reach intact with a 301 to a
// mirror, and on those networks the TSPU freezes the flow after the first
// 20-odd kilobytes. Without Expect: 100-continue -- which curl adds on its own
// only for a body over 1 MB -- the body goes out with the headers and the 301
// never makes it back (OpenIPC/firmware#2999). The upload then failed while the
// script said 0, so a camera that had sent nothing for days looked fine.
//
// So the shipped script is run as it is, with the camera's commands stubbed:
// curl records its arguments and exits with whatever status it is told to.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { check, group, done } = require('./assert');

const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'sbin', 'openwall'), 'utf8');

function camera(conf) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openwall-'));
	const bin = path.join(dir, 'bin');
	const etc = path.join(dir, 'webui');
	fs.mkdirSync(bin);
	fs.mkdirSync(etc);
	fs.mkdirSync(path.join(dir, 'net', 'eth0'), { recursive: true });
	fs.writeFileSync(path.join(dir, 'net', 'eth0', 'address'), '00:12:34:56:78:9a\n');
	fs.writeFileSync(path.join(etc, 'openwall.conf'), conf);
	// The script reads its helpers, its settings and the MAC from absolute
	// paths; point them at this checkout and at this camera's own.
	const script = path.join(dir, 'openwall');
	fs.writeFileSync(script, source
		.split('/var/www/cgi-bin/').join(path.join(root, 'www', 'cgi-bin') + '/')
		.split('/etc/webui/').join(etc + '/')
		.split('/sys/class/net/').join(path.join(dir, 'net') + '/'));
	// curl: majestic's settings API answers "on"; the upload records one
	// argument a line and exits with $RC.
	fs.writeFileSync(path.join(bin, 'curl'), '#!/bin/sh\n' +
		'case "$*" in *api/v1/get*) printf "true|200"; exit 0 ;; esac\n' +
		'printf "%s\\n" "$@" > "$CALLS.curl"\n' +
		'exit "${RC:-0}"\n', { mode: 0o755 });
	fs.writeFileSync(path.join(bin, 'wget'), '#!/bin/sh\n' +
		'while [ $# -gt 0 ]; do [ "$1" = -O ] && printf heif > "$2"; shift; done\n', { mode: 0o755 });
	fs.writeFileSync(path.join(bin, 'ipcinfo'), '#!/bin/sh\necho "$@" >> "$CALLS.ipcinfo"\n' +
		'case "$1" in -v) echo hisilicon ;; --chip-name) echo hi3516av300 ;; --streamer) echo /usr/bin/majestic ;; --temp) echo 41.0 ;; esac\n',
	{ mode: 0o755 });
	fs.writeFileSync(path.join(bin, 'fw_printenv'), '#!/bin/sh\necho imx415\n', { mode: 0o755 });
	fs.writeFileSync(path.join(bin, 'ip'), '#!/bin/sh\necho "default via 10.0.0.1 dev eth0"\n', { mode: 0o755 });
	return { dir, bin, script, calls: path.join(dir, 'calls') };
}

function send(cam, rc) {
	const r = spawnSync('sh', [cam.script], {
		env: Object.assign({}, process.env, { PATH: cam.bin + ':' + process.env.PATH, CALLS: cam.calls, RC: String(rc) }),
		encoding: 'utf8',
	});
	const read = (f) => (fs.existsSync(cam.calls + f) ? fs.readFileSync(cam.calls + f, 'utf8').split('\n').filter(Boolean) : null);
	return { status: r.status, curl: read('.curl'), ipcinfo: read('.ipcinfo') };
}

const after = (args, flag) => (args && args.indexOf(flag) >= 0 ? args[args.indexOf(flag) + 1] : undefined);

group('the upload');
const on = camera('openwall_enabled="true"\n');
const sent = send(on, 0);
check('runs curl', Array.isArray(sent.curl), 'status ' + sent.status);
check('posts to openipc.org, and names no mirror',
	after(sent.curl, '--url') === 'https://openipc.org/snapshots' && !/openipc\.ru/.test(source));
check('follows the redirect and keeps it a POST',
	['--location', '--post301', '--post302'].every((f) => sent.curl && sent.curl.includes(f)));
check('asks for 100-continue whatever the size, so the 301 comes back before the body goes',
	sent.curl && sent.curl.some((a, i) => a === '-H' && sent.curl[i + 1] === 'Expect: 100-continue'));
check('waits for it longer than curl\'s 1 s default', Number(after(sent.curl, '--expect100-timeout')) > 1);
check('counts an HTTP error from the wall as a failure', sent.curl && sent.curl.includes('--fail-with-body'));
check('exits 0 when curl did', sent.status === 0);

group('a failed upload');
for (const rc of [6, 28, 56]) {
	check('exits with curl\'s ' + rc, send(camera('openwall_enabled="true"\n'), rc).status === rc);
}

group('a disabled sender');
const off = send(camera('openwall_enabled="false"\n'), 0);
check('exits 1', off.status === 1);
check('uploads nothing', off.curl === null);
check('reads nothing off the camera first', off.ipcinfo === null);

done();
