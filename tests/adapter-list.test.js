// Which adapters the Network page offers, on an image that cannot use all
// the arms its /etc/wireless carries.
//
// adapter_scan in network.cgi already cut the catalogue down to the modules
// the image ships and the SoC the camera is. One cut was still missing, and
// it is a decision the IMAGE has already recorded rather than a fact to be
// guessed from the tree: an image may name its adapters outright, one id per
// line in /etc/wireless/adapters. The arm scripts ship to every image alike,
// so a board whose radio is held powered off until a pad is raised still saw
// the same driver's generic arm -- the one that loads the module and leaves
// the rail down, and can only promise a dongle that never appears.
//
// The fixtures are invented. One radio driver with two arms -- a generic one
// and one that raises a pad first -- and a modem arm whose module the image
// may or may not also ship; the SoC token is one the parser accepts. No arm
// below is copied from anywhere: each says the least the parser reads.
//
// What must NOT change is covered too: an image with no declaration keeps
// every arm it can load whatever the camera is already set to, a blank or
// comment-only declaration is no declaration at all, and the cache is
// re-judged whenever the declaration it was judged with changes -- including
// being deleted, which leaves no newer file for the freshness test to see.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { check, group, done } = require('./assert');

const PAGE = path.join(__dirname, '..', 'www', 'cgi-bin', 'network.cgi');

function lift(src, name) {
	const lines = src.split('\n');
	const start = lines.indexOf(name + '() {');
	if (start < 0) return null;
	const end = lines.indexOf('}', start);
	return end < 0 ? null : lines.slice(start, end + 1).join('\n');
}

const fn = lift(fs.readFileSync(PAGE, 'utf8'), 'adapter_scan');
check('adapter_scan is found in network.cgi', fn !== null);

// The arms, shaped the way /etc/wireless scripts are shaped but saying
// nothing real. The board arm raises a pad before loading the same driver
// the generic arm loads; the modem arm loads its own module.
const USB = [
	'if [ "$1" = "radiox-generic" ]; then',
	'\tmodprobe radiox',
	'\texit 0',
	'fi',
	'',
	'if [ "$1" = "radiox-demo-t310" ]; then',
	'\tset_gpio 21 1',
	'\tmodprobe radiox || exit 1',
	'\texit 0',
	'fi',
	'',
].join('\n');

const MODEM = [
	'if [ "$1" = "modemx" ]; then',
	'\tmodprobe modemx_ser',
	'\texit 0',
	'fi',
	'',
].join('\n');

const USB_ONLY = [
	'usb\tradiox\tradiox-demo-t310\t21',
	'usb\tradiox\tradiox-generic\t-',
];
const EVERYTHING = [
	'modem\tmodemx_ser\tmodemx\t-',
	'usb\tradiox\tradiox-demo-t310\t21',
	'usb\tradiox\tradiox-generic\t-',
];

let tmp = '';
let cacheFile = '';

function image(withModemModule, declaration) {
	tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'adapter-list-'));
	const modules = path.join(tmp, 'modules', '3.10.14');
	const wlDir = path.join(tmp, 'wireless');
	const cacheDir = path.join(tmp, 'webui');
	fs.mkdirSync(modules, { recursive: true });
	fs.mkdirSync(wlDir, { recursive: true });
	fs.mkdirSync(cacheDir, { recursive: true });
	fs.writeFileSync(path.join(modules, 'radiox.ko'), '');
	if (withModemModule) fs.writeFileSync(path.join(modules, 'modemx_ser.ko'), '');
	fs.writeFileSync(path.join(wlDir, 'usb'), USB);
	if (withModemModule) fs.writeFileSync(path.join(wlDir, 'modem'), MODEM);
	if (declaration !== null) fs.writeFileSync(path.join(wlDir, 'adapters'), declaration);
	cacheFile = path.join(cacheDir, 'adapters.cache');
	return fn
		.replaceAll('/tmp/webui/adapters.cache', cacheFile)
		.replaceAll('/tmp/webui', cacheDir)
		.replaceAll('/lib/modules', path.join(tmp, 'modules'))
		.replaceAll('/etc/wireless', wlDir)
		.replaceAll('/etc/os-release', path.join(tmp, 'os-release'))
		.replaceAll('/var/www/cgi-bin/network.cgi', path.join(tmp, 'network.cgi'));
}

// Runs the scan as the page does: one SoC, one adapter already set, no cache
// unless the caller wants the previous scan's answer to stand.
function scan(patched, soc, adapter, keepCache) {
	if (!keepCache) fs.rmSync(cacheFile, { force: true });
	const r = spawnSync('busybox', ['sh', '-c',
		`soc=${soc}\nnetwork_adapter=${adapter}\nadapter_cache=""\n${patched}\nadapter_scan\nprintf '%s' "$adapter_cache"`],
		{ encoding: 'utf8' });
	return r.status === 0 ? r.stdout : 'SCAN FAILED: ' + String(r.stderr);
}

