// Live dashboard. The 2s /metrics poll and its parser live in main.js (one
// heartbeat for every page); this file subscribes via mjMetricsSubscribe and
// only renders. Configured stream facts come from /api/v1/config.json.
//
// Layout contract (the "Signal Wall + Live" design): alerts render first and
// only while active; the KPI strip and every chart panel mount per what this
// camera actually reports; the snapshot tile is a polled /image.jpg — never a
// stream, so the dashboard costs no majestic session slot.
(function () {
	const sparks = {};
	let tempAbsent = false;
	let cfgFps0 = null;
	let encSetMbit = null;
	// What video0 was asked for, as rc-check.js wants it. The camera
	// reaches the verdict; this is only the numbers its sentences quote
	// back, and null until the config arrives.
	let encCfg = null;
	let mdEnabled = false;
	let ispEls = null;    // metric name → value <span>, built on the first good sample
	const ispSparks = {}; // metric name → sparkline in the same row
	let motionEl = null;
	let motionSpark = null;
	let lastV = null;

	// Theme-resolved series colors (--st-c* in bootstrap.override.css). The
	// theme is fixed at page load, so one read suffices.
	const css = getComputedStyle(document.documentElement);
	const C1 = (css.getPropertyValue('--st-c1') || '#4c60d8').trim();
	const C2 = (css.getPropertyValue('--st-c2') || '#0d9488').trim();
	const C3 = (css.getPropertyValue('--st-c3') || '#c96a2e').trim();
	const C4 = (css.getPropertyValue('--st-c4') || '#8a5cd8').trim();
	const GRID = (css.getPropertyValue('--st-grid') || '#e9ebf2').trim();
	const MUTE = (css.getPropertyValue('--bs-secondary-color') || '#7a7a8c').trim();

	function humanRate(bps) {
		const b = bps * 8;
		if (b >= 1e6) return (b / 1e6).toFixed(1) + ' Mbit/s';
		if (b >= 1e3) return (b / 1e3).toFixed(0) + ' kbit/s';
		return Math.max(0, b | 0) + ' bit/s';
	}

	// Chart primitives live in /a/charts.js, shared with the Live View stats
	// panel. The wrappers fold in this page's theme colors so every chart on
	// the dashboard keeps its grid and reference-line ink without repeating it
	// per call site.
	const MC = window.MjCharts;
	const makeSpark = MC.makeSpark, pushSpark = MC.pushSpark, pushChart = MC.pushChart;
	function makeChart(sel, cfg) {
		cfg.grid = GRID;
		cfg.refColor = C1;
		return MC.makeChart(sel, cfg);
	}

	// ── alerts ──────────────────────────────────────────────────────────────
	// The finding's own level, which this page used to throw away. .st-alert
	// painted one amber rule and one amber mark whatever the finding said, so
	// a danger finding and an informational one were the same banner — and the
	// mark's colour was hard-coded in the stylesheet, with no severity in the
	// selector, so it could not have been otherwise.
	//
	// The class is assigned rather than toggled: these banners carry no other
	// class, and a repaint that added one per finding would accumulate them.
	const SEV = { danger: 'danger', warning: 'warn', ok: 'ok', info: 'info' };
	function setSeverity(id, level) {
		const el = $(id);
		if (!el) return;
		const sev = SEV[level] || 'info';
		el.className = 'mj-notice mj-notice-' + sev;
		const ico = el.querySelector('.mj-notice-ico');
		if (ico && typeof mjNoticeIcon === 'function') ico.outerHTML = mjNoticeIcon(sev);
	}

	// Dismissing the legacy notice is remembered for good, per browser. A
	// notice that returns on the next page load is not dismissible — it is a
	// nag with a button on it, which is what the reporter of #325 found after
	// closing it.
	//
	// It does NOT re-announce if the camera leaves legacy switching and later
	// comes back, and that is a deliberate retreat from a cleverer rule this
	// side cannot honour. Dropping the flag needs a witness at the moment the
	// camera leaves, and the only witness here is the heartbeat below — which
	// runs while somebody has the Dashboard open and not otherwise. Thresholds
	// cleared and set again from the settings page, from the API, or from
	// another browser are all missed, so re-announcing was a promise kept by
	// coincidence. And judging "it left legacy" off the gauge meant an ABSENT
	// night_mode_source counted as proof that it had, which is the rule about
	// an absent reading not being a zero, broken in the one place that then
	// threw away somebody's stored answer.
	//
	// So the flag means only what the operator meant by pressing the x: they
	// have been told. It is not a claim about the camera, needs no
	// invalidation, and has nothing to be wrong about. What is actually
	// deciding is on the settings page, in the Legacy switch, at all times.
	//
	// localStorage throws outright in some privacy configurations, so both ends
	// are guarded: an unreadable store means the dismissal is not remembered,
	// never that the notice is not shown.
	const LEGACY_DISMISSED = 'mj-dash-legacy-dismissed';
	function legacyDismissed() {
		try { return localStorage.getItem(LEGACY_DISMISSED) === '1'; }
		catch (e) { return false; }
	}
	{
		// main.js's delegated handler removes the node on click; this runs on
		// the button itself, so it records the choice before that happens.
		const box = $('#st-alert-legacy');
		const x = box && box.querySelector('[data-bs-dismiss]');
		if (x) x.addEventListener('click', () => {
			try { localStorage.setItem(LEGACY_DISMISSED, '1'); }
			catch (e) { /* not remembered; still gone for this visit */ }
		});
	}

	function setAlert(id, on) {
		const el = $(id);
		if (el) el.hidden = !on;
		const box = $('#st-alerts');
		if (box) box.hidden = !['#st-alert-stale', '#st-alert-novideo',
			'#st-alert-wasnovideo', '#st-alert-ircut', '#st-alert-legacy']
			.some(a => { const e = $(a); return e && !e.hidden; });
	}

	// ── nothing to see ──────────────────────────────────────────────────────
	// The verdict is in /a/video-check.js; this only decides what the dashboard
	// says out loud, the same split as the IR-cut banner below. No picture is
	// measured here — the Dashboard has no decoded frame, only a snapshot in a
	// tile — so the finding rests on the camera's own exposure gauges alone,
	// and on a camera that does not publish them there is simply no finding.
	// That is the honest answer rather than a gap: it is the Live page, which
	// has the frame, that can still tell.
	const VC = window.MajesticVideoCheck;
	const vidTrack = VC ? VC.tracker() : null;
	let vidTrackNow = { blindS: 0, blind: null };
	// Set by the Live page's hand-off. Cleared the moment a finding renders —
	// the banner then IS the explanation and two of them would be one too many.
	let cameFromLive = false;
	try {
		cameFromLive = new URLSearchParams(location.search).has('novideo');
	} catch (e) {}
	// Its own copy rather than a read of nmCfg: that one is narrowed to
	// .nightMode, and diagnose() asks about the video channels. {} is the right
	// starting value — every test in there is `=== false`, so an unfetched
	// config declines to answer instead of reporting both channels off.
	let cfgNow = {};
	// When this page first heard from the camera, so the all-clear above can
	// tell "checked and found nothing" from "has not looked yet".
	let vidFirstS = null;
	if (VC && typeof mjConfig === 'function') {
		mjConfig().then(c => {
			if (c && Object.keys(c).length) cfgNow = c;
		}).catch(() => {});
	}

	function renderNoVideo(s) {
		if (!VC) return;
		const f = VC.diagnose(cfgNow, s, vidTrackNow, null);
		if (f) {
			cameFromLive = false;
			setSeverity('#st-alert-novideo', f.level);
			const t = $('#st-alert-novideo-t'), d = $('#st-alert-novideo-d');
			const a = $('#st-alert-novideo-a');
			if (t) t.textContent = f.title;
			if (d) d.textContent = f.detail;
			if (a) {
				// A destination and its words, and nothing else to wire: a
				// finding's action no longer carries a prompt, because the one
				// action that costs anything asks for itself on arrival (#442).
				a.textContent = f.act.label;
				a.href = f.act.href;
			}
			const h = $('#st-alert-novideo-h');
			if (h) {
				h.hidden = !f.help;
				if (f.help) { h.textContent = f.help.label; h.href = f.help.href; }
			}
		}
		setAlert('#st-alert-novideo', !!f);
		// Only once the camera has actually been heard from. Saying anything
		// about the hand-off off an unanswered poll would be a claim made from
		// nothing.
		const heard = !!s && s.ok;
		if (heard && vidFirstS === null) vidFirstS = performance.now() / 1000;
		// The all-clear is earned, not assumed: this page's own blind run has
		// to have had time to fire and not fired. Before that the banner states
		// the hand-off and stops there.
		const settled = vidFirstS !== null &&
			performance.now() / 1000 - vidFirstS >= (VC ? VC.BLIND_S : 10);
		const ok = $('#st-alert-wasnovideo-ok');
		if (ok) ok.textContent = settled ? ' It looks fine now.' : '';
		setAlert('#st-alert-wasnovideo', cameFromLive && heard);
	}

	// ── IR-cut ──────────────────────────────────────────────────────────────
	// A misconfigured IR-cut filter is invisible everywhere else on this page:
	// the camera streams, records and reports healthy counters while sending a
	// magenta picture, and the day/night line below states the two values
	// without ever saying they contradict each other. The verdict itself is in
	// /a/ircut-check.js; this only decides what the dashboard says out loud.
	//
	// Faults only. `info` — a wired filter with the light monitor off — is a
	// true observation and belongs on the settings page next to the switch that
	// changes it, not in a banner someone cannot dismiss.
	const IC = window.MajesticIrcut;
	const ircutTrack = IC ? IC.tracker() : null;
	let nmCfg = null;
	// The motor driver's capability line, for a filter its chip moves rather
	// than a pin (IC.motorDriven): what IC.motorLine() made of the reply.
	// null until it arrives, which holds back only the no-pins finding, so a
	// slow or hung ask accuses nobody and silences nothing else. A failed ask
	// is asked again on the wiring refresh's beat, one at a time.
	let ptzCaps = null;
	let ptzCapsAt = 0, ptzCapsAsking = false;
	function askPtzCaps() {
		if (!IC || ptzCapsAsking) return;
		ptzCapsAsking = true;
		ptzCapsAt = Date.now();
		apiFetch('/ptz', { credentials: 'same-origin', cache: 'no-store' })
			.then(r => Promise.resolve(r.ok ? r.text() : '').then(t => IC.motorLine(r.status, t)))
			.catch(() => null)
			.then((c) => { ptzCapsAsking = false; ptzCaps = c; paintIrcut(); });
	}
	askPtzCaps();
	if (IC) mjConfig().then(c => {
		// mjConfig() resolves {} when the fetch failed, and an empty config
		// would diagnose as "no IR-cut pins configured" — a fetch that did not
		// happen must never be reported as a camera that is wired wrong.
		if (c && Object.keys(c).length) nmCfg = IC.wired(c);
		// The banner is gated on this having arrived, so it has to repaint the
		// moment it does; otherwise a camera whose heartbeat is down shows
		// nothing at all.
		paintIrcut();
	}).catch(() => {});

	// What the IR-cut test found, if this browser has ever run one. Read on
	// every paint rather than once: a test run in another tab takes effect on
	// the next heartbeat, and a store that has been cleared since stops
	// counting immediately.
	//
	// Unreadable reads as "never tested", never as "tested and fine" — the
	// direction that keeps asking rather than the one that goes quiet. Some
	// privacy configurations throw on the accessor itself.
	//
	// This is per browser, which is the honest limit of it: the fact is a
	// measurement made here, and the only camera-side place to put it would be
	// a second store of the kind #367 deleted. Someone opening the Dashboard
	// from another machine is asked the question again, and answering it there
	// is one press.
	//
	// And what the record is compared against has to be the wiring the camera
	// has NOW. mjConfig() resolves once and is cached for the life of the
	// page, which is fine for a finding that merely describes a snapshot and
	// not fine for one that can be SILENCED by a record: change the coils from
	// the settings page in another tab and this one would go on matching the
	// verdict against the assignment it loaded with. So while a record exists
	// the wiring is re-read on a slow beat of its own. Only while one exists —
	// a browser that has never tested has nothing that could be silenced, and
	// pays nothing.
	//
	// A refresh that fails leaves the last reading standing rather than
	// counting as a change: a failed fetch is not a fact, and a camera that
	// cannot be reached is already saying so through the stale banner.
	const WIRING_REFRESH_MS = 30000;
	const IRCUT_TESTED = 'mj-ircut-tested';
	function ircutTested() {
		try {
			const v = JSON.parse(localStorage.getItem(IRCUT_TESTED) || 'null');
			// Shape-checked rather than trusted: a record from a hand edit or
			// an older key would otherwise be compared field by field against
			// undefined, and `undefined === undefined` would silence the
			// banner on a camera nobody has tested.
			return (v && typeof v.id === 'string' && typeof v.wiring === 'string')
				? v : null;
		} catch (e) { return null; }
	}

	// Re-read the wiring a record is judged against. Driven from the
	// heartbeat, so it stops on its own while the camera is unreachable rather
	// than piling up fetches at something that is not answering.
	let wiringAt = 0;
	//
	// A read is only as new as the moment it was ASKED, so one that set out
	// before the page wrote the camera itself is older than what the page
	// already knows and is dropped. Every write bumps wiringGen; a reply that
	// left under an older one would otherwise land after the write and paint
	// back the banner the write had just answered.
	let wiringGen = 0;
	function refreshWiring() {
		if (IC && ptzCaps === null && Date.now() - ptzCapsAt >= WIRING_REFRESH_MS)
			askPtzCaps();
		if (!IC || !nmCfg || !ircutTested()) return;
		const now = Date.now();
		if (now - wiringAt < WIRING_REFRESH_MS) return;
		wiringAt = now;
		const gen = wiringGen;
		apiFetch('/api/v1/config.json', { credentials: 'same-origin' })
			.then(r => (r.ok ? r.json() : null))
			.then((c) => {
				if (!c || !Object.keys(c).length || gen !== wiringGen) return;
				nmCfg = IC.wired(c);
				paintIrcut();
			})
			.catch(() => {});
	}

	// There was a dismissal here — a × that recorded "this camera has no IR-cut
	// filter" in /etc/webui/ircut.conf through a CGI of its own, so the banner
	// would stop asking an owner to wire a filter they do not have.
	//
	// It was a second way to say something majestic already stores. Setting
	// "IR-cut filter" to off IS that statement: the daemon holds it, Day /
	// Night shows it, a config backup carries it, every browser reads the same
	// value, and diagnose() has always fallen silent on a camera with it off
	// and no pads — the finding below is in the `else` of that branch. So the ×
	// said the same thing in a place nothing else could see, and everything
	// that went wrong with it followed from the duplication: a private claim
	// has to be invalidated when the wiring contradicts it, that invalidation
	// ran here on a page where nobody wires anything, and it therefore never
	// ran at the moment that mattered (#367).
	//
	// One statement, in the camera's own configuration. Nothing to keep in
	// step, and nothing left that can go stale.
	//
	// What that left was the statement being made somewhere else: the banner
	// named the setting in its last sentence and sent the owner to another page
	// to find it, and an owner with no filter read it as a warning with no way
	// out (#736). So the banner makes it too, as a button that writes that same
	// setting and nothing else. It is not the × back: nothing is kept here, and
	// what the button sets is what Day / Night shows and can set back.
	// IC.unfittedOffer() decides when it may be offered.
	//
	// The banner goes only once the camera has said yes. A write that failed is
	// a failed write, not a dismissal, so the finding stays and says so.
	let ircutNoneErr = '';
	{
		const b = $('#st-alert-ircut-none');
		// Asked here rather than through main.js's .btn-warning confirm: that
		// one calls preventDefault(), which stops a form submit and does not
		// stop this listener, so it would ask and then write either way.
		//
		// And the wiring is read again at the press, not taken from the page.
		// The page loaded its copy once and re-reads it only while a test
		// record exists, so a Dashboard left open while the coils were assigned
		// in another tab would still be offering this — and off on a wired
		// filter is parked, which hides exactly the fault the banner was
		// about. The offer is decided again from what the camera says now; if
		// it no longer stands, the banner is repainted from that instead of
		// writing. A read that fails writes nothing: not knowing the wiring is
		// no ground for a write that depends on it.
		const fail = (msg) => { ircutNoneErr = msg; };
		//
		// The question comes FIRST, before that read, because a confirm() can
		// stand open for as long as somebody leaves it. Asked after the read it
		// would sit between the read and the write, and the wiring could
		// change under it; asked before, what separates the read from the
		// write is one round trip.
		if (b) b.addEventListener('click', () => {
			if (!IC || !nmCfg) return;
			if (!confirm(b.dataset.confirm)) return;
			b.disabled = true;
			ircutNoneErr = '';
			apiFetch('/api/v1/config.json', { credentials: 'same-origin' })
				.then(r => (r.ok ? r.json() : null))
				.catch(() => null)
				.then((c) => {
					if (!c || !Object.keys(c).length) {
						fail('The camera could not be asked how the filter is ' +
							'wired, so nothing was changed. Try again.');
						return;
					}
					const now = IC.wired(c);
					wiringGen++;
					nmCfg = now;
					const f = IC.diagnose(now, ircutSample, ircutTrackNow, ircutPic,
						ircutTested(), ptzCaps).filter(x => x.level !== 'info')[0];
					if (!IC.unfittedOffer(now, f)) return;
					wiringGen++;
					return apiFetch('/api/v1/config', {
						method: 'POST', credentials: 'same-origin',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({ nightMode: { irCut: 'off' } }),
					}).then((r) => {
						if (!r.ok) throw new Error('HTTP ' + r.status);
						nmCfg = Object.assign({}, now, { irCut: 'off' });
					}).catch(() => fail('The camera did not accept the change, ' +
						'so nothing was saved. Try again, or set "IR-cut filter" ' +
						'to off on Day / Night.'));
				})
				.then(() => {
					b.disabled = false;
					paintIrcut();
				});
		});
	}

	// What the snapshot tile's frame looks like. Kept as the last observation
	// plus its run length, so the banner is driven by the picture the page is
	// actually showing rather than by one lucky frame.
	let ircutPic = null;
	let ircutSample = null;
	let ircutTrackNow = { flips: 0, conflictS: 0 };

	function readIrcutPicture(el) {
		if (!IC || !nmCfg) return;
		const l = IC.lookAt(el);
		ircutPic = { look: l, streak: ircutTrack.picture(l) };
		// The snapshot poll is 5s and the heartbeat 2s, so repaint here rather
		// than wait for the next sample — otherwise the picture's finding
		// always lags a frame behind the frame that produced it.
		paintIrcut();
	}

	// Advancing the tracker and painting are separate because they are driven
	// by different clocks: the heartbeat advances time (flips, how long a
	// disagreement has stood) and must be counted exactly once per sample,
	// while the snapshot poll only ever brings new evidence. Painting from
	// inside the push would make every repaint a second tick of the clock.
	function renderIrcut(s) {
		if (!IC || !nmCfg) return;
		ircutSample = s;
		// Whether a day/night disagreement means anything on this camera. A
		// filter told not to follow day/night is SUPPOSED to differ from it,
		// so the clock behind the conflict finding must not run — see the
		// tracker's own note. Absent reads as following, which is the default.
		ircutTrackNow = ircutTrack.push(s, performance.now() / 1000,
			!nmCfg || IC.follows(nmCfg));
		paintIrcut();
	}

	function paintIrcut() {
		// Not before the config has loaded. diagnose() reads a null config as an
		// empty one and an empty one has no pins, so painting early accuses a
		// correctly wired camera of having nothing connected — and the accusation
		// stands until something else repaints, which on a camera whose heartbeat
		// is down is never. Every other caller already refused to paint here;
		// this refuses centrally so a new one cannot forget.
		if (!IC || !nmCfg) return;
		const f = IC.diagnose(nmCfg, ircutSample, ircutTrackNow, ircutPic, ircutTested(),
			ptzCaps).filter(x => x.level !== 'info')[0];

		if (f) {
			setSeverity('#st-alert-ircut', f.level);
			$('#st-alert-ircut-t').textContent = f.title;
			$('#st-alert-ircut-d').textContent = f.detail;
		}
		const none = $('#st-alert-ircut-none');
		if (none) none.hidden = !IC.unfittedOffer(nmCfg, f);
		const err = $('#st-alert-ircut-e');
		if (err) {
			err.textContent = f && ircutNoneErr ? ' ' + ircutNoneErr : '';
			err.hidden = !(f && ircutNoneErr);
		}
		setAlert('#st-alert-ircut', !!f);
	}

	// The ISP panel shows what this SoC's ISP actually reports and nothing
	// else — the isp_* set is vendor-shaped (again/dgain/exptime/avelum and
	// exposureismax are on every current daemon, the rest is per-vendor) and
	// values are raw SDK units, deliberately not converted. Scene luminance
	// is charted separately (it feeds the exposure warning), so it is not in
	// the row set.
	const ISP_ROWS = [
		['isp_exptime', 'Exposure time'],
		['isp_exposure', 'Exposure'],
		['isp_again', 'Analog gain'],
		['isp_dgain', 'Digital gain'],
		['isp_ispdgain', 'ISP gain'],
		['isp_tgain', 'Total gain'],
		['isp_rgain', 'WB red gain'],
		['isp_bgain', 'WB blue gain'],
		['isp_histerror', 'Histogram error'],
		['isp_afmetrics', 'Focus metric'],
		['isp_fps', 'Sensor fps'],
	];

	// One row: label dt, then a dd holding the value beside a mini sparkline —
	// what makes a slow AE hunt or a gain creep visible at all.
	function sparkRow(host, label, sparks, key) {
		const dt = document.createElement('dt'); dt.textContent = label;
		const dd = document.createElement('dd');
		dd.className = 'd-flex align-items-center gap-2';
		const val = document.createElement('span'); val.textContent = '–';
		const sp = document.createElement('span'); sp.className = 'spark spark-row';
		dd.appendChild(val); dd.appendChild(sp);
		host.appendChild(dt); host.appendChild(dd);
		sparks[key] = makeSpark(sp, C4, null, null);
		return val;
	}

	function buildImaging(v) {
		const host = $('#st-isp'); if (!host) return;
		host.textContent = '';
		ispEls = {};
		motionEl = null;
		motionSpark = null;
		ISP_ROWS.forEach(row => {
			if (!(row[0] in v)) return;
			ispEls[row[0]] = sparkRow(host, row[1], ispSparks, row[0]);
		});
		if (mdEnabled && 'md_rects_recv_total' in v) {
			motionEl = sparkRow(host, 'Motion', ispSparks, 'md');
			motionSpark = ispSparks.md;
			motionEl.parentElement.title = 'Rectangles the motion detector reported per second, and how many fell inside the ROI';
		}
		const empty = $('#st-isp-empty');
		if (empty) {
			empty.hidden = !!host.children.length;
			if (!host.children.length)
				empty.textContent = 'This SoC reports no ISP metrics.';
		}
	}

	// ── Wi-Fi: a KPI tile, a signal chart with grade bands, and a fact line.
	// The grade line translates the reading into words for whoever has never
	// seen one.
	//
	// WHICH reading is plotted is the camera's answer, not this page's. A
	// level in dBm is the better measure and is what the panel was built for,
	// but not every Wi-Fi adapter has one to give: where the driver offers no
	// dBm the camera publishes no level at all, rather than dressing a
	// relative 0-100 number up in units it never measured, and link quality is
	// then the only reading of signal there is. The block used to mount on the
	// strength of ANY Wi-Fi reading and then feed the chart from the level
	// alone, so those cameras got a plot that could never draw a line, beneath
	// a fact line that filled in normally and a tile whose headline number was
	// a dash (#435). The chart is now built for whichever measure arrived.
	let chWifi = null;
	// 'dbm' | 'pct' — what the tile and plot show; null once the camera has
	// been found to publish neither, and undefined until it has answered at
	// all. The three states are distinct and each has to be: mounting is what
	// the undefined one is for, and a second flag saying "mounted" would be
	// the same fact written twice.
	let wifiUnit;

	// The scale each measure is read on: the two grade edges, the ends of the
	// plot, the unit its numbers carry and the word above them. One table,
	// because the grade words and the chart's bands are the same judgement
	// and would drift apart the moment they were written twice.
	const WIFI_SCALE = {
		dbm: {
			key: 'wifi_rssi_dbm', cap: 'Wi-Fi signal', unit: ' dBm',
			lo: -90, hi: -30, good: -60, fair: -75,
		},
		pct: {
			key: 'wifi_link_quality_ratio', cap: 'Wi-Fi quality', unit: ' %',
			lo: 0, hi: 100, good: 70, fair: 40,
		},
	};

	// Heartbeats make thresholds in time, whichever pace they run at (main.js
	// mjHeartbeatTicks); 2 s each where main.js is not there to ask.
	const beats = (ms) => (typeof mjHeartbeatTicks === 'function'
		? mjHeartbeatTicks(ms) : Math.max(1, Math.ceil(ms / 2000)));
	// Failed polls before "not responding" shows: about four seconds' worth,
	// so one dropped poll does not flap the banner -- two at the 2 s
	// heartbeat, one at a guest's 10 s, which is already that long unanswered.
	const failsShown = () => beats(4000);
	// How long a chosen measure may say nothing before the page stops
	// believing in it: about a minute, far longer than a re-association, far
	// shorter than sitting and watching.
	const WIFI_LAPSE_MS = 60000;
	let wifiMissing = 0;

	// A level wins the moment one appears, and the choice is otherwise kept —
	// but not for ever. One sample promotes and only a sustained silence
	// demotes, which is the asymmetry the two failure modes ask for.
	//
	// Keeping it is what stops a level that is merely missing this second —
	// the link re-associating, which is when the collector refuses a
	// non-negative one — from parking the plot on percent for the life of the
	// page. Letting go of it after `lapsed` is what stops the mirror image:
	// one level slipping through during association would otherwise latch a
	// dBm chart on an adapter that never reports another, and that chart can
	// then never draw a line — the exact fault of #435, reintroduced on a
	// camera that was working. A lapse re-decides from what is arriving now,
	// in either direction, so a quality that stops coming gives its plot up
	// too.
	function wifiMeasure(v, cur, lapsed) {
		if ('wifi_rssi_dbm' in v) return 'dbm';
		// Undefined (nothing decided yet) and null (decided: neither reading)
		// both fall through to the quality test, so an adapter that starts by
		// reporting only a bitrate still picks up a quality that arrives later.
		if (cur && !lapsed) return cur;
		return ('wifi_link_quality_ratio' in v) ? 'pct' : null;
	}

	// Graded on the measure being SHOWN, so a dBm tile whose level has gone
	// missing grades nothing rather than quietly grading the percentage under
	// a caption that says dBm.
	function wifiGrade(v, unit) {
		const sc = WIFI_SCALE[unit];
		if (!sc || !(sc.key in v)) return null;
		const x = v[sc.key];
		return x >= sc.good ? ['good', 'text-success']
			: x >= sc.fair ? ['fair', 'text-warning']
			: ['weak — move the camera or the AP', 'text-danger'];
	}

	function mountWifi(unit) {
		const sc = WIFI_SCALE[unit];
		wifiUnit = unit;
		wifiMissing = 0;
		if (chWifi) MC.dropChart(chWifi);
		chWifi = null;
		const host = $('#ch-wifi');
		if (host) host.textContent = '';
		sparks.wifi = makeSpark('#spark-wifi', C1, null, null);
		if (sc) {
			chWifi = makeChart('#ch-wifi', {
				h: 110, lo: sc.lo, hi: sc.hi, colors: [C1],
				bands: [
					{ from: sc.good, to: sc.hi, color: 'rgba(47,182,115,.07)', label: 'good' },
					{ from: sc.fair, to: sc.good, color: 'rgba(255,193,7,.06)', label: 'fair' },
					{ from: sc.lo, to: sc.fair, color: 'rgba(224,84,78,.06)', label: 'weak' },
				],
			});
		}
		$$('.mj-cap-wifi').forEach(el => { el.textContent = sc ? sc.cap : 'Wi-Fi link'; });
		const u = $('#st-wifi-unit');
		if (u) u.textContent = sc ? sc.unit : '';
		if (host) host.hidden = !sc;
		const none = $('#st-wifi-none');
		if (none) {
			none.hidden = !!sc;
			none.textContent = 'This adapter reports no signal reading — ' +
				'only the link facts below.';
		}
	}

	function updateWifi(s, v) {
		const has = ['wifi_rssi_dbm', 'wifi_link_quality_ratio', 'wifi_bitrate_mbps',
			'wifi_retries_total', 'wifi_missed_beacons_total'].some(k => k in v);
		const tile = $('#st-wifi-tile'), panel = $('#st-wifi-panel');
		// The block is not frozen at first sight: a link arriving later must
		// mount it, and one leaving (interface down) must hide it again
		// rather than overwrite rows with "undefined dBm".
		if (panel) panel.hidden = !has;
		if (!has) {
			if (tile) tile.hidden = true;
			// An interface that has gone is not a measure that has lapsed, so
			// its absence must not count towards giving one up.
			wifiMissing = 0;
			return;
		}
		const cur = WIFI_SCALE[wifiUnit];
		wifiMissing = (cur && !(cur.key in v)) ? wifiMissing + 1 : 0;
		const unit = wifiMeasure(v, wifiUnit, wifiMissing >= beats(WIFI_LAPSE_MS));
		if (unit !== wifiUnit) mountWifi(unit);
		// A KPI tile is a headline number with a unit under a caption. An
		// adapter that reports no signal reading has no headline to give it,
		// and a tile showing a dash is the #435 complaint in miniature — so
		// there is no tile, and the panel below carries the facts and says
		// why. Judged every poll, since a reading arriving later brings it
		// back.
		if (tile) tile.hidden = wifiUnit === null;
		const sc = WIFI_SCALE[wifiUnit];
		const val = $('#st-wifi-val'), gr = $('#st-wifi-grade');
		// A single gauge can go missing on its own — the level does while the
		// link re-associates, since the collector refuses a non-negative one.
		const r = sc && (sc.key in v) ? v[sc.key] : null;
		if (val) val.textContent = r != null ? r : '–';
		const grade = wifiGrade(v, wifiUnit);
		if (gr) {
			gr.textContent = '';
			if (grade) {
				const d = document.createElement('span');
				d.className = grade[1]; d.textContent = '● ';
				gr.appendChild(d);
				gr.appendChild(document.createTextNode(grade[0] +
					('wifi_bitrate_mbps' in v ? ' · ' + v.wifi_bitrate_mbps + ' Mb/s' : '')));
			}
		}
		if (r != null) { pushSpark(sparks.wifi, r); pushChart(chWifi, [r]); }
		const now = $('#st-wifi-now');
		if (now) now.textContent = r != null ? r + sc.unit : '';
		// Gauges with units, counters as per-second rates — a retry *rate*
		// climbing with a sagging signal is the whole story. The quality is
		// left out of this line when it is the one being plotted above, where
		// it already has a number, a scale and a grade.
		//
		// The bitrate lives on the tile's grade line and appears here only
		// when there is no grade line for it to live on — keyed on the grade
		// rather than on the measure, so that on a poll where the reading has
		// blinked out it MOVES rather than going out altogether. Either is a
		// change on the screen, and of the two a fact that relocates beats a
		// fact that disappears.
		const parts = [];
		if ('wifi_link_quality_ratio' in v && wifiUnit !== 'pct')
			parts.push('quality ' + v.wifi_link_quality_ratio + ' %');
		if ('wifi_snr_db' in v) parts.push('SNR ' + v.wifi_snr_db + ' dB');
		if ('wifi_bitrate_mbps' in v && !grade)
			parts.push(v.wifi_bitrate_mbps + ' Mb/s');
		if (s.prev && s.dt > 0) {
			[['wifi_retries_total', 'retries'], ['wifi_missed_beacons_total', 'missed beacons']].forEach(k => {
				if (k[0] in v && k[0] in s.prev.v)
					parts.push(k[1] + ' ' + Math.max(0, (v[k[0]] - s.prev.v[k[0]]) / s.dt).toFixed(1) + '/s');
			});
		}
		const sub = $('#st-wifi-sub');
		if (sub) sub.textContent = parts.join(' · ');
	}

	// ── cellular modem ──────────────────────────────────────────────────────
	// The modem_* gauges majestic reads over the modem's AT port; scale, grade
	// and sentences are main.js's (MJ_LTE_SCALE, mjLteGrade, mjLteState),
	// shared with the live player and the Network page. Mounted on the first
	// sample that carries one and hidden again when they go — the modem
	// powered off, or unplugged.
	let chLte = null;

	function mountLte() {
		const sc = MJ_LTE_SCALE;
		sparks.lte = makeSpark('#spark-lte', C1, null, null);
		chLte = makeChart('#ch-lte', {
			h: 110, lo: sc.lo, hi: sc.hi, colors: [C1],
			bands: [
				{ from: sc.good, to: sc.hi, color: 'rgba(47,182,115,.07)', label: 'good' },
				{ from: sc.fair, to: sc.good, color: 'rgba(255,193,7,.06)', label: 'fair' },
				{ from: sc.lo, to: sc.fair, color: 'rgba(224,84,78,.06)', label: 'weak' },
			],
		});
	}

	function updateLte(s, v) {
		const st = mjLteState(v, s.m && s.m.info.modem_info);
		const tile = $('#st-lte-tile'), panel = $('#st-lte-panel');
		if (panel) panel.hidden = !st;
		if (!st) {
			if (tile) tile.hidden = true;
			return;
		}
		if (!chLte) mountLte();
		const r = (MJ_LTE_SCALE.key in v) ? v[MJ_LTE_SCALE.key] : null;
		// No headline without a reading: a modem still searching has no RSRP,
		// and a tile showing a dash under "LTE signal" says nothing true.
		if (tile) tile.hidden = r == null;
		const val = $('#st-lte-val'), gr = $('#st-lte-grade'), now = $('#st-lte-now');
		if (val) val.textContent = r != null ? r : '–';
		if (now) now.textContent = r != null ? r + ' dBm' : '';
		const grade = mjLteGrade(v);
		if (gr) {
			gr.textContent = '';
			if (grade) {
				const d = document.createElement('span');
				d.className = grade[1]; d.textContent = '● ';
				gr.appendChild(d);
				gr.appendChild(document.createTextNode(grade[0]));
			}
		}
		if (r != null) { pushSpark(sparks.lte, r); pushChart(chLte, [r]); }
		const state = $('#st-lte-state');
		if (state) { state.textContent = st[0]; state.className = 'x-small ' + st[1]; }
		const parts = [];
		if ('modem_rsrq_db' in v) parts.push('RSRQ ' + v.modem_rsrq_db + ' dB');
		if ('modem_sinr_db' in v) parts.push('SINR ' + v.modem_sinr_db + ' dB');
		if ('modem_rssi_dbm' in v) parts.push('RSSI ' + v.modem_rssi_dbm + ' dBm');
		if ('modem_earfcn' in v) parts.push('EARFCN ' + v.modem_earfcn);
		const sub = $('#st-lte-sub');
		if (sub) sub.textContent = parts.join(' · ');
	}

	// ── snapshot tile ───────────────────────────────────────────────────────
	// /image.jpg polled every 5s — decoded off-screen first so a slow or
	// failed fetch never blanks the tile, only leaves the last frame standing.
	function startPreview(cfg) {
		const img = $('#st-prev-img'), off = $('#st-prev-off'), note = $('#st-prev-note');
		if (!img || !off) return;
		// /image.jpg is the independent JPEG channel — jpeg.enabled is the
		// only gate. A camera streaming sub-only still has its snapshot.
		if (mjGet(cfg, 'jpeg.enabled') !== true) {
			off.textContent = 'Snapshots are disabled — open Live for video';
			return;
		}
		// `busy` is the in-flight probe's start time, not a boolean: a request
		// the browser never settles (half-dead link) would otherwise pin it
		// true and stop the poll for good. After 15s the probe is abandoned —
		// the token check makes its late events no-ops, so an old response
		// can never clobber a newer frame.
		//
		// The fetch goes through apiFetch, not Image.src: every same-origin
		// request that can be answered 401 must ride the shared pair (the
		// X-Requested-With declaration plus the login redirect), or an
		// expired session turns the 5s poll into the native auth prompt that
		// machinery exists to prevent. The blob is still decoded off-screen
		// before the visible swap, and the superseded frame's URL is revoked.
		let busy = 0, ctl = null;
		const fail = () => {
			if (img.hidden) off.textContent = 'Snapshot unavailable';
			else if (note) note.textContent = 'snapshot stalled — retrying';
		};
		const tick = () => {
			if (document.hidden) return;
			if (busy && Date.now() - busy < 15000) return;
			// Superseding a stuck probe also cancels it — abandoned fetches
			// must not pile up on the half-dead link that stranded them. The
			// token check keeps the aborted request's rejection a no-op.
			if (ctl) ctl.abort();
			ctl = new AbortController();
			busy = Date.now();
			const mine = busy;
			apiFetch('/image.jpg?_=' + Date.now(), { cache: 'no-store', signal: ctl.signal })
				.then(r => r.ok ? r.blob() : Promise.reject(r.status))
				.then(blob => {
					if (busy !== mine) return;
					const url = URL.createObjectURL(blob);
					const probe = new Image();
					probe.onload = () => {
						if (busy !== mine) { URL.revokeObjectURL(url); return; }
						busy = 0;
						// The frame is decoded and in hand, so the IR-cut look
						// costs one 160x90 drawImage and nothing else — no
						// fetch, no session slot, no camera-side work. Reading
						// it here rather than on a timer of its own is also
						// what keeps the streak counting real frames.
						readIrcutPicture(probe);
						const old = img.src;
						img.src = url;
						img.hidden = false;
						off.hidden = true;
						if (note) note.textContent = 'snapshot · updates every 5 s';
						if (old.startsWith('blob:')) URL.revokeObjectURL(old);
					};
					probe.onerror = () => {
						URL.revokeObjectURL(url);
						if (busy !== mine) return;
						busy = 0;
						fail();
					};
					probe.src = url;
				})
				.catch(() => {
					if (busy !== mine) return;
					busy = 0;
					fail();
				});
		};
		tick();
		setInterval(tick, 5000);
	}

	// Absent reads as "not at maximum" rather than as a row of its own: every
	// current daemon publishes this gauge — HiSilicon reads it from the SDK,
	// Ingenic and SigmaStar derive it from their AE's own limits — but an
	// older daemon or an Ingenic T40 does not, and a camera that cannot
	// answer must say nothing here, not zero.
	function setLumaNote(v) {
		const note = $('#st-luma-note');
		if (!note) return;
		note.textContent = (v && v.isp_exposureismax > 0)
			? 'Exposure at maximum — the sensor has no shutter or gain left, ' +
				'so a darker scene now just reads darker. Normal after dusk.'
			: '';
	}

	// The encoder's own verdict on whether it is meeting its rate, in a line.
	//
	// The judgement is the camera's -- venc0_rc_state is reached over a thirty
	// second window with its own hysteresis, and it is what the camera log
	// says. Deriving a second opinion here from the byte counter would smooth
	// an already-smoothed number and disagree with the log the moment the two
	// drifted. Empty string on the negative branch rather than an early
	// return, so a verdict that has been withdrawn clears the line.
	function setEncNote(s) {
		const note = $('#st-enc-note');
		if (!note) return;
		note.textContent = (s && window.MajesticRcCheck)
			? window.MajesticRcCheck.note(s, encCfg, 0)
			: '';
	}

	function onSample(s) {
		if (!s.ok) {
			// Tracking consumes EVERY sample, failures included, and is not
			// inside the two-failure gate below. The blind run is a duration
			// measured from when it started, so a poll that is merely skipped
			// leaves the clock running: one failed heartbeat in the middle of a
			// dark stretch would have had the next good sample bill the whole
			// outage as blindness nobody watched, and ten seconds of that is a
			// finding. An unreachable camera is not a camera reporting
			// darkness — the same reasoning as the IR-cut tracker's.
			if (vidTrack) vidTrackNow = vidTrack.push(s, performance.now() / 1000);
			// What is DISPLAYED still waits for the second failure, so a single
			// dropped poll does not flap a banner off and on again.
			//
			// With no current data there is no evidence the condition alerts
			// still hold — clear them rather than presenting the last good
			// sample's warnings as current next to "not responding".
			if (s.fails >= failsShown()) {
				setLumaNote(null);
				setEncNote(null);
				renderNoVideo(s);
				// Not cleared, narrowed: an unset irCutPin1 is still unset
				// while the camera is unreachable, but a day/night
				// disagreement is a claim about right now, and there is no
				// right now to read. Passing no sample drops exactly the
				// findings that needed one.
				renderIrcut(null);
			}
			setAlert('#st-alert-stale', s.fails >= failsShown());
			// No new sample, but time still passes: redraw so the traces age
			// toward the left edge instead of standing at "now" through an
			// outage they know nothing about.
			MC.renderAll();
			return;
		}
		setAlert('#st-alert-stale', false);
		const v = s.m.v;
		lastV = v;
		// Rebuilt, not only built once: the first heartbeat can beat the ISP
		// up — majestic answers /metrics before the vendor SDK does, and a
		// SigmaStar daemon whose CUS3A call fails emits no isp_* at all — and
		// the panel then said "This SoC reports no ISP metrics" until the page
		// was reloaded. A row set is for the gauges that exist; a gauge
		// arriving late is the same fact arriving later. Sparkline history
		// restarts on rebuild, which is the price of not freezing the panel to
		// whatever the first sample happened to carry.
		if (!ispEls || ISP_ROWS.some(r => (r[0] in v) && !(r[0] in ispEls)) ||
			(mdEnabled && 'md_rects_recv_total' in v && !motionEl))
			buildImaging(v);

		if (s.cpu != null) {
			$('#st-cpu').textContent = s.cpu.toFixed(0);
			pushSpark(sparks.cpu, s.cpu);
		}
		if (s.memPct != null) {
			$('#st-ram').textContent = s.memPct.toFixed(0);
			pushSpark(sparks.ram, s.memPct);
			$('#st-ram-mb').textContent = (((s.memTotal - s.memAvail) / 1048576) | 0) + ' / ' + ((s.memTotal / 1048576) | 0) + ' MB';
			renderMemory(v, s);
		}
		if (s.temp != null) {
			const el = $('#st-temp');
			el.textContent = s.temp.toFixed(0);
			el.className = s.temp >= 85 ? 'text-danger' : s.temp >= 70 ? 'text-warning' : '';
			pushSpark(sparks.temp, s.temp);
		} else if (!tempAbsent) {
			// Not every SoC can say — the Ingenic T31 exposes no temperature
			// at all — so state that once instead of showing "–" forever.
			tempAbsent = true;
			$('#st-temp').textContent = 'n/a';
			$('#st-temp-u').hidden = true;
			$('#spark-temp').hidden = true;
			$('#st-temp-note').textContent = 'no temperature sensor on this SoC';
		}
		if ('node_load1' in v) $('#st-load').textContent = v.node_load1.toFixed(2);
		if (s.sysUptimeS != null) $('#st-uptime').textContent = uptimeStr(s.sysUptimeS);
		$('#st-uptime-mj').textContent = s.mjUptimeS != null ? uptimeStr(s.mjUptimeS) : '–';
		$('#st-hls').textContent = v.hls_clients_total | 0;

		const dn = $('#st-daynight');
		// A gauge this majestic does not publish reads as "not reported", never
		// as day with the filter closed. The source word says who decided —
		// absent on daemons that predate night_mode_source, and unsaid for 0
		// (manual is the absence of a decider, not a decider).
		const srcWord = ['', ' · sensor pin', ' · thresholds', ' · ADC',
			' · auto', ' · sun', ' · set times'][v.night_mode_source] || '';
		// 2 is the camera saying it is deciding on the legacy thresholds. Asked
		// of the gauge rather than of the config, because the gauge is the
		// camera's own verdict about what it is actually running.
		setAlert('#st-alert-legacy',
			v.night_mode_source === 2 && !legacyDismissed());
		// A dimmable lamp reports its duty; only then is a percentage said.
		// A switched lamp keeps on/off, and an absent gauge stays unknown.
		const duty = v.night_light_duty;
		const lampWord = typeof duty === 'number' && duty >= 0 ? duty + '%'
			: s.light == null ? '?' : (s.light ? 'on' : 'off');
		if (dn) dn.textContent = s.night == null ? 'Day / night not reported'
			: (s.night ? '🌙 Night' : '☀️ Day') +
				' · IR-cut ' + (s.ircut == null ? '?' : (s.ircut ? 'on' : 'off')) +
				' · lamp ' + lampWord +
				srcWord;
		// What the light sensor reads, next to the mode it led to. 0 is a real
		// reading -- a dark room -- and an absent gauge is not one, so the line
		// goes away instead of showing a zero. It is not part of #st-daynight:
		// that one is a live region, and this number moves on every poll.
		const lr = $('#st-light-raw');
		if (lr) {
			lr.hidden = typeof v.night_adc_raw !== 'number';
			lr.textContent = lr.hidden ? '' : 'Light sensor reads ' + v.night_adc_raw;
		}
		renderIrcut(s);
		refreshWiring();
		// Only SigmaStar reports the empty-wakeup run; a sustained one means
		// the encoder has stopped producing frames while all else looks alive.
		// The encoder tile and chart obey the same rule as Wi-Fi and
		// temperature: they mount only when this camera can actually measure.
		// A counter stuck at 0 means the SoC's byte accounting is absent, not
		// a silent encoder; once it has climbed past zero a genuine 0.0 rate
		// still shows, because the counter itself stays > 0.
		const encHas = ('venc0_rcvd_bytes' in v) && v.venc0_rcvd_bytes > 0;
		const encTile = $('#st-enc-tile'), encPanel = $('#st-enc-panel');
		if (encTile) encTile.hidden = !encHas;
		if (encPanel) encPanel.hidden = !encHas;

		if (vidTrack) vidTrackNow = vidTrack.push(s, performance.now() / 1000);
		renderNoVideo(s);
		// isp_exposureismax used to raise a banner of its own. It says the
		// scene is darker than the sensor can compensate for, which is true and
		// ordinary at dusk — so it fired every night and stood until morning,
		// which is exactly what the reporter of #273 predicted it would do.
		// It is not withdrawn, it is demoted: beside the luminance it explains
		// it is an observation, and the banner slot is left for faults. (The
		// no-video finding above is the one place this gauge still accuses,
		// and only when the metered luminance is zero with it, which no real
		// scene produces.)
		//
		if ('isp_avelum' in v) {
			const p = $('#st-luma-panel');
			if (p && p.hidden) {
				p.hidden = false;
				chLuma = makeChart('#ch-luma', {
					h: 110, lo: 0, hi: 255, colors: [C1],
					fmt: x => String(Math.round(x)),
					bands: [{ from: 0, to: 20, color: 'rgba(255,193,7,.10)' }],
				});
			}
			pushChart(chLuma, [v.isp_avelum]);
			const now = $('#st-luma-now');
			if (now) now.textContent = v.isp_avelum + ' / 255';
		}
		// Outside the luminance block on purpose. The note is a statement
		// about right now, so it is rewritten on every sample and cleared with
		// the other condition readings when the camera stops answering —
		// otherwise it sits under the chart saying the sensor has no shutter
		// left beside a banner saying the camera is not responding, which is
		// the last good sample presented as current.
		setLumaNote(v);
		setEncNote(s);

		if (s.prev && s.dt > 0) {
			// A negative delta is a counter reset or an interface bounce, not
			// zero traffic — null invalidates the interval so the chart breaks
			// the run instead of plotting a false outage (same treatment as
			// the venc byte counters below).
			const dRx = s.rx - s.prev.rx, dTx = s.tx - s.prev.tx;
			pushChart(chNet, [
				dTx >= 0 ? dTx / s.dt * 8 / 1e6 : null,
				dRx >= 0 ? dRx / s.dt * 8 / 1e6 : null,
			]);

			// Measured encoder output. A counter still at 0 means this SoC's
			// byte accounting is absent, not a silent encoder — printing
			// "0.0" over a dead counter would read as an outage. Cleared, not
			// skipped or clamped, when no valid delta exists: a daemon
			// restart resets or removes the counter, and a reset counter that
			// has already climbed past zero yields a negative delta.
			const d0 = v.venc0_rcvd_bytes && ('venc0_rcvd_bytes' in s.prev.v)
				? v.venc0_rcvd_bytes - s.prev.v.venc0_rcvd_bytes : null;
			const encEl = $('#st-enc'), encNow = $('#st-enc-now');
			if (d0 != null && d0 >= 0) {
				const mb = d0 / s.dt * 8 / 1e6;
				if (encEl) encEl.textContent = mb.toFixed(1);
				if (encNow) encNow.textContent = mb.toFixed(1) + ' Mbit/s';
				pushSpark(sparks.enc, mb);
				pushChart(chEnc, [mb]);
			} else {
				if (encEl) encEl.textContent = '–';
				if (encNow) encNow.textContent = '';
			}
			const br1 = $('#st-br1');
			if (br1) {
				const d1 = v.venc1_rcvd_bytes && ('venc1_rcvd_bytes' in s.prev.v)
					? v.venc1_rcvd_bytes - s.prev.v.venc1_rcvd_bytes : null;
				br1.textContent = d1 != null && d1 >= 0 ? ' · measured ' + humanRate(d1 / s.dt) : '';
			}

			if (motionEl) {
				if ('md_rects_recv_total' in v && 'md_rects_recv_total' in s.prev.v) {
					const r = Math.max(0, (v.md_rects_recv_total - s.prev.v.md_rects_recv_total) / s.dt);
					const a = Math.max(0, ((v.md_rects_acc_total || 0) - (s.prev.v.md_rects_acc_total || 0)) / s.dt);
					motionEl.textContent = r.toFixed(1) + '/s · ' + a.toFixed(1) + ' in ROI';
					pushSpark(motionSpark, r);
				} else {
					motionEl.textContent = '–';
				}
			}
		}

		if (ispEls) Object.keys(ispEls).forEach(k => {
			ispEls[k].textContent = k === 'isp_fps' && cfgFps0
				? v[k] + ' (set ' + cfgFps0 + ')' : String(v[k]);
			pushSpark(ispSparks[k], v[k]);
		});

		updateWifi(s, v);
		updateLte(s, v);
	}

	// One element per value, textContent throughout — these strings come from
	// the camera's config, and device-derived text must never reach innerHTML.
	function el(tag, cls, text) {
		const e = document.createElement(tag);
		if (cls) e.className = cls;
		if (text != null) e.textContent = text;
		return e;
	}

	function renderStreams() {
		if (typeof mjConfig !== 'function') return;
		mjConfig().then(cfg => {
			// mjConfig resolves {} on a failed fetch. Empty is "unknown", not
			// "everything disabled" — keep the loading states and try again
			// rather than rendering a camera with no streams and no snapshot.
			if (!cfg || !Object.keys(cfg).length) {
				const off = $('#st-prev-off');
				if (off) off.textContent = 'waiting for camera config…';
				setTimeout(renderStreams, 10000);
				return;
			}
			cfgFps0 = mjGet(cfg, 'video0.fps') || null;
			mdEnabled = mjGet(cfg, 'motionDetect.enabled') === true;
			// The config may resolve after the first sample already built the
			// ISP panel without its Motion row — rebuild against the last
			// sample now that mdEnabled is known.
			if (lastV) buildImaging(lastV);

			const main = mjGet(cfg, 'video0.enabled') === true;
			const codec = String(mjGet(cfg, 'video0.codec') || '?').toUpperCase();
			const size = mjGet(cfg, 'video0.size') || '?';
			const br = mjGet(cfg, 'video0.bitrate');

			// Encoder tile + chart learn the configured target.
			if (main && br) {
				encSetMbit = br / 1000;
				encCfg = { bitrate: br, fps: cfgFps0 };
				$('#st-enc-sub').textContent = 'of ' + encSetMbit.toFixed(1) + ' set · ' + codec;
				if (chEnc) {
					chEnc.cfg.hi = Math.max(MC.niceCeil(encSetMbit * 1.15), 2);
					chEnc.cfg.ref = { v: encSetMbit, label: 'set ' + encSetMbit.toFixed(1) };
					// Everything above the set rate, shaded, so a sustained
					// overshoot reads as history rather than as a number that
					// happens to be large right now. A band and not a second
					// `ref`: cfg.ref is singular and sits outside the
					// auto-scale pass, so a second level above the data would
					// silently vanish, while bands are scaled with the series
					// and `to: null` is the supported "and everything above".
					chEnc.cfg.bands = [
						{ from: encSetMbit, to: null, color: 'rgba(255,193,7,.10)' },
					];
				}
			}
			// The chip names the stream the play button opens — the picture
			// itself is the JPEG channel (the bar below it says "snapshot"),
			// so the chip says MAIN outright instead of letting the main
			// stream's codec and size read as facts about the shown image.
			const chip = $('#st-prev-chip');
			if (chip && main) {
				chip.textContent = 'MAIN · ' + codec + ' ' + size + (cfgFps0 ? ' · ' + cfgFps0 + ' fps' : '');
				chip.hidden = false;
			}
			startPreview(cfg);

			// Streams card, slim: the main stream's facts live on the picture
			// and the encoder chart, so only its target and the other outputs
			// are stated here.
			const host = $('#streams'); if (!host) return;
			host.textContent = '';
			host.appendChild(el('div', 'x-small text-secondary', main
				? 'Main stream is on the picture' + (br ? ' — set ' + br + ' kbit/s' : '')
				: 'Main stream is disabled.'));
			if (mjGet(cfg, 'video1.enabled') === true) {
				const scodec = String(mjGet(cfg, 'video1.codec') || '?').toUpperCase();
				const sfps = mjGet(cfg, 'video1.fps');
				const sbr = mjGet(cfg, 'video1.bitrate');
				const row = el('div');
				row.appendChild(el('span', 'badge text-bg-primary me-2', 'Sub'));
				row.appendChild(el('span', 'fw-semibold me-1', mjGet(cfg, 'video1.size') || '?'));
				row.appendChild(el('span', 'badge text-bg-light border', scodec));
				const sub = el('div', 'x-small text-secondary mt-1',
					(sfps ? sfps + ' fps' : '') + (sbr ? ' · ' + sbr + ' kbit/s' : ''));
				const meas = el('span');
				meas.id = 'st-br1';
				sub.appendChild(meas);
				row.appendChild(sub);
				host.appendChild(row);
			} else {
				host.appendChild(el('div', 'x-small text-secondary', 'Sub stream disabled.'));
			}
			host.appendChild(el('div', 'x-small text-secondary',
				mjGet(cfg, 'jpeg.enabled') === true ? 'JPEG snapshots enabled.' : 'JPEG snapshots disabled.'));
		});
	}

	// ── memory: the one reading here whose subject is a trend ───────────────
	// The tile answers "how full is it". Nothing answered "is it filling, and
	// with what" -- the reporter of majestic#311 watched memory climb 50% to
	// 80% in five minutes against a horizontal line. Measured on a lab camera
	// with this file's own code, that climb drew 3.5px of travel in the tile's
	// 26px sparkline: a two-minute window, of which 23 of the 36 points had
	// already scrolled off, on a scale where the survivors were 13% of the box.
	//
	// Auto-scaling the tile is not the fix, and the same camera says why: left
	// alone it drifts 0.06 points in three minutes, and fitted to the box that
	// is a full-height seismograph -- idle would look worse than dying. A fixed
	// scale is the right way to draw a LEVEL. What was missing was an
	// instrument for the TREND, so the tile keeps its scale, both it and the
	// panel below widen to an hour, and the panel carries the split.
	//
	// One slot clock serves both, in SECONDS rather than in polls: the
	// heartbeat arms its next tick 2s after the last one settled and skips a
	// failed poll entirely, so counting polls would have the two drawing
	// different spans while claiming one.
	const MEM_SLOT = 10;   // seconds per point: 360 points an hour
	const MEM_WIN = 3600;
	// The window GROWS to the smallest rung that still holds everything this
	// page has collected, up to the hour. An hour-wide plot is 98% empty for
	// its first hour, and a reader who opens the Dashboard to ask about memory
	// should not be shown a blank box with the answer squeezed against the
	// right edge. It stays honest only because the caption is derived from the
	// window rather than written beside it -- the axis reads -2 min, -5 min,
	// -10 min, -20 min, -40 min, -1 h in turn, and each of those is true when
	// it is printed. The steps are 2.5x then 2x, so the plot never drops below
	// about 40% full when one is taken; a ladder that trebled would put the
	// reader back in front of the crowded-into-the-corner picture this panel
	// exists to stop drawing.
	const MEM_RUNGS = [120, 300, 600, 1200, 2400, MEM_WIN];
	let memSlot = -1, chMem = null, memSeen = false, memT0 = 0;

	// Slices of what the kernel reports, named for what they mean rather than
	// for what /proc/meminfo calls them. The contiguous pool is where the
	// vendor SDK keeps the video buffers, and on a HiSilicon camera it is by
	// far the largest thing held -- 47 of the 57 MB on this repo's own
	// hi3516ev300 fixture. Anonymous pages are what programs hold;
	// unreclaimable slab and its neighbours are the kernel's own, which is
	// where a driver's buffers show on a camera transmitting continuously;
	// Shmem is the RAM filesystem.
	//
	// The last slice is the REMAINDER, and it is what makes the picture add
	// up. Without it the named parts came to a tenth of the total the note
	// states right underneath them, so a camera leaking video buffers -- the
	// majestic#311 case, on the SoC family it was reported from -- would climb
	// to 90% with every line in this panel flat. A reader told the camera is
	// full and shown nothing that grew is worse served than one shown no panel
	// at all. Naming what cannot be attributed is the honest way to keep the
	// parts reconciled with the whole.
	//
	// The pool is the DERIVED slice, not a read one, and that is the whole of
	// why: pages the CMA allocator has not claimed are movable, so the RAM
	// filesystem is served out of the same region. Measured on a lab camera,
	// writing 15.5 MB into tmpfs raised the pool's used figure by exactly the
	// same 15.5 MB, and reporting the raw difference claimed 31 MB of growth
	// for 15.5 MB of it -- inventing a video-buffer leak that had not
	// happened, which is a worse failure than the one this panel was written
	// to fix. So the pool is what remains of it once the things that CAN live
	// there and are already named have been taken out. It floors at zero,
	// which under-claims on a camera whose programs outweigh a small pool, and
	// under-claiming is the safe direction: the remainder catches what is left
	// either way.
	//
	// An absent key is not a zero. A slice this camera cannot report comes back
	// null, which charts.js draws as a hole and the legend drops, instead of a
	// floor that would read as "nothing here" (issue #322).
	function memSlices(v, held) {
		const has = k => ('node_memory_' + k + '_bytes') in v;
		const g = k => v['node_memory_' + k + '_bytes'];
		const prog = has('AnonPages') ? g('AnonPages') : null;
		const disk = has('Shmem') ? g('Shmem') : null;
		// Slab is unmovable and never lives in the pool, so it is not netted
		// off; anonymous pages and the RAM filesystem are movable and can be.
		const pool = has('CmaTotal') && has('CmaFree')
			? Math.max(0, g('CmaTotal') - g('CmaFree') - (prog || 0) - (disk || 0))
			: null;
		const named = [
			pool, prog,
			has('SUnreclaim')
				? g('SUnreclaim') + (has('KernelStack') ? g('KernelStack') : 0) +
					(has('PageTables') ? g('PageTables') : 0)
				: null,
			disk,
		];
		const sum = named.reduce((a, x) => a + (x || 0), 0);
		return named.concat([held != null ? Math.max(0, held - sum) : null]);
	}

	const MEM_NAMES = ['Video buffers', 'Programs', 'Kernel', 'RAM disk', 'Other'];
	// How far above both ends of the window a peak has to stand before the note
	// names it. A megabyte, because the deltas print to a tenth and a swing
	// smaller than this is the ordinary breathing of a running camera rather
	// than something that happened.
	const MEM_PEAK = 1;
	const MEM_LEGEND = ['#st-mem-lg-vid', '#st-mem-lg-prog', '#st-mem-lg-krn',
		'#st-mem-lg-disk', '#st-mem-lg-other'];
	const memHas = [false, false, false, false, false];

	// How much time the trace actually holds, which is only the full window
	// once the page has been open that long. Saying "the last hour" over four
	// minutes of samples would be the same kind of untruth this panel exists
	// to stop telling.
	function spanWords(sec) {
		if (sec < 90) return Math.round(sec) + ' s';
		const m = Math.round(sec / 60);
		if (m < 60) return m + ' min';
		const h = (m / 60) | 0, r = m % 60;
		return h + ' h' + (r ? ' ' + r + ' min' : '');
	}

	// The sentence under the chart, built from the points the chart is holding.
	// Pure and separate because it is the half of this panel that people quote
	// and screenshot, and it is the half that got the reporter's own leak
	// wrong -- so it is worth being able to test without a DOM.
	function memSentence(pts, held, total) {
		let txt = 'Holding ' + (held / 1048576 | 0) + ' of ' +
			(total / 1048576 | 0) + ' MB.';
		if (pts.length < 2) return txt;
		const a = pts[0], b = pts[pts.length - 1], parts = [], rose = [];
		for (let i = 0; i < MEM_NAMES.length; i++) {
			// Each slice's OWN first and last, not the window's: a slice the
			// camera did not report at one end must not silence it at the
			// other, which is how a pool that appeared mid-window used to lose
			// its whole story to a single null.
			let first = null, last = null, top = -Infinity, any = false;
			for (let j = 0; j < pts.length; j++) {
				const x = pts[j].v[i];
				if (x == null) continue;
				if (first === null) first = x;
				last = x;
				if (x > top) top = x;
				if (x) any = true;
			}
			// Never reported, or reported as nothing the whole way: naming it
			// costs a clause and says nothing about this camera.
			if (first === null || !any) continue;
			// A tenth of a megabyte is the resolution here, so a change too
			// small to print gets no sign: "Kernel 0.0" rather than
			// "Kernel \u22120.0", which claims a direction it cannot see.
			const d = last - first, mag = Math.abs(d).toFixed(1);
			parts.push(MEM_NAMES[i] + ' ' +
				(mag === '0.0' ? '' : d < 0 ? '\u2212' : '+') + mag);
			// The two ends of the window are not the story when something grew
			// and was then given back. The reporter of #322 ran this on their
			// own camera and it drew Other climbing 10 to 24.5 MB and falling
			// back as the stream stopped, under a sentence reading "Other
			// -0.1 MB". Saying nothing happened while something did is the
			// exact fault this panel exists to stop committing, so a peak that
			// clears both ends by a margin worth printing is named outright.
			if (top - Math.max(first, last) >= MEM_PEAK)
				rose.push(MEM_NAMES[i] + ' rose to ' + top.toFixed(1) +
					' MB and came back');
		}
		if (parts.length)
			txt += ' Over the last ' + spanWords(b.t - a.t) + ': ' +
				parts.join(', ') + ' MB.';
		if (rose.length) txt += ' ' + rose.join('. ') + '.';
		return txt;
	}

	function renderMemory(v, s) {
		const held = s.memTotal - s.memAvail;
		const slices = memSlices(v, held);
		if (!memSeen) {
			// Every panel here mounts per what the camera turns out to report.
			if (slices.every(x => x == null)) return;
			memSeen = true;
			const p = $('#st-mem-row');
			if (p) p.hidden = false;
			memT0 = performance.now() / 1000;
			chMem = makeChart('#ch-mem', {
				h: 110, lo: 0, hi: null, win: MEM_RUNGS[0],
				// What counts as a hole follows how often this pushes: three
				// missed slots, not the 8s a 2s-paced chart would want.
				gap: MEM_SLOT * 3,
				colors: [C4, C1, C3, C2, MUTE],
			});
		}
		// Which slices are worth drawing is re-asked every sample, not settled
		// on the first: one that starts reporting later would otherwise draw a
		// line the legend does not name — a gauge that arrives late still gets
		// its row. It is one-way, because the chart keeps what a slice
		// has already drawn and a key that named it must not go with the gap.
		//
		// The bar is a slice that has ever been NON-ZERO, not one that has
		// ever been reported. A kernel built with contiguous-pool support but
		// no pool to speak of answers the question with a zero rather than by
		// staying silent, and on the reporter's gk7205v210 that put a
		// permanently flat line along the axis and took a legend slot for
		// something the camera does not have (#322). What is withheld is the
		// LINE and the legend entry, through the chart's own `hide` — never
		// the value, which goes in as measured. Pushing null to hide it also
		// says the value was unknown, and a pool that sat at zero and then
		// rose and fell then went unreported because the window still opened
		// on one of those nulls.
		MEM_LEGEND.forEach((id, i) => {
			if (slices[i]) memHas[i] = true;
			const e = $(id);
			if (e) e.hidden = !memHas[i];
		});
		if (chMem) chMem.cfg.hide = memHas.map(h => !h);

		const now = performance.now() / 1000, k = Math.floor(now / MEM_SLOT);
		if (k !== memSlot) {
			memSlot = k;
			if (chMem) {
				const open = now - memT0;
				for (let i = 0; i < MEM_RUNGS.length; i++)
					if (MEM_RUNGS[i] >= open || i === MEM_RUNGS.length - 1) {
						chMem.cfg.win = MEM_RUNGS[i];
						break;
					}
			}
			pushChart(chMem, slices.map(x => x == null ? null : x / 1048576));
		}

		// This tile alone is an hour wide, and says so. Four identical
		// unlabelled boxes in a row otherwise read as one time base, and the
		// span is stated as what the trace HOLDS rather than as the hour it is
		// heading for -- the same rule the panel's own caption follows.
		const rs = $('#st-ram-span'), ks = sparks.ram && sparks.ram.ks;
		if (rs) rs.textContent = ks && ks.length > 1
			? ' \u00b7 last ' + spanWords((ks[ks.length - 1] - ks[0]) * MEM_SLOT)
			: '';

		const note = $('#st-mem-note');
		if (note) note.textContent =
			memSentence(chMem ? chMem.pts : [], held, s.memTotal);
	}

	function humanKB(kb) {
		return kb >= 1024 ? (kb / 1024).toFixed(kb >= 10240 ? 0 : 1) + ' MB' : (kb | 0) + ' KB';
	}
	// HTML-escaped as well: the names are top-level entries in the overlay, which
	// is whatever anything on the camera wrote there.
	function cap(s) {
		s = s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
		return s.replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
	}

	function renderOverlay() {
		const el = $('#overlay-data'); if (!el) return;
		let d; try { d = JSON.parse(el.textContent); } catch (e) { return; }
		const bar = $('#overlay-bar'), leg = $('#overlay-legend');
		if (!bar || !d.total) return;
		const palette = ['#e0544e', '#e08a3c', '#e8c84a', '#4ca36a', '#4c60d8', '#8a5cd8', '#3ca3a3'];
		let cats = (d.cats || []).filter(c => c.kb > 0).sort((a, b) => b.kb - a.kb);
		if (cats.length > 6) {
			const tail = cats.slice(6), sum = tail.reduce((s, c) => s + c.kb, 0);
			cats = cats.slice(0, 6);
			if (sum > 0) cats.push({ name: 'other', kb: sum });
		}
		// du reports uncompressed sizes; df.used is real (compressed) flash usage.
		// Use du only for the relative split, scaled onto the actual used space.
		const sumCats = cats.reduce((s, c) => s + c.kb, 0);
		const scale = sumCats > 0 ? d.used / sumCats : 0;
		const segs = cats.map((c, i) => ({ name: c.name, kb: c.kb * scale, color: palette[i % palette.length] }))
			.filter(s => s.kb >= 1);
		if (!segs.length && d.used > 0) segs.push({ name: 'used', kb: d.used, color: '#7a7a8c' });
		bar.innerHTML = segs.map(s =>
			'<div class="seg" style="width:' + (s.kb / d.total * 100).toFixed(2) + '%;background:' + s.color + '" title="' + cap(s.name) + ' ' + humanKB(s.kb) + '"></div>'
		).join('');
		const free = Math.max(0, d.total - d.used);
		leg.innerHTML = segs.map(s =>
			'<span><i class="dot" style="background:' + s.color + '"></i>' + cap(s.name) + ' <span class="text-secondary">' + humanKB(s.kb) + '</span></span>'
		).join('') + '<span><i class="dot dot-free"></i>Free <span class="text-secondary">' + humanKB(free) + '</span></span>';
	}

	let chEnc = null, chNet = null, chLuma = null;

	function init() {
		renderOverlay();
		sparks.cpu = makeSpark('#spark-cpu', C1, 0, 100);
		// An hour on the panel's own slot clock, so the tile's trace and the
		// chart under it really are two readings of the same span.
		sparks.ram = makeSpark('#spark-ram', C1, 0, 100, MEM_WIN / MEM_SLOT, MEM_SLOT);
		sparks.temp = makeSpark('#spark-temp', C1, null, null);
		sparks.enc = makeSpark('#spark-enc', C1, 0, null);
		chEnc = makeChart('#ch-enc', { h: 150, lo: 0, hi: null, colors: [C1] });
		chNet = makeChart('#ch-net', { h: 110, lo: 0, hi: null, colors: [C1, C2] });
		renderStreams();
		// main.js is loaded without defer, so the registry exists; the poll is
		// started by initAll on window load.
		mjMetricsSubscribe(onSample);
		// Resize redraws are charts.js's job — one debounced listener for
		// every chart on the page.
	}

	if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
	else init();
})();
