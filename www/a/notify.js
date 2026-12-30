/* The line at the top of the notification pages, and the sentences under the
 * switches - Telegram and Ntfy share every word of it.
 *
 * These two pages used to be a list of switches with no answer anywhere to the
 * only question anybody has: will this message me, and with what? Worse, one of
 * the switches depends on something the camera can be asked about and the page
 * never asked - "Send motion clips" needs a detector that is switched on, and
 * offered itself identically on a camera with the detector off, where it does
 * nothing at all and says nothing about it.
 *
 * So the verdict below is computed from what the CAMERA reports rather than
 * from what was typed here, and it keeps three answers apart throughout: a
 * thing that works, a thing that cannot, and a thing we could not ask about.
 * The third never renders as either of the first two - an unreachable
 * /api/v1/config.json is not a camera with motion detection switched off.
 */
(function () {
	'use strict';

	/* What the page will do, in words, from what the camera says it can do.
	 *
	 * Pure, and exported, because it is the part that fails silently: every
	 * branch produces a confident sentence and a wrong one reads exactly like a
	 * right one. tests/notify-status.test.js walks it.
	 *
	 * `camera.known` is false while nothing has answered yet, and everything
	 * that would otherwise accuse the camera of a misconfiguration is gated on
	 * it.
	 */
	/* Everything this file says out loud, in one place.
	 *
	 * English is the default because two of the three pages are in English.
	 * The MAX page is not: MAX is a Russian service whose bots can only be
	 * registered by a Russian business, so an English MAX page would be a
	 * translation nobody who can use the feature needs. It passes its own
	 * `words` in the boot tag and every sentence below comes from there.
	 *
	 * A table rather than a second copy of this file: the logic that decides
	 * WHICH sentence is the part that fails silently, and it must not be
	 * duplicated per language. Keys missing from an override fall back, so a
	 * page may translate as much or as little as it has words for.
	 */
	var EN = {
		cannotSend: 'This firmware cannot send to ',
		noSender: 'the part that does the sending is not installed',
		off: 'Switched off',
		nothingSent: 'nothing will be sent',
		notSetUp: 'Not set up yet',
		ready: 'Ready',
		partly: 'Partly ready',
		partlyWhy: 'the camera is not watching for everything switched on below',
		unknownWhy: 'the camera did not say what it is watching for',
		checking: 'checking what the camera can do\u2026',
		onMovement: 'when something moves',
		onPeople: 'when a person is seen',
		onVehicles: 'when a vehicle is seen',
		onLines: 'when someone crosses a line',
		onReport: 'with a daily count',
		onRequest: 'when something asks',
		everyHour: 'every hour',
		everySixHours: 'every six hours',
		onTimer: 'on a timer',
		everyN: 'every {n} minutes',
		picture: 'Picture',
		videoN: '{n}-second video',
		none: '\u2014',
		and: ' and ',
		comma: ', ',
		detectorOff: 'The camera is not watching for movement, so this cannot ' +
			'happen. Everything else here works without it.',
		detectorUnknown: 'The camera did not answer when it was asked whether ' +
			'it is watching for movement, so this may not happen.',
		peopleOff: 'The camera is not watching for people, so this cannot happen.',
		vehiclesOff: 'The camera is not watching for vehicles, so this cannot ' +
			'happen.',
		linesOff: 'Counting is off, or no line is drawn, so this cannot happen.',
		reportOff: 'Counting is off, so there is nothing to report.',
		eventUnknown: 'The camera did not answer when it was asked whether it ' +
			'is watching for this, so it may not happen.',
		switchItOn: 'Switch it on',
		unsaved: 'This is what Save will set. Until then the camera is still ' +
			'using the settings it last saved.',
		recording: 'Recording and sending. This takes a few seconds.',
		sending: 'Sending\u2026',
		sent: 'Sent. Have a look in {service}.',
		sendFailed: 'The camera could not send it. Check the settings below; ' +
			'the reason is in the camera log.',
		tooSlow: 'The camera did not answer within two minutes. It may still ' +
			'be trying.',
		unreachable: 'Could not reach the camera.'
	};

	var W = EN;

	function t(key, vars) {
		var out = (W && W[key]) || EN[key] || '';
		if (vars) {
			for (var k in vars) {
				if (Object.prototype.hasOwnProperty.call(vars, k)) {
					out = out.split('{' + k + '}').join(vars[k]);
				}
			}
		}
		return out;
	}

	/* The triggers that depend on something the camera can be asked about, in
	 * the order the line names them: which answer each needs, what to say when
	 * it is no, and the settings tab that changes it. */
	var NEEDS = [
		{ key: 'motion', needs: 'motionDetect', when: 'onMovement',
			off: 'detectorOff', unknown: 'detectorUnknown', tab: 'motionDetect' },
		{ key: 'people', needs: 'people', when: 'onPeople',
			off: 'peopleOff', unknown: 'eventUnknown', tab: 'objectDetect' },
		{ key: 'vehicles', needs: 'vehicles', when: 'onVehicles',
			off: 'vehiclesOff', unknown: 'eventUnknown', tab: 'objectDetect' },
		{ key: 'lines', needs: 'lines', when: 'onLines',
			off: 'linesOff', unknown: 'eventUnknown', tab: 'counting' },
		{ key: 'report', needs: 'counting', when: 'onReport',
			off: 'reportOff', unknown: 'eventUnknown', tab: 'counting' }
	];

	/* What the camera watches for, out of its configuration. A key that is not
	 * there leaves its answer undefined, which accuses nobody. */
	function watching(c, get) {
		var od = get(c, 'objectDetect.enabled');
		/* Not joined with the one above: counting runs the detector itself,
		 * with objectDetect.enabled off as well. */
		var on = get(c, 'counting.enabled');
		function both(a, b) {
			if (a === false || b === false) {
				return false;
			}
			return a === undefined || b === undefined ? undefined : true;
		}
		return {
			known: true,
			motionDetect: get(c, 'motionDetect.enabled') === true,
			people: both(od, get(c, 'objectDetect.people')),
			vehicles: both(od, get(c, 'objectDetect.vehicles')),
			counting: on === undefined ? undefined : on === true,
			lines: on === undefined ? undefined
				/* None is an empty string or an empty list. */
				: on === true && (get(c, 'counting.lines') || '').length > 0
		};
	}

	/* The summary half of a reason. The strip says WHY in a few words, beside
	 * the headline that raises the question; the trigger row below keeps the
	 * full sentence and the link that acts on it. Summary and detail, not the
	 * same text twice -- somebody reading "not everything will be sent" should
	 * not have to go looking for the cause. */
	function verdict(s) {
		var cam = s.camera || {};
		var trig = s.triggers || {};
		var out = { level: 'ok', head: '', what: '', when: '', why: {} };

		if (!s.senderInstalled) {
			out.level = 'bad';
			out.head = t('cannotSend') + s.serviceName;
			out.what = t('none');
			out.when = t('noSender');
			return out;
		}

		if (!s.enabled) {
			out.level = 'off';
			out.head = t('off');
			out.what = describe(s);
			out.when = t('nothingSent');
			return out;
		}

		if (!s.addressed) {
			out.level = 'off';
			out.head = t('notSetUp');
			out.what = t('none');
			out.when = s.missing;
			return out;
		}

		/* Every trigger but the timer and the links has a prerequisite, and it
		 * is a detector: motion detection for movement -- not a memory card,
		 * as without one the camera records a few seconds itself -- and object
		 * detection or counting for the rest.
		 *
		 * Three answers, not two. `known` false with `asked` false is the
		 * moment before the camera has replied, and the line says it is still
		 * looking - which is exactly what the server rendered, so the page
		 * does not flicker between two claims. `known` false with `asked` true
		 * is a camera that was asked twice and did not answer: the trigger is
		 * NOT counted, because a failed read must never become a promise, and
		 * the reason says we could not ask rather than accusing the camera of
		 * a setting nobody has seen. */
		var works = {}, stillAsking = false;
		NEEDS.forEach(function (n) {
			if (!trig[n.key]) {
				return;
			}
			if (!cam.known) {
				if (!cam.asked) {
					stillAsking = true;
					return;
				}
				out.why[n.key] = t(n.unknown);
				out.why.brief = t('unknownWhy');
			} else if (cam[n.needs] === false) {
				out.why[n.key] = t(n.off);
				out.why.brief = t('partlyWhy');
			} else {
				works[n.key] = true;
			}
		});

		/* Nothing is claimed about when until the prerequisite is settled. */
		if (stillAsking) {
			out.what = describe(s);
			out.head = t('ready');
			out.when = t('checking');
			return out;
		}

		var when = [];
		NEEDS.forEach(function (n) {
			if (works[n.key]) {
				when.push(t(n.when));
			}
		});
		if (trig.schedule) {
			when.push(everyWords(s.interval));
		}
		/* Always last, and always there: the two links are live the moment the
		 * service is switched on and addressed, whatever the switches above
		 * say. A page that answered "nothing will be sent" with every switch
		 * off would be wrong the first time a doorbell called one of them. */
		when.push(t('onRequest'));

		out.what = describe(s);
		out.level = out.why.brief ? 'warn' : 'ok';
		out.head = out.why.brief ? t('partly') : t('ready');
		out.when = join(when);
		return out;
	}

	function describe(s) {
		if (s.payload === 'video') {
			return t('videoN', { n: s.seconds });
		}
		return t('picture');
	}

	function everyWords(mins) {
		var m = parseInt(mins, 10);
		if (m === 60) {
			return t('everyHour');
		}
		if (m === 360) {
			return t('everySixHours');
		}
		if (!m) {
			return t('onTimer');
		}
		return t('everyN', { n: m });
	}

	function join(list) {
		if (list.length === 1) {
			return list[0];
		}
		return list.slice(0, -1).join(t('comma')) + t('and') + list[list.length - 1];
	}

	window.NotifyStatus = { verdict: verdict, everyWords: everyWords, watching: watching };

	/* ---------------------------------------------------------- the page --- */

	var boot = document.getElementById('mj-notify-boot');
	if (!boot) {
		return;
	}
	var cfg = JSON.parse(boot.textContent);
	var camera = { known: false, asked: false };

	/* The page's own words, if it brought any. Merged OVER the English rather
	 * than replacing it, so a page that translates half its sentences still
	 * says something in the other half instead of showing a blank. */
	if (cfg.words) {
		W = {};
		for (var _k in EN) {
			if (Object.prototype.hasOwnProperty.call(EN, _k)) {
				W[_k] = Object.prototype.hasOwnProperty.call(cfg.words, _k)
					? cfg.words[_k] : EN[_k];
			}
		}
	}

	function el(id) { return document.getElementById(id); }
	function val(id) { var e = el(id); return e ? e.value : ''; }
	function on(id) { var e = el(id); return !!(e && e.checked); }

	function state() {
		return {
			serviceName: cfg.label,
			senderInstalled: cfg.sender,
			enabled: on(cfg.key + '_enabled'),
			addressed: cfg.addressed,
			missing: cfg.missing,
			payload: on(cfg.key + '_video') ? 'video' : 'picture',
			seconds: val(cfg.key + '_video_seconds') || '10',
			interval: val(cfg.key + '_interval'),
			triggers: {
				motion: on(cfg.key + '_clips'),
				people: on(cfg.key + '_people'),
				vehicles: on(cfg.key + '_vehicles'),
				lines: on(cfg.key + '_lines'),
				report: on(cfg.key + '_report'),
				schedule: cfg.schedulable && on(cfg.key + '_crontab')
			},
			camera: camera
		};
	}

	/* Has anything been touched since the page was drawn? Compared against the
	 * snapshot the server put in the boot tag rather than against the controls'
	 * own defaultValue, because a select restored by the browser on a back
	 * navigation carries the restored value as its default. */
	function unsaved() {
		var was = cfg.saved;
		if (!was) {
			return false;
		}
		var now = state();
		return was.enabled !== on(cfg.key + '_enabled') ||
			was.video !== (now.payload === 'video') ||
			String(was.seconds) !== String(now.seconds) ||
			was.clips !== now.triggers.motion ||
			['people', 'vehicles', 'lines', 'report'].some(function (k) {
				/* Not drawn, it goes round with the form as it was. */
				return !!el(cfg.key + '_' + k) && !!was[k] !== now.triggers[k];
			}) ||
			(!!el(cfg.key + '_report_hour') &&
				String(was.reportHour) !== val(cfg.key + '_report_hour')) ||
			(cfg.schedulable && (
				was.crontab !== on(cfg.key + '_crontab') ||
				String(was.interval) !== String(now.interval)));
	}

	var ICONS = {
		ok: '<circle cx="12" cy="12" r="8.7"/><path d="m8.3 12.3 2.6 2.6 4.9-5.3"/>',
		warn: '<path d="M12 4.6 21.2 19.4H2.8z"/><path d="M12 10.2v4"/><path d="M12 17.1h.01"/>',
		bad: '<circle cx="12" cy="12" r="8.7"/><path d="M8.6 8.6 15.4 15.4"/><path d="M15.4 8.6 8.6 15.4"/>',
		off: '<circle cx="12" cy="12" r="8.7"/><path d="M12 11.2v5.2"/><path d="M12 7.7h.01"/>'
	};

	var shown = '';

	function paint() {
		var v = verdict(state());

		/* Rewriting identical markup restarts transitions and drops a text
		 * selection, so nothing is touched unless it actually moved. */
		var sig = [v.level, v.head, v.what, v.when, JSON.stringify(v.why),
			unsaved() ? 'dirty' : ''].join('|');
		if (sig === shown) {
			return;
		}
		shown = sig;

		var strip = el('mj-notify-status');
		if (strip) {
			strip.className = 'mj-status' +
				(v.level === 'ok' ? '' : ' mj-status-' + v.level);
			strip.querySelector('.mj-status-ico').innerHTML =
				'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
				'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" ' +
				'aria-hidden="true">' + ICONS[v.level] + '</svg>';
			strip.querySelector('.mj-notify-head').textContent = v.head;

			/* The slot under the headline carries the destination while things
			 * are fine, and the reason when they are not. A reader who is told
			 * that not everything will be sent needs the cause more than the
			 * chat number, and it is the same line either way rather than a
			 * new one appearing and shifting the page. The server rendered the
			 * destination there, so it is only replaced once there is
			 * something to replace it with. */
			var who = strip.querySelector('.mj-notify-who');
			if (who) {
				if (v.why.brief) {
					if (who.dataset.who === undefined) {
						who.dataset.who = who.textContent;
					}
					who.textContent = v.why.brief;
				} else if (who.dataset.who !== undefined) {
					who.textContent = who.dataset.who;
				}
			}
			strip.querySelector('.mj-notify-what').textContent = v.what;
			strip.querySelector('.mj-notify-when').textContent = v.when;
		}

		/* A live preview is worth having -- change the length and the line
		 * changes with it -- but the same line is also the answer to "what is
		 * my camera doing", and the senders go on using the last SAVED
		 * settings until this form is submitted. So the preview is allowed,
		 * and it is labelled the moment it stops matching what was saved. */
		var un = el('mj-notify-unsaved');
		if (un) {
			if (unsaved()) {
				un.textContent = t('unsaved');
				un.hidden = false;
			} else {
				un.hidden = true;
			}
		}

		NEEDS.forEach(function (n) {
			var row = el('mj-trig-' + n.key);
			var why = el('mj-trig-' + n.key + '-why');
			var said = v.why[n.key];
			if (row) {
				row.classList.toggle('mj-trig-off', !!said);
			}
			if (why) {
				if (said) {
					why.innerHTML = said + ' <a href="camera.cgi?tab=' + n.tab +
						'">' + t('switchItOn') + '</a>';
				}
				why.hidden = !said;
			}
		});
	}

	/* What the camera can do, asked once and then left alone: it does not change
	 * while somebody fills in a form, and a page re-asking on a timer would
	 * spend a camera's CPU watching a value nobody is moving.
	 *
	 * A failed fetch leaves `known` false, which is why every accusation above
	 * is gated on it - mjConfig() resolves {} on failure, and reading that as
	 * "motion detection is off" would put a warning on a healthy camera.
	 */
	function askCamera() {
		if (!window.mjConfig) {
			camera = { known: false, asked: true };
			paint();
			return;
		}
		window.mjConfig().then(function (c) {
			var md = window.mjGet ? window.mjGet(c, 'motionDetect.enabled') : undefined;
			if (md === undefined) {
				/* Nothing usable came back. Ask once more, in case the camera
				 * was restarting. */
				setTimeout(function () {
					window.mjConfig().then(function (c2) {
						var md2 = window.mjGet
							? window.mjGet(c2, 'motionDetect.enabled')
							: undefined;
						camera = md2 === undefined
							? { known: false, asked: true }
							: watching(c2, window.mjGet);
						/* Painted either way. Giving up silently would leave
						 * the line saying it was still checking for as long as
						 * the page stayed open, which is a promise of an answer
						 * that is not coming. */
						paint();
					}, function () {
						camera = { known: false, asked: true };
						paint();
					});
				}, 15000);
				return;
			}
			camera = watching(c, window.mjGet);
			paint();
		}, function () {
			/* A rejected fetch is not an answer about the camera either, but it
			 * is not final yet -- the retry above is still owed. */
			setTimeout(function () {
				camera = { known: false, asked: true };
				paint();
			}, 15000);
		});
	}

	/* --------------------------------------------------------- try it out --- */

	function wireTest() {
		var btn = el('mj-notify-test');
		var out = el('mj-notify-test-say');
		if (!btn || !out) {
			return;
		}
		btn.addEventListener('click', function () {
			var verb = btn.getAttribute('data-send');
			var ctl = new AbortController();
			/* The sender gives the camera a hundred seconds to answer, and a
			 * button disabled that long with no way out reads as a page that
			 * has crashed. */
			var deadline = setTimeout(function () { ctl.abort(); }, 120000);

			btn.disabled = true;
			out.className = 'mj-say text-secondary';
			out.textContent = verb === 'clip' ? t('recording') : t('sending');

			/* POST, because this actuates the camera: it records and sends.
			 * A GET is what a browser issues on its own and carries the
			 * session with it. The published webhook URLs on this page still
			 * answer a GET, which is a separate contract with whatever is
			 * calling them from outside. */
			window.apiFetch('?send=' + verb, {
				method: 'POST',
				signal: ctl.signal
			})
				.then(function (r) { return r.text(); })
				.then(function (body) {
					var said = body.trim();
					var ok = said === 'true' || said === 'OK';
					out.className = 'mj-say ' + (ok ? 'text-success' : 'text-danger');
					out.textContent = ok
						? t('sent', { service: cfg.label })
						: t('sendFailed');
				})
				.catch(function (e) {
					out.className = 'mj-say text-danger';
					out.textContent = e && e.name === 'AbortError'
						? t('tooSlow') : t('unreachable');
				})
				.finally(function () {
					clearTimeout(deadline);
					btn.disabled = false;
				});
		});
	}

	/* Most cameras that see people see nothing else, and the settings page has
	 * no switch for what a camera cannot recognise. The row is drawn hidden and
	 * shown where that switch is, or where this one is already on. */
	function offerVehicles() {
		var row = el('mj-trig-vehicles');
		if (!row || !row.hidden || !window.apiFetch) {
			return;
		}
		window.apiFetch('/api/v1/config.schema.json')
			.then(function (r) { return r.ok ? r.json() : null; })
			.then(function (sch) {
				var f = sch && window.mjGet(sch,
					'properties.objectDetect.properties.vehicles');
				row.hidden = !f || !!f['x-hidden'];
			}, function () { /* stays hidden */ });
	}

	function wire() {
		['_enabled', '_video', '_video_seconds', '_clips', '_crontab', '_interval',
			'_people', '_vehicles', '_lines', '_report', '_report_hour']
			.forEach(function (suffix) {
				var e = el(cfg.key + suffix);
				if (e) {
					e.addEventListener('change', paint);
				}
			});
		wireTest();
		offerVehicles();
		paint();
		askCamera();
	}

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', wire);
	} else {
		wire();
	}
}());
