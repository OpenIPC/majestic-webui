// Whether System / Network says a saved setting is waiting for a restart.
//
// net_pending in network.cgi holds the file an interface boots from against
// what the kernel is doing, and its answer raises the restart banner across
// the top of every page. Wrong in one direction, a change sits unapplied with
// nothing saying so; wrong in the other, the banner asks for a restart that
// cannot clear it, and asks again after every one. That second fault shipped:
// a camera on Wi-Fi with the cable out has eth0 up, dark and empty -- the
// firmware reads eth0's file only once a cable arrives -- and the page read
// "no address" as "not what the file says" (#720). Reaching it needs a
// wireless adapter, a saved network and an unplugged cable, so it is checked
// here: the shipped function is lifted out of the page and run under sh with
// each reading set by hand.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { check, group, done } = require('./assert');

const PAGE = path.join(__dirname, '..', 'www', 'cgi-bin', 'network.cgi');

// wpa_passphrase as the page calls it: the PSK is a stand-in that changes
// with the password, which is all net_pending compares.
const BIN = fs.mkdtempSync(path.join(os.tmpdir(), 'net-pending-'));
fs.writeFileSync(path.join(BIN, 'wpa_passphrase'),
	'#!/bin/sh\n[ "$2" = secret ] && p=abc123 || p=fff000\nprintf \'network={\\n\\tssid="%s"\\n\\tpsk=%s\\n}\\n\' "$1" "$p"\n');
fs.chmodSync(path.join(BIN, 'wpa_passphrase'), 0o755);

function lift(src, name) {
	const lines = src.split('\n');
	const start = lines.indexOf(name + '() {');
	if (start < 0) return null;
	const end = lines.indexOf('}', start);
	return end < 0 ? null : lines.slice(start, end + 1).join('\n');
}

const fn = lift(fs.readFileSync(PAGE, 'utf8'), 'net_pending');
check('net_pending is found in network.cgi', fn !== null);

// Every reading net_read leaves behind, as an interface that is up, on DHCP,
// and doing what its file says.
const BASE = {
	booted: 1, cable: 1,
	cfg_mode: 'dhcp', now_mode: 'dhcp', now_carrier: '1',
	cfg_address: '', now_address: '192.0.2.20',
	cfg_netmask: '', now_netmask: '255.255.255.0',
	cfg_gateway: '', now_gateway: '192.0.2.1',
	cfg_nameserver: '', now_nameserver: '192.0.2.1',
	network_wlan_ssid: '', network_wlan_password: '', now_ssid: '', now_psk: '',
};

function pending(iface, over) {
	const v = Object.assign({}, BASE, over);
	const env = { PATH: BIN + ':' + process.env.PATH };
	for (const k of Object.keys(v)) env[k] = String(v[k]);
	const script = `iface_is_booted() { [ -n "$booted" ]; }\nwaits_for_cable() { [ "$1" = eth0 ] && [ -n "$cable" ]; }\n${fn}\nnet_pending "$1" && echo yes || echo no`;
	const r = spawnSync('sh', ['-c', script, 'sh', iface], { env, encoding: 'utf8' });
	return r.stdout.trim();
}

