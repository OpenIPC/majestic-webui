// How often the notice on every page makes the camera ask OpenIPC for a build.
//
// j/fw-latest.cgi answers the update notice, which every page fetches. The
// question behind it is a sysupgrade that takes three seconds with internet and
// its full 15 without, so the cache and the lock in front of it decide how many
// of those a camera runs. Getting that wrong is invisible: the notice says
// nothing either way, and the cost is a sysupgrade per page view, in the
// background, on a camera nobody is watching. An offline camera ran one for
// every page opened, and one reporting no revision of its own ran one with the
// internet up (#683).
//
// So the real script runs against a stub sysupgrade that counts how often it is
// asked, with its cache aged by hand.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { check, group, done } = require('./assert');

const CGI = path.join(__dirname, '..', 'www', 'cgi-bin', 'j', 'fw-latest.cgi');
const FW_SH = path.join(__dirname, '..', 'www', 'cgi-bin', 'p', 'firmware.sh');
const src = fs.readFileSync(CGI, 'utf8');

const SUBS = ['CACHE=/tmp/fw-latest.json', 'inst_ver=$(fw_installed_version)'];
for (const k of SUBS) {
	if (src.indexOf(k) < 0) throw new Error(k + ' is gone from j/fw-latest.cgi; this test is testing nothing');
}
// The clock the TTLs are measured against, which the stub `date` below pins.
// If the script stops reading it this way the pin stops applying, and every
// edge tested here goes back to racing the real clock.
if (src.indexOf('$(date +%s)') < 0) {
	throw new Error('j/fw-latest.cgi no longer reads $(date +%s); the pinned clock pins nothing');
}
// The real one, by absolute path: the stub shadows it on PATH and hands every
// other use straight through.
const DATE = execFileSync('sh', ['-c', 'command -v date'], { encoding: 'utf8' }).trim();

const MINE = 'GITHUB_VERSION="master+aaaa111, 2026-10-01"\n';
const NO_REV = 'GITHUB_VERSION="local+build, 2026-10-01"\n';

