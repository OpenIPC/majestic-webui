// The lamp dimmer's reading (www/a/mj-settings.js: dutyReading).
//
// The slider shows what the camera says, and the two ways that can go wrong
// are silent: a lamp held from the page reading as Auto (the hold then goes
// on lighting it, by day too, with nothing on the page to say so), and a
// gauge that is absent -- a camera with no dimmable lamp running -- moving
// the slider to 0.
//
// mj-settings.js is one IIFE, so the function is sliced out of its source, as
// pwm-lamp.test.js does.
'use strict';

const fs = require('fs');
const path = require('path');
const { check, group, done } = require('./assert');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'www', 'a', 'mj-settings.js'), 'utf8');
const head = '\tfunction dutyReading(seen) {';
const from = SRC.indexOf(head);
if (from < 0) throw new Error('dutyReading not found in mj-settings.js');
const code = SRC.slice(from, SRC.indexOf('\n\t}\n', from) + 3);
const dutyReading = new Function(code + '\nreturn dutyReading;')();

group('a hold is read as held, whatever the camera would choose');
{
	const r = dutyReading({ night_light_hold: 40, night_light_duty: 40 });
	check('held', r && r.held === true);
	check('at the held percent', r && r.pct === 40);
	const z = dutyReading({ night_light_hold: 0, night_light_duty: 0 });
	check('a hold at 0 is still a hold', z && z.held === true && z.pct === 0);
}

group('no hold is the camera choosing');
{
	const r = dutyReading({ night_light_duty: 73 });
	check('not held', r && r.held === false);
	check('at the duty in force', r && r.pct === 73);
	const n = dutyReading({ night_light_hold: -1, night_light_duty: 20 });
	check('-1 is no hold', n && n.held === false && n.pct === 20);
}

group('no reading moves nothing');
{
	check('no gauges at all', dutyReading({}) === null);
	check('a gauge that did not parse', dutyReading({ night_light_duty: NaN }) === null);
	check('only the other night gauges', dutyReading({ night_enabled: 1, light_enabled: 1 }) === null);
	check('a duty of -1 is no reading', dutyReading({ night_light_duty: -1 }) === null);
	check('nor one past 100', dutyReading({ night_light_duty: 101 }) === null);
}

done();
