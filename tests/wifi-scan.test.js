// What the network page's Wi-Fi scan answers, and what it leaves behind.
//
// j/network.cgi scans through wpa_supplicant's control socket. On a camera
// with no network saved no wpa_supplicant runs, and one set up by an older
// setnetwork runs without a socket: both came back as an empty list, which
// reads as "no networks here" and not as a scan that never happened (#839).
// Reaching either needs a wireless adapter in the right state, so the shipped
// script is run here with the Wi-Fi tools replaced by stand-ins.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { check, group, done } = require('./assert');

const CGI = path.join(__dirname, '..', 'www', 'cgi-bin', 'j', 'network.cgi');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'wifi-scan-'));
const at = (...p) => path.join(T, ...p);

function stub(name, body) {
	fs.writeFileSync(at('bin', name), '#!/bin/sh\n' + body + '\n');
	fs.chmodSync(at('bin', name), 0o755);
}

for (const d of ['bin', 'net/wlan0', 'tmp']) fs.mkdirSync(at(d), { recursive: true });
// $T/running holds the pid of the wpa_supplicant there is, $T/sock says it
// can be reached, $T/starts counts the ones the scan started.
stub('ip', 'exit 0');
stub('pidof', `[ -s ${T}/running ] && cat ${T}/running`);
stub('wpa_supplicant', `[ -e ${T}/broken ] && exit 1
while [ $# -gt 0 ]; do [ "$1" = -P ] && pid=$2; shift; done
echo x >> ${T}/starts
( trap 'rm -f ${T}/running ${T}/sock; exit' TERM; while :; do sleep 0.05; done ) >/dev/null 2>&1 &
echo $! > "$pid"; echo $! > ${T}/running; : > ${T}/sock`);
stub('wpa_cli', `[ -e ${T}/sock ] || exit 255
case "$3" in
	ping) echo PONG ;;
	scan) [ -e ${T}/busy ] && echo FAIL-BUSY || echo OK ;;
	scan_results) echo 'bssid / frequency / signal level / flags / ssid'
		[ -e ${T}/quiet ] || printf '02:00:00:00:00:01\\t2412\\t-40\\t[WPA2-PSK-CCMP][ESS]\\tHome\\n02:00:00:00:00:02\\t2437\\t-70\\t[ESS]\\tCafe\\n' ;;
esac`);
stub('iwlist', `[ -e ${T}/iwlist ] || exit 255; exit 0`);

const script = fs.readFileSync(CGI, 'utf8')
	.replaceAll('/tmp/', at('tmp') + '/') // first: T is under /tmp itself
	.replaceAll('/sys/class/net', at('net'))
	.replace('sleep 4', 'sleep 0.5').replaceAll('sleep 1', 'sleep 0.2');
fs.writeFileSync(at('scan.cgi'), script);

function reset(...flags) {
	for (const f of ['running', 'sock', 'starts', 'broken', 'busy', 'quiet', 'iwlist']) fs.rmSync(at(f), { force: true });
	for (const f of flags) fs.writeFileSync(at(f), f === 'running' ? '999999\n' : '');
}

function scan(killAfter) {
	return new Promise(resolve => {
		const p = spawn('sh', [at('scan.cgi')], { env: { ...process.env, PATH: at('bin') + ':' + process.env.PATH } });
		let out = '';
		p.stdout.on('data', d => { out += d; });
		if (killAfter) setTimeout(() => p.kill('SIGTERM'), killAfter);
		p.on('close', () => {
			let json = null;
			try { json = JSON.parse(out.slice(out.indexOf('\n\n') + 2)); } catch (e) { /* stays null */ }
			resolve(json);
		});
	});
}

const names = j => j && j.networks.map(n => n.ssid).sort().join();
const starts = () => fs.existsSync(at('starts')) ? fs.readFileSync(at('starts'), 'utf8').trim().split('\n').length : 0;
const left = () => fs.readdirSync(at('tmp')).filter(f => f !== 'wifiscan.lock').concat(fs.existsSync(at('running')) ? ['running'] : []).join();

(async () => {
	group('no network saved: a wpa_supplicant for the scan alone');
	reset();
	let j = await scan();
	check('the networks are listed', names(j) === 'Cafe,Home', JSON.stringify(j));
	check('with no error', j && j.error === '', JSON.stringify(j));
	check('nothing is left behind', left() === '', left());

	group('two scans at once');
	reset();
	const both = await Promise.all([scan(), scan()]);
	check('both list the networks', both.every(r => names(r) === 'Cafe,Home'), JSON.stringify(both));
	check('nothing is left behind', left() === '', left());

	group('a scan that is interrupted');
	reset();
	await scan(450);
	check('it had started one', starts() === 1, String(starts()));
	check('and stopped it', left() === '', left());

	group('a network saved: the running wpa_supplicant is used and kept');
	reset('running', 'sock');
	j = await scan();
	check('the networks are listed', names(j) === 'Cafe,Home', JSON.stringify(j));
	check('none was started, and the running one stays', starts() === 0 && left() === 'running', starts() + ' ' + left());
	reset('running', 'sock', 'busy');
	j = await scan();
	check('a scan already under way is not a failure', names(j) === 'Cafe,Home', JSON.stringify(j));

	group('a scan that never happened is not an empty list');
	reset('running');
	j = await scan();
	check('running without a control socket: says what to do', j && /save the Wi-Fi settings/.test(j.error), JSON.stringify(j));
	reset('broken');
	j = await scan();
	check('wpa_supplicant does not start: says it failed', j && /failed/.test(j.error), JSON.stringify(j));
	reset('running', 'sock', 'quiet');
	j = await scan();
	check('no networks in range is not an error', j && j.error === '' && j.networks.length === 0, JSON.stringify(j));
	reset('running', 'iwlist');
	j = await scan();
	check('nor is it when iwlist did the scan', j && j.error === '' && j.networks.length === 0, JSON.stringify(j));

	reset();
	fs.rmSync(T, { recursive: true, force: true });
	done();
})();