// Every camera made below is removed when the run ends, however it ends.
const made = [];
process.on('exit', () => {
	for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

// One camera: a directory laid out as the CGI expects to find p/firmware.sh,
// and a stub sysupgrade that records each ask. `builds` empty is the check that
// came back with nothing, which is what a camera with no internet gets.
function camera(osRelease) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-latest-cache-'));
	made.push(dir);
	const bin = path.join(dir, 'bin');
	fs.mkdirSync(bin);
	fs.mkdirSync(path.join(dir, 'j'));
	fs.mkdirSync(path.join(dir, 'p'));
	fs.copyFileSync(FW_SH, path.join(dir, 'p', 'firmware.sh'));
	const cache = path.join(dir, 'fw-latest.json');
	const osr = path.join(dir, 'os-release');
	fs.writeFileSync(osr, osRelease);
	const script = path.join(dir, 'j', 'fw-latest.cgi');
	fs.writeFileSync(script, src
		.replace(SUBS[0], 'CACHE=' + cache)
		.replace(SUBS[1], 'inst_ver=$(fw_installed_version ' + osr + ')'), { mode: 0o755 });
	fs.writeFileSync(path.join(bin, 'ip'), '#!/bin/sh\necho "default via 192.0.2.1 dev eth0"\n', { mode: 0o755 });
	// The script measures age in whole seconds against `date +%s`, so ageing a
	// file against the real clock races it: a second ticking over between the
	// ageing and the script's read makes 299 s read 300 — once a failed CI run.
	// Pinned, the age the script computes is exactly the one asked for, and an
	// edge can be tested at the edge.
	fs.writeFileSync(path.join(bin, 'date'),
		'#!/bin/sh\n[ "$*" = "+%s" ] && [ -n "$FW_TEST_NOW" ] && { echo "$FW_TEST_NOW"; exit 0; }\n' +
		'exec "' + DATE + '" "$@"\n', { mode: 0o755 });
	const asks = path.join(dir, 'asks');
	const list = path.join(dir, 'builds');
	fs.writeFileSync(path.join(bin, 'sysupgrade'),
		'#!/bin/sh\necho x >> "' + asks + '"\n[ -f "' + list + '" ] && cat "' + list + '"\nexit 0\n', { mode: 0o755 });
	const cam = {
		cache: cache, busy: cache + '.busy',
		builds(b) { fs.writeFileSync(list, b.map((x) => '    ' + x + '\n').join('')); },
		get asks() { return fs.existsSync(asks) ? fs.readFileSync(asks, 'utf8').split('\n').filter(Boolean).length : 0; },
		now: null,
		get() {
			const env = Object.assign({}, process.env, { PATH: bin + ':' + process.env.PATH });
			delete env.FW_TEST_NOW;
			// For the one request after an age() only. A check that runs writes
			// the cache with a real mtime, which a clock still pinned at the
			// earlier second would read as negative, so the requests after it
			// go back to the real clock, as they always have.
			if (this.now !== null) env.FW_TEST_NOW = String(this.now);
			this.now = null;
			const out = execFileSync('sh', [script], { env: env, encoding: 'utf8' });
			return JSON.parse(out.slice(out.indexOf('\n\n') + 2));
		},
		// Exactly `secs` old by the clock the next get() reads: whole seconds
		// on both sides, as the script counts them.
		age(file, secs) {
			this.now = Math.floor(Date.now() / 1000);
			fs.utimesSync(file, this.now - secs, this.now - secs);
		},
	};
	cam.builds([]);
	return cam;
}

group('a check that came back with nothing');
{
	const c = camera(MINE);
	const a = c.get();
	check('cannot tell', a.newer === null && a.latest === '', JSON.stringify(a));
	c.get(); c.get();
	check('two more pages ask nothing', c.asks === 1, c.asks);
	c.age(c.cache, 299);
	c.get();
	check('still remembered at 299 seconds', c.asks === 1, c.asks);
	c.age(c.cache, 300);
	c.builds(['nightly-20261002-bbbb222']);
	const b = c.get();
	check('asked again at 300, and the network coming back is noticed', c.asks === 2 && b.newer === true,
		c.asks + ' ' + JSON.stringify(b));
}

group('a camera that reports no revision of its own');
{
	const c = camera(NO_REV);
	c.builds(['nightly-20261002-bbbb222']);
	const a = c.get();
	check('cannot tell, with the build read', a.newer === null && a.latestSha === 'bbbb222', JSON.stringify(a));
	c.get();
	check('the next page asks nothing', c.asks === 1, c.asks);
	c.age(c.cache, 300);
	c.get();
	check('remembered no longer than an empty check', c.asks === 2, c.asks);
}

group('settled answers keep the times they had');
{
	const c = camera(MINE);
	c.builds(['nightly-20261001-aaaa111']);
	check('current: no', c.get().newer === false);
	c.age(c.cache, 6 * 3600 - 1);
	c.get();
	check('a no is held for six hours', c.asks === 1, c.asks);
	c.age(c.cache, 6 * 3600);
	c.get();
	check('and asked again at six', c.asks === 2, c.asks);
}
{
	const c = camera(MINE);
	c.builds(['nightly-20261002-bbbb222']);
	check('newer: yes', c.get().newer === true);
	c.age(c.cache, 899);
	c.get();
	check('a yes is held for fifteen minutes', c.asks === 1, c.asks);
	c.age(c.cache, 900);
	c.get();
	check('and asked again at fifteen', c.asks === 2, c.asks);
}

group('one check at a time');
{
	const c = camera(MINE);
	c.builds(['nightly-20261002-bbbb222']);
	fs.mkdirSync(c.busy);
	const a = c.get();
	check('a page arriving mid-check starts no second one', c.asks === 0, c.asks);
	check('and is told only that it cannot tell', a.newer === null, JSON.stringify(a));
	check('which is not remembered', !fs.existsSync(c.cache));
	fs.rmdirSync(c.busy);
	c.get();
	check('the check itself releases the lock', c.asks === 1 && !fs.existsSync(c.busy));
}
{
	const c = camera(MINE);
	c.builds(['nightly-20261002-bbbb222']);
	fs.mkdirSync(c.busy);
	c.age(c.busy, 120);
	const a = c.get();
	check('a lock left by a killed check is taken over', c.asks === 1 && a.newer === true, JSON.stringify(a));
	check('and released', !fs.existsSync(c.busy));
}
{
	// A stale lock this request fails to take: another got there first. Stood
	// in for here by one rmdir cannot remove, so the second mkdir fails exactly
	// as it does when the race is lost.
	const c = camera(MINE);
	c.builds(['nightly-20261002-bbbb222']);
	fs.mkdirSync(c.busy);
	fs.writeFileSync(path.join(c.busy, 'held'), '');
	c.age(c.busy, 120);
	const a = c.get();
	check('a stale lock lost to another request starts no second check', c.asks === 0 && a.newer === null,
		c.asks + ' ' + JSON.stringify(a));
	check('and leaves the winner\'s lock where it is', fs.existsSync(path.join(c.busy, 'held')));
}

group('fw_latest_build asks for a single build and update.cgi warms the shared cache');
{
	const fwSrc = fs.readFileSync(FW_SH, 'utf8');
	check('fw_latest_build passes --list-builds=1', fwSrc.indexOf('sysupgrade --list-builds=1') >= 0);

	const updSrc = fs.readFileSync(path.join(__dirname, '..', 'www', 'cgi-bin', 'update.cgi'), 'utf8');
	const m = updSrc.match(/if \[ -n "\$fw_part" \] && \[ -z "\$fw_active" \]; then[\s\S]*?\n\tfi/);
	check('update.cgi syncs fw-latest cache on part=offer', !!m);
	if (m) {
		const c = camera(MINE);
		c.builds(['nightly-20261001-aaaa111']);
		const snippet = '. "' + FW_SH + '"\n' + m[0].replace('_fw_cache=/tmp/fw-latest.json', '_fw_cache=' + c.cache);
		execFileSync('sh', ['-c', snippet], {
			env: Object.assign({}, process.env, {
				fw_part: 'offer', fw_active: '',
				inst_sha: 'aaaa111', ver: 'nightly-20261001-aaaa111',
				latest_sha: 'aaaa111', _fw_cache_newer: 'false',
			}),
		});
		const a = c.get();
		check('j/fw-latest.cgi reuses the cache update.cgi just warmed without re-running sysupgrade',
			c.asks === 0 && a.newer === false && a.latest === 'nightly-20261001-aaaa111',
			`asks=${c.asks} body=${JSON.stringify(a)}`);

		// A subsequent failed offer check clears a stale newer:true so the notice cannot contradict Update.
		fs.writeFileSync(c.cache, '{"installed":"aaaa111","latest":"nightly-20261002-bbbb222","latestSha":"bbbb222","newer":true}');
		execFileSync('sh', ['-c', snippet], {
			env: Object.assign({}, process.env, {
				fw_part: 'offer', fw_active: '',
				inst_sha: 'aaaa111', ver: '', latest_sha: '', _fw_cache_newer: 'null',
			}),
		});
		const b = c.get();
		check('failed offer check replaces stale newer:true with newer:null',
			c.asks === 0 && b.newer === null && b.latest === '', JSON.stringify(b));

		// When j/fw-latest.cgi holds .busy, update.cgi skips writing and leaves the lock intact.
		fs.mkdirSync(c.busy);
		execFileSync('sh', ['-c', snippet], {
			env: Object.assign({}, process.env, {
				fw_part: 'offer', fw_active: '',
				inst_sha: 'aaaa111', ver: 'nightly-20261001-aaaa111',
				latest_sha: 'aaaa111', _fw_cache_newer: 'false',
			}),
		});
		check('active .busy lock is respected and left intact',
			fs.existsSync(c.busy) && JSON.parse(fs.readFileSync(c.cache, 'utf8')).newer === null);
		fs.rmdirSync(c.busy);
	}
}

done();