if (fn) {
	group('a link with nothing on it has nothing to hold the file against');
	const dark = { now_mode: '', now_address: '', now_netmask: '', now_gateway: '', now_nameserver: '', now_carrier: '0' };
	check('eth0 on DHCP, cable out, Wi-Fi carrying the camera: no banner', pending('eth0', dark) === 'no');
	check('eth0 with a fixed address in its file, cable out and empty: no banner',
		pending('eth0', Object.assign({}, dark, { cfg_mode: 'static', cfg_address: '192.0.2.30' })) === 'no');

	group('but only a link known to be dark');
	check('cable in and no lease: the file is not in effect, and that is a banner',
		pending('eth0', Object.assign({}, dark, { now_carrier: '1' })) === 'yes');
	check('carrier unreadable (interface down) is not "no cable": still judged',
		pending('eth0', Object.assign({}, dark, { now_carrier: '' })) === 'yes');
	check('a fixed address held on a dark link is still compared with the file',
		pending('eth0', { cfg_mode: 'static', cfg_address: '192.0.2.31', cfg_netmask: '255.255.255.0',
			cfg_gateway: '192.0.2.1', cfg_nameserver: '192.0.2.1', now_mode: 'static', now_carrier: '0' }) === 'yes');

	check('eth0 dark and empty where the boot script read it at boot: still judged',
		pending('eth0', Object.assign({}, dark, { cable: '' })) === 'yes');
	check('wlan0 dark and empty is still judged: its file was read at boot',
		pending('wlan0', dark) === 'yes');
	check('wlan0 dark, empty, with no supplicant file to read credentials from: still judged',
		pending('wlan0', Object.assign({}, dark, { network_wlan_ssid: 'home', now_ssid: '', now_psk: '' })) === 'yes');

	group('what it judged before is unchanged');
	check('DHCP in the file and in the kernel: no banner', pending('eth0', {}) === 'no');
	check('file says static, kernel holds a lease: banner',
		pending('eth0', { cfg_mode: 'static', cfg_address: '192.0.2.30' }) === 'yes');
	check('an interface the boot script does not read is never pending',
		pending('eth0', Object.assign({}, dark, { booted: '', now_carrier: '1' })) === 'no');
	check('no file at all is never pending', pending('eth0', { cfg_mode: '' }) === 'no');

	group('wireless credentials are judged even on a dark link');
	// A wrong password leaves wlan0 dark, and the right one takes effect on
	// the restart -- so the dark-link exemption must not swallow this check.
	// As the boot script leaves it: udhcpc is running whether or not the
	// access point lets it in, so the mode reads DHCP with nothing leased.
	const wifi = Object.assign({}, dark, { now_mode: 'dhcp', network_wlan_ssid: 'home', network_wlan_password: 'secret', now_ssid: 'home', now_psk: 'abc123' });
	check('the saved network is the one in use: no banner', pending('wlan0', wifi) === 'no');
	check('a new network name saved while wlan0 has no access point: banner',
		pending('wlan0', Object.assign({}, wifi, { network_wlan_ssid: 'other' })) === 'yes');
	check('a new password saved while wlan0 has no access point: banner',
		pending('wlan0', Object.assign({}, wifi, { network_wlan_password: 'changed' })) === 'yes');
}

group('net_read parses interfaces, routes, and wpa_supplicant without extra forks');
{
	const nr = lift(fs.readFileSync(PAGE, 'utf8'), 'net_read');
	check('net_read is found in network.cgi', nr !== null);
	if (nr) {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'net-read-'));
		const ifFile = path.join(tmp, 'wlan0');
		const wpaFile = path.join(tmp, 'wpa_supplicant.conf');
		const resolvFile = path.join(tmp, 'resolv.conf');
		fs.writeFileSync(ifFile,
			'auto wlan0\niface wlan0 inet static\n\taddress 10.0.0.5\n\tnetmask 255.255.255.0\n\tgateway 10.0.0.1\n\tpre-up echo nameserver 1.1.1.1 > /tmp/resolv.conf');
		fs.writeFileSync(wpaFile, 'network={\n\tssid="My Wi-Fi"\n\tpsk=0123456789abcdef\n}');
		fs.writeFileSync(resolvFile, '# comment\nnameserver 9.9.9.9\nnameserver 8.8.8.8');
		const patched = nr
			.replaceAll('/etc/network/interfaces.d/$1', ifFile)
			.replaceAll('/tmp/wpa_supplicant.conf', wpaFile)
			.replaceAll('/etc/resolv.conf', resolvFile)
			.replaceAll('/var/run/udhcpc.$1.pid', path.join(tmp, 'udhcpc.pid'));
		const script = `netapply_pending() { return 1; }
ifconfig() { printf '          inet addr:10.0.0.5  Bcast:10.0.0.255  Mask:255.255.255.0\\n'; }
ip() { printf 'default via 192.0.2.1 dev eth0\\ndefault via 10.0.0.1 dev wlan0 metric 10\\n'; }
_ip4_routes=""; _ip4_routes_loaded=""; _resolv_ns=""; _resolv_loaded=""; _wpa_parsed=""; _wpa_now_ssid=""; _wpa_now_psk=""
${patched}
net_read wlan0
printf '%s|%s|%s|%s|%s|%s|%s|%s|%s|%s|%s' "$cfg_mode" "$cfg_address" "$cfg_netmask" "$cfg_gateway" "$cfg_nameserver" "$now_mode" "$now_address" "$now_gateway" "$now_nameserver" "$now_ssid" "$now_psk"`;
		const r = spawnSync('busybox', ['sh', '-c', script], { encoding: 'utf8' });
		const want = 'static|10.0.0.5|255.255.255.0|10.0.0.1|1.1.1.1|static|10.0.0.5|10.0.0.1|9.9.9.9|My Wi-Fi|0123456789abcdef';
		check('net_read parses static iface (no trailing newline), route, resolv, and quoted wpa_supplicant',
			r.status === 0 && r.stdout === want, `rc=${r.status} out=${JSON.stringify(r.stdout)} err=${JSON.stringify(r.stderr)}`);

		const inv = lift(fs.readFileSync(PAGE, 'utf8'), 'net_read_invalidate');
		check('net_read_invalidate is found in network.cgi', inv !== null);
		if (inv) {
			const script2 = `netapply_pending() { return 1; }
ifconfig() { printf '          inet addr:10.0.0.5  Bcast:10.0.0.255  Mask:255.255.255.0\\n'; }
ip() { [ -f "${tmp}/r2" ] && printf 'default via 10.0.0.254 dev wlan0\\n' || printf 'default via 10.0.0.1 dev wlan0\\n'; }
_ip4_routes=""; _ip4_routes_loaded=""; _resolv_ns=""; _resolv_loaded=""; _wpa_parsed=""; _wpa_now_ssid=""; _wpa_now_psk=""
${inv}
${patched}
net_read wlan0
: > "${tmp}/r2"
printf 'nameserver 1.0.0.1\\n' > "${resolvFile}"
printf 'network={\\n\\tssid="NewNet"\\n\\tpsk=fedcba9876543210\\n}\\n' > "${wpaFile}"
net_read_invalidate
net_read wlan0
printf '%s|%s|%s|%s' "$now_gateway" "$now_nameserver" "$now_ssid" "$now_psk"`;
			const r2 = spawnSync('busybox', ['sh', '-c', script2], { encoding: 'utf8' });
			check('net_read_invalidate forces fresh route, resolv, and wpa_supplicant readings',
				r2.status === 0 && r2.stdout === '10.0.0.254|1.0.0.1|NewNet|fedcba9876543210',
				`rc=${r2.status} out=${JSON.stringify(r2.stdout)} err=${JSON.stringify(r2.stderr)}`);
		}
		fs.rmSync(tmp, { recursive: true, force: true });
	}
}

