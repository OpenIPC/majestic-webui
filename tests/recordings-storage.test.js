// The Recordings menu belongs to the storage the camera records to, not only
// to an SD card in the slot.
//
// The page itself has always asked majestic where records.path points
// (j/recordings.cgi) and storage-verdict knows a recording outside the slot is
// not a fault of the slot. But the nav bar only asked has_mmc_card, so a
// camera recording to its internal eMMC partition (no SD card fitted) hid the
// page that could already browse and play those clips.
//
// The helpers run out of p/common.cgi with a real sh, because the menu guard
// calls the same shell function the page does; a JavaScript transcription
// would only test itself.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { check, group, done } = require('./assert');

const COMMON = path.join(__dirname, '..', 'www', 'cgi-bin', 'p', 'common.cgi');
const HEADER = path.join(__dirname, '..', 'www', 'cgi-bin', 'p', 'header.cgi');
const src = fs.readFileSync(COMMON, 'utf8');

function grab(name) {
	const m = src.match(new RegExp('^' + name + '\\(\\) \\{[\\s\\S]*?^\\}', 'm'));
	if (!m) throw new Error('p/common.cgi no longer defines ' + name + '()');
	return m[0];
}

const helper = grab('has_recording_path');

// `mj_cfg` answers the way the real one does: 0 and the value on stdout,
// 1 when the daemon says the key is unset, 2 when nothing could be asked.
function run(pathValue, rc, dirSetup) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recstorage-'));
	try {
		const target = path.join(dir, 'p11');
		if (dirSetup) fs.mkdirSync(target);
		const value = pathValue === undefined ? '' : pathValue.replace(/@DIR@/g, dir);
		const script = [
			'mj_cfg() {',
			// A header-path lookup must pass its own short timeout; the default
			// two-second wait is too much to add to every cardless page.
			'  if [ "$1" != records.path ] || [ -z "$2" ]; then return 3; fi',
			'  if [ "' + rc + '" = 0 ]; then printf "%s" "' + value.replace(/"/g, '\\"') + '"; return 0; fi',
			'  return ' + rc + ';',
			'}',
			helper,
			'if has_recording_path; then echo path; fi',
		].join('\n');
		return execFileSync('sh', ['-c', script], { encoding: 'utf8' }).trim();
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
}

function main() {
	group('an existing recording path is browsable without an SD card');

	check('records.path on another mounted filesystem is enough',
		run('@DIR@/p11/%F', 0, true) === 'path');
	check('a path without a strftime field is the directory itself',
		run('@DIR@/p11', 0, true) === 'path');
	check('trailing slashes before %F are stripped, not asked about',
		run('@DIR@/p11///%F', 0, true) === 'path');

	group('and absence is not turned into a menu item');

	check('a path whose directory is not there is not an archive',
		run('@DIR@/p11/%F', 0, false) === '');
	check('an empty path is not the whole filesystem',
		run('', 0, true) === '');
	check('a bare strftime template has no directory to open',
		run('%F', 0, true) === '');
	check('a key majestic says is unset is not a recording directory',
		run('@DIR@/p11/%F', 1, true) === '');
	check('a daemon that did not answer is not asked to guess',
		run('@DIR@/p11/%F', 2, true) === '');

	group('the header asks the new guard for Recordings only');

	// The SD Card entry manages a card in the slot and must not be offered
	// for an eMMC partition: its own guard stays on _has_mmc, and the Recordings
	// guard starts from the one card answer before asking the path.
	const head = fs.readFileSync(HEADER, 'utf8');
	check('header.cgi starts the Recordings guard from the card answer',
		/_has_recordings="\$_has_mmc"/.test(head));
	check('and asks has_recording_path only when there is no card',
		/if \[ -z "\$_has_recordings" \] && has_recording_path; then/.test(head));
	check('and the SD Card menu entry still uses the card answer',
		/if \[ -n "\$_has_mmc" \]; then[\s\S]{0,200}sdcard\.cgi/.test(head));

	done();
}

main();
