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
//
// A network mount is the case that shapes the guard. The header renders on
// every cardless page, and the path may live on an NFS share whose server is
// gone: stat() then waits for as long as the mount says -- for ever on a
// default hard mount -- so one dead share would take every page with it. The
// guard answers a network prefix from /proc/mounts instead of touching it, and
// the cases below check that the answer comes from the table by pointing at a
// directory that does not exist.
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
//
// `mounts` is the mount table the guard reads, one line per mount in
// /proc/mounts format, with @DIR@ substituted; without it the real
// /proc/mounts is used, as on the camera. A case that names a network mount
// says so through this, because the test host has none of its own.
function run(pathValue, rc, dirSetup, mounts) {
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
		const opts = { encoding: 'utf8' };
		if (mounts !== undefined) {
			const table = path.join(dir, 'mounts');
			// Backslash escapes are written literally, so a share mounted where
			// the path has a space arrives as /proc/mounts spells it.
			fs.writeFileSync(table, mounts.replace(/@DIR@/g, dir));
			opts.env = Object.assign({}, process.env, { REC_MOUNTS: table });
		}
		return execFileSync('sh', ['-c', script], opts).trim();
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

	group('a network mount is answered from the mount table, not from the path');

	// The directory does not exist in any of these (dirSetup is false), and the
	// answer is still yes: the guard must have taken it from /proc/mounts. The
	// alternative -- a stat on the configured path -- is the stall this guards
	// against, and it is also what would answer no here.
	const NFS = '/dev/srv:/export @DIR@/nfs nfs4 rw,addr=10.0.0.9,timeo=50,retrans=1 0 0\n';
	check('a share that is mounted is not asked whether it can be reached',
		run('@DIR@/nfs/rec/%F', 0, false, NFS) === 'path');
	check('a space in the share\'s mount point is read as /proc/mounts spells it',
		run('@DIR@/my share/%F', 0, false,
			'/dev/srv:/export @DIR@/my\\040share nfs4 rw 0 0\n') === 'path');
	check('a CIFS share counts the same way',
		run('@DIR@/smb/%F', 0, false,
			'//nas/clips @DIR@/smb cifs rw,username=user 0 0\n') === 'path');
	check('and so does a share mounted at the configured directory itself',
		run('@DIR@/share/%F', 0, false,
			'/dev/srv:/export @DIR@/share nfs4 rw 0 0\n') === 'path');
	check('a local mount beside it does not ride on the share',
		run('@DIR@/p11/%F', 0, false,
			'/dev/srv:/export @DIR@/nfs nfs4 rw 0 0\n') === '');

	group('while a local path still has to be there');

	// Local filesystems do not stall, so the directory check stays: a menu entry
	// for a partition that is mounted but has no recordings directory on it
	// would send people to an empty page.
	check('a local mount without the directory is not an archive',
		run('@DIR@/p11/%F', 0, false, '/dev/mmcblk0p11 @DIR@ ext4 rw 0 0\n') === '');
	check('and with the directory it is',
		run('@DIR@/p11/%F', 0, true, '/dev/mmcblk0p11 @DIR@ ext4 rw 0 0\n') === 'path');
	check('a prefix that is not an absolute path names nothing mounted',
		run('rec/%F', 0, true, NFS) === '');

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
