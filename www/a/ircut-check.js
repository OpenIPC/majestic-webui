// Is the IR-cut filter configured, and is it actually moving?
//
// The filter is a latching solenoid: majestic pulses a GPIO to swing it in for
// daylight and out for night. Get that wrong and the camera does not complain
// anywhere — it streams, it records, ONVIF is happy, every counter looks
// normal. The only symptom is the picture, and the picture only tells you at
// the wrong time of day. The commonest fault is not a wrong value but a MISSING
// one: with no nightMode.irCutPin1 majestic never drives the filter at all, it
// stays wherever it powered up, and a camera left open in daylight streams a
// saturated magenta image that its owner assumes is a white-balance bug.
//
// Three things live here, in increasing order of what they cost and how sure
// they are:
//
//   diagnose()  reads config + the metrics the heartbeat already polls. Free,
//               passive, and catches the missing-pin case outright.
//   stats()     the two colour statistics that recognise an open filter in a
//               daylight frame.
//   probe()     drives the filter and watches the picture change. The only one
//               of the three that can tell "wired backwards" from "not wired",
//               because it is a measurement rather than an inference.
//
// A separate file because all of it fails silently. A decision table that
// reaches the wrong verdict still renders a confident sentence, and a colour
// statistic that is subtly wrong still produces a plausible number — neither is
// checkable by looking at the page, and neither can be reproduced on demand in
// a browser (it needs a camera, daylight and a filter that moves). tests/
// ircut-check.test.js drives all three directly.
(function () {
	'use strict';

	// ---------------------------------------------------------------------
	// Tier 0/1 — config and metrics
	// ---------------------------------------------------------------------

	// GPIO 0 is a real pin (the wiki lists RESET=0 on several XM boards), so
	// nothing here may test a pin for truthiness. Absent means absent.
	function pin(v) {
		// Number(false) is 0 and GPIO 0 is a real pin, so a boolean would sail
		// through as a configured pad and silence the missing-pin finding. Only
		// a number, or a string that is one, is a pin.
		if (typeof v === 'boolean') return null;
		if (v === null || v === undefined || v === '') return null;
		if (typeof v !== 'number' && typeof v !== 'string') return null;
		const n = Number(v);
		return isNaN(n) ? null : n;
	}
	const has = (v) => pin(v) !== null;

	// majestic writes booleans as booleans, but a hand-edited majestic.yaml can
	// leave "true" as a string and nothing on the way in retypes it.
	const on = (v) => v === true || v === 'true' || v === 1 || v === '1';
	// What may drive one actuator, from the one key that says it: 'off' (the
	// pad is not claimed at all), 'manual' (held, moved on request, dusk
	// leaves it alone) or 'auto'. Anything else — absent, a typo, a value a
	// newer daemon has learnt — reads as auto, which is both the default and
	// the safe answer: it is the state every camera was in before the key
	// existed, and the one that raises findings rather than standing them
	// down. An unquoted `off` in a hand-edited file is YAML's boolean false
	// by the time it reaches here, so that spelling comes in too — the same
	// accommodation the daemon's own reader makes.
	const mode = (v) =>
		(v === 'off' || v === false || v === 'false') ? 'off'
			: v === 'manual' ? 'manual' : 'auto';

	// Does day/night move the IR-cut filter at all? Off leaves it where its
	// owner put it while the pad stays claimed and the manual switch still
	// moves it — distinct from parked, which gives the pad up altogether.
	// Asked in three places (this file's conflict rule and both pages'
	// trackers), so it is written once.
	function follows(nm) {
		return mode((nm || {}).irCut) === 'auto';
	}

	// A filter whose coil sits behind a motor chip rather than on two of the
	// SoC's pads: the Reolink E340's pan/tilt chip drives its coil, and the
	// camera moves it there at every day/night switch. No pin says so, so
	// the pins alone accused that camera of a filter nothing moves, on every
	// page that asks (OpenIPC/majestic#405). The motor driver says it instead,
	// with " ircut=night" on its capability line (GET /ptz), a whole word.
	//
	// The line is three answers, kept apart: a string is what the camera
	// said, '' is a camera that said it has no motor driver at all (404, or
	// 503 with no driver loaded), and null is a camera that could not be
	// asked. motorLine() turns a reply into one of them.
	function motorDriven(caps) {
		return typeof caps === 'string' && /(^|\s)ircut=night(\s|$)/.test(caps);
	}
	function motorLine(status, text) {
		if (status >= 200 && status < 300) return typeof text === 'string' ? text : null;
		return status === 404 || status === 503 ? '' : null;
	}

	// Agreement, and the direction is measured rather than assumed: with the
	// filter in the day position majestic reports ircut_enabled 0 and the
	// picture is correctly coloured; toggling to ircut_enabled 1 opens the
	// filter and the same daylight scene turns magenta. So night and ircut
	// agree when they are equal — 0/0 is day with the filter closed, 1/1 is
	// night with it open.
	// Only meaningful when the camera actually reported both. An absent gauge
	// is not a zero: coercing one made a camera that publishes neither look
	// like day with the filter closed — a state that agrees with itself
	// perfectly and means nothing.
	function known(s) {
		return !!s && s.night !== null && s.night !== undefined &&
			s.ircut !== null && s.ircut !== undefined;
	}
	function agrees(s) {
		return (s.night | 0) === (s.ircut | 0);
	}

	const HUNT_WINDOW_S = 300;
	const HUNT_FLIPS = 3;
	const CONFLICT_S = 30;

	// The camera's own hour-wide count, which is a different measurement from
	// the tracker's five-minute one and needs its own bar. Eight an hour is
	// four times what a correct camera does in a whole DAY (dusk, dawn) and a
	// tenth of what the camera that prompted this was doing, so it is
	// neither a hair trigger nor a number that waits for damage.
	const CAM_FLIPS_1H = 8;
	// night_mode_source, as the endpoint documents it: 0 manual, 1 GPIO
	// sensor, 2 gain thresholds, 3 ADC, 4 automatic. Only 4 runs on the gain
	// multiples, and only 4 is named here — the findings below ask "is the
	// automatic monitor deciding", never "which of the other four is".
	const SRC_AUTO = 4;
	// Sensor gain is reported in multiples of 1x and bottoms out at exactly
	// 1x, so a night threshold of 1 is true at every gain the part can
	// produce. Nothing above this is a judgement call — it is arithmetic.
	const NIGHT_GAIN_FLOOR = 2;
	// What the camera accepts, declared in majestic's schema but NOT enforced
	// on the path a hand-edited majestic.yaml takes. The camera's own schema
	// is asked first (opts.ranges): builds before OpenIPC/majestic#504 stop at
	// 64 and 16. This is for a page that has no schema, and is the widest any
	// build takes, so such a page never faults a value the camera accepts.
	const RANGES = {
		autoNightGain: [1, 256],
		autoDayGain: [1, 128],
	};
	// Consecutive open-looking frames before the picture is allowed to say
	// anything. The dashboard samples every 5s, so this is ~20s of agreement —
	// enough that a frame caught mid-swing, or one magenta lorry crossing the
	// view, cannot raise a banner on its own.
	const PIC_STREAK = 4;

	// What the camera says it is waiting, when that is longer than what was
	// asked for — and nothing at all when it is not.
	//
	// This replaced a sentence stating flatly that automatic mode "slows itself
	// down after each flip". Nothing here had ever measured that: across every
	// transition observed on an hi3516ev300 the dwell gauge read back exactly
	// the configured delay and never more. It may well be true on some build,
	// and that is the point — the daemon publishes the wait it is applying, so
	// a page that can READ the number has no business asserting the mechanism
	// behind it. If a backoff exists, this prints it; if it does not, this says
	// nothing and the advice below still stands.
	function stretched(nm, sample) {
		if (!sample || typeof sample.dwell !== 'number' || sample.dwell < 0) return '';
		// Whichever way it is about to go decides which delay was asked for.
		const asked = sample.night ? pin(nm.autoDayDelay) : pin(nm.autoNightDelay);
		if (asked === null || sample.dwell <= asked) return '';
		return 'The camera has already stretched its wait to ' + sample.dwell +
			' s, up from the ' + asked + ' s set below. ';
	}

	// Day / Night as the filter rules here read it, on a camera whose filters
	// are wired lens by lens (lens1.irCutPin1 and on). Nothing in nightMode
	// names a pin there, and read alone it says the camera has no filter, which
	// is a finding about a camera that is wired. The first lens that has one
	// stands in: the rules ask whether the filter is driven and how, and every
	// lens's is driven at the same moment. `lens` says whose pins they are.
	function wired(cfg) {
		const nm = (cfg && cfg.nightMode) || {};
		if (has(nm.irCutPin1) || has(nm.irCutPin2)) return nm;
		for (let n = 1; n <= 9; n++) {
			const l = cfg && cfg['lens' + n];
			if (l && has(l.irCutPin1)) {
				return Object.assign({}, nm, { irCutPin1: l.irCutPin1,
					irCutPin2: l.irCutPin2, irCutSingleInvert: l.irCutSingleInvert,
					lens: n });
			}
		}
		return nm;
	}

	// The wiring a verdict was measured against, as one comparable string.
	//
	// Four settings, and only four: the two pads, the single-pad invert, and
	// whether the daemon drives the filter at all. Everything else on the pin
	// map — the daylight sensor, the lamp — changes nothing about what a pulse
	// does, and a key that fires on them is one that throws away a good
	// measurement for an unrelated edit. Same set the test's own blocker
	// guards, because it is the same question: does this verdict describe the
	// camera as it is now.
	function wiringKey(nm) {
		nm = nm || {};
		return [pin(nm.irCutPin1), pin(nm.irCutPin2),
			on(nm.irCutSingleInvert) ? 1 : 0,
			// Whether the filter is DRIVEN, not which of the two driven modes
			// it is in. A verdict says the filter moves when the camera
			// pulses it, and moving day/night in or out of that is not a
			// change to what a pulse does — stamping the mode itself would
			// throw a good measurement away every time somebody turned
			// automatic switching on.
			mode(nm.irCut) === 'off' ? 0 : 1].join('/');
	}

	// Has somebody driven this filter and watched the picture change?
	//
	// The passive check is a suspicion — it says so itself, naming what it
	// cannot rule out — and the test is the measurement that answers it. So a
	// verdict outranks the picture, and once one exists the suspicion has been
	// adjudicated and must stop being raised (#498).
	//
	// ONLY 'ok', and only while the wiring it was measured against still
	// stands. A verdict that found a fault leaves the finding alone: the fault
	// is the news, and it is not this function's to report.
	//
	// It is not the dismissal #367 removed, and the difference is where the
	// invalidation lives. That one recorded an OPINION ("no filter here") that
	// had to be dropped when the wiring contradicted it — an event, needing a
	// witness, on a page where the event never happens. This is a MEASUREMENT
	// carrying the wiring it was taken against, compared against the camera's
	// own configuration every time it is read. There is no moment to catch and
	// nothing to keep in step: a record that no longer describes the camera
	// simply stops counting.
	//
	// It does not expire, and that is an argument rather than an omission. The
	// case it silences is a picture that looks open on a camera whose filter
	// demonstrably moves — a scene with magenta light in it — and in that case
	// the picture has ALREADY stopped being able to tell a later fault from
	// the scene. Expiry would buy no detection back; it would only re-ask a
	// question that has been answered, on a timer.
	function settledBy(nm, tested) {
		return !!tested && tested.id === 'ok' && tested.wiring === wiringKey(nm);
	}

	// May a page offer "No IR-cut filter fitted" as the answer to this camera?
	// The press writes "IR-cut filter" off and nothing else, which is the same
	// statement as choosing Off on Day / Night, so the only question is whether
	// the statement could be true. With neither coil on a pad nothing
	// measurable separates a filter nobody wired from one never fitted, and the
	// owner is the one who knows. With the closing coil on a pad somebody wired
	// a filter, and offering the button would turn "the opening coil is
	// missing" into a mode that hides it: off with a pad assigned is parked, and
	// parked says nothing about a coil that cannot be driven. That camera keeps
	// the fault, and the Day / Night button.
	//
	// Asked of the finding the page is SHOWING, not of the configuration alone,
	// so the button never stands beside a banner about something else.
	function unfittedOffer(nm, finding) {
		nm = nm || {};
		return !!finding && finding.id === 'no-pins' && mode(nm.irCut) !== 'off' &&
			!has(nm.irCutPin1) && !has(nm.irCutPin2);
	}

	// Findings, worst first. `fix` names the section to send someone to; the
	// consumer decides whether that becomes a link or a tab switch.
	//
	// `pic` is optional and is what the camera's own picture says: {look,
	// streak} from look() and tracker().picture(). It is deliberately never a
	// verdict on its own — see the note above the picture rules below.
	//
	// `tested` is optional and is the remembered result of the IR-cut test,
	// as {id, wiring, at}. The page reads it; the rule above is what decides
	// whether it still means anything.
	//
	// `caps` is the motor driver's capability line as motorLine() reads it:
	// a string, '' for a camera with no driver, or null for one that could
	// not be asked. Left out, the pins alone decide, as they did before a
	// motor chip could move the filter.
	function diagnose(nm, sample, track, pic, tested, caps, opts) {
		nm = nm || {};
		track = track || {};
		const out = [];
		const monitor = on(nm.lightMonitor);
		// majestic drives the filter from irCutPin1 — the OPENING coil, the
		// pad it raises for night — and returns early when it is unset,
		// whatever else is configured. So a camera holding only the closing
		// coil is exactly as unable to move the filter as one holding nothing,
		// and gets the same finding with a different sentence.
		const pinned = has(nm.irCutPin1);
		// Or the motor chip moves it, as an opening pin would: at every
		// switch of day and night. Every rule below that asks whether the
		// filter is driven asks this; the ones about what the PADS do (one
		// coil, the inverted level, a parked pad) still ask the pins.
		const byMotor = !pinned && motorDriven(caps);
		const driveable = pinned || byMotor;
		// Could not ask is not "no motor": a camera whose capability line did
		// not arrive is not accused of a filter nothing moves on that account.
		// The finding comes once the line does, or the camera says it has none.
		const motorUnknown = caps === null;
		// One coil assigned is not half a configuration: majestic switches to
		// single-pin mode and holds that one pad at a LEVEL — high for night,
		// or low with "Single IRcut is inverted" on — instead of pulsing the
		// pair. Legitimate on a board whose filter is switched by one GPIO
		// through a driver, and a slow way to cook a coil on a board that has
		// two. Nothing here can tell those boards apart, so this is stated
		// rather than judged (#273).
		const single = pinned && !has(nm.irCutPin2);
		// Whether day and night move the filter at all. Absent means they do:
		// that is the default, and a key this page was not given is one it
		// knows nothing about. Distinct from parked — the filter is still the
		// daemon's to drive, and a hand on the IR-cut switch still moves it.
		const ircutFollows = follows(nm);

		// The one gate the picture gets, and it is the only portable one there
		// is. An open filter at NIGHT is correct, so the picture may only speak
		// while majestic is in day mode.
		//
		// There is no brightness gate, because there is no brightness to read.
		// isp_again would be the obvious one and it is not comparable across
		// vendors — the units differ (Q10 on HiSilicon and SigmaStar, log2×32
		// on Ingenic) and so do the sensor-specific ceilings, so no one
		// threshold means anything. isp_avelum is published everywhere now and
		// does not help either, for the same reason the frame cannot supply
		// it: auto-exposure drives metered luminance toward its target
		// whatever the light, so a correctly exposed midnight frame and a
		// correctly exposed noon frame have the same mean by construction.
		// Hence the wording of the finding below names what it cannot rule
		// out instead of pretending to.
		// The day gate needs a camera that SAID it is day. Coercing an absent
		// gauge to 0 would let the picture warn about an open filter on a
		// camera that never reported day or night at all.
		const pictureOpen = !!(pic && pic.look === 'open' && pic.streak >= PIC_STREAK &&
			sample && sample.night === 0);

		// Parked: the operator set the filter to off while keeping its
		// wiring. That is a decision, not a defect — every accusation
		// about a filter that does not move stands down, and one observation
		// says what is going on and which setting says so. Only an explicit
		// off counts: an older daemon has no such key, and absent must not
		// read as off.
		const ircutParked = mode(nm.irCut) === 'off';
		if (ircutParked) {
			// The pads, not the motor: this sentence is about pins kept while
			// nothing pulses them, and parking is a setting of the pads.
			if (pinned) {
				out.push({
					id: 'ircut-parked', level: 'info',
					title: 'The IR-cut filter is switched off',
					detail: 'Its pins stay configured, but nothing moves the ' +
						'filter until "IR-cut filter" is set back to auto, ' +
						'where dusk moves it, or manual, where you do. ' +
						'Wherever it sits now is where it stays — open in ' +
						'daylight reads magenta, and that is the setting, ' +
						'not the wiring.',
					fix: 'nightMode',
				});
			}
		} else if (!driveable && !motorUnknown) {
			out.push({
				id: 'no-pins', level: 'danger',
				title: 'Majestic cannot move the IR-cut filter',
				detail: (has(nm.irCutPin2)
					? 'The closing coil is connected, but the opening coil is ' +
						'not, and majestic gives up unless the opening coil has ' +
						'a pad, whatever the other one holds. So nothing moves ' +
						'the filter and it stays wherever it powered up. Left ' +
						'open in daylight it makes the whole picture magenta.'
					: 'Nothing is connected to the filter, so nothing moves it ' +
						'and it stays wherever it powered up. Left open in ' +
						'daylight it makes the whole picture magenta.') +
					// Two independent signals agreeing, so this is the one place
					// the picture is allowed to sound certain — and it still
					// only sharpens a finding that stands without it.
					(pictureOpen ? ' The picture agrees: the last few frames have ' +
						'exactly that cast, so the filter is open right now.' : '') +
					// The way out, for the owner this finding does not apply to.
					// A camera with no filter fitted is not faulty, and nothing
					// measurable tells it apart from one nobody has wired — so
					// the answer is a setting rather than a guess, and it is the
					// setting that makes this finding stop (the branch above).
					// It used to be a × on the Dashboard writing a private file,
					// which said the same thing where only that banner could
					// read it (#367). Said unconditionally: the WebUI and the
					// daemon ship in one firmware image, so a camera running
					// this page has the row this sentence names, and off is one
					// of the three values it offers.
					' If this camera has no IR-cut filter fitted, set ' +
					'"IR-cut filter" to off and nothing here will ask again.',
				fix: 'nightMode',
			});
		} else if (driveable && pictureOpen && !settledBy(nm, tested)) {
			// Only a driven filter: with no pins and a capability line not
			// yet heard, the sentence below would call the pins configured.
			// Pins are set, so the configuration looks right and only the
			// picture disagrees. That is a reason to MEASURE, not to accuse:
			// the innocent readings are named, and the answer is one button
			// away on the section this points at — and once that button has
			// been pressed and the filter has moved, this stops asking, since
			// asking again is asking a question that has been answered.
			out.push({
				id: 'picture-open', level: 'warning',
				title: 'The picture looks like an open IR-cut filter',
				detail: 'Recent frames have the magenta cast of infrared reaching ' +
					'the sensor while the camera is in day mode. ' +
					// The test pulses the SoC's pads, and a filter on the motor
					// chip has none to pulse, so it is not offered there.
					(byMotor
						? 'The motor driver moves the filter' + (ircutFollows
							? ' with day and night, so switching the camera to ' +
								'night and back to day shows whether it actually ' +
								'moves. '
							: ', and "IR-cut filter" is not set to follow day ' +
								'and night here. ')
						: 'The pins are configured, so run the IR-cut test to see ' +
							'whether the filter actually moves. ') +
					'A scene lit by an IR lamp, or by magenta light, looks the ' +
					'same from here.',
				fix: 'nightMode',
			});
		}

		// Said on the settings page and nowhere else. It is a true observation
		// about a working configuration, not a fault, so it must not become a
		// dashboard banner that a single-pin board can never be rid of — the
		// same rule that keeps 'manual-only' off the dashboard. It exists
		// because nothing on the page said what one assigned coil does, and a
		// reporter reasonably read the silence as the warning having been lost
		// (#273).
		if (single) {
			out.push({
				id: 'single-coil', level: 'info',
				title: 'The filter is driven from one pad',
				detail: 'Only the opening coil is assigned, so majestic holds ' +
					'that one pad at a level \u2014 high for night, low for ' +
					'day \u2014 rather than pulsing a pair of coils. That is ' +
					'right for a board whose filter is switched through a ' +
					'driver chip rather than driven coil by coil, and "Single ' +
					'IRcut is inverted" is what swaps which level means night. ' +
					'If the filter in this camera has two coils, assign the closing ' +
					'coil as well: on its own, one coil of a pair is left ' +
					'carrying current for as long as the camera stays in that ' +
					'position.',
				fix: 'nightMode',
			});
		}

		// The switch that only means something in the mode above. Someone who
		// turns it on with both coils assigned has changed nothing and has no
		// way to find that out — the field carries no description on a majestic
		// that predates one, and even with it a settings page cannot say
		// whether THIS camera is in the mode. Reported here, where it can, and
		// it is where the reporter's own question gets its answer: the pad that
		// drives a single-pad filter goes on the opening coil (#273).
		if (on(nm.irCutSingleInvert) && pinned && !single) {
			out.push({
				id: 'invert-inert', level: 'info',
				title: '"Single IRcut is inverted" is doing nothing here',
				detail: 'That switch only applies where one pad drives the ' +
					'filter, and both coils are assigned, so majestic pulses ' +
					'the pair and never reads it. To drive the filter from one ' +
					'pad, leave the closing coil unassigned \u2014 the opening ' +
					'coil is the one majestic drives, and this switch then ' +
					'chooses which level means night.',
				fix: 'nightMode',
			});
		}

		// With nothing wired and nothing calibrated, the camera takes the
		// automatic exposure-based mode — an observation, not a fault — and
		// says so in night_mode_source, carried here as sample.src. A SoC that
		// reports no exposure state retires the monitor and says source 0
		// instead, which is a fault and has something to do about it.
		//
		// src is null where no sample has arrived yet, or where the heartbeat
		// is down: that is not knowing, and nothing below speaks from it.
		const senses = has(nm.lightSensorPin) ||
			(has(nm.minThreshold) && has(nm.maxThreshold));
		if (monitor && !senses) {
			const src = sample && sample.src != null ? sample.src : null;
			// Exactly one threshold filled in is a configuration half-finished,
			// and the camera answers it by installing NO light monitor at all —
			// deliberately, rather than falling through to automatic mode and
			// starting to switch a camera whose owner was in the middle of
			// setting something else up. It then reports source 0, which is the
			// same number a camera whose SoC has no exposure to offer reports,
			// and that collision is the bug this branch used to have: it read
			// the 0, blamed the SoC, and told the owner to go and wire a
			// daylight sensor — the opposite of what they needed, on a camera
			// whose exposure gauges were working perfectly (#370).
			//
			// So this is settled from the configuration, which says which of
			// the two it is, before the gauge is consulted at all.
			if (has(nm.minThreshold) !== has(nm.maxThreshold)) {
				// A photocell's rows have names of their own, by direction.
				const adc = lightAdc(nm);
				out.push({
					id: 'threshold-half', level: 'warning',
					title: 'Day/night is set up half-way',
					detail: adc ? 'Only one of the photocell\'s two levels is ' +
						'filled in, and the camera wants both or neither: ' +
						'with one, nothing switches day or night however dark ' +
						'it gets. Fill in "' +
						(has(nm.maxThreshold) ? adc.min : adc.max).title +
						'" as well, or clear "' +
						(has(nm.maxThreshold) ? adc.max : adc.min).title +
						'" to let the camera decide from its own exposure.'
						: 'Only one of the two sensor thresholds is filled ' +
						'in, and the camera wants both or neither: with one it ' +
						'sets up no light monitor at all, so nothing switches ' +
						'day or night however dark it gets. Fill in ' +
						(has(nm.maxThreshold)
							? '"Minimum sensor threshold for day"'
							: '"Maximum sensor threshold for night"') +
						' as well to decide by gain, or clear ' +
						(has(nm.maxThreshold)
							? '"Maximum sensor threshold for night"'
							: '"Minimum sensor threshold for day"') +
						' to hand day/night to automatic mode, which needs no ' +
						'numbers at all.',
					fix: 'nightMode',
				});
			} else if (src === 4) {
				out.push({
					id: 'auto-active', level: 'info',
					title: 'Automatic day/night is watching the exposure',
					detail: (on(nm.adcReadout)
						? 'The photocell on the ADC has no levels set, so '
						: 'No sensor is wired and no thresholds are set, so ') +
						'the camera decides from its own exposure state: night ' +
						'when the sensor runs out of shutter and gain, day when ' +
						'the gain settles back down. Nothing needs calibrating; ' +
						'the thresholds and delays below tune it if the defaults ' +
						'switch too early or too late.',
					fix: 'nightMode',
				});
			} else if (src === 0) {
				out.push({
					id: 'auto-retired', level: 'warning',
					title: 'This camera cannot watch the light by itself',
					detail: 'Automatic day/night is on, but this SoC reports ' +
						'no exposure state to decide from, so it has stood ' +
						'down. Wire a daylight sensor to a GPIO pad and assign ' +
						'it on the map for it to have something to watch.',
					fix: 'nightMode',
				});
			}
			// No third arm. The one that stood here answered a src of neither 0
			// nor 4 by telling the operator their firmware was too old to
			// decide from the exposure — prose for a state the project does
			// not have, since the page and the daemon ship in one image and
			// move together (#377 removed its twin). It was also what an
			// ABSENT src produced, and src is absent whenever no sample has
			// arrived: on the Dashboard that is every camera with automatic
			// mode running, which is how the reporter of #325 got told their
			// working monitor had nothing to watch. An unrecognised source is
			// not knowing, and not knowing has no finding.
		}

		// Three mechanisms decide the same thing and the camera picks one; the
		// controls for all three are on the page together. Saying which set is
		// live matters only when another set is FILLED IN — that is the state
		// in which somebody has told the camera something it is ignoring, and
		// the reporter of #325 was in it: a night gain multiple and both
		// automatic delays set, while a legacy threshold pair kept the wheel.
		//
		// Read off the camera's own source gauge rather than re-deriving the
		// precedence from config, so a build that orders them differently is
		// described correctly instead of confidently.
		// Only where a wired daylight sensor is what decides. A threshold pair
		// (src === 2) used to need saying here because the controls for all
		// three mechanisms were on the page together with nothing marking
		// which one was live. The Legacy settings switch is that marking now:
		// it is on exactly when the camera is deciding on the thresholds, it
		// says so in words, and the automatic controls it displaces are off
		// the page rather than sitting there looking live. Repeating it turned
		// somebody's deliberate choice into a reported fault and advised them
		// to clear the very settings they had just chosen (#325).
		//
		// A sensor pin is the case the switch cannot cover: it outranks BOTH
		// on-screen sets, and nothing else on the page mentions it.
		//
		// The ADC pad (src 3) is NOT that case, though it used to be handled
		// as one. The camera reads the ADC only with both thresholds set —
		// they are what its reading is compared against — so an ADC camera is
		// a threshold camera in other units: the Legacy switch is on, the
		// automatic controls are off the page, and src 2's reasoning above
		// holds word for word. Treated like the pin, it called the very levels
		// the photocell switches at "set but ignored" (OpenIPC/majestic#367),
		// and with those left out it went on naming automatic rows nobody can
		// see, and promised that turning the ADC off would hand day/night to
		// them — when it hands it to the same pair, read as sensor gain.
		if (monitor && sample && sample.src === 1) {
			// What is named has to be what is actually there. The first cut of
			// this said "the automatic gain multiples and the delays beside
			// them" whatever was set, on a path that could fire with no
			// automatic value at all — swapping silence for a confident wrong
			// account of somebody's configuration, which is the fault this
			// finding exists to end rather than to join.
			// The two delays are the sensor's as well on a majestic whose schema
			// says so (sensorDwell(); OpenIPC/majestic#447): it waits them out
			// before the mode follows it, so they are not among what it leaves
			// unused. Only a schema that says the opposite puts them back here;
			// with no schema to ask, nothing is claimed about them.
			const pinDwell = ((opts || {}).dwell || {}).pin;
			const delaysIgnored = pinDwell === false;
			const AUTO_KEYS = ['autoNightGain', 'autoDayGain'].concat(
				delaysIgnored ? ['autoNightDelay', 'autoDayDelay'] : []);
			const autoSet = AUTO_KEYS.some((k) => has(nm[k]));
			const thrSet = has(nm.minThreshold) && has(nm.maxThreshold);
			const shadowed = [];
			if (autoSet) shadowed.push(delaysIgnored
				? 'the automatic gain multiples and delays'
				: 'the automatic gain multiples');
			if (thrSet) shadowed.push('the day and night thresholds');
			// Severity follows intent, not presence. The day gain multiple ships
			// with a default and is seeded on every camera, so finding it set
			// says nothing about what anyone meant;
			// a night gain multiple, or a threshold pair, is somebody having
			// typed something. The row notes mark every ignored control either
			// way — this only decides how loudly the section says it.
			const deliberate = has(nm.autoNightGain) || thrSet;
			if (shadowed.length) {
				out.push({
					id: 'mech-shadowed',
					level: deliberate ? 'warning' : 'info',
					title: 'Some of these settings are not being used',
					detail: 'A daylight sensor is wired, and it decides ' +
						'before anything else here does. ' +
						'That leaves ' + shadowed.join(' and ') +
						' set but ignored' +
						(autoSet && delaysIgnored
							? ', which is why no countdown appears' : '') +
						'. Clearing the daylight sensor pin on the wiring ' +
						'map hands day/night back to the settings here.',
					fix: 'nightMode',
				});
			}
		}

		// Thresholds are compared against isp_again — or, with the light level
		// read from the ADC, against the ADC reading — so min must sit BELOW
		// max to leave a band the camera can idle in, whichever way the pad
		// runs. Equal is not "no hysteresis but workable" — it is the same
		// reading deciding both directions.
		const lo = pin(nm.minThreshold), hi = pin(nm.maxThreshold);
		if (lo !== null && hi !== null && lo >= hi && on(nm.adcReadout)) {
			const adc = lightAdc(nm);
			out.push({
				id: 'thresholds', level: 'warning',
				title: 'The two light levels leave no band between them',
				detail: '"' + adc.min.title + '" (' + lo + ') has to be lower ' +
					'than "' + adc.max.title + '" (' + hi + '). As they are, ' +
					'the photocell decides nothing.',
				fix: 'nightMode',
			});
		} else if (lo !== null && hi !== null && lo >= hi) {
			out.push({
				id: 'thresholds', level: 'warning',
				title: 'Day and night thresholds leave no hysteresis',
				detail: 'The day threshold (' + lo + ') is not below the night ' +
					'threshold (' + hi + '), so there is no band between switching ' +
					'to night and switching back. Expect the camera to oscillate ' +
					'at dusk.',
				fix: 'nightMode',
			});
		}

		// The lamp's own mode, same shape as the filter's: wiring kept,
		// nothing driven, said once as an observation.
		if (mode(nm.backlight) === 'off' &&
			(has(nm.backlightPin) ||
				[nm.irLightPwmChannel, nm.whiteLightPwmChannel]
					.some((c) => c && c !== 'none'))) {
			out.push({
				id: 'light-parked', level: 'info',
				title: 'The camera light is switched off',
				detail: 'Its wiring stays configured, but night mode leaves ' +
					'it dark until "Camera light" is set back to auto, ' +
					'where night lights it, or manual, where you do.',
				fix: 'nightMode',
			});
		}

		// ── the configuration, before anything has been observed ────────────
		//
		// These need no sample, no clock and no history, which is the whole
		// point of them: they are true the instant the page loads, on a
		// camera nobody has been watching. Everything below this waits for
		// evidence, and the fault they describe produces plenty of evidence —
		// it just produces it at a distant camera with nobody looking.
		//
		// The shape they catch, on a gk7205v300 + IMX335 with automatic
		// day/night and a five-second delay each way: a night gain multiple
		// of 1, a well-lit scene sitting at 1.0x gain with the exposure well
		// under its ceiling, and the filter driven back and forth on a
		// 45 s cycle — autoDayDelay x8, the anti-flap penalty at its
		// ceiling, plus autoNightDelay. Reproducible from those settings on
		// any camera; nothing about the scene is needed.
		const nightGain = pin(nm.autoNightGain);
		// Only under the automatic monitor. With a pin, a threshold pair or
		// the ADC deciding, these keys are inert, and warning about a setting
		// that is not running sends someone to fix the wrong thing.
		//
		// Asked of the camera first, and the config only when the camera has
		// not answered. Which mechanism is live is the camera's to say — the
		// same rule the settings page states for the notes it puts under
		// these very fields — and it is not fully reconstructable from here:
		// the ADC source has no control on this page at all, so a config-only
		// test cannot name it and would read a camera on its light sensor pad
		// as running on gain.
		//
		// The fallback is not dropped, because the whole value of these two
		// findings is that they need nothing observed: a daemon too old to
		// publish the source gauge, or a page in the two seconds before its
		// first heartbeat, still gets an answer. It is just the weaker one,
		// and it errs the only safe way — silent when it cannot tell.
		const srcSaid = sample && typeof sample.src === 'number';
		const gainDecides = srcSaid
			? sample.src === SRC_AUTO
			: monitor && !has(nm.lightSensorPin) &&
				!(has(nm.minThreshold) && has(nm.maxThreshold));
		if (gainDecides && nightGain !== null && nightGain < NIGHT_GAIN_FLOOR) {
			out.push({
				id: 'nightgain-tautology', level: 'danger',
				title: 'Night is set to trigger at any brightness',
				detail: '"Gain multiple that means night" is ' + nightGain +
					'x, and ' + NIGHT_GAIN_FLOOR + 'x is the lowest setting ' +
					'that can ever be false — a sensor never reports less ' +
					'than 1x gain. So the camera switches back to night a few ' +
					'seconds after every day, in any light, and keeps doing ' +
					'it. This is not a tuning problem: raising the delays ' +
					'only makes the cycle slower. Set it to ' +
					NIGHT_GAIN_FLOOR + ' or more, or clear it and let the ' +
					'camera decide for itself.',
				fix: 'nightMode',
			});
		}

		// A value the camera accepted only because nothing on the file path
		// checks. The form refuses these and the API rejects them, so a
		// camera carrying one was edited by hand.
		//
		// Both keys belong to the automatic monitor, so whether the camera is
		// actually RUNNING on the value depends on which mechanism won — and
		// a flat "it is being used as written" on a camera whose gains are
		// shadowed by a pin contradicts the note the settings page puts under
		// the same field. Said either way, because the value is wrong either
		// way and bites the moment the other mechanism is cleared; what
		// changes is the tense.
		Object.keys(RANGES).forEach(function (key) {
			const v = pin(nm[key]);
			if (v === null) return;
			const said = ((opts || {}).ranges || {})[key] || RANGES[key];
			const lo = said[0], hi = said[1];
			// Integers, both of them. A hand-edited 2.5 sits inside the
			// bounds and is still not a value the form or the API would
			// take, so bounds alone would let it through in silence — and it
			// is exactly the shape a hand edit takes.
			if (v >= lo && v <= hi && Number.isInteger(v)) return;
			const what = !Number.isInteger(v)
				? 'is not a whole number, which this setting requires'
				: 'is outside the ' + lo + '–' + hi + ' it accepts';
			out.push({
				id: 'range-' + key, level: 'warning',
				title: 'A day/night setting is not one the camera accepts',
				detail: 'nightMode.' + key + ' is ' + v + ', which ' + what +
					'. ' + (gainDecides
						? 'The camera is running on it as written'
						: 'It decides nothing while another mechanism is in ' +
							'force, but would be used as written if ' +
							'automatic day/night took over') +
					'. Only the file skips this check, so it was edited by ' +
					'hand rather than set here.',
				fix: 'nightMode',
			});
		});

		// Not while the filter is parked. This says the camera is yours to
		// drive instead of dusk's, and a filter set to off is nobody's to
		// drive — the daemon refuses to move it, which is why the filter test
		// stands down on it and the Live tab's toggle is disabled. Without the
		// term it landed beside "The IR-cut filter is switched off" and told
		// the reader the API was a way out of it (#555). The runtime check
		// below already excludes parked for the same reason.
		if (driveable && !monitor && !ircutParked) {
			out.push({
				id: 'manual-only', level: 'info',
				title: 'Day/night switching is manual',
				detail: 'The filter is wired but Automatic day/night is off, so ' +
					'nothing moves it at dusk. That is a valid setup for a ' +
					'camera driven over the API; it is a fault if you expected ' +
					'the camera to switch itself.',
				fix: 'nightMode',
			});
		}

		// The two runtime checks below only mean anything while the monitor is
		// driving. With it off, every switch on the Live tab is manual and a
		// deliberate disagreement — filter open in daylight to check an IR
		// lamp, say — is exactly what someone might be doing right now.
		// A parked filter cannot follow the monitor, so the disagreement the
		// conflict finding convicts on is the expected state, not a fault.
		if (monitor && driveable && !ircutParked && known(sample)) {
			// And a filter told not to follow day/night is not merely allowed
			// to disagree with it — disagreeing is the setting working. The
			// camera goes to night, the filter stays where its owner put it,
			// and the gauges differ for as long as that lasts, which is for
			// ever. Convicting on it would make the one configuration that
			// asks for this unusable.
			if (ircutFollows && !agrees(sample) && track.conflictS >= CONFLICT_S) {
				out.push({
					id: 'conflict', level: 'danger',
					title: 'Night mode and the IR-cut filter disagree',
					detail: 'Automatic day/night says it is ' +
						(sample.night ? 'night' : 'day') + ', but the filter has ' +
						'been in the ' + (sample.ircut ? 'night (open)' : 'day (closed)') +
						' position for ' + Math.round(track.conflictS) + 's. The ' +
						'monitor drives both, so they should not differ — which ' +
						'pads are connected is the first thing to check.',
					fix: 'nightMode',
				});
			}
			// Two ways to know the camera is hunting, and the camera's own is
			// strictly better wherever it exists.
			//
			// track.flips is counted HERE, in this browser, from the moment
			// this page loaded. It can only see a flap somebody is already
			// watching: at the 45 s cycle measured in the lab, three flips is
			// two minutes of sitting on this page, and at one flip every ten
			// minutes — still hundreds of coil pulses a week, still fatal to
			// the filter — it is half an hour. Nobody does that to a camera on
			// a pole in another town, which is how a board flapped for hours
			// without anyone noticing.
			//
			// night_flips_1h is counted by the daemon, which is the only
			// observer that is always there, over an hour rather than five
			// minutes, and it is already true when the page opens. The tracker
			// stays as the fallback for a camera too old to publish it.
			const camFlips = sample && typeof sample.flips1h === 'number'
				? sample.flips1h : null;
			const hunting = camFlips !== null
				? camFlips >= CAM_FLIPS_1H : track.flips >= HUNT_FLIPS;
			if (hunting) {
				// A configuration that can never settle is not a scene
				// problem, and the advice for the two is opposite: sitting
				// out a passing lamp is the fix for one and makes the other
				// slower without making it stop. Where the config finding
				// above has already named the cause, this says what is
				// happening and leaves the explanation to it — the same rule
				// the Dashboard applies to its no-video banner.
				const explained = out.some(f => f.id === 'nightgain-tautology');
				const count = camFlips !== null
					? camFlips + ' switches in the last hour, counted by the ' +
						'camera itself'
					: track.flips + ' switches in the last ' +
						(HUNT_WINDOW_S / 60) + ' minutes';
				out.push({
					// Rising to danger on the camera's own count: this is a
					// latching solenoid being driven through its whole travel
					// several times an hour, which is wear, not a nuisance.
					id: 'hunting',
					level: camFlips !== null && camFlips >= CAM_FLIPS_1H
						? 'danger' : 'warning',
					title: 'The camera keeps switching between day and night',
					detail: count + '. ' + (explained
						? 'The IR-cut filter is a latching solenoid and this ' +
							'is wearing it out. Fix the setting above and it ' +
							'stops.'
						: (sample && sample.src === SRC_AUTO
							? stretched(nm, sample) +
								'Something in view is moving the light on and off — ' +
								'a security lamp, headlights, a sign. Raising ' +
								'"Seconds of brightness before day" and "Seconds ' +
								'of darkness before night" makes the camera sit ' +
								'each one out.'
							: 'Widen the gap between the day and night thresholds ' +
								'so dusk cannot sit on the boundary.')),
					fix: 'nightMode',
				});
			}
		}

		const rank = { danger: 3, warning: 2, info: 1 };
		return out.sort((a, b) => rank[b.level] - rank[a.level]);
	}

	// Watches the day/night pair over time so diagnose() can stay pure. The
	// clock is passed in and must be monotonic (performance.now), never the
	// camera's node_time_seconds: that gauge steps when NTP corrects it, and a
	// step would read as a flurry of switches.
	function tracker() {
		let flips = [];
		let last = null;
		let conflictAt = null;
		let openRun = 0;
		return {
			// Consecutive frames that looked open. Anything else — an ordinary
			// coloured frame, or one too dark to judge — resets the run rather
			// than merely failing to extend it: a picture that stopped agreeing
			// is not a picture that still agrees a bit.
			picture: function (l) {
				openRun = (l === 'open') ? openRun + 1 : 0;
				return openRun;
			},
			// `watch` is whether a disagreement means anything right now — false
			// while the filter is not following day/night, where differing IS
			// the setting working. Not merely un-reported: the clock must not
			// RUN, or turning following back on would hand the finding an hour
			// of disagreement that was legitimate while it accrued, and the
			// sentence would state a duration that was never a fault.
			// Flips are counted either way: a camera swinging between day and
			// night is doing that whatever the filter follows.
			push: function (sample, nowS, watch) {
				// An unreachable camera is not a camera holding still. Returning
				// zeroes without forgetting what came before let the next good
				// sample bill the whole offline gap as one continuing
				// disagreement, and a state that differed across the gap counted
				// as a switch that was never seen. Nothing observed, nothing
				// carried: the run starts again from the first sample back.
				if (!known(sample)) {
					last = null;
					conflictAt = null;
					flips = [];
					return { flips: 0, conflictS: 0 };
				}
				const night = sample.night | 0;
				if (last !== null && last !== night) flips.push(nowS);
				last = night;
				flips = flips.filter(t => nowS - t <= HUNT_WINDOW_S);

				// Timed from when the disagreement STARTED, not counted in
				// samples: the heartbeat backs off and skips ticks on a busy
				// camera, so a sample count is not a duration.
				if (agrees(sample) || watch === false) conflictAt = null;
				else if (conflictAt === null) conflictAt = nowS;

				return {
					flips: flips.length,
					conflictS: conflictAt === null ? 0 : nowS - conflictAt,
				};
			},
		};
	}

	// ---------------------------------------------------------------------
	// The picture
	// ---------------------------------------------------------------------

	// Pixels darker than this carry no usable colour, and pixels this bright
	// are at or near clipping, where the ratio below is meaningless.
	const DARK = 15, CLIP = 247;
	// BOTH statistics drift toward "an open filter" as the light goes away,
	// and neither drifts back, so an unlit frame is the one place they must
	// not be allowed to answer at all.
	//
	// The magenta excess is normalised by the pixel's own brightness, so a
	// FIXED channel offset — black-level residue with the white-balance gains
	// on top of it — says something different at each end of the range. Three
	// counts between (R+B)/2 and green clears the 0.15 bar at a luminance of
	// 20; at 80 it takes twelve. The same imbalance is a magenta frame in the
	// dark and is nothing at all in daylight. And green is the minimum
	// wherever red and blue carry the larger white-balance gain, which in a
	// frame made of amplified noise is essentially every pixel: measured on
	// one daylight frame from an hi3516ev300 with the filter CLOSED, green is
	// the valley in 0.001 of the pixels above luminance 96 and in 0.426 of
	// those below 16 — the same frame, either end of its own histogram.
	//
	// So a pixel has to carry real signal before its channel order means
	// anything, and enough of the frame has to carry it before the percentile
	// is about the frame. Measured over daylight and indoor scenes on three
	// cameras, the share of the sample at or above LIT ran 0.62 to 0.99, and
	// an open filter in daylight 0.99; the two verdicts are unchanged by the
	// floor. A picture a person would call black does not come near it.
	//
	// This is not the brightness gate the finding above refuses to make. That
	// one would ask the scene how dark it is, and auto-exposure makes that
	// unanswerable — a correctly exposed midnight frame and a correctly
	// exposed noon frame have the same mean by construction. Auto-exposure is
	// exactly what makes THIS question answerable: it lifts any scene it can
	// reach to its target, so a frame still sitting under the floor is one the
	// camera could not lift, and that is the frame whose colour is its own
	// noise. The question is whether there is a picture here to take a
	// statistic of, which is the precondition of the statistics rather than a
	// claim about the hour.
	const LIT = 48, MIN_LIT = 0.5;
	// The sample is a thumbnail, not the frame: these are statistics, and
	// 160x90 is 14,400 pixels, plenty for a percentile and small enough that
	// neither the decode nor the readback is felt on a 5s poll.
	const SW = 160, SH = 90;

	// Two statistics over an RGBA buffer, as getImageData hands it over.
	//
	// gmin  — the fraction of usable pixels where green is the MINIMUM channel.
	//         With the filter open, near-infrared rides through the Bayer dyes
	//         into all three channels and the daylight colour matrix then
	//         amplifies what is left, and green ends up the valley in
	//         essentially every pixel. Measured on a paired capture of one
	//         scene: 1.000 open, 0.03-0.07 closed.
	// mex25 — magenta excess ((R+B)/2 - G, normalised by brightness) at the
	//         25th percentile. The percentile rather than the mean is what
	//         makes it a statement about the WHOLE frame rather than about its
	//         loudest part: it only crosses into positive once magenta covers
	//         three quarters of the picture, and gmin holds the range above
	//         that, so between them a magenta OBJECT has to fill nine tenths
	//         of the frame before the pair fires — at which point the frame is
	//         a magenta frame. A warm cast cannot do it at any strength:
	//         sunset and tungsten are R>G>B monotone, and green is never the
	//         valley in a monotone ramp.
	// lit   — the share of the WHOLE sample bright enough for either of those
	//         to be about a picture rather than about a noise floor. It is a
	//         share and not a count because it is the frame it describes: the
	//         count it replaced was 200 against a 14,400-pixel sample, so a
	//         frame 98.6% of which was under the dark floor could still reach
	//         a verdict on the 1.4% that was not — the thing its own comment
	//         said must never happen (#492).
	function stats(data, w, h) {
		const n = w * h;
		const vals = new Float64Array(n);
		let k = 0, valley = 0, lit = 0;
		for (let i = 0; i < n; i++) {
			const p = i * 4, r = data[p], g = data[p + 1], b = data[p + 2];
			const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
			if (mx >= LIT && mx < CLIP) lit++;
			if (mx <= DARK || mx >= CLIP) continue;
			const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
			if (g <= mn) valley++;
			const lum = (r + g + b) / 3;
			vals[k++] = ((r + b) / 2 - g) / (lum > 1 ? lum : 1);
		}
		const share = n ? lit / n : 0;
		if (!k) return { n: 0, lit: share, gmin: 0, mex25: 0 };
		const a = Array.prototype.slice.call(vals.subarray(0, k))
			.sort(function (x, y) { return x - y; });
		return { n: k, lit: share, gmin: valley / k, mex25: a[Math.floor(k * 0.25)] };
	}

	// Both conditions, never either alone. A night frame under colorToGray is
	// R=G=B, which satisfies "green is the minimum" in every pixel and would
	// fire gmin on its own; its magenta excess is 0, which is what stops it.
	function irLook(st) {
		return st.lit >= MIN_LIT && st.gmin >= 0.90 && st.mex25 >= 0.15;
	}
	// An ordinary coloured frame: green is the valley in only a minority of
	// pixels, which no amount of warm cast produces (a sunset is R>G>B, and
	// green is never the valley in a monotone ramp).
	function colourLook(st) {
		return st.lit >= MIN_LIT && st.gmin < 0.6;
	}
	// The three answers a frame can give, including "I cannot tell" — which is
	// what an unlit scene, a lens cap and a mid-swing capture all return.
	function look(st) {
		if (irLook(st)) return 'open';
		if (colourLook(st)) return 'colour';
		return 'none';
	}

	// A decoded <img>/<video> to a look, via the same downscale the probe uses.
	// Reads an element that is already on the page, so the passive check costs
	// no fetch, no session slot and no camera-side work at all.
	function lookAt(src) {
		try {
			const c = document.createElement('canvas');
			c.width = SW; c.height = SH;
			const ctx = c.getContext('2d');
			ctx.drawImage(src, 0, 0, SW, SH);
			return look(stats(ctx.getImageData(0, 0, SW, SH).data, SW, SH));
		} catch (e) {
			// A frame that cannot be drawn (mid-teardown, a zero-sized element,
			// a tainted canvas) is not a frame that says anything.
			return 'none';
		}
	}

	// ---------------------------------------------------------------------
	// Tier 3 — drive it and watch
	// ---------------------------------------------------------------------

	// `day` is the frame captured with majestic in its day position (metrics
	// reporting ircut_enabled 0), `other` the frame after toggling. Four
	// outcomes, and the fourth is the one that keeps this honest: a filter that
	// moves in the dark changes nothing a camera can see, and a camera is never
	// convicted on a test that could not look.
	// WHY A FILTER THAT WILL NOT MOVE IS OFTEN A CONFIGURATION, NOT A WIRE.
	// With two coils assigned the camera pulses the pair and then puts BOTH
	// PADS LOW again — read them after any transition, day or night, and that
	// is what they say. On a filter with two windings that is the brake: it
	// holds the mechanical position at zero current, which is the whole point.
	// It is wrong for a board where one pad's LEVEL is the position, because
	// both-low then parks such a filter wherever a low pad puts it, whichever
	// direction was asked for. Day and night settle in the same place, and the
	// test sees one picture twice.
	//
	// That is a reporter's camera, and every symptom followed from it: night
	// looked right because the colour killer hid it, day came back magenta,
	// and driving one pad by hand fixed it while the other pad did nothing at
	// all. Sending them to "check which pads the coils are connected to" —
	// which is what this said — pointed at the one thing that was not wrong.
	//
	// So `twoCoil` changes what a stuck filter is told to look at. It is a
	// suggestion with a cheap test attached, not a diagnosis: nothing here can
	// see how many pads the board really has.
	function verdict(day, other, opts) {
		const twoCoil = !!(opts && opts.twoCoil);
		const dOpen = irLook(day), oOpen = irLook(other);
		const dCol = colourLook(day), oCol = colourLook(other);
		// What to go and look at, when nothing the camera did reached the
		// filter. Shared by both stuck verdicts, which differ only in what the
		// picture looked like while it was not moving.
		const chase = twoCoil
			? 'Both coils are assigned, so the camera pulses the pair and then ' +
				'releases both pads. That is right for a filter with two ' +
				'windings and wrong for a board where one pad’s level ' +
				'holds the position — the release parks that kind wherever ' +
				'a released pad leaves it, whichever way you asked. Drive the ' +
				'second pad by hand: if the picture does not change, this board ' +
				'has one, and clearing the closing coil on the pin map makes the ' +
				'camera hold a level instead of pulsing a pair.'
			: 'Check which pad the coil is connected to.';
		if (dCol && oOpen) return {
			id: 'ok', level: 'ok',
			title: 'The IR-cut filter is wired correctly',
			detail: 'Closing it gave a normally coloured picture and opening it ' +
				'gave the magenta one, which is the right way round.',
		};
		if (dOpen && oCol) return {
			id: 'inverted', level: 'danger',
			title: 'The IR-cut filter is wired backwards',
			detail: 'The picture goes magenta in the DAY position, so the filter ' +
				'opens when it should close. Swap the two coils on the pin map. ' +
				'On a board with only one coil pad, turn on "Single IRcut is ' +
				'inverted" instead.',
		};
		if (dOpen && oOpen) return {
			id: 'stuck-open', level: 'danger',
			title: 'The filter did not move — it is stuck open',
			detail: 'Both positions gave a magenta picture, so nothing the ' +
				'camera did reached the filter. ' + chase,
		};
		if (dCol && oCol) return {
			id: 'stuck-closed', level: 'warning',
			title: 'The filter did not move — it is stuck closed',
			detail: 'Both positions gave the same coloured picture. Daylight ' +
				'will look right and night will be almost black on a camera ' +
				'lit by infrared, because the filter goes on blocking exactly ' +
				'the light the illuminator emits; a white-light illuminator is ' +
				'not affected. ' + chase,
		};
		return {
			id: 'unclear', level: 'info',
			title: 'Not enough light to tell',
			detail: 'Neither frame carried enough colour to judge — this test ' +
				'reads the filter off a daylight picture, so run it in daylight, ' +
				'with the lens seeing the scene.',
		};
	}

	// The sequence, with its I/O injected so the ordering can be tested without
	// a camera. `io.snap()` resolves to a stats object, `io.toggle()` flips the
	// filter, `io.state()` reads where the filter is RIGHT NOW, `io.wait(ms)`
	// settles.
	//
	// Two things here are about not lying rather than about working.
	//
	// WHERE IT STARTED is read from the camera, not from whatever the 2s
	// heartbeat last published. Which capture is the day one depends on it, so
	// a stale or absent sample does not produce a slightly-off label — it
	// silently swaps the two frames and reports correct wiring as backwards.
	//
	// WHETHER IT GOT BACK is part of the answer. The restore used to be
	// swallowed so that its failure could not replace the verdict; but a test
	// that moved the filter, failed to put it back, and then said "wired
	// correctly" has left a camera magenta in daylight — precisely the fault
	// this feature exists to find. The verdict is still returned, with
	// `restored: false` beside it, and the caller has to say so.
	// TWO FRAMES CANNOT TELL A STUCK FILTER FROM A CAMERA THAT HAS LOST TRACK OF
	// IT, and the difference is the whole verdict. `io.state()` is the daemon's
	// record of where the filter is, and it is a record rather than a
	// measurement: nothing on the camera can see the filter. Change which pads
	// the coils are on and that record survives, describing a position reached
	// under the old assignment — so the next drive to the "other" position can
	// put the pads exactly where the filter already is, nothing moves, and both
	// captures come back identical. Reported as "stuck", on correct wiring and a
	// working filter, with advice pointing at the one thing that is not wrong.
	//
	// Reproduced on an hi3516ev300 wired 11 opening / 10 closing: drive the pads
	// open by hand while the daemon still says day, run the test, and it answers
	// "The filter did not move — it is stuck open. Both positions gave a magenta
	// picture, so the pulse is not reaching the solenoid."
	//
	// One more trial separates them, and the parity is the elegant part. Two
	// agreeing frames are followed by a second toggle:
	//
	//   it moves     the filter was fine and the record was out of step. The
	//                drive has just put the two back IN step, so the second and
	//                third frames are honestly labelled and give a real verdict.
	//   it does not  nothing the daemon does reaches the filter. Stuck, as said.
	//
	// And an even number of toggles leaves the daemon's record where it began
	// while the filter now genuinely matches it — so that path wants no restore
	// at all, where the ordinary one-toggle path does. Hence a count rather than
	// a flag: the restore is owed on an odd number of moves and on no other.
	// `opts` carries what the CONFIGURATION says, which the pictures cannot:
	// {twoCoil} is whether both coils are assigned, and it only ever changes
	// what a stuck filter is told to go and look at. Passed in rather than read
	// here, because this file is given its world and does not fetch one.
	function probe(io, startIrcut, opts) {
		const settle = io.settleMs || 1500;
		let toggles = 0;
		const step = (s) => { if (io.onStep) io.onStep(s); };

		const restore = () => {
			if (toggles % 2 === 0) return Promise.resolve(true);
			step('restore');
			return io.toggle().then(() => true, () => false);
		};

		// `resynced` is not a detail of how the answer was reached — it is the
		// answer to a second question the caller has to pass on, because the
		// camera was lying about where its filter was and has only just stopped.
		const done = (v, day, other, resynced) =>
			restore().then((ok) => ({
				verdict: v, day: day, other: other, restored: ok,
				resynced: !!resynced,
			}));

		const where = io.state
			? Promise.resolve().then(io.state).catch(() => null)
			: Promise.resolve(null);

		return where.then((live) => {
			// The live reading wins; the caller's guess is the fallback for a
			// camera that cannot answer.
			const start = (live === null || live === undefined) ? startIrcut : live;
			return Promise.resolve()
				.then(() => { step('first'); return io.snap(); })
				.then((first) => {
					step('toggle');
					return io.toggle()
						.then(() => { toggles++; return io.wait(settle); })
						.then(() => { step('second'); return io.snap(); })
						.then((second) => ({ first: first, second: second }));
				})
				.then((pair) => {
					// Which of the two was the day position depends on where the
					// filter started, not on the order they were captured in.
					const day = start ? pair.second : pair.first;
					const other = start ? pair.first : pair.second;
					const v = verdict(day, other, opts);
					// Anything but two agreeing frames is already decided: the
					// filter demonstrably moved, or neither frame said enough to
					// judge and a third would not either.
					if (v.id !== 'stuck-open' && v.id !== 'stuck-closed')
						return done(v, day, other);

					step('again');
					return io.toggle()
						.then(() => { toggles++; return io.wait(settle); })
						.then(() => { step('third'); return io.snap(); })
						.then((third) => {
							// A DIFFERENCE IS NOT MOVEMENT UNLESS BOTH FRAMES
							// SAY SOMETHING. look() maps a frame it cannot read
							// — too dark, too few usable pixels, caught
							// mid-swing — to 'none', and 'none' differs from
							// 'open' without telling us anything at all.
							// Counting that as movement would claim the filter
							// works and the record is back in step on the
							// strength of a frame nobody could read, which is
							// the one thing this whole file refuses to do.
							//
							// Both frames reaching this point: `second` is
							// always decisive, because the branch is only
							// entered when the first two agreed AND agreed on a
							// verdict, which needs both readable. So only the
							// third can be 'none'.
							const decisive = look(third) !== 'none';

							// Two readable frames that agree, taken either side
							// of opposite drives. Nothing a record-keeping error
							// can produce — the filter is stuck, as said.
							if (decisive && look(third) === look(pair.second))
								return done(v, day, other);

							// Labelled by a gauge that is telling the truth
							// again: the drive that produced `third` put the
							// record back in step, so `second` sits at the
							// position opposite to `start` and `third` at
							// `start`.
							const d2 = start ? pair.second : third;
							const o2 = start ? third : pair.second;
							// An unreadable third frame drops through here too,
							// and lands on 'Not enough light to tell' by
							// construction, since verdict() needs both sides to
							// say something. That is the honest answer: the two
							// agreeing frames cannot mean 'stuck' any more —
							// the assumption behind that reading is exactly what
							// this trial exists to test — and the trial came
							// back unreadable. What must NOT follow is the
							// resync claim, hence the flag rather than a
							// constant.
							return done(verdict(d2, o2, opts), d2, o2, decisive);
						});
				})
				// A trailing catch, NOT the second argument of the .then above.
				// That form only sees rejections from the stages BEFORE it, and
				// the extra trial now lives inside that handler — so a toggle or
				// a snapshot failing in there sailed straight past the restore
				// and left the filter wherever the last drive put it.
				.catch((err) => restore().then(() => {
					// How many drives actually went out, so the caller can stop
					// asserting where the filter is when it cannot know.
					//
					// The even count is the trap: two drives leave the RECORD
					// where it began, so restore() correctly does nothing — but
					// in the very condition this trial exists for, the first
					// drive moves nothing and the second moves the filter. A
					// third snapshot that then fails leaves it in the opposite
					// physical position. On a camera whose record said night
					// over a closed filter, that is daylight rendered magenta
					// under a sentence promising nothing had moved.
					//
					// Guarded, because a rejection is not required to be an
					// object and assigning to a primitive throws under strict
					// mode — which would replace the real failure with a
					// TypeError about the report of it.
					if (err && typeof err === 'object') err.moves = toggles;
					throw err;
				}));
		});
	}

	// What the camera said when it refused, as an Error a person can act on.
	//
	// majestic answers a snapshot it cannot take with a sentence naming the
	// cause and what to do about it — "the JPEG encoder is not running; check
	// the streamer log — a second video stream and a main stream below sensor
	// resolution can together leave no hardware scaler for it", or the one
	// about isp.suspendWhenIdle having stopped the sensor. All of it used to
	// be thrown away for `new Error('HTTP ' + r.status)`, so the filter test's
	// only failure message on such a camera was "HTTP 503": true, useless, and
	// indistinguishable from the camera being off.
	//
	// The body is HTML, so the sentence is what follows the heading — taking
	// the whole text would repeat the status line back. Everything here is
	// defensive about a body that is not majestic's at all (a proxy's error
	// page, a captive portal): anything that does not reduce to one plain
	// sentence of sane length falls back to the status code, and the tags are
	// stripped rather than parsed because this string is going into
	// textContent and must never be markup again.
	const REFUSAL_MAX = 400;
	function refusal(r) {
		const code = new Error('HTTP ' + r.status);
		code.status = r.status;
		return r.text().then((body) => {
			const after = String(body || '').split(/<\/h1>/i).pop();
			const text = after.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
			if (!text || text.length > REFUSAL_MAX) return code;
			const e = new Error(text);
			e.status = r.status;
			// Kept apart from the message so a caller can say the camera's
			// words in its own sentence rather than appending them to one.
			e.reason = text;
			return e;
		}, () => code);
	}

	// Browser-side glue: a JPEG URL to a decoded frame's statistics.
	function snapshot(url) {
		// Through apiFetch and a blob, never Image.src, for the reason the
		// dashboard's snapshot poller gives: a same-origin request that can be
		// answered 401 has to ride the shared pair (the X-Requested-With
		// declaration plus the login redirect), or an expired session answers
		// this with the native Basic prompt that machinery exists to prevent.
		// The cache-buster is what makes the second capture a second capture.
		const bust = url + (url.indexOf('?') < 0 ? '?' : '&') + '_=' + Date.now();
		return window.apiFetch(bust, { cache: 'no-store', credentials: 'same-origin' })
			// Tagged, so a caller can tell "this camera cannot produce a still"
			// from the other two things the probe talks to and act on it. Said
			// here rather than in refusal(), which knows nothing about what was
			// being asked for.
			.then(r => (r.ok ? r.blob() : refusal(r).then((e) => {
				e.snapshot = true;
				return Promise.reject(e);
			})))
			.then(blob => new Promise(function (resolve, reject) {
				const obj = URL.createObjectURL(blob);
				const img = new Image();
				const bin = (fn) => function () {
					// One revoke on either path: leaking a blob per capture
					// would be a slow leak on a page someone leaves open.
					URL.revokeObjectURL(obj);
					fn();
				};
				img.onload = bin(function () {
					try {
						const c = document.createElement('canvas');
						c.width = SW; c.height = SH;
						const ctx = c.getContext('2d');
						ctx.drawImage(img, 0, 0, SW, SH);
						resolve(stats(ctx.getImageData(0, 0, SW, SH).data, SW, SH));
					} catch (e) { reject(e); }
				});
				img.onerror = bin(function () { reject(new Error('snapshot could not be decoded')); });
				img.src = obj;
			}));
	}

	// What the light-monitor panel should show for the current sample: the
	// value to chart, the threshold bands to shade behind it, and the one
	// sentence that says what the monitor is doing right now. Pure — the
	// gauges arrive in `v` (the heartbeat's metric map) and the config in
	// `nm` — so the countdown arithmetic and the band construction are
	// testable without a camera at dusk.
	//
	// `chart` says whether there is a continuous value to plot. It is false
	// for every state that has nothing to draw — the switch off, a wired
	// daylight sensor (light or dark and nothing in between), an ADC pad whose
	// reading is never published, a monitor that stood down, an older daemon
	// that says nothing about what it watches. Those used to return null,
	// which took the whole block off the page, so the panel existed only in
	// the two configurations that draw a graph. The reporter of #325 searched
	// a camera in none of them for a section naming the very switch they were
	// being asked to turn on, found it in two hints, and concluded the feature
	// had not shipped for their SoC. A sentence is not a graph, but it is an
	// answer, and it is beside the switch.
	//
	// The local clock behind the countdown, kept here rather than in the page
	// so that it can be driven by a fake one. Two moments, and conflating them
	// is what makes this subtle:
	//
	//   `seen`   the last time the camera ANSWERED. Past `staleS` of silence
	//            the projection stops: a failed poll leaves the last sample
	//            standing, and ageing that one walks the countdown to zero and
	//            announces a switch on behalf of a camera that has gone away.
	//   `anchor` the last time its answer CHANGED. The streak gauge is coarse
	//            — a second on one board, five on another — and the heartbeat
	//            polls every two, so most polls during a pending switch repeat
	//            the previous value. Re-anchoring on those throws away the
	//            second just counted and puts the number back UP: 50, 49, 50,
	//            49. The anchor therefore moves only on a reading that differs,
	//            which covers forward progress and a restarted streak alike.
	function projector(staleS) {
		const limit = typeof staleS === 'number' ? staleS : 6;
		let last = null, anchor = 0, seen = 0;
		const differs = (a, b) =>
			a.night_auto_streak_seconds !== b.night_auto_streak_seconds ||
			a.night_auto_pending !== b.night_auto_pending ||
			a.night_auto_dwell_seconds !== b.night_auto_dwell_seconds;
		return {
			// A successful poll. Returns the age to read this sample forward by.
			push: function (v, nowS) {
				if (!v) { last = null; return 0; }
				if (!last || differs(last, v)) anchor = nowS;
				last = v;
				seen = nowS;
				return nowS - anchor;
			},
			// A tick between polls; null when there is nothing honest left to
			// project from.
			age: function (nowS) {
				if (!last || nowS - seen > limit) return null;
				return nowS - anchor;
			},
		};
	}

	// null now means only that the camera has not answered yet.
	//
	// `ageS` is how long ago `v` was sampled. The camera advances its streak
	// counter on its own schedule — a second here, five seconds on the board
	// the reporter of #325 was watching — and the page polls on a third, so a
	// countdown printed straight from the two gauges lurches by whatever the
	// two cadences happen to beat out. Ageing the streak locally makes it fall
	// a second at a time and resync on every sample: the number is still the
	// camera's, read forward by a clock rather than invented.
	// The camera holds day until the exposure has genuinely run out AND the
	// picture is dark with it; below this the veto stands aside. It is the
	// daemon's number, mirrored here only to word the sentence — nothing is
	// decided on this side.
	const LUMA_NIGHT = 128;

	// Whether the two things night waits for are true YET.
	//
	// Uncalibrated, the camera does not decide by gain at all: it waits for
	// the automatic exposure to run out of shutter and gain, and for the
	// picture to be dark with it. This panel named both and then plotted the
	// gain, which can answer neither — so a camera sitting in day with its
	// gain at 22x looked like one ignoring an obvious night, and there was
	// nothing further on the page to read (#370).
	//
	// Silent where the camera does not publish the reading. A missing answer
	// is not a "no", and "it has not run out" about a camera that never said
	// would be the confident wrong answer this panel exists to avoid.
	function runOut(v) {
		if (!v || !('isp_exposureismax' in v)) return '';
		if (!(v.isp_exposureismax > 0)) return ' The exposure has not run out yet.';
		if (!('isp_avelum' in v)) return ' The exposure has run out.';
		return v.isp_avelum < LUMA_NIGHT
			? ' The exposure has run out and the picture is dark with it.'
			: ' The exposure has run out, but the picture is still too bright ' +
				'to call it night (' + v.isp_avelum + ' of 255).';
	}

	// In night the camera is waiting for the OTHER door, and the gain half of
	// it is already the plot. The half that is not is the exposure: while it
	// is still pinned at its ceiling, day cannot come however far the gain
	// falls — so a lamp that has brought the gain down under the day mark can
	// sit there looking like a switch that is refusing to happen.
	//
	// Spoken only while it is the thing in the way. "The exposure is off its
	// ceiling" on every tick of every night is noise, and the chart is already
	// showing what is then actually being waited for. A standing refusal is
	// the thing in the way when there is one, and it is the more specific
	// answer, so it silences this one rather than queueing behind it.
	function stillPinned(v) {
		if (!v || !('isp_exposureismax' in v)) return '';
		return v.isp_exposureismax > 0
			? ' The exposure is still at its ceiling, so day waits whatever ' +
				'the gain does.'
			: '';
	}

	// ── What the last lamp-down check found ────────────────────────────────
	//
	// A night spent under the camera's own illuminator argues for day on every
	// tick: the lamp is most of what the gain is reading. majestic answers that
	// by dropping the lamp for three seconds before it believes a day, and a
	// refusal is the CORRECT outcome for a lit room that is not daylight — but
	// it is invisible here. The gauges go on showing a gain under the day mark
	// and a countdown that never arrives, which reads as a switch that is
	// broken (OpenIPC/majestic-webui#370). The verdict lived in the daemon's
	// log alone until it was published; this is it on the page that sets the
	// thresholds it is about.
	//
	// Absent gauges mean no check has ever completed — no lamp, or a door that
	// does not decide day on the camera's own gain — and then there is nothing
	// to say, which is different from a check that said no.
	const PROBE_REFUSED = 0, PROBE_CONFIRMED = 1, PROBE_UNREADABLE = 2;
	// How long a confirmed day stays worth mentioning. A refusal explains the
	// state the camera is in right now and is said for as long as it stands; a
	// confirmation explains a switch that already happened, and by the middle
	// of the afternoon "the last check found daylight" is just an old sentence
	// taking up the line.
	const PROBE_FRESH_S = 3600;

	// Read as they arrive, and deliberately NOT projected forward the way the
	// countdown beside them is. The projection the countdown uses measures
	// time since the monitor's gauges last CHANGED — the streak only moves on
	// the camera's own tick, which is slower than the poll, so it has to be
	// read forward — and on a settled night those gauges do not change for
	// minutes at a stretch. These two are recomputed by the camera on every
	// scrape, so they are already current: adding that projection to them
	// would age a check by however long the monitor happened to sit still,
	// and floor "looks again in" to nothing while a stand-off was still
	// running. Both are said coarsely enough that a poll period does not
	// show.
	function probeState(v) {
		if (!v || typeof v.night_probe_verdict !== 'number') return null;
		const milli = v.night_probe_gain_milli;
		return {
			verdict: v.night_probe_verdict,
			// -1 is the camera saying it could not read the gain, which is not
			// a gain of nothing.
			gain: typeof milli === 'number' && milli >= 0 ? milli / 1000 : null,
			age: typeof v.night_probe_age_seconds === 'number'
				? Math.max(0, v.night_probe_age_seconds) : null,
			wait: typeof v.night_probe_wait_seconds === 'number'
				? Math.max(0, v.night_probe_wait_seconds) : 0,
		};
	}

	const gainWord = (x) => (x >= 10 ? String(Math.round(x)) : x.toFixed(1)) + 'x';
	// Coarse on purpose, and never zero: these are read while something is
	// being decided somewhere else, and a number that ticks is a number that
	// invites being watched instead of the picture.
	function agoWord(s) {
		if (s < 90) return 'a moment ago';
		if (s < 3600) return Math.round(s / 60) + ' min ago';
		return Math.round(s / 3600) + ' h ago';
	}
	function inWord(s) {
		return s < 90 ? s + ' s' : Math.round(s / 60) + ' min';
	}

	// A wait that can run to hours: "40 s", "25 min", "3 h 10 min".
	function spanWord(s) {
		if (s < 90) return s + ' s';
		const m = Math.round(s / 60);
		if (m < 90) return m + ' min';
		return Math.floor(m / 60) + ' h' + (m % 60 ? ' ' + (m % 60) + ' min' : '');
	}

	// Why the picture is deciding when the camera was told to ask the sun or
	// the clock -- they hand back whenever they cannot answer, and a page
	// that only said "automatic" would read as the setting not having taken.
	// The reasons are night_sun_state's; the clock's one reason is the clock.
	function handBackNote(nm, v) {
		const by = nm.switchBy;
		if (by === 'sun') {
			const st = v.night_sun_state;
			const why = st === 1 ? 'where the camera is has not been said'
				: st === 2 ? 'the camera\'s clock is not set yet'
					: st === 3 ? 'it does not get down to the night angle here tonight'
						: st === 4 ? 'it does not get up to the day angle here today'
							: null;
			return why ? ' The sun is not deciding: ' + why + ', so the picture does.' : '';
		}
		if (by === 'clock') {
			return ' The set times are not deciding — the camera\'s clock is not set ' +
				'yet, or they do not read as times — so the picture does.';
		}
		return '';
	}

	// Under the two NEAR choices: the picture decides, but not a day in the
	// dark hours. Absent gauges say nothing -- the window is then unknown, not
	// open.
	// Said only at night: the window refuses a switch TO day, so a camera
	// still in day under street lights is not being held by it. The count
	// runs from when the camera started, and says so -- not "tonight".
	function windowNote(v, inNight) {
		if (v.night_window_closed !== 1 || inNight !== true) return '';
		const n = v.night_days_refused_total;
		return ' No day until the window around dawn opens' +
			(typeof n === 'number' && n > 0
				? ' — refused ' + n + (n === 1 ? ' time' : ' times') + ' since the camera started.'
				: '.');
	}

	function probeNote(p) {
		if (!p) return '';
		if (p.verdict === PROBE_UNREADABLE) {
			return ' The last check could not read the sensor with the lamp ' +
				'down, so night holds.';
		}
		// A camera that states a verdict without an age is stating half of
		// one. The refusal survives it — it explains the night the camera is
		// in right now, whenever it was reached — but a confirmation is only
		// worth saying while it is fresh, and an unageable one cannot be
		// known to be.
		const when = p.age === null ? '' : ' ' + agoWord(p.age);
		const found = p.gain === null ? '' : ' and found ' + gainWord(p.gain);
		if (p.verdict === PROBE_CONFIRMED) {
			if (p.age === null || p.age > PROBE_FRESH_S) return '';
			return ' The last check dropped the lamp' + when +
				found + ': real daylight.';
		}
		if (p.verdict !== PROBE_REFUSED) return '';
		return ' The last check dropped the lamp' + when + found +
			' — the light in view is the camera\'s own, so night holds' +
			(p.wait > 0 ? '; it looks again in ' + inWord(p.wait) : '') + '.';
	}

	// The two gain multiples' ranges as this camera's schema declares them, for
	// diagnose()'s opts.ranges. A key the schema does not bound is left out.
	function gainRanges(schema) {
		const props = ((((schema || {}).properties || {}).nightMode || {})
			.properties) || {};
		const out = {};
		Object.keys(RANGES).forEach(function (key) {
			const p = props[key] || {};
			if (typeof p.minimum === 'number' && typeof p.maximum === 'number') {
				out[key] = [p.minimum, p.maximum];
			}
		});
		return out;
	}

	// Whether a light sensor of this kind waits out autoNightDelay and
	// autoDayDelay before the mode follows it, as majestic's own schema says:
	// the delays' x-requires lists the sensor as one of the things that puts
	// them in use (true), or says they are unused while it is set (false). A
	// page with no schema to ask gets null, and says nothing either way.
	// `field` is the sensor's key: lightSensorPin, or adcReadout for the ADC.
	// The pin waits them out from OpenIPC/majestic#447, the ADC from
	// OpenIPC/majestic#436; an older majestic's schema says otherwise, and
	// the WebUI can be installed over one (updatewebui).
	function sensorDwell(schema, field) {
		const nmProps = ((((schema || {}).properties || {}).nightMode || {})
			.properties) || {};
		const req = (nmProps.autoNightDelay || {})['x-requires'];
		if (!req || !Array.isArray(req.all)) return null;
		const path = 'nightMode.' + field;
		let named = false;
		for (const c of req.all) {
			if (!c) continue;
			if (c.field === path && c.unset !== false) return false;
			if (Array.isArray(c.any) && c.any.some((x) => x && x.field === path))
				named = true;
		}
		return named;
	}

	// A delay as majestic takes it: whole seconds, 5 to 600. Unset is the
	// default; anything else is no number to print.
	function delayS(v, dflt) {
		if (v === null || v === undefined || v === '') return dflt;
		if (typeof v !== 'number' && typeof v !== 'string') return null;
		const n = Number(v);
		return Number.isInteger(n) && n >= 5 && n <= 600 ? n : null;
	}

	// What a light sensor waits out before the mode follows it, on the pin
	// and the ADC alike: the automatic mode's two delays, at majestic's
	// defaults when unset. Empty when either is not a delay majestic takes.
	function dwellNote(nm) {
		const n = delayS(nm.autoNightDelay, 15), d = delayS(nm.autoDayDelay, 60);
		if (n === null || d === null) return '';
		return 'It switches once the sensor has pointed the other way for ' +
			n + ' s into night or ' + d + ' s back to day; a change shorter ' +
			'than that does not switch it. ';
	}

	// The photocell on the ADC, as the settings page has to describe it: which
	// input it is on, whether it is what decides, and what each of the two
	// levels does. null where the light is not read from the ADC.
	//
	// `nm` may hold the page's own controls, so values arrive as text as well
	// as typed. What decides is the camera's rule: a sensor pin (GPIO 0 is one)
	// comes first, and a pair decides only with the lower level under the
	// upper one. The automatic day/night switch is deliberately not asked: off,
	// nothing decides, and the pair still outranks the exposure once it is on.
	//
	// The levels are named by direction, never by their keys. Those were named
	// for sensor gain, where high is dark; a photocell that reads high in
	// daylight goes to night under the "day" one (#815).
	function lightAdc(nm, schema) {
		nm = nm || {};
		if (!on(nm.adcReadout)) return null;
		const lo = pin(nm.minThreshold), hi = pin(nm.maxThreshold);
		const both = lo !== null && hi !== null;
		const words = adcWords(schema);
		const ch = pin(nm.adcChannel);
		const bright = on(nm.adcInvert);
		const tail = words.unit ? '' : ' In the ADC\'s own units.';
		const level = (night, below) => ({
			title: (night ? 'Night' : 'Day') + (below ? ' below' : ' above') +
				' this reading',
			hint: (night ? 'The camera goes to night'
				: 'The camera comes back to day') + ' once the photocell reads ' +
				(below ? 'under this. Keep it below the other level.'
					: 'over this. Keep it above the other level.') + tail,
		});
		return {
			input: ch === null ? 'ADC' : words.input + ch,
			unit: words.unit,
			both: both,
			decides: both && lo < hi && !has(nm.lightSensorPin),
			min: level(bright, true),
			max: level(!bright, false),
		};
	}

	// What this camera calls an ADC input and what its readings are in. The
	// parts differ -- millivolts on some, raw counts on others -- and the
	// schema says which only in the channel's own text, so that is where it is
	// read. A camera that does not say gets no unit rather than a guess.
	function adcWords(schema) {
		const f = ((((schema || {}).properties || {}).nightMode || {})
			.properties || {}).adcChannel || {};
		const text = (f.hint || '') + ' ' + (f.help || '');
		return {
			input: /\bAIN\d/.test(text) ? 'AIN' : 'ADC ',
			unit: /\bmillivolts?\b/i.test(text) ? 'mV' : '',
		};
	}

	function monitorView(nm, v, ageS, opts) {
		const dwell = (opts || {}).dwell || {};
		const adcUnit = (opts || {}).adcUnit || '';
		nm = nm || {};
		if (!v) return null;
		const src = ('night_mode_source' in v) ? v.night_mode_source : null;

		// An absent night_enabled is a camera whose state is unknown, and an
		// unknown is not a day — the sentence then simply skips the word.
		const inNight = v.night_enabled === 1 || v.night_enabled === true ? true
			: v.night_enabled === 0 || v.night_enabled === false ? false : null;
		const modeWord = inNight === true ? 'Night. '
			: inNight === false ? 'Day. ' : '';

		// Only a camera with a dimmable lamp publishes a duty; a switched
		// lamp gets no invented percentage, and 0 on a dimmer is a real
		// reading (the lamp parked dark), not an absence.
		const duty = v.night_light_duty;
		const lampNote = typeof duty === 'number' && duty >= 0
			? ' Lamp at ' + duty + '%.' : '';

		// A state with no plot: one sentence, no bands, no value.
		const say = (mode, line) => ({
			mode: mode, chart: false, value: null, marks: [],
			line: line, unit: '',
		});

		// The name is the one the switch itself wears on this page. Everything
		// here used to call it "the light monitor", which is what majestic's
		// own hints call it and what nothing on screen is labelled — so the
		// page explained a control using a word the page never printed.
		if (!on(nm.lightMonitor)) {
			return say('off', 'Off — nothing switches this camera between day ' +
				'and night on its own. Turn on Automatic day/night below and ' +
				'this panel says what it is watching.');
		}

		if (src === 4) {
			const dayG = pin(nm.autoDayGain) !== null ? pin(nm.autoDayGain) : 2;
			const nightG = pin(nm.autoNightGain);
			// Each threshold is a rule at its own level rather than a shaded
			// region: the level is the whole fact, and a region's size follows
			// the scale, which is what made the day marker shrink to nothing
			// as the gain rose. Only a threshold that EXISTS gets a line — an
			// automatic camera with no night gain set has no night level to
			// draw, and the sentence says so instead.
			// `side` is where the state lies against its rule, which the
			// legend says in words: day at or under the day gain, night from
			// the night gain up.
			const marks = [{ v: dayG, color: '#2fb673', label: 'day', side: 'below' }];
			if (nightG !== null) {
				marks.push({ v: nightG, color: '#e0a020', label: 'night', side: 'above' });
			}
			const gm = v.night_auto_gain_milli;
			const pend = v.night_auto_pending;
			// A countdown is arithmetic on two gauges; with either missing
			// there is no number to count from, and "switching in 0 s" would
			// be a confident sentence made of nothing.
			const dwell = v.night_auto_dwell_seconds;
			const held = v.night_auto_streak_seconds;
			// Only ever forward, and never past the end: a sample that is
			// somehow stamped in the future must not make the countdown climb,
			// and a monitor whose switch is late must not print a negative.
			// Rounded, not floored. A retell landing 0.9 s after its sample
			// floors to nothing and reprints the number it just printed, so
			// the countdown stutters — 13, 13, 11, 11 — which is the jerk it
			// was meant to remove wearing a smaller amplitude.
			const streak = typeof held === 'number'
				? held + (typeof ageS === 'number' && ageS > 0 ? Math.round(ageS) : 0)
				: null;
			// Bounded by the dwell at the top as well as by zero at the
			// bottom. The countdown is arithmetic on two gauges, and a streak
			// that comes back NEGATIVE — which is what a monotonic-looking
			// "seconds held" turns into the moment the camera's clock is
			// stepped by an NTP correction — makes the subtraction produce a
			// wait LONGER than the one the operator configured. The reporter
			// of #325 was shown 250 s against a 60 s setting. Nothing can be
			// held for less than no time, and nothing can be waited for longer
			// than the dwell, so neither end of that is a reading worth
			// repeating.
			const left = typeof dwell === 'number' && streak !== null
				? Math.max(0, Math.min(dwell, dwell - streak)) : null;
			// With a refusal standing, "switching in 40 s" is a promise the
			// camera has already broken once and will break again: what
			// happens at the end of the dwell is another lamp-down check, and
			// whether it ends the night is the scene's business, not the
			// countdown's. Same number, said as what it is.
			// Only on the way to day. The check stands between this camera
			// and a DAY; night needs no permission from it, and "checking
			// again" under "Dark enough for night" would describe a step that
			// is not in that path at all.
			const probe = probeState(v);
			const refused = !!probe && probe.verdict === PROBE_REFUSED;
			const stands = refused && pend === 2;
			const inLeft = left === null ? '.' :
				(stands ? ' — checking again in ' : ' — switching in ') +
				left + ' s' + (stands ? '.' : ' if it stays.');
			const line = pend === 1
				? 'Dark enough for night' + inLeft
				: pend === 2
					? 'Bright enough for day' + inLeft
					: modeWord + 'Watching the sensor gain' + (
						nightG !== null ? '.'
							// Which door is being waited for is decided by
							// which side the camera is on, and saying the wrong
							// one is worse than saying less: "Night." followed
							// by "night comes when the exposure runs out" reads
							// as a switch that has not happened, on a camera
							// where it has. Where night_enabled is absent the
							// direction is unknown, so the sentence stops at
							// the mechanism and claims neither.
							: inNight === true
								? '; day comes when the gain settles back ' +
									'down.' + (refused ? '' : stillPinned(v))
								: inNight === false
									? '; night comes when the exposure runs ' +
										'out.' + runOut(v)
									: '; night comes when the exposure runs out.');
			return {
				mode: 'auto', chart: true,
				value: gm != null && gm >= 0 ? gm / 1000 : null,
				marks: marks,
				line: line + windowNote(v, inNight) + lampNote + probeNote(probe) + handBackNote(nm, v),
				unit: 'x',
			};
		}

		// Source 3 (ADC) has a chart of its own below rather than sharing this
		// one. It used to have no chart at all, because its reading appeared
		// nowhere — night_mode_source said 3 and that was the whole of it, so
		// the thresholds could only be picked over ssh with the log turned up.
		// It is a separate branch and not another arm of this one because the
		// quantity differs: isp_again plotted under an ADC monitor's caption
		// would be a different measurement wearing its clothes.
		//
		// The `src === null` half is the older daemon that publishes no
		// source, and there the precedence has to be reproduced rather than
		// guessed at: a daylight sensor pin decides BEFORE the thresholds do,
		// so a camera holding both is charting a gauge that is not driving it.
		// Hence the pin test here as well as in its own branch below.
		if (src === 2 ||
			(src === null && !has(nm.lightSensorPin) &&
				has(nm.minThreshold) && has(nm.maxThreshold))) {
			const lo = pin(nm.minThreshold), hi = pin(nm.maxThreshold);
			const marks = [];
			if (lo !== null) marks.push({ v: lo, color: '#2fb673', label: 'day', side: 'below' });
			if (hi !== null) marks.push({ v: hi, color: '#e0a020', label: 'night', side: 'above' });
			// Why there is no countdown here, said where the countdown would
			// have been: a threshold monitor switches on the first check that
			// lands past a threshold, with no dwell to serve out, while
			// automatic mode holds a condition for its two delays first. The
			// reporter of #325 read the missing countdown as a fault in the
			// legacy half, because saying nothing left nothing else to think.
			//
			// Said in one clause rather than three. The first cut of this
			// closed by naming which mechanism the delays belong to, which was
			// explaining the page in the page: the Legacy switch is two rows
			// up and the check interval now says what it is on its own row, so
			// the sentence can state the behaviour and stop (#325).
			//
			// The period is the same "seconds between light checks" both
			// mechanisms are armed from, and majestic floors an unset or zero
			// one at 5 s — so the number here is the one the camera is using,
			// not the one the config happens to hold.
			const period = pin(nm.monitorDelay);
			const everyS = period > 0 ? period : 5;
			return {
				mode: 'thresholds', chart: true,
				value: ('isp_again' in v) ? v.isp_again : null,
				marks: marks,
				line: modeWord +
					'Comparing raw sensor gain (vendor units) against the ' +
					'thresholds. It switches on the first check past one, ' +
					'every ' + everyS + ' s — so there is no countdown.' +
					lampNote + probeNote(probeState(v)),
				unit: '',
			};
		}

		// The sun or the set times, deciding on their own: no reading of the
		// scene to plot, so a sentence -- which, and when the next switch is,
		// from the camera's own countdowns. A countdown the camera did not
		// publish (a white night, a polar day) is left out, not guessed.
		if (src === 5) {
			const e = v.night_sun_elevation_millidegrees;
			// No countdown when day or night is itself unknown: "night in 3 h"
			// would assert the day the sentence left unsaid.
			const next = inNight === true ? v.night_sun_next_day_seconds
				: inNight === false ? v.night_sun_next_night_seconds : null;
			const where = typeof e === 'number'
				? ': it is ' + Math.abs(Math.round(e / 100) / 10) + '° ' +
					(e < 0 ? 'below' : 'above') + ' the horizon'
				: '';
			return say('sun', modeWord + 'The sun decides' + where + '.' +
				(typeof next === 'number' && next >= 0
					? (inNight ? ' Day again in ' : ' Night in ') + spanWord(next) + '.'
					: '') + lampNote);
		}
		if (src === 6) {
			const next = inNight === true ? v.night_clock_next_day_seconds
				: inNight === false ? v.night_clock_next_night_seconds : null;
			return say('clock', modeWord + 'The set times decide.' +
				(typeof next === 'number' && next >= 0
					? (inNight ? ' Day again in ' : ' Night in ') + spanWord(next) + '.'
					: '') + lampNote);
		}

		// A wired photocell is the one door with no reading behind it: the pad
		// is high or low and nothing in between, so the honest answer is which
		// way it is pointing and why there is no line under it.
		if (src === 1 || (src === null && has(nm.lightSensorPin))) {
			return say('sensor', modeWord + 'The daylight sensor decides. It ' +
				'reports light or dark and nothing in between, so there is no ' +
				'reading to plot here.' +
				(dwell.pin === true ? ' ' + dwellNote(nm).trim() : '') + lampNote);
		}
		if (src === 3) {
			const lo = pin(nm.minThreshold), hi = pin(nm.maxThreshold);
			// Which way the pad runs decides which threshold is which, so the
			// labels are read off the camera's own comparison rather than off
			// the two keys' names. A photocell reading high in daylight is
			// night BELOW the lower threshold and day again ABOVE the upper
			// one — the exact reverse of the gain pair those names were
			// written for — so labelling by name would print "day" across the
			// level this camera goes to night at. Either way the lower one has
			// to stay below the upper for there to be a band at all, which is
			// what the hysteresis finding says when it does not.
			const bright = on(nm.adcInvert);
			const DAY = '#2fb673', NIGHT = '#e0a020';
			const marks = [];
			// Whichever state it names, the lower threshold's lies below it
			// and the upper one's above: that is what makes the gap between
			// them a band where neither switch fires.
			if (lo !== null) {
				marks.push({ v: lo, color: bright ? NIGHT : DAY,
					label: bright ? 'night' : 'day', side: 'below' });
			}
			if (hi !== null) {
				marks.push({ v: hi, color: bright ? DAY : NIGHT,
					label: bright ? 'day' : 'night', side: 'above' });
			}
			// Checked at the same period as the gain pair; whether it then
			// waits out the automatic mode's delays is the schema's to say
			// (sensorDwell()). majestic floors an unset or zero period at 5 s,
			// so this is the number in force.
			const period = pin(nm.monitorDelay);
			const everyS = period > 0 ? period : 5;
			// 0 is a real darkness reading on this pad — the pad that prompted
			// all this measured 11 with the sensor covered — so an absent gauge
			// can never be coerced to one. It is absent for the first check on
			// any camera, and absent for GOOD on one whose ADC node answers
			// ioctls but not read(): the camera reports no reading at all
			// rather than a wrong one, and says so in its log. Both look the
			// same from here, so the panel claims no plot it cannot fill —
			// charts.js draws nothing at all until a point is pushed, and an
			// empty frame under a sentence promising a comparison is the same
			// confident silence this whole panel exists to stop.
			const raw = ('night_adc_raw' in v) ? v.night_adc_raw : null;
			return {
				mode: 'adc', chart: raw !== null,
				value: raw,
				marks: raw !== null ? marks : [],
				// The direction is said against the THRESHOLDS rather than
				// against the lines on the plot, because the sentence has to
				// stand on the camera that has no plot.
				line: modeWord +
					'Comparing the light sensor on the ADC pad against the ' +
					'thresholds, in ' + (adcUnit === 'mV' ? 'millivolts'
						: 'the ADC\'s own units') + '. ' +
					(bright
						? 'It reads high in daylight, so night is below the lower '
							+ 'threshold and day again above the upper one. '
						: 'It reads low in daylight, so day is below the lower '
							+ 'threshold and night above the upper one. ') +
					(dwell.adc === true
						? 'It is checked every ' + everyS + ' s. ' +
							dwellNote(nm).trim()
						: dwell.adc === false
							? 'It switches on the first check past one, every ' +
								everyS + ' s — so there is no countdown.'
							: 'It is checked every ' + everyS + ' s.') +
					(raw === null
						? ' Nothing has come back from the pad yet, so there is '
							+ 'nothing to plot.'
						: '') +
					lampNote,
				unit: adcUnit,
			};
		}
		// The monitor is on and the daemon says nothing is driving it. The
		// finding above names the way out; this only says the state — and it
		// has to say the right one, because source 0 has two causes and the
		// configuration is what tells them apart. A half-set threshold pair
		// gets no monitor at all, deliberately, and describing that as a
		// camera with no exposure to watch and no threshold set is wrong twice
		// over on a camera where one plainly is (#370).
		if (src === 0) {
			return say('idle', modeWord + (
				has(nm.minThreshold) !== has(nm.maxThreshold)
					? 'Nothing is deciding: one of the two sensor thresholds ' +
						'is filled in and the camera wants both or neither, so ' +
						'it has set up no light monitor at all.'
					: 'Nothing is deciding: this camera reports no exposure to ' +
						'watch, and no daylight sensor or threshold is set.'
			) + lampNote);
		}
		return say('unknown', modeWord + 'This firmware does not report what ' +
			'the monitor is watching.' + lampNote);
	}

	const api = {
		diagnose: diagnose, tracker: tracker, monitorView: monitorView,
		wired: wired, wiringKey: wiringKey, settledBy: settledBy, follows: follows,
		mode: mode, unfittedOffer: unfittedOffer,
		motorDriven: motorDriven, motorLine: motorLine,
		projector: projector, sensorDwell: sensorDwell, gainRanges: gainRanges, lightAdc: lightAdc,
		stats: stats, irLook: irLook, colourLook: colourLook,
		look: look, lookAt: lookAt,
		verdict: verdict, probe: probe, snapshot: snapshot, refusal: refusal,
		HUNT_WINDOW_S: HUNT_WINDOW_S, HUNT_FLIPS: HUNT_FLIPS,
		CONFLICT_S: CONFLICT_S, PIC_STREAK: PIC_STREAK,
	};
	if (typeof module === 'object' && module.exports) module.exports = api;
	if (typeof window === 'object') window.MajesticIrcut = api;
})();