group('adapter_scan cache invalidates when a module is added in a nested directory');
{
	const as = lift(fs.readFileSync(PAGE, 'utf8'), 'adapter_scan');
	check('adapter_scan is found in network.cgi', as !== null);
	if (as) {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'adapter-scan-'));
		const modExtra = path.join(tmp, 'modules', '4.4.302', 'extra');
		const wlDir = path.join(tmp, 'wireless');
		const cacheDir = path.join(tmp, 'webui');
		fs.mkdirSync(modExtra, { recursive: true });
		fs.mkdirSync(wlDir, { recursive: true });
		fs.mkdirSync(cacheDir, { recursive: true });
		fs.writeFileSync(path.join(modExtra, 'drv1.ko'), '');
		fs.writeFileSync(path.join(wlDir, 'usb'),
			'if [ "$1" = "drv1-usb" ]; then\n\tmodprobe drv1\nfi\nif [ "$1" = "drv2-usb" ]; then\n\tmodprobe drv2\nfi\n');
		const osr = path.join(tmp, 'os-release');
		const cgi = path.join(tmp, 'network.cgi');
		fs.writeFileSync(osr, '');
		fs.writeFileSync(cgi, '');
		const patched = as
			.replaceAll('/tmp/webui/adapters.cache', path.join(cacheDir, 'adapters.cache'))
			.replaceAll('/tmp/webui', cacheDir)
			.replaceAll('/lib/modules', path.join(tmp, 'modules'))
			.replaceAll('/etc/wireless', wlDir)
			.replaceAll('/etc/os-release', osr)
			.replaceAll('/var/www/cgi-bin/network.cgi', cgi);
		const runScan = () => spawnSync('busybox', ['sh', '-c',
			`soc=ak3918ev200\nadapter_cache=""\n${patched}\nadapter_scan\nprintf '%s' "$adapter_cache"`],
			{ encoding: 'utf8' });
		const r1 = runScan();
		check('first scan populates cache with drv1 only',
			r1.status === 0 && r1.stdout.includes('drv1-usb') && !r1.stdout.includes('drv2-usb'),
			`rc=${r1.status} out=${JSON.stringify(r1.stdout)}`);
		// Age cache 10s back while leaving top /lib/modules older, then drop drv2.ko into nested extra/.
		const past = Date.now() / 1000 - 10;
		const older = past - 10;
		fs.utimesSync(path.join(tmp, 'modules'), older, older);
		fs.utimesSync(osr, older, older);
		fs.utimesSync(cgi, older, older);
		fs.utimesSync(wlDir, older, older);
		fs.utimesSync(path.join(wlDir, 'usb'), older, older);
		fs.utimesSync(path.join(cacheDir, 'adapters.cache'), past, past);
		fs.writeFileSync(path.join(modExtra, 'drv2.ko'), '');
		const r2 = runScan();
		check('adding drv2.ko under modules/<kver>/extra invalidates adapters.cache',
			r2.status === 0 && r2.stdout.includes('drv1-usb') && r2.stdout.includes('drv2-usb'),
			`rc=${r2.status} out=${JSON.stringify(r2.stdout)}`);
		fs.rmSync(tmp, { recursive: true, force: true });
	}
}

fs.rmSync(BIN, { recursive: true, force: true });
done();
