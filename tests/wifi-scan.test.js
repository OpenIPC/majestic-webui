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
const { spawn, spawnSync } = require('child_process');
const { check, group, done } = require('./assert');

const CGI = path.join(__dirname, '..', 'www', 'cgi-bin', 'j', 'network.cgi');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'wifi-scan-'));
const at = (...p) => path.join(T, ...p);

function stub(name, body) {
	fs.writeFileSync(at('bin', name), '#!/bin/sh\n' + body + '\n');
	fs.chmodSync(at('bin', name), 0o755);
}

for (const d of ['bin', 'net/wlan0', 'tmp', 'run', 'proc']) fs.mkdirSync(at(d), { recursive: true });
// $T/proc/<pid> is a wpa_supplicant that runs, $T/sock says the one on wlan0 can
// be reached, $T/starts counts the ones the scan started.
function running(pid, dev) {
	fs.mkdirSync(at('proc', pid), { recursive: true });
	fs.writeFileSync(at('proc', pid, 'comm'), 'wpa_supplicant\n');
	fs.writeFileSync(at('proc', pid, 'cmdline'), ['wpa_supplicant', '-B', '-i', dev, '-c', '/tmp/x.conf', ''].join('\0'));
}
stub('ip', 'exit 0');
// Without CONFIG_FILE_LOCKING every flock fails, held or not.
const flock = spawnSync('sh', ['-c', 'command -v flock'], { encoding: 'utf8' }).stdout.trim();
stub('flock', `[ -e ${T}/nolocks ] && { echo 'flock: Function not implemented' >&2; exit 1; }\nexec ${flock} "$@"`);
stub('wpa_supplicant', `[ -e ${T}/broken ] && exit 1
while [ $# -gt 0 ]; do [ "$1" = -P ] && pid=$2; shift; done
echo x >> ${T}/starts
( trap 'rm -rf ${T}/proc/7 ${T}/sock; exit' TERM; while :; do sleep 0.05; done ) >/dev/null 2>&1 &
echo $! > "$pid"; mkdir -p ${T}/proc/7; echo wpa_supplicant > ${T}/proc/7/comm
printf 'wpa_supplicant\\0-B\\0-i\\0wlan0\\0' > ${T}/proc/7/cmdline; : > ${T}/sock`);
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
	.replaceAll('/var/run/wlan0.lock', at('run', 'wlan0.lock'))
	.replaceAll('/proc/[', at('proc') + '/[')
	.replace('sleep 4', 'sleep 0.5').replaceAll('sleep 1', 'sleep 0.2');
fs.writeFileSync(at('scan.cgi'), script);

function reset(...flags) {
	for (const f of ['sock', 'starts', 'broken', 'busy', 'quiet', 'iwlist', 'nolocks']) fs.rmSync(at(f), { force: true });
	for (const pid of fs.readdirSync(at('proc'))) fs.rmSync(at('proc', pid), { recursive: true });
	for (const f of flags) f === 'running' ? running('100', 'wlan0') : fs.writeFileSync(at(f), '');
}

function scan(killAfter, signal) {
	return new Promise(resolve => {
		const p = spawn('sh', [at('scan.cgi')], { env: { ...process.env, PATH: at('bin') + ':' + process.env.PATH } });
		let out = '';
		p.stdout.on('data', d => { out += d; });
		if (killAfter) setTimeout(() => p.kill(signal || 'SIGTERM'), killAfter);
		p.on('close', () => {
			let json = null;
			try { json = JSON.parse(out.slice(out.indexOf('\n\n') + 2)); } catch (e) { /* stays null */ }
			resolve(json);
		});
	});
}

const names = j => j && j.networks.map(n => n.ssid).sort().join();
const starts = () => fs.existsSync(at('starts')) ? fs.readFileSync(at('starts'), 'utf8').trim().split('\n').length : 0;
const left = () => fs.readdirSync(at('tmp')).concat(fs.readdirSync(at('proc'))).join();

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

	group('the lock is held by something else');
	reset();
	const holder = spawn(flock, ['-n', at('run', 'wlan0.lock'), 'sleep', '1'], { stdio: 'ignore' });
	const freed = new Promise(resolve => holder.on('close', resolve));
	await new Promise(resolve => setTimeout(resolve, 200));
	const waiting = scan();
	await new Promise(resolve => setTimeout(resolve, 400));
	check('the scan waits for it', starts() === 0, String(starts()));
	await freed;
	j = await waiting;
	check('and then lists the networks', names(j) === 'Cafe,Home', JSON.stringify(j));
	const held = spawn(flock, ['-n', at('run', 'wlan0.lock'), 'sleep', '8'], { stdio: 'ignore' });
	await new Promise(resolve => setTimeout(resolve, 200));
	j = await scan();
	check('held for good: says it is busy', j && /busy/.test(j.error) && starts() === 1, JSON.stringify(j) + starts());
	await new Promise(resolve => held.on('close', resolve));

	group('a kernel without file locking');
	reset('nolocks');
	j = await scan();
	check('the networks are listed', names(j) === 'Cafe,Home' && j.error === '', JSON.stringify(j));
	check('nothing is left behind', left() === '', left());

	group('no network saved, the setup access point on wlan1');
	reset();
	running('200', 'wlan1');
	j = await scan();
	check('the networks are listed', names(j) === 'Cafe,Home' && j.error === '', JSON.stringify(j));
	check('with one started for it, and the access point left alone', starts() === 1 && left() === '200', starts() + ' ' + left());

	group('a scan that is interrupted');
	reset();
	await scan(450);
	check('it had started one', starts() === 1, String(starts()));
	check('and stopped it', left() === '', left());

	group('the browser goes away: the script ends with no trap run');
	reset();
	scan(450, 'SIGKILL');
	await new Promise(resolve => setTimeout(resolve, 440));
	check('it had started one', starts() === 1, String(starts()));
	for (let i = 0; i < 50 && left() !== ''; i++) await new Promise(resolve => setTimeout(resolve, 100));
	check('it is stopped all the same', left() === '', left());

	group('a network saved: the running wpa_supplicant is used and kept');
	reset('running', 'sock');
	j = await scan();
	check('the networks are listed', names(j) === 'Cafe,Home', JSON.stringify(j));
	check('none was started, and the running one stays', starts() === 0 && left() === '100', starts() + ' ' + left());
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
