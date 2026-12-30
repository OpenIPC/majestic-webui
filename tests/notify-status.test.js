'use strict';

// The sentence at the top of the notification pages.
//
// It earns a test for the reason everything in tests/ does: it fails silently.
// Every branch produces a fluent, confident line — "Ready — a 10-second video
// when something moves" reads exactly as well when the detector is off and the
// camera will send nothing, and the page has no other way to be wrong out loud.
// The old pages had no such line at all, which is how "Send motion clips" came
// to sit there switched on, on cameras where nothing was watching, for as long
// as it did.
//
// What cannot be reproduced on demand is the third answer. `mjConfig()` resolves
// `{}` when the camera does not answer, so "we could not ask" and "motion
// detection is off" arrive at this function as almost the same thing, and only
// one of them may accuse the camera. Reproducing that by hand needs a camera
// mid-restart at the moment somebody opens the page.

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { check, group, done } = require('./assert');

// The module is an IIFE that exports onto `window` and then reaches for the
// page's boot tag. With no such element it returns, leaving the pure half
// exported — which is exactly the half under test.
const src = fs.readFileSync(path.join(__dirname, '..', 'www', 'a', 'notify.js'), 'utf8');
const win = {};
const sandbox = {
	window: win,
	document: { getElementById: () => null, readyState: 'complete', addEventListener: () => {} },
	setTimeout: () => {},
};
vm.createContext(sandbox);
vm.runInContext(src, sandbox);

const verdict = win.NotifyStatus && win.NotifyStatus.verdict;

const base = {
	serviceName: 'Telegram',
	senderInstalled: true,
	enabled: true,
	addressed: true,
	missing: 'it needs a bot and a chat',
	payload: 'video',
	seconds: '10',
	interval: '15',
	triggers: { motion: true, schedule: false },
	camera: { known: true, motionDetect: true },
};

const ask = (over) => verdict(Object.assign({}, base, over));

group('it exports the part worth testing');
{
	check('verdict() is reachable without a page', typeof verdict === 'function');
}

group('what it will send');
{
	check('a video says how long', ask({}).what === '10-second video', ask({}).what);
	check('a picture is just a picture',
		ask({ payload: 'picture' }).what === 'Picture', ask({ payload: 'picture' }).what);
	check('the length follows the setting',
		ask({ seconds: '30' }).what === '30-second video', ask({ seconds: '30' }).what);
}

group('when it will send');
{
	// The two links are live whenever the service is on and addressed, so this
	// clause is always true and the page must not claim otherwise.
	const none = ask({ triggers: { motion: false, schedule: false } });
	check('with every switch off it still answers a request',
		none.when === 'when something asks', none.when);
	check('and that is not a failure', none.level === 'ok', none.level);

	check('movement alone',
		ask({}).when === 'when something moves and when something asks', ask({}).when);

	const both = ask({ triggers: { motion: true, schedule: true } });
	check('movement and a timer read as a list',
		both.when === 'when something moves, every 15 minutes and when something asks',
		both.when);

	check('an hour is an hour, not sixty minutes',
		ask({ triggers: { motion: false, schedule: true }, interval: '60' }).when ===
			'every hour and when something asks');
	check('and six hours is six hours',
		ask({ triggers: { motion: false, schedule: true }, interval: '360' }).when ===
			'every six hours and when something asks');
}

group('the states that are not "ready"');
{
	const gone = ask({ senderInstalled: false });
	check('no sender installed is named as such',
		gone.level === 'bad' && /cannot send to Telegram/.test(gone.head), gone.head);
	check('and it promises nothing', gone.what === '—', gone.what);

	const off = ask({ enabled: false });
	check('switched off says so', off.level === 'off' && off.head === 'Switched off', off.head);
	check('and says nothing will be sent', off.when === 'nothing will be sent', off.when);

	const blank = ask({ addressed: false });
	check('unaddressed is not the same as off',
		blank.level === 'off' && blank.head === 'Not set up yet', blank.head);
	check('and it names what is missing',
		blank.when === 'it needs a bot and a chat', blank.when);
}

group('a switch the camera cannot act on');
{
	const blocked = ask({ camera: { known: true, motionDetect: false } });
	check('is not counted among the reasons it will send',
		blocked.when === 'when something asks', blocked.when);
	check('drops the verdict to partly ready',
		blocked.level === 'warn' && blocked.head === 'Partly ready', blocked.head);
	check('and says why, in words about the camera',
		/not watching for movement/.test(blocked.why.motion || ''), blocked.why.motion);

	const fine = ask({ camera: { known: true, motionDetect: true } });
	check('a detector that IS on raises nothing',
		fine.level === 'ok' && !fine.why.motion, JSON.stringify(fine.why));

	// The switch is off, so the detector is nobody's business.
	const quiet = ask({
		triggers: { motion: false, schedule: true },
		camera: { known: true, motionDetect: false },
	});
	check('and neither does a detector nobody asked for',
		quiet.level === 'ok' && !quiet.why.motion, JSON.stringify(quiet.why));
}

