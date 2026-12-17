// The read-back after a save (www/a/mj-settings.js: readBack).
//
// On a camera that restarts majestic for a pipeline-class change, the page's
// read of the config straight after the POST lands while the web server is
// down, and the page used to report "could not read back what it is holding
// now" for a save that had landed. A pipeline save now waits for the camera
// to answer and reads again; any other failure is reported as before.
'use strict';

const fs = require('fs');
const path = require('path');
const { check, group, done } = require('./assert');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'www', 'a', 'mj-settings.js'), 'utf8');
function slice(head) {
	const from = SRC.indexOf(head);
	if (from < 0) throw new Error('not found in mj-settings.js: ' + head);
	const to = SRC.indexOf('\n\t}\n', from);
	return SRC.slice(from, to + 3);
}
const make = new Function('const RESTART_WAIT_MS = 30000;\n' +
	slice('\tasync function readBack(pipeline, refresh, pollUp, waiting) {') +
	'\nreturn readBack;');
const readBack = make();

function deps(failures, up) {
	const log = { reads: 0, polls: 0, waited: 0 };
	return {
		log,
		refresh: async () => {
			log.reads++;
			if (log.reads <= failures) throw new TypeError('Failed to fetch');
			return 'config';
		},
		pollUp: async (ms) => { log.polls++; log.pollMs = ms; return up; },
		waiting: () => { log.waited++; },
	};
}

(async () => {
	group('a read that works is all it takes');
	{
		const d = deps(0, true);
		check('returns', await readBack(true, d.refresh, d.pollUp, d.waiting) === 'config');
		check('no wait', d.log.polls === 0 && d.log.waited === 0);
	}

	group('a pipeline save waits out the restart and reads again');
	{
		const d = deps(1, true);
		check('returns', await readBack(true, d.refresh, d.pollUp, d.waiting) === 'config');
		check('read twice', d.log.reads === 2);
		check('waited once, and said so', d.log.polls === 1 && d.log.waited === 1);
		check('long enough for a restart', d.log.pollMs >= 20000);
	}

	group('any other save that cannot be read back fails as before');
	{
		const d = deps(1, true);
		let threw = false;
		try { await readBack(false, d.refresh, d.pollUp, d.waiting); } catch (e) { threw = true; }
		check('throws', threw);
		check('no wait', d.log.polls === 0);
	}

	group('a camera that does not come back is reported');
	{
		const d = deps(1, false);
		let msg = '';
		try { await readBack(true, d.refresh, d.pollUp, d.waiting); } catch (e) { msg = e.message; }
		check('the first failure', msg === 'Failed to fetch');
		check('read once', d.log.reads === 1);
	}

	done();
})();
