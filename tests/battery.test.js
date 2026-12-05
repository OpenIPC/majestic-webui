// The battery line in the status strip (www/a/main.js mjBatteryState,
// mjBatteryIcon), from the gauges majestic publishes (OpenIPC/majestic#421).
//
// It earns a file because every failure is silent and needs a battery camera
// on and off its charger to reach: a camera without a battery growing a
// "Battery" line, a charger's voltage read out as a confident percentage, or
// a low battery that never turns colour. The fixtures are the three states
// met on an AK3918EV200 (#777).
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { check, group, done } = require('./assert');

const MAIN = fs.readFileSync(
	path.join(__dirname, '..', 'www', 'a', 'main.js'), 'utf8');
function lift(re, what) {
	const m = MAIN.match(re);
	if (!m) {
		console.log('  FAIL could not find ' + what + ' in www/a/main.js');
		process.exit(1);
	}
	return m[0];
}
const src = lift(/\nconst MJ_BATTERY_LOW = [^\n]*\n/, 'MJ_BATTERY_LOW') +
	lift(/\nfunction mjBatteryState\(v\) \{[\s\S]*?\n\}\n/, 'mjBatteryState()') +
	lift(/\nfunction mjBatteryIcon\(pct, charging\) \{[\s\S]*?\n\}\n/, 'mjBatteryIcon()');
const B = vm.runInNewContext('(function(){' + src +
	'return {state: mjBatteryState, icon: mjBatteryIcon}})()',
	{ Math: Math, isFinite: isFinite });

group('no battery, no line', () => {
	check('no battery_* gauge is null', B.state({ node_time_seconds: 1 }) === null);
	check('an empty sample is null', B.state({}) === null);
});

group('on the charger, the percent unknown: no number is made up', () => {
	const s = B.state({ battery_voltage_mv: 1878, battery_charging: 1 });
	check('it says charging', s[0] === 'Charging');
	check('and shows no percentage', !/%/.test(s[0]));
	check('it is not coloured low', s[1] === '');
	check('the voltage is the tooltip', s[2] === 'On the charger (1878 mV)');
	check('no level for the icon', s[3] === null);
	check('and the icon is told it is charging', s[4] === true);
});

group('on the charger with a percent (a power_supply battery)', () => {
	const s = B.state({ battery_capacity_percent: 64, battery_charging: 1 });
	check('it says both', s[0] === 'Charging 64%');
	check('and is never low while charging',
		B.state({ battery_capacity_percent: 5, battery_charging: 1 })[1] === '');
});

group('on the battery', () => {
	const s = B.state({ battery_capacity_percent: 78, battery_voltage_mv: 1578,
		battery_charging: 0 });
	check('the percent is the headline', s[0] === '78%');
	check('the tooltip has the voltage', s[2] === 'Battery 78% (1578 mV)');
	check('78 is not low', s[1] === '');
	check('20 is low', B.state({ battery_capacity_percent: 20 })[1] === 'low');
	check('21 is not', B.state({ battery_capacity_percent: 21 })[1] === '');
	check('10 is critical', B.state({ battery_capacity_percent: 10 })[1] === 'critical');
	check('0 is critical, not absent',
		B.state({ battery_capacity_percent: 0 })[1] === 'critical');
	check('a percent out of range is clamped',
		B.state({ battery_capacity_percent: 104 })[0] === '100%');
	const nopct = B.state({ battery_voltage_mv: 1500, battery_charging: 0 });
	check('a level majestic cannot work out says Battery, not 0%',
		nopct[0] === 'Battery' && nopct[1] === '' && nopct[3] === null);
	check('on the battery is not charging', s[4] === false);
	const odd = B.state({ battery_capacity_percent: 50, battery_charging: Infinity });
	check('an unreadable charging gauge is not charging', odd[4] === false && odd[0] === '50%');
});

group('the icon', () => {
	check('a full battery fills ten units', /width="10"/.test(B.icon(100, false)));
	check('half fills five', /width="5"/.test(B.icon(50, false)));
	check('charging draws the bolt, not a level',
		/<path /.test(B.icon(null, true)) && !/width="0"/.test(B.icon(null, true)));
	check('it is numbers only: no input reaches the markup',
		!/undefined|NaN/.test(B.icon(null, false)));
});

done();