const rows = (out) => out.split('\n').filter((l) => l !== '').sort();

if (fn) {
	group('every arm the image can load is offered, the modem among them');
	{
		const patched = image(true, null);
		const out = rows(scan(patched, 't310', ''));
		check('two arms of the driver the image ships, plus the modem whose module it carries',
			JSON.stringify(out) === JSON.stringify(EVERYTHING), JSON.stringify(out));
		fs.rmSync(tmp, { recursive: true, force: true });
	}

	group('a modem is offered on its module and SoC alone, no extra witness asked');
	{
		const patched = image(true, null);
		const out = rows(scan(patched, 't310', 'radiox-demo-t310'));
		check('the modem arm is listed although the image ships no applet for it',
			out.includes('modem\tmodemx_ser\tmodemx\t-'), JSON.stringify(out));
		check('so a modem cleared to None can be picked again after a restart',
			out.includes('modem\tmodemx_ser\tmodemx\t-'), JSON.stringify(out));
		fs.rmSync(tmp, { recursive: true, force: true });
	}

	group('an arm whose module the image lacks is not offered');
	{
		const patched = image(false, null);
		const out = rows(scan(patched, 't310', ''));
		check('the radio arms stay, the modem goes',
			JSON.stringify(out) === JSON.stringify(USB_ONLY), JSON.stringify(out));
		fs.rmSync(tmp, { recursive: true, force: true });
	}

	group('an arm naming another SoC is not offered');
	{
		const patched = image(true, null);
		const out = rows(scan(patched, 't999', ''));
		check('the generic arm and the modem stay, the board arm goes',
			JSON.stringify(out) === JSON.stringify([
				'modem\tmodemx_ser\tmodemx\t-',
				'usb\tradiox\tradiox-generic\t-',
			]), JSON.stringify(out));
		fs.rmSync(tmp, { recursive: true, force: true });
	}

	group('the image names its adapters: only those are offered');
	{
		const patched = image(true, 'radiox-demo-t310\n');
		const out = rows(scan(patched, 't310', ''));
		check('the declared board arm is the one left, the generic arm and the modem cut',
			JSON.stringify(out) === JSON.stringify(['usb\tradiox\tradiox-demo-t310\t21']),
			JSON.stringify(out));
		fs.rmSync(tmp, { recursive: true, force: true });
	}

	group('a declaration naming several adapters keeps every one of them');
	{
		const patched = image(true,
			'  # one radio and one modem on this board\r\n' +
			'\n' +
			'   \n' +
			'\tradiox-demo-t310\r\n' +
			'\tmodemx\n');
		const out = rows(scan(patched, 't310', ''));
		check('comments, blank lines, tabs and CR ends do not count as ids',
			JSON.stringify(out) === JSON.stringify([
				'modem\tmodemx_ser\tmodemx\t-',
				'usb\tradiox\tradiox-demo-t310\t21',
			]), JSON.stringify(out));
		fs.rmSync(tmp, { recursive: true, force: true });
	}

	group('a blank or comment-only declaration is no declaration at all');
	{
		const patched = image(true, '  \n\t\n  # nothing decided yet\n\r\n');
		const out = rows(scan(patched, 't310', ''));
		check('indented comments and whitespace-only lines do not make an empty allowlist',
			JSON.stringify(out) === JSON.stringify(EVERYTHING), JSON.stringify(out));
		fs.rmSync(tmp, { recursive: true, force: true });
	}

	group('what the camera is already set to does not change the scan');
	{
		const patched = image(true, 'radiox-demo-t310\n');
		const alone = JSON.stringify(['usb\tradiox\tradiox-demo-t310\t21']);
		check('nothing set: the declared arm only',
			JSON.stringify(rows(scan(patched, 't310', ''))) === alone,
			JSON.stringify(rows(scan(patched, 't310', ''))));
		check('the excluded generic arm set on the camera is not offered by the scan',
			JSON.stringify(rows(scan(patched, 't310', 'radiox-generic'))) === alone,
			JSON.stringify(rows(scan(patched, 't310', 'radiox-generic'))));
		check('the excluded modem set on the camera is not offered by the scan',
			JSON.stringify(rows(scan(patched, 't310', 'modemx'))) === alone,
			JSON.stringify(rows(scan(patched, 't310', 'modemx'))));
		// The renderer and the save keep a set-but-excluded adapter visible,
		// marked and saveable without the scan bending for it.
		check('the renderer marks a set adapter the list does not carry',
			/not offered by this firmware/.test(fs.readFileSync(PAGE, 'utf8')));
		fs.rmSync(tmp, { recursive: true, force: true });
	}

	group('the cache is served when the declaration it names still stands');
	{
		const patched = image(true, 'radiox-demo-t310\n');
		check('first scan lists the declared arm alone',
			JSON.stringify(rows(scan(patched, 't310', ''))) ===
			JSON.stringify(['usb\tradiox\tradiox-demo-t310\t21']));
		// An arm file going away is not a newer file, and must not force a
		// re-scan: the cache is judged fresh by what it recorded.
		fs.rmSync(path.join(tmp, 'wireless', 'modem'));
		const out = rows(scan(patched, 't310', '', true));
		check('second scan serves the cache, no re-scan',
			JSON.stringify(out) === JSON.stringify(['usb\tradiox\tradiox-demo-t310\t21']),
			JSON.stringify(out));
		fs.rmSync(tmp, { recursive: true, force: true });
	}

	group('a declaration written after a scan is picked up, cache notwithstanding');
	{
		const patched = image(true, null);
		check('before the declaration: three arms', rows(scan(patched, 't310', '')).length === 3);
		fs.writeFileSync(path.join(tmp, 'wireless', 'adapters'), 'radiox-demo-t310\n');
		const out = rows(scan(patched, 't310', '', true));
		check('after the declaration: one arm, no re-scan needed by hand',
			JSON.stringify(out) === JSON.stringify(['usb\tradiox\tradiox-demo-t310\t21']),
			JSON.stringify(out));
		fs.rmSync(tmp, { recursive: true, force: true });
	}

	group('a declaration deleted after a scan is picked up, cache notwithstanding');
	{
		const patched = image(true, 'radiox-demo-t310\n');
		check('with the declaration: one arm',
			JSON.stringify(rows(scan(patched, 't310', ''))) ===
			JSON.stringify(['usb\tradiox\tradiox-demo-t310\t21']));
		// Deletion leaves no file newer than the cache, so only the answer
		// the cache recorded catches it.
		fs.rmSync(path.join(tmp, 'wireless', 'adapters'));
		const out = rows(scan(patched, 't310', '', true));
		check('without the declaration: every arm the image can load is back',
			JSON.stringify(out) === JSON.stringify(EVERYTHING), JSON.stringify(out));
		fs.rmSync(tmp, { recursive: true, force: true });
	}

	group('a declaration edited after a scan is picked up even when it looks older');
	{
		const patched = image(true, 'radiox-demo-t310\nmodemx\n');
		check('two ids declared: two arms',
			JSON.stringify(rows(scan(patched, 't310', ''))) === JSON.stringify([
				'modem\tmodemx_ser\tmodemx\t-',
				'usb\tradiox\tradiox-demo-t310\t21',
			]));
		// Rewritten older than the cache, so the freshness test sees nothing:
		// only the recorded answer can tell the list apart.
		fs.writeFileSync(path.join(tmp, 'wireless', 'adapters'), 'radiox-demo-t310\n');
		fs.utimesSync(path.join(tmp, 'wireless', 'adapters'), 1000000, 1000000);
		const out = rows(scan(patched, 't310', '', true));
		check('the narrowed declaration narrows the served list',
			JSON.stringify(out) === JSON.stringify(['usb\tradiox\tradiox-demo-t310\t21']),
			JSON.stringify(out));
		fs.rmSync(tmp, { recursive: true, force: true });
	}

	group('a cache from before the signature line is re-scanned');
	{
		const patched = image(true, null);
		fs.writeFileSync(cacheFile, 'usb\tradiox\tradiox-generic\t-\n');
		let out = rows(scan(patched, 't310', '', true));
		check('a list with no recorded answer is not served',
			JSON.stringify(out) === JSON.stringify(EVERYTHING), JSON.stringify(out));
		fs.writeFileSync(cacheFile, 'usb\tradiox\tradiox-demo-t310\t21\n#sig=radiox-generic\n');
		out = rows(scan(patched, 't310', '', true));
		check('a list recorded against another declaration is not served',
			JSON.stringify(out) === JSON.stringify(EVERYTHING), JSON.stringify(out));
		fs.writeFileSync(cacheFile, '#sig=\n');
		out = rows(scan(patched, 't310', '', true));
		check('a cache holding only the signature is not served as an empty list',
			JSON.stringify(out) === JSON.stringify(EVERYTHING), JSON.stringify(out));
		fs.rmSync(tmp, { recursive: true, force: true });
	}

	group('a scan that finds nothing lists nothing and says so');
	{
		const patched = image(false, null);
		fs.rmSync(path.join(tmp, 'modules', '3.10.14', 'radiox.ko'));
		const out = scan(patched, 't310', '');
		check('the sentinel, not rows: every field empty on the one line',
			out === '\t\t\t', JSON.stringify(out));
		fs.rmSync(tmp, { recursive: true, force: true });
	}
}

done();