group('people, vehicles, lines and the daily count');
{
	const get = (c, dot) => dot.split('.').reduce((o, k) => (o == null ? undefined : o[k]), c);
	const cam = (c) => win.NotifyStatus.watching(c, get);
	const all = { motion: false, schedule: false, people: true, vehicles: true, lines: true, report: true };
	const full = cam({ motionDetect: { enabled: false },
		objectDetect: { enabled: true, people: true, vehicles: true },
		counting: { enabled: true, lines: '[{}]' } });
	const good = ask({ triggers: all, camera: full });
	check('each is a clause of its own', good.level === 'ok' && good.when ===
		'when a person is seen, when a vehicle is seen, when someone crosses a line, ' +
		'with a daily count and when something asks', good.when);

	const off = ask({ triggers: all, camera: cam({ motionDetect: { enabled: true },
		objectDetect: { enabled: false, people: true }, counting: { enabled: true, lines: '' } }) });
	check('the detector off names people and vehicles', !!off.why.people && !!off.why.vehicles, JSON.stringify(off.why));
	check('no line drawn names the crossings but not the count', !!off.why.lines && !off.why.report);
	check('and only what works is promised', off.level === 'warn' &&
		off.when === 'with a daily count and when something asks', off.when);

	// Counting starts the detector by itself.
	const alone = ask({ triggers: all, camera: cam({ objectDetect: { enabled: false, people: true },
		counting: { enabled: true, lines: 'door:1,2,3,4' } }) });
	check('counting works with object detection off', !alone.why.lines && !alone.why.report,
		JSON.stringify(alone.why));

	const bare = ask({ triggers: all, camera: cam({ motionDetect: { enabled: true } }) });
	check('a camera that does not mention them is not accused', !bare.why.people && !bare.why.lines,
		JSON.stringify(bare.why));
}

group('a camera that has not answered is not a camera reporting off');
{
	// mjConfig() resolves {} on failure. If that read as "motion detection is
	// off", every page on a camera mid-restart would accuse it of a
	// misconfiguration it does not have. But it must not read as "on" either:
	// a failed fetch is not a fact, and the whole point of the line is that it
	// only claims what the camera has confirmed.
	const asking = ask({ camera: { known: false, asked: false } });
	check('while the answer is still coming, nothing is claimed about when',
		asking.when === 'checking what the camera can do\u2026', asking.when);
	check('and nobody is accused', !asking.why.motion, asking.why.motion);
	check('but what it would send is already known',
		asking.what === '10-second video', asking.what);

	const gaveUp = ask({ camera: { known: false, asked: true } });
	check('a camera asked twice that never answered does not get a promise',
		gaveUp.when === 'when something asks', gaveUp.when);
	check('the verdict says it is only partly ready',
		gaveUp.level === 'warn' && gaveUp.head === 'Partly ready', gaveUp.head);
	check('and the reason says we could not ask, not that it is switched off',
		/did not answer/.test(gaveUp.why.motion || '') &&
			!/not watching/.test(gaveUp.why.motion || ''), gaveUp.why.motion);

	// The shape mjConfig() actually returns on a failure, one level up.
	const empty = ask({ camera: { known: true, motionDetect: undefined } });
	check('and an answer with the key missing accuses nobody either',
		!empty.why.motion, empty.why.motion);

	// Nothing above applies when nobody asked for movement.
	const quiet = ask({
		triggers: { motion: false, schedule: true },
		camera: { known: false, asked: false },
	});
	check('an unanswered camera holds nothing up when movement is off',
		quiet.when === 'every 15 minutes and when something asks', quiet.when);
}

group('a page that brings its own words');
{
	// The MAX page is Russian throughout, because MAX is a Russian service
	// whose bots only a Russian business can register -- an English MAX page
	// would be a translation nobody who can use the feature needs. So the
	// sentences come from the page and the logic stays here, once, rather than
	// this file being copied per language.
	//
	// What is checked is that a translation cannot quietly half-apply: the
	// words reach every branch, and a key the page did NOT translate still
	// says something rather than going blank.
	const RU = {
		ready: 'Готово',
		partly: 'Частично готово',
		videoN: 'видео {n} с',
		onMovement: 'когда что-то движется',
		onRequest: 'когда кто-то запросит',
		and: ' и ',
		detectorOff: 'Камера не следит за движением.',
	};
	const win2 = {};
	const sandbox2 = {
		window: win2,
		document: {
			getElementById: (id) => (id === 'mj-notify-boot'
				? { textContent: JSON.stringify({ key: 'max', label: 'MAX', sender: true,
					addressed: true, missing: 'нужны бот и чат', schedulable: true,
					words: RU }) }
				: null),
			readyState: 'complete',
			addEventListener: () => {},
		},
		setTimeout: () => {},
	};
	vm.createContext(sandbox2);
	vm.runInContext(src, sandbox2);
	const ruVerdict = win2.NotifyStatus.verdict;
	const ruAsk = (over) => ruVerdict(Object.assign({}, base, { serviceName: 'MAX' }, over));

	const r = ruAsk({});
	check('the headline is the page\'s word', r.head === 'Готово', r.head);
	check('and so is what it will send', r.what === 'видео 10 с', r.what);
	check('the reasons are joined in the page\'s language',
		r.when === 'когда что-то движется и когда кто-то запросит', r.when);

	const blocked = ruAsk({ camera: { known: true, motionDetect: false } });
	check('a blocked detector reads in the page\'s language too',
		blocked.head === 'Частично готово' && blocked.why.motion === 'Камера не следит за движением.',
		blocked.head + ' / ' + blocked.why.motion);

	// `off` was deliberately left out of RU above.
	const off = ruAsk({ enabled: false });
	check('a word the page did not translate still says something',
		off.head === 'Switched off', off.head);
	check('and is not blank', off.when.length > 0, JSON.stringify(off.when));
}

done();
