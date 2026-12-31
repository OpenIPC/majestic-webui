// The settings page: majestic's own schema, rendered as a form.
//
// Nothing here knows what any particular setting means. camera.cgi hands over a
// boot blob and /api/v1/config.schema.json, and the tree, the rail, the widget
// for each row, the search and the reset all fall out of those — which is why a
// key the daemon adds appears here without anyone editing this file, and why a
// key it drops stops appearing. `docs/settings-page.md` carries that contract:
// the boot blob, the widget dispatch, save and reset, the column deal and the
// three tiers of field text.
//
// The exceptions are the panels a form row cannot be: Picture, the
// Orientation group, the OSD template builder, the motion-region editor, the
// Pins drawing and the Day / Night pad map and filter hunt. Each replaces
// several rows, and each does it the same way — the rows it stands for are
// rendered `{hidden: true}` and driven with setValue, so the save machinery,
// the dirty tracking and the per-row reset know nothing about the control and
// the fields are still there on a camera where it cannot mount.
//
// WHAT THIS FILE REFUSES:
//
// It never writes to majestic outside a Save. Every panel proposes into the
// hidden fields and raises the ordinary save bar instead — including a find
// from the IR-cut filter hunt it mounts, which is what lets the filter test go
// on refusing to judge wiring the camera was never given (`docs/day-night.md`).
//
// It never reads configuration from anywhere but the daemon, and it holds no
// second copy of a fact the daemon already keeps.
//
// Hold to compare never turns the picture over. It shows the Picture knobs at
// stock, and mirror and flip are how the camera is mounted, not how the
// picture looks: a camera hung upside down has them saved on, so "stock" for
// it was the scene flashed upside down on every press. Reset-all keeps them
// for the same reason. And a press too short to show anything says so — on a
// phone the button's label is hidden and the stream runs most of a second
// behind, so a tap ends before its own picture arrives and the button looked
// dead; a short press raises the label as a bubble, which a title attribute
// cannot do on a screen with no hover.
//
// And it stops what it started. A panel that put a listener on `document` or
// left hardware moving — the pad map's key and pointer handlers, a filter sweep
// driving pins — is torn down when the section goes, not when a replacement
// happens to mount: leaving a section detaches the only Stop button there is.
(() => {
	'use strict';

	// The shared condition evaluator (visibleWhen and x-requires). Read once,
	// here, so a page served without it degrades the same way everywhere
	// instead of throwing at the first conditional row.
	const REQ = (typeof window === 'object' && window.MajesticRequires) || null;

	// Which of a field's three texts goes where, and whether the row needs the
	// "?" that opens the rest. Resolved the same way and for the same reason:
	// without it the page keeps the two-tier hints it has always drawn, which
	// is a page that is merely less helpful rather than one that has lost its
	// search or grown a control that opens nothing.
	const HELP = (typeof window === 'object' && window.MajesticHelp) || null;
	// What a field the camera can run by itself says while nobody has set it,
	// and its name in the mode the camera is in (#582). Without it the rows
	// fall back to the plain number box they always were: less informative,
	// never wrong.
	const EXP = (typeof window === 'object' && window.MajesticExposure) || null;

	const bootEl = document.getElementById('mj-settings-boot');
	if (!bootEl) return;

	let boot;
	try {
		boot = JSON.parse(bootEl.textContent);
	} catch (e) {
		console.error('mj-settings: malformed boot data', e);
		return;
	}

	const EXCLUDE = new Set(boot.exclude || []);
	const FONTS = boot.fonts || [];
	// The part this camera is. Read from the boot blob, which camera.cgi fills
	// from sysinfo — it used to be read from `window.mjSoc`, a global no file in
	// this tree ever assigned, so the pin map's caption was empty on every
	// camera and the pin sweep had no way to know what it was scanning.
	const SOC = boot.soc || '';

	// The name a font file goes by. The setting stores a path — freetype takes
	// one — but a path is not what anybody chooses between: on the camera this
	// was written against there is exactly one face and its row read
	// "/usr/share/fonts/truetype/UbuntuMono-Regular.ttf", which is thirty
	// characters of directory in front of the four that vary.
	function fontName(path) {
		const base = String(path).split('/').pop();
		return base.replace(/\.(ttf|otf|ttc)$/i, '') || base;
	}

	// Whether this key names the file an overlay is drawn with. Both spellings,
	// because the flat osd.font IS overlay 0's and the rest are nested under it.
	function isFontPath(dot) {
		return dot === 'osd.font' || /^osd\.overlays\.\d+\.font$/.test(dot);
	}

	// Short labels + display order for the x-live image knobs in the Live
	// adjustments deck (keyed by the field's dot tail).
	//
	// The emoji that used to ride in front of each label are gone. A word in
	// small caps is denser and less ambiguous than a glyph plus the same word,
	// and emoji are not a typeface we control: 👁, on the IR filter button, has
	// no glyph in the stack the camera ships and rendered as an empty box on
	// hardware. What icons remain are inline SVG on a 20px grid.
	const LIVE_META = {
		luminance:  { label: 'Brightness' },
		contrast:   { label: 'Contrast' },
		saturation: { label: 'Saturation' },
		hue:        { label: 'Hue' },
		mirror:     { label: 'Mirror' },
		flip:       { label: 'Flip' },
		rotate:     { label: 'Rotate' },
	};
	const LIVE_ORDER = ['luminance', 'contrast', 'saturation', 'hue', 'mirror', 'flip', 'rotate'];

	// Stroked 20px-grid icons, currentColor, used on the stage chrome. Kept as
	// strings because every consumer builds its markup with innerHTML.
	const ICON = {
		reset: '<svg viewBox="0 0 20 20" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M4.2 10a5.8 5.8 0 1 0 1.9-4.3"></path><path d="M3.4 3.6v3.9h3.9"></path></svg>',
		night: '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M16.4 12.3A7 7 0 0 1 7.7 3.6a7 7 0 1 0 8.7 8.7z"></path></svg>',
		ircut: '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><circle cx="10" cy="10" r="6.6"></circle><path d="M10 3.4v13.2M4.3 6.7l11.4 6.6M4.3 13.3l11.4-6.6"></path></svg>',
		lamp: '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.6 14.4a5 5 0 1 1 4.8 0v1.7H7.6z"></path><path d="M8.2 17.6h3.6"></path></svg>',
		// A rectangle being drawn: dashed, with the crosshair centre that says
		// the next drag lands one.
		draw: '<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><rect x="3" y="4.5" width="14" height="11" rx="1.4" stroke-dasharray="2.6 2.2"></rect><path d="M10 8v4M8 10h4"></path></svg>',
		plus: '<svg viewBox="0 0 20 20" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M10 4.5v11M4.5 10h11"></path></svg>',
		trash: '<svg viewBox="0 0 20 20" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 6h11M8 6V4.2h4V6M6.3 6l.7 9.6h6l.7-9.6"></path></svg>',
		compare: '<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><rect x="2.5" y="4" width="15" height="12" rx="1.6"></rect><path d="M10 4v12"></path><path d="M4.6 8.4h3M4.6 11.6h3"></path></svg>',
		// The snapshot and fullscreen glyphs went with the buttons they sit on,
		// into mj-preview.js: a caller asking the stage for a snapshot button
		// should not also have to supply its icon.
	};

	// Scene starting points, keyed by the same dot tails as LIVE_META. They are
	// exactly that — a place to start before you tune by eye — and the panel
	// says so, because a preset presented as an answer is worse than no preset:
	// every install has its own light. Tone only; a preset must never quietly
	// change which way up the picture is.
	//
	// No Neutral. It was the four schema defaults under another name, and the
	// strip's Stock control already puts those back — two buttons for one
	// effect, side by side (#355). The status line under the chips still says
	// "Stock" when every knob is at its default, judged against the schema
	// rather than against a row of 50s, so the state has a name without a
	// second button to reach it.
	const LIVE_PRESETS = [
		{ id: 'indoor',   label: 'Indoor',    v: { luminance: 52, contrast: 46, saturation: 52, hue: 50 } },
		{ id: 'outdoor',  label: 'Outdoor',   v: { luminance: 46, contrast: 58, saturation: 54, hue: 50 } },
		{ id: 'lowlight', label: 'Low light', v: { luminance: 60, contrast: 42, saturation: 38, hue: 50 } },
	];

	// The four ways up a picture that mirror and flip reach, drawn as the
	// letter F, which the reporter of #316 asked for back after a spell of
	// arrows: an F is asymmetric both ways, so each is a different shape, which
	// is the whole reason image tooling draws its orientation chart with one.
	//
	// Four, not the eight the pad once offered. The other four need a quarter
	// turn, which the camera cannot apply live: it swaps the stream's width and
	// height and waits for Save and a pipeline reload, so those cells staged a
	// value the picture did not show (#583). The quarter turn is the Turn row
	// under the pad instead (renderPress), whose press saves it and has the
	// camera rebuild the stream, so it too moves the picture when pressed.
	//
	// The arithmetic. The sensor mirrors and flips; a vertical flip is a
	// mirror plus a half turn, so a picture is (mirrored k, turned a) with
	// k = mirror + flip mod 2 and a = 180·flip. Going back, a half turn is
	// written as mirror + flip, and the rest as a mirror alone.
	const ORIENT = [
		{ k: 0, a: 0,   label: 'Normal', title: 'As the sensor sees it', home: true },
		{ k: 0, a: 180, label: '180°',   title: 'Upside down' },
		{ k: 1, a: 0,   label: 'Mirror', title: 'Mirrored left to right' },
		{ k: 1, a: 180, label: 'Flip',   title: 'Flipped top to bottom' },
	];
	const orientOf = (mirror, flip) =>
		({ k: ((mirror ? 1 : 0) + (flip ? 1 : 0)) % 2, a: flip ? 180 : 0 });
	const configFor = (o) => (o.a === 180
		? { mirror: o.k === 0, flip: true }
		: { mirror: o.k === 1, flip: false });

	// The glyph: the frame, and the F put through the same mirror and half
	// turn as the picture.
	const GEO_FRAME = '<rect x="1.5" y="3.5" width="17" height="13" rx="1.8" opacity="0.4"></rect>';
	// A quarter turn turns the whole frame, so the glyph does too: a portrait
	// outline with the F on its side, the way the picture will stand.
	function turnSvg(deg) {
		return '<svg viewBox="0 0 20 20" width="24" height="24" fill="none" stroke="currentColor" ' +
			'stroke-width="1.3" stroke-linecap="round" aria-hidden="true">' +
			'<g transform="rotate(' + deg + ' 10 10)">' + GEO_FRAME +
			'<path d="M7.6 6.8h5.2M7.6 10h3.7M7.6 6.8v6.4" stroke-width="1.7"></path></g>' +
			'</svg>';
	}

	function orientSvg(o) {
		const tf = 'rotate(' + o.a + ' 10 10)' + (o.k ? ' translate(20,0) scale(-1,1)' : '');
		return '<svg viewBox="0 0 20 20" width="24" height="24" fill="none" stroke="currentColor" ' +
			'stroke-width="1.3" stroke-linecap="round" aria-hidden="true">' +
			GEO_FRAME +
			'<g transform="' + tf + '"><path d="M7.6 6.8h5.2M7.6 10h3.7M7.6 6.8v6.4" stroke-width="1.7"></path></g>' +
			'</svg>';
	}

	// Curated resolution presets (the de-facto set the firmware assumes), used
	// to build the resolution dropdown for the *.size fields. Options are
	// labelled "name · W×H · AR"; the backend's per-channel x-min/x-max/x-native
	// (when present) filter this to what the sensor/channel supports, and the
	// sub stream is additionally capped at the main stream's resolution.
	const RES_PRESETS = [
		[3840, 2160, '4K'], [2592, 1944, '5 MP'], [2560, 1440, '4 MP'],
		[2304, 1296, '3 MP'], [2048, 1536, '3 MP'], [1920, 1080, '1080p'],
		[1600, 1200, '2 MP'], [1280, 960, '1.3 MP'], [1280, 720, '720p'],
		[1024, 576, ''], [800, 448, ''], [704, 576, 'D1'], [640, 480, 'VGA'],
		[640, 360, 'nHD'], [352, 288, 'CIF'],
	];
	const RES_CUSTOM = '__custom__';
	// What a slider prints instead of a number when nothing is chosen. The same
	// plain word the resolution picker's "Auto · unset" entry ends on, because
	// it is the same state: the key is absent from the camera's config and the
	// camera is doing whatever it does without one.
	const UNSET_WORD = 'Unset';
	// Sizes an unset field falls back to, per the firmware's own defaulting, so
	// "no value" reads as a deliberate choice instead of an empty Custom box.
	const RES_AUTO_LABEL = {
		'video0.size': 'Auto · sensor native',
		'jpeg.size': 'Auto · follows the main stream',
	};
	// Aspect ratios are compared as numbers with a small tolerance, never as
	// reduced "W:H" strings: sensor natives are often near but not exactly 16:9
	// (imx335 4M is 2592x1520 = 1.705, 4.3 % off, reducing to "162:95"), and an
	// exact match then rejects every curated preset and empties the dropdown.
	// 4:3 sits 25 % away from 16:9, so the two buckets stay well separated.
	const AR_TOL = 0.06;
	function arNear(a, b) { return Math.abs(a - b) / b <= AR_TOL; }
	function gcdInt(a, b) { return b ? gcdInt(b, a % b) : a; }
	function resAR(w, h) { const g = gcdInt(w, h) || 1; return (w / g) + ':' + (h / g); }
	function resName(w, h) {
		const p = RES_PRESETS.find(r => r[0] === w && r[1] === h);
		if (p && p[2]) return p[2];
		const mp = w * h / 1e6;
		return (mp >= 10 ? mp.toFixed(0) : mp.toFixed(1)) + ' MP';
	}
	function resLabel(w, h) { return resName(w, h) + ' · ' + w + '×' + h + ' · ' + resAR(w, h); }
	// The width the camera sizes overlays by: the frame's own, but never more
	// than a 16:9 frame of the same height has, so that a line is not twice as
	// tall in two lenses' joined picture.
	function osdScaleWidth(w, h) { return h ? Math.min(w, h * 16 / 9) : w; }
	function parseWH(s) {
		const m = /^\s*(\d+)\s*x\s*(\d+)\s*$/i.exec(String(s == null ? '' : s));
		return m ? { w: +m[1], h: +m[2] } : null;
	}

	// `sec` is the section being shown — the page renders exactly one at a time.
	// `q` is the live search term; it filters the tree rather than replacing it.
	const state = {
		sec: boot.tab,
		q: '',
		schema: null,
		config: null,
		fields: [],
		// Rows whose text depends on fields OTHER than their own, repainted
		// by updateDirty(). Cleared with the fields, since the closures hold
		// nodes from the section being replaced.
		repaint: [],
		initial: {},
		// the mj-tree.js instance for state.schema, built on first use
		tree: null,
		// the mounted section's .mj-cols box, or null on the live/ROI leaves
		cols: null,
		// the mj-preview.js handle for whatever section is showing a picture,
		// or null. One at a time only because one section is mounted at a time —
		// the stage itself no longer cares how many of it there are.
		preview: null,
		dirtyN: 0,
		// a save whose changes need a pipeline reload leaves this set until the
		// reload actually runs, so Apply survives switching sections
		applyPending: false,
		flashPending: false,
		flashTimer: null,
		toolbarMsg: '',
	};

	// synthetic leaves: the live-preview panel and the ROI canvas are not config
	// sections, but they are things you navigate to, so the tree carries them
	const LIVE_ID = 'live';
	const ROI_ID = 'roi';
	// `pins` IS a config section, but its only key is hidden and the leaf draws
	// the chip from /api/v1/pinmux rather than a form. The tree drops a section
	// with nothing to draw, which is the right rule, so this is the exception
	// named to it.
	const PINS_ID = 'pins';
	const ROI_DOT = 'motionDetect.roi';
	const AF_ID = 'autofocus';
	const MOTOR_ID = 'motorControls';
	const PREF = {
		overlay: 'openipc.af.overlay',
		peaksAutoOpen: 'openipc.af.peaksAutoOpen',
		controls: 'openipc.motor.controls',
		focusMs: 'openipc.motor.focusClickMs',
		moveMs: 'openipc.motor.moveClickMs',
		holdMs: 'openipc.motor.maxHoldMs',
	};
	// matches the col-md-3 stacking point: below it the rail is full width and
	// the categories collapse to an accordion
	const WIDE = window.matchMedia('(min-width: 768px)');

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', init);
	} else {
		init();
	}

	async function init() {
		try {
			// both up front: the tree needs the schema to list sections, and the
			// search needs the config to know which visibleWhen rows are on the page
			state.schema = await fetchJson('/api/v1/config.schema.json');
			state.config = await fetchJson('/api/v1/config.json');
		} catch (e) {
			const form = document.getElementById('mj-settings-form');
			if (form) showFatal(form, 'Failed to load schema: ' + e.message);
			return;
		}
		buildNav();
		wireRailToggle();
		publishRailGap();
		watchRailGap();
		watchRailScroll();
		wireSearch();
		watchIrcut();
		watchRc();
		// the rail is a tree on >=md and an accordion below it; re-render rather
		// than try to keep both shapes live at once
		const onWidth = () => { buildNav(); publishRailGap(); };
		if (WIDE.addEventListener) WIDE.addEventListener('change', onWidth);
		else if (WIDE.addListener) WIDE.addListener(onWidth);
		window.addEventListener('popstate', onPopState);
		// the column split depends on how tall each row renders, so it is worth
		// redoing when the width changes — but only then, never on a visibility
		// change (#189). Debounced: a drag fires resize continuously.
		let rt = 0;
		window.addEventListener('resize', () => {
			clearTimeout(rt);
			// foldHints after layoutCols for the same reason it follows it at
			// mount: the column's width is what decides how many lines a hint
			// takes, and narrow-to-wide has to give back the cuts it made.
			rt = setTimeout(() => { layoutCols(); foldHints(); publishRailGap(); }, 120);
		});
		await load(state.sec, /*push*/ false);
	}

	function label(key) {
		if (key === AF_ID) return 'Autofocus';
		if (key === MOTOR_ID) return 'Motor controls';
		return (boot.labels && boot.labels[key]) ||
			(key ? key.charAt(0).toUpperCase() + key.slice(1) : key);
	}

	// The tree — which leaf every schema key is drawn on — is mj-tree.js's:
	// groups, the lifted set, absorption, what each leaf draws. Built once per
	// schema and asked through the wrappers below, so the rest of this file
	// reads as it did. It is a module because its failures are silent (a key
	// placed nowhere is a row that is simply not there) and only a module can be
	// asked by a test; tests/tree.test.js asks it where every key landed. Read
	// once, here, like REQ — but there is no page without it, so load() says so
	// rather than throwing at the first lookup.
	const TREE = (typeof window === 'object' && window.MajesticTree) || null;

	// Where the rail's list has to sit and whether a pick has to move the page —
	// two pieces of rectangle arithmetic, in mj-rail.js so tests/rail.test.js can
	// ask them. Unlike the tree there IS a page without it, so its absence
	// degrades to the behaviour this page had before the rail had a scroller of
	// its own rather than to a fatal.
	const RAIL = (typeof window === 'object' && window.MajesticRail) || null;
	function treeOf() {
		if (!state.tree || state.tree.schema !== state.schema) {
			state.tree = TREE.build(state.schema, {
				exclude: EXCLUDE, liveOrder: LIVE_ORDER, liveId: LIVE_ID, liveLabel,
				custom: [PINS_ID],
				extracted: [{ id: AF_ID, from: 'isp.autofocus' }],
				customGroups: [{ id: 'motor', label: 'Motors',
					sections: [AF_ID, MOTOR_ID], customLeaves: [MOTOR_ID] }],
			});
			state.tree.schema = state.schema;
		}
		return state.tree;
	}
	function groups() { return treeOf().groups(); }
	function sectionFields(section, withLifted) { return treeOf().sectionFields(section, withLifted); }
	function groupLiveFields(g) { return treeOf().groupLiveFields(g); }
	function liveFields() { return treeOf().liveFields(); }
	function lifted() { return treeOf().lifted(); }
	function absorbed(sec) { return treeOf().absorbed(sec); }
	function absorbedSections() { return treeOf().absorbedSections(); }
	function leafFields(id) { return treeOf().leafFields(id); }
	function sectionGroups(sec) { return TREE && TREE.sectionGroups(sec); }
	function groupHasLive(g) {
		const o = treeOf().owner();
		return !!(o && g && o.id === g.id);
	}

	// A field hidden by visibleWhen is not on the page, so a search must not
	// count it. Same rule the rendered page applies (visMatches) — and against
	// the same value: the mounted control when the controlling field is on
	// screen, including an edit that has not been saved yet, falling back to the
	// saved config and then the schema default for sections that are not
	// rendered. Reading only the config made the count disagree with the page
	// as soon as someone touched a controller.
	// A visibleWhen is one condition on a sibling (`field`), or a list of
	// them any one of which shows the row (`any`) -- the shape x-requires
	// already speaks, for a row two settings can each call for. Anything
	// else shows the row: a schema newer than this page must never hide one.
	function visConds(vw) {
		if (!vw) return [];
		if (vw.field) return [vw];
		return Array.isArray(vw.any) ? vw.any.filter((c) => c && c.field) : [];
	}

	function fieldVisible(f) {
		const vw = f.sub && f.sub.visibleWhen;
		const conds = visConds(vw);
		if (!conds.length) return true;
		const parent = f.dot.slice(0, f.dot.lastIndexOf('.'));
		return conds.some((c) => {
			const sibDot = parent + '.' + c.field;
			const mounted = (state.fields || []).find(x => x.dot === sibDot);
			if (mounted) return visMatches(c, mounted.getValue());
			let v = getDotted(state.config, sibDot);
			if (v === undefined) {
				const sib = sectionFields(f.dot.split('.')[0]).find(x => x.dot === sibDot);
				v = sib && sib.sub ? sib.sub.default : undefined;
			}
			return visMatches(c, v);
		});
	}

	// The navigable leaves of one group, in the order the rail lists them: the
	// Live leaf first where the group owns it, then every section with
	// something left to draw — a section the Live leaf absorbed has none.
	function groupSections(g) {
		return treeOf().leafIds(g).map(id =>
			({ id, label: id === LIVE_ID ? 'Picture' : label(id) }));
	}

	function tree() {
		return groups().map(g => ({ id: g.id, label: g.label, group: g, sections: groupSections(g) }))
			.filter(t => t.sections.length);
	}

	function leaves() {
		return tree().reduce((acc, t) => acc.concat(t.sections.map(s => s.id)), []);
	}

	function groupOf(secId) {
		return tree().find(t => t.sections.some(s => s.id === secId));
	}

	// ?tab= carries a section id. A group id still resolves — old bookmarks from
	// when the tabs were categories land on that category's first section.
	function sectionForTab(tab) {
		const t = tree();
		if (!t.length) return null;
		if (tab) {
			// The Visual editor was its own leaf until the regions moved onto
			// Motion detection's picture. A bookmark to it is not a dead link:
			// it names a thing that still exists, on the page that now holds it.
			if (tab === ROI_ID) tab = 'motionDetect';
			// Nor is a bookmark to a section the Live leaf absorbed: an image
			// bookmark lands where the image settings are.
			if (absorbed(tab)) {
				tab = treeOf().guest(tab) ? treeOf().leftoverHome(tab).home : LIVE_ID;
			}
			if (leaves().includes(tab)) return tab;
			const g = t.find(x => x.id === tab);
			if (g) return g.sections[0].id;
		}
		return t[0].sections[0].id;
	}

	// The reporter's filtering rule (issue #163): a category whose own name
	// matches keeps ALL of its subsections; otherwise a subsection survives on
	// its own label or on any of its fields' names/descriptions. The field count
	// is what tells you why a section kept only by its field text is still listed.
	function filterTree() {
		const q = state.q.trim().toLowerCase();
		const t = tree();
		if (!q) return t.map(x => ({ ...x, sections: x.sections.map(s => ({ ...s, n: 0 })) }));
		const out = [];
		for (const x of t) {
			const gm = x.label.toLowerCase().includes(q);
			const secs = [];
			for (const s of x.sections) {
				const n = matchCount(s.id, q);
				if (gm || s.label.toLowerCase().includes(q) || n) secs.push({ ...s, n });
			}
			if (secs.length) out.push({ ...x, sections: secs });
		}
		return out;
	}

	// A member of the overlay collection, rather than a field of the camera's
	// own overlay.
	//
	// mj-tree's walk recurses into nested objects, which is what isp.iris wants
	// and what osd.overlays.<n> emphatically does not: it is an indexed
	// collection, and walked flat it puts every member's eleven fields on the
	// Overlay leaf — seventy-seven rows — while renderOsd's byKey, which keys on
	// the last dotted segment, quietly hands the panel the LAST template it saw
	// instead of the camera's own. Neither half announces itself: the page still
	// renders, still saves, and edits the wrong overlay.
	//
	// So until the item list can pick one, this leaf draws the first overlay,
	// which is the flat keys. That is the line W3 changes.
	// Both subtrees of osd.* that belong to a THING on the picture rather than
	// to the section: the operator's overlays, and the vendor mark. Without
	// the second, the mark's five placement keys render as loose rows beside
	// overlay 0's own — a second Position anchor, a second Horizontal offset,
	// with nothing to say which of the two things on the picture they move.
	function isOverlayMember(dot) {
		return /^osd\.overlays\./.test(dot) || /^osd\.mark\./.test(dot);
	}

	// The predicate lives in mj-help.js so a test can ask it, and so the three
	// tiers are named in one place rather than two. It matters most for `help`:
	// the daemon's split moves the most identifying words in the schema out of
	// `hint`, and a search that did not follow would simply return fewer rows —
	// which reads as the setting not existing.
	//
	// The inline form is kept as the fallback, matching what the page did
	// before the module existed. A file that failed to load should cost the
	// long text, never the search.
	function matchCount(secId, q) {
		return leafFields(secId).filter(f => !isOverlayMember(f.dot) && fieldVisible(f) &&
			(HELP ? HELP.matches(f, q)
				: ((f.title || '').toLowerCase().includes(q) ||
					(f.hint || '').toLowerCase().includes(q) ||
					// four of ~170 fields ship no title; renderField falls back to the
					// key for display, so the search matches it too
					f.dot.split('.').pop().toLowerCase().includes(q)))).length;
	}

	// How much of the window the rail has to leave free, handed to the
	// stylesheet, which caps the rail at the window less that much so the whole
	// of it — scrollport included — is on screen at whatever offset the page is
	// scrolled to. The arithmetic, and why the answer changes as the page
	// scrolls, are MajesticRail.railGap's.
	//
	// Measured rather than written into the stylesheet because what stands above
	// the row is not a constant: 110px from 992 up, 130px at 768, and a flash
	// message or the restart banner adds its own. Read off the COLUMN, never off
	// the rail: the rail is the sticky one, so once it has stuck its own box is
	// no longer where the document put it.
	let railGap = null;
	function publishRailGap() {
		const col = document.querySelector('#page-camera .row > .col-md-3');
		if (!col || !window.MajesticRail) return;
		const r = col.getBoundingClientRect();
		const top = r.top, end = r.bottom;
		const gap = window.MajesticRail.railGap(top + window.scrollY, top, end, window.innerHeight);
		// Written only when it has actually moved. Scrolling and the observer
		// below both fire far more often than that: once the rail has stuck the
		// answer is 0 for the rest of the page, and a property the stylesheet
		// reads is not a free thing to set.
		if (gap === railGap) return;
		railGap = gap;
		document.documentElement.style.setProperty('--mj-rail-gap', gap + 'px');
	}

	// The answer moves through the first scroll of the page — the strip the
	// navbar takes going away — and again as the end of the page comes up. A frame at a
	// time: a wheel delivers scroll events faster than the screen draws.
	function watchRailScroll() {
		let queued = false;
		window.addEventListener('scroll', () => {
			if (queued) return;
			queued = true;
			requestAnimationFrame(() => { queued = false; publishRailGap(); });
		}, { passive: true });
	}

	// A banner arriving after the page has loaded moves the row down, and the
	// gap published above does not know. Then the rail is capped as though it
	// still began where it did, its own last rows hang below the fold, and the
	// fault this rail exists to have fixed is back one layer down — measured with
	// the card warning that /a/storage-check.js raises on a heartbeat: the rail's
	// scrollport ended 74px past the bottom of the window.
	//
	// Both notice slots are filled from something that arrives — a release feed,
	// a heartbeat verdict — and both are emptied again when the camera recovers,
	// so a watcher rather than a list of moments. The body rather than the slots:
	// a list of the things that can move the row is a second copy of the page's
	// own structure, and it would be wrong the first time a page grew a third
	// banner. Everything else it fires for costs a few rects and no write at all.
	function watchRailGap() {
		if (typeof ResizeObserver !== 'function') return;
		try {
			new ResizeObserver(() => publishRailGap()).observe(document.body);
		} catch (e) { /* the resize handler below is the fallback */ }
	}

	// Put the section you are on in front of the eye looking for it, inside the
	// rail's own scroller and NOWHERE else. From md up the tree is taller than
	// its pane, so the section arrived at from a bookmark, from the back button,
	// or from a search that has just rebuilt the list — which resets the pane to
	// its top — can sit below the fold of a list nobody has scrolled yet.
	//
	// The offset itself is mj-rail.js's, along with every boundary it has — a row
	// flush against an edge is inside, a row taller than the pane shows its
	// beginning, a pane with nothing to scroll is left alone — because all of
	// that fails silently and a fixture can hold it still where a camera cannot.
	function revealInRail(link) {
		const nav = document.getElementById('mj-settings-nav');
		if (!RAIL || !nav || !link) return;
		nav.scrollTop = RAIL.scrollTopFor(
			nav.getBoundingClientRect(), link.getBoundingClientRect(),
			nav.scrollTop, nav.scrollHeight - nav.clientHeight);
	}

	function buildNav() {
		const nav = document.getElementById('mj-settings-nav');
		if (!nav) return;
		const q = state.q.trim();
		const t = filterTree();
		const cur = groupOf(state.sec);
		nav.innerHTML = '';

		if (!t.length) {
			const li = el('li', 'nav-item mj-tree-empty');
			li.textContent = 'Nothing matches “' + q + '”.';
			nav.appendChild(li);
			return;
		}

		for (const g of t) {
			const li = el('li', 'nav-item mj-tree-group');
			li.dataset.group = g.id;
			// open on desktop (the whole tree stays visible), and on mobile only
			// while a search is narrowing it or this is the group you are in
			if (WIDE.matches || q || (cur && cur.id === g.id)) li.classList.add('mj-open');

			const cat = el('button', 'mj-tree-cat');
			cat.type = 'button';
			cat.innerHTML = '<span class="mj-tree-caret"></span>';
			cat.appendChild(hi(g.label));
			cat.setAttribute('aria-expanded', String(li.classList.contains('mj-open')));
			cat.addEventListener('click', () => toggleGroup(li));
			li.appendChild(cat);

			const sub = el('ul', 'nav flex-column mj-tree-sub');
			for (const s of g.sections) {
				const item = el('li', 'nav-item');
				const a = el('a', 'nav-link');
				a.href = 'camera.cgi?tab=' + encodeURIComponent(s.id);
				a.appendChild(hi(s.label));
				if (s.n) {
					const n = el('span', 'mj-tree-n');
					n.textContent = String(s.n);
					n.title = s.n + (s.n === 1 ? ' matching setting' : ' matching settings');
					a.appendChild(n);
				}
				item.appendChild(a);
				sub.appendChild(item);
			}
			li.appendChild(sub);
			nav.appendChild(li);
		}
		wireNav();
		setActiveNav(state.sec);
	}

	// Mobile is a true accordion: opening one category closes the others, so the
	// rail never carries a section you are not looking at. On >=md the sub-lists
	// are forced open by CSS and the header is inert.
	function toggleGroup(li) {
		const open = li.classList.contains('mj-open');
		if (!open) {
			li.parentElement.querySelectorAll('.mj-tree-group.mj-open').forEach(o => {
				o.classList.remove('mj-open');
				const b = o.querySelector('.mj-tree-cat');
				if (b) b.setAttribute('aria-expanded', 'false');
			});
		}
		li.classList.toggle('mj-open', !open);
		const b = li.querySelector('.mj-tree-cat');
		if (b) b.setAttribute('aria-expanded', String(!open));
	}

	function wireNav() {
		document.querySelectorAll('#mj-settings-nav .nav-link').forEach(link => {
			link.addEventListener('click', ev => {
				const u = new URL(link.href);
				const newTab = u.searchParams.get('tab');
				if (!newTab) return;
				ev.preventDefault();
				// A keyboard-activated link fires its click with detail 0, a
				// pointer with the tap count — decided here, where the event is,
				// because revealSection() runs after an await and cannot ask.
				const byPointer = ev.detail > 0;
				// Picking the section that is already open is still a deliberate
				// pick: below md it means "take me back down to it", and a control
				// that does nothing at all reads as a dead one.
				if (newTab === state.sec) { railShut(true); revealSection(byPointer); return; }
				// Answering "no" to the prompt is choosing to stay, so nothing moves.
				if (hasDirty() && !confirm('You have unsaved changes. Discard and switch sections?')) return;
				railShut(true);
				// After load(), never inside it: the section has to be in the document
				// first, and buildNav() — which load() re-runs while a search is
				// active, resizing the rail *above* the form — has to have finished.
				load(newTab, /*push*/ true).then(() => revealSection(byPointer));
			});
		});
	}

	// Put the person in front of the section they just picked. Below md the rail
	// is stacked *above* the form rather than beside it, so a tap left them
	// looking at navigation with the fields they asked for below the fold (#199).
	//
	// From md up the rail is beside the form and scrolls inside itself, so a pick
	// moves nothing and there is usually nothing to correct — usually, and
	// mj-rail.js's revealsForm() holds both the exception and why.
	//
	// The whole column rather than the section's card: the live leaf renders a
	// row of two panels and no card at all, so there is no single card to aim at
	// — and the column's top edge is what should end up near the top of the
	// screen anyway. How far below the edge it lands is scroll-margin-top, in the
	// stylesheet beside the rest of the below-md rail rules.
	function revealSection(byPointer) {
		const form = document.getElementById('mj-settings-form');
		const col = document.getElementById('mj-settings-form-col');
		if (!form || !col) return;

		// A tap that neither navigates nor moves focus says nothing to a screen
		// reader, so the section's own heading takes it and announces the name.
		// preventScroll because the scroll below is ours: focusing the live
		// panel's heading would otherwise skip the preview sitting above it.
		//
		// Whether a script-set focus draws the browser's ring is a per-engine
		// guess — Safari answers :focus-visible for it where Chrome and Firefox
		// do not, and painted its default ring round every section title a
		// pointer picked (#222). So the pick's own modality decides, not the
		// heuristic: a pointer pick mutes the ring, a keyboard pick keeps it.
		const h = form.querySelector('h3');
		if (h) {
			h.tabIndex = -1;
			// Set to match this pick, every time, and never taken off on blur.
			//
			// Blur was the obvious moment to drop it and it is the wrong one:
			// switching browser tabs blurs the heading, and coming back focuses
			// it again with no new intent from anyone in between. The tag was
			// gone by then, so the ring reappeared on return — and only
			// sometimes, because it depends on whether the tab was switched with
			// the keyboard, which is what makes the engine call the restored
			// focus "visible" (#222).
			//
			// Leaving it costs nothing. tabindex -1 keeps the heading out of the
			// tab order, so nothing but this function can focus it, and this
			// function sets the tag both ways on every pick.
			h.classList.toggle('mj-focus-quiet', !!byPointer);
			h.focus({ preventScroll: true });
		}

		// No behaviour argument: bootstrap's reboot already sets scroll-behavior
		// on :root, inside @media (prefers-reduced-motion: no-preference), so a
		// bare scrollIntoView() animates like every other scroll on the site and
		// stops animating for anyone who asked it to. Naming 'smooth' or 'instant'
		// here would opt this one navigation out of both.
		// Without mj-rail.js, the rule this page had before it: travel below md,
		// and never above it.
		const move = RAIL
			? RAIL.revealsForm(WIDE.matches || railFolded(), col.getBoundingClientRect().top)
			: !WIDE.matches;
		if (move) col.scrollIntoView();
	}

	function onPopState(ev) {
		const tabFromUrl = new URLSearchParams(location.search).get('tab');
		const sec = sectionForTab(tabFromUrl);
		if (sec === state.sec) return;
		load(tabFromUrl, /*push*/ false);
	}

	// Escape `text`, wrapping the run that matches the live query in <mark>.
	// Returns a fragment: slicing the raw string and escaping each piece keeps
	// the mark outside the escaped text instead of escaping markup we just added.
	function hi(text) {
		const t = String(text == null ? '' : text);
		const frag = document.createDocumentFragment();
		const q = state.q.trim().toLowerCase();
		const i = q ? t.toLowerCase().indexOf(q) : -1;
		if (i < 0) {
			frag.appendChild(document.createTextNode(t));
			return frag;
		}
		frag.appendChild(document.createTextNode(t.slice(0, i)));
		const m = document.createElement('mark');
		m.textContent = t.slice(i, i + q.length);
		frag.appendChild(m);
		frag.appendChild(document.createTextNode(t.slice(i + q.length)));
		return frag;
	}

	function wireSearch() {
		const wrap = document.getElementById('mj-search-wrap');
		const input = document.getElementById('mj-search');
		if (!wrap || !input) return;
		wrap.classList.remove('d-none');
		let requiz = 0;
		input.addEventListener('input', () => {
			state.q = input.value;
			buildNav();
			highlightPanel();
			// A <mark> carries padding, so adding or removing one can move a
			// hint across the four-line boundary and make the clamp verdict
			// taken at mount wrong. Re-measured, but on a debounce rather than
			// per keystroke: the reading costs a layout flush, and the answer
			// only matters once somebody has stopped typing.
			clearTimeout(requiz);
			requiz = setTimeout(foldHints, 120);
		});
	}

	// Re-mark the open section's labels and hints in place. Deliberately NOT a
	// re-render: rebuilding the form on every keystroke would reset every control
	// to its saved value and silently throw away unsaved edits.
	function highlightPanel() {
		document.querySelectorAll('#mj-settings-form [data-hl]').forEach(n => {
			n.textContent = '';
			n.appendChild(hi(n.dataset.hl));
		});
		// The marks have just been rebuilt, so this is the moment the answer to
		// "is the hit inside something folded away" is current.
		revealFolds();
	}

	// ── the "?" that opens a field's long explanation ───────────────────────
	//
	// Two worlds behind one control, and the invariant is that it means the
	// same thing in both: THERE IS MORE TEXT HERE. Where the daemon authored a
	// `help`, the mark reveals it. Where it did not and the hint itself runs
	// past four lines, the mark un-cuts the hint. No camera emits `help` yet,
	// so the second is the only one anybody sees today — which is why the cut
	// is decided by MEASURING the box rather than by counting characters, and
	// why a box that cannot be measured is left alone rather than guessed at.

	// The long text this row folds away, if it has one.
	function foldBody(hint) {
		const p = hint.parentNode;
		return p ? p.querySelector(':scope > .mj-help-body') : null;
	}

	// Open or shut one fold, and say which in the mark's own name.
	//
	// A row can have both things to open -- a hint past the cut and a help
	// underneath -- and one press means both. Two marks for one intent would
	// be a reader deciding which half of an explanation they wanted.
	function setFold(hint, open) {
		const more = hint.querySelector(':scope > .mj-help');
		if (!more) return;
		const body = foldBody(hint);
		if (body) {
			if (open) body.removeAttribute('hidden');
			else body.setAttribute('hidden', 'until-found');
		}
		const txt = hint.querySelector(':scope > .mj-hint-txt');
		// Only a hint that was measured to overflow carries the clamp, so this
		// never cuts one that fits.
		if (txt) txt.classList.toggle('mj-clamp',
			!open && hint.dataset.mjClamped === '1');
		more.setAttribute('aria-expanded', open ? 'true' : 'false');
		const name = open ? more.dataset.nameOpen : more.dataset.nameShut;
		if (name) {
			more.title = name;
			more.setAttribute('aria-label', name);
		}
	}

	// The "?" mark's two names, for the field called `desc`. Its own function
	// because a row can be renamed after mount -- an exposure row takes
	// another name when the mode changes -- and a mark still announcing the old
	// one tells a screen-reader user about a setting no longer on screen. The
	// name in force is re-applied when the mark already carries one.
	function nameHelpMark(more, desc) {
		const help = more.dataset.nameKind === 'more';
		more.dataset.nameOpen = help ? 'Less about ' + desc : 'Shorten the explanation for ' + desc;
		more.dataset.nameShut = help ? 'More about ' + desc : 'Show the whole explanation for ' + desc;
		if (more.hasAttribute('aria-label')) {
			const name = more.getAttribute('aria-expanded') === 'true'
				? more.dataset.nameOpen : more.dataset.nameShut;
			more.title = name;
			more.setAttribute('aria-label', name);
		}
	}

	// A fold is open when the reader opened it OR the search found something
	// inside it. The OR is the whole point: deciding on the hit alone — the
	// obvious implementation — slams every hand-opened fold shut the moment
	// somebody types a character.
	function revealFolds() {
		openGroupFolds();
		document.querySelectorAll('#mj-settings-form .mj-hint-fold').forEach(hint => {
			const more = hint.querySelector(':scope > .mj-help');
			if (!more || more.hidden) return;
			// A match in EITHER region opens the row, including one on the
			// first line of a clamped hint that was never hidden. Deliberate
			// over-reaction: "a search shows you the whole of what matched" is
			// one rule, and telling a visible mark from a cut-off one needs a
			// wrap position that cannot be computed.
			const body = foldBody(hint);
			const hit = !!((body && body.querySelector('mark')) ||
				(hint.dataset.mjClamped === '1' && hint.querySelector('mark')));
			setFold(hint, HELP ? HELP.foldState(hint.dataset.mjOpen === '1', hit)
				: (hint.dataset.mjOpen === '1' || hit));
		});
	}

	// Measure every hint on the page and decide which ones need cutting.
	//
	// The box is measured BEFORE it is clamped, so its rendered height is its
	// content height — no scrollHeight/clientHeight dance with -webkit-box,
	// which is the least portable part of this. Reads first, writes after, so
	// thirty rows cost one reflow rather than thirty.
	//
	// It must run after layoutCols(), which toggles .mj-solo and so decides how
	// wide a column is, and after highlightPanel(), because <mark> carries
	// padding and an active query can change a hint's line count. It must NOT
	// call layoutCols() itself — re-dealing the columns moves the control the
	// reader is pointing at, which is the whole of #189.
	function foldHints() {
		if (!HELP) return;
		const form = document.getElementById('mj-settings-form');
		if (!form) return;
		const rows = [];
		form.querySelectorAll('.mj-hint-fold').forEach(hint => {
			const more = hint.querySelector(':scope > .mj-help');
			const txt = hint.querySelector(':scope > .mj-hint-txt');
			if (!more || !txt) return;
			// Measured whether or not the row has authored help. A hint is not
			// guaranteed short just because a help exists beside it -- a
			// daemon can ship both long -- and a row that cut one and not the
			// other would answer half of what its mark promises.
			txt.classList.remove('mj-clamp');
			const cs = getComputedStyle(txt);
			rows.push({ hint, more, txt, hasHelp: !!foldBody(hint),
				h: txt.getBoundingClientRect().height,
				lh: parseFloat(cs.lineHeight) });
		});
		rows.forEach(r => {
			const over = HELP.overflows(r.h, r.lh, HELP.LINES);
			if (over === null) {
				// Not "it fits" — a display:none row measures zero and a
				// stylesheet that has not arrived measures nothing either.
				// Leave the row exactly as it renders and ask again when
				// something reveals it. A help row keeps its mark: the long
				// text is there to open whether or not the hint could be read.
				delete r.hint.dataset.mjClamped;
				r.more.hidden = !r.hasHelp;
				return;
			}
			r.hint.dataset.mjClamped = over ? '1' : '0';
			r.more.hidden = !(over || r.hasHelp);
			if (!r.more.hidden) setFold(r.hint, r.hint.dataset.mjOpen === '1');
		});
		revealFolds();
	}

	// The browser's own find-in-page reached inside a folded body and is about
	// to reveal it. Record that as the reader having opened it, or the next
	// keystroke in the page's own search box would shut it again over the hit
	// they were just taken to -- and the mark beside it would still read
	// "more" while the text was on screen.
	//
	// Delegated on `document` because beforematch does not bubble past its own
	// tree in every build, and captured for the same reason.
	document.addEventListener('beforematch', (e) => {
		const body = e.target && e.target.closest
			? e.target.closest('.mj-help-body') : null;
		if (!body || !body.parentNode) return;
		const hint = body.parentNode.querySelector(':scope > .mj-hint-fold');
		if (!hint) return;
		hint.dataset.mjOpen = '1';
		setFold(hint, true);
	}, true);

	// One handler for the whole form rather than one per row: the rows are
	// rebuilt on every section change, and a delegated listener outlives them.
	document.addEventListener('click', (e) => {
		const more = e.target.closest && e.target.closest('.mj-hint-fold > .mj-help');
		const form = document.getElementById('mj-settings-form');
		if (!more || !form || !form.contains(more)) return;
		const hint = more.parentNode;
		hint.dataset.mjOpen = hint.dataset.mjOpen === '1' ? '0' : '1';
		revealFolds();
	});

	function liveLabel(key, sub) {
		const meta = LIVE_META[key];
		return meta ? meta.label : (sub.title || sub.description || key);
	}

	function stopLivePreview() {
		// The camera is the first thing this leaf changed outside its own
		// subtree, and it used to be the one thing teardown left behind (#259).
		// Before the fields go, put it back where they say it is.
		revertLive();
		revertOsdPlace();

		// Anything this leaf wired outside its own subtree — document-level
		// listeners for hold-to-compare, timers — is undone here. The subtree
		// itself goes with form.innerHTML, but a listener on `document` would
		// survive every navigation and accumulate one copy per visit.
		(state.liveCleanup || []).forEach(fn => { try { fn(); } catch (e) { /* teardown is best-effort */ } });
		state.liveCleanup = [];

		// The pin map puts keydown and pointerdown on `document`, which is
		// exactly the kind of listener the comment above is about: it has to
		// come off when the section goes, not when a replacement happens to
		// mount, or Escape keeps being intercepted from another tab entirely.
		if (state.ircutMap && state.ircutMap.destroy) {
			try { state.ircutMap.destroy(); } catch (e) { /* best-effort */ }
			state.ircutMap = null;
			state.ircutRoles = null;
		}

		// And the sweep, which outlives its own Stop button: that button lives
		// in a card this section throws away, while the run is hundreds of
		// requests that each drive hardware. Leaving the page without this
		// detaches the only control and leaves it working through the chip
		// with nobody watching it.
		if (state.ircutHunt && state.ircutHunt.stop) {
			try { state.ircutHunt.stop(); } catch (e) { /* best-effort */ }
			state.ircutHunt = null;
		}

		// The stage closes its own transports — including a trial still being
		// judged, which is the leak this has always been about: a live socket
		// nobody holds a handle to, left behind on every visit.
		if (state.preview) {
			try { state.preview.destroy(); } catch (e) { /* best-effort */ }
			state.preview = null;
		}

		// And the pins page holds a heartbeat that keeps a pad change alive.
		// Leaving it running past the section would hold pads open with nobody
		// watching, which is the one state the thirty-second window exists to
		// end; its destroy() puts them back.
		if (state.pins) {
			try { state.pins.destroy(); } catch (e) { /* best-effort */ }
			state.pins = null;
		}
	}

	// What one x-live field is worth right now, and what the schema says it
	// should be. Sliders send their number; booleans send 1/0.
	function liveValue(f) {
		if (f.type === 'boolean') return f.control.checked ? 1 : 0;
		// A list (the metering area) has no .value; its field joins it.
		if (f.type === 'array') return f.getValue();
		// An empty exposure box is Auto, which majestic spells 0 for these keys
		// (#582). Sent as the empty string it would be the preview's DROP and
		// show the saved value instead -- emptying a box set to 8x would keep
		// 8x on the picture rather than the automatic limit it asked for.
		if (f.control.value === '' && f.dot.indexOf('isp.') === 0 &&
			(f.type === 'number' || f.type === 'integer')) return '0';
		return f.control.value;
	}

	// The night's own exposure compensation and DRC, previewed as the isp keys
	// are (liveDocOf).
	const nightLive = (f) => f.dot.indexOf('nightMode.') === 0;

	function liveDefault(f) {
		const d = f.schema ? f.schema.default : undefined;
		// Unset is a state of its own for these, and 0 is not it: the night
		// values follow the day's, and DRC is the tuning's own.
		if (d === undefined && (nightLive(f) || f.dot === 'isp.drc')) return '';
		if (d === undefined) return liveValue(f);
		return f.type === 'boolean' ? (toBool(d) ? 1 : 0) : d;
	}

	// What hold-to-compare shows a knob at: stock, except mirror and flip,
	// which stay as saved (see the file header).
	function liveStock(f) {
		if (f.key === 'mirror' || f.key === 'flip') return liveValue(f);
		return liveDefault(f);
	}

	// What the config says this knob is, as /api/v1/live wants it. state.initial
	// is snapshotted from config.json at mount, so it is at once what the
	// controls will read after a re-render and what the camera has to be put
	// back to. It holds getValue()'s strings — 'true'/'false' for a switch —
	// while the endpoint wants 1/0, which is the whole reason this is not just
	// `state.initial[f.dot]`.
	function liveSaved(f) {
		const v = state.initial[f.dot];
		if (v === undefined) return liveValue(f);
		return f.type === 'boolean' ? (toBool(v) ? 1 : 0) : v;
	}

	// Wired live, as renderField decided it — not merely flagged live by the
	// schema. The stream bitrate on Main stream is flagged and is not wired.
	const isLive = (f) => !!f.pushes;

	// A save that is on the wire owns the live values. It has handed the camera
	// the dragged ones on purpose, and state.initial does not catch up until the
	// response comes back — so for that window `liveDrift()` reports a
	// difference that is about to stop being one, and a revert built from it
	// would undo the save.
	let liveSaving = 0;

	// Whether the camera is running something this page has not saved. Dragging
	// a knob POSTs it to the SDK immediately; that is a runtime write and never
	// reaches config.json, so nothing else on the page can tell.
	function liveDrift() {
		if (liveSaving) return false;
		return state.fields.some(f => isLive(f) && f.getValue() !== state.initial[f.dot]);
	}

	// Put the camera back where the controls say it is. Discarding used to drop
	// the FORM and nothing else: the sliders came back at their saved values
	// while the ISP kept the dragged ones, and the controls were the ones lying
	// (#259). Reported for the section switch, but the same hole was open on
	// browser Back, which does not even prompt — so this lives in the teardown
	// every one of those paths already runs through rather than at any of them.
	function revertLive() {
		// The debounced write is the discarded edit, still 120ms from being
		// sent. postLive serialises, so leaving it queued would put it AFTER the
		// revert and hand the camera back the very values being thrown away —
		// a fast navigation right after a drag would have undone the undo.
		if (liveTimer) { clearTimeout(liveTimer); liveTimer = null; }
		if (!state.fields.length || !liveDrift()) return;
		postKnobs(liveDocOf(null));
	}

	// A reload, or a closed tab, abandons the edit exactly as a section switch
	// does — and it is the one path a normal request cannot cover, because the
	// fetch dies with the document. sendBeacon is queued by the browser and
	// outlives it.
	//
	// Not on a bfcache hide: that page is coming back with its controls still
	// where they were dragged to, so the camera should be waiting for it. The
	// bug this fixes is the controls and the camera disagreeing, and reverting
	// here would only re-create it facing the other way.
	function wireUnloadRevert() {
		const onHide = (ev) => {
			// Same reason as in revertLive: a queued write would be the discarded
			// edit arriving after the revert. There is no chaining it here — the
			// beacon leaves outside the live queue because nothing can be awaited on
			// the way out — so cancelling is the whole of the ordering guarantee,
			// and it covers everything except a write already on the wire when
			// the tab closed. That one can still be reordered by the server, and
			// this page has no way to stop it.
			if (liveTimer) { clearTimeout(liveTimer); liveTimer = null; }
			if (ev.persisted) return;
			beaconOsdDrop();
			if (!state.fields.length || !liveDrift()) return;
			const doc = liveDocOf(null);
			if (doc && navigator.sendBeacon) {
				try {
					navigator.sendBeacon('/api/v1/live', new Blob([JSON.stringify(doc)],
						{ type: 'application/json' }));
				} catch (e) { /* the tab is going; there is nothing to report to */ }
			}
		};
		window.addEventListener('pagehide', onHide);
		return () => window.removeEventListener('pagehide', onHide);
	}

	// The document /api/v1/live takes, by the fields' real dotted paths.
	//
	// The image knobs go in whole, every time, by value: the backend applies
	// them as combined settings (mirror and flip need each other; the four
	// colour knobs are one call), and they have no "drop".
	//
	// The isp keys, and the two night values (nightMode.*), go in only when
	// they have something to say. An unset night value follows the day's, and
	// its slider stands at 0: sent untouched, it would hold the night at 0. The camera
	// previews them through a table it reads before the config, and a key named
	// in a document is a key that table now holds -- so sending all of them on
	// every drag would pin the untouched ones too, and dehaze among them would
	// fight the tone controller that drives it. A key goes in with its value
	// when it differs from what is saved, and ONCE more as the empty "drop" when
	// it comes back, which empties its entry and hands it back to the config.
	// `want(f)` is the value the caller wants shown (the control, or the default
	// for hold-to-compare); `null` means "put everything back".
	//
	// It used to be /api/v1/image's query string, which names every key by its
	// LAST segment and knows the image knobs and nothing else -- so the
	// exposure rows beside the picture were pushed as `aGain=4` and silently
	// dropped, and the page believed a picture had moved that never had.
	const livePreviewed = new Set();
	function liveDocOf(want) {
		const doc = {};
		let any = false;
		for (const f of state.fields) {
			if (!isLive(f)) continue;
			let v;
			if (f.dot.indexOf('isp.') !== 0 && !nightLive(f)) {
				v = want ? want(f) : liveSaved(f);
			} else if (want && !liveIsSaved(f, want)) {
				livePreviewed.add(f.dot);
				v = want(f);
			} else if (livePreviewed.has(f.dot)) {
				livePreviewed.delete(f.dot);
				v = '';
			} else {
				continue;
			}
			setDotted(doc, f.dot, String(v));
			any = true;
		}
		return any ? doc : null;
	}

	// Whether `want` asks for what is already saved. Compared as the control
	// reads, not as the wire spells it: an Auto box is "" to the control and
	// "0" on the wire, and a saved Auto must not read as a change.
	function liveIsSaved(f, want) {
		if (want === liveValue) return f.getValue() === state.initial[f.dot];
		return String(want(f)) === String(liveSaved(f));
	}

	function postKnobs(doc) {
		return doc ? postLiveJson(doc) : Promise.resolve(true);
	}

	// Live writes go through mj-queue.js: one in flight, and at most one
	// waiting behind it per statement. Why that is the policy is written out
	// there; what matters here is that order holds — hold-to-compare's two
	// writes must not swap — and that a drag on a slow camera does not leave a
	// queue of positions still arriving after the pointer has stopped.
	//
	// Without the module, the behaviour this page had before it existed:
	// serialised, so order still holds, and one request per push. Each link
	// swallows its own rejection either way, because a write that fails must
	// not wedge every write after it.
	function queued(sendOne, sig) {
		const Q = window.MajesticQueue;
		if (Q) return Q.coalesce(sendOne, Q[sig]);
		let chain = Promise.resolve();
		return (payload) => (chain = chain.then(() => sendOne(payload)));
	}

	let liveQueue = null;
	function postLive(q) {
		if (!q) return Promise.resolve(true);
		if (!liveQueue) liveQueue = queued(
			(s) => apiFetch('/api/v1/image?' + s,
				{ method: 'POST', credentials: 'same-origin' })
				.then((r) => r.ok, () => false),
			'querySig');
		return liveQueue(q);
	}

	// Debounced live apply: on any x-live field change, POST the current value
	// of every x-live field at once.
	let liveTimer = null;
	function pushLive() {
		if (liveTimer) clearTimeout(liveTimer);
		liveTimer = setTimeout(() => { liveTimer = null; postKnobs(liveDocOf(liveValue)); }, 120);
	}

	function preference(key, fallback) {
		try {
			const value = localStorage.getItem(key);
			return value == null ? fallback : value;
		} catch (e) {
			return fallback;
		}
	}

	function setPreference(key, value) {
		try { localStorage.setItem(key, value); } catch (e) {}
	}

	function settingsCard(form, title) {
		const card = el('div', 'card');
		const body = el('div', 'card-body');
		const head = el('div', 'mj-live-head');
		const h = el('h3', 'mj-cap');
		h.textContent = title;
		head.appendChild(h);
		head.appendChild(el('span', 'mj-live-rule'));
		body.appendChild(head);
		const cols = el('div', 'mj-cols');
		cols.appendChild(el('div', 'mj-col'));
		cols.appendChild(el('div', 'mj-col'));
		body.appendChild(cols);
		card.appendChild(body);
		form.appendChild(card);
		state.cols = cols;
		return cols;
	}

	function preferenceSelect(container, title, hint, key, choices, fallback) {
		const row = el('div', 'mb-3');
		const id = 'pref-' + key.replace(/[^a-z0-9]+/gi, '-');
		const lab = el('label', 'form-label');
		lab.htmlFor = id;
		lab.textContent = title;
		const select = el('select', 'form-select');
		select.id = id;
		for (const choice of choices) {
			const option = el('option');
			option.value = choice[0];
			option.textContent = choice[1];
			select.appendChild(option);
		}
		select.value = preference(key, fallback);
		select.addEventListener('change', () => setPreference(key, select.value));
		row.appendChild(lab);
		row.appendChild(select);
		const note = el('div', 'small text-muted mt-1');
		note.textContent = hint;
		row.appendChild(note);
		container.appendChild(row);
	}

	function preferenceNumber(container, title, hint, key, fallback, min, max) {
		const row = el('div', 'mb-3');
		const id = 'pref-' + key.replace(/[^a-z0-9]+/gi, '-');
		const lab = el('label', 'form-label');
		lab.htmlFor = id;
		lab.textContent = title;
		const input = el('input', 'form-control');
		input.id = id;
		input.type = 'number';
		input.min = String(min);
		input.max = String(max);
		input.step = '10';
		input.value = preference(key, String(fallback));
		input.addEventListener('change', () => {
			let value = parseInt(input.value, 10);
			if (!Number.isFinite(value)) value = fallback;
			value = Math.max(min, Math.min(max, value));
			input.value = String(value);
			setPreference(key, String(value));
		});
		row.appendChild(lab);
		row.appendChild(input);
		const note = el('div', 'small text-muted mt-1');
		note.textContent = hint;
		row.appendChild(note);
		container.appendChild(row);
	}

	function renderAutofocus(form) {
		const cols = settingsCard(form, 'Autofocus');
		const isp = (state.schema.properties || {}).isp || {};
		const af = (isp.properties || {}).autofocus || {};
		renderProps(cols.firstElementChild, 'isp.autofocus', af.properties || {});
		preferenceSelect(cols.lastElementChild, 'AF overlay',
			'This choice applies to this browser.', PREF.overlay,
			[['active', 'During AF'], ['off', 'Off']], 'active');
		preferenceSelect(cols.lastElementChild, 'AF Peaks popup',
			'Controls whether the AF candidate peaks gallery opens automatically after autofocus finishes.',
			PREF.peaksAutoOpen,
			[['manual', 'After AF button'], ['always', 'After any AF'], ['off', 'Disabled']], 'manual');
		// Triggers, schedule and Run AF all need the PTZ endpoints, which a
		// camera without a motor driver does not carry even where the schema
		// has this section (#751). Only a definite "not installed" drops the
		// card; a blob that says nothing keeps it.
		if ((boot.motor || {}).triggers !== false) renderAfTriggers(form);
	}

	function renderAfTriggers(form) {
		const prevCols = state.cols;
		const cols = settingsCard(form, 'Autofocus triggers & schedule');
		state.cols = prevCols;
		const left = cols.firstElementChild;
		const right = cols.lastElementChild;

		function makeSelectRow(container, id, labelText, hintText, options) {
			const row = el('div', 'mb-3');
			const lab = el('label', 'form-label');
			lab.htmlFor = id;
			lab.textContent = labelText;
			const sel = el('select', 'form-select');
			sel.id = id;
			for (const [val, text] of options) {
				const opt = el('option');
				opt.value = String(val);
				opt.textContent = text;
				sel.appendChild(opt);
			}
			row.appendChild(lab);
			row.appendChild(sel);
			if (hintText) {
				const note = el('div', 'small text-muted mt-1');
				note.textContent = hintText;
				row.appendChild(note);
			}
			container.appendChild(row);
			return { row, sel };
		}

		const modeCtl = makeSelectRow(
			left,
			'af-trig-mode',
			'AF status overlay after PTZ',
			'Choose which PTZ movements poll AF status and display the overlay once the motor stops.',
			[
				['ptz', 'After Pan, Tilt & Zoom (PTZ)'],
				['zoom_only', 'After Zoom only (Wide / Tele)'],
				['pan_tilt_only', 'After Pan / Tilt only'],
				['manual', 'Manual only (no auto-polling after PTZ)'],
			]
		);

		const ircutCtl = makeSelectRow(
			left,
			'af-trig-ircut',
			'Refocus on IR-cut / Day-Night switch',
			'Infrared light focuses at a slightly different plane than visible light. Automatically refocuses after switching between Day and Night.',
			[
				['1', 'Enabled'],
				['0', 'Disabled'],
			]
		);

		const fastAfCtl = makeSelectRow(
			left,
			'af-trig-fast',
			'AF Peaks gallery',
			'Whether the Live page offers the AF Peaks button and watches for new peak snapshots. The camera\'s autofocus pass is the same either way.',
			[
				['0', 'Shown'],
				['1', 'Hidden'],
			]
		);

		const schedCtl = makeSelectRow(
			right,
			'af-trig-sched',
			'Scheduled periodic refocus',
			'Runs in the background on the camera via cron even when no browser is open.',
			[
				['off', 'Off'],
				['hourly', 'Hourly (every hour at :00)'],
				['daily', 'Daily'],
				['weekly', 'Weekly'],
			]
		);

		const hourOptions = [];
		for (let h = 0; h < 24; h++) {
			const hh = (h < 10 ? '0' : '') + h + ':00';
			hourOptions.push([String(h), hh]);
		}
		const hourCtl = makeSelectRow(
			right,
			'af-trig-hour',
			'Scheduled time (camera clock)',
			'Hour of day for Daily or Weekly refocus.',
			hourOptions
		);

		const dayCtl = makeSelectRow(
			right,
			'af-trig-day',
			'Scheduled day of week',
			'Day of week for Weekly refocus.',
			[
				['0', 'Sunday'],
				['1', 'Monday'],
				['2', 'Tuesday'],
				['3', 'Wednesday'],
				['4', 'Thursday'],
				['5', 'Friday'],
				['6', 'Saturday'],
			]
		);

		const actionRow = el('div', 'd-flex gap-2 align-items-center mt-2');
		const saveBtn = el('button', 'btn btn-primary');
		saveBtn.type = 'button';
		saveBtn.textContent = 'Save trigger settings';
		const runBtn = el('button', 'btn btn-outline-secondary');
		runBtn.type = 'button';
		runBtn.textContent = 'Run AF now';
		const statusNote = el('div', 'small text-muted mt-2');
		actionRow.appendChild(saveBtn);
		actionRow.appendChild(runBtn);
		right.appendChild(actionRow);
		right.appendChild(statusNote);

		function updateSchedVis() {
			const s = schedCtl.sel.value;
			hourCtl.row.hidden = (s !== 'daily' && s !== 'weekly');
			dayCtl.row.hidden = (s !== 'weekly');
		}
		schedCtl.sel.addEventListener('change', updateSchedVis);
		updateSchedVis();

		let triggersLoaded = false;
		const triggerInputs = [modeCtl.sel, ircutCtl.sel, fastAfCtl.sel, schedCtl.sel, hourCtl.sel, dayCtl.sel, saveBtn];
		triggerInputs.forEach(c => { c.disabled = true; });
		statusNote.textContent = 'Loading trigger settings…';

		async function saveTriggers() {
			if (!triggersLoaded) return;
			saveBtn.disabled = true;
			statusNote.textContent = 'Saving trigger settings…';
			const q = [
				'trigger_mode=' + encodeURIComponent(modeCtl.sel.value),
				'on_ircut=' + encodeURIComponent(ircutCtl.sel.value),
				'fast_af=' + encodeURIComponent(fastAfCtl.sel.value),
				'schedule=' + encodeURIComponent(schedCtl.sel.value),
				'schedule_hour=' + encodeURIComponent(hourCtl.sel.value),
				'schedule_day=' + encodeURIComponent(dayCtl.sel.value),
			].join('&');
			try {
				const r = await apiFetch('/cgi-bin/j/af_triggers.cgi?' + q, {
					method: 'POST',
					credentials: 'same-origin',
				});
				const d = await r.json();
				if (!d || !d.ok) throw new Error();
				statusNote.textContent = 'Saved autofocus triggers & schedule to camera.';
			} catch (e) {
				statusNote.textContent = 'Failed to save trigger settings.';
			} finally {
				saveBtn.disabled = false;
			}
		}

		saveBtn.addEventListener('click', saveTriggers);
		modeCtl.sel.addEventListener('change', saveTriggers);
		ircutCtl.sel.addEventListener('change', saveTriggers);
		fastAfCtl.sel.addEventListener('change', saveTriggers);
		schedCtl.sel.addEventListener('change', saveTriggers);
		hourCtl.sel.addEventListener('change', saveTriggers);
		dayCtl.sel.addEventListener('change', saveTriggers);

		runBtn.addEventListener('click', async () => {
			runBtn.disabled = true;
			statusNote.textContent = 'Starting autofocus pass…';
			try {
				const r = await apiFetch('/cgi-bin/j/ptz.cgi?act=af', {
					method: 'POST',
					credentials: 'same-origin',
				});
				const text = (await r.text()).trim();
				if (!r.ok || /not available|failed|did not answer|busy|error/i.test(text)) {
					statusNote.textContent = text || 'Autofocus pass failed.';
				} else {
					statusNote.textContent = text || 'Autofocus pass completed.';
				}
			} catch (e) {
				statusNote.textContent = 'Failed to trigger autofocus.';
			} finally {
				runBtn.disabled = false;
			}
		});

		apiFetch('/cgi-bin/j/af_triggers.cgi', { credentials: 'same-origin' })
			.then(r => r.ok ? r.json() : null)
			.then(d => {
				if (!d || !d.ok) {
					statusNote.textContent = 'Failed to load current trigger settings from camera.';
					return;
				}
				if (d.trigger_mode) modeCtl.sel.value = d.trigger_mode;
				ircutCtl.sel.value = d.on_ircut ? '1' : '0';
				fastAfCtl.sel.value = d.fast_af ? '1' : '0';
				if (d.schedule) schedCtl.sel.value = d.schedule;
				if (d.schedule_hour != null) hourCtl.sel.value = String(d.schedule_hour);
				if (d.schedule_day != null) dayCtl.sel.value = String(d.schedule_day);
				triggersLoaded = true;
				triggerInputs.forEach(c => { c.disabled = false; });
				updateSchedVis();
				statusNote.textContent = '';
			})
			.catch(() => {
				statusNote.textContent = 'Failed to load current trigger settings from camera.';
			});
	}

	function renderMotorControls(form) {
		const cols = settingsCard(form, 'Motor controls');
		const status = el('div');
		const motor = boot.motor || {};
		const rows = [
			['Service', motor.available ? 'Available' : 'Not detected'],
			['Backend', motor.backend || 'None'],
			['Axes', motor.axes || 'None'],
			['Autofocus', motor.af ? 'Available' : 'Not detected'],
		];
		for (const item of rows) {
			const p = el('p', 'mb-2');
			const name = el('strong');
			name.textContent = item[0] + ': ';
			p.appendChild(name);
			p.appendChild(document.createTextNode(item[1]));
			status.appendChild(p);
		}
		cols.firstElementChild.appendChild(status);
		preferenceSelect(cols.lastElementChild, 'Show motor controls',
			'This choice applies to this browser and does not disable the motor service.',
			PREF.controls, [['auto', 'Automatic'], ['hidden', 'Hidden']], 'auto');
		preferenceSelect(cols.lastElementChild, 'Zoom-scaled PTZ speed',
			'Automatically slow down pan/tilt speed as optical zoom increases.',
			'openipc.ptz.zoomScale', [['1', 'On'], ['0', 'Off']], '1');
		preferenceNumber(cols.lastElementChild, 'Focus click time',
			'Movement from one short focus click, in milliseconds.',
			PREF.focusMs, 70, 20, 1000);
		preferenceNumber(cols.lastElementChild, 'Movement click time',
			'Movement from one short pan, tilt, or zoom click, in milliseconds.',
			PREF.moveMs, 150, 20, 1000);
		preferenceNumber(cols.lastElementChild, 'Maximum hold time',
			'Maximum movement from one held control, in milliseconds.',
			PREF.holdMs, 5000, 500, 10000);
		preferenceNumber(cols.firstElementChild, 'Box PTZ pan full-width scale (ms)',
			'Pan travel time across 100% frame width at 1× zoom for click-and-drag Box PTZ.',
			'openipc.motor.boxPanScaleMs', 10600, 500, 30000);
		preferenceNumber(cols.firstElementChild, 'Box PTZ tilt full-height scale (ms)',
			'Tilt travel time across 100% frame height at 1× zoom for click-and-drag Box PTZ.',
			'openipc.motor.boxTiltScaleMs', 6400, 500, 20000);
		preferenceSelect(cols.firstElementChild, 'Invert Box PTZ pan direction',
			'Flip horizontal direction when centering a dragged box.',
			'openipc.motor.boxInvertPan', [['0', 'Normal'], ['1', 'Inverted']], '0');
		preferenceSelect(cols.firstElementChild, 'Invert Box PTZ tilt direction',
			'Flip vertical direction when centering a dragged box.',
			'openipc.motor.boxInvertTilt', [['0', 'Normal'], ['1', 'Inverted']], '0');
		renderDeviceControls(form);
	}

	async function renderDeviceControls(form) {
		if (!(boot.motor || {}).available) return;
		let description;
		try {
			const response = await apiFetch('/cgi-bin/j/ptz.cgi?describe=1', {
				credentials: 'same-origin',
			});
			description = await response.json();
			if (!description.ok) return;
		} catch (e) { return; }
		if (state.sec !== MOTOR_ID) return;

		const controls = new Map((description.controls || []).map(item => [item.id, item]));
		if (!controls.size) return;
		const cols = settingsCard(form, description.label || 'Device settings');
		(description.menus || []).forEach((menu, menuIndex) => {
			const column = cols.children[menuIndex % 2];
			const heading = el('h4', 'h6 mt-2 mb-3');
			heading.textContent = menu.label || menu.id;
			column.appendChild(heading);
			(menu.items || []).forEach(id => {
				if (id.indexOf('__') === 0) return;
				const control = controls.get(id);
				if (control) renderDeviceControl(column, control);
			});
		});
	}

	function renderDeviceControl(container, control) {
		const row = el('div', 'mb-3');
		const label = el('label', 'form-label');
		label.textContent = control.label || control.name;
		row.appendChild(label);
		let input = null;
		if (control.type === 'number') {
			input = el('input', 'form-control');
			input.type = 'number';
			if (control.min !== undefined) input.min = String(control.min);
			if (control.max !== undefined) input.max = String(control.max);
			if (control.step !== undefined) input.step = String(control.step);
			input.value = control.default !== undefined ? String(control.default) : '';
			row.appendChild(input);
		} else if (control.type === 'choice' || control.type === 'toggle') {
			input = el('select', 'form-select');
			(control.options || []).forEach(item => {
				const option = el('option');
				option.value = item.value;
				option.textContent = item.label || item.value;
				input.appendChild(option);
			});
			if (control.default !== undefined) input.value = String(control.default);
			row.appendChild(input);
		}
		const button = el('button', 'btn btn-outline-primary mt-2');
		button.type = 'button';
		button.textContent = control.type === 'action' ? (control.label || 'Run') : 'Apply';
		const result = el('div', 'small text-muted');
		button.addEventListener('click', async () => {
			const warning = control.warning || control.description;
			if (control.confirm && !window.confirm(warning || 'Run this command?')) return;
			if (control.type === 'number') {
				const value = Number(input.value);
				const below = control.min !== undefined && value < Number(control.min);
				const above = control.max !== undefined && value > Number(control.max);
				if (!Number.isFinite(value) || below || above) {
					result.textContent = 'Enter a value in the allowed range.';
					return;
				}
			}
			button.disabled = true;
			result.textContent = 'Sending…';
			let query = 'command=' + encodeURIComponent(control.name);
			if (input) query += '&value=' + encodeURIComponent(input.value);
			try {
				const response = await apiFetch('/cgi-bin/j/ptz.cgi?' + query, {
					method: 'POST',
					credentials: 'same-origin',
				});
				const body = await response.text();
				if (!body.includes('"ok":true')) throw new Error();
				result.textContent = 'Command sent. The camera does not report this value.';
			} catch (e) {
				result.textContent = 'Command failed.';
			} finally { button.disabled = false; }
		});
		row.appendChild(button);
		if (control.description) {
			const note = el('div', 'small text-muted mt-1');
			note.textContent = control.description;
			row.appendChild(note);
		}
		row.appendChild(result);
		container.appendChild(row);
	}

	async function load(tab, push) {
		const form = document.getElementById('mj-settings-form');
		if (!form) return;
		stopLivePreview();
		if (!TREE) {
			showFatal(form, 'The settings page cannot build its navigation: /a/mj-tree.js did not load.');
			return;
		}

		// schema/config must be loaded before we can resolve groups.
		try {
			if (!state.schema) state.schema = await fetchJson('/api/v1/config.schema.json');
			if (!state.config) state.config = await fetchJson('/api/v1/config.json');
		} catch (e) {
			showFatal(form, 'Failed to load schema or config: ' + e.message);
			return;
		}

		const sec = sectionForTab(tab);
		if (!sec) {
			showFatal(form, 'No settings groups in schema.');
			return;
		}
		state.sec = sec;

		setActiveNav(sec);
		if (push) {
			history.pushState({ tab: sec }, '', 'camera.cgi?tab=' + encodeURIComponent(sec));
		}

		form.innerHTML = '';
		if (!form.dataset.bound) {
			form.addEventListener('submit', onSubmit);
			form.dataset.bound = '1';
		}

		const err = document.createElement('div');
		err.className = 'mj-error mj-notice mj-notice-danger d-none';
		err.role = 'alert';
		form.appendChild(err);

		state.fields = [];
		state.repaint = [];
		state.expRows = [];
		state.initial = {};
		state.cols = [];
		state.liveSync = [];
		// dropped with the fields they paint: a stale closure would keep
		// writing into a row that is no longer in the document
		state.reqUpdaters = [];
		state.legacyBox = null;
		// The sun panel likewise: it asks the camera about the place on a
		// timer, and a save on another section would otherwise still sync it.
		if (state.sunPanel) {
			state.sunPanel.destroy();
			state.sunPanel = null;
		}
		// Same reason as legacyBox above: a save re-asks the soundcheck's gate
		// through this reference, and every section that is not Audio has to
		// leave it empty or that ask lands on a node no longer in the document.
		state.audioBox = null;

		// Exactly one section on the page, so it gets the whole width — and its
		// fields are dealt into the two columns of .mj-cols, rather than run
		// down the left as a single strip of controls.
		if (sec === LIVE_ID) {
			renderLive(form);
		} else if (sec === AF_ID) {
			renderAutofocus(form);
		} else if (sec === MOTOR_ID) {
			renderMotorControls(form);
		} else if (sec === PINS_ID) {
			renderPins(form);
		} else if (sec === 'osd') {
			renderOsd(form);
		} else if (sec === 'motionDetect') {
			renderMotion(form);
		} else if (sec === 'counting') {
			renderCounting(form);
		} else {
			const card = el('div', 'card');
			const body = el('div', 'card-body');
			// The Live leaf's head, reused rather than imitated: micro-caps name,
			// hairline, and a note on the right. Still an <h3> — revealSection()
			// focuses it (#222) — with the heading's own size and margin taken off
			// by .mj-live-head h3.
			const head = el('div', 'mj-live-head');
			const h = el('h3', 'mj-cap');
			h.textContent = label(sec);
			const note = el('span', 'mj-live-note');
			note.id = 'mj-stock-note';
			head.appendChild(h);
			head.appendChild(el('span', 'mj-live-rule'));
			head.appendChild(note);
			body.appendChild(head);
			const lifted = liftedNote(sec);
			if (lifted) body.appendChild(lifted);
			// Above the fields, not below them: on Day / Night the verdict is
			// what someone came to read, and the pin numbers are what they will
			// change because of it.
			const ircut = ircutPanel(sec);
			if (ircut) body.appendChild(ircut);
			// Same placement and the same reason: the verdict is what someone
			// came to read, and the switch is what they change because of it.
			const ipeye = ipeyePanel(sec);
			if (ipeye) body.appendChild(ipeye);
			const audio = audioPanel(sec);
			if (audio) body.appendChild(audio);
			// Same placement and the same reason as the two above: on a video
			// section the verdict is what someone came to read, and maxQp and
			// bitrate are the fields they will change because of it.
			const rcv = rcPanel(sec);
			if (rcv) body.appendChild(rcv);
			// Same placement: what plate reading needs and what it has read is
			// what someone opening this section came to find out.
			const plates = platesPanel(sec);
			if (plates) body.appendChild(plates);
			const cols = el('div', 'mj-cols');
			cols.appendChild(el('div', 'mj-col'));
			cols.appendChild(el('div', 'mj-col'));
			state.cols.push(cols);
			body.appendChild(cols);
			card.appendChild(body);
			form.appendChild(card);
			const props = ((state.schema.properties || {})[sec] || {}).properties || {};
			// all rows into the first column; layoutCols() deals the tail over
			// into the second once applyVisibility() has settled what is on screen
			const moved = sec === 'isp' ? new Set(['isp.autofocus']) : undefined;
			renderProps(cols.firstElementChild, sec, props, moved);
			// The leftovers of an absorbed section whose home is this leaf
			// (mj-tree.js rule 3) — on this build, image's Rotate on ISP /
			// Exposure — under their own heading, as the ordinary rows they are:
			// saved by their own dotted keys, with Save and Apply saying what a
			// reload costs as they do for every row here. renderProps() already
			// skips the lifted keys, so only the leftovers are drawn.
			for (const hs of treeOf().homedAt(sec)) {
				const own = ((state.schema.properties || {})[hs] || {}).properties || {};
				const h = groupHead(cols.firstElementChild, treeOf().leftoverHome(hs).label);
				// Every row drawn on the pin map leaves a heading over nothing.
				if (Object.keys(own).every((k) => MAP_DOTS[hs + '.' + k])) {
					h.hidden = true;
					h.dataset.mapHead = '1';
				}
				renderProps(cols.firstElementChild, hs, own);
			}
			// The destinations board is the section, not a field in it. Dealt
			// into one of two columns it gets half the card — which is the
			// narrow strip the board exists to replace — so it is lifted out
			// above them, where ircutPanel and ipeyePanel already sit, and
			// layoutCols never sees it. The section's remaining settings deal
			// into the columns underneath as before.
			const board = cols.firstElementChild.querySelector('.mj-dest-board');
			if (board) body.insertBefore(board, cols);
			// After the rows exist and before layoutCols deals them, so the
			// switch is dealt with everything else and the hidden set is
			// already settled when the cut is chosen.
			if (sec === 'nightMode') mountLegacy(cols.firstElementChild);
			if (sec === 'nightMode') mountSun(cols.firstElementChild);
		}

		// Save and Apply share this bar, and each is present only while its own
		// action is available — so with nothing pending the bar is not there at
		// all. Built once and toggled by renderToolbar(); rebuilding it would
		// throw away the transient "Saving…"/"Applying…" labels mid-flight.
		const toolbar = document.createElement('div');
		toolbar.id = 'mj-toolbar';
		toolbar.className = 'mj-toolbar d-none align-items-center gap-2';
		toolbar.innerHTML =
			'<span class="me-auto small" id="mj-dirty-count"></span>' +
			'<button type="button" class="btn btn-warning d-none" id="mj-apply-btn">Apply now</button>' +
			'<button type="submit" class="btn btn-primary d-none" id="mj-save">Save Changes</button>';
		form.appendChild(toolbar);
		document.getElementById('mj-apply-btn').addEventListener('click', applyReload);

		applyVisibility();
		showSchedule();
		paintEnumHolds();
		layoutCols();
		paintStock();
		// Paints from whatever the heartbeat has already published; the
		// subscription keeps it current from there.
		paintFindings();
		// Same moment, same reason: the panel is in the document now.
		paintRcFindings();

		// renderField writes labels as plain text; with a query already active,
		// the section just mounted has to pick up the marks too, or navigating
		// to a hit highlights its hints and not its field names.
		highlightPanel();

		// And only now can a hint be measured. layoutCols() above has settled
		// how wide a column is (.mj-solo switches the basis), and highlightPanel
		// has just added whatever <mark> padding the live query costs — measure
		// before either and the line count is of a box that does not exist.
		foldHints();

		// Counts are read off the mounted controls, so swapping sections changes
		// what they are read from — including when the swap discarded unsaved
		// edits, which is exactly when the old numbers are wrong.
		if (state.q.trim()) buildNav();

		updateDirty();
	}

	// ── the rail on a phone ─────────────────────────────────────────────────
	//
	// Below md the rail stacks above the section, and open it was most of the
	// first screen: at 390x844 the title, the search box, every category and
	// the open group's sections, with the Picture preview starting at the
	// bottom edge (#587). So there it folds behind one button that says where
	// you are, and the section comes first. Picking a section folds it again,
	// search or no search: the pick is the reader choosing a result, and the
	// query survives, so one tap brings the same results back for the next
	// one. What a search keeps open is a page LOADED mid-search. From md
	// up the rail sits beside the form, and the stylesheet ignores the fold.
	function railShut(shut) {
		const rail = document.getElementById('mj-rail');
		const btn = document.getElementById('mj-rail-toggle');
		if (!rail || !btn || btn.hidden) return;
		rail.classList.toggle('mj-rail-shut', shut);
		btn.setAttribute('aria-expanded', String(!shut));
	}

	function railFolded() {
		const rail = document.getElementById('mj-rail');
		return !!rail && rail.classList.contains('mj-rail-shut');
	}

	function wireRailToggle() {
		const btn = document.getElementById('mj-rail-toggle');
		if (!btn) return;
		btn.hidden = false;
		railShut(!state.q.trim());
		nameRailToggle(state.sec);
		btn.addEventListener('click', () => {
			const rail = document.getElementById('mj-rail');
			railShut(!rail.classList.contains('mj-rail-shut'));
		});
	}

	// "Image › Picture": the group and the section, the words the rail uses.
	function nameRailToggle(sec) {
		const where = document.querySelector('#mj-rail-toggle .mj-rail-where');
		if (!where) return;
		const g = groupOf(sec);
		const s = g && g.sections.find(x => x.id === sec);
		where.textContent = g && s ? g.label + ' › ' + s.label : 'Sections';
	}

	function setActiveNav(tab) {
		nameRailToggle(tab);
		let active = null;
		document.querySelectorAll('#mj-settings-nav .nav-link').forEach(link => {
			const u = new URL(link.href);
			const t = u.searchParams.get('tab');
			const on = t === tab;
			link.classList.toggle('active', on);
			if (on) { link.setAttribute('aria-current', 'page'); active = link; }
			else link.removeAttribute('aria-current');
		});
		revealInRail(active);
	}

	function hasDirty() {
		return state.fields.some(f => f.getValue() !== state.initial[f.dot]);
	}

	function titleCase(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }

	// ── The Picture leaf ─────────────────────────────────────────
	//
	// The picture is the hero and it owns the column; everything else is either
	// overlaid on it or in the deck below, so nothing a control does can move
	// it. What this replaced put a 520x292 picture in a 990px column with the
	// knobs in a card beside it, and left roughly 60% of the content area
	// holding nothing.
	//
	// Two kinds of thing live on this leaf and the layout is what tells them
	// apart. Tone and orientation are CONFIGURATION: applied live to the
	// preview so they can be judged by eye, staged in the form until Save
	// writes them. Night, IR-cut and the lamp are RUNTIME: pressing one changes
	// the camera for every viewer immediately and none of them ever reaches the
	// save bar. So runtime sits on the picture and configuration sits in the
	// form — which is the distinction the old panel made with a blue outline
	// button next to a blue slider, i.e. not at all.

	function runtimeHtml() {
		// Checkbox + label rather than a <button>, so `checked` and `disabled`
		// keep meaning what wireRuntime() has always assumed and the LED is a
		// plain :checked rule. The input is off-screen, not display:none — a
		// hidden input is not focusable, and these are the only controls on the
		// stage a keyboard can reach.
		const one = (id, icon, text, cls) =>
			'<input type="checkbox" class="mj-hrt-in" id="' + id + '">' +
			'<label class="mj-hrt' + (cls ? ' ' + cls : '') + '" for="' + id + '">' +
			'<span class="mj-led"></span>' + icon + '<span>' + text + '</span></label>';
		return '<span class="mj-hud-rt mj-glass">' +
			one('toggle-night', ICON.night, 'Night') +
			one('toggle-ircut', ICON.ircut, 'IR&#8209;cut') +
			one('toggle-light', ICON.lamp, 'Lamp', 'mj-hrt-amber') +
			// The white lamp has a switch of its own only where it is a lamp
			// of its own: a pin or a PWM channel beside backlightPin. Hidden
			// until wireRuntime() has read the config and found one; no
			// wrapper, because the group is a flex row of input+label pairs.
			one('toggle-white', ICON.lamp, 'White', 'mj-hrt-amber')
				.replace('<label ', '<label hidden ') +
			// The dimmable lamp's brightness, held from here while the page is
			// open (wireRuntime). Hidden until the config names a PWM lamp.
			// Neither Auto nor held until the camera says which (showDuty()):
			// mj-hrt-unknown, Auto unlit.
			'<span class="mj-hrt-dim mj-hrt-unknown" id="mj-lamp-dim" hidden>' +
			'<input type="range" id="lamp-duty" min="0" max="100" step="1"' +
			' aria-label="Lamp brightness, percent">' +
			'<output for="lamp-duty" id="lamp-duty-out"></output>' +
			// Auto carries the LED its neighbours do: lit while the camera
			// chooses, a hollow ring while the slider holds it.
			'<button type="button" class="mj-hrt-auto" id="lamp-duty-auto"' +
			' aria-pressed="false"><span class="mj-led"></span>Auto</button>' +
			'</span>' +
			'</span>' +
			// A sentence in a bar that cannot wrap: on the picture it truncates
			// with the title carrying the rest, and below md dockRuntime moves
			// it off the picture entirely, where it has a line to itself.
			'<span class="mj-hud-chip mj-glass" id="mj-lightmon" hidden' +
			' title="Automatic day/night is driving night, IR-cut and the lamp">' +
			'<a href="camera.cgi?tab=nightMode">Automatic day/night is driving night, IR&#8209;cut and the lamp</a>' +
			'</span>';
	}

	// The picture follows the page down (#580). It is sized to fill the window
	// above the knob strip, so everything under the deck (ISP / Exposure is 13
	// fields and 828px at 1440x900) used to be reachable only by scrolling
	// the picture off the top of a page that is about the picture.
	//
	// Once the picture's top reaches the top of the window it stays there and
	// shrinks as the page scrolls, a pixel of height for each pixel of scroll,
	// until the band holds 42% of the window; after that the page scrolls
	// under it. It shrinks WITH the scroll rather than in one step because a
	// step leaves the height it gave up as an empty strip between the band and
	// the controls, which then took the next 160px of scrolling to close.
	//
	// Nothing below the band moves on its own account. The height the band
	// gives up goes to a spacer in flow after it, so the document is the same
	// height at every offset and the offset that decides the band's size never
	// moves under it. The full height is read while unpinned, and a window
	// resized while pinned (a phone turned on its side) is measured again for
	// it: kept, the old figure turned a 1440px window into a 390px one with
	// the toggle column still beside a 170px picture and 400px of nothing
	// under the band.
	//
	// The runtime toggles stop fitting on the picture's bar as it narrows and
	// dock (dockRuntime). Where the window leaves room beside the compact
	// picture they dock BESIDE it, into space the band has anyway; under it
	// they would add a row partway through the shrink, and the picture would
	// have to jump smaller to pay for it. Where there is no room — a phone,
	// where the picture is already as wide as the column — they stay under it
	// only while that costs the picture little of its width: with the White
	// switch, its dimmer and the daylight sentence they are 209px of a 285px
	// band (#827).
	//
	// Otherwise they are left behind on the page, after the spacer, and scroll
	// away. If a compact set of them fits beside a picture half the column wide,
	// in a third of the window, it takes its place there once the page has
	// carried them under where the band will end. Not before: beside the picture
	// they give up the height they had on the page, and until that height is
	// behind the band it would show as an empty strip. The daylight sentence is
	// not in the compact set; it is on the page, a scroll up.
	//
	// A phone's browser hides and shows its toolbar as the page scrolls, and
	// each time the window changes height. That is not a new window: measured
	// as one, the picture sprang back to its full size mid-scroll. On a touch
	// screen a change of height alone, no bigger than a toolbar, leaves the band
	// as it was until it lets go. Not right after a change of width: a phone
	// being turned reports heights on the way that it does not keep.
	//
	// Covering what scrolls under it is this design's price, so while pinned
	// every element of the form but the band's own carries the band's height
	// as its scroll-margin: a field reached by Tab, by search or by
	// scrollIntoView stops below the band and not behind it. Not the page's
	// scroll-padding, which it was at first: that reserves the strip for
	// everything, the band's own controls included, and they sit inside it
	// for good — so every press of Night focused a checkbox the browser then
	// "revealed" by scrolling the page up, a band's height per click, until
	// the band unpinned.
	function pinStage(stage, rtMount, dock) {
		const pin = el('div', 'mj-live-pin');
		const at = el('div', 'mj-live-pin-at');
		const gap = el('div', 'mj-live-pin-gap');
		stage.parentNode.insertBefore(at, stage);
		at.after(pin);
		// A move within one task: the media element is back in the document
		// before the platform would pause a removed one.
		pin.appendChild(stage);
		if (rtMount) pin.appendChild(rtMount);
		pin.after(gap);

		const host = pin.parentNode;
		// The room the docked toggles need beside the picture: .mj-pin-side
		// gives the mount this as its minimum width, plus the column gap.
		const SIDE = 10.5;
		// And the least the compact ones take: two short switches abreast.
		const MINI = 9;
		// Four of them in one row.
		const MINI_ROW = 18.5;
		let pinned = false;
		let full = 0;
		let resized = false;
		let pending = false;
		// The window the pinned band is sized for.
		let winW = 0;
		let winH = 0;
		let turned = -Infinity;
		// The height of the toggles as a column, once they have been one.
		let column = 0;
		// The band with the compact toggles beside the picture, where that is
		// how it ends: the picture's width and the band's height. Null where
		// it is not.
		let mini = null;
		const sizeUp = () => {
			if (winW && window.innerWidth !== winW) turned = performance.now();
			winW = window.innerWidth;
			winH = window.innerHeight;
		};
		const toolbarOnly = () => touch && window.innerWidth === winW &&
			performance.now() - turned > 1000 &&
			Math.abs(window.innerHeight - winH) < winH * 0.25;
		const touch = !!window.matchMedia &&
			window.matchMedia('(pointer: coarse)').matches;

		const rem = () => parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
		const docked = () => !!rtMount && !rtMount.hidden;
		const behind = () => !!rtMount && rtMount.parentNode !== pin;
		// Not offsetHeight, which rounds: two of those added up made the page a
		// pixel shorter as the band took hold, and it scrolled by that pixel.
		const tall = (n) => n.getBoundingClientRect().height;
		// What the toggles take of the page, their margin included, wherever
		// they are.
		const rtHeight = () => docked()
			? tall(rtMount) + (parseFloat(getComputedStyle(rtMount).marginTop) || 0) : 0;
		// Into the band or out of it, after the spacer. Only when that is a
		// move: taking a control out of the document takes the keyboard focus
		// off it, so what had the focus is given it back.
		const carry = (into) => {
			if (!rtMount || into === !behind()) return;
			const had = rtMount.contains(document.activeElement) ? document.activeElement : null;
			if (into) pin.appendChild(rtMount);
			else gap.after(rtMount);
			if (had) had.focus({ preventScroll: true });
		};
		// The band and what it left behind: the height the page keeps.
		const whole = () => tall(pin) + (behind() ? rtHeight() : 0);
		// The picture's width below which its own bar runs off it. The bar is
		// inset by the same amount on both sides.
		const least = () => {
			const bar = stage.querySelector('.mj-pv-bar');
			return dock && bar ? dock.bare() + stage.offsetWidth - bar.clientWidth : 0;
		};

		// The size the band would have unpinned, read while it is pinned.
		// Everything the band changed comes off for one synchronous read and
		// goes straight back, so nothing is painted in between; the page's
		// scroll anchoring is off for it, or the browser could move the page
		// to follow content the band pushed down for no frame at all.
		//
		// Whether the toggles sit under the full-size picture is asked of
		// dockRuntime rather than carried over from before the resize: it is
		// the one thing a resize is most likely to change (they fit on the
		// bar at 1440px and not at 390), and a stale answer is a row's height
		// of gap, or of overlap, under the band. The compact picture has
		// docked them by now, so when they would dock at full size they are
		// already in the row being measured; when they would not, it is hidden.
		const remeasure = () => {
			const root = document.documentElement;
			const anchor = root.style.overflowAnchor;
			const cls = pin.className;
			const width = stage.style.width;
			const wasDocked = stage.classList.contains('mj-live-docked');
			const wasHidden = rtMount ? rtMount.hidden : true;
			root.style.overflowAnchor = 'none';
			pin.className = 'mj-live-pin';
			stage.style.width = '';
			stage.classList.remove('mj-live-docked');
			if (rtMount) rtMount.hidden = true;
			if (rtMount && rtMount.children.length && dock && !dock.fits()) {
				stage.classList.add('mj-live-docked');
				rtMount.hidden = false;
			}
			full = whole();
			pin.className = cls;
			stage.style.width = width;
			stage.classList.toggle('mj-live-docked', wasDocked);
			if (rtMount) rtMount.hidden = wasHidden;
			root.style.overflowAnchor = anchor;
		};

		// The compact toggles measured in place beside the picture they would
		// stand by, or null where they do not fit. Leaves them in the band.
		// Beside a picture half the column wide first; a phone held sideways
		// has no height for two rows of switches, and a picture that leaves
		// them the width of one row.
		const tryMini = (room) => {
			const third = winH / 3;
			const min = Math.max(least(), 1);
			const half = Math.max(min, Math.min(room / 2, third * 16 / 9));
			const row = Math.max(min, room - 12 - MINI_ROW * rem());
			const width = stage.style.width;
			let fit = null;
			carry(true);
			pin.classList.add('mj-pin-mini');
			for (const w of [half, Math.min(half, row)].map(Math.floor)) {
				if (room - w < MINI * rem() + 12) continue;
				stage.style.width = w + 'px';
				const col = tall(rtMount);
				const h = Math.max(col, w * 9 / 16);
				// No height is no switches: the monitor drives them all, and
				// the sentence saying so is all there is.
				if (!col || h > third) continue;
				fit = { w, h };
				break;
			}
			pin.classList.remove('mj-pin-mini');
			stage.style.width = width;
			return fit;
		};

		// Beside the picture or under it, judged on the compact size. Made
		// when a trip down the page begins and again after a resize, and never
		// by scrolling alone, so the toggles do not change sides partway
		// through the shrink.
		const decide = (room, floor) => {
			mini = null;
			pin.classList.remove('mj-pin-mini');
			const side = room - Math.max(least(), floor * 16 / 9) >= SIDE * rem() + 12;
			pin.classList.toggle('mj-pin-side', side);
			if (!docked()) {
				carry(true);
				return;
			}
			// Left behind they are a row, so a column is measured in place.
			if (side) {
				if (!column) carry(true);
				if (!behind()) column = rtMount.offsetHeight;
			}
			// Beside it they stand in a column, which on a phone held sideways
			// is most of the window's height. Under it they may cost it a
			// tenth of its width.
			const under = (floor - rtHeight()) * 16 / 9;
			const stay = side ? column <= winH * 0.55
				: under >= Math.max(room * 0.9, Math.min(room, least()) * 0.85);
			if (!stay) {
				pin.classList.remove('mj-pin-side');
				mini = tryMini(room);
			}
			carry(stay);
		};

		const unpin = () => {
			pinned = false;
			mini = null;
			pin.classList.remove('mj-live-pinned', 'mj-pin-side', 'mj-pin-mini');
			stage.style.width = '';
			gap.style.height = '';
			host.style.removeProperty('--mj-pin-reach');
		};

		const place = () => {
			pending = false;
			// How far past its sticking point the band has been carried: the
			// sentinel sits where the band's top would be, and the band sticks
			// at its own `top`.
			const stick = parseFloat(getComputedStyle(pin).top) || 0;
			const s = stick - at.getBoundingClientRect().top;
			if (s <= 0) {
				if (pinned) unpin();
				resized = false;
				full = whole();
				return;
			}
			const room = pin.clientWidth;
			// Sizing the band anew moves the toggles in and out to measure
			// them. The browser is kept from scrolling the page after any of
			// it until the spacer has made up the height again: turned on its
			// side and back, a phone lost its place by half a window.
			const root = document.documentElement;
			const anchor = root.style.overflowAnchor;
			const anew = !pinned || resized;
			let sized = false;
			if (anew) root.style.overflowAnchor = 'none';
			if (!pinned) {
				resized = false;
				full = whole();
				sizeUp();
				sized = true;
				pinned = true;
				pin.classList.add('mj-live-pinned');
				decide(room, Math.min(full, Math.round(winH * 0.42)));
			} else if (resized) {
				resized = false;
				if (!toolbarOnly()) {
					sizeUp();
					sized = true;
					remeasure();
					decide(room, Math.min(full, Math.round(winH * 0.42)));
				}
			}
			// The compact toggles come in when the page's own have gone under
			// where the band will end, and go back out at the same offset.
			const beMini = !!mini && docked() && s >= full - mini.h;
			if (mini) {
				pin.classList.toggle('mj-pin-mini', beMini);
				carry(beMini);
			}
			const floor = mini ? Math.round(mini.w * 9 / 16)
				: Math.min(full, Math.round(winH * 0.42));
			const side = pin.classList.contains('mj-pin-side');
			// Toggles left behind took their height with them.
			const top = full - (behind() ? rtHeight() : 0);
			const band = Math.max(Math.min(floor, top), top - s);
			// What of the band the picture may have: all of it beside the
			// toggles or without them, all but their row under them, and never
			// less than its bar needs.
			const under = !side && !behind() ? rtHeight() : 0;
			const beside = side && docked() ? SIDE * rem() + 12 : 0;
			const w = beMini ? mini.w
				: Math.min(room - beside, Math.max(least(), (band - under) * 16 / 9));
			stage.style.width = Math.max(0, Math.floor(w)) + 'px';
			const h = pin.offsetHeight;
			gap.style.height = Math.max(0, full - whole()) + 'px';
			if (anew) {
				// Laid out while it is still off, or the next frame does it.
				gap.getBoundingClientRect();
				root.style.overflowAnchor = anchor;
				// Just after a turn the band still has the other way's width,
				// and a phone zooms out to show what sticks out: 390x760 said
				// it was 977 high. Sized now, so ask again.
				if (sized && (window.innerHeight !== winH || window.innerWidth !== winW)) {
					resized = true;
					later();
				}
			}
			// Plus the 0.5rem the band is pinned below the top, and the 0.5rem
			// of surface it draws under itself.
			host.style.setProperty('--mj-pin-reach', 'calc(' + h + 'px + 1rem)');
		};

		const later = () => {
			if (pending) return;
			pending = true;
			requestAnimationFrame(place);
		};
		const onResize = () => {
			resized = true;
			later();
		};
		window.addEventListener('scroll', later, { passive: true });
		window.addEventListener('resize', onResize);
		// Docking and undocking land a frame after the bar is measured, and
		// the save bar arriving changes the unpinned stage's reserve.
		let ro = null;
		if (window.ResizeObserver) {
			ro = new ResizeObserver(later);
			ro.observe(pin);
		}
		later();
		return () => {
			window.removeEventListener('scroll', later);
			window.removeEventListener('resize', onResize);
			if (ro) ro.disconnect();
			host.style.removeProperty('--mj-pin-reach');
		};
	}

	// The bar does not wrap any more — wrapping took 42% of a 290px picture on a
	// 540px phone (#239) — so when it will not fit, the widest group moves off
	// the picture instead of stacking on top of more of it. The runtime toggles
	// are the ones that move: they are the widest, they are state rather than
	// player controls, and under the picture they get full-width touch targets
	// instead of being the thing that scrolls out of reach. What stays is the
	// player's own row — channel, compare, snapshot, fullscreen.
	//
	// MEASURED, not a breakpoint. The stage's width comes from the window's
	// HEIGHT as much as its width, and the bar holds a different set of controls
	// on different cameras — no substream, no lamp pin, the light-monitor
	// sentence instead of the three switches — so the width at which it stops
	// fitting is a property of this camera in this window, and no media query
	// knows it. Every child is flex:0 0 auto (see bootstrap.override.css), which
	// is what makes scrollWidth its natural width rather than its squeezed one.
	//
	// Relocation rather than two copies, the same way preview-ptz.js moves the
	// pad into the stage: one set of inputs means wireRuntime() keeps driving
	// the controls the person is looking at, whichever side of the picture edge
	// that is.
	function dockRuntime(preview, mount) {
		const stage = preview.stage;
		const bar = preview.bar;
		const gap = 8;
		const movable = () => [
			bar.querySelector('.mj-hud-rt') || mount.querySelector('.mj-hud-rt'),
			bar.querySelector('#mj-lightmon') || mount.querySelector('#mj-lightmon'),
		].filter(Boolean);

		const move = (to) => {
			movable().forEach(n => {
				if (n.parentNode === to) return;
				n.classList.toggle('mj-glass', to === bar);
				// Before the compare button, which is where it sits in the bar;
				// appended in the mount, which holds nothing else. By class and
				// not by id: the bar belongs to a component that can be mounted
				// more than once on a page, and an id would name the wrong one.
				if (to === bar) bar.insertBefore(n, bar.querySelector('.mj-live-compare'));
				else to.appendChild(n);
			});
		};

		const widthOf = (nodes) => nodes.reduce((w, n) => w + n.scrollWidth + gap, 0);

		// What the group costs the bar, remembered from the last time it was in
		// it. While it is docked its width cannot be measured — in the mount the
		// switches stretch to the full column — so this is the only figure there
		// is, and it is why undocking is decided on a remembered number rather
		// than a fresh one. If it has gone stale the next pass corrects it, and
		// the stage clips rather than reflows in the meantime.
		let cost = 0;
		let docked = false;
		let pending = false;
		// Hidden from the start and not only after the first undock: empty,
		// it still carried its 0.6rem margin, so the first undock moved
		// everything under the picture up 10px. Pinning (pinStage) docks and
		// undocks on every trip down the page and back, so that shift landed
		// the first time the band let go.
		mount.hidden = true;

		// What the bar needs to hold everything, the toggles included at
		// their remembered cost.
		const bare = () => {
			const extras = movable();
			const rest = [...bar.children].filter(n => !n.hidden && extras.indexOf(n) < 0);
			return rest.reduce((w, n) => w + Math.max(n.scrollWidth, n.offsetWidth), 0) +
				gap * Math.max(0, rest.length - 1);
		};
		const needed = () => {
			const extras = movable();
			if (!docked) cost = widthOf(extras.filter(n => !n.hidden));
			const rest = [...bar.children].filter(n => !n.hidden && extras.indexOf(n) < 0);
			return rest.reduce((w, n) => w + n.scrollWidth, 0) +
				gap * Math.max(0, rest.length - 1) + cost;
		};

		const place = () => {
			pending = false;
			const room = bar.clientWidth;
			// A stage that has not been laid out yet answers 0 and would dock
			// everything; the observers below fire again with a real width.
			if (!room) return;
			const need = needed();
			// Hysteresis, and it is load-bearing rather than polish: docking
			// adds a row under the picture, the stage's reserve grows to hold
			// it (.mj-live-docked) and the stage therefore NARROWS — so the
			// measurement that follows a dock is taken in less room than the one
			// that caused it. Without a band to come back through, a window
			// sitting exactly on the boundary would dock, narrow, undock, widen,
			// for as long as it was open.
			const want = docked ? need > room - 24 : need > room;
			// Nothing moves unless the answer changed. That is what makes the
			// mutation observer below safe: a pass that writes to the DOM would
			// wake it, and a pass woken by its own writes never stops.
			if (want === docked) return;
			move(want ? mount : bar);
			docked = want;
			mount.hidden = !want;
			stage.classList.toggle('mj-live-docked', want);
		};

		const later = () => {
			if (pending) return;
			pending = true;
			requestAnimationFrame(place);
		};

		place();

		// Two things change what the bar needs without changing the bar. The
		// snapshot and fullscreen buttons start hidden and are revealed only
		// once preview-hero.js knows the camera has jpeg.enabled and the browser
		// has the fullscreen API — that is +76px arriving a second late, and it
		// is what made a 1024x700 window measure as fitting and then overflow.
		// The brand font is the other: header.cgi loads it media="print" so a
		// camera with no internet still paints, and Montserrat is wider than the
		// system stack it replaces.
		let mo = null;
		if (window.MutationObserver) {
			mo = new MutationObserver(later);
			mo.observe(bar, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
		}
		if (document.fonts && document.fonts.ready) document.fonts.ready.then(later);

		// ResizeObserver on the bar rather than on the window: the bar's width
		// changes when the rail, the container or the stream's aspect ratio
		// changes, none of which is a window resize.
		let ro = null;
		if (window.ResizeObserver) {
			ro = new ResizeObserver(later);
			ro.observe(bar);
		} else {
			window.addEventListener('resize', later);
		}
		return {
			stop: () => {
				if (mo) mo.disconnect();
				if (ro) ro.disconnect();
				else window.removeEventListener('resize', later);
			},
			// Whether the toggles would fit on the bar at its width as laid
			// out right now, by the rule that docks them. pinStage asks it
			// with the picture put back to full size for one read, to learn
			// what the band would be unpinned without the frame this needs
			// to find out by moving them.
			fits: () => needed() <= bar.clientWidth,
			// What the bar needs for the player's own controls, without the
			// toggles.
			bare,
		};
	}

	// The night/IR/light runtime toggles. They live on this page rather than on
	// the Live page, which is deliberately settings-free. Gating mirrors what
	// that page did: the light monitor owns all three while it is active, and
	// IR cut / light need their pins configured. State comes from the metrics
	// endpoint because these are runtime facts, not config values.
	// The lamp dimmer's state (wireRuntime): a request in flight, the value
	// waiting behind it, a drag under way, and a hold this page made.
	let dutySending = false, dutyNext = null, dutyDragging = false;
	let dutyMine = false;
	function wireRuntime(root) {
		const byId = id => root.querySelector('#' + id);
		const lbl = id => root.querySelector('label[for="' + id + '"]');
		const night = byId('toggle-night'), ircut = byId('toggle-ircut');
		const light = byId('toggle-light'), lightmon = byId('mj-lightmon');
		const white = byId('toggle-white');
		if (!night) return;
		const active = v => v !== false && v != null;
		const lm = active(getDotted(state.config, 'nightMode.lightMonitor'));
		// What may drive each actuator, from the one key that says it: off
		// (the pad is not claimed at all), manual (held, moved from here,
		// dusk leaves it alone) or auto. Anything else reads as auto — the
		// default, and the state every camera was in before the key existed.
		// An unquoted `off` in a hand-edited file arrives as YAML's boolean
		// false, so that spelling comes in too.
		const modeOf = (k) => {
			const v = getDotted(state.config, 'nightMode.' + k);
			return (v === 'off' || v === false || v === 'false') ? 'off'
				: v === 'manual' ? 'manual' : 'auto';
		};
		const ircutMode = modeOf('irCut'), lightMode = modeOf('backlight');
		// A white lamp beside the night's own -- an IR lamp on backlightPin
		// and a white one on its own pin or PWM channel, which one Lamp switch
		// cannot tell apart. It is somebody's to switch here only under
		// whiteLight: manual; every other mode drives it itself.
		const pwmSet = (v) => active(v) && v !== 'none' && v !== '';
		const whiteWired = active(getDotted(state.config, 'nightMode.whiteLightPin'))
			|| pwmSet(getDotted(state.config, 'nightMode.whiteLightPwmChannel'));
		const whiteModeRaw = getDotted(state.config, 'nightMode.whiteLight');
		const whiteMode = (whiteModeRaw === false || whiteModeRaw === 'false')
			? 'off' : (whiteModeRaw || 'auto');
		const whiteManual = whiteWired && whiteMode === 'manual';
		if (white && lbl('toggle-white')) lbl('toggle-white').hidden = !whiteWired;
		// Distinct from off: an actuator that does not follow dusk is still
		// the daemon's to drive, and the switch below still moves it, which is
		// the whole point of that mode.
		const ircutFollows = ircutMode === 'auto';
		const lightFollows = lightMode === 'auto';
		// The night illuminator on a PWM channel is wired as surely as one on
		// backlightPin: the Lamp switch moves it, and with nothing on
		// backlightPin it used to read "Nothing is connected" and stay dead.
		const irPwm = pwmSet(getDotted(state.config, 'nightMode.irLightPwmChannel'));
		const lampWired = active(getDotted(state.config, 'nightMode.backlightPin')) || irPwm;
		// Taken now, as the switches are: dockRuntime moves the group out of
		// `root` when the bar is too narrow, and a lookup made later finds
		// nothing.
		const dim = byId('mj-lamp-dim');
		const dutyRange = byId('lamp-duty'), dutyOut = byId('lamp-duty-out');
		const dutyAuto = byId('lamp-duty-auto');
		// A brightness to set: the night's lamp on a PWM channel, and the
		// camera light not parked.
		const dimmable = !!dim && lightMode !== 'off' && (irPwm
			|| pwmSet(getDotted(state.config, 'nightMode.whiteLightPwmChannel')));
		if (dim) dim.hidden = !dimmable;

		// The monitor drives what it drives, and that is no longer always all
		// three. Where it has everything, three dead switches say less than
		// one sentence naming what has the wheel and where to take it back.
		// Where an actuator has been told not to follow day/night, its switch
		// is the only way to move it, so the group stays and the monitor's own
		// switches are the dead ones.
		if (lm) {
			const drives = ['night'].concat(
				ircutFollows ? ['IR\u2011cut'] : [],
				lightFollows ? ['the lamp'] : []);
			const named = drives.length > 1
				? drives.slice(0, -1).join(', ') + ' and ' + drives[drives.length - 1]
				: drives[0];
			if (lightmon) {
				const say = 'Automatic day/night is driving ' + named;
				const a = lightmon.querySelector('a');
				if (a) a.textContent = say;
				lightmon.title = say.replace(/\u2011/g, '-');
				lightmon.hidden = false;
			}
			// The group earns its place only if something in it is live, and
			// that is MANUAL rather than merely not-auto: an actuator set to
			// off is not the operator's to move either, so keeping the group
			// open for it shows three dead switches — which is the thing the
			// sentence above replaced.
			if (ircutMode !== 'manual' && lightMode !== 'manual' && !whiteManual) {
				const grp = root.querySelector('.mj-hud-rt');
				// The dimmer is not the monitor's: it holds a brightness over
				// whatever the monitor decides. Where it is the one live
				// control, the group stays for it and the dead switches go.
				if (!dimmable) {
					if (grp) grp.hidden = true;
					return;
				}
				['toggle-night', 'toggle-ircut', 'toggle-light', 'toggle-white']
					.forEach(id => { if (lbl(id)) lbl(id).hidden = true; });
			}
		}

		// An actuator set to off outranks wired: the daemon refuses the
		// toggle, so a live-looking switch would move and snap back. Only an
		// explicit off, because absent is not off: a key the page was never
		// given is one it knows nothing about, and reading that as off would
		// grey out the control on a camera whose filter is working perfectly.
		const ircutParked = ircutMode === 'off';
		const lightParked = lightMode === 'off';
		// Reached only where something is still the operator's, so anything
		// the monitor does drive is dead here — pressing it would move and
		// snap back on the monitor's next tick.
		const monNight = lm, monIrcut = lm && ircutFollows,
			monLight = lm && lightFollows;
		night.disabled = monNight;
		ircut.disabled = monIrcut || ircutParked ||
			!active(nightCfg().irCutPin1);
		light.disabled = monLight || lightParked || !lampWired;
		// A control that cannot work should say which pin is missing — or that
		// the actuator is deliberately parked, or that the monitor has it —
		// rather than just refusing.
		const MON = 'Automatic day/night is driving this one.';
		// Which way is "on" is not obvious for a filter: on is the night
		// position, out of the light path, and a daylight picture turns pink.
		if (!ircut.disabled && lbl('toggle-ircut'))
			lbl('toggle-ircut').title = 'On: the IR-cut filter is out of the light path (night). '
				+ 'Off: it is in, for daytime colour.';
		if (!light.disabled && lbl('toggle-light'))
			lbl('toggle-light').title = whiteWired
				? 'The night illuminator, usually the infrared one. The white lamp is the White switch.'
				: 'The night illuminator.';
		if (white) {
			white.disabled = !whiteManual;
			const wl = lbl('toggle-white');
			if (wl) wl.title = whiteManual ? 'The white lamp.'
				: whiteMode === 'auto'
					? 'The white lamp lights a colour night by itself. Set White light to manual in Day / Night settings to switch it here.'
					: 'The white lamp follows its White light mode (' + whiteMode
						+ '). Set it to manual in Day / Night settings to switch it here.';
		}
		if (night.disabled && lbl('toggle-night'))
			lbl('toggle-night').title = MON;
		if (ircut.disabled && lbl('toggle-ircut'))
			lbl('toggle-ircut').title = monIrcut ? MON : ircutParked
				? 'The IR-cut filter is set to off in Day / Night settings; its wiring is kept.'
				: 'Nothing is connected to the IR-cut filter.';
		if (light.disabled && lbl('toggle-light'))
			lbl('toggle-light').title = monLight ? MON : lightParked
				? 'The camera light is set to off in Day / Night settings; its wiring is kept.'
				: 'Nothing is connected to the night illuminator.';

		// Where each of the three actually is, from the camera. Used again
		// after a night toggle, for the reason below.
		//
		// A reading that did not arrive leaves the switch alone rather than
		// showing it off: a failed fetch is not a fact, and an empty or
		// unparseable body coerces to 0 — which would report a lit lamp dark
		// on a camera that simply did not answer.
		//
		// And the batches are generation-stamped, because there are two of
		// them now: the one at mount and one after every toggle. Responses can
		// land in any order, and an older one assigning last would put the
		// pre-toggle reading back on the switch.
		//
		// One read of the whole night group, parsed here, rather than one
		// `?value=` query per switch. That query finds the first occurrence of
		// the name anywhere in the text, which is the `# HELP` line, and takes
		// the first digit after it: night_white_light's help mentions a
		// number, so the white switch read lit whatever the lamp was doing
		// (measured on an SSC377QE). A gauge that is absent -- the white lamp
		// where it is the colour night's own -- leaves its switch alone.
		let gen = 0;
		// The white lamp's last state the camera confirmed, to put back when a
		// click is not confirmed: a checkbox has already flipped by the time
		// the handler runs. null until a reading arrives.
		let whiteSeen = null;
		const readGauges = () => {
			const mine = ++gen;
			const want = [['night_enabled', night], ['ircut_enabled', ircut],
				['light_enabled', light]]
				.concat(white && whiteWired ? [['night_white_light', white]] : []);
			apiFetch('/metrics/night', { credentials: 'same-origin' })
				.then(r => (r.ok ? r.text() : Promise.reject(r.status)))
				.then(body => {
					if (mine !== gen) return;
					const seen = {};
					String(body).split('\n').forEach((line) => {
						const m = /^([A-Za-z_][A-Za-z0-9_]*)\s+(-?[0-9.]+)\s*$/.exec(line);
						if (m) seen[m[1]] = Number(m[2]);
					});
					want.forEach(([n, el2]) => {
						if (!(n in seen) || isNaN(seen[n])) return;
						el2.checked = seen[n] > 0;
						if (el2 === white) whiteSeen = el2.checked;
					});
					if (dimmable && !dutyBusy()) showDuty(dutyReading(seen));
				})
				.catch(() => {});
		};
		readGauges();

		night.addEventListener('click', () => {
			apiFetch('/night/toggle', { credentials: 'same-origin' })
				.then(r => r.json()).then(data => {
					night.checked = data;
					// What the mode did to the other two is the camera's
					// answer, not this page's guess. It used to assume both
					// followed; an actuator told not to follow day/night does
					// not move with it, and the switch would then show a
					// filter somewhere it had not gone.
					readGauges();
				}).catch(() => {});
		});
		ircut.addEventListener('click', () => {
			apiFetch('/night/ircut', { credentials: 'same-origin' })
				.then(r => r.json()).then(data => { ircut.checked = data; })
				.catch(() => {});
		});
		light.addEventListener('click', () => {
			// readGauges() too, as the Night switch does: the lamp's
			// brightness moves with it, and the slider waited for the next
			// poll to say so (OpenIPC/majestic#440).
			apiFetch('/night/light', { credentials: 'same-origin' })
				.then(r => r.json()).then(data => { light.checked = data; readGauges(); })
				.catch(() => {});
		});
		// A POST, unlike the older switches beside it: this one moves
		// hardware, and a GET can be replayed by a prefetch or a restored tab.
		// -1 is the camera saying there is no white lamp it may switch; that
		// and a failed request put back the last confirmed state, or the
		// state before the click when nothing was ever confirmed.
		if (white) white.addEventListener('click', () => {
			const before = whiteSeen != null ? whiteSeen : !white.checked;
			const undo = () => { white.checked = before; readGauges(); };
			apiFetch('/night/white', { method: 'POST', credentials: 'same-origin' })
				.then(r => (r.ok ? r.json() : Promise.reject(r.status)))
				.then(data => {
					if (typeof data === 'number' && data >= 0) {
						white.checked = data > 0;
						whiteSeen = white.checked;
						// The shared driver's brightness follows the bank lit.
						readGauges();
					} else undo();
				})
				.catch(undo);
		});
		if (dimmable) wireDuty();

		// The lamp's brightness. Moving the slider holds the lamp at that
		// brightness (/night/duty/<pct>) over whatever the camera would choose,
		// day or night, until Auto gives it back (/night/duty/auto). A hold is a
		// thing to set while watching the picture, so this page gives back a
		// hold it made when it is left: one forgotten in a closed tab would keep
		// an illuminator lit by day.
		function dutyBusy() { return dutySending || dutyDragging; }
		function showDuty(r) {
			if (!r || !dutyRange) return;
			dutyRange.value = String(r.pct);
			if (dutyOut) dutyOut.textContent = r.pct + '%';
			if (dutyAuto) dutyAuto.setAttribute('aria-pressed', r.held ? 'false' : 'true');
			dim.classList.toggle('mj-hrt-held', r.held);
			// A reading: from here the bar says who holds the lamp.
			dim.classList.remove('mj-hrt-unknown');
		}
		function wireDuty() {
			const range = dutyRange, auto = dutyAuto, out = dutyOut;
			dim.title = 'Lamp brightness. Grey while Auto lets the camera choose; '
				+ 'moving it holds the lamp there, day or night, while this page '
				+ 'is open, and Auto gives it back.';
			// Set once the view is going: nothing queued may go out after it.
			let gone = false;
			// The view went with a write on the wire: give the hold back when
			// that write is answered, so the release is the last request.
			let releaseAfter = false;
			const giveBack = (keepalive) => {
				try {
					fetch('/night/duty/auto', {
						method: 'POST', credentials: 'same-origin', keepalive: keepalive,
					}).catch(() => {});
				} catch (e) { /* the page is going; nothing to report it to */ }
			};
			// One request in flight, and the newest value after it: a drag
			// fires dozens of inputs, and each is a hardware write.
			const send = (v) => {
				if (gone) return;
				// The page owns a hold from the moment it asks for one, not
				// from the answer: left with the first request still in
				// flight, it must still give the hold back.
				if (v !== 'auto') dutyMine = true;
				if (dutySending) { dutyNext = v; return; }
				dutySending = true;
				apiFetch('/night/duty/' + v, { method: 'POST', credentials: 'same-origin' })
					.then(r => (r.ok ? r.text() : Promise.reject(r.status)))
					.then(t => {
						const got = parseInt(t, 10);
						if (v === 'auto') {
							if (dutyNext == null) dutyMine = false;
						} else if (got >= 0) {
							if (dutyNext == null && !gone) showDuty({ held: true, pct: got });
						} else {
							// -1: the camera has no dimmable lamp running.
							dim.title = 'The camera has no dimmable lamp running: the '
								+ 'camera light is off, or its PWM channel did not come up.';
						}
					})
					.catch(() => {})
					.then(() => {
						dutySending = false;
						if (releaseAfter) {
							releaseAfter = false;
							giveBack(false);
						} else if (dutyNext != null) {
							const n = dutyNext;
							dutyNext = null;
							send(n);
						} else if (!gone) readGauges();
					});
			};
			// Leaving: the queue is dropped first, so no value behind a write
			// already on the wire can follow the release out and hold the lamp
			// again. A view torn down with the page still alive waits for that
			// write; a page going away cannot wait, and sends at once.
			const release = (pageGoing) => {
				gone = true;
				dutyNext = null;
				if (!dutyMine) return;
				dutyMine = false;
				if (dutySending && !pageGoing) releaseAfter = true;
				else giveBack(pageGoing);
			};
			range.addEventListener('pointerdown', () => { dutyDragging = true; });
			const drop = () => { dutyDragging = false; };
			range.addEventListener('pointerup', drop);
			range.addEventListener('pointercancel', drop);
			range.addEventListener('input', () => {
				if (out) out.textContent = range.value + '%';
				send(range.value);
			});
			auto.addEventListener('click', () => send('auto'));

			// The camera dims the lamp itself, and another viewer can hold it,
			// so the reading is refreshed while the view is up -- not while a
			// drag or a write is under way, and not in a hidden tab.
			const tick = setInterval(() => {
				if (!dutyBusy() && !document.hidden) readGauges();
			}, 5000);
			const onHide = () => release(true);
			// Back to a page the browser kept: the hold it had was given back
			// on the way out, so the controls take the camera's word again.
			const onShow = (e) => {
				if (!e.persisted) return;
				gone = false;
				readGauges();
			};
			window.addEventListener('pagehide', onHide);
			window.addEventListener('pageshow', onShow);
			state.liveCleanup.push(() => {
				clearInterval(tick);
				window.removeEventListener('pagehide', onHide);
				window.removeEventListener('pageshow', onShow);
				release(false);
			});
		}
	}

	// What the camera says the lamp's brightness is, from the night gauges:
	// held (night_light_hold, present only while something holds the lamp)
	// or the camera's own choice (night_light_duty), or null where it reports
	// neither, or a duty outside 0..100 -- no reading, which must not move
	// the slider.
	function dutyReading(seen) {
		const ok = n => n in seen && !isNaN(seen[n]);
		if (ok('night_light_hold') && seen.night_light_hold >= 0)
			return { held: true, pct: seen.night_light_hold };
		if (ok('night_light_duty') && seen.night_light_duty >= 0 &&
			seen.night_light_duty <= 100)
			return { held: false, pct: seen.night_light_duty };
		return null;
	}

	// Hold to compare: post the schema defaults while the button is held, then
	// put the live values back on release. The same endpoint the sliders already
	// drive, so this is not a new kind of write — but it is the one control on
	// the stage that can leave the camera somewhere nobody asked for, so the
	// restore is guarded on every way a press can end, not just pointerup. If
	// the browser dies mid-hold the camera stays at stock; the form is still
	// dirty, so Save puts it right.
	// A press shorter than COMPARE_TAP_MS shows the label instead (see the
	// file header for why).
	const COMPARE_TAP_MS = 500;
	function wireCompare(btn) {
		if (!btn) return;
		let held = false;
		let downAt = 0;
		let tipTimer = null;
		const tip = () => {
			const lbl = btn.querySelector('span');
			if (!lbl || getComputedStyle(lbl).display !== 'none') return;
			btn.dataset.tip = lbl.textContent;
			btn.style.removeProperty('--mj-tip-x');
			btn.classList.add('mj-cmp-tip');
			// Centred on the button, then moved as far as it takes to stay on
			// the picture, which clips it: with one stream the button is the
			// first thing on the bar, and the bubble read "D TO COMPARE" (#833).
			const stage = btn.closest('.mj-pv-stage');
			const w = parseFloat(getComputedStyle(btn, '::after').width) || 0;
			if (stage && w) {
				const s = stage.getBoundingClientRect(), b = btn.getBoundingClientRect();
				const at = b.left + (b.width - w) / 2;
				const to = Math.max(s.left + 4, Math.min(at, s.right - 4 - w));
				btn.style.setProperty('--mj-tip-x', (to - at) + 'px');
			}
			clearTimeout(tipTimer);
			tipTimer = setTimeout(() => btn.classList.remove('mj-cmp-tip'), 2000);
		};
		const down = (e) => {
			if (held || btn.disabled) return;
			held = true;
			downAt = Date.now();
			btn.classList.remove('mj-cmp-tip');
			btn.classList.add('mj-hud-on');
			// A queued push would land 120 ms later and undo the comparison.
			if (liveTimer) { clearTimeout(liveTimer); liveTimer = null; }
			if (e && e.pointerId != null && btn.setPointerCapture) {
				try { btn.setPointerCapture(e.pointerId); } catch (_) { /* the guards below still restore */ }
			}
			postKnobs(liveDocOf(liveStock));
		};
		const up = () => {
			if (!held) return;
			held = false;
			btn.classList.remove('mj-hud-on');
			postKnobs(liveDocOf(liveValue));
			if (Date.now() - downAt < COMPARE_TAP_MS) tip();
		};
		btn.addEventListener('pointerdown', down);
		btn.addEventListener('pointerup', up);
		btn.addEventListener('pointercancel', up);
		btn.addEventListener('lostpointercapture', up);
		btn.addEventListener('blur', up);
		// Space and Enter on a focused button fire click, not pointerdown, so a
		// keyboard hold needs its own pair.
		btn.addEventListener('keydown', (e) => {
			if (e.repeat || (e.key !== ' ' && e.key !== 'Enter')) return;
			e.preventDefault();
			down(null);
		});
		btn.addEventListener('keyup', (e) => {
			if (e.key === ' ' || e.key === 'Enter') up();
		});
		// A tab switch or an alt-tab ends the press with no pointer event at all.
		document.addEventListener('visibilitychange', up);
		window.addEventListener('blur', up);
		state.liveCleanup.push(() => {
			document.removeEventListener('visibilitychange', up);
			window.removeEventListener('blur', up);
			clearTimeout(tipTimer);
			up();
		});
	}

	// A titled group inside a deck column: micro-caps label, a rule to the
	// margin, an optional note on the right. Returns the body to fill.
	function liveGroup(container, title, note) {
		const g = el('div', 'mj-live-grp');
		const h = el('div', 'mj-live-grp-head');
		h.innerHTML = '<span class="mj-cap">' + esc(title) + '</span>' +
			'<span class="mj-live-rule"></span>' +
			(note ? '<span class="mj-live-note">' + esc(note) + '</span>' : '');
		g.appendChild(h);
		const body = el('div');
		g.appendChild(body);
		container.appendChild(g);
		return body;
	}

	// Set an x-live field and let the event drive everything downstream — the
	// row's own repaint, updateDirty, pushLive and the orientation pad all hang
	// off `input`, so this is the single way any code here changes a value.
	function setLive(f, v) {
		f.setValue(v);
		f.control.dispatchEvent(new Event('input', { bubbles: true }));
	}

	// The Automatic mode, through the field rather than at its checkbox.
	// setValue is where a boolean field's own normalisation lives and where
	// refresh() and the reset paths already go; writing `.checked` beside
	// them is a second way to set the same field that would quietly stop
	// matching the first. `change` is what the lock and the mode row hang
	// off, and setValue fires nothing.
	function setAuto(f, on) {
		f.setValue(on ? 'true' : 'false');
		f.control.dispatchEvent(new Event('change', { bubbles: true }));
	}

	// The strip's knobs back to their schema defaults — staged, exactly like the
	// per-row ↺ and for the same reason. This used to call /api/v1/reset, which
	// wrote the camera the moment it was pressed while the sliders beside it
	// did not: on a panel whose whole claim is that nothing is written until
	// Save, it was the one control that broke the rule. The rest of the page
	// keeps the server-side reset, where every row behaves that way.
	//
	// The four tone knobs only — the ones the Scene presets name, which is the
	// vocabulary the strip and the button share. The button's title says four;
	// mirror and flip are wired live too, and resetting them from here turned
	// the picture over on a press that promised to touch brightness — and would
	// now leave the quarter turn beside them where it was, half an orientation
	// reset. Orientation is a mounting decision, not a tone, and stays put; so
	// does any integer a future schema lifts beside these, until a preset
	// learns it.
	const TONE_KEYS = new Set(Object.keys(LIVE_PRESETS[0].v));
	function resetLiveAll() {
		for (const f of state.fields) {
			if (!isLive(f) || !TONE_KEYS.has(f.key)) continue;
			if (f.schema.default === undefined) continue;
			setLive(f, f.schema.default);
		}
	}

	// Mirror and flip are two switches in the config and four pictures to a
	// person, so the group is the four pictures. Both fields stay real —
	// hidden — so Save, dirty tracking, the reset arrow and refresh() never
	// learn that a pad exists. Both are live, so a press turns the picture
	// over as it is pressed, which is the one promise this leaf makes.
	//
	// The quarter turn is the Turn row beside it (renderPress).
	function renderOrientation(body, mirrorField, flipField) {
		const row = el('div', 'mj-geo-row');
		const btns = ORIENT.map((o) => {
			const b = el('button', 'mj-geo' + (o.home ? ' mj-geo-home' : ''));
			b.type = 'button';
			b.title = o.title;
			b.innerHTML = orientSvg(o) + '<span>' + esc(o.label) + '</span>';
			b.addEventListener('click', () => {
				const c = configFor(o);
				setLive(mirrorField, c.mirror);
				setLive(flipField, c.flip);
			});
			row.appendChild(b);
			return b;
		});
		body.appendChild(row);

		const sync = () => {
			const cur = orientOf(toBool(mirrorField.getValue()), toBool(flipField.getValue()));
			ORIENT.forEach((o, i) => {
				const on = o.k === cur.k && o.a === cur.a;
				btns[i].classList.toggle('mj-geo-on', on);
				btns[i].setAttribute('aria-pressed', on ? 'true' : 'false');
			});
		};
		[mirrorField, flipField].forEach(f => {
			f.control.addEventListener('input', sync);
			f.control.addEventListener('change', sync);
		});
		// refresh() pushes values in with setValue and fires no events, so the
		// pad has to be told to re-read after a save or a reset.
		state.liveSync.push(sync);
		sync();
	}

	// A press-applied choice (mj-tree.js rule 3): on today's daemon the
	// quarter turn, beside the pad, because that is where someone looking for
	// which way up the picture stands looks for it (OpenIPC/majestic#383).
	// It cannot be live like the pad: a turn swaps the stream's width and
	// height, so the camera rebuilds the pipeline and every viewer reconnects.
	// A cell that only staged the value for Save is what got it taken off this
	// leaf before (#583), so a press does the whole thing: it saves the one
	// key, has the camera rebuild if the save did not already, and reloads the
	// page once the rebuild is seen, so the picture comes back changed. Other
	// unsaved edits would be lost to that reload, so the press asks first.
	//
	// Drawn from the schema alone: a cell per value of the enum, labelled by
	// x-enum-titles, which mj-tree.js requires for every value. Where x-unit
	// says the values are degrees, each cell also draws the frame turned that
	// far, and the words say "turn". The field stays real and hidden like
	// mirror and flip.
	function renderPress(body, rotField) {
		const sub = rotField.schema;
		const turn = sub['x-unit'] === '°';
		const offered = sub.enum.map(String);
		const titles = sub['x-enum-titles'];
		const row = el('div', 'mj-geo-row');
		const NOTE = (turn ? 'A turn' : 'A change') + ' restarts the video streams: ' +
			'every viewer reconnects, and this page reloads.';
		const note = el('p', 'mj-live-hint');
		note.textContent = NOTE;
		const btns = offered.map((v) => {
			const b = el('button', 'mj-geo' + (v === String(sub.default) ? ' mj-geo-home' : ''));
			b.type = 'button';
			b.title = titles[v];
			b.innerHTML = (turn ? turnSvg(Number(v) || 0) : '') + '<span>' + esc(titles[v]) + '</span>';
			b.addEventListener('click', () => turnTo(v));
			row.appendChild(b);
			return b;
		});
		body.appendChild(row);
		body.appendChild(note);

		// What the camera holds, or null when it has not said: no cell is lit
		// then, rather than Upright by default.
		const current = () => {
			const v = rotField.getValue();
			return v === undefined || v === null || v === '' ? null : String(v);
		};
		const sync = () => {
			const cur = current();
			offered.forEach((v, i) => {
				btns[i].classList.toggle('mj-geo-on', v === cur);
				btns[i].setAttribute('aria-pressed', v === cur ? 'true' : 'false');
			});
		};
		state.liveSync.push(sync);
		sync();

		const fail = (msg) => {
			showError(msg);
			note.textContent = NOTE;
			btns.forEach(b => { b.disabled = false; });
		};

		async function turnTo(v) {
			if (v === current()) return;
			if (hasDirty() && !confirm((turn ? 'Turning the picture' : 'Applying this') +
					' reloads this page, and your other unsaved changes would be lost. ' +
					(turn ? 'Turn it anyway?' : 'Apply it anyway?'))) return;
			btns.forEach(b => { b.disabled = true; });
			note.textContent = (turn ? 'Turning the picture' : 'Applying') +
				'… the video streams are restarting.';
			clearError();
			const before = await pipelineRebuilds();
			let res;
			try {
				const doc = {};
				setDotted(doc, rotField.dot, v);
				res = await apiFetch('/api/v1/config', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					credentials: 'same-origin',
					body: JSON.stringify(doc),
				});
			} catch (e) {
				fail('The change could not be sent: ' + e.message + '. Nothing was changed.');
				return;
			}
			if (!res.ok) {
				fail('The camera did not take the change (HTTP ' + res.status + '). ' +
					await safeText(res));
				return;
			}
			// Only now is the leaf going away. Discarded live edits are put back
			// through the live queue and waited for, so the reload cannot cut
			// the revert off behind an edit still on the wire.
			if (liveTimer) { clearTimeout(liveTimer); liveTimer = null; }
			if (state.fields.length && liveDrift()) await postKnobs(liveDocOf(null));
			stopLivePreview();

			// A camera whose save already rebuilt the pipeline is done. One that
			// did not is sent the reload Apply sends, and the page waits to SEE
			// the rebuild counter move: Apply answers before it signals, so the
			// camera answering again proves nothing on its own. Where the counter
			// cannot be read at all, coming back is the most there is to go on,
			// as for Apply itself.
			let done = await rebuiltSince(before);
			if (!done) {
				let applied = true;
				try {
					const r = await apiFetch('j/mj-apply.cgi', { credentials: 'same-origin' });
					applied = r.ok;
				} catch (e) { /* the rebuild may sever this request */ }
				if (!applied) {
					state.applyPending = true;
					fail('The change is saved, but the camera did not take the restart. ' +
						'Press Apply now to bring it into force.');
					return;
				}
				const up = await pollUp(30000);
				done = before === null ? up : up && await rebuiltSince(before);
			}
			if (done) {
				state.applyPending = false;
				location.reload();
				return;
			}
			state.applyPending = true;
			fail('The change is saved, but the camera has not confirmed restarting the ' +
				'video streams. Reload this page in a moment, or press Apply now.');
		}
	}

	// Scene presets. Which one is "on" is DERIVED by comparing the current tone
	// values against the table, never stored: there is no fifth piece of state
	// to keep in step with the four that already exist, and a preset the user
	// has since nudged reports itself as Custom without anyone having to
	// remember to clear a flag.
	function renderScene(container, tone) {
		const byKey = {};
		tone.forEach(f => { byKey[f.key] = f; });
		// Only offer presets we can actually apply in full. A build missing one
		// of the four knobs would otherwise get a control that half-works.
		if (!LIVE_PRESETS.every(p => Object.keys(p.v).every(k => byKey[k]))) return;

		// The mode is NOT one of these chips. Automatic and Indoor are not
		// alternatives on one axis: one says who is driving, the others say
		// what look to apply — and a row offering both invites the reading
		// that the camera is following the scene AND running Outdoor, which
		// is not a state it has.
		//
		// This row keeps its own rule, which is the right one: every chip in
		// it stays actionable. That is why the presets are not disabled under
		// Automatic but taken off the page with the rest of the manual side —
		// the principle this file already states about the Stock button,
		// "a control which cannot be used is not left on the page looking as
		// though it can", applied to the other two controls it owns.
		const autoField = state.fields.find(f => f.dot === 'image.tuning');

		// Who is driving, above what they chose. Two options rather than a
		// switch, because "Automatic / Manual" names both states and a switch
		// labelled Automatic only names one — and the half you are not in has
		// to read as somewhere to go, since in Automatic it is the only way
		// back to the knobs.
		if (autoField && autoField.control) {
			const mode = el('div', 'mj-tone-mode');
			[['Automatic', true], ['Manual', false]].forEach(([label, on]) => {
				const b = el('button', 'mj-tone-mode-opt');
				b.type = 'button';
				b.textContent = label;
				b.addEventListener('click', () => {
					if (!!autoField.control.checked === on) return;
					// Manual takes the picture over, so it starts from what
					// the camera is holding rather than from the saved
					// numbers: see handOver().
					if (on) setAuto(autoField, true); else handOver(autoField);
				});
				mode.appendChild(b);
				(on ? toneModeAuto : toneModeManual).push(b);
			});
			container.appendChild(mode);
		}

		const row = el('div', 'mj-scene-row');

		const chips = LIVE_PRESETS.map(p => {
			const b = el('button', 'mj-scene-chip');
			b.type = 'button';
			b.textContent = p.label;
			b.addEventListener('click', () => {
				Object.keys(p.v).forEach(k => setLive(byKey[k], p.v[k]));
			});
			row.appendChild(b);
			return b;
		});
		container.appendChild(row);
		toneModeRow = !!(autoField && autoField.control);
		// Manual's own row, so the mode can take it off the page whole.
		toneManual.push(row);

		// What Automatic is doing right now, and what it measured, where the
		// presets are when the operator is the one driving: the same place
		// either way, because it answers the same question — what is this
		// picture, and who chose it.
		//
		// And nothing else. An earlier revision put an "Adjust the picture"
		// button under the status, reasoning that somebody who came to change
		// the picture should get a thing to press rather than a thing to
		// notice. It called handOver() -- the same function, with the same
		// argument -- ten pixels below the Manual option that calls it. Two
		// controls doing one job on one card is not a second affordance, it
		// is a question about what the difference is; the unlit half of a
		// two-state control is already the answer.
		if (toneModeRow) renderAutoStatus(container);

		const status = el('div', 'mj-scene-status');
		status.innerHTML = '<span class="mj-pip"></span><span></span>';
		container.appendChild(status);
		const pip = status.querySelector('.mj-pip');
		const text = status.querySelector('span:last-child');
		// A claim about the operator's own values, so it belongs to Manual.
		toneManual.push(status);

		const sync = () => {
			const auto = !!(autoField && autoField.control &&
				autoField.control.checked);
			const cur = {};
			Object.keys(byKey).forEach(k => { cur[k] = Number(byKey[k].getValue()); });
			const hit = LIVE_PRESETS.find(p =>
				Object.keys(p.v).every(k => cur[k] === p.v[k]));
			chips.forEach((b, i) => {
				// Under Automatic this row is not on the page at all, so the
				// only question left is which look the operator picked.
				const on = !auto && !!hit && LIVE_PRESETS[i].id === hit.id;
				b.classList.toggle('mj-scene-chip-on', on);
				b.setAttribute('aria-pressed', on ? 'true' : 'false');
			});
			// "Stock" is what somebody inheriting this camera needs to hear, and
			// it outranks a preset match: a preset that happens to equal the
			// defaults is still the untouched camera.
			const off = tone.filter(f => f.schema.default !== undefined &&
				Number(f.getValue()) !== Number(f.schema.default)).length;
			let head, tail;
			// "Stock" is a claim about the SCHEMA's defaults, so it is answered
			// by comparing against them — never by matching a row of a table
			// that hard-codes numbers. On a build whose defaults are not 50,
			// matching a preset and being at the factory setting are different
			// facts, and saying the second when only the first is true is the
			// one lie this line must never tell.
			if (!off) {
				head = 'Stock';
				tail = '— every value at its factory default';
			} else if (hit) {
				head = hit.label;
				tail = '— unmodified preset';
			} else {
				head = 'Custom';
				tail = '— ' + off + (off === 1 ? ' value differs' : ' values differ') + ' from stock';
			}
			pip.style.opacity = off ? '1' : '0.25';
			text.innerHTML = '<b>' + esc(head) + '</b> ' + esc(tail);
		};
		tone.forEach(f => {
			f.control.addEventListener('input', sync);
			f.control.addEventListener('change', sync);
		});
		// The mode is one of the things this row draws, so a change of mode
		// has to re-read it. Without this, pressing Automatic locked the
		// sliders -- which is a different listener -- while the row went on
		// showing Indoor as the one in force.
		if (autoField && autoField.control)
			autoField.control.addEventListener('change', sync);
		state.liveSync.push(sync);
		sync();
	}

	// What the camera's own tone controller is doing, directly under the
	// switch that turns it on. Shaped like the Scene line — bold head, em
	// dash, tail — because it is the same kind of statement about the same
	// knobs.
	//
	// Under the SWITCH, and not beside the knobs it moves, because the first
	// question anyone asks of a control is whether pressing it did anything.
	// It lived in the Scene column for one revision and the answer to
	// switching the feature off was that a line in a different column
	// silently vanished, which is indistinguishable from a page that never
	// had one.
	//
	// So OFF is a state this draws rather than a reason to disappear. The one
	// thing it stays silent about is not knowing: until a metrics poll has
	// actually landed, "off" would be a guess, and a wrong guess sitting
	// under the switch is worse than a blank line for two seconds.
	function renderAutoStatus(container) {
		if (!window.MajesticToneCheck || !container ||
			typeof window.mjMetricsSubscribe !== 'function') return;

		const row = el('div', 'mj-scene-status mj-tone-status');
		row.hidden = true;
		toneAutomatic.push(row);
		// The verdict and what to do on the line; the reason, in the camera's
		// terms, behind the "?" (#581) -- the same mark and the same fold the
		// setting rows use for their longer text.
		row.innerHTML = '<span class="mj-pip"></span><span class="mj-tone-said"></span>' +
			'<button type="button" class="mj-help" aria-expanded="false" ' +
			'aria-controls="mj-tone-why" aria-label="Why">?</button>';
		container.appendChild(row);
		const pip = row.querySelector('.mj-pip');
		const text = row.querySelector('.mj-tone-said');
		const whyBtn = row.querySelector('.mj-help');
		const why = el('div', 'mj-tone-why');
		why.id = 'mj-tone-why';
		why.hidden = true;
		toneAutomatic.push(why);
		container.appendChild(why);
		let whyOpen = false;
		whyBtn.addEventListener('click', () => {
			whyOpen = !whyOpen;
			whyBtn.setAttribute('aria-expanded', whyOpen ? 'true' : 'false');
			why.hidden = !whyOpen || row.hidden;
		});

		// The measurement the sentence above is a verdict on. Rebuilt rather
		// than updated in place because the SET of figures changes with the
		// camera -- a part whose AE will not state its gain publishes no
		// headroom, ever, and a cell left standing with a stale number in it
		// is the one outcome worth engineering against here.
		const figs = el('div', 'mj-tone-figs');
		figs.hidden = true;
		toneAutomatic.push(figs);
		container.appendChild(figs);
		const paintFigures = (list) => {
			figs.hidden = !list.length;
			figs.innerHTML = list.map(f =>
				'<div class="mj-tone-fig"><span class="mj-tone-fig-k">' +
				esc(f.label) + '</span><span class="mj-tone-fig-v">' +
				esc(f.value) + '</span></div>').join('');
		};

		// The operator's SAVED value for a dotted key, which is the baseline
		// the controller works from — not what the control currently reads. A
		// half-dragged slider is not a baseline, and comparing against one
		// would make the camera look like it was fighting the drag.
		const saved = (dot) => {
			const v = state.initial[dot];
			if (v !== undefined && v !== null && v !== '') return v;
			const c = getDotted(state.config, dot);
			return (c === undefined || c === null || c === '') ? null : c;
		};

		const off = window.mjMetricsSubscribe((s) => {
			// Cleared, not frozen, when the poll fails: a stale verdict
			// presented as live is worse than none, and this one moves. This
			// is also the only branch that hides the row, because it is the
			// only one where the page does not know.
			if (!s || !s.ok || !s.tone) {
				row.hidden = true;
				why.hidden = true;
				paintFigures([]);
				lastTone = null;
				return;
			}
			// Whether the feature is ON is the switch's answer, not the
			// gauges'. A build that predates these metrics can have it
			// enabled and publish none of them, and "Off" printed beside a
			// lit Automatic chip is a confident lie.
			const auto = toneAutoOn();
			const d = window.MajesticToneCheck.describe(s.tone, saved, auto);
			// The MODE decides whether this is on the page, and the mode is
			// the switch -- not `d.on`, which is the gauges' answer and is
			// true in every state the daemon publishes. Handing over to
			// Manual pushes the knobs, which puts the controller in PAUSED,
			// which is a state: so the row came back two seconds later
			// reading "Paused -- standing aside while you adjust the picture"
			// under the knobs of the operator who had just taken them. It is
			// written on every heartbeat, so it has to re-derive this rather
			// than trust what applyToneMode left behind.
			// Manual is a MODE; the live `tuning` key is a momentary
			// PREVIEW built for a held button, and it expires so an abandoned
			// press cannot leave a camera showing somebody's comparison for
			// ever. Those are different lifetimes and the daemon cannot tell
			// the two callers apart, so the page -- which can -- says which
			// one it is by keeping the preview alive. Measured on the lab
			// hi3516ev300: switch to Manual, touch nothing, and at +63 s the
			// controller took the picture back and began driving it while the
			// page still said Manual and the sliders still claimed to own it.
			//
			// Refreshed BEFORE the expiry, not after it. Re-asserting on the
			// lapse works -- measured, it was back inside one heartbeat -- but
			// "works" there means the controller got one tick of the picture
			// first, every minute, which is a visible blip on a camera the
			// operator is watching. TONE_KEEPALIVE_MS is half the daemon's
			// hold, so the hold is renewed at its midpoint and never runs out.
			//
			// The lapse test stays as the second arm, and it is not
			// redundant: a dropped write, a daemon restart, or a hold shorter
			// than this interval all land there, and it costs one comparison
			// against a number the row is reading anyway. Both arms go quiet
			// the moment the mode is saved -- the controller stops, publishes
			// no state, and `d.known` goes false.
			if (!auto && d.known &&
				(s.tone.state !== window.MajesticToneCheck.STATE.PAUSED ||
					Date.now() - toneKeptAt > TONE_KEEPALIVE_MS)) {
				toneKeptAt = Date.now();
				pushLive();
			}
			row.hidden = !(auto && d.known);
			why.hidden = !whyOpen || row.hidden || !d.why;
			// Hidden with the sentence, and empty whenever the sentence is
			// not a claim about the picture right now: figures() enforces the
			// second half itself, so a pause empties the row rather than
			// freezing four numbers under a sentence that says it has
			// stopped looking.
			paintFigures(auto && d.known
				? window.MajesticToneCheck.figures(s.tone, d.measuring) : []);
			if (!d.known) { lastTone = null; return; }
			pip.className = 'mj-pip mj-pip-' + d.tone;
			text.innerHTML = '<b>' + esc(d.head) + '</b> \u2014 ' + esc(d.tail);
			whyBtn.hidden = !d.why;
			why.textContent = d.why || '';
			// Kept only while the camera is actually measuring. Paused, the
			// actuator gauges are as frozen as the span beside them, and
			// handing those to the take-over button would seed the sliders
			// from a reading taken before the operator started.
			lastTone = d.measuring ? s.tone : null;
		});
		// mjMetricsSubscribe predates returning an unsubscribe, so it may hand
		// back nothing; the guard keeps this working either way.
		state.liveCleanup.push(() => { if (typeof off === 'function') off(); });
	}

	// Where the camera is holding each knob, drawn on the knob's own track.
	//
	// Three marks on one track, and they mean three different things: the
	// tick is the schema's factory default, the thumb is the operator's
	// value, and this is what the ISP is running right now. The last one is
	// the only one that moves on its own, which is why it is worth drawing at
	// all — without it the slider says 50 while the camera runs 84 and
	// nothing on the page accounts for the difference.
	//
	// Hidden when it coincides with the thumb, which is most of the time: a
	// mark permanently under the handle is furniture, and furniture is how a
	// reader learns to stop looking at something.
	// The camera's last live reading, which is what a hand-over seeds from.
	let lastTone = null;
	// When the Manual preview was last renewed. Half of the daemon's sixty
	// second hold (TONE_HOLD_TICKS in src/tonetune.c), which is the longest
	// interval that cannot let it lapse -- and the page has no way to read
	// that number, so the second arm of the test above covers a daemon whose
	// hold is shorter than this.
	const TONE_KEEPALIVE_MS = 30000;
	let toneKeptAt = 0;
	// Everything else automatic tuning takes over while it is on: the Scene
	// chips, the Stock button, and the note that says where the switch is.
	// What belongs to each mode, collected as the leaf renders and shown or
	// hidden whole. Nothing is in both lists -- that is the rule, expressed
	// as the only data structure that can hold it.
	let toneManual = [];
	let toneAutomatic = [];
	let toneModeAuto = [];
	let toneModeManual = [];
	let toneAuto = null;
	// Whether the Scene row carries the Automatic chip. When it does, the
	// image.tuning switch is redundant and is hidden.
	let toneModeRow = false;

	// The three the controller actually drives on this strip. Hue is not one
	// of them and stays the operator's throughout — a mode that greys out
	// controls it does not touch is as misleading as one that leaves live the
	// ones it does.
	// The two modes share no controls, so the mode does not dress the page --
	// it decides which half of it is there.
	//
	// AUTOMATIC: what the camera is doing, and the way to take it back.
	// Nothing to set, because nothing in that mode is the operator's to set.
	// MANUAL: the presets and the knobs, and no status, because nothing is
	// running to report on.
	//
	// Locking the driven knobs in place was the other way to keep a control
	// from lying, and it is half a step: this file already says of the Stock
	// button that "a control which cannot be used is not left on the page
	// looking as though it can", and a greyed slider with the camera's number
	// beside it is exactly that -- a control-shaped thing that is not one.
	// Reported on a camera as "I see both Automatic and Outdoor", which is
	// the same complaint one control further along.
	//
	// Driven from the SWITCH rather than from the metrics gauges, so the page
	// answers the click at once instead of at the next poll two seconds
	// later. A mode change that appears to do nothing for two seconds reads
	// as a mode change that did nothing.
	// Taking the picture over. Seed the knobs the camera is driving from what
	// it is actually holding, and only then switch -- in that order the ISP
	// already carries those numbers when the controller lets go, so the
	// picture does not move as the operator takes it. Switching first and
	// seeding after is a visible jump to the saved values and back.
	//
	// The seeded values stage like any other edit; the save bar is what says
	// they are not permanent yet. Without the seed, taking over would hand
	// back a picture the operator never chose and did not just agree to.
	function handOver(autoField) {
		const T = window.MajesticToneCheck;
		if (T && lastTone) {
			T.KNOBS.forEach(k => {
				const v = lastTone[k.gauge];
				if (v === null || v === undefined) return;
				const f = state.fields.find(x => x.dot === k.dot);
				if (f && f.control) setLive(f, v);
			});
		}
		// Consumed. Without this the same sample could seed a second
		// hand-over later, after the operator has edited what it seeded.
		lastTone = null;
		// Unconditionally, and that is deliberate: the operator asked for
		// Manual. A camera whose firmware publishes no tone gauges, a failed
		// poll, or a controller that is paused all leave nothing to seed
		// from, and refusing the mode because the page could not read the
		// camera would be a control that sometimes does nothing. It falls
		// back to the saved values, which is where Manual would have started
		// before any of this existed.
		if (autoField && autoField.control) setAuto(autoField, false);
	}

	// The switch's state, read live. Falls back to the saved config for the
	// moment before the field exists.
	function toneAutoOn() {
		const f = state.fields.find(x => x.dot === 'image.tuning');
		if (f && f.control) return !!f.control.checked;
		return toBool(getDotted(state.config, 'image.tuning'));
	}

	function applyToneMode(auto) {
		if (auto === toneAuto) return;
		toneAuto = auto;
		// A reading belongs to the Automatic session it was taken in. Left
		// standing across a mode change it can seed a later hand-over from
		// before the operator's own edits -- Manual, edit, Automatic, Manual
		// again inside one heartbeat, and the first session's sample writes
		// over the second session's work. The subscription refills it on the
		// next measuring heartbeat, which only happens in Automatic anyway.
		lastTone = null;
		toneManual.forEach(n => { n.hidden = auto; });
		toneAutomatic.forEach(n => { n.hidden = !auto; });
		toneModeAuto.forEach(b => {
			b.classList.toggle('mj-tone-mode-on', auto);
			b.setAttribute('aria-pressed', auto ? 'true' : 'false');
		});
		toneModeManual.forEach(b => {
			b.classList.toggle('mj-tone-mode-on', !auto);
			b.setAttribute('aria-pressed', auto ? 'false' : 'true');
		});
	}

	// The luma histogram. Everything it needs is already in the browser — the
	// decoded picture — so this costs the camera nothing and needs no endpoint.
	function renderLuma(container, preview) {
		if (!window.MajesticLuma) return;
		const wrap = el('div', 'mj-luma');
		wrap.innerHTML =
			'<div class="mj-luma-plot">' +
			'<svg viewBox="0 0 ' + window.MajesticLuma.BINS + ' 100" preserveAspectRatio="none" aria-hidden="true">' +
			'<path class="mj-luma-path" d=""></path>' +
			'<path class="mj-luma-mid" d="M' + (window.MajesticLuma.BINS / 2) + ' 0 V100"></path>' +
			'</svg>' +
			'<span class="mj-luma-clip mj-luma-clip-l" hidden></span>' +
			'<span class="mj-luma-clip mj-luma-clip-r" hidden></span>' +
			// The camera's own reading of the same picture, as a bracket
			// across the bottom of the plot. Two measurements of one scene,
			// deliberately shown together: this one is what the controller
			// decides on, and the shape above is what the viewer is actually
			// being served. They should agree, and an installer who can see
			// that they do not has learnt something no single number tells
			// them. Absent entirely until the camera reports a span.
			'<span class="mj-luma-band" hidden><i></i></span>' +
			'</div>' +
			'<div class="mj-luma-read"><span class="mj-luma-verdict"></span>' +
			'<span class="mj-luma-scale">dark &#8594; bright</span></div>';
		container.appendChild(wrap);

		const pathEl = wrap.querySelector('.mj-luma-path');
		const clipL = wrap.querySelector('.mj-luma-clip-l');
		const clipR = wrap.querySelector('.mj-luma-clip-r');
		const verdict = wrap.querySelector('.mj-luma-verdict');
		const meanEl = container.parentNode.querySelector('.mj-luma-mean');
		mountLumaBand(wrap.querySelector('.mj-luma-band'));

		const sampler = window.MajesticLuma.start({
			// Whichever element the stage currently has a picture on. It was a
			// scan of four document ids here, which is the same fact the stage
			// already knows and the reason it could only ever be mounted once;
			// media() is that scan, kept where the slots are — including the
			// part that makes it honest, that a canvas is only offered once the
			// player has marked it painted, so a histogram measures UNKNOWN
			// rather than black while the picture is merely starting.
			video: () => preview.media(),
			// So an off-thread readback that began on the channel just left is
			// dropped rather than published as the current one — see mj-luma.js.
			token: () => preview.generation(),
			onData: (r) => {
				pathEl.setAttribute('d', r.path);
				// One per cent is the threshold worth a warning: below it you
				// are looking at a specular highlight or a genuinely black
				// corner, not at an exposure that needs moving.
				const lo = r.low >= 0.01, hi = r.high >= 0.01;
				clipL.hidden = !lo;
				clipR.hidden = !hi;
				const parts = [];
				// In the words the Tone figures use (#581): "crushed", "blown"
				// and "clipping" are an image engineer's, and a mean on the
				// 0-255 luma scale is a number with no scale on screen.
				if (lo) parts.push((r.low * 100).toFixed(1) + '% lost in shadows');
				if (hi) parts.push((r.high * 100).toFixed(1) + '% lost in highlights');
				verdict.className = 'mj-luma-verdict' + (parts.length ? ' mj-luma-warn' : ' mj-luma-ok');
				verdict.textContent = parts.length ? parts.join(' · ') : 'no detail lost';
				if (meanEl) meanEl.textContent = 'average ' + Math.round(r.mean / 255 * 100) + '%';
			},
			// The picture could not be read (#733): back to the empty plot it
			// started as, rather than a histogram of a frame no longer measured.
			onNone: () => {
				pathEl.setAttribute('d', '');
				clipL.hidden = true;
				clipR.hidden = true;
				verdict.className = 'mj-luma-verdict';
				verdict.textContent = '';
				if (meanEl) meanEl.textContent = 'average —';
			},
		});
		// Torn down with the rest of the leaf, so a section change does not
		// leave a timer reading a detached element four navigations later.
		state.liveCleanup.push(() => sampler.stop());
	}

	// The camera's measured span, under the browser's histogram of the same
	// scene. Its own subscription rather than a hook in the status line's,
	// because the two are independent: a build with no player has no
	// histogram to draw on and must still get the sentence, and a camera with
	// the controller off has a histogram and no band.
	function mountLumaBand(band) {
		if (!band || !window.MajesticToneCheck ||
			typeof window.mjMetricsSubscribe !== 'function') return;
		const bar = band.firstElementChild;
		const off = window.mjMetricsSubscribe((s) => {
			const b = (s && s.ok && s.tone)
				? window.MajesticToneCheck.spanBand(s.tone) : null;
			if (!b) { band.hidden = true; return; }
			band.hidden = false;
			bar.style.left = (b.lo * 100).toFixed(2) + '%';
			bar.style.width = ((b.hi - b.lo) * 100).toFixed(2) + '%';
			// The camera reports a WIDTH, not two ends, so the bracket is
			// centred rather than placed — said in the tooltip so nobody
			// reads its position as the camera's opinion of where the
			// picture sits.
			band.title = 'The camera measures this picture as spanning ' +
				b.span + ' of 255. Drawn centred: it reports the width, ' +
				'not where on the scale it falls.';
		});
		state.liveCleanup.push(() => { if (typeof off === 'function') off(); });
	}

	// The rows mj-exposure.js describes read the camera's heartbeat, once for
	// the whole page. One subscription rather than one per row or per leaf: the
	// rows are rebuilt on every section switch and state.expRows is emptied
	// with them, so the subscriber only ever paints what is on screen, and the
	// heartbeat it rides is polled for the page's life anyway.
	let expSample = null;
	let expWatching = false;
	function watchExp() {
		if (expWatching || typeof window.mjMetricsSubscribe !== 'function') return;
		expWatching = true;
		window.mjMetricsSubscribe((s) => {
			expSample = s;
			(state.expRows || []).forEach(r => { if (r.p.isConnected) r.paint(); });
		});
	}

	// The rate a frame count is worth seconds at: what the main stream is set
	// to, else the sensor's own. Said beside the figure, because slow shutter
	// lowers the real rate at night and a delay in frames grows with it.
	function streamFps() {
		const set = Number(getDotted(state.config, 'video0.fps'));
		if (isNum(set) && set > 0) return set;
		const fps = ((((state.schema || {}).properties || {}).video0 || {}).properties || {}).fps;
		return fps && isNum(fps['x-fps-sensor']) && fps['x-fps-sensor'] > 0
			? fps['x-fps-sensor'] : null;
	}

	// Name, placeholder and running figure for one of those rows.
	//
	// The name follows the mode: in the one x-title-when names the field is the
	// value itself, and the ceiling auto-exposure works inside is not what
	// runs, so the placeholder drops the figure rather than quote a limit
	// nothing is spending. A failed or absent reading says only "Auto": a stale
	// number is the one thing worse than none (#582).
	function paintExp(row, siblingValue, onRename) {
		const { p, control, sub, unit } = row;
		const title = EXP.titleFor(sub, siblingValue, '');
		const hl = p.querySelector('.form-label [data-hl]');
		if (title && hl && hl.dataset.hl !== title) {
			hl.dataset.hl = title;
			hl.textContent = title;
			onRename(title);
		}
		const other = !!EXP.matched(sub, siblingValue);
		// In manual, an exposure time with the gain left empty is the one
		// combination that looks broken: majestic hands an empty field back to
		// auto-exposure, which raises the gain to hold the brightness, so the
		// picture does not change and the row seems to do nothing. Said on the
		// row, while it is true.
		if (row.dot === 'isp.exposure') {
			let note = p.querySelector(':scope > .mj-manual-note');
			const gainEmpty = String(siblingValue('aGain') || '') === '' ||
				Number(siblingValue('aGain')) === 0;
			const show = other && gainEmpty;
			if (show && !note) {
				note = el('div', 'hint mj-manual-note');
				note.textContent = 'Analog gain is still automatic, so brightness is held: ' +
					'set it too to see the exposure change the picture.';
				p.appendChild(note);
			}
			if (note) note.hidden = !show;
		}
		const m = sub['x-metric'] || {};
		const v = expSample && expSample.ok && expSample.m ? expSample.m.v : null;
		// In automatic mode a value here is a ceiling, and nothing else on the
		// row says when it is the reason the picture is dark (#742). Read from
		// the box, not the saved config, so emptying it takes the note away
		// before Save.
		{
			let cap = p.querySelector(':scope > .mj-ceiling-note');
			// The mode itself, not the row's name: the sensor digital gain has
			// no other name in manual, and a row that cannot say which mode it
			// is in must not talk about automatic exposure.
			const show = siblingValue('aeMode') === 'auto' &&
				EXP.pinnedAtCeiling(control.value, v, m);
			if (show && !cap) {
				cap = el('div', 'hint mj-ceiling-note');
				cap.textContent = 'Automatic exposure has reached this limit, so ' +
					'the picture cannot get any brighter. Empty the box to let the ' +
					'camera use its full range.';
				p.appendChild(cap);
			}
			if (cap) cap.hidden = !show;
		}
		const inForce = other ? null : EXP.reading(v, m.inForce, m.scale);
		control.placeholder = EXP.autoText(inForce, unit);

		const out = p.querySelector('.mj-now');
		if (!out) return;
		out.textContent = '';
		if (unit === 'frames') {
			const n = control.value !== '' ? Number(control.value) : inForce;
			out.textContent = EXP.delayText(n, streamFps()) || '';
			return;
		}
		const now = EXP.reading(v, m.now, m.scale);
		if (now === null) return;
		const b = document.createElement('b');
		b.textContent = EXP.withUnit(now, unit);
		out.appendChild(document.createTextNode('now '));
		out.appendChild(b);
	}

	function renderLive(form) {
		const fields = liveFields();
		// Rebuilt with the leaf. Left alone, a section switch would leave the
		// painter writing into marks on a detached track for the rest of the
		// page's life, and the new ones would never be found.
		lastTone = null;
		// Zero rather than now: a leaf remounted into Manual must renew the
		// preview on its first heartbeat, not thirty seconds into a hold it
		// did not start and whose remaining life it cannot know.
		toneKeptAt = 0;
		toneManual = [];
		toneAutomatic = [];
		toneModeAuto = [];
		toneModeManual = [];
		toneAuto = null;
		toneModeRow = false;

		// The only place the leaf names itself — the rail's active item says it
		// too. The stream picker used to share this line; it is on the picture
		// now, and the picture is mj-preview.js's, so what is left here is the
		// heading and its rule.
		//
		// An <h3> despite the micro-caps styling, and not a <span>: revealSection()
		// focuses `form h3` after a navigation so the section announces itself to
		// a screen reader (#222). Every other leaf has one; styling this like a
		// group label must not cost the Live leaf its heading.
		const head = el('div', 'mj-live-head');
		head.innerHTML =
			'<h3 class="mj-cap">Picture</h3>' +
			'<span class="mj-live-rule"></span>';
		form.appendChild(head);

		// The picture, on the transport with the least lag — which is the
		// stage's own default and is deliberately not overridden here.
		//
		// This is the one panel where latency IS the feature: someone is
		// dragging a saturation slider and watching for the effect, and MSE is
		// about a second behind where WebRTC is not. The earlier reasoning for
		// pinning this panel to MSE — that a WebRTC viewer joins the encoder's
		// bitrate loop and would disturb a judgement about image quality — does
		// not survive looking at what the panel actually offers: brightness,
		// contrast, saturation, hue, mirror and flip are ISP knobs, nothing here
		// judges an encoder setting, and whoever is tuning videoN.bitrate is on
		// another section with no preview at all.
		//
		// Null when the player stack is not on the page — an older install, a
		// half-finished deploy. Everything below is written to survive that,
		// because the knobs write to the camera whether or not there is a
		// picture to judge them by: missing scripts should cost the preview,
		// not the controls. It used to be an inline check of the same three
		// globals, which mount() now makes on the caller's behalf.
		let cmpBtn = null;
		const preview = window.MajesticPreview &&
			window.MajesticPreview.mount(form, {
				// A getter, not state.config itself: a save re-fetches the
				// config, and the channel picker should notice a substream
				// that has just been enabled without re-mounting the picture.
				config: () => state.config,
				// This panel's own remembered channel, not the Live View
				// page's: the two are looked at for different reasons and can
				// reasonably want different channels.
				where: 'live',
			});
		state.preview = preview;

		if (preview) {
			// The runtime toggles and hold-to-compare are this leaf's, not the
			// stage's — one is camera state that never reaches Save, the other
			// is about the x-live knobs below — so they are handed to the bar
			// rather than built into it. They land to the left of the snapshot
			// and fullscreen icons, which is where they were.
			const holder = el('div');
			holder.innerHTML = runtimeHtml();
			Array.prototype.slice.call(holder.children)
				.forEach(n => preview.barInsert(n));

			// The label is dropped below md (the bar does not wrap, and at
			// 390px it was the one thing that did not fit), so the title has to
			// carry it there — same trade the snapshot and fullscreen icons
			// make.
			const cmp = el('button', 'mj-hud-btn mj-glass mj-live-compare');
			cmp.type = 'button';
			cmp.innerHTML = ICON.compare + '<span>Hold to compare</span>';
			preview.barInsert(cmp);
			cmpBtn = cmp;

			// Before dockRuntime, which MOVES these same nodes rather than
			// making a second set of them: both of these capture the nodes they
			// wire, so wiring them while they are still in the bar is what keeps
			// working after they have been docked under the picture.
			wireRuntime(preview.stage);
			wireCompare(cmp);

			const rtMount = el('div', 'mj-live-rt-mount');
			form.appendChild(rtMount);
			const dock = dockRuntime(preview, rtMount);
			state.liveCleanup.push(dock.stop);
			state.liveCleanup.push(pinStage(preview.stage, rtMount, dock));

			const note = el('p', 'mj-live-hint');
			note.textContent = 'Night, IR-cut and the lamp are runtime state: pressing one changes ' +
				'the camera for every viewer immediately, and none of them is part of Save.';
			form.appendChild(note);
		}

		// The pad replaces the two switches only when BOTH halves of it are
		// there. A build that marks just one of them x-live — or that marks some
		// other boolean x-live — keeps the switch it has always had.
		const mirror = fields.find(f => f.key === 'mirror' && f.sub.type === 'boolean');
		const flip = fields.find(f => f.key === 'flip' && f.sub.type === 'boolean');
		const useGeo = !!(mirror && flip);
		// Choices lifted as press-applied (mj-tree.js rule 3) -- on today's
		// daemon, the quarter turn.
		const pressed = fields.filter(f => treeOf().pressApplied(f.dot));
		// What this leaf has an instrument for, and what it has not.
		//
		// LIVE_META is the leaf's whole vocabulary: four tone knobs it has a
		// name, a Scene preset and a Stock button for, and the two switches the
		// Orientation pad replaces. What arrives, though, is the daemon's
		// decision — every x-live key of the owning group is lifted here
		// (mj-tree.js, rule 2) — so the two sets were never the same set; they
		// merely coincided, and nothing said what should happen when they stopped.
		//
		// They stopped when majestic classed eight isp keys live. Three of them
		// are integers, and this used to read `f.sub.type === 'integer'`, which
		// put every one of them in the strip — whose cells are dealt
		// `flex: 1 1 0`. Seven knobs then shared the 851px four were drawn for:
		// 110px each, the readout printed over the name, each label broken to one
		// word a line. The picture paid for it as well, since --mj-pv-reserve
		// holds room for ONE 76px row of knobs and the strip had become two.
		//
		// So the strip is the knobs this leaf knows, and nothing ever joins them.
		// A lifted key it cannot name is drawn under the deck in its own
		// section's card, as ordinary rows in the ordinary two columns — the same
		// place, and the same shape, as the leftovers of a section the leaf
		// absorbed. The picture keeps its reserve whatever the daemon lifts next,
		// and a key that arrives tomorrow is on the page rather than in the
		// instrument. A build that marks only booleans x-live has no strip and
		// loses nothing, exactly as before.
		const isKnob = f => f.sub.type === 'integer' && !!LIVE_META[f.key];
		const hasTone = fields.some(isKnob);

		// Out here rather than beside the stage: the knobs write to the camera
		// whether or not the player scripts loaded, so the promise to put it
		// back is not the picture's to keep.
		state.liveCleanup.push(wireUnloadRevert());

		// The deck is now two cards, not one. The first is the knob strip: the
		// Tone rows laid ACROSS it, directly under the picture, with nothing
		// between. Four rows stacked cost 186px and the strip costs 76, and that
		// difference is what the picture grew by — the reserve in
		// bootstrap.override.css holds room for this strip and nothing else, so
		// the guarantee stays "a knob and the effect it has, together" while the
		// picture takes everything left over (#239).
		const strip = el('div', 'mj-live-strip');
		// The knobs are Manual's whole reason to exist, so they go with it.
		toneManual.push(strip);
		if (hasTone) form.appendChild(strip);

		// The second card carries what is worth having but not worth the
		// picture's height, in two columns: what you set on the left -- Tone,
		// then Orientation under it -- and what the picture measures on the
		// right -- Luma, with the tone figures under the histogram they are
		// readings of. Orientation had a column of its own once, as tall as
		// Tone's for one row of four buttons; the figures sat two by two in
		// Tone's narrow column with their labels wrapped and half of every
		// cell empty.
		const deck = el('div', 'mj-live-deck');
		const colScene = el('div', 'mj-live-col mj-live-col-scene');
		const colLuma = el('div', 'mj-live-col mj-live-col-luma');
		// Filled while the fields are placed (the hidden mirror and flip
		// checkboxes land here first), and put under Tone once Tone is drawn.
		const colGeo = el('div', 'mj-live-geo');
		deck.appendChild(colScene);
		deck.appendChild(colLuma);
		form.appendChild(deck);

		// Under the deck: one card per section, holding what the deck has no
		// place for. Made on demand and remembered, because two things end up
		// here for two different reasons — the keys above that this leaf cannot
		// name, and the leftovers of a section it absorbed — and a section that
		// has both must not appear twice under two copies of its own name.
		//
		// A section the leaf did NOT absorb still has a leaf of its own, so its
		// card says so: the page it came from carries liftedNote() pointing here,
		// and this is the other half of that sentence. An absorbed section has no
		// page left to point at and gets no note.
		const restCards = new Map();
		function restCols(sec) {
			let cols = restCards.get(sec);
			if (cols) return cols;
			const card = el('div', 'card mj-live-rest');
			const body = el('div', 'card-body');
			const head = el('div', 'mj-live-head');
			const h = el('h3', 'mj-cap');
			h.textContent = label(sec);
			head.appendChild(h);
			head.appendChild(el('span', 'mj-live-rule'));
			if (!absorbed(sec)) {
				// Named once. The heading above already says which section this
				// is, so the note says only where the rest of it went — the other
				// half of the sentence liftedNote() prints over there.
				const note = el('span', 'mj-live-note');
				note.innerHTML = 'the rest is on <a href="?tab=' + esc(sec) +
					'">its own page</a>';
				head.appendChild(note);
			}
			body.appendChild(head);
			cols = el('div', 'mj-cols');
			cols.appendChild(el('div', 'mj-col'));
			cols.appendChild(el('div', 'mj-col'));
			state.cols.push(cols);
			body.appendChild(cols);
			card.appendChild(body);
			form.appendChild(card);
			restCards.set(sec, cols);
			return cols;
		}

		// A section with named groups draws its lifted rows under their
		// headings, in the order the groups are named, with every row no group
		// names ahead of the first heading -- after the last one it would read
		// as part of that group. Each section's rows are kept together and in
		// the order the sections first appear, which is the order their cards
		// are made in either way.
		const groupIdx = (f) => {
			const gs = sectionGroups(f.section);
			return gs ? gs.findIndex(g => g.keys.indexOf(f.key) >= 0) : -1;
		};
		// Within a group, the order the group names its keys in -- which is the
		// point of naming them: Exposure mode decides what everything under it
		// means, and schema order put Slow shutter above it.
		const keyIdx = (f) => {
			const gi = groupIdx(f);
			return gi < 0 ? -1 : sectionGroups(f.section)[gi].keys.indexOf(f.key);
		};
		const bySec = new Map();
		fields.forEach((f, i) => {
			if (!bySec.has(f.section)) bySec.set(f.section, []);
			bySec.get(f.section).push({ f, i });
		});
		const placed = [];
		bySec.forEach((list) => {
			list.sort((a, b) => (groupIdx(a.f) - groupIdx(b.f)) ||
				(keyIdx(a.f) - keyIdx(b.f)) || (a.i - b.i));
			list.forEach(x => placed.push(x.f));
		});
		const headed = new Set();
		// Groups whose rows act only while a sibling holds one value
		// (activeWhen in mj-tree.js), and what to set back when it does not.
		const idle = new Map();
		// One disclosure per section and fold name (`fold` in mj-tree.js).
		const folds = new Map();
		const foldFor = (box, sec, name) => {
			const k = sec + '/' + name;
			if (!folds.has(k)) folds.set(k, groupFold(box, sec, name));
			return folds.get(k);
		};

		for (const f of placed) {
			const geoField = (useGeo && (f === mirror || f === flip)) || pressed.includes(f);
			// The geometry checkboxes stay real fields — hidden — beside the pad
			// that replaces them, so Save and dirty tracking never learn any of
			// this happened.
			let box = isKnob(f) ? strip
				: geoField ? colGeo
				: restCols(f.section).firstElementChild;
			const gi = (isKnob(f) || geoField) ? -1 : groupIdx(f);
			const gDef = gi >= 0 ? sectionGroups(f.section)[gi] : null;
			if (gDef && gDef.fold) box = foldFor(box, f.section, gDef.fold);
			let groupH = null;
			if (gi >= 0 && !headed.has(f.section + '/' + gi)) {
				headed.add(f.section + '/' + gi);
				const g = sectionGroups(f.section)[gi];
				// An unlabelled group orders its rows and draws no heading.
				if (g.label) groupH = groupHead(box, g.label, g.note);
			}
			// `live` is the STRIP's presentation, not the live-write behaviour:
			// it swaps the detent slider in and drops the hint, the help, the
			// range and the x-requires warning, because a knob is four cells of
			// an instrument with no room for prose. Right in the strip; wrong
			// in the card under the deck, where it left the three gain rows
			// with no explanation at all while the selects beside them kept
			// theirs — a row missing its hint looks exactly like a row that
			// never had one, which is the failure this leaf exists to stop.
			//
			// Whether the field WRITES live is decided from the schema
			// (`pushes`, below the widget dispatch) and is untouched by this,
			// so a knob in the card still moves the picture as it is dragged.
			const field = renderField(box, f.dot, f.key, f.sub,
				getDotted(state.config, f.dot),
				{ live: isKnob(f) || geoField, hidden: geoField });
			if (!field) continue;
			// Carried on the group's first row, so whatever hides a whole
			// group's rows can take its heading too (see the dehaze row).
			if (groupH) field.groupHead = groupH;
			const gAct = gi >= 0 ? sectionGroups(f.section)[gi] : null;
			if (gAct && gAct.activeWhen) {
				const k = f.section + '/' + gi;
				if (!idle.has(k)) idle.set(k, { section: f.section, when: gAct.activeWhen, els: [] });
				if (groupH) idle.get(k).els.push(groupH);
				idle.get(k).els.push(field.p);
			}
			state.fields.push(field);
			state.initial[f.dot] = field.getValue();

		}

		// Picking Manual starts from the picture on screen. Manual holds only the
		// fields that are set, and an empty one keeps following the light --
		// so without this, switching to Manual and dialling the exposure changed
		// nothing visible (auto-exposure moved the gain to cancel it). Each
		// empty field manual holds is filled with what the camera is running
		// at that moment, as an ordinary edit: it previews, it is dirty, and
		// Save keeps it or Discard drops it. On the user's change only -- a
		// refresh or a leaf drawn in manual leaves the boxes as saved. The
		// sensor digital gain is not among them: manual pins it at 1x.
		//
		// Picking Automatic again empties the same three, for the reverse
		// reason. In manual they are the exposure; in automatic the very same
		// numbers are ceilings, so a manual setting taken in daylight -- often
		// the one this handler wrote -- went on capping the camera at 7 ms
		// and 1x after dark (#742). Also an ordinary edit, so Discard puts a
		// ceiling that was meant back. The sensor digital gain is left: it is
		// a ceiling in both modes, never a value.
		const modeF = state.fields.find(f => f.dot === 'isp.aeMode');
		if (modeF && EXP) {
			modeF.control.addEventListener('change', () => {
				if (modeF.getValue() === 'auto') {
					for (const dot of ['isp.exposure', 'isp.aGain', 'isp.ispGain']) {
						const f = state.fields.find(x => x.dot === dot);
						if (!f || String(f.getValue()) === '') continue;
						setLive(f, '');
					}
					return;
				}
				if (modeF.getValue() !== 'manual') return;
				const v = expSample && expSample.ok && expSample.m ? expSample.m.v : null;
				for (const dot of ['isp.exposure', 'isp.aGain', 'isp.ispGain']) {
					const f = state.fields.find(x => x.dot === dot);
					if (!f || !f.schema || String(f.getValue()) !== '') continue;
					const m = f.schema['x-metric'] || {};
					const now = EXP.reading(v, m.now, m.scale);
					if (now === null || !(now > 0)) continue;
					setLive(f, EXP.fmt(now, f.schema['x-unit'] || ''));
				}
			});
		}

		// Set back, not disabled: a value written while the camera is in the
		// other mode is in place the moment it comes back, and a disabled box
		// would say it cannot be. The heading's note says which mode they
		// act in; this makes the page agree with it. An unreadable mode leaves
		// the rows as they are rather than dimming them on a guess.
		idle.forEach(({ section, when, els }) => {
			const d = section + '.' + when.field;
			const paint = () => {
				const f = state.fields.find(x => x.dot === d);
				const v = f ? f.getValue() : getDotted(state.config, d);
				const off = v !== undefined && v !== null && v !== '' &&
					String(v) !== String(when.equals);
				els.forEach(e => e.classList.toggle('mj-idle', off));
			};
			state.repaint.push(paint);
			state.liveSync.push(paint);
			paint();
		});

		// Hold to compare shows the picture at stock while it is held. At stock
		// there is nothing to compare, and a press that changes nothing read as
		// a button that does nothing (#316) — so it is disabled there, and its
		// title says what it compares against either way. Re-asked on every
		// edit and after a refresh, the same way the pad re-reads its fields.
		if (cmpBtn) {
			const syncCompare = () => {
				const off = state.fields.some(f => isLive(f) &&
					String(liveValue(f)) !== String(liveStock(f)));
				cmpBtn.disabled = !off;
				cmpBtn.title = off
					? 'Hold to see the picture at stock; release to come back'
					: 'Nothing to compare: every knob is at stock';
				cmpBtn.setAttribute('aria-label', cmpBtn.title);
			};
			for (const f of state.fields) {
				if (!isLive(f)) continue;
				f.control.addEventListener('input', syncCompare);
				f.control.addEventListener('change', syncCompare);
			}
			state.liveSync.push(syncCompare);
			syncCompare();
		}

		// Last cell of the strip rather than a footer under it: a footer would
		// be another line between the picture and the row below, and this is a
		// control that belongs to the four beside it.
		if (hasTone) {
			const foot = el('div', 'mj-live-strip-foot');
			const rall = el('button', 'mj-live-linkbtn');
			rall.type = 'button';
			rall.innerHTML = ICON.reset + '<span>Stock</span>';
			rall.title = 'Reset all four to their factory defaults';
			rall.addEventListener('click', resetLiveAll);
			foot.appendChild(rall);
			strip.appendChild(foot);
		}

		// No leftovers pass. An absorbed section's remaining keys are the ones
		// the camera cannot apply live, and they are drawn on their home leaf
		// (mj-tree.js rule 3), never here: this leaf holds only what changes
		// the picture as it is touched (#583).

		const toneFields = state.fields.filter(f =>
			f.schema && f.schema['x-live'] && f.type === 'integer');
		if (hasTone && toneFields.length) {
			// "Tone", not "Scene": the group leads with who is driving, and
			// the presets are one of the two things that can be under that.
			renderScene(
				liveGroup(colScene, 'Tone', 'automatic or by hand'),
				toneFields);
		}
		colScene.appendChild(colGeo);

		if (preview) {
			// The group's note slot carries the running mean rather than a
			// caption — a number that changes is worth more there than a word
			// that does not.
			const lumaBody = liveGroup(colLuma, 'Luma', 'average —');
			const note = lumaBody.parentNode.querySelector('.mj-live-note');
			if (note) note.className = 'mj-live-note mj-luma-mean';
			renderLuma(lumaBody, preview);
			// The tone figures -- range used, lost in shadows and highlights,
			// light to spare -- are readings of this histogram, so they sit
			// under it, four across. renderScene built them and still drives
			// them; only their place changes.
			const figs = colScene.querySelector('.mj-tone-figs');
			if (figs) lumaBody.appendChild(figs);
		}

		const mf = useGeo && state.fields.find(f => f.dot === mirror.dot);
		const ff = useGeo && state.fields.find(f => f.dot === flip.dot);
		const pf = pressed.map(p => state.fields.find(f => f.dot === p.dot)).filter(Boolean);
		// A choice in degrees turns the picture, so it joins the pad under
		// Orientation; any other is a group of its own, under its title.
		const turns = pf.filter(f => f.schema['x-unit'] === '°');
		if ((mf && ff) || turns.length) {
			const geo = liveGroup(colGeo, 'Orientation', '');
			if (mf && ff) renderOrientation(geo, mf, ff);
			turns.forEach(f => renderPress(geo, f));
		}
		pf.filter(f => !turns.includes(f)).forEach(f =>
			renderPress(liveGroup(colGeo, f.schema.title || f.key, ''), f));

		// Every group above is conditional — on the schema, and on which player
		// scripts loaded — so an empty column is reachable rather than
		// hypothetical: without the player there is no Luma, and a build that
		// marks only one of mirror/flip x-live has no Orientation either. A cell
		// is a fixed width with a divider whether or not anything is in it, so
		// an empty one would squeeze its neighbours and add a blank section once
		// stacked. Drop whatever came out empty instead of enumerating the
		// combinations. colGeo is judged on what is VISIBLE in it: with the pad
		// mounted it holds the two hidden checkboxes as well, and without the
		// pad it may hold nothing but them — a block that renders as a rule and
		// a gap under Tone with nothing in it.
		if (!colGeo.querySelector('.mj-live-grp, .mj-live-row:not([hidden])')) {
			// The hidden fields go with it. They are detached, not destroyed:
			// state.fields still holds them, and getValue()/Save read the
			// control, which does not care whether it is in the document.
			colGeo.remove();
		}
		[colScene, colLuma].forEach(c => { if (!c.childElementCount) c.remove(); });
		if (!deck.childElementCount) deck.remove();
		if (hasTone && !strip.querySelector('.mj-live-row')) strip.remove();

		// Automatic tuning: a lifted switch with no instrument of its own, so
		// the loop above drew it as an ordinary row in the image card under the
		// deck. The Tone mode row replaces it below.
		// Last, because the switch it answers for is drawn by the loop above
		// and there is no row to hang a status line under until there is.
		// Absent on a build that does not carry the key at all, which is
		// every vendor but this one — a line about a feature the camera does
		// not have is worse than no line.
		const tuning = state.fields.find(f => f.dot === 'image.tuning');
		if (tuning && tuning.control) {
			// The mode row is this switch now, so the switch itself goes --
			// hidden rather than removed, exactly as the Orientation pad
			// treats the mirror and flip checkboxes it replaces, so Save and
			// dirty tracking never learn anything happened. Two controls for
			// one setting, in two places, is the thing this avoids.
			const rowEl = tuning.control.closest('.mj-row');
			if (rowEl && toneModeRow) {
				rowEl.hidden = true;
				// The card it sat in may now hold nothing at all: on this
				// build image.tuning is the whole of what the Live leaf
				// absorbed from the image section. A card that is a heading
				// and 3rem of nothing is worse than no card.
				const card = rowEl.closest('.mj-live-rest');
				if (card && !card.querySelector('.mj-row:not([hidden])')) {
					// Detached, not destroyed: state.fields still holds the
					// field and Save reads the control, which does not care
					// whether it is in the document.
					card.hidden = true;
				}
			} else if (rowEl) {
				renderAutoStatus(rowEl.parentNode);
			}
			// isp.dehaze is the tuner's third actuator, and it is not drawn in
			// the tone card: it is an isp.* block and renders with the rest of
			// that section, in a card further down. The mode still owns it.
			// An editable haze slider under Automatic is a control for
			// something a controller is driving -- the whole fault this
			// section exists to remove, one card away from where it was
			// fixed. Manual's, so it goes when Manual does.
			//
			// Here rather than beside the strip because the rest-cards are
			// built above this line and not before it.
			// Its heading goes with it: the row is the whole of its group, and
			// a heading left standing over a hidden row introduces nothing.
			const hazeField = state.fields.find(f => f.key === 'dehaze' && f.p);
			if (hazeField) toneManual.push(hazeField.p);
			if (hazeField && hazeField.groupHead) toneManual.push(hazeField.groupHead);

			const relock = () => applyToneMode(toneAutoOn());
			tuning.control.addEventListener('change', relock);
			// Also on a refresh or a discard, which put the switch back
			// without anybody pressing a chip.
			state.liveSync.push(relock);
			relock();
		}
	}

	// ── The Motion detection leaf ─────────────────────────────────────────
	//
	// One page where there were two. Motion detection carried the four settings
	// and a separate "Visual editor" leaf carried the regions — drawn on a STILL
	// /image.jpg inside an iframe (www/m/img.html), which blocked on its own
	// synchronous fetch of a config the parent already had, never refreshed, and
	// showed nothing at all on a camera with the JPEG channel off. The regions
	// are the shape of what the settings beside them do, so splitting them
	// across two rail entries asked people to hold one in their head while
	// looking at the other.
	//
	// It is laid out as the Picture leaf is, because it is the same
	// kind of page: a picture you change things against. Head, then the picture,
	// then the strip for the one knob worth dragging while you watch, then the
	// deck. And it keeps that leaf's rule about what may sit on the glass —
	// RUNTIME on the picture, CONFIGURATION in the form. All four motionDetect
	// fields go through Save, so none of them is a lit toggle on the bar; the
	// only thing added there is Draw regions, which is a tool rather than a
	// setting, exactly as Zoom to an area is on the Live View page.
	// What the live-detection overlay says underneath the picture. Four
	// states, and they are deliberately not three: a camera with nothing to
	// report and a camera that has stopped reporting look identical on screen
	// and mean opposite things, so they get different words.
	function paintLiveNote(el, n) {
		if (!el || !n) return;
		if (n.state === 'waiting') { el.textContent = ''; return; }
		if (n.state === 'stale') {
			el.textContent = 'detector quiet for ' +
				Math.round(n.age / 1000) + 's';
			return;
		}
		if (n.state === 'quiet') { el.textContent = 'nothing moving'; return; }
		const more = n.total > n.n ? ' of ' + n.total : '';
		el.textContent = n.n + more + (n.n === 1 ? ' detection' : ' detections');
	}

	// The pins leaf. Everything on it comes from /api/v1/pinmux and goes back
	// the same way — there is no config row to save with the rest of the page,
	// because a pin change is applied to the hardware and held open for thirty
	// seconds before it is kept, which no settings form can express.
	function renderPins(form) {
		const head = el('div', 'mj-live-head');
		head.innerHTML = '<h3 class="mj-cap">' + esc(label('pins')) + '</h3>' +
			'<span class="mj-live-rule"></span>';
		form.appendChild(head);

		if (!window.MajesticPins) {
			// A dead end otherwise: this leaf draws no form, so there is no
			// fallback control to fall back TO. Say what is still reachable.
			const p = el('p', 'mj-pins-empty');
			p.textContent = 'The pin map did not load, so there is nothing to ' +
				'draw. Reload the page; what each pin is set to is still ' +
				'readable at /api/v1/pinmux.';
			form.appendChild(p);
			return;
		}
		// Torn down with the section, like the preview and the region overlay:
		// the module holds a heartbeat to the camera, and a heartbeat nobody is
		// watching is the exact thing the back-out window exists to end.
		state.pins = window.MajesticPins.mount(form, {});
	}

	function renderMotion(form) {
		const fields = sectionFields('motionDetect');

		const head = el('div', 'mj-live-head');
		head.innerHTML = '<h3 class="mj-cap">' + esc(label('motionDetect')) + '</h3>' +
			'<span class="mj-live-rule"></span>';
		const note = el('span', 'mj-live-note');
		head.appendChild(note);
		form.appendChild(head);

		// The frame size arrives a beat after the picture does (it comes from
		// the player's codec event), and every rectangle's geometry depends on
		// it — so the overlay has to be repainted when it lands rather than
		// drawn once at mount. Assigned below; a no-op until then.
		let repaint = () => {};
		const preview = window.MajesticPreview &&
			window.MajesticPreview.mount(form, {
				config: () => state.config,
				// Its own remembered channel. Regions are judged against the
				// whole field of view, and the sub stream is the cheaper way to
				// look at it — but this is not the Live leaf's question and does
				// not share its answer.
				where: 'motion',
				onFrame: () => repaint(),
			});
		state.preview = preview;

		const sens = fields.find(f => f.key === 'sensitivity' &&
			f.sub.type === 'integer' && isNum(f.sub.maximum));
		const strip = el('div', 'mj-live-strip');
		if (sens) form.appendChild(strip);

		const deck = el('div', 'mj-live-deck');
		const colRegions = el('div', 'mj-live-col');
		const colDetect = el('div', 'mj-live-col mj-live-col-b');
		deck.appendChild(colRegions);
		deck.appendChild(colDetect);
		form.appendChild(deck);

		// Seeded with the count it will carry rather than with '': liveGroup only
		// builds the note span when there is something to put in it, so an empty
		// string here leaves paint() with nowhere to write and the count silently
		// never appears.
		const regionBody = liveGroup(colRegions, 'Regions', 'none');
		const regionNote = colRegions.querySelector('.mj-live-grp-head .mj-live-note');
		const detectBody = liveGroup(colDetect, 'Detection', '');

		// The regions field renders HIDDEN rather than not at all — the same
		// pattern the nightMode pin map uses. It stays a real field, so dirty
		// tracking, Save and the per-row reset keep working on it without
		// knowing an editor exists, and a camera where the editor cannot mount
		// (no player scripts, no readable frame size) gets its plain list of
		// coordinate boxes back instead of losing the setting.
		let roiField = null;
		for (const f of fields) {
			const isRoi = f.dot === ROI_DOT;
			const box = f === sens ? strip : (isRoi ? regionBody : detectBody);
			const opt = isRoi ? { hidden: true } : (f === sens ? { live: true } : undefined);
			const field = renderField(box, f.dot, f.key, f.sub,
				getDotted(state.config, f.dot), opt);
			if (!field) continue;
			state.fields.push(field);
			state.initial[f.dot] = field.getValue();
			if (isRoi) roiField = field;
		}

		// The strip's last cell, as on the Live leaf: a control that belongs to
		// the knob beside it rather than a footer under it.
		if (sens) {
			const foot = el('div', 'mj-live-strip-foot');
			const rall = el('button', 'mj-live-linkbtn');
			rall.type = 'button';
			rall.innerHTML = ICON.reset + '<span>Stock</span>';
			rall.title = 'Reset sensitivity to its factory default';
			rall.addEventListener('click', () => {
				const f = state.fields.find(x => x.dot === 'motionDetect.sensitivity');
				if (f && isNum(sens.sub.default)) { f.setValue(sens.sub.default); updateDirty(); }
			});
			foot.appendChild(rall);
			strip.appendChild(foot);
			if (!strip.querySelector('.mj-live-row')) strip.remove();
		}

		// The camera's own detections, live, over the same picture the regions
		// are drawn on. Mounted BEFORE the region editor so its layer sits
		// underneath: the editor hit-tests its gestures by DOM order, and a
		// layer above it that swallowed a press would stop new regions being
		// drawn (the detection layer is pointer-transparent, but the z-order
		// is the contract, not the CSS).
		if (preview && window.MajesticAnalytics && window.MajesticRegion) {
			const live = window.MajesticAnalytics.mount(preview, {
				// How a main-stream detection lands on the stream being shown,
				// from the same report the region outlines use. Undefined
				// until the camera has answered, which means "do not draw
				// yet" rather than "no mapping": an outline placed by a guess
				// moves once the answer arrives, and a box that jumps reads
				// as the camera being wrong about where the movement was.
				view: () => camRects.ok && !camRects.known
					? undefined
					: window.MajesticRegion.view(
						camRects.group, camRects.views, 0, preview.stream()),
				onNote: (n) => paintLiveNote(note, n),
			});
			if (live) state.liveCleanup.push(() => live.destroy());
		}

		if (roiField && preview && window.MajesticRegion) {
			repaint = mountRegions(preview, roiField, regionBody, regionNote).repaint;
			// Regions are in the main stream's pixels and the picture may be
			// the sub stream; how one lands on the other is the camera's to
			// say, and it says so in the same report the Overlay leaf polls.
			// Asked once here — a crop cannot change under a running
			// pipeline — and the outlines are redrawn when it answers.
			refreshOsdRects().then(() => repaint());
			// The field's own reset, MOVED into the group head rather than made
			// again — the same relocation dockRuntime does with the runtime
			// toggles, and for the same reason: one control, with its real
			// handler and its real disabled-when-there-is-no-default state.
			//
			// Hiding the row hid this with it, and nothing else on the page can
			// do what it does. "Clear all" stages an empty list for the next
			// Save; this asks the camera to put the key back to unconfigured,
			// which is a different state and the only way to recover a recorded
			// default that is not empty.
			const rst = roiField.p.querySelector('.mj-reset');
			const gh = colRegions.querySelector('.mj-live-grp-head');
			if (rst && gh) gh.appendChild(rst);
		} else if (roiField) {
			// Nothing to draw on, or nothing to judge the drawing with: say
			// which, rather than leaving the coordinate boxes to be explained by
			// nothing — or explained by the wrong half, which is what naming the
			// preview would do on a camera whose preview came up fine.
			roiField.p.hidden = false;
			const p = el('p', 'mj-live-hint');
			p.textContent = (preview ? 'The region editor could not be loaded'
				: 'The preview could not be loaded') +
				', so regions can only be given as coordinates here.';
			regionBody.appendChild(p);
		}

		// What the page is doing right now, in the head's own note slot. A
		// camera with detection off keeps every region and the sensitivity it
		// was given — and uses none of them, which is worth a sentence where
		// somebody is about to spend time drawing.
		const enabled = state.fields.find(f => f.dot === 'motionDetect.enabled');
		const paintNote = () => {
			const off = enabled && enabled.getValue() === 'false';
			note.textContent = off
				? 'Detection is off — regions and sensitivity are saved, not used.'
				: '';
			note.classList.toggle('mj-md-warn', !!off);
		};
		if (enabled) {
			enabled.control.addEventListener('change', paintNote);
			state.liveSync.push(paintNote);
		}
		paintNote();
	}

	// The geometry of a picture on the preview's stage, for an editor that
	// draws main-stream coordinates on it: the region editor below, and the
	// counting lines. One copy, so two editors on one picture cannot disagree
	// about where it is.
	//
	// Regions are stored in the MAIN stream's pixels, which is what
	// majestic.yaml holds. The picture on screen may be the sub stream -- a
	// different resolution of the same field of view -- so the mapping goes
	// through the camera's own report of how the streams sit on the sensor
	// (camRects, from /api/v1/osd) where it has given one.
	function stageGeom(preview) {
		const RGN = window.MajesticRegion;
		function base() {
			// The camera's own word for the main stream's size, where it has
			// given one. It is not always video0.size: a crop on the main
			// stream makes the stream the crop's size, and the rectangles
			// are written in THAT.
			const m = camView();
			if (m) return m.b;
			const cfg = parseWH(getDotted(state.config, 'video0.size'));
			if (cfg) return cfg;
			const f = preview.frame();
			return (f && preview.stream() === 0) ? { w: f.w, h: f.h } : null;
		}

		// How a main-stream rectangle lands on the stream being shown, as
		// the camera draws it. The two are not the same picture when either
		// stream is cropped: the camera maps through the sensor's frame, and
		// drawn as a plain ratio of the main stream the outline sat on the
		// wrong part of the sub stream, beside the camera's block on the
		// right part (#340). Null until the camera has said, and then the
		// ratio is right exactly when neither stream is cropped.
		function camView() {
			return RGN.view(camRects.group, camRects.views, 0, preview.stream());
		}

		// EVERY conversion between a rectangle and pixels on screen goes
		// through here, in both directions, so that the outline, the press
		// that picks it up, the drag that moves it and the band that draws a
		// new one cannot disagree about where the picture is. `b` is the
		// main frame, the space rectangles are written in; `f` the frame the
		// picture on screen shows; k and o the map between them.
		function geom() {
			const p = pic(), b = base();
			if (!p || !b) return null;
			// NOT BEFORE THE CAMERA HAS ANSWERED. Until it has, whether the
			// ratio is right is unknown, and an outline drawn by it on a
			// cropped camera sits on the wrong part of the picture until the
			// answer arrives and moves it. A camera with no such endpoint at
			// all is a different state, and one the ratio is the only answer
			// for; so is one that answered without saying, which is a backend
			// that draws every stream by the ratio itself.
			if (camRects.ok && !camRects.known) return null;
			const m = camView();
			const f = m ? m.f : b;
			const k = m ? m.k : { x: 1, y: 1 };
			const o = m ? m.o : { x: 0, y: 0 };
			return {
				p: p, b: b,
				sx: (x) => p.x + (k.x * x + o.x) / f.w * p.w,
				sy: (y) => p.y + (k.y * y + o.y) / f.h * p.h,
				mx: (s) => ((s - p.x) / p.w * f.w - o.x) / k.x,
				my: (s) => ((s - p.y) / p.h * f.h - o.y) / k.y,
				dx: (d) => d / p.w * f.w / k.x,
				dy: (d) => d / p.h * f.h / k.y,
			};
		}

		// Where the picture actually is inside the stage. object-fit: contain
		// letterboxes anything that is not the stage's 16/9, and a rectangle
		// drawn against the stage rather than against the picture would sit off
		// the scene by the size of the letterbox.
		function pic() {
			const f = preview.frame();
			const w = preview.stage.clientWidth, h = preview.stage.clientHeight;
			if (!f || !f.w || !f.h || !w || !h) return null;
			const s = Math.min(w / f.w, h / f.h);
			return { x: (w - f.w * s) / 2, y: (h - f.h * s) / 2, w: f.w * s, h: f.h * s };
		}
		return { base: base, camView: camView, geom: geom, pic: pic };
	}

	// The region editor: rectangles on the picture, the list beside it, and one
	// mode that turns a drag into a new region.
	//
	// Returns its repaint function, which renderMotion hands to the stage's
	// onFrame — the geometry below cannot be computed until a frame has said how
	// big it is.
	// `words` is the whole of what differs between the two callers. Motion
	// regions say where to watch; privacy masks are burned into the stream. Same
	// control, different sentence beside it — sharing the sentence would be the
	// one thing that must not be shared.
	//
	// `words.gated` says the caller decides when a drag draws (the Overlay leaf
	// has two things you can place on one picture, so it owns that choice); the
	// Motion leaf leaves it ungated and the picture is drawable throughout.
	function mountRegions(preview, field, listBox, noteEl, words) {
		words = words || {};
		const W = {
			one: words.one || '1 region',
			many: words.many || ' regions',
			draw: words.draw || 'Draw regions',
			drawHint: words.drawHint || 'Drag a rectangle on the picture',
			empty: words.empty ||
				'No regions — the whole picture is watched. Drag one on the picture to watch part of it instead.',
			clearAsk: words.clearAsk ||
				'Remove every region? The whole picture will be watched.',
			clearLabel: words.clearLabel || 'Clear all',
			base: words.base ||
				'Regions are stored in the main stream’s pixels, and this camera has ' +
				'no main resolution set. Switch the picture to Main to draw them.',
			// The singular noun the row verdicts build their sentences from,
			// and the two things a rectangle the camera cannot use is failing
			// to do. Kept as words rather than as a boolean, because "watches"
			// and "hides" are not the same promise and the whole reason these
			// two callers share a control is that only the sentences differ.
			thing: words.thing || 'region',
			deadSome: words.deadSome ||
				'A region with no area, or one outside the picture, is saved but never watched.',
			deadAll: words.deadAll ||
				'None of these regions watches anything, so nothing will be detected: ' +
				'detection is limited to the regions listed and does not fall back to ' +
				'the whole picture.',
			space: words.space || 'Coordinates are main-stream pixels',
			max: words.max || 0,
		};
		// Ungated callers are always live; a gated one starts off and is turned
		// on by the caller's own mode control.
		let active = !words.gated;
		const ctl = field.control;

		// ── coordinates ───────────────────────────────────────────────────
		//
		// Regions are stored in the MAIN stream's pixels, which is what
		// majestic.yaml holds and what the old editor computed against
		// video0.size. The picture on screen may be the sub stream — a different
		// resolution of the same field of view — so the mapping goes through
		// fractions of the frame rather than through either size directly.
		//
		// video0.size can also be unset, meaning "sensor native", which the
		// config does not spell out. Then the only honest base is the frame
		// itself, and only while the frame IS the main stream; on the sub
		// stream there is nothing to scale by and the editor says so instead of
		// drawing rectangles in the wrong places.
		// Where everything on the picture is, shared with the line editor so
		// the two cannot disagree about it (stageGeom, above).
		const SG = stageGeom(preview);
		const base = SG.base, camView = SG.camView, geom = SG.geom, pic = SG.pic;

		// The geometry verdicts live in mj-region.js, away from the DOM, because
		// every branch of them renders a confident-looking chip and only a
		// camera at a particular resolution reaches most of them. What is left
		// here is where the answers are put on screen.
		const RGN = window.MajesticRegion;
		const parse = RGN.parse;
		// The verdict's class in the module's own vocabulary, dressed here:
		// the module has no idea what this page's stylesheet calls things.
		const CLS = { bad: 'mj-md-bad', ok: 'mj-md-pct' };
		// The underlying inputs, empties INCLUDED — _rows() drops those, and an
		// empty row is exactly the one somebody is about to type coordinates
		// into. Read from the DOM rather than kept alongside it: the field's
		// rows are the model, and a second copy is a thing to keep in step.
		const inputs = () => Array.prototype.slice.call(
			ctl.querySelectorAll('.mj-array-row input'));
		const list = () => inputs().map(i => i.value.trim());

		// Declared below list() rather than beside the other geometry helpers:
		// it reads one, and a const read from above its own declaration is the
		// temporal dead zone this file has already been bitten by once.
		const tally = () => RGN.tally(list(), base(), W.thing);

		// ── the layers ────────────────────────────────────────────────────
		//
		// Order matters and is the whole of the hit-testing rule: the catcher is
		// BENEATH the regions, so a press on empty picture draws a new one and a
		// press on a region edits that region. Nothing has to ask "did I hit
		// something" — the DOM already answered.
		const catcher = el('div', 'mj-md-catch');
		preview.overlay.appendChild(catcher);

		const layer = el('div', 'mj-md-layer');
		preview.overlay.appendChild(layer);

		// The overlay is pointer-transparent by design, so the picture keeps its
		// own gestures; this is the child that takes the pointer back.
		//
		// It is ALWAYS live, not only while the button is armed, and that is the
		// other half of mirroring zoom-to-area. On the Live View page a drag
		// draws whenever the picture is not pannable — `armed ||
		// stage.classList.contains('mj-drawable')` — and it is the Area button
		// that exists for the case where a bare drag would pan instead. This
		// stage never pans: nothing here zooms it, so a drag on it has nothing
		// else it could mean, which is exactly the drawable state. Requiring the
		// button first was a control standing in front of a gesture that had
		// nothing to compete with.
		// The rubber band, mirroring the Live View page's #mj-marquee exactly:
		// ONE element, hidden between drags, whose 9999px shadow spread dims
		// everything outside the rectangle rather than four elements fenced
		// around it. The stage's overflow trims the spread, and the bar sits
		// above the overlay so the controls stay lit while the picture dims.
		const band = el('div', 'mj-md-band');
		band.hidden = true;
		preview.overlay.appendChild(band);

		// A gated caller drives the picture from its own control, so this one
		// would be a second switch for the same thing.
		const btn = el('button', 'mj-hud-btn mj-glass mj-md-draw');
		btn.type = 'button';
		btn.innerHTML = ICON.draw + '<span>' + esc(W.draw) + '</span>';
		btn.title = W.draw;
		if (!words.gated) preview.barInsert(btn);

		let armed = false;
		// Which region is selected, by index, or -1. A drawn region is worth
		// nothing if it cannot be adjusted afterwards, and the only thing that
		// can carry handles and a delete button is the one you have picked.
		let sel = -1;
		const hot = {}; // region index -> until when it is lit (flash())
		// The gesture in flight: drawing a new region, moving one, or resizing
		// one by an edge. All three are a pointer down, some movement and a
		// release, so they share the machinery and differ only in what they do
		// with the delta.
		let gesture = null;
		// Per-row handles from the last paint(), so a move can write the numbers
		// into the row as they change rather than after the fact.
		let rowRefs = [];

		// The eight grips, as [name, x-anchor, y-anchor] where the anchors say
		// which edges that grip moves. Corners move two, edges move one.
		const GRIPS = [
			['nw', 'x', 'y'], ['n', '', 'y'], ['ne', 'r', 'y'],
			['w', 'x', ''], ['e', 'r', ''],
			['sw', 'x', 'b'], ['s', '', 'b'], ['se', 'r', 'b'],
		];
		// Never smaller than this in the stream's own pixels. A region that has
		// been dragged to nothing is not a region, and it would be invisible on
		// the picture and so impossible to grab back.
		const MIN_PX = 16;

		// ── painting ──────────────────────────────────────────────────────
		//
		// Declared before paint() rather than after it: paint is hoisted and the
		// boxes are not, so a call added above them later would fail on a name
		// that reads as though it is in scope.
		const view = el('div', 'mj-md-list');
		const warn = el('p', 'mj-live-hint mj-md-warn');
		warn.hidden = true;
		// What an unusable rectangle costs, under the list rather than in the
		// row: the row says WHICH one, this says what happens because of it,
		// and the sentence changes when every one of them is unusable — that is
		// the case the reporter of #330 was in, and it is the only one where a
		// mistyped region turns the whole feature off.
		const dead = el('p', 'mj-live-hint mj-md-warn');
		dead.hidden = true;
		// The coordinate space, stated once. The editor knew it all along and
		// never said it, so the numbers in these boxes were the only ones on
		// the page with no scale printed anywhere near them.
		const space = el('p', 'mj-live-hint mj-md-space');
		space.hidden = true;
		listBox.appendChild(view);
		listBox.appendChild(warn);
		listBox.appendChild(dead);
		listBox.appendChild(space);

		// The head's count and the two lines under the list. Called from paint()
		// and from every keystroke in a coordinate box: the count used to be
		// written only by the full paint, so it lagged one row behind the list
		// beside it — three rows on screen under a head that said "2 regions".
		function paintTally() {
			const t = tally(), b = base();
			if (noteEl) {
				noteEl.textContent = !t.n ? 'none'
					: (t.n === 1 ? W.one : t.n + W.many) +
						(t.bad ? ' · ' + t.bad + ' unusable' : '');
				noteEl.classList.toggle('mj-md-warn', t.bad > 0);
			}
			dead.textContent = !t.bad ? ''
				: (t.bad === t.n ? W.deadAll : W.deadSome);
			dead.hidden = !t.bad;
			space.textContent = b ? W.space + ' — ' + b.w + ' × ' + b.h + '.' : '';
			space.hidden = !b || !t.n;
		}

		// The rectangles alone. Split out because typing in a coordinate box has
		// to move its rectangle without rebuilding the box being typed into.
		function paintBoxes() {
			const g = geom();
			layer.innerHTML = '';
			if (!g) return;
			list().forEach((raw, i) => {
				const r = parse(raw);
				if (!r) return;
				const box = el('div', 'mj-md-rgn' + (i === sel ? ' mj-md-sel' : ''));
				if (hot[i] > Date.now()) box.classList.add('mj-md-hot');
				box.dataset.i = String(i);
				const l = g.sx(r.x), t = g.sy(r.y);
				box.style.left = l + 'px';
				box.style.top = t + 'px';
				box.style.width = (g.sx(r.x + r.w) - l) + 'px';
				box.style.height = (g.sy(r.y + r.h) - t) + 'px';
				const n = el('span', 'mj-md-rgn-n');
				n.textContent = String(i + 1);
				box.appendChild(n);
				// Grips and the delete button only on the selected one. Eight
				// grips on every region at once is a picture of controls rather
				// than a picture of what the camera is watching.
				if (i === sel) {
					GRIPS.forEach(([name]) => {
						const g = el('span', 'mj-md-h mj-md-h-' + name);
						g.dataset.grip = name;
						box.appendChild(g);
					});
					const x = el('button', 'mj-md-x');
					x.type = 'button';
					x.dataset.del = String(i);
					x.innerHTML = '&times;';
					x.title = 'Remove region ' + (i + 1);
					x.setAttribute('aria-label', 'Remove region ' + (i + 1));
					box.appendChild(x);
				}
				layer.appendChild(box);
			});
		}

		function paint() {
			const p = pic(), b = base();
			paintBoxes();
			const rows = list();

			// A selection that outlived its row would put handles on somebody
			// else's rectangle: deleting region 2 of 3 renumbers the third.
			if (sel >= rows.length) sel = -1;
			paintTally();

			// The list beside the picture is a VIEW of the field, rebuilt from
			// it, never a second copy kept in step by hand: the hidden field is
			// the only model, and every edit below goes back through it.
			view.innerHTML = '';
			// The old rows are about to be detached; anything still holding one
			// would be writing a dragged coordinate into a node nobody can see.
			rowRefs = [];
			if (!rows.length) {
				const empty = el('p', 'mj-live-hint mj-md-empty');
				// Says the gesture, because the gesture is the only thing there
				// is to find: with nothing drawn there is no rectangle on the
				// picture to suggest that rectangles are what this page is for.
				empty.textContent = W.empty;
				view.appendChild(empty);
			}

			rows.forEach((raw, i) => {
				const r = parse(raw);

				const row = el('div', 'mj-md-row');
				const chip = el('span', 'mj-md-chip');
				chip.textContent = String(i + 1);
				// An input, not a label. Typing coordinates is how this setting
				// has always been editable, and hiding the field that used to
				// carry them would have quietly taken that away — an installer
				// working from a spec has numbers, not a mouse.
				const co = el('input', 'mj-md-co');
				co.type = 'text';
				co.value = raw;
				co.placeholder = 'XxYxWxH';
				co.setAttribute('aria-label', 'Region ' + (i + 1) + ' coordinates');
				co.addEventListener('input', () => {
					const src = inputs()[i];
					if (src) src.value = co.value;
					updateDirty();
					// Only the rectangles and this row's own verdict. Repainting
					// the whole list would rebuild the input being typed into
					// and take the caret with it — but repainting NOTHING but
					// the rectangles left the verdict behind, so a corrected
					// value still read "not XxYxWxH" and a resized one still
					// showed the share of the frame it used to have. Both are
					// the row saying something about text that is no longer in
					// it. The head's count and the lines under the list are
					// derived from the same verdicts, so they move with the
					// keystroke too — everything except the list itself, which
					// is what holds the caret.
					says(parse(co.value));
					paintTally();
					paintBoxes();
				});
				const del = el('button', 'mj-md-del');
				del.type = 'button';
				del.innerHTML = '&times;';
				del.title = 'Remove region ' + (i + 1);
				del.setAttribute('aria-label', 'Remove region ' + (i + 1));
				del.addEventListener('click', () => removeAt(i));
				row.appendChild(chip);
				row.appendChild(co);

				// What this row makes of its own text. A region whose numbers do
				// not parse is the one thing the old editor could not show at
				// all — it drew what it understood and left the rest to be a
				// silently missing rectangle — so it is said here, beside the
				// box you would fix it in. Built once and rewritten in place,
				// because it has to keep up with typing.
				const vd = el('span', 'mj-md-pct');
				vd.title = 'share of the frame';
				row.appendChild(vd);
				const says = (rr) => {
					const v = RGN.verdict(rr, b, W.thing);
					vd.className = CLS[v.cls];
					vd.textContent = v.text;
					if (v.title) vd.title = v.title;
					else vd.removeAttribute('title');
				};
				says(r);
				row.appendChild(del);
				view.appendChild(row);

				// The pairing is the point of the merge: the row and the
				// rectangle are the same region, so hovering either says so.
				// By index rather than by a captured node — paintBoxes() rebuilds
				// them on every keystroke, and a held reference would be stale
				// by the second character.
				const lit = (on) => {
					const box = layer.querySelector('[data-i="' + i + '"]');
					if (box) box.classList.toggle('mj-md-on', on);
				};
				row.addEventListener('mouseenter', () => lit(true));
				row.addEventListener('mouseleave', () => lit(false));
				// The pairing goes both ways: picking a row picks its rectangle,
				// so the handles appear on the one you are reading the numbers
				// of. Not from the coordinate box — clicking into that is how
				// you edit the text, and it must not also move the picture.
				row.addEventListener('click', (ev) => {
					if (ev.target.closest('input, button')) return;
					select(i);
				});
				rowRefs[i] = { co: co, says: says };
			});

			// A rectangle needs two things to be placed: the size of the frame on
			// screen, and the size the coordinates are written in. Neither is
			// known at mount — the frame size arrives from the player's codec
			// event, which on WebRTC is the 1s getStats poll, well after the
			// video element reports it can play.
			//
			// So the tool is DISABLED until they are, rather than left pressable
			// over a picture that cannot yet take a drag. That second is easy to
			// be inside: press Draw the moment the picture appears, drag, and
			// the old shape of this code silently did nothing and said nothing —
			// the exact failure the rest of this page is written to avoid. Only
			// the base problem is worth a printed line; waiting for a frame
			// resolves itself and would be a warning that flashes.
			const noBase = !!p && !b;
			warn.textContent = noBase ? W.base : '';
			warn.hidden = !noBase;
			// geom() is also null while the camera has not yet said how this
			// picture maps, which is the same state as no picture: nothing
			// can be placed on it yet, and the button says so the same way.
			const usable = !!p && !noBase && active && !!geom();
			btn.disabled = !usable;
			btn.title = noBase ? W.base
				: (!usable ? 'Waiting for the picture' : W.drawHint);
			// The crosshair is the disclosure that a bare drag does something,
			// so it tracks whether a drag CAN do something rather than whether
			// the button has been pressed. On the stage as well as the media, so
			// it reads the same over the letterbox.
			preview.stage.classList.toggle('mj-md-armed', usable);
			catcher.hidden = !usable;
			// The rectangles are pointer-events: auto so that what a press lands
			// on decides the gesture. That has to stop when this editor is not
			// the one in charge, or a mask keeps swallowing presses meant for
			// the overlay underneath it — which until now was prevented only by
			// the ORDER the two were mounted in, an arrangement nothing stated
			// and anything could have reordered.
			layer.style.pointerEvents = active ? '' : 'none';
			// Nothing left to draw on, so the button cannot stay lit: it would
			// promise a drag that now does nothing.
			if (!usable && armed) setArmed(false);
		}

		// Clear-all, beside the field's own "+ Add region" — the two ways of
		// editing the list that are not the picture.
		const foot = el('div', 'mj-md-foot');
		const byNum = el('button', 'mj-live-linkbtn');
		byNum.type = 'button';
		byNum.innerHTML = ICON.plus + '<span>Add by coordinates</span>';
		byNum.title = 'Add an empty region to type numbers into';
		byNum.addEventListener('click', () => {
			ctl._add('');
			const boxes = view.querySelectorAll('.mj-md-co');
			const last = boxes[boxes.length - 1];
			if (last) last.focus();
		});
		foot.appendChild(byNum);
		const clear = el('button', 'mj-live-linkbtn');
		clear.type = 'button';
		clear.innerHTML = ICON.trash + '<span>' + esc(W.clearLabel) + '</span>';
		clear.addEventListener('click', () => {
			if (!list().length) return;
			if (!confirm(W.clearAsk)) return;
			field.setValue('');
			updateDirty();
			pushLive();
		});
		foot.appendChild(clear);
		listBox.appendChild(foot);

		// Whatever moves the list — typing in a box, the field's own Add, a
		// per-row reset, refresh() after a save — repaints both halves.
		ctl._sync = paint;

		// ── the mode ──────────────────────────────────────────────────────
		// `armed` is now only the button's own lit state. The drag does not need
		// it — see the catcher above — so this is a highlight and a shortcut for
		// somebody who came looking for a control, not a gate.
		function setArmed(on) {
			armed = !!on;
			// Deliberately does NOT clear `gesture`: dropping one without
			// putting back what it had already written is exactly the bug
			// cancelGesture() exists for. The gesture's own lifecycle owns it.
			band.hidden = true;
			btn.classList.toggle('mj-hud-on', armed);
			btn.setAttribute('aria-pressed', armed ? 'true' : 'false');
			paint();
		}
		btn.addEventListener('click', () => setArmed(!armed));

		// Document-level, because the pointer is wherever the last click left
		// it — and taken off again in the teardown below, or Escape keeps being
		// swallowed from another section entirely.
		const onKey = (e) => {
			// Not while another editor owns the picture. This listener is on
			// `document` and used to fire whenever there was a selection at all,
			// so with two editors on one picture both claimed Escape and Delete
			// and the one that answered was whichever mounted last. `active` is
			// the same flag the drag surface is gated on, so the keyboard now
			// follows the pointer rather than racing it.
			if (!active) return;
			// Never while somebody is typing. Backspace in a coordinate box is
			// how you correct a number, and taking the region away instead would
			// be the worst possible reading of it.
			const t = e.target;
			const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' ||
				t.isContentEditable);
			if (e.key === 'Escape') {
				// Everything transient, in one press. Ordering these — selection
				// first, then the tool — meant a lit button survived an Escape
				// that had a selection to clear, so the key looked like it had
				// done nothing. There is no reading of Escape under which some
				// of the temporary state should stay.
				if (sel < 0 && !armed && !gesture) return;
				e.preventDefault();
				// The drag first, and restoring rather than dropping it: by now
				// it has already written a half-finished rectangle into the row.
				cancelGesture();
				select(-1);
				setArmed(false);
				return;
			}
			if ((e.key === 'Delete' || e.key === 'Backspace') && sel >= 0 && !typing) {
				e.preventDefault();
				removeAt(sel);
			}
		};
		document.addEventListener('keydown', onKey);

		// ── drawing, and editing what was drawn ───────────────────────────
		//
		// Three gestures over one machine, because they are the same gesture with
		// different arithmetic: press, move, release. Which one you get is decided
		// by what was under the pointer, which is why the catcher sits beneath the
		// regions — empty picture draws, a region moves, a grip resizes.
		//
		// Drawing is the Live View page's zoom-to-area (preview-zoom.js) and the
		// parts that look like detail are the parts that make it cost one drag.

		const at = (e) => {
			const r = preview.overlay.getBoundingClientRect();
			return { x: e.clientX - r.left, y: e.clientY - r.top };
		};

		// Everything below works in STREAM pixels once the gesture starts, so
		// a region cannot drift by a rounding step per pointermove the way it
		// would if each move re-read the rectangle it had just written. The
		// stage-to-stream step is geom()'s dx/dy.

		// Both ends held inside the PICTURE, so the band shows exactly what will be
		// stored — and a drag that never leaves the letterbox collapses to nothing,
		// which the minimum size then throws away. Clamping only at the end, as
		// this did first, draws a rectangle over the black and stores a smaller
		// one: the band was a promise the result broke.
		function bandRect(e) {
			// Null mid-drag is reachable: a channel change or a dead chain forgets
			// the frame while a pointer is down. Throwing here would take the
			// handler with it — capture never released, the gesture never ended.
			const p = pic();
			if (!p || !gesture) return null;
			const cx = (v) => Math.min(Math.max(v, p.x), p.x + p.w);
			const cy = (v) => Math.min(Math.max(v, p.y), p.y + p.h);
			const n = at(e);
			const x = cx(n.x), y = cy(n.y);
			const x0 = cx(gesture.from.x), y0 = cy(gesture.from.y);
			return {
				x: Math.min(x0, x), y: Math.min(y0, y),
				w: Math.abs(x - x0), h: Math.abs(y - y0),
			};
		}

		// Write a region back, live. The row's own box shows the numbers changing
		// under the drag, because those numbers ARE the thing being edited and
		// watching them move is how you land on a round one.
		function put(i, r) {
			const v = Math.round(r.x) + 'x' + Math.round(r.y) + 'x' +
				Math.round(r.w) + 'x' + Math.round(r.h);
			const src = inputs()[i];
			if (src) src.value = v;
			const ref = rowRefs[i];
			if (ref) { ref.co.value = v; ref.says(parse(v)); }
			pushLive();
			return v;
		}

		// The camera follows the drag, where the caller wired it to.
		//
		// Without this a mask was the one thing on this picture that did not
		// move until Save, while the text beside it followed the pointer — so
		// the same gesture on the same picture behaved two different ways. The
		// daemon classes osd.privacyMasks live and moves the covers with one
		// call per stream, which is what makes this the same promise the
		// placement already makes: nothing saved, nothing rebuilt.
		function pushLive() {
			if (words.onLive) words.onLive(list().filter(Boolean).join(','));
			if (onEdit) onEdit();
		}

		// Removing a region renumbers every one after it, and the selection is an
		// index — so deleting row 1 of 3 while row 2 is selected would hand the
		// handles and the Delete key to what used to be row 3. Every delete goes
		// through here.
		function removeAt(i) {
			if (sel === i) sel = -1;
			else if (sel > i) sel -= 1;
			ctl._drop(i);
			pushLive();
		}

		let onEdit = null;

		// Told, not asked. select() already returns early on no change, so a
		// listener here cannot loop back into it.
		let onSelect = null;
		function select(i) {
			if (sel === i) return;
			sel = i;
			paintBoxes();
			if (onSelect) onSelect(i);
		}

		// Put back what a gesture had already written. Move and resize edit the
		// row LIVE — that is the point, the numbers move under the drag — so
		// abandoning one is not just forgetting it: the model already holds the
		// half-finished rectangle. Both ways out land here, a pointercancel
		// (the browser took the gesture: an edge swipe, a rotation, another
		// element capturing the pointer) and Escape mid-drag.
		function cancelGesture() {
			const g = gesture;
			gesture = null;
			band.hidden = true;
			if (!g || g.kind === 'new' || !g.moved || !g.orig) return;
			put(g.i, g.orig);
			paint();
		}

		// Where a region is on the stage, in the stage's own pixels. The DOM
		// knows this too, but only while the layer is taking the pointer — and
		// the whole point of this pair is to answer for an editor that is NOT
		// the one in charge, whose rectangles are deliberately pointer-
		// transparent so they cannot swallow presses meant for what is under
		// them.
		function boxOf(i) {
			const g = geom();
			if (!g) return null;
			const r = parse(list()[i]);
			if (!r) return null;
			const l = g.sx(r.x), t = g.sy(r.y);
			return {
				x: l, y: t,
				w: g.sx(r.x + r.w) - l, h: g.sy(r.y + r.h) - t,
			};
		}

		// Which region a press is reaching for, asked by whoever owns the
		// picture at the time. The SMALLEST one under the press wins an
		// overlap — the same rule the text overlays are picked by, and for the
		// same reason: a small rectangle inside a large one is the one being
		// reached for, and the large one can be taken anywhere else along its
		// span.
		function hitAt(pt) {
			let found = null;
			list().forEach((raw, i) => {
				const o = boxOf(i);
				if (!o) return;
				if (pt.x < o.x || pt.x > o.x + o.w) return;
				if (pt.y < o.y || pt.y > o.y + o.h) return;
				const a = o.w * o.h;
				if (!found || a < found.area) found = { i: i, area: a };
			});
			return found;
		}

		// Taking hold of a region from a press that arrived somewhere else —
		// another editor's catcher handing the gesture over because the press
		// landed here. Capture goes on THIS editor's catcher rather than on
		// whatever the pointer is physically over, or the moves and the release
		// would be delivered to the surface that has just given the gesture
		// away and this drag would end where it started.
		function grabAt(i, e) {
			const p = pic(), b = base(), o = parse(list()[i]);
			if (!p || !b || !o || gesture) return;
			select(i);
			gesture = { kind: 'move', id: e.pointerId, i: i,
				from: at(e), orig: o, moved: false };
			try { catcher.setPointerCapture(e.pointerId); } catch (err) {}
			e.preventDefault();
		}

		// What the press landed on decides the gesture.
		function begin(e, surface) {
			if (e.button || gesture) return;
			const p = pic(), b = base();
			if (!p || !b) return;

			const delBtn = e.target.closest && e.target.closest('.mj-md-x');
			if (delBtn) return;                       // handled on click, not here
			const grip = e.target.closest && e.target.closest('.mj-md-h');
			const boxEl = e.target.closest && e.target.closest('.mj-md-rgn');

			// ONE RULE ACROSS BOTH EDITORS: the smallest thing under the press
			// is the one being reached for.
			//
			// The DOM answers for this editor's own rectangles; a text overlay
			// is not a DOM rectangle at all — the camera draws it and the leaf
			// hit-tests against the rectangles the camera reports — so the two
			// answers have to be COMPARED rather than merely stacked. Stacking
			// is what was wrong before: whichever editor was not in charge had
			// its layer made pointer-transparent, so a press on a mask dragged
			// the selected text, and a mask large enough to contain the text
			// made that text unreachable for as long as the mask was selected.
			//
			// A grip is exempt. It is a control rather than a picture, it only
			// exists on the selected region, and a press on one can only ever
			// mean resize that region.
			if (!grip) {
				const mine = boxEl ? boxOf(+boxEl.dataset.i) : null;
				const myArea = mine ? mine.w * mine.h : Infinity;
				const seen = words.pickAt && words.pickAt(at(e), 'mask', true);
				// Asked twice on purpose: the probe decides, and only the
				// second call selects, so measuring cannot move the selection.
				if (seen && seen.area < myArea) {
					const other = words.pickAt(at(e), 'mask');
					if (other) { other.grab(e); return; }
				}
			}

			if (grip && boxEl) {
				const i = +boxEl.dataset.i;
				gesture = { kind: 'resize', id: e.pointerId, i: i, grip: grip.dataset.grip,
					from: at(e), orig: parse(list()[i]), moved: false };
			} else if (boxEl) {
				const i = +boxEl.dataset.i;
				select(i);
				gesture = { kind: 'move', id: e.pointerId, i: i,
					from: at(e), orig: parse(list()[i]), moved: false };
			} else {
				// Empty picture. A press here is also how you put a selection down,
				// which is what makes the grips and the delete button transient.
				select(-1);
				// As many as the camera reads, and no more: past that it drops them.
				if (W.max && list().length >= W.max) return;
				gesture = { kind: 'new', id: e.pointerId, from: at(e), moved: false };
			}
			if (!gesture.orig && gesture.kind !== 'new') { gesture = null; return; }
			try { surface.setPointerCapture(e.pointerId); } catch (err) {}
			e.preventDefault();
		}

		function move(e) {
			if (!gesture || e.pointerId !== gesture.id) return;
			const g = geom();
			if (!g) { band.hidden = true; return; }
			const b = g.b;
			gesture.moved = true;

			if (gesture.kind === 'new') {
				const r = bandRect(e);
				if (!r) { band.hidden = true; return; }
				band.hidden = false;
				band.style.left = r.x + 'px';
				band.style.top = r.y + 'px';
				band.style.width = r.w + 'px';
				band.style.height = r.h + 'px';
				return;
			}

			const n = at(e);
			const d = { dx: g.dx(n.x - gesture.from.x), dy: g.dy(n.y - gesture.from.y) };
			const o = gesture.orig;

			if (gesture.kind === 'move') {
				// Clamped as a whole rather than per edge: a region dragged at the
				// frame edge should stop, not squash.
				//
				// Every upper bound is floored at 0, because a region can be
				// LARGER than the frame — the resolution was reduced under it, or
				// the coordinates were typed by hand — and `b.w - o.w` is then
				// negative, so the clamp would drive x below zero and store a
				// negative origin. Pinned to the top-left instead, which is at
				// least a rectangle you can see and drag back.
				const x = Math.min(Math.max(o.x + d.dx, 0), Math.max(0, b.w - o.w));
				const y = Math.min(Math.max(o.y + d.dy, 0), Math.max(0, b.h - o.h));
				put(gesture.i, { x: x, y: y, w: o.w, h: o.h });
			} else {
				let x = o.x, y = o.y, w = o.w, h = o.h;
				const g = gesture.grip;
				if (g.indexOf('w') >= 0) {
					const nx = Math.min(Math.max(o.x + d.dx, 0), Math.max(0, o.x + o.w - MIN_PX));
					w = o.x + o.w - nx; x = nx;
				}
				if (g.indexOf('e') >= 0) {
					// Same flooring, and at MIN_PX rather than 0: a width clamped
					// to a negative bound would come out negative.
					w = Math.min(Math.max(o.w + d.dx, MIN_PX), Math.max(MIN_PX, b.w - o.x));
				}
				if (g.indexOf('n') >= 0) {
					const ny = Math.min(Math.max(o.y + d.dy, 0), Math.max(0, o.y + o.h - MIN_PX));
					h = o.y + o.h - ny; y = ny;
				}
				if (g.indexOf('s') >= 0) {
					h = Math.min(Math.max(o.h + d.dy, MIN_PX), Math.max(MIN_PX, b.h - o.y));
				}
				put(gesture.i, { x: x, y: y, w: w, h: h });
			}
			paintBoxes();
		}

		// `commit` is false for pointercancel: the browser took the gesture away —
		// a system edge swipe, a rotation, another element capturing the pointer —
		// and an interrupted gesture is not a completed one.
		function finish(e, commit, surface) {
			if (!gesture || e.pointerId !== gesture.id) return;
			const g = gesture;
			try { surface.releasePointerCapture(e.pointerId); } catch (err) {}
			if (!commit) { cancelGesture(); return; }
			const r = g.kind === 'new' ? bandRect(e) : null;
			gesture = null;
			band.hidden = true;

			if (g.kind === 'new') {
				const gm = geom();
				if (r && gm) {
					// A rectangle has to be deliberate. Per AXIS, and a share of the
					// stage with an absolute floor, so it means the same thing on a
					// 2560px monitor and a 390px phone.
					const minW = Math.max(16, preview.stage.clientWidth * 0.02);
					const minH = Math.max(16, preview.stage.clientHeight * 0.02);
					if (r.w >= minW && r.h >= minH) {
						const X = Math.round(gm.mx(r.x)), Y = Math.round(gm.my(r.y));
						const W = Math.round(gm.mx(r.x + r.w)) - X;
						const H = Math.round(gm.my(r.y + r.h)) - Y;
						if (W > 0 && H > 0) {
							ctl._add(X + 'x' + Y + 'x' + W + 'x' + H);
							// Selected on arrival: the thing you just made is the thing
							// you are most likely to want to nudge.
							select(list().length - 1);
						}
					}
				}
				// One drag, then the button's light goes out — the whole of what
				// makes it cost one press.
				if (armed) setArmed(false);
				return;
			}

			// A move or resize that actually moved is an edit to save; one that did
			// not was a click, and a click is how you select.
			if (g.moved) { updateDirty(); paint(); }
		}

		[catcher, layer].forEach((surface) => {
			surface.addEventListener('pointerdown', (e) => begin(e, surface));
			surface.addEventListener('pointermove', move);
			surface.addEventListener('pointerup', (e) => finish(e, true, surface));
			surface.addEventListener('pointercancel', (e) => finish(e, false, surface));
		});

		// Over something this editor does not own, the press means "pick that
		// one up" rather than "start drawing here", and the cursor is the only
		// place that can be disclosed before the press commits to one of them.
		catcher.addEventListener('pointermove', (e) => {
			if (gesture) return;
			const other = words.pickAt && words.pickAt(at(e), 'mask', true);
			catcher.classList.toggle('mj-osd-pickable', !!other);
		});

		// Delete, from the picture. The × on the selected region, and the key that
		// every other canvas in the world binds — guarded on the focus being
		// somewhere that is not a text box, or backspacing a coordinate would
		// delete the region you were correcting.
		layer.addEventListener('click', (e) => {
			const x = e.target.closest && e.target.closest('.mj-md-x');
			if (!x) return;
			e.preventDefault();
			removeAt(+x.dataset.del);
		});


		// The stage resizes with the window, the rail and the docked bar, none
		// of which is a window resize — so watch the stage itself, as the Live
		// leaf's bar does.
		let ro = null;
		if (window.ResizeObserver) {
			ro = new ResizeObserver(() => paint());
			ro.observe(preview.stage);
		} else {
			window.addEventListener('resize', paint);
		}

		state.liveCleanup.push(() => {
			document.removeEventListener('keydown', onKey);
			if (ro) ro.disconnect();
			else window.removeEventListener('resize', paint);
		});

		paint();
		return {
			repaint: paint,
			// Turn the drag surface on or off. The Overlay leaf has two things
			// that can be placed on one picture, so something has to say which
			// one a drag is for; the Motion leaf never calls this.
			// `idx`: the regions that just triggered, by index.
			flash: (idx) => {
				for (const i of idx) flashOn(hot, String(i), () => layer.children, 'mj-md-hot', 'i');
			},
			setActive: (on) => {
				if (active === !!on) return;
				active = !!on;
				if (!active) select(-1);
				paint();
			},
			// The selection, for a caller that lists these things somewhere else
			// and has to agree with the picture about which one is current.
			// Reading it is free; writing it goes through the same select() a
			// click does, so there is one path and one repaint.
			selected: () => sel,
			selectAt: (i) => select(i),
			// The same removal the × on the selected rectangle performs, for a
			// caller that lists these somewhere else and has to offer it the
			// same way it offers the others'.
			removeAt: (i) => removeAt(i),
			// Answering for this editor when it is not the one in charge: which
			// region is under a point, and taking hold of it from a press that
			// landed on somebody else's surface.
			hitAt: hitAt,
			grabAt: grabAt,
			onSelect: (fn) => { onSelect = fn; },
			count: () => list().length,
			// One region's rectangle, read and written, for a caller that
			// shows the selected one somewhere else. Through the same inputs
			// and the same repaint the list's own boxes use, so there is one
			// source of truth and not a second copy to keep in step.
			rectAt: (i) => {
				const v = list()[i];
				return v === undefined ? '' : v;
			},
			setRectAt: (i, v) => {
				const src = inputs()[i];
				if (!src) return;
				src.value = v;
				src.dispatchEvent(new Event('input', { bubbles: true }));
				src.dispatchEvent(new Event('change', { bubbles: true }));
				pushLive();
			},
			// What the list is showing, so a caller can repaint its own view of
			// it when a drag moves the numbers.
			onEdit: (fn) => { onEdit = fn; },
		};
	}


	// ── The Counting leaf ─────────────────────────────────────────────────
	//
	// Lines to count crossings of and zones to count who is in, both drawn on
	// the live picture, beside the switches for what is counted. The same
	// kind of page as the Motion leaf, and the zones ARE its regions: the same
	// editor, gated, because this picture has two things a drag can draw and
	// the Draw switch says which one it is for.
	function renderCounting(form) {
		const fields = sectionFields('counting');
		const head = el('div', 'mj-live-head');
		head.innerHTML = '<h3 class="mj-cap">' + esc(label('counting')) + '</h3>' +
			'<span class="mj-live-rule"></span>';
		const note = el('span', 'mj-live-note');
		head.appendChild(note);
		form.appendChild(head);

		let repaint = () => {};
		const preview = window.MajesticPreview &&
			window.MajesticPreview.mount(form, {
				config: () => state.config,
				where: 'counting',
				onFrame: () => repaint(),
			});
		state.preview = preview;

		const deck = el('div', 'mj-live-deck');
		const colDraw = el('div', 'mj-live-col');
		const colWhat = el('div', 'mj-live-col mj-live-col-b');
		deck.appendChild(colDraw);
		deck.appendChild(colWhat);
		form.appendChild(deck);

		const lineBody = liveGroup(colDraw, 'Lines', 'none');
		const lineNote = lineBody.parentNode.querySelector('.mj-live-note');
		const zoneBody = liveGroup(colDraw, 'Zones', 'none');
		const zoneNote = zoneBody.parentNode.querySelector('.mj-live-note');
		const whatBody = liveGroup(colWhat, 'Counting', '');

		// The drawing editors are chosen by what the camera declares about a
		// field (x-shapes), and take its limits from there too.
		// Lines are one string; rects are the array of "XxYxWxH" strings a
		// MultiRect field is, which is what the region editor drives.
		const shapes = (f) => {
			const sh = f.sub && f.sub['x-shapes'];
			if (!sh || typeof sh !== 'object') return null;
			const want = sh.kind === 'lines' ? 'string' : sh.kind === 'rects' ? 'array' : null;
			return want && f.sub.type === want ? sh : null;
		};
		let linesField = null, zonesField = null, lineShapes = null, zoneShapes = null;
		for (const f of fields) {
			const sh = shapes(f);
			// One of each: a second field of a kind keeps its text box.
			const isLines = !!sh && sh.kind === 'lines' && !linesField;
			const isZones = !!sh && sh.kind === 'rects' && !zonesField;
			const box = isLines ? lineBody : isZones ? zoneBody : whatBody;
			const field = renderField(box, f.dot, f.key, f.sub, getDotted(state.config, f.dot),
				isLines || isZones ? { hidden: true } : undefined);
			if (!field) continue;
			state.fields.push(field);
			state.initial[f.dot] = field.getValue();
			if (isLines) { linesField = field; lineShapes = sh; }
			if (isZones) { zonesField = field; zoneShapes = sh; }
		}
		// A group, and a Draw button, only for what the camera declared:
		// one with no field would say "none" about a value shown elsewhere,
		// and its button would switch to an editor that does not exist.
		if (!linesField) lineBody.parentNode.hidden = true;
		if (!zonesField) zoneBody.parentNode.hidden = true;
		if (!linesField && !zonesField) return;

		const can = preview && window.MajesticRegion && window.MajesticLine;
		if (!can) {
			for (const f of [linesField, zonesField]) if (f) f.p.hidden = false;
			const p = el('p', 'mj-live-hint');
			p.textContent = (preview ? 'The line and zone editor could not be loaded'
				: 'The preview could not be loaded') +
				', so lines and zones can only be given as coordinates here.';
			colDraw.appendChild(p);
			return;
		}

		// What a drag on the picture draws. One at a time, because a press on
		// empty picture has to mean one thing.
		const sw = el('div', 'btn-group btn-group-sm mj-ct-mode');
		sw.setAttribute('role', 'group');
		sw.setAttribute('aria-label', 'Draw on the picture');
		const modes = {};
		const kinds = [['lines', 'Draw lines', linesField], ['zones', 'Draw zones', zonesField]]
			.filter((x) => x[2]);
		// With one kind there is nothing to choose between.
		sw.hidden = kinds.length < 2;
		for (const [k, t] of kinds) {
			const b = el('button', 'btn btn-outline-primary');
			b.type = 'button';
			b.textContent = t;
			b.addEventListener('click', () => setMode(k));
			sw.appendChild(b);
			modes[k] = b;
		}
		colDraw.insertBefore(sw, colDraw.firstChild);

		const zones = zonesField ? mountRegions(preview, zonesField, zoneBody, zoneNote, {
			gated: true,
			max: Number.isInteger(zoneShapes.maxItems) && zoneShapes.maxItems > 0 ? zoneShapes.maxItems : 0,
			one: '1 zone',
			many: ' zones',
			draw: 'Draw zones',
			drawHint: 'Drag a rectangle on the picture',
			empty: 'No zones. Drag one on the picture to count who is in it.',
			clearAsk: 'Remove every zone?',
			thing: 'zone',
			deadSome: 'A zone with no area, or one outside the picture, is saved but counts no one.',
			deadAll: 'None of these zones can count anyone: each has no area or is outside the picture.',
			base: 'Zones are stored in the main stream’s pixels, and this camera has ' +
				'no main resolution set. Switch the picture to Main to draw them.',
		}) : null;
		const lines = linesField ? mountLines(preview, linesField, lineBody, lineNote,
			window.MajesticLine.spec(lineShapes)) : null;

		let mode = 'lines';
		function setMode(m) {
			mode = m;
			for (const k in modes) {
				modes[k].classList.toggle('active', k === m);
				modes[k].setAttribute('aria-pressed', k === m ? 'true' : 'false');
			}
			if (zones) zones.setActive(m === 'zones');
			if (lines) lines.setActive(m === 'lines');
		}
		setMode(lines ? 'lines' : 'zones');
		repaint = () => {
			if (zones) zones.repaint();
			if (lines) lines.repaint();
		};
		// A reset or a fresh read of the config sets the hidden fields without
		// an input event; the picture and the lists follow them here.
		state.liveSync.push(() => repaint());
		watchTriggers(lines, zones);
		// Where the picture is on the stage. Without it nothing can be drawn,
		// so a failed ask is asked again while this leaf is up -- not only
		// on the next frame, which a stalled preview may never deliver. A 404
		// (the camera cannot say) is final, and refreshOsdRects records it.
		let mounted = true;
		state.liveCleanup.push(() => { mounted = false; });
		const askRects = (n) => refreshOsdRects().catch(() => {}).then(() => {
			if (!mounted) return;
			repaint();
			if (camRects.ok && !camRects.known && n < 10) setTimeout(() => askRects(n + 1), 3000);
		});
		askRects(0);

		const enabled = state.fields.find(f => f.dot === 'counting.enabled');
		// Following keeps a person in the same place in the picture, and lines
		// and zones are places in the picture: a camera that follows counts
		// almost nobody crossing anything, and nothing else on this page would
		// say why. Only where the head can follow, though -- a motor that
		// counts steps and classes to follow on GET /ptz, the test the PTZ pad
		// makes before it offers the switch (ptz-follow.js, shared); a stale
		// ptz.track on a camera without such a head follows nobody.
		let caps = null;
		const follows = () => String(getDotted(state.config, 'ptz.track')) === 'true' &&
			!!window.MajesticPtzFollow && window.MajesticPtzFollow.offered(caps);
		apiFetch('/ptz', { cache: 'no-store' })
			.then(r => (r.ok ? r.text() : null)).catch(() => null)
			.then(t => { caps = t; paintNote(); });
		const paintNote = () => {
			const off = enabled && enabled.getValue() === 'false';
			note.textContent = off ? 'Counting is off — lines and zones are saved, not used.'
				: follows() ? 'The camera follows people, so it keeps them still in the picture — ' +
					'turn Follow off for lines and zones to count.'
				: '';
			note.classList.toggle('mj-md-warn', !!off || follows());
		};
		if (enabled) {
			enabled.control.addEventListener('change', paintNote);
			state.liveSync.push(paintNote);
		}
		paintNote();
	}

	// Lights a line or a zone on the picture the moment the camera counts at
	// it, so that somebody walking the scene sees what is picked up and what is
	// not (OpenIPC/majestic#529). Asked for every second while this leaf is up
	// and in view. The names are the camera's, of the lines and zones it runs
	// with: one drawn and not saved yet never lights.
	function watchTriggers(lines, zones) {
		const seen = new Set();
		let timer = null, up = true;
		state.liveCleanup.push(() => { up = false; clearTimeout(timer); });
		const ask = async () => {
			let wait = 1000;
			// What happened out of view is not flashed on the way back.
			if (document.hidden) seen.known = false;
			else {
				const a = await apiFetch('/api/v1/counting', { cache: 'no-store' })
					.then((r) => (r.ok ? r.json() : null)).catch(() => null);
				if (!up) return;
				if (a && a.enabled) {
					const hit = window.MajesticLine.triggered(a.events, seen);
					if (lines) lines.flash(hit.lines);
					if (zones) {
						zones.flash((a.zones || []).map((z, i) => (z && hit.zones[z.name] ? i : -1))
							.filter((i) => i >= 0));
					}
				} else {
					wait = 5000;
				}
			}
			if (up) timer = setTimeout(ask, wait);
		};
		ask();
	}
	// Lights the elements whose data-`attr` is `key`, and lets them go after a
	// moment. `hot` outlives them: a repaint makes new ones, lit from it.
	const TRIGGER_MS = 1500;
	function flashOn(hot, key, els, cls, attr) {
		const each = (on) => {
			for (const e of els()) if (e.dataset[attr] === key) e.classList.toggle(cls, on);
		};
		hot[key] = Date.now() + TRIGGER_MS;
		each(true);
		setTimeout(() => { if (Date.now() >= hot[key]) each(false); }, TRIGGER_MS + 50);
	}

	// The line editor: counting lines on the picture, each with an arrow into
	// its "in" side, and the list of them beside it. The field is the
	// camera's one string ("[name:]x1,y1,x2,y2[,in|,out];..."), hidden, and every edit
	// rewrites it whole through MajesticLine -- which never writes a string
	// the camera would refuse, because the camera refuses ALL the lines over
	// one bad entry and says so nowhere but its log.
	function mountLines(preview, field, listBox, noteEl, sp) {
		const LN = window.MajesticLine;
		const SG = stageGeom(preview);
		const SVG = 'http://www.w3.org/2000/svg';
		let active = false;
		let sel = -1;
		let gesture = null;
		const hot = {}; // line name -> until when it is lit, for a crossing just counted

		// The model is the field: read back from it on every paint, written to
		// it on every edit, so Save, dirty tracking and reset see one value.
		const read = () => LN.parse(field.getValue(), sp) || [];
		const unreadable = () => LN.parse(field.getValue(), sp) === null;
		function write(list) {
			field.setValue(LN.format(list));
			field.control.dispatchEvent(new Event('input', { bubbles: true }));
			field.control.dispatchEvent(new Event('change', { bubbles: true }));
			updateDirty();
			paint();
		}

		const catcher = el('div', 'mj-md-catch');
		preview.overlay.appendChild(catcher);
		const svg = document.createElementNS(SVG, 'svg');
		svg.setAttribute('class', 'mj-ct-svg');
		preview.overlay.appendChild(svg);

		const list = el('div', 'mj-ct-lines');
		listBox.appendChild(list);
		const warn = el('p', 'mj-live-hint mj-md-warn');
		warn.hidden = true;
		listBox.appendChild(warn);

		function mk(tag, attrs, parent) {
			const e = document.createElementNS(SVG, tag);
			for (const k in attrs) e.setAttribute(k, attrs[k]);
			(parent || svg).appendChild(e);
			return e;
		}

		// The picture and the list are painted apart: hovering a row only has
		// to light its line, and rebuilding the list under a pointer threw
		// away a name being typed and a click on Swap or Remove mid-press.
		function paint() {
			paintSvg();
			paintList(read());
		}

		function paintSvg() {
			const g = SG.geom();
			const ls = read();
			while (svg.firstChild) svg.removeChild(svg.firstChild);
			const usable = !!g && active;
			catcher.hidden = !usable;
			// Off, the lines stay on the picture but take no press at all:
			// their hit strokes and grips declare pointer-events of their
			// own, which the root's 'none' does not reach, and a press on one
			// would land in an editor that ignores it instead of the zones'.
			svg.classList.toggle('mj-ct-off', !active);
			// Only ever set here: the zone editor shares the class and owns
			// clearing it, and a line editor that cleared it on every paint
			// took the crosshair from Draw zones.
			if (usable) preview.stage.classList.add('mj-md-armed');
			if (g) {
				const defs = mk('defs', {});
				const m = mk('marker', { id: 'mj-ct-arrow', viewBox: '0 0 10 10', refX: '6', refY: '5',
					markerWidth: '6', markerHeight: '6', orient: 'auto-start-reverse' }, defs);
				mk('path', { d: 'M0,0 L10,5 L0,10 z', class: 'mj-ct-arrowhead' }, m);
				ls.forEach((l, i) => {
					const x1 = g.sx(l.x1), y1 = g.sy(l.y1), x2 = g.sx(l.x2), y2 = g.sy(l.y2);
					const grp = mk('g', { class: 'mj-ct-line' + (i === sel ? ' mj-ct-sel' : '') +
						(hot[l.name] > Date.now() ? ' mj-ct-hot' : '') +
						(LN.verdict(l, SG.base(), sp) ? ' mj-ct-dead' : '') });
					grp.dataset.name = l.name;
					mk('line', { x1, y1, x2, y2, class: 'mj-ct-hit' }, grp).dataset.i = i;
					mk('line', { x1, y1, x2, y2, class: 'mj-ct-stroke' }, grp);
					// The way that is counted: out, for a line that counts only that.
					const a = LN.inArrow(l.only === 'out' ? LN.flip({ x1, y1, x2, y2 }) : { x1, y1, x2, y2 }, 28);
					mk('line', { x1: a.x1, y1: a.y1, x2: a.x2, y2: a.y2, class: 'mj-ct-in',
						'marker-end': 'url(#mj-ct-arrow)' }, grp);
					const t = mk('text', { x: a.x2 + 4, y: a.y2 + 4, class: 'mj-ct-label' }, grp);
					t.textContent = l.name + ' · ' + (l.only ? l.only + ' only' : 'in');
					if (!l.only) {
						// Both sides said, so that Swap is seen to swap them.
						const o = LN.inArrow(LN.flip({ x1, y1, x2, y2 }), 18);
						mk('text', { x: o.x2 + 4, y: o.y2 + 4, class: 'mj-ct-label mj-ct-out' }, grp)
							.textContent = 'out';
					}
					for (const [end, cx, cy] of [[1, x1, y1], [2, x2, y2]]) {
						const h = mk('circle', { cx, cy, r: 7, class: 'mj-ct-grip' }, grp);
						h.dataset.i = i;
						h.dataset.end = end;
					}
				});
			}
		}

		function select(i) {
			sel = i;
			paintSvg();
			list.querySelectorAll('.mj-ct-row').forEach((r, k) => r.classList.toggle('mj-ct-sel', k === i));
		}

		function paintList(ls) {
			list.textContent = '';
			const bad = unreadable();
			warn.hidden = !bad;
			warn.textContent = bad
				? 'The camera cannot read these lines, so it counts none of them. Draw them again, or clear them.'
				: '';
			if (noteEl) noteEl.textContent = bad ? '' : ls.length === 1 ? '1 line' : (ls.length || 'none') + (ls.length ? ' lines' : '');
			if (!ls.length && !bad) {
				const p = el('p', 'mj-live-hint');
				p.textContent = 'No lines. Choose Draw lines and drag one across where people walk.';
				list.appendChild(p);
			}
			ls.forEach((l, i) => {
				const row = el('div', 'mj-ct-row' + (i === sel ? ' mj-ct-sel' : ''));
				const name = el('input', 'form-control form-control-sm mj-ct-name');
				name.value = l.name;
				name.setAttribute('aria-label', 'Name of line ' + (i + 1));
				name.addEventListener('change', () => {
					const v = name.value.trim();
					const ls2 = read();
					if (!ls2[i]) return;
					if (v && v.indexOf(';') < 0 && v.indexOf(':') < 0 && LN.nameOk(sp, v)) {
						ls2[i].name = v;
						ls2[i].named = true;
						write(ls2);
					} else {
						name.value = ls2[i].name;
						name.title = 'The camera does not take this name';
					}
				});
				row.appendChild(name);
				const co = el('span', 'small text-secondary mj-ct-co');
				co.textContent = [l.x1, l.y1, l.x2, l.y2].map((v) => Math.round(v)).join(', ');
				row.appendChild(co);
				if (sp.ways) {
					const way = el('select', 'form-select form-select-sm mj-ct-way');
					way.setAttribute('aria-label', 'What ' + l.name + ' counts');
					for (const [v, t] of [['', 'Both ways'], ['in', 'In only'], ['out', 'Out only']]) {
						const o = el('option');
						o.value = v;
						o.textContent = t;
						way.appendChild(o);
					}
					way.value = l.only;
					way.addEventListener('change', () => {
						const ls2 = read();
						if (!ls2[i]) return;
						ls2[i].only = way.value;
						write(ls2);
					});
					row.appendChild(way);
				}
				const flip = el('button', 'btn btn-sm btn-outline-secondary');
				flip.type = 'button';
				flip.textContent = 'Swap in/out';
				flip.addEventListener('click', () => {
					const ls2 = read();
					ls2[i] = LN.flip(ls2[i]);
					write(ls2);
				});
				row.appendChild(flip);
				const del = el('button', 'btn btn-sm btn-outline-danger');
				del.type = 'button';
				del.textContent = 'Remove';
				del.addEventListener('click', () => {
					const ls2 = read();
					ls2.splice(i, 1);
					sel = -1;
					write(ls2);
				});
				row.appendChild(del);
				const v = LN.verdict(l, SG.base(), sp);
				if (v) {
					const why = el('div', 'small mj-md-bad mj-ct-why');
					why.textContent = v;
					row.appendChild(why);
				}
				row.addEventListener('mouseenter', () => select(i));
				list.appendChild(row);
			});
			if (bad) {
				const clr = el('button', 'btn btn-sm btn-outline-danger');
				clr.type = 'button';
				clr.textContent = 'Clear the lines';
				clr.addEventListener('click', () => write([]));
				list.appendChild(clr);
			}
		}

		function at(e) {
			const r = preview.overlay.getBoundingClientRect();
			return { x: e.clientX - r.left, y: e.clientY - r.top };
		}

		function begin(e) {
			// One gesture at a time: a second finger neither starts another
			// nor takes over this one.
			if (!active || e.button > 0 || gesture) return;
			const g = SG.geom();
			if (!g || unreadable()) return;
			const p = at(e);
			const t = e.target;
			const ls = read();
			if (t && t.dataset && t.dataset.end) {
				gesture = { kind: 'end', i: +t.dataset.i, end: +t.dataset.end, ls };
			} else if (t && t.dataset && t.dataset.i !== undefined && t.classList.contains('mj-ct-hit')) {
				gesture = { kind: 'move', i: +t.dataset.i, from: p, orig: Object.assign({}, ls[+t.dataset.i]), ls };
			} else {
				if (sp.max && ls.length >= sp.max) return;
				const x = g.mx(p.x), y = g.my(p.y);
				ls.push({ name: 'line' + (ls.length + 1), named: false, x1: x, y1: y, x2: x, y2: y });
				gesture = { kind: 'new', i: ls.length - 1, end: 2, ls };
			}
			// What the field held before, for a gesture the browser takes back.
			gesture.before = field.getValue();
			gesture.id = e.pointerId;
			sel = gesture.i;
			e.currentTarget.setPointerCapture(e.pointerId);
			e.preventDefault();
		}

		function move(e) {
			if (!gesture || e.pointerId !== gesture.id) return;
			const g = SG.geom();
			if (!g) return;
			const p = at(e);
			const l = gesture.ls[gesture.i];
			if (gesture.kind === 'move') {
				const dx = g.dx(p.x - gesture.from.x), dy = g.dy(p.y - gesture.from.y);
				l.x1 = gesture.orig.x1 + dx; l.y1 = gesture.orig.y1 + dy;
				l.x2 = gesture.orig.x2 + dx; l.y2 = gesture.orig.y2 + dy;
			} else if (gesture.end === 1) {
				l.x1 = g.mx(p.x); l.y1 = g.my(p.y);
			} else {
				l.x2 = g.mx(p.x); l.y2 = g.my(p.y);
			}
			// Drawn from the gesture's own copy until it is let go, so a drag
			// is one edit to the field rather than one per pointermove.
			field.setValue(LN.format(gesture.ls));
			paint();
		}

		function finish(e) {
			if (!gesture || e.pointerId !== gesture.id) return;
			const ls = gesture.ls;
			const l = ls[gesture.i];
			// A press that did not draw is not a line.
			if (gesture.kind === 'new' && Math.hypot(l.x2 - l.x1, l.y2 - l.y1) < 8) ls.splice(gesture.i, 1);
			gesture = null;
			write(ls);
		}

		// A gesture the browser cancels (a scroll or a system gesture took the
		// touch) was not let go where it ended: the field goes back to what
		// it held, and nothing is edited.
		function cancel(e) {
			if (!gesture || e.pointerId !== gesture.id) return;
			const before = gesture.before;
			gesture = null;
			field.setValue(before);
			paint();
		}

		for (const t of [catcher, svg]) {
			t.addEventListener('pointerdown', begin);
			t.addEventListener('pointermove', move);
			t.addEventListener('pointerup', finish);
			t.addEventListener('pointercancel', cancel);
		}
		const ro = window.ResizeObserver ? new ResizeObserver(() => paint()) : null;
		if (ro) ro.observe(preview.stage);
		state.liveCleanup.push(() => {
			if (ro) ro.disconnect();
			catcher.remove();
			svg.remove();
			preview.stage.classList.remove('mj-md-armed');
		});
		// Someone typing in the hidden field cannot happen, but a reset can.
		field.control.addEventListener('input', () => { if (!gesture) paint(); });
		paint();
		return {
			repaint: paint,
			// `names` as triggered() gives them. In place, not by a repaint:
			// one would take a line away from under a drag.
			flash: (names) => {
				for (const g of svg.querySelectorAll('.mj-ct-line')) {
					if (names[g.dataset.name] === true) flashOn(hot, g.dataset.name, () => svg.querySelectorAll('.mj-ct-line'), 'mj-ct-hot', 'name');
				}
			},
			setActive: (on) => {
				if (active === !!on) return;
				active = !!on;
				if (!active) sel = -1;
				paint();
			},
		};
	}

	// ── The Overlay leaf ──────────────────────────────────────────────────
	//
	// The camera BURNS the overlay into the stream, which is the whole reason
	// this page can be honest: the picture already shows the real thing, in the
	// camera's font, at the camera's idea of where sixteen pixels is. Nothing
	// here imitates it, so nothing here can be wrong about it.
	//
	// What it costs is that only the camera can move it. Placing is a round
	// trip — write the position, the camera re-renders, the next frame carries
	// it — so a drag cannot show its own result. The stand-in below is dashed
	// for exactly that reason, and it is put away the moment the picture is
	// able to disagree with it.
	//
	// Two things can be placed on one picture, so the bar carries a Text/Masks
	// switch rather than letting a drag guess which was meant.
	// Only what the camera can actually print. The clock is strftime letters;
	// the camera's readings are %{name} tokens on a camera that has them, and
	// letters on one from before (mj-osd-codes.js says which). An unrecognised
	// code does not error: a newer camera prints it as written, an older one
	// stops the line there. The chips cannot produce one, and the raw box below
	// them names it before it reaches the camera.
	//
	// An option with a `token` is offered only where the camera names that
	// token; one marked `legacy` only where it reads no %{...} at all.
	const OSD_CODES = (typeof window === 'object' && window.MajesticOsdCodes) || null;
	const OSD_PARTS_ALL = [
		{ id: 'date', label: 'Date', hint: 'formats',
			opts: [
				{ fmt: '%d.%m.%Y', shows: '02.09.2026' },
				{ fmt: '%Y-%m-%d', shows: '2026-09-02' },
				{ fmt: '%d %b %Y', shows: '02 Sep 2026' },
				{ fmt: '%A', shows: 'Wednesday' },
			] },
		{ id: 'time', label: 'Time', hint: 'formats',
			opts: [
				{ fmt: '%H:%M:%S', shows: '18:08:12' },
				{ fmt: '%H:%M', shows: '18:08' },
				{ fmt: '%H:%M:%S.%{ms}', shows: '18:08:12.345', token: 'ms' },
				{ fmt: '%H:%M:%S.%f', shows: '18:08:12.345', legacy: true },
				{ fmt: '%I:%M %p', shows: '06:08 PM' },
			] },
		// The chip's own temperature sensor, in whole degrees.
		{ id: 'temp', label: 'Temperature',
			opts: [
				{ fmt: '%{temp}', shows: '64\u00b0C', token: 'temp' },
				{ fmt: '%{temp:F}', shows: '147\u00b0F', token: 'temp' },
			] },
		// The shutter AE is holding. Where the camera cannot say, it prints --ms.
		{ id: 'exposure', label: 'Shutter',
			opts: [{ fmt: '%{exposure}', shows: '33.3ms', token: 'exposure' }] },
		// Live lens magnification; x? on a camera with no zoom lens to report it.
		{ id: 'zoom', label: 'Zoom', needs: 'focus',
			opts: [
				{ fmt: '%{zoom}', shows: 'x3.2', token: 'zoom' },
				{ fmt: '%@', shows: 'x3.2', legacy: true },
			] },
		// The camera's own name, address and time since boot.
		{ id: 'hostname', label: 'Hostname',
			opts: [{ fmt: '%{hostname}', shows: 'the camera\u2019s name', token: 'hostname' }] },
		{ id: 'ip', label: 'IP address',
			opts: [{ fmt: '%{ip}', shows: '203.0.113.10', token: 'ip' }] },
		{ id: 'uptime', label: 'Uptime',
			opts: [{ fmt: '%{uptime}', shows: '3d 04:12', token: 'uptime' }] },
		// What a camera that reads plates read: one read as text, to be put
		// anywhere, or at the start of a line the board of the last 8, each
		// glyph coloured by how sure it was. In the picture they reach every
		// viewer and recording, which the plates list does not.
		{ id: 'plate', label: 'Licence plate',
			opts: [
				{ fmt: '%{plate}', shows: '12:31:05 A123BC77', token: 'plate' },
				{ fmt: '%{plate:2}', shows: 'the read before it', token: 'plate' },
				{ fmt: '%{plates}', shows: 'the last 8 as a board (start of a line)', token: 'plates' },
			] },
		// A value from outside: a file a script writes, or one sent over HTTP.
		// The name is the owner's; the chip puts a placeholder in, and the
		// raw line below is where it is changed.
		{ id: 'own', label: 'Your value',
			opts: [
				{ fmt: '%{file:/tmp/osd/value}', shows: 'a file', token: 'file' },
				{ fmt: '%{text:value}', shows: 'sent over HTTP', token: 'text' },
			] },
		{ id: 'text', label: 'Text', free: true },
		// Whitespace is a piece too. It arrives as a literal like any other,
		// but "Text ␣" is a poor name for the thing holding two words apart,
		// and someone widening a gap should not have to count spaces in a box.
		{ id: 'gap', label: 'Gap',
			opts: [
				{ fmt: ' ', shows: 'one space' },
				{ fmt: '   ', shows: 'three' },
				{ fmt: '      ', shows: 'six' },
			] },
	];

	// The parts this camera can print: the options of its own spelling, and no
	// part left with none to offer.
	function osdParts(d) {
		return OSD_PARTS_ALL.map(p => p.opts
			? Object.assign({}, p, { opts: p.opts.filter(o => o.legacy ? !d.tokens
				: !o.token || (d.tokens && d.names.indexOf(o.token) >= 0)) })
			: p).filter(p => !p.opts || p.opts.length);
	}

	function renderOsd(form) {
		const all = sectionFields('osd', true);
		const fields = all.filter(f => !isOverlayMember(f.dot));

		// WHATEVER IS STAGED ON THE CAMERA, THIS PAGE IS ABOUT TO DRAW THE
		// CONFIG. So the camera is put back to the config first, and the two
		// agree from the first frame.
		//
		// A live push is the camera's, not this tab's: it moves the picture for
		// every viewer and for the recording, and it stays in force until
		// somebody takes it off. The page that staged it does that on its way
		// out — Save, leaving the leaf, closing the tab — but a tab that dies
		// between those (a crash, a sleep, a pulled cable) sends nothing, and
		// the override outlives it. What the next person then opens is a
		// picture that disagrees with every number on the page: the outline
		// where the config says the mask is, and the camera's grey block
		// somewhere else. For a privacy mask that is not merely confusing,
		// because the block left staged can be somewhere that hides LESS than
		// the saved list does.
		//
		// Unconditional, and not guarded by whether THIS page pushed: the whole
		// point is the override that no live page is answering for. The cost of
		// getting it wrong is one dropped preview in another browser, whose
		// very next pointermove pushes it again.
		// ONCE PER VISIT, not on every mount of this leaf.
		//
		// What this is for is the override no live page is answering for: a
		// tab that died between staging one and taking it off. That is a
		// question about the camera when this page arrives, and it has an
		// answer the first time it is asked. Asking it again every time the
		// leaf is remounted — a tab switched away from and back, a save, a
		// search that rebuilds the form — turned a one-off reconciliation
		// into a repeated one, and every repeat is a chance to drop the
		// placement somebody else is in the middle of dragging.
		//
		// It does not make this safe for two people editing at once; nothing
		// here can, since the camera holds one override and cannot say whose.
		// It makes the window one moment per visit instead of one per mount,
		// and the other editor's next pointermove stages theirs again.
		if (!state.osdReconciled) {
			state.osdReconciled = true;
			revertOsdPlace(true);
		}

		// Which overlays this camera can draw, and the fields of each.
		//
		// The flat osd.* keys are overlay 0 — every config in the field has them
		// there and majestic reads them as the first line — and osd.overlays.<n>
		// is the rest. How many there are is the CAMERA's answer: it declares an
		// index only where its region model can address one, so a build that
		// draws a single overlay describes none of these and the Add button
		// below never appears. Adding an index the schema does not carry would
		// be offering a line the camera silently would not draw.
		const extra = {};
		const markFields = [];
		for (const f of all) {
			const m = /^osd\.overlays\.(\d+)\./.exec(f.dot);
			if (m) (extra[m[1]] = extra[m[1]] || []).push(f);
			else if (/^osd\.mark\./.test(f.dot)) markFields.push(f);
		}
		const OVERLAYS = [0].concat(
			Object.keys(extra).map(Number).sort((a, b) => a - b));

		const head = el('div', 'mj-live-head');
		head.innerHTML = '<h3 class="mj-cap">' + esc(label('osd')) + '</h3>' +
			'<span class="mj-live-rule"></span>';
		const note = el('span', 'mj-live-note');
		head.appendChild(note);
		form.appendChild(head);

		// ── the picture and its inspector, side by side ─────────────────
		//
		// The inspector used to float ON the picture. That put the settings
		// next to the thing they change, which was the point, and it also
		// covered a fifth of the video on the only screen most people have —
		// and this page has a whole settings column to the right of a rail,
		// most of which was empty while the panel sat on the video.
		//
		// It also cost more than the pixels it covered: a picture sized from
		// the viewport height, plus a bar and an item list under it, put the
		// item list at or below the fold on a laptop. Beside the picture the
		// column carries the settings, the picture keeps its own width, and
		// what is under it stays on screen.
		//
		// Below lg the row wraps and the inspector goes back under the
		// picture, which is where it already went on a narrow stage.
		const work = el('div', 'mj-osd-work');
		const picCol = el('div', 'mj-osd-pic');
		const sideCol = el('div', 'mj-osd-side');
		work.appendChild(picCol);
		work.appendChild(sideCol);
		form.appendChild(work);

		let repaint = () => {};
		const preview = window.MajesticPreview &&
			window.MajesticPreview.mount(picCol, {
				config: () => state.config,
				where: 'osd',
				onFrame: () => repaint(),
			});
		state.preview = preview;

		// ── the picture belongs to the overlay ───────────────────────────
		//
		// An overlay can be in any of nine places, so the player's own
		// furniture may be in none of them. The bar is pinned to the bottom
		// edge of the stage, which is exactly where the commonest overlay of
		// all goes: on a stock camera the timestamp and the snapshot and
		// fullscreen buttons are drawn on top of one another, and the overlay
		// wins because the camera burned it into the stream. Shipped
		// behaviour, and the reason it survived is that nothing errors — it
		// just looks untidy and the two controls a person reaches for most on
		// this page are the ones underneath it.
		//
		// Down here the bar costs a row of page and nothing of picture. Moving
		// the node rather than restyling it in place keeps mj-preview.js the
		// only thing that builds a bar; this leaf only says where it goes.
		let barRow = null;
		if (preview) {
			preview.stage.classList.add('mj-osd-stage');
			barRow = el('div', 'mj-osd-bar box');
			barRow.appendChild(preview.bar);
			preview.stage.insertAdjacentElement('afterend', barRow);
		}

		// No knob strip on this leaf. Size would be the one thing worth dragging
		// while watching, but osd.size is a STRING in the schema ("1.0"), so it
		// renders as a text row and a text row in the strip is a card built for
		// a four-cell grid holding one box. It sits with the rest of the look
		// instead; a strip here wants an integer field to exist first.
		const deck = el('div', 'mj-live-deck');
		const colText = el('div', 'mj-live-col');
		const colLook = el('div', 'mj-live-col mj-live-col-b');
		deck.appendChild(colText);
		deck.appendChild(colLook);
		form.appendChild(deck);
		if (!preview) sideCol.remove();

		// ── the inspector ────────────────────────────────────────────────
		//
		// What an overlay says, how it looks and where it goes are the three
		// questions you ask WHILE looking at it, and on a 1440x900 laptop the
		// deck that held them is entirely below the fold: the picture is sized
		// from the viewport height, so the settings start under it. The answer
		// is not a shorter picture. It is that the settings for the thing you
		// clicked come to the thing you clicked.
		//
		// The tabs are containers and nothing more. Every control below still
		// mounts through renderField() and buildTemplate() exactly as it did
		// when they were columns in a deck — this only says where. That is what
		// keeps Save, dirty tracking, the per-row reset and the schema's own
		// visibleWhen rules working without any of them learning a panel exists.
		const panel = preview ? mountOsdPanel(preview, sideCol) : null;
		const textBody = panel ? panel.tab('text') : liveGroup(colText, 'Text', 'what it says');
		const lookBody = panel ? panel.tab('look') : liveGroup(colLook, 'Legibility', '');
		const placeBody = panel ? panel.tab('place') : colText;
		// Whether anything is shown at all is not a question about the overlay
		// you are editing — it is a question about the leaf — so it stays on
		// the page rather than joining the panel.
		//
		// ON THE ITEM BAR, not in a card. One switch was taking a deck, a
		// column, a group heading and a rule across the full width of the page,
		// which on a laptop pushed it off the bottom of the screen entirely —
		// a control both enormous and invisible. It is the small switch and the
		// short word the design puts on the bar, in the inline shape the live
		// rows already use, and it sits beside the items because whether they
		// are drawn is the one question about all of them at once.
		const onBar = el('span', 'mj-osd-enable');
		onBar.title = 'Draw text and pictures on the video. ' +
			'Privacy masks are not affected by this.';
		const onBody = preview ? onBar : liveGroup(colLook, 'Overlay', '');

		// NOT APPENDED HERE. Where the picture can be drawn on, the inspector
		// says everything about the selected mask — its rectangle, and what a
		// mask costs — and this said it again, under a heading of its own,
		// across the full width of the page. It is still the only way to edit
		// one where there is no picture to draw on, so it goes onto the page
		// exactly there, and nowhere else.
		const maskDeck = el('div', 'mj-live-deck');
		const colMask = el('div', 'mj-live-col');
		maskDeck.appendChild(colMask);
		const maskBody = liveGroup(colMask, 'Privacy masks', 'none');
		const maskNote = colMask.querySelector('.mj-live-grp-head .mj-live-note');

		// Where each field goes.
		//
		// The placement five are ROWS again, in the Place tab, which is what
		// #340 asked for: they were rendered hidden and driven only by the drag,
		// so a position could only be as accurate as the mouse was and could not
		// be reproduced on the next camera. The anchor keeps a pad above it —
		// nine cells that are the nine anchors, in the arrangement they name —
		// but the pad writes the row rather than replacing it, and the schema's
		// own visibleWhen still decides which offsets are shown for the anchor
		// in force. Nothing here is hidden from Save or from the reset arrow.
		const PLACE = { anchor: 1, offsetX: 1, offsetY: 1, posX: 1, posY: 1 };

		// Every overlay's controls, mounted at once, each into its own slot of
		// the panel's three tabs. All of them exist from the start and only the
		// selected one is shown, which is what lets two overlays be edited and
		// saved together — and what keeps Save, dirty tracking and the per-row
		// reset from ever learning that a selector exists.
		const placers = {};
		const HELD = {};
		// What each overlay's picker holds of its picture, for the stand-in.
		const logos = {};
		// Whether each overlay draws a picture, and which one the panel is
		// showing — the tab strip is the selected overlay's, not everyone's.
		const kinds = {};
		let shownKind = 0;
		// The panel's own box for the selected mask's rectangle.
		let maskCo = null;
		for (const n of OVERLAYS) {
			const list = n === 0 ? fields : extra[String(n)];
			const held = {};
			HELD[n] = held;
			const textBox = panel ? panel.slot('text', n) : textBody;
			const lookBox = panel ? panel.slot('look', n) : lookBody;
			const placeBox = panel ? panel.slot('place', n) : placeBody;
			for (const f of list) {
				const k = f.key;
				if (k === 'privacyMasks') continue;   // its own deck, below
				// `enabled` is the leaf's switch, not an overlay's, and only
				// overlay 0 carries one: whether the camera draws any text at
				// all is a different question from what each line says.
				const box = k === 'enabled' ? onBody
					: k === 'template' ? textBox
					: (PLACE[k] ? placeBox : lookBox);
				const field = renderField(box, f.dot, k, f.sub,
					getDotted(state.config, f.dot),
					// The inline switch-then-word shape, which is what makes it
					// a bar item rather than a row wanting a column.
					box === onBar ? { live: true } : undefined);
				if (!field) continue;
				state.fields.push(field);
				state.initial[f.dot] = field.getValue();
				held[k] = field;
			}
			if (panel && held.anchor)
				panel.pad(held, placeBox, () => placers[n]);
			logos[n] = buildContent(textBox, held, n, preview, (logo) => {
				kinds[n] = logo;
				// Only the one on screen decides the strip.
				if (panel && shownKind === n) panel.offer('look', !logo);
				// The panel's own title is derived from what the overlay says,
				// and the placer is what derives it — but it repaints on a
				// video frame, so without this the header goes on naming the
				// text for as long as no frame arrives.
				if (placers[n]) placers[n].repaint();
			}, () => {
				// The picture arrived — from the camera, after a reload —
				// and the stand-in is drawn from it. It is fetched before
				// the placers exist and lands whenever the camera answers,
				// which can be after the last repaint; without this the
				// stand-in stayed the word-sized box until something else
				// happened to repaint it.
				if (placers[n]) placers[n].repaint();
			});
		}
		// ── the vendor mark ──────────────────────────────────────────────
		//
		// An overlay in every way that matters to this page: it has a place on
		// the picture, the same five keys describe it, and the same placer
		// drags it. What it does not have is anything to say or any way to
		// look — the camera decides both — so it gets the Place tab and
		// nothing else, and the item row gives it no way to be removed.
		//
		// Mounted whenever the schema describes it, and SHOWN only while the
		// camera reports drawing it. Those are different questions: the keys
		// exist on every build that has the mark at all, and whether it is on
		// the video turns on the licence, which this page cannot read.
		if (panel && markFields.length) {
			const box = panel.slot('place', MARK);
			const mheld = {};
			for (const f of markFields) {
				const field = renderField(box, f.dot, f.key, f.sub,
					getDotted(state.config, f.dot));
				if (!field) continue;
				state.fields.push(field);
				state.initial[f.dot] = field.getValue();
				mheld[f.key] = field;
			}
			HELD[MARK] = mheld;
			if (mheld.anchor) panel.pad(mheld, box, () => placers[MARK]);
			// WHY IT IS THERE AND WHAT MAKES IT GO, which is the question a
			// thing with no cross raises. Nothing here guesses at the licence:
			// this panel is only reachable while the camera reports drawing
			// the mark, and it draws one only when it is unlicensed and more
			// than one line or picture is on the video.
			const why = el('p', 'mj-live-hint');
			why.textContent = 'The camera adds this mark because it has no ' +
				'licence and more than one item is on the picture. It goes ' +
				'when only one item is left, or once the camera is licensed. ' +
				'It can be moved, but not removed.';
			box.appendChild(why);
		}

		const held = HELD[0];

		// What an overlay SAYS is also whether it exists — the same rule the
		// camera applies, read from the control so a line added here counts at
		// once. The item list below words it; the picture needs it too, so that
		// a press cannot pick up an overlay that is not being drawn.
		//
		// A LINE OR A PICTURE, which is the camera's own rule for whether an
		// overlay exists at all. Counting only the line left an overlay that
		// draws just a logo on the video and absent from the item list — so
		// there was no chip to select, and therefore no way to reach the thing
		// that would change or remove it.
		const lineOf = (n) => HELD[n] && HELD[n].template
			? String(HELD[n].template.getValue() || '') : '';
		const logoOf = (n) => HELD[n] && HELD[n].image
			? String(HELD[n].image.getValue() || '') : '';
		const saysAnything = (n) =>
			lineOf(n).trim() !== '' || logoOf(n).trim() !== '';
		// AN ITEM IS SOMETHING ON THE PICTURE, whatever its index.
		//
		// Overlay 0 used to be listed whether or not it drew anything, on the
		// grounds that its keys are the flat osd.* ones and every camera has
		// them. That is true of the KEYS and not of the picture, and it made
		// the first line the one item that could not be removed: no cross on
		// its chip, while every other text had one. The reporter's clock and
		// their FRONT GATE behaved differently for a reason nothing on screen
		// could show.
		const listedOverlay = (n) => !!placers[n] && saysAnything(n);
		// The first overlay, until something selects another. Said here rather
		// than left to the item list, which does not exist on a leaf with no
		// picture to put items on.
		if (panel) {
			panel.showOverlay(0);
			panel.offer('look', !kinds[0]);
		}

		// One question, asked once: hiding the raw coordinate rows is only
		// right where something is going to draw them instead. Asked twice —
		// once for the row and once for the mount — a missing geometry module
		// would hide the field and then mount nothing over it, which is the one
		// outcome the hidden-field pattern exists to rule out.
		const canRegion = !!preview && !!window.MajesticRegion;
		const maskSchema = fields.find(f => f.key === 'privacyMasks');
		let maskField = null;
		if (maskSchema) {
			maskField = renderField(maskBody, maskSchema.dot, 'privacyMasks',
				maskSchema.sub, getDotted(state.config, maskSchema.dot),
				canRegion ? { hidden: true } : undefined);
			if (maskField) {
				state.fields.push(maskField);
				state.initial[maskSchema.dot] = maskField.getValue();
			}
		}

		let masks = null;
		if (maskField && canRegion) {
			masks = mountRegions(preview, maskField, maskBody, maskNote, {
				gated: true,
				// Called through rather than passed, because `pickAt` is
				// declared below this call and reading it here would be the
				// temporal dead zone this file has already been bitten by.
				pickAt: (pt, from, probe) => pickAt(pt, from, probe),
				// The camera follows a mask drag the way it follows a text one.
				// Same endpoint, same document shape, same undo: the drop below
				// puts every staged rectangle back where the config says.
				onLive: (spec) => postLivePlace({ osd: { privacyMasks: spec } }),
				one: '1 mask', many: ' masks',
				draw: 'Draw masks', drawHint: 'Drag a rectangle on the picture',
				empty: 'No masks. Switch the picture to Masks and drag one over ' +
					'anything that should not be recorded.',
				clearAsk: 'Remove every mask? Everything they cover becomes visible again.',
				base: 'Masks are stored in the main stream’s pixels, and this camera ' +
					'has no main resolution set. Switch the picture to Main to draw them.',
				thing: 'mask',
				deadSome: 'A mask with no area, or one outside the picture, is saved ' +
					'but hides nothing.',
				// No "and so the whole picture is hidden" counterpart: an
				// unusable mask hides nothing, and every unusable mask still
				// hides nothing. The all-unusable case is only worth its own
				// sentence where it inverts the feature, which is the motion
				// list's case and not this one.
				deadAll: 'None of these masks hides anything.',
			});
			// The masks the camera has already applied are painted into the
			// stream as solid blocks. The outlines here are for grabbing them;
			// the black is the camera's, and it is in the recording too.
			const say = el('p', 'mj-live-hint');
			say.textContent = 'A mask is drawn into the video itself, so it is in the ' +
				'recording and in every other viewer’s picture — not just in this preview.';
			maskBody.appendChild(say);
		}

		// One placer per overlay, exactly one of them active. Each hides its own
		// layer and drag catcher when it is not, so the selected overlay is the
		// only thing a press on the picture can move — which is the whole of
		// what selection has to mean here.
		// Which overlay a press on the picture is reaching for.
		//
		// Answered by the leaf rather than by any one placer, because it is a
		// question about all of them: only the selected overlay has a catcher,
		// so its handler asks here whether the press actually landed on one of
		// the others. `probe` means "just tell me, do not select anything" —
		// that is the pointermove asking so the cursor can say what a press
		// would do.
		//
		// The SMALLEST thing under the press wins an overlap. A short label
		// sitting inside the span of a long clock is the one being reached
		// for; the long one can be taken anywhere else along its length. A
		// mask is measured on the same scale, so a small mask over a long
		// clock is reachable and the clock is still reachable beside it.
		//
		// MASKS ARE IN HERE FOR A REASON THE DOM CANNOT COVER. The regions are
		// real elements and the text overlays are not — they are drawn by the
		// camera, and this page hit-tests them against the rectangles the
		// camera reports. So the two editors cannot arbitrate by stacking
		// order: whichever is not in charge has its layer made pointer-
		// transparent, and a press on its rectangles falls through to the
		// other's full-picture catcher. Pressing a mask dragged the selected
		// TEXT, and pressing the text while a mask was selected drew a new
		// mask across it. One arbiter, asked by both catchers, is what makes
		// the picture a list of things you can pick up rather than two editors
		// taking turns at the same pixels.
		// On the picture right now. Not "configured": the mark is drawn when
		// the camera is unlicensed AND more than one overlay is saying
		// something, and the first of those is not in the schema — so the only
		// honest source is the camera reporting that it drew one.
		function markShown() {
			return !!placers[MARK] &&
				camRects.mark !== null && camRects.mark !== undefined;
		}

		let pickHandler = null;
		const pickAt = (pt, from, probe) => {
			let found = null;
			const offer = (area, sel, grab) => {
				if (!found || area < found.area) found = { area: area, sel: sel, grab: grab };
			};
			for (const n of OVERLAYS) {
				if (n === from || !placers[n]) continue;
				if (!listedOverlay(n) || !placers[n].hitAt(pt)) continue;
				offer(placers[n].area(), { t: 'text', i: n }, (e) => placers[n].grab(e));
			}
			if (masks && from !== 'mask') {
				const m = masks.hitAt(pt);
				if (m) offer(m.area, { t: 'mask', i: m.i }, (e) => masks.grabAt(m.i, e));
			}
			// And the mark, on the same smallest-wins scale as everything
			// else — only while the camera is actually drawing it, or a press
			// would pick up a thing that is not on the picture.
			if (markShown() && from !== MARK && placers[MARK].hitAt(pt)) {
				offer(placers[MARK].area(), { t: 'mark' },
					(e) => placers[MARK].grab(e));
			}
			if (found && !probe && pickHandler) pickHandler(found.sel);
			return found;
		};

		// Asked once at mount and then on a slow tick: the rectangles move when
		// the template changes length, when a save lands, and after a drag —
		// none of which is fast, and none of which the page can predict without
		// asking. Stopped with the rest of the leaf.
		let anyPlacer = false;
		if (preview) {
			refreshOsdRects();
			const rectTimer = setInterval(refreshOsdRects, 2000);
			state.liveCleanup.push(() => clearInterval(rectTimer));
			for (const n of OVERLAYS) {
				if (!HELD[n].anchor) continue;
				placers[n] = mountOsdText(preview, HELD[n], note, panel, n,
					{ pickAt: pickAt, camRect: camRectFor,
					  rectsChanged: () => setTimeout(refreshOsdRects, 400),
					  // An overlay that says something and is not on the
					  // camera's list is one the page has to draw itself —
					  // but only once the camera has answered, since before
					  // that the list is empty for every overlay.
					  standIn: () => camRects.known && listedOverlay(n),
					  logo: () => logos[n] ? logos[n].logo() : null });
				placers[n].setActive(false);
				anyPlacer = true;
			}
			// The stand-ins are decided by the camera's answer, so a new
			// answer repaints them: a save that made the camera draw a line
			// takes the page's copy of it off, a tick later.
			camRects.onRects = () => {
				for (const k of Object.keys(placers)) placers[k].repaint();
				// The masks too: their outlines are drawn through the
				// camera's account of what each stream shows, which arrives
				// with the same answer.
				if (masks) masks.repaint();
			};
			state.liveCleanup.push(() => { camRects.onRects = null; });
			// The same placer, on the same hooks. It hit-tests against the
			// rectangle the camera reports for the mark exactly as the others
			// do against theirs, so dragging it is the gesture already written
			// rather than a second one.
			if (HELD[MARK] && HELD[MARK].anchor) {
				placers[MARK] = mountOsdText(preview, HELD[MARK], note, panel,
					MARK,
					{ pickAt: pickAt, camRect: camRectFor,
					  // Always a share — see unit(). The mark must sit in the
					  // same place on the main stream and the sub, and pixels
					  // cannot say that.
					  unit: '%',
					  rectsChanged: () => setTimeout(refreshOsdRects, 400) });
				placers[MARK].setActive(false);
			}
		}
		if (anyPlacer) {
			repaint = () => {
				for (const k of Object.keys(placers)) placers[k].repaint();
				if (masks) masks.repaint();
			};
		} else if (masks) {
			repaint = masks.repaint;
		}

		// ── one list of the things on the picture ────────────────────────
		//
		// This replaces a Text / Masks switch in the bar, which asked the
		// question the wrong way round: it made you name a KIND before you
		// could touch a thing, and it could not tell you what was on the
		// picture — a mask switched off the screen edge, or three masks where
		// you thought there was one, looked exactly like none.
		//
		// A chip per thing, and pressing one is the same act as pressing the
		// thing itself: both go through the same selection. Labels are DERIVED
		// — a text overlay is the line it prints, a mask is its number — so
		// nothing here needs a name, which is the concept the whole arrangement
		// was chosen to avoid.
		if (preview && (anyPlacer || masks)) {
			const row = el('div', 'mj-osd-items box');
			const cap = el('span', 'mj-cap');
			cap.textContent = 'Items';
			row.appendChild(cap);
			const chips = el('span', 'mj-osd-chips');
			row.appendChild(chips);

			// WHAT IT COSTS, beside what there is. A region refused for want of
			// a handle is not a clipped overlay: it is no overlay at all,
			// drawn nowhere, with the stream carrying on as though nothing had
			// been asked for. Nothing else on this page can report that, so
			// the way to keep somebody out of it is to show what is left
			// before they spend it.
			//
			// TWO BUDGETS AND NOT A TOTAL. Masks and overlays come out of
			// different ranges of the camera's handle map, so a mask can never
			// take an overlay's slot; one number would be wrong in both
			// directions. The camera reports both, and a build that has not
			// written its region map down reports zero — shown as a count with
			// no ceiling, which is what not knowing looks like.
			//
			// The memory is the same arithmetic the camera does: the real
			// rectangles, two bytes a pixel, two buffers a region. It is here
			// because a full-frame logo is megabytes and nothing forbids one —
			// the page shows the price and lets the person decide.
			// ON ITS OWN LINE, under the row rather than in it.
			//
			// In the row it was a 242px item that could not shrink and could
			// not wrap, on a bar that must not wrap — so it came out of the
			// chips' width. In the leaf's picture column, which is about 640px
			// once the inspector has its side, that left the chips 218px and
			// every one of them wrapped onto a line of its own: a 335px bar
			// for three items, with this line floating in the middle of it.
			//
			// Below, it costs one line and takes nothing from anything.
			const cost = el('div', 'mj-osd-cost');
			row.appendChild(onBar);

			function drawCost() {
				const b = camRects.budget;
				const nMask = masks ? masks.count() : 0;
				// COUNTED FROM WHAT IS ON THE PAGE, not from what the camera
				// has drawn so far. An overlay added here does not exist on
				// the camera until Save, and a count that only moved afterwards
				// would tell somebody they had run out one press too late —
				// which is the press this line exists to stop.
				//
				// One region per overlay per distinct frame size, which is the
				// camera's own rule: the glyphs are sized from the width, so
				// two outputs of the same size share a region and a snapshot
				// inheriting the main stream's costs nothing extra. The number
				// of sizes is the camera's to say and is read from its report.
				const items = listed().length + (markShown() ? 1 : 0);
				// HOW MANY STREAM SIZES IS THE CAMERA'S TO SAY, and until it
				// has said, this line says nothing about regions. Standing in
				// 1 for an unknown count turned a guess into a printed number
				// — and understated it on every camera with two stream sizes,
				// which is most of them. That stood before the first reply,
				// after any hiccup, and for good on a build with no
				// /api/v1/osd at all.
				const regions = camRects.widths ? items * camRects.widths : 0;
				const bits = [];
				if (regions) {
					bits.push(b && b.overlays
						? regions + ' of ' + b.overlays + ' regions'
						: regions + (regions === 1 ? ' region' : ' regions'));
				} else {
					bits.push(items + (items === 1 ? ' item' : ' items'));
				}
				if (masks) {
					bits.push(b && b.masks
						? nMask + ' of ' + b.masks + ' masks'
						: nMask + (nMask === 1 ? ' mask' : ' masks'));
				}
				if (camRects.bytes) {
					const mb = camRects.bytes / 1048576;
					bits.push('~' + (mb >= 1 ? mb.toFixed(1) + ' MB'
						: Math.round(camRects.bytes / 1024) + ' KB'));
				}
				cost.textContent = bits.join(' · ');
				// Only where the camera said what the ceiling is; a count with
				// no ceiling has nothing to be near the end of.
				const tight = !!(b && b.overlays && regions >= b.overlays - 2) ||
					!!(b && b.masks && nMask >= b.masks - 1);
				cost.classList.toggle('mj-osd-cost-low', tight);
				cost.title = tight
					? 'Close to this camera\u2019s limit. A region it cannot ' +
					  'create is an overlay that is not drawn at all.'
					: 'One region per item per distinct stream size. Overlay ' +
					  'regions and privacy masks come out of different ranges, ' +
					  'so a mask never costs an overlay its slot. The size is ' +
					  'what the camera is drawing now, in its video memory.';
			}
			camRects.onCost = drawCost;
			state.liveCleanup.push(() => { camRects.onCost = null; });
			(barRow || preview.stage).insertAdjacentElement('afterend', row);
			// After the row is in the document, not before: afterend on a node
			// with no parent silently does nothing, and the line simply never
			// appeared.
			row.insertAdjacentElement('afterend', cost);

			const listed = () => OVERLAYS.filter(listedOverlay);
			// Index 0 included, or emptying the first line would retire it: it
			// is the lowest free index and OVERLAYS is sorted, so + Text takes
			// it back first. An index that can be cleared and never refilled
			// is a line the camera can draw and the page cannot ask for.
			const spare = () =>
				OVERLAYS.find(n => placers[n] && !saysAnything(n));

			// What to select when whatever was selected has gone. Text first,
			// then a mask, then the mark — and `none` where the picture really
			// is empty, which is a state this leaf can now reach.
			function fallbackSel() {
				const l = listed();
				if (l.length) return { t: 'text', i: l[0] };
				if (masks && masks.count()) return { t: 'mask', i: 0 };
				if (markShown()) return { t: 'mark' };
				return { t: 'none' };
			}

			// {t: 'text', i: overlay} or {t: 'mask', i: index} or {t: 'mark'}.
			let sel = anyPlacer || masks ? fallbackSel() : { t: 'mask', i: 0 };

			function pick(next, fromPicture) {
				sel = next;
				for (const k of Object.keys(placers))
					placers[k].setActive(k === MARK
						? sel.t === 'mark'
						: sel.t === 'text' && +k === sel.i);
				if (masks) {
					masks.setActive(sel.t === 'mask');
					if (sel.t === 'mask' && !fromPicture) masks.selectAt(sel.i);
				}
				if (sel.t === 'none' && panel) {
					// The picture is empty. Offering a tab about a thing that
					// is not there is worse than offering none: every control
					// in it would edit an overlay nobody can see.
					panel.offer('text', false);
					panel.offer('look', false);
					panel.offer('place', false);
					panel.name('');
				} else if (sel.t === 'text' && panel) {
					panel.showOverlay(sel.i);
					shownKind = sel.i;
					panel.offer('text', true);
					panel.offer('look', !kinds[sel.i]);
					panel.offer('place', true);
					panel.reveal();
				} else if (sel.t === 'mark' && panel) {
					// A place and nothing else. There is no content to write
					// and no face to choose — the camera answers both, and a
					// tab offering either would be a control that does not
					// work rather than a setting somebody has not found.
					panel.showOverlay(MARK);
					panel.offer('text', false);
					panel.offer('look', false);
					panel.offer('place', true);
					panel.name('OpenIPC');
					panel.reveal('place');
				} else if (sel.t === 'mask' && panel) {
					// A mask has a rectangle and nothing else: no content to
					// write, no font to choose. One tab, and it is the one
					// about where a thing is.
					panel.showOverlay('mask');
					panel.offer('text', false);
					panel.offer('look', false);
					panel.offer('place', true);
					panel.name(sel.i >= 0 ? 'Mask ' + (sel.i + 1) : 'Masks');
					if (maskCo && sel.i >= 0) maskCo.value = masks.rectAt(sel.i);
					panel.reveal('place');
				}
				draw();
			}

			// Adding one is writing a template into the lowest index that has
			// none — which is exactly what makes the camera draw it. Everything
			// else stays at its declared default, so what a save writes is one
			// line of config rather than a transcription of overlay 0.
			function addOverlay() {
				const n = spare();
				if (n === undefined) return;
				const f = HELD[n].template;
				f.setValue('Text');
				// buildTemplate rebuilds its chips from the field's own events,
				// and setValue fires none — so say it moved.
				f.control.dispatchEvent(new Event('change', { bubbles: true }));
				drawWhatWasAdded();
				runVisibility();
				updateDirty();
				pick({ t: 'text', i: n });
				if (panel) panel.reveal('text');
			}

			// Adding a LOGO is one act, not "add some text and then replace it
			// with a picture". It takes the next free index, opens its panel
			// and opens the file chooser straight away — this runs inside the
			// press, so the chooser is allowed to open.
			//
			// Nothing is written until a picture is actually chosen: an
			// overlay with neither a line nor a picture says nothing, so it is
			// not listed, so a cancelled chooser leaves no empty item behind.
			function addLogo() {
				const n = spare();
				if (n === undefined || !HELD[n].image) return;
				pick({ t: 'text', i: n });
				if (panel) panel.reveal('text');
				const slot = panel ? panel.slot('text', n) : null;
				const input = slot &&
					slot.querySelector('.mj-logo input[type=file]');
				if (input) input.click();
			}

			// And removing one is putting the whole overlay back to its declared
			// defaults, template included. A member equal to its default is left
			// out of a save, so the block leaves /etc/majestic.yaml rather than
			// staying behind as an inert one nobody can see.
			//
			// Overlay 0 is not removable: it is the flat keys, which every
			// config has and no camera can be without.
			function removeOverlay(n) {
				// Index 0 is removable like the rest. It cannot cease to
				// EXIST — its keys are the flat ones and are always there —
				// but the line it draws can go, which is the only sense in
				// which any of these is removed: an overlay above zero is
				// gone precisely when it says nothing.
				if (n === undefined || !HELD[n]) return;
				// The file as well as the setting — but on Save, not now: see
				// logoBin. Clearing the field alone would leave the picture in
				// the camera's writable overlay, taking flash for an overlay
				// that no longer refers to it.
				if (logoOf(n).trim() !== '') logoBin.add(n);
				for (const k of Object.keys(HELD[n])) {
					const f = HELD[n][k];
					// WHAT IT SAYS IS CLEARED, not defaulted. The rest of an
					// overlay goes back to its default so the index is clean
					// for whoever takes it next — but a default is the wrong
					// answer for these two, and on index 0 it is the opposite
					// of the one asked for: osd.template's default is the
					// clock, so removing the first line put the clock back.
					// Above zero the default happens to be empty and the two
					// rules agreed, which is why nothing showed it.
					const clears = k === 'template' || k === 'image';
					const d = !clears && f.schema &&
						Object.prototype.hasOwnProperty.call(f.schema, 'default')
						? f.schema.default : '';
					f.setValue(d === undefined || d === null ? '' : String(d));
					f.control.dispatchEvent(new Event('change', { bubbles: true }));
				}
				runVisibility();
				updateDirty();
				pick(fallbackSel());
			}

			// The pill is a WRAPPER, and the label is a button inside it.
			//
			// It was one button with the remove cross nested inside, which is
			// invalid markup — a button may not contain another — and browsers
			// do not agree about what a press on the inner one means. Where the
			// outer button wins the hit test, pressing the cross re-selects the
			// chip it is on: no error, no change, a control that does nothing.
			// Two real buttons side by side inside a plain span is the same
			// picture and has one meaning everywhere.
			function chip(kind, word, on) {
				const wrap = el('span',
					'mj-osd-chip' + (on ? ' mj-osd-chip-on' : ''));
				const b = el('button', 'mj-osd-chip-b');
				b.type = 'button';
				b.innerHTML = '<span class="mj-osd-chip-k"></span>' +
					'<span class="mj-osd-chip-v"></span>';
				b.firstChild.textContent = kind;
				b.lastChild.textContent = word;
				wrap.appendChild(b);

				return { wrap: wrap, b: b };
			}

			function draw() {
				drawCost();
				chips.textContent = '';
				for (const n of listed()) {
					const on = sel.t === 'text' && sel.i === n;
					// What the CAMERA draws, which is the picture wherever
					// there is one — a chip showing the template of an overlay
					// that is drawing a logo names something nobody can see.
					const logo = logoOf(n).trim() !== '';
					const t = lineOf(n);
					const c = logo
						? chip('Logo', 'Picture', on)
						: chip('Text',
							t.length > 20 ? t.slice(0, 19) + '…' : (t || 'Overlay'),
							on);
					c.b.addEventListener('click', () => pick({ t: 'text', i: n }));
					// The remove control rides the chip it removes, and only
					// while that chip is the selected one: a row of crosses is a
					// picture of controls rather than of what is on the screen.
					if (on) {
						const x = el('button', 'mj-osd-chip-x');
						x.type = 'button';
						x.title = 'Remove this overlay';
						x.setAttribute('aria-label', 'Remove this overlay');
						x.textContent = '\u00d7';
						x.addEventListener('click', () => removeOverlay(n));
						c.wrap.appendChild(x);
					}
					chips.appendChild(c.wrap);
				}
				const n = masks ? masks.count() : 0;
				for (let i = 0; i < n; i++) {
					const on = sel.t === 'mask' && sel.i === i;
					const c = chip('Mask', String(i + 1), on);
					c.b.addEventListener('click', () => pick({ t: 'mask', i: i }));
					// The same cross every other item carries. A mask could
					// only be removed from the picture — the × on its selected
					// rectangle, or the Delete key — so the row offered the
					// gesture for text and not for masks, on the same chips,
					// under the same heading.
					if (on) {
						const x = el('button', 'mj-osd-chip-x');
						x.type = 'button';
						x.title = 'Remove this mask';
						x.setAttribute('aria-label', 'Remove this mask');
						x.textContent = '\u00d7';
						x.addEventListener('click', () => {
							masks.removeAt(i);
							// Still among masks. removeAt() has already moved
							// its own selection down — removing one renumbers
							// every mask after it — so the row is told what the
							// editor decided rather than sent back to the first
							// text overlay, which is not where you were.
							pick({ t: 'mask', i: masks.selected() });
						});
						c.wrap.appendChild(x);
					}
					chips.appendChild(c.wrap);
				}
				// AND NO CROSS. Every other chip carries one; this is the item
				// that cannot be taken off, and the absence is the whole
				// statement. A disabled cross would read as a control that is
				// broken rather than as a thing that is not offered, and a
				// cross that explained itself in a tooltip would still be a
				// button somebody presses first and reads second.
				//
				// NOT CALLED A LOGO. It appears the moment a second item does,
				// and a picture is the usual second item — so it was a second
				// "Logo" chip arriving with the one just added, the one of the
				// two without a cross, and it read as a logo that could not be
				// deleted (#759). Why it is there and what makes it go are
				// said in its panel, which selecting it opens.
				if (markShown()) {
					const c = chip('Mark', 'OpenIPC', sel.t === 'mark');
					c.b.title = 'OpenIPC’s mark. It can be moved, ' +
						'not removed.';
					c.b.addEventListener('click', () => pick({ t: 'mark' }));
					chips.appendChild(c.wrap);
				}
				// Offered only while the camera has an index left to draw on.
				if (spare() !== undefined) {
					const add = el('button', 'mj-osd-chip mj-osd-chip-add');
					add.type = 'button';
					add.textContent = '+ Text';
					add.title = 'Add another line of text to the picture';
					add.addEventListener('click', addOverlay);
					chips.appendChild(add);

					// Only where the camera can draw one: the field exists
					// exactly where the backend said it does.
					if (HELD[spare()] && HELD[spare()].image) {
						const lg = el('button', 'mj-osd-chip mj-osd-chip-add');
						lg.type = 'button';
						lg.textContent = '+ Logo';
						lg.title = 'Put a picture on the video';
						lg.addEventListener('click', addLogo);
						chips.appendChild(lg);
					}
				}

				// AND A MASK, which had no way in at all.
				//
				// Drawing one used to be a press on a Masks switch in the
				// player bar and then a drag. The switch went when the chips
				// replaced it, and a chip only exists for a mask that already
				// exists — so with none there was nothing to press, the mask
				// layer was never active, and a drag on the picture moved the
				// selected overlay instead. The deck below still had "Add by
				// coordinates", which is not the same offer as drawing one.
				//
				// It stays lit while the picture is in mask mode with nothing
				// selected, because that is a state you are IN and the crosshair
				// alone does not say whose crosshair it is.
				if (masks) {
					const mk = el('button', 'mj-osd-chip mj-osd-chip-add' +
						(sel.t === 'mask' && sel.i < 0 ? ' mj-osd-chip-on' : ''));
					mk.type = 'button';
					mk.textContent = n ? '+ Mask' : '+ Mask';
					mk.title = 'Drag a rectangle on the picture to hide it';
					mk.addEventListener('click', () => pick({ t: 'mask', i: -1 }));
					chips.appendChild(mk);
				}
				// Whatever changed the row changed what the picture has to
				// show: a line added is a stand-in to draw, a picture chosen
				// is a stand-in to resize, and neither reaches the placer
				// through any event of its own.
				repaint();
			}

			// Picking a mask ON the picture has to move the chip too, or the two
			// disagree about which one is current and the row becomes a second
			// opinion rather than a view.
			if (masks) masks.onSelect((i) => {
				// A mask drawn on the picture selects itself, which is how the
				// row learns it exists and how the drawn one gets its handles.
				if (i >= 0) { sel = { t: 'mask', i: i }; draw(); }
			});
			// A mask added or removed changes what the row lists. The array
			// widget fires change for every edit that reaches the field, which
			// is every edit: a drawn rectangle goes through the same _add().
			if (maskField) maskField.control.addEventListener('change', draw);
			// So does an overlay's own line — it is the chip's label, and above
			// overlay 0 it is also whether the chip is there at all.
			for (const n of OVERLAYS) {
				if (HELD[n].template) {
					HELD[n].template.control.addEventListener('input', draw);
					HELD[n].template.control.addEventListener('change', draw);
				}
				// A picture chosen or removed changes the chip's kind, and
				// above overlay 0 it changes whether the chip is there at all.
				if (HELD[n].image)
					HELD[n].image.control.addEventListener('change', draw);
			}

			// A press on the picture selects through exactly the same door the
			// chips do, so the chip row cannot disagree with what is being
			// dragged. It carries the whole selector rather than an overlay
			// number, because a mask is one of the things a press can reach.
			pickHandler = (sel_) => pick(sel_);

			// ── the inspector, for a mask ────────────────────────────────
			//
			// A mask is a thing on this picture like the others, and the panel
			// had nothing to say about one: selecting a Mask chip left the
			// last text overlay's settings on screen, which is a panel
			// describing something you are not looking at.
			//
			// What a mask HAS is a rectangle and a consequence, so that is what
			// it shows. The rectangle is the list's own input read and written
			// through mountRegions rather than copied, so the picture, the row
			// below and this box are three views of one value and cannot
			// disagree.
			if (masks && panel) {
				const slot = panel.slot('place', 'mask');
				const box = el('p', 'string mj-row');
				box.innerHTML =
					'<label class="form-label" for="mj-md-inspect">' +
						'Left × Top × Width × Height</label>' +
					'<input type="text" class="form-control" id="mj-md-inspect" ' +
						'spellcheck="false" autocomplete="off">';
				slot.appendChild(box);
				const co = box.querySelector('input');

				const why = el('p', 'mj-live-hint');
				why.textContent = 'A mask is drawn into the video itself, so it ' +
					'is in the recording and in every other viewer’s picture — ' +
					'not just in this preview.';
				slot.appendChild(why);

				// Moving a mask is previewed; adding or removing one is not,
				// and the difference is the camera's rather than this page's.
				// A move rewrites the rectangle of a region that already
				// exists, which the daemon does on a running pipeline. A mask
				// added has no region yet and one removed still has its own,
				// so the daemon refuses the whole list until a save rebuilds
				// it — and the video goes on showing the masks it was given
				// while the outlines here show the ones it has not. Two
				// rectangles, not agreeing, and nothing saying which is which.
				const later = el('p', 'mj-live-hint mj-md-warn');
				slot.appendChild(later);
				// Read rather than captured: a save refreshes what the camera
				// is holding, and a line that went on naming the count from
				// mount would still be there after the save that answered it.
				function sayLater() {
					const was = String(state.initial[maskSchema.dot] || '')
						.match(/\d+x\d+x\d+x\d+/g);
					const off = masks.count() !== (was ? was.length : 0);
					later.textContent = off
						? 'The video still shows the masks it was last given. ' +
							'Save to add or remove one; moving one is shown as ' +
							'you drag.'
						: '';
					later.hidden = !off;
				}
				sayLater();
				// A save is the answer to this line, and it does not reach the
				// drag's own callback: it pushes the saved value back into the
				// field, which repaints the list through _sync. So the line is
				// asked again there, or it would still be standing after the
				// save that made it untrue.
				const synced = maskField.control._sync;
				maskField.control._sync = () => {
					if (synced) synced();
					sayLater();
				};

				maskCo = co;
				co.addEventListener('change', () => {
					if (sel.t === 'mask' && sel.i >= 0)
						masks.setRectAt(sel.i, co.value.trim());
				});
				// The numbers move under a drag, and this is one of the places
				// they are shown.
				masks.onEdit(() => {
					sayLater();
					if (sel.t === 'mask' && sel.i >= 0 &&
						document.activeElement !== co)
						co.value = masks.rectAt(sel.i);
				});
			}

			// It comes and goes with what the camera is drawing — a second
			// overlay brings it a tick later, and removing one takes it away
			// — so the row is rebuilt when that answer changes rather than
			// only when something here is clicked.
			camRects.onMark = () => {
				if (sel.t === 'mark' && !markShown()) {
					pick({ t: 'text', i: listed()[0] });
					return;
				}
				draw();
			};
			state.liveCleanup.push(() => { camRects.onMark = null; });

			pick(sel, false);
		}

		if (maskField && !canRegion) form.appendChild(maskDeck);
		// The switch that was the deck's last tenant is on the item bar, and
		// the two columns it was built for are on the picture. What is left is
		// a border and some padding around nothing, so it goes — but only once
		// it is actually empty, since a leaf with no picture still renders all
		// of it here.
		if (panel) colText.remove();
		// Rehomed BEFORE the column is judged empty, or a leaf with a picture
		// but no items to bar would have the column removed out from under the
		// group this is about to build in it, and the switch would go with it.
		if (!onBar.parentNode && onBar.childElementCount)
			liveGroup(colLook, 'Overlay', '').appendChild(onBar);
		if (!colLook.childElementCount) colLook.remove();
		else if (panel) colLook.classList.remove('mj-live-col-b');
		if (!deck.childElementCount) deck.remove();
	}

	// Adding something to the picture turns the picture on.
	//
	// The switch decides whether ANY overlay is drawn, and it was left wherever
	// it had been: adding a line to a camera whose overlays were off produced
	// an item on the bar, a panel full of settings, and nothing on the video —
	// with nothing saying why, since the switch that explains it is a bar item
	// away from the press. Asking for a thing to be drawn is the same statement
	// as asking for drawing, so the act carries both. It is a staged edit like
	// every other, and the save bar counts it.
	function drawWhatWasAdded() {
		const f = state.fields.find((x) => x.dot === 'osd.enabled');
		if (!f || f.getValue() === 'true') return;
		f.setValue('true');
		f.control.dispatchEvent(new Event('change', { bubbles: true }));
		runVisibility();
		updateDirty();
	}

	// The panel the overlay's settings live in: a card on the picture, opened
	// by clicking the overlay and moved by its header.
	//
	// It is deliberately thin. It owns a header, three tab buttons and three
	// empty bodies; every control inside is mounted by the same renderField()
	// and buildTemplate() calls that filled the deck before, so nothing about
	// saving, dirty tracking, resetting or the schema's visibleWhen rules had to
	// learn about it. The one thing it adds is the anchor pad, and even that
	// writes the anchor ROW rather than standing in for it.
	function mountOsdPanel(preview, mount) {
		const P = window.MajesticPlace;
		const box = el('div', 'mj-osd-panel');
		box.innerHTML =
			'<div class="mj-osd-panel-head">' +
				'<span class="mj-cap mj-osd-panel-name"></span>' +
			'</div>' +
			'<div class="mj-osd-tabs" role="tablist"></div>' +
			'<div class="mj-osd-bodies"></div>';
		mount.appendChild(box);

		const tabs = box.querySelector('.mj-osd-tabs');
		const bodies = box.querySelector('.mj-osd-bodies');
		const made = {};
		// "Content" rather than "Text": what an overlay says is a line or a
		// picture, and the tab holds whichever this one is.
		const TABS = [['text', 'Content'], ['look', 'Look'], ['place', 'Place']];
		let open = 'place';

		for (const [id, word] of TABS) {
			const b = el('button', 'mj-osd-tab');
			b.type = 'button';
			b.textContent = word;
			b.setAttribute('role', 'tab');
			b.addEventListener('click', () => show(id));
			tabs.appendChild(b);
			const body = el('div', 'mj-osd-body');
			bodies.appendChild(body);
			made[id] = { btn: b, body: body };
		}

		function show(id) {
			// A tab that is not offered cannot be the open one: asking for it
			// would leave the strip with nothing lit and the panel blank.
			if (made[id] && made[id].btn.hidden) id = TABS.find(
				([tid]) => !made[tid].btn.hidden)[0];
			open = id;
			for (const [tid] of TABS) {
				made[tid].btn.classList.toggle('mj-osd-tab-on', tid === id);
				made[tid].btn.setAttribute('aria-selected', tid === id ? 'true' : 'false');
				made[tid].body.hidden = tid !== id;
			}
		}
		show(open);

		// Which tabs this overlay has.
		//
		// A picture has no Look: every control there — the font, its size, its
		// weight, its outline, the plate behind the text — draws TEXT, and none
		// of it touches a bitmap the camera blits. Offering them would be three
		// controls and a switch that do nothing, on the tab most likely to be
		// opened looking for how to change the picture.
		function offer(id, on) {
			if (!made[id]) return;
			made[id].btn.hidden = !on;
			if (!on && open === id) show(TABS[0][0]);
			// A strip of ONE is not a strip. A mask and the vendor mark have
			// a place and nothing else, and the lone lit tab above their
			// numbers read as a button — something to press, which then did
			// nothing, because it was already the tab you were on. There is
			// no choice to offer, so nothing is offered: the panel's own
			// heading already says what is selected.
			tabs.hidden =
				TABS.filter(([tid]) => !made[tid].btn.hidden).length < 2;
		}


		// One slot per overlay inside each tab, all but the selected one hidden.
		//
		// Every overlay's controls are mounted at once, which is what keeps
		// Save, dirty tracking and the per-row reset working across all of them
		// — two overlays can be edited and saved together, and none of that
		// machinery learns a selector exists. The alternative, re-rendering the
		// tab on every selection, would throw away unsaved edits the moment you
		// looked at another overlay.
		const slots = {};
		function slot(id, n) {
			const k = id + '.' + n;
			if (!slots[k]) {
				const d = el('div', 'mj-osd-slot');
				made[id].body.appendChild(d);
				slots[k] = d;
			}
			return slots[k];
		}
		let shownOverlay = null;
		function showOverlay(n) {
			shownOverlay = n;
			for (const k of Object.keys(slots))
				slots[k].hidden = k.slice(k.indexOf('.') + 1) !== String(n);
		}

		return {
			el: box,
			tab: (id) => made[id].body,
			offer: offer,
			slot: slot,
			showOverlay: showOverlay,
			// It is always there now, so this only chooses which tab of it you
			// are looking at.
			reveal: (id) => { if (id) show(id); },
			// What it is called, derived rather than stored: a text overlay is
			// the line it prints. Nothing anywhere holds a name for it.
			name: (text) => {
				const t = String(text || '').trim();
				box.querySelector('.mj-osd-panel-name').textContent =
					t ? (t.length > 24 ? t.slice(0, 23) + '…' : t) : 'Overlay';
			},
			// Nine cells that are the nine anchors, in the arrangement they
			// name. It writes the anchor row; the row remains the truth.
			pad: (held, into, pushNow) => {
				const wrap = el('div', 'mj-osd-pad-wrap');
				const grid = el('div', 'mj-osd-pad');
				const cells = [];
				for (let iy = -1; iy <= 1; iy++) {
					for (let ix = -1; ix <= 1; ix++) {
						const b = el('button', 'mj-osd-cell');
						b.type = 'button';
						const nm = P.nameOf(ix, iy);
						b.title = P.sayOf(nm);
						b.setAttribute('aria-label', P.sayOf(nm));
						const bar = el('i');
						bar.style.width = (ix === 0 ? 14 : (iy === 0 ? 4 : 9)) + 'px';
						bar.style.height = (iy === 0 ? 14 : 4) + 'px';
						bar.style.margin = (iy < 0 ? '3px' : 'auto') + ' ' +
							(ix > 0 ? '3px' : 'auto') + ' ' +
							(iy > 0 ? '3px' : 'auto') + ' ' +
							(ix < 0 ? '3px' : 'auto');
						b.appendChild(bar);
						b.addEventListener('click', () => {
							held.anchor.setValue(nm);
							runVisibility();
							updateDirty();
							lightPad();
							// Resolved at press rather than captured: the pads are
							// built while the fields are, before any placer exists.
							const push = pushNow && pushNow();
							if (push) push.pushNow();
						});
						grid.appendChild(b);
						cells.push({ el: b, name: nm });
					}
				}
				function lightPad() {
					const cur = held.anchor.getValue();
					const prop = P.isProportional(cur);
					wrap.classList.toggle('mj-osd-pad-off', prop);
					for (const c of cells)
						c.el.classList.toggle('mj-osd-cell-on', !prop && c.name === cur);
				}
				// No caption: the anchor's own row sits directly beneath and is
				// labelled, so a heading here would print the same word twice.
				// The cells carry aria-labels, which is what a screen reader
				// needs from a grid of nine unlabelled buttons.
				grid.setAttribute('role', 'group');
				grid.setAttribute('aria-label', 'Anchor');
				wrap.appendChild(grid);
				const row = into || made.place.body;
				row.insertBefore(wrap, row.firstChild);
				lightPad();
				held.anchor.control.addEventListener('change', lightPad);
				return { light: lightPad };
			},
		};
	}

	// Placement is a LIVE knob, and that is the whole difference.
	//
	// It used to POST /api/v1/config on every drop, which saves and reloads —
	// and a reload was a full pipeline rebuild, so moving the overlay tore the
	// stream down and put it back. Every viewer dropped, every recording cut,
	// because a text moved sixteen pixels. Unusable, and impossible to do
	// per-pointermove at all.
	//
	// The camera now classes osd.anchor/offsetX/offsetY as live and moves the
	// region with one MPI call per attached encoder, so this pushes them the
	// way the tone sliders push theirs: POST /api/v1/image, nothing saved,
	// nothing rebuilt. The fields stage until Save like everything else on the
	// page, and abandoning the drag reverts through the same path every other
	// live knob already uses.
	// The live placement push, as a DOCUMENT rather than a query string.
	//
	// majestic takes the same nested shape /api/v1/config takes, addressed by
	// real dotted paths. The query form it replaces read a key by its LAST
	// dotted segment, so `osd.overlays.1.anchor` and `osd.overlays.2.anchor`
	// both arrived as `anchor=` and moved the same overlay — the wire format,
	// not the feature, was the ceiling on several overlays.
	//
	// An older daemon has no /api/v1/live and answers 404. That is remembered
	// once and the query form is used from then on: it can say everything a
	// single overlay needs, which is everything those builds have.
	let liveDoc = true;
	// Whether a placement override is in force on the camera that the form has
	// not saved. One flag for every overlay, because one drop clears them all.
	let osdPushed = false;
	function postLivePlace(doc) {
		osdPushed = true;
		if (liveDoc) return postLiveJson(doc);
		return postLive(legacyQuery(doc));
	}

	// The undo those pushes owe.
	//
	// A drag moves the camera on the way past — one push per pointermove — and
	// stages the numbers in the form. Leaving the page without saving therefore
	// has to put the camera back, or the controls come back at their saved
	// values while the overlay stays where it was dragged to: the same defect
	// #259 reported for the tone sliders, which revertLive() covers for
	// everything that pushes through the query endpoint.
	//
	// It cannot cover this one. That path rebuilds a query string from the
	// live fields, and a query string reads a key by its last dotted segment,
	// so it can only ever say "overlay 0". An empty anchor in the document
	// form is majestic's own word for "drop the override and go back to what is
	// saved", and it drops EVERY overlay in one call — which is exactly the
	// undo, whichever ones were dragged.
	function revertOsdPlace(force) {
		if (!osdPushed && !force) return;
		osdPushed = false;
		// The masks go with the placement: an empty list is the same "put back
		// what is saved" the empty anchor is, and both were staged by the same
		// page and are abandoned by the same act of leaving it.
		// THROUGH WHICHEVER DOOR THE PUSHES WENT. postLivePlace() falls back
		// to the query endpoint when the document form answers 404, and this
		// went on addressing the document form regardless — so on exactly the
		// cameras that needed the fallback, the undo was sent to an endpoint
		// that is not there and the overlay stayed where it had been dragged.
		if (liveDoc) {
			postLiveJson({ osd: { anchor: '', privacyMasks: '' } });
			return;
		}
		postLive(legacyQuery({ osd: { anchor: '' } }));
	}

	// The same drop, for the path a normal request cannot survive: a reload or
	// a closed tab kills the fetch with the document. Beacons carry a body, so
	// the document form travels here too.
	function beaconOsdDrop() {
		if (!osdPushed || !navigator.sendBeacon) return;
		osdPushed = false;
		try {
			// Same door as the pushes, for the same reason as revertOsdPlace.
			if (!liveDoc) {
				navigator.sendBeacon('/api/v1/image?' +
					legacyQuery({ osd: { anchor: '' } }));
				return;
			}
			navigator.sendBeacon('/api/v1/live',
				new Blob([JSON.stringify(
					{ osd: { anchor: '', privacyMasks: '' } })],
					{ type: 'application/json' }));
		} catch (e) { /* the tab is going; there is nothing to report to */ }
	}

	// The same three keys the old endpoint understood, for the fallback. posX
	// and posY are sent too: an older daemon ignores them, and one new enough
	// to have learnt the proportional override but not the document form does
	// not exist.
	function legacyQuery(doc) {
		const o = doc.osd || {};
		// An overlay above the first cannot be addressed in this form at all —
		// and a build old enough to need it has no such overlay to move. Saying
		// nothing is right; saying `anchor=` would move overlay 0.
		if (o.overlays) return '';
		// Nor can it say anything about the masks, and a document that carries
		// only those has no placement to translate. It used to fall through to
		// the line below and send a bare `anchor=`, which is majestic's word
		// for "drop the override" — so a mask drag arriving here cancelled the
		// live placement of the text beside it, once per pointermove.
		if (o.anchor === undefined && o.posX === undefined &&
			o.offsetX === undefined && o.posY === undefined &&
			o.offsetY === undefined) return '';
		const bit = (k, v) => v === undefined ? '' :
			'&' + k + '=' + encodeURIComponent(v);
		return 'anchor=' + encodeURIComponent(o.anchor === undefined ? '' : o.anchor) +
			bit('offsetX', o.offsetX) + bit('offsetY', o.offsetY) +
			bit('posX', o.posX) + bit('posY', o.posY);
	}

	// Behind the same one-in-flight queue every other live push uses, and
	// swallowing its own failures for the same reason: a move that cannot land
	// must not wedge the ones after it or interrupt the drag.
	//
	// It answers with the camera's STATUS rather than with yes or no, because
	// the one thing that has to be told apart is an endpoint that is not there
	// from one that refused this request — 0 where there was no answer at all.
	let liveJsonQueue = null;
	function postLiveJson(doc) {
		if (!liveJsonQueue) liveJsonQueue = queued(sendLiveDoc, 'docSig');
		return liveJsonQueue(doc);
	}

	// One write, its answer, and the fallback that answer may owe.
	//
	// The fallback belongs to the write that was actually SENT rather than to
	// the caller that asked for one, because the queue coalesces: ten
	// pointermoves can share one transmitted document and one promise, and a
	// fallback hung off that promise by each caller would turn a single 404
	// into a legacy write per move — the first of them carrying a position the
	// drag had already passed through. Here there is one write, so there is one
	// fallback, and it carries the document the camera was actually given.
	//
	// ONLY a 404 is the door not being there. Anything else is this camera
	// refusing this request, and a refusal is not a reason to stop using the
	// endpoint that reported it: a mask added but not yet saved is refused —
	// there is no region to move until a save creates one — and that one 500
	// used to demote the page for the rest of the visit, after which every drag
	// went out as a query the endpoint reads as "drop the override", once per
	// pointermove.
	function sendLiveDoc(d) {
		return apiFetch('/api/v1/live', {
			method: 'POST',
			credentials: 'same-origin',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(d),
		}).then((r) => {
			// The reply names the keys this camera could not preview; the rows
			// they belong to say so, rather than a control that moves and a
			// picture that does not.
			if (r.status === 200) {
				return r.json().then((j) => { noteRefused(d, j); return 200; }, () => 200);
			}
			// Anything else means the picture did NOT move, and saying nothing
			// made a failed preview look exactly like a setting with no visible
			// effect. The camera names the key it rejected in a 400's body.
			if (r.status !== 404) {
				return r.text().then((t) => { notePreviewFailed(r.status, t); return r.status; },
					() => { notePreviewFailed(r.status, ''); return r.status; });
			}
			return r.status;
		}, () => { notePreviewFailed(0, ''); return 0; }).then((status) => {
			if (status !== 404) return status;
			liveDoc = false;
			return postLive(legacyQuery(d)).then(() => status, () => status);
		});
	}

	// The placement the fields currently describe, as the document to send.
	// Whole every time: majestic installs a whole placement or none, and a
	// request naming only half of one would leave the camera to guess the rest.
	// A preview the camera did not take, said where Save's messages are: the
	// control has moved and the picture has not, and that is exactly what
	// this line is for. Named by the row's own words where the camera said
	// which key it refused.
	function notePreviewFailed(status, body) {
		const m = /\b([a-zA-Z0-9]+\.[a-zA-Z0-9.]+)\s*<\/body>/.exec(body || '');
		const f = m && state.fields.find(x => x.dot === m[1]);
		const name = f && f.p ? (f.p.querySelector('.form-label') || {}).textContent : '';
		const why = status === 401 || status === 403
			? 'the session has expired; reload the page and sign in again'
			: status === 0 ? 'the camera did not answer'
			: status === 400 ? 'the camera refused ' + (name ? '"' + name.trim() + '"' : 'a value')
			: 'the camera answered HTTP ' + status;
		flashToolbar('Not previewed: ' + why + '. The picture shows the saved settings.');
	}

	// Mark each live row this camera refused to preview, and unmark the ones it
	// took. Only rows the document named are judged: an OSD placement answer
	// says nothing about the exposure rows.
	function noteRefused(doc, reply) {
		const refused = new Set(String((reply && reply.keys) || '')
			.split(',').map(k => k.trim()).filter(Boolean));
		const named = (dot) => {
			let cur = doc;
			for (const k of dot.split('.')) {
				if (!cur || typeof cur !== 'object' || !(k in cur)) return false;
				cur = cur[k];
			}
			return true;
		};
		for (const f of state.fields) {
			if (!isLive(f) || !f.p || !named(f.dot)) continue;
			const no = refused.has(f.dot);
			let note = f.p.querySelector(':scope > .mj-nopreview');
			if (no && !note) {
				note = el('div', 'hint mj-nopreview');
				note.textContent = 'This camera cannot show it before Save.';
				f.p.appendChild(note);
			}
			if (note) note.hidden = !no;
		}
	}

	function placementDoc(held, overlay) {
		const P = window.MajesticPlace;
		const anchor = held.anchor ? held.anchor.getValue() : P.PROPORTIONAL;
		const keys = { anchor: anchor };
		if (P.isProportional(anchor)) {
			if (held.posX) keys.posX = String(held.posX.getValue());
			if (held.posY) keys.posY = String(held.posY.getValue());
		} else {
			if (held.offsetX) keys.offsetX = String(held.offsetX.getValue());
			if (held.offsetY) keys.offsetY = String(held.offsetY.getValue());
		}
		return osdPlaceDoc(overlay || 0, keys);
	}

	// Where an overlay's keys sit in the document. Overlay 0 IS the flat osd.*
	// keys — every config in the field has them there and majestic reads them
	// as the first overlay — so it has one spelling and no nesting.
	function osdPlaceDoc(overlay, keys) {
		// The mark is addressed by NAME, not by index. Its slot sits above
		// every overlay the config describes, and majestic refuses that index
		// spelled as an overlay precisely so the two cannot become one door.
		if (overlay === MARK) return { osd: { mark: keys } };
		return overlay
			? { osd: { overlays: { [String(overlay)]: keys } } }
			: { osd: keys };
	}

	// Placing the overlay by dragging it, with the picture's own edges and
	// middles as magnets — the sticky guides every layout tool has, and the
	// reason they are right here rather than free pixels: a named corner
	// survives a change of resolution, and "16 px from the left" does not mean
	// the same thing on a 1920 frame as on a 640 one.
	// See em() below: majestic's own points-to-pixels arithmetic for the
	// overlay's glyph size, as a divisor of the frame width.
	const EM_DIVISOR = 39.6;

	// WHERE THE OVERLAYS ACTUALLY ARE, ASKED OF THE CAMERA.
	//
	// The camera is the renderer: it has the font, its metrics and the padding
	// the region carries. The browser has none of those, so everything it draws
	// over the picture is an estimate — fine for a dashed stand-in nobody
	// measures against the real thing, and wrong for a box a press is tested
	// against. Drawn over a 636px preview the estimate put the clock's box
	// entirely below the clock, and a short label could not be picked up at all.
	//
	// So majestic reports each region's rectangle in its stream's own pixels
	// and this asks for it. A build without the endpoint 404s once and is never
	// asked again; the estimate is still there behind it, which is what every
	// build before this had.
	const camRects = { by: {}, ok: true, mark: null, onMark: null,
		budget: null, widths: 0, bytes: 0, onCost: null,
		// Whether the camera has answered at all this visit. Before it has,
		// "no rectangle for this overlay" is not a fact about the overlay,
		// and nothing below may draw a conclusion from it.
		known: false, sig: '', onRects: null,
		// Which request is the latest. Polls, the refresh after a drag and a
		// leaf remount overlap, and an older answer landing last would put
		// back geometry a newer one had already replaced.
		seq: 0,
		// What each stream shows of the sensor's frame, and that frame's
		// size — the route a mask takes from the main stream's pixels to
		// any other stream's. See MajesticRegion.view().
		group: null, views: null };

	// Logo files whose overlay has been cleared but not yet saved.
	//
	// Deleting the file when the cross is pressed would change the camera on
	// an unsaved edit: the config would still point at it, the load would
	// fail, and the logo would vanish from the video before anyone pressed
	// Save — which is the one thing this page does not do. So the removal is
	// staged like every other edit and the file goes when the save lands.
	// Choosing a new picture for the same overlay takes it back off the list,
	// because that upload has already overwritten the file.
	const logoBin = new Set();

	function flushLogoBin() {
		for (const n of Array.from(logoBin)) {
			apiFetch('/api/v1/osd/image?overlay=' + n,
				{ method: 'POST', credentials: 'same-origin' })
				.catch(() => {});
		}
		logoBin.clear();
	}

	function refreshOsdRects() {
		if (!camRects.ok) return Promise.resolve();
		const my = ++camRects.seq;
		return apiFetch('/api/v1/osd', { credentials: 'same-origin' })
			.then((r) => {
				// 404 is "this camera cannot say", which is a fact about the
				// build and will not change under us. Anything else is a
				// hiccup and worth asking again next tick.
				if (r.status === 404) { camRects.ok = false; return null; }
				return r.ok ? r.json() : null;
			})
			.then((j) => {
				// Overtaken: a later request has been sent, and its answer is
				// the one that describes the camera now.
				if (my !== camRects.seq) return;
				if (!j) return;
				const by = {};
				// WHICH INDEX THE MARK HAS IS THE CAMERA'S TO SAY, and whether
				// there is one at all is the only way this page can know: it
				// turns on the licence and on how many overlays are drawing,
				// and the licence is not in the schema. So the item appears
				// when the camera reports drawing it and goes when it stops —
				// which is also what makes it show up by itself a tick after a
				// second overlay is added.
				let mark = null;
				for (const o of (j.overlays || [])) {
					const f = o.frame || [], r = o.rect || [];
					if (f.length < 2 || r.length < 4) continue;
					if (o.mark) mark = o.overlay;
					(by[o.overlay] = by[o.overlay] || []).push({
						fw: f[0], fh: f[1], x: r[0], y: r[1], w: r[2], h: r[3],
					});
				}
				// WHAT THE PICTURE COSTS, counted rather than estimated.
				//
				// The camera reports one rectangle per ATTACHMENT, and two
				// outputs of the same size share one region — the glyphs are
				// sized from the width, so a snapshot inheriting the main
				// stream's size costs nothing extra. Distinct (overlay, frame)
				// pairs is therefore the region count, and the rectangles are
				// the real ones rather than a guess at what the font will
				// measure. Two bytes a pixel, and the hardware keeps two
				// buffers per region so it can draw one while the other is
				// shown.
				const seen = {};
				let bytes = 0;
				for (const o of (j.overlays || [])) {
					const f = o.frame || [], r = o.rect || [];
					if (f.length < 2 || r.length < 4) continue;
					const key = o.overlay + '@' + f[0] + 'x' + f[1];
					if (seen[key]) continue;
					seen[key] = true;
					bytes += r[2] * r[3] * 2 * 2;
				}
				const wasCost = camRects.widths + '/' + camRects.bytes;
				// How many DISTINCT frame sizes this camera draws on, which is
				// what each overlay costs in regions. Counted from the report
				// rather than from the config: two outputs of the same size
				// share a region, and only the camera knows which sizes it
				// ended up with.
				const sizes = {};
				for (const o of (j.overlays || [])) {
					const f = o.frame || [];
					if (f.length >= 2) sizes[f[0] + 'x' + f[1]] = true;
				}
				camRects.widths = Object.keys(sizes).length;
				camRects.bytes = bytes;
				camRects.budget = j.budget || null;
				camRects.group = j.group || null;
				camRects.views = j.streams || null;

				const was = camRects.mark;
				camRects.by = by;
				camRects.mark = mark;
				camRects.known = true;
				// The stand-ins are drawn from this answer — see undrawn() in
				// mountOsdText — so a change in it repaints them, and a repeat
				// of the same answer is not worth a repaint every two seconds.
				const sig = JSON.stringify([by, camRects.group, camRects.views]);
				if (sig !== camRects.sig) {
					camRects.sig = sig;
					if (camRects.onRects) camRects.onRects();
				}
				if (was !== mark && camRects.onMark) camRects.onMark();
				if (wasCost !== camRects.widths + '/' + camRects.bytes &&
					camRects.onCost) camRects.onCost();
			})
			.catch(() => {});
	}

	// The one for this overlay on the frame being shown. Matched on the frame
	// rather than on a channel number, because that is what the player knows
	// and the two streams differ in exactly that.
	// The symbolic name the mark is mounted under, resolved here to whatever
	// index this camera reports for it. Kept out of the placer so that nothing
	// which draws an overlay has to know one of them is not the operator's.
	const MARK = 'mark';

	function camRectFor(overlay, frame) {
		if (!frame || !frame.w) return null;
		if (overlay === MARK) {
			if (camRects.mark === null || camRects.mark === undefined) return null;
			overlay = camRects.mark;
		}
		const all = camRects.by[overlay];
		if (!all) return null;
		for (const r of all)
			if (r.fw === frame.w && r.fh === frame.h) return r;
		return null;
	}

	function mountOsdText(preview, held, headNote, panel, overlay, hooks) {
		const P = window.MajesticPlace;
		overlay = overlay || 0;
		hooks = hooks || {};
		const stage = preview.stage;
		// Where a press landed, so a TAP can be told from a drag: a tap on the
		// overlay brings its panel back after it has been closed, and a drag
		// must not.
		let tapFrom = null;
		// Focusable, because the arrow keys are half of what #340 asked for and
		// a keydown listener on an unfocusable element never fires. Scoped to
		// this leaf's own stage: mountOsdText is the Overlay leaf's and the
		// preview handle is per-mount.
		stage.tabIndex = 0;
		let active = true, drag = null;

		const layer = el('div', 'mj-osd-layer');
		preview.overlay.appendChild(layer);
		const guides = el('div', 'mj-osd-guides');
		layer.appendChild(guides);
		['gx-l', 'gx-c', 'gx-r'].forEach(c => guides.appendChild(el('span', 'mj-osd-g mj-osd-v ' + c)));
		['gy-t', 'gy-c', 'gy-b'].forEach(c => guides.appendChild(el('span', 'mj-osd-g mj-osd-h ' + c)));
		const ghost = el('div', 'mj-osd-ghost');
		// Hidden by VISIBILITY, not by `hidden`, and its layer stays laid out
		// even when this overlay is not the selected one — because the stand-in
		// is also how this overlay's size is measured, and a display:none box
		// measures zero. That is what lets a press on the picture find an
		// overlay that is not the one currently being dragged.
		ghost.style.visibility = 'hidden';
		layer.appendChild(ghost);
		const read = el('span', 'mj-osd-read');
		read.hidden = true;
		layer.appendChild(read);

		const catcher = el('div', 'mj-osd-catch');
		preview.overlay.appendChild(catcher);

		// No base() here, unlike the region editor. A share of the frame is
		// resolved by whichever channel is drawing it, so placing the overlay
		// needs nothing but the picture on screen — which also means it works on
		// a camera with no main resolution set, where the mask tool cannot.
		function pic() {
			const f = preview.frame();
			const w = stage.clientWidth, h = stage.clientHeight;
			if (!f || !f.w || !f.h || !w || !h) return null;
			const s = Math.min(w / f.w, h / f.h);
			return { x: (w - f.w * s) / 2, y: (h - f.h * s) / 2, w: f.w * s, h: f.h * s };
		}

		// What the overlay says, resolved here so the stand-in is the right
		// LENGTH — the thing that decides whether it fits where you are putting
		// it. It is not the camera's font and the dashes say so.
		//
		// On the CAMERA's clock, not the browser's. They are routinely hours
		// apart — this board runs Etc/GMT while the browser was +03:00 — and a
		// stand-in showing 21:57 beside a picture showing 18:57 invites exactly
		// the wrong conclusion about which one is wrong. Same source every other
		// page uses for the device's wall clock (j/pulse.cgi, once).
		let camSkewMs = 0, camOffMs = 0;
		apiFetch('j/pulse.cgi', { credentials: 'same-origin' })
			.then(r => r.json())
			.then((j) => {
				if (j && j.time_now) camSkewMs = (+j.time_now || 0) * 1000 - Date.now();
				const off = parseTzOffsetMs(j && j.utc_offset);
				if (off !== null && off !== undefined) camOffMs = off;
				paint();
			})
			.catch(() => {});

		function camNow() {
			// Shifted into UTC-reading position, so the getters below spell the
			// camera's local time rather than this browser's.
			return new Date(Date.now() + camSkewMs + camOffMs);
		}

		function shown() {
			// The mark has no line to read a name from, and falling through to
			// the generic word put "Overlay" over the panel of the one item
			// whose name is known.
			if (overlay === MARK) return 'OpenIPC';
			const t = held.template ? held.template.getValue() : '';
			const d = camNow();
			const p2 = (n) => String(n).padStart(2, '0');
			const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
				'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
			const DAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday',
				'Thursday', 'Friday', 'Saturday'];
			const h24 = d.getUTCHours();
			const map = {
				d: p2(d.getUTCDate()), e: String(d.getUTCDate()),
				m: p2(d.getUTCMonth() + 1), b: MON[d.getUTCMonth()], h: MON[d.getUTCMonth()],
				Y: String(d.getUTCFullYear()), y: p2(d.getUTCFullYear() % 100),
				H: p2(h24), M: p2(d.getUTCMinutes()), S: p2(d.getUTCSeconds()),
				I: p2(((h24 + 11) % 12) + 1), p: h24 < 12 ? 'AM' : 'PM',
				A: DAY[d.getUTCDay()], a: DAY[d.getUTCDay()].slice(0, 3),
				// The lens magnification, which this board cannot know without a
				// motor — a plausible-looking number is the honest placeholder
				// for a value whose LENGTH is all the stand-in needs.
				'@': 'x3.2', '%': '%',
			};
			const out = String(t).replace(/%[-_0]?([a-zA-Z@$%])/g,
				(m, c) => (map[c] !== undefined ? map[c] : m));
			// A logo is what the camera draws where there is one, so the
			// stand-in says so rather than reading out a template that is not
			// on the video.
			if (held.image && String(held.image.getValue() || '').trim())
				return 'Logo';
			return out || 'Overlay';
		}

		// Roughly what the camera will draw. Majestic derives the glyph size
		// from the stream width, so this tracks the same thing; it is an
		// approximation on purpose and never pretends otherwise.
		//
		// It has to be a CLOSE approximation now, which it was not. The
		// divisor is measured against what the camera actually draws: the
		// overlay's text comes out at about a 39.6th of the frame's width,
		// and the picture on screen is that frame at a different scale, so
		// the ratio holds against the picture's own width. It was 96, which
		// is 2.4x too small: the stand-in came out half the size of the text
		// it stands in for. GET /api/v1/osd reports the real rectangles and
		// is what the hit-testing uses; this is only the stand-in drawn under
		// the pointer before the camera has answered.
		//
		// That was invisible while the stand-in only appeared under a finger
		// mid-drag. It stopped being invisible when the same box became what a
		// press is tested against: drawn over the real overlays, the boxes sat
		// beside and below them, and FRONT GATE could not be picked up at all
		// because only the top edge of its box touched its text.
		function em(p) {
			const size = parseFloat(held.size ? held.size.getValue() : '1') || 1;
			return Math.max(6, osdScaleWidth(p.w, p.h) / EM_DIVISOR * size);
		}

		// The box the overlay occupies on screen, for the arithmetic below.
		//
		// The camera's own rectangle wherever it is known, and the stand-in's
		// measured size otherwise. The drag maths is built on this — where the
		// overlay is now, where a drop would put it, how far the anchor pulls
		// it — so an estimate here is an estimate in all of it. It matters most
		// for a logo, whose stand-in is a word and whose real shape is a
		// picture of no relation to it.
		const box = () => {
			const f = preview.frame();
			const cam = hooks.camRect && f ? hooks.camRect(overlay, f) : null;
			const p = pic();
			if (cam && p && f.w) {
				const k = p.w / f.w;
				return { w: cam.w * k, h: cam.h * k };
			}
			const lg = logoBox(p);
			if (lg) return lg;
			return {
				w: ghost.offsetWidth || 120,
				h: ghost.offsetHeight || 20,
			};
		};

		// A LOGO'S OWN SIZE ON SCREEN, before the camera has drawn it.
		//
		// The stand-in for a picture used to be the word "Logo" in a box the
		// size of the word — so a 240-pixel-wide picture was placed by
		// dragging a 50-pixel box, and where its far edge would land was a
		// guess until Save. The page has the picture: it decoded and
		// quantised it before sending it, and asks the camera for it back
		// after a reload. What it also has is the frame width the upload was
		// sized against, which is the whole of the camera's own scaling rule
		// — the picture is drawn at w * frame / ref on every stream, so on
		// the picture on screen it is w * p.w / ref, whichever stream that
		// is. Once the camera reports the rectangle it actually gave the
		// region, that answer wins; this is only for the gap before it.
		function logoBox(p) {
			const lg = hooks.logo && hooks.logo();
			if (!lg || !lg.w || !lg.h || !lg.ref || !p || !p.w) return null;
			const k = osdScaleWidth(p.w, p.h) / lg.ref;
			return { w: Math.max(2, lg.w * k), h: Math.max(2, lg.h * k) };
		}

		// Whether the page has to draw this overlay itself, because the
		// camera is not: a line or a picture added and not yet saved, or a
		// leaf whose switch is off. The camera's report is the only honest
		// source for "not drawn", so nothing is concluded before it has
		// answered once — and the caller says whether this overlay is one
		// that ought to be on the picture at all, since an empty index and
		// the vendor mark both have a placer and neither wants a stand-in.
		//
		// Before this the stand-in existed only under a finger: an item
		// added to the picture was invisible from the moment it was added
		// until Save, and appeared only while being dragged — so a fresh
		// logo or line could not be found on the picture to be dragged in
		// the first place.
		function undrawn() {
			if (!hooks.standIn || !hooks.standIn()) return false;
			const f = preview.frame();
			return !!f && !(hooks.camRect && hooks.camRect(overlay, f));
		}

		// What the stand-in is made of: the picture, where this overlay
		// draws one and the page holds it, and the line otherwise. The same
		// box the drag arithmetic measures — see box() — so a picture is
		// dragged by its own edges rather than by the word "Logo".
		let dressedUrl = '';
		function dress(p) {
			ghost.style.fontSize = em(p).toFixed(1) + 'px';
			const lg = hooks.logo && hooks.logo();
			const b = lg && lg.url ? logoBox(p) : null;
			if (b) {
				ghost.classList.add('mj-osd-ghost-img');
				ghost.style.width = b.w.toFixed(1) + 'px';
				ghost.style.height = b.h.toFixed(1) + 'px';
				// A data URL of the whole picture, set only when it changes:
				// a style write of a megabyte string per repaint is a
				// repaint that costs something.
				if (dressedUrl !== lg.url) {
					dressedUrl = lg.url;
					ghost.style.backgroundImage = 'url("' + lg.url + '")';
				}
				ghost.textContent = '';
				return;
			}
			if (dressedUrl) {
				dressedUrl = '';
				ghost.style.backgroundImage = '';
			}
			ghost.classList.remove('mj-osd-ghost-img');
			ghost.style.width = '';
			ghost.style.height = '';
			ghost.textContent = shown();
		}

		// The span an offset is measured against is the frame being SHOWN,
		// which is the picture on screen — not video0. That is the same reading
		// majestic takes per channel, which is why a share travels between them
		// and a pixel count does not.
		function spans(p) {
			const f = preview.frame();
			const emPx = em(p);
			return {
				w: f ? f.w : 0, h: f ? f.h : 0,
				emx: emPx * (f && p.w ? f.w / p.w : 1),
				emy: emPx * (f && p.h ? f.h / p.h : 1),
			};
		}

		// Which spelling this camera's offsets are written in. A bare non-zero
		// really is pixels and stays pixels; a bare zero carries no choice, and
		// a share is what travels between Main and Sub.
		//
		// EXCEPT WHERE THE CALLER FIXES IT, which the vendor mark does. A bare
		// offset is resolved against the channel being drawn, so pixels chosen
		// on a 2592-wide main are off the edge of a 1280-wide sub and clamp
		// into its corner: dragged to the middle of one picture, cowering in
		// the corner of the other. For an overlay that is the operator's, that
		// is their choice to make and the unit is theirs. For the mark it is
		// not a choice at all — there is no unit control, its position has to
		// hold on every output, and a share is the only spelling that does.
		function unit(axis) {
			if (hooks.unit) return hooks.unit;
			const x = P.unitOf(held.offsetX && held.offsetX.getValue());
			const y = P.unitOf(held.offsetY && held.offsetY.getValue());
			// PER AXIS, because the two fields are two settings. Picking the
			// first spelling either of them happened to hold and writing both
			// in it rewrote an axis that had not moved — a vertical offset in
			// em became a percentage because the horizontal one was, which is
			// a value the operator chose being replaced by one they did not.
			// An axis with no spelling of its own borrows the other's, since
			// there is nothing there to overwrite.
			if (axis === 'y') return y || x || P.DEFAULT_UNIT;
			return x || y || P.DEFAULT_UNIT;
		}

		// Where the overlay is now, from the fields the camera is reading.
		function current(p) {
			const a = held.anchor ? held.anchor.getValue() : P.PROPORTIONAL;
			const b = box();
			if (P.isProportional(a)) {
				return P.proportionalSpot(
					p, b,
					held.posX && held.posX.getValue(),
					held.posY && held.posY.getValue());
			}
			const sp = spans(p);
			const fx = P.toFrac(
				held.offsetX && held.offsetX.getValue(), sp.w, sp.emx);
			const fy = P.toFrac(
				held.offsetY && held.offsetY.getValue(), sp.h, sp.emy);
			return P.anchoredSpot(p, b, P.sidesOf(a), fx, fy);
		}

		// What the placement IS, at rest, in the head beside the section name.
		//
		// The parameter for this was passed and never read: the readout only
		// existed while a finger was down, so the one number worth writing on a
		// sticky note — the thing that reproduces this layout on the next
		// camera, which is what #340 was asking for — was the one number you
		// could not see. It says the mode, and in anchored mode the two offsets
		// in whatever unit they are actually written in.
		function sayPlacement() {
			// Only the selected overlay writes it. There is one note beside the
			// section name and several overlays, so an inactive one repainting
			// would state a placement for something nobody is editing.
			if (!headNote || !active) return;
			const a = held.anchor ? held.anchor.getValue() : P.PROPORTIONAL;
			if (P.isProportional(a)) {
				const px = held.posX ? held.posX.getValue() : 0;
				const py = held.posY ? held.posY.getValue() : 0;
				headNote.textContent = 'Proportional · ' + px + ' · ' + py;
				return;
			}
			const sides = P.sidesOf(a);
			const ox = held.offsetX ? held.offsetX.getValue() : '';
			const oy = held.offsetY ? held.offsetY.getValue() : '';
			headNote.textContent = P.sayOf(a) +
				(sides.x ? ' · ' + ox : '') + (sides.y ? ' · ' + oy : '');
		}

		function paint() {
			sayPlacement();
			if (panel && active) panel.name(shown());
			const p = pic();
			// The LAYER stays whenever there is a picture: an unselected
			// overlay still has to be measurable, and everything in it is
			// invisible and pointer-transparent until a drag starts. Only the
			// catcher is the selected overlay's alone.
			layer.hidden = !p;
			catcher.hidden = !active || !p;
			if (!p) return;
			dress(p);
			guides.style.left = p.x + 'px';
			guides.style.top = p.y + 'px';
			guides.style.width = p.w + 'px';
			guides.style.height = p.h + 'px';
			if (!drag) {
				// Parked where the overlay actually is, invisibly. Only the
				// drag used to position it, so at rest every stand-in sat at
				// the layer's origin — which costs nothing while nobody can
				// see it, and is wrong the moment the element's own box is
				// what a press is tested against.
				const c = current(p);
				ghost.style.left = c.x + 'px';
				ghost.style.top = c.y + 'px';
				// And SHOWN there, when the camera is not drawing this
				// overlay — dashed, because it is the page's drawing and not
				// the camera's, and without the readout and the guides,
				// which belong to a drag. Hidden otherwise: the camera's
				// rendering is on the video already and a second copy
				// beside it would be two overlays for one setting.
				const rest = undrawn();
				ghost.style.visibility = rest ? '' : 'hidden';
				ghost.classList.toggle('mj-osd-rest', rest);
				read.hidden = true;
				guides.classList.remove('mj-osd-on');
			}
		}

		// Where this overlay is on screen right now, selected or not. The same
		// two answers the drag already computes — where the placement puts it,
		// and how big the stand-in is — asked for a different reason.
		function rectOn(p) {
			// The camera's own answer where there is one, mapped from the
			// stream's pixels onto the picture on screen.
			const f = preview.frame();
			const cam = hooks.camRect && f ? hooks.camRect(overlay, f) : null;
			if (cam && f.w) {
				const k = p.w / f.w;
				return {
					x: p.x + cam.x * k, y: p.y + cam.y * k,
					w: cam.w * k, h: cam.h * k,
				};
			}
			const b = box();
			const c = current(p);
			return { x: c.x, y: c.y, w: b.w, h: b.h };
		}

		/* How much of the picture this overlay covers, for deciding between two
		 * that are both under the press. */
		function areaOn() {
			const b = box();
			return b.w * b.h;
		}

		function hitAt(pt) {
			const p = pic();
			if (!p) return false;
			const r = rectOn(p);
			// A little slack either way. Where the rectangle came from the
			// camera it is exact and this only forgives the pointer; where it
			// is still the browser's estimate it forgives the estimate too.
			const pad = Math.max(4, r.h / 4);
			return pt.x >= r.x - pad && pt.x <= r.x + r.w + pad &&
				pt.y >= r.y - pad && pt.y <= r.y + r.h + pad;
		}

		// A DRAG NEVER CHANGES THE ANCHOR.
		//
		// This reverses what shipped, and it is issue #340's own request.
		// Snapping to a named corner is what makes a placement survive a change
		// of resolution — which is why the placer this replaces re-anchored
		// under the drag — and doing it while somebody's finger is down is
		// exactly what read as the editor deciding on their behalf. The anchor
		// is chosen on the pad and nowhere else; the magnet that remains pulls
		// an offset to ZERO, which is the same help without the silent
		// reclassification.
		//
		// In proportional mode the drag writes posX/posY, so a camera that has
		// never been placed by hand keeps the coordinate system it came with.
		function place(px, py, p) {
			const a = held.anchor ? held.anchor.getValue() : P.PROPORTIONAL;
			const b = box();
			if (P.isProportional(a)) {
				const r = P.dragProportional(p, b, { x: px, y: py });
				return { prop: true, posX: r.posX, posY: r.posY };
			}
			const sides = P.sidesOf(a);
			const sp = spans(p);
			const ux = unit('x'), uy = unit('y');
			const f = P.dragWithin(p, b, sides, { x: px, y: py });
			return {
				prop: false, sides: sides, anchor: a, u: ux,
				ox: P.fromFrac(f.fx, ux, sp.w, sp.emx),
				oy: P.fromFrac(f.fy, uy, sp.h, sp.emy),
				fx: f.fx, fy: f.fy,
			};
		}

		// What the drag is about to write, as the document to push.
		function docOf(r) {
			if (r.prop)
				return osdPlaceDoc(overlay, { anchor: P.PROPORTIONAL,
					posX: String(r.posX), posY: String(r.posY) });
			const keys = { anchor: r.anchor };
			if (r.sides.x !== 0) keys.offsetX = r.ox;
			if (r.sides.y !== 0) keys.offsetY = r.oy;
			return osdPlaceDoc(overlay, keys);
		}

		function preview_(r, p) {
			const b = box();
			const g = r.prop
				? P.proportionalSpot(p, b, r.posX, r.posY)
				: P.anchoredSpot(p, b, r.sides, r.fx, r.fy);
			ghost.style.left = g.x + 'px';
			ghost.style.top = g.y + 'px';
			read.style.left = g.x + 'px';
			read.style.top = Math.max(0, g.y - 24) + 'px';
			read.innerHTML = r.prop
				? '<b>Proportional</b><span>' + r.posX + ' · ' + r.posY + '</span>'
				: '<b>' + esc(P.sayOf(r.anchor)) + '</b>' +
					(r.sides.x || r.sides.y
						? '<span>' + (r.sides.x ? r.ox : '—') + ' · ' +
							(r.sides.y ? r.oy : '—') + '</span>'
						: '');
			guides.querySelectorAll('.mj-osd-g').forEach(
				g2 => g2.classList.remove('mj-osd-lit'));
			if (r.prop) return;
			// The guide lights where the offset is zero — the magnet's whole
			// vocabulary now that it no longer moves the anchor.
			const gx = r.sides.x === -1 ? '.gx-l' : r.sides.x === 0 ? '.gx-c' : '.gx-r';
			const gy = r.sides.y === -1 ? '.gy-t' : r.sides.y === 0 ? '.gy-c' : '.gy-b';
			if (r.sides.x !== 0 && r.fx === 0)
				guides.querySelector(gx).classList.add('mj-osd-lit');
			if (r.sides.y !== 0 && r.fy === 0)
				guides.querySelector(gy).classList.add('mj-osd-lit');
		}

		const at = (e) => {
			const r = preview.overlay.getBoundingClientRect();
			return { x: e.clientX - r.left, y: e.clientY - r.top };
		};

		// Taking hold of this overlay, wherever the press came from: its own
		// catcher, or another overlay's catcher handing it over because the
		// press landed here.
		function grab(e) {
			const p = pic();
			if (!p) return;
			tapFrom = { x: e.clientX, y: e.clientY };
			ghost.style.visibility = '';
			read.hidden = false;
			guides.classList.add('mj-osd-on');
			const cur = current(p);
			const n = at(e);
			drag = { id: e.pointerId, dx: n.x - cur.x, dy: n.y - cur.y };
			try { catcher.setPointerCapture(e.pointerId); } catch (err) {}
			try { stage.focus(); } catch (err) {}
			preview_(place(cur.x, cur.y, p), p);
		}

		catcher.addEventListener('pointerdown', (e) => {
			if (e.button || drag || !active) return;
			const p = pic();
			if (!p) return;
			e.preventDefault();

			// WHAT THE PRESS LANDED ON DECIDES WHICH OVERLAY MOVES.
			//
			// The catcher covers the whole picture, so without this a press
			// anywhere drags whichever overlay happens to be selected — and
			// the only way to reach a second one was the chip row under the
			// picture. Pressing the text you want to move is the obvious
			// gesture and it did nothing, which reads as only one overlay
			// being draggable at all.
			//
			// The handover is inside one gesture: the thing under the press is
			// selected AND picked up, so it moves with the same drag rather
			// than needing a second one. It is the same rule the region editor
			// states — a region is a thing you can pick up, and what the press
			// landed on decides the gesture.
			//
			// THIS OVERLAY IS ONE OF THE THINGS UNDER THE PRESS, and has to be
			// weighed against the rest rather than simply losing to them: a
			// privacy mask is a rectangle that can cover the whole picture,
			// and without the comparison it would take every press away from
			// the very overlay it is drawn behind. Off the overlay there is
			// nothing of ours to weigh, so anything found wins — which is what
			// keeps a press on empty picture dragging the selected overlay
			// when there is nothing else there.
			const pt = at(e);
			const mine = hitAt(pt) ? areaOn() : Infinity;
			// Probed first, committed second: measuring must not move the
			// selection, so only the second call is allowed to select.
			const seen = hooks.pickAt && hooks.pickAt(pt, overlay, true);
			if (seen && seen.area < mine) {
				const other = hooks.pickAt(pt, overlay);
				if (other) { other.grab(e); return; }
			}

			grab(e);
		});

		// And the pointer says so before the press: over another overlay this
		// is a thing to pick up, not a picture to drag the selected one across.
		catcher.addEventListener('pointermove', (e) => {
			if (drag || !active) return;
			const pt = at(e);
			const mine = hitAt(pt) ? areaOn() : Infinity;
			const seen = hooks.pickAt && hooks.pickAt(pt, overlay, true);
			catcher.classList.toggle('mj-osd-pickable', !!seen && seen.area < mine);
		});

		catcher.addEventListener('pointermove', (e) => {
			if (!drag || e.pointerId !== drag.id) return;
			const p = pic();
			if (!p) return;
			const n = at(e);
			const r = place(n.x - drag.dx, n.y - drag.dy, p);
			preview_(r, p);
			// The camera follows the pointer. postLivePlace serialises and
			// swallows its own failures, so a move that cannot land does not
			// wedge the ones after it or interrupt the drag.
			const key = JSON.stringify(r.prop
				? [r.posX, r.posY] : [r.anchor, r.ox, r.oy]);
			if (key !== drag.last) {
				drag.last = key;
				postLivePlace(docOf(r));
			}
		});

		// Staged, not saved. The camera is already showing it — that happened on
		// the way here, one push per move — so all that is left is for the form
		// to agree, and for Save to mean what it means everywhere else.
		function commitTo(r) {
			if (r.prop) {
				if (held.posX) held.posX.setValue(r.posX);
				if (held.posY) held.posY.setValue(r.posY);
			} else {
				if (held.offsetX && r.sides.x !== 0) held.offsetX.setValue(r.ox);
				if (held.offsetY && r.sides.y !== 0) held.offsetY.setValue(r.oy);
			}
			runVisibility();
			updateDirty();
			postLivePlace(docOf(r));
			// The camera has just moved it, so its rectangle is stale. Asking
			// now rather than waiting out the tick keeps the next press honest.
			if (hooks.rectsChanged) hooks.rectsChanged();
		}

		function done(e, commit) {
			if (!drag || e.pointerId !== drag.id) return;
			const p = pic();
			try { catcher.releasePointerCapture(e.pointerId); } catch (err) {}
			const n = commit ? at(e) : null;
			// Where you GRABBED it, kept across the line that clears the drag.
			// Every pointermove placed the overlay at the pointer minus this,
			// and committing the raw pointer instead moved the text by the grab
			// offset at the instant you let go — so it landed somewhere the drag
			// had never shown, and the readout and the camera disagreed.
			const dx = drag.dx, dy = drag.dy;
			drag = null;
			guides.classList.remove('mj-osd-on');
			if (!n || !p) { paint(); return; }
			const moved = tapFrom &&
				(Math.abs(e.clientX - tapFrom.x) > 4 ||
				 Math.abs(e.clientY - tapFrom.y) > 4);
			tapFrom = null;
			if (!moved) { if (panel) panel.reveal(); paint(); return; }
			commitTo(place(n.x - dx, n.y - dy, p));
			paint();
		}

		// One step, exactly, repeatable — the half a mouse cannot do, and what
		// "precise" means in the request this came from. Shift for ten.
		stage.addEventListener('keydown', (e) => {
			if (!active) return;
			const k = e.key;
			if (k !== 'ArrowLeft' && k !== 'ArrowRight' &&
				k !== 'ArrowUp' && k !== 'ArrowDown') return;
			if (e.metaKey || e.ctrlKey || e.altKey) return;
			const p = pic();
			if (!p) return;
			e.preventDefault();
			const big = e.shiftKey ? 10 : 1;
			const a = held.anchor ? held.anchor.getValue() : P.PROPORTIONAL;
			const cl = (v) => Math.min(Math.max(v, -P.POS_MAX), P.POS_MAX);
			if (P.isProportional(a)) {
				const px = +(held.posX && held.posX.getValue()) || 0;
				const py = +(held.posY && held.posY.getValue()) || 0;
				const dx = k === 'ArrowLeft' ? big : k === 'ArrowRight' ? -big : 0;
				const dy = k === 'ArrowUp' ? big : k === 'ArrowDown' ? -big : 0;
				commitTo({ prop: true, posX: cl(px + dx), posY: cl(py + dy) });
				paint();
				return;
			}
			const sides = P.sidesOf(a);
			const sp = spans(p);
			/* The axis being nudged, in ITS unit. An arrow moves one axis, so
			 * writing both in one spelling rewrote the one that had not
			 * moved. */
			const horiz = k === 'ArrowLeft' || k === 'ArrowRight';
			const u = unit(horiz ? 'x' : 'y');
			const ux = unit('x'), uy = unit('y');
			const step = (u === 'px' ? 1 : 0.1) * big;
			const r = (n) => Math.round(n * 10) / 10;
			const cur = {
				ox: parseFloat(held.offsetX && held.offsetX.getValue()) || 0,
				oy: parseFloat(held.offsetY && held.offsetY.getValue()) || 0,
			};
			let ox = cur.ox, oy = cur.oy;
			if (k === 'ArrowLeft' || k === 'ArrowRight')
				ox = Math.max(0, r(ox + P.nudge(sides, 'x',
					k === 'ArrowRight' ? 1 : -1) * step));
			else
				oy = Math.max(0, r(oy + P.nudge(sides, 'y',
					k === 'ArrowDown' ? 1 : -1) * step));
			const sfx = (v) => (v === '%' ? '%' : v === 'em' ? 'em' : '');
			const sx = ox + sfx(ux), sy = oy + sfx(uy);
			commitTo({
				prop: false, sides: sides, anchor: a, u: u,
				ox: sx, oy: sy,
				fx: P.toFrac(sx, sp.w, sp.emx),
				fy: P.toFrac(sy, sp.h, sp.emy),
			});
			paint();
		});

		catcher.addEventListener('pointerup', (e) => done(e, true));
		catcher.addEventListener('pointercancel', (e) => done(e, false));

		let ro = null;
		if (window.ResizeObserver) { ro = new ResizeObserver(() => paint()); ro.observe(stage); }
		else window.addEventListener('resize', paint);
		state.liveCleanup.push(() => {
			if (ro) ro.disconnect(); else window.removeEventListener('resize', paint);
		});

		paint();
		return {
			repaint: paint,
			overlay: overlay,
			hitAt: hitAt,
			area: areaOn,
			grab: grab,
			setActive: (on) => { active = !!on; paint(); },
			// For anything that writes the placement rows directly — the anchor
			// pad, a typed offset — so the camera follows a click the same way
			// it follows a drag.
			pushNow: () => { postLivePlace(placementDoc(held, overlay)); paint(); },
		};
	}

	// WHAT AN OVERLAY SAYS: a line or a picture, and only ever one of them.
	//
	// It is CHOSEN BY DOING, not by a mode switch. The switch that stood here
	// was a second row of segmented buttons under the tab strip — two rows of
	// the same control doing two unrelated jobs — and it had a state you could
	// be in with nothing in it: Picture selected, no picture, an empty panel.
	//
	// One button instead, on the thing it changes: from text, "Use a picture
	// instead" opens the chooser, and the overlay only becomes a picture if one
	// is actually chosen — a cancelled chooser leaves it exactly as it was,
	// which a mode switch cannot promise. From a picture, "Use text instead"
	// goes back. The overlay is a picture exactly when it has one, which is the
	// same rule the daemon, the item list and the stand-in all read; nothing
	// here is a second place that answer is kept.
	//
	// `onKind` tells the caller which of the two this is, because the tab strip
	// has to drop Look for a picture: every control on it — the font, its size,
	// its weight, its outline, the plate behind the text — is about drawing
	// text, and none of it touches a bitmap the camera blits.
	function buildContent(box, held, overlay, preview, onKind, onPicture) {
		if (!held.template && !held.image) return;

		const wrap = el('div', 'mj-osd-content');
		box.insertBefore(wrap, box.firstChild);

		const logoPart = el('div');
		const textPart = el('div');
		wrap.appendChild(logoPart);
		wrap.appendChild(textPart);

		// The chip builder sits above the raw template row and drives it. The
		// row stays — hidden — so Save and the reset arrow keep working on the
		// field itself, and a build whose template this cannot parse falls back
		// to showing it rather than losing it.
		if (held.template) {
			held.template.p.hidden = true;
			buildTemplate(textPart, held.template);
		}
		// The image field is a path like osd.font is, so a firmware can ship a
		// picture and this is one way of putting one there rather than the only
		// way. Hidden and driven by the picker, on the pin-map pattern, so Save,
		// dirty tracking and the per-row reset never learn a picker exists.
		let picker = null;
		if (held.image) {
			held.image.p.hidden = true;
			picker = buildLogo(logoPart, held.image, held.template, overlay,
				preview);
			if (onPicture) picker.onPicture(onPicture);
		}

		const isLogo = () =>
			!!(held.image && String(held.image.getValue() || '').trim());

		// The one control, only where the camera can draw a picture at all.
		let swap = null;
		if (held.image) {
			swap = el('button', 'mj-osd-swap');
			swap.type = 'button';
			textPart.appendChild(swap);
			swap.addEventListener('click', () => {
				if (!isLogo()) {
					// Inside the press, which is what lets the chooser open.
					if (picker) picker.choose();
					return;
				}
				if (picker) picker.remove();
			});
			// From a picture, the way back sits with the picture's own
			// controls rather than under the text that is not being shown.
			if (picker) picker.onBack(() => {
				// An overlay that says nothing is not listed, so it would
				// vanish from under the person who just pressed it.
				if (held.template &&
					!String(held.template.getValue() || '').trim()) {
					held.template.setValue('Text');
					held.template.control.dispatchEvent(
						new Event('change', { bubbles: true }));
					runVisibility();
					updateDirty();
				}
			});
		}

		function paint() {
			const logo = isLogo();
			logoPart.hidden = !logo;
			textPart.hidden = logo;
			if (swap) swap.textContent = 'Use a picture instead…';
			if (onKind) onKind(logo);
		}

		if (held.image) held.image.control.addEventListener('change', paint);
		paint();

		// The picture the overlay draws, as the stand-in needs it: its size,
		// the frame width it was sized against, and the pixels. Null for a
		// line, and for a picture the page has not got hold of.
		return { logo: () => (picker ? picker.logo() : null) };
	}

	// A LOGO: a picture drawn into the overlay instead of a line.
	//
	// The browser decodes and quantises, and sends pixels. There is no image
	// decoder anywhere in majestic — no libpng, no stb_image — and a logo is
	// not a reason to put one on the daemon, parsing a hostile file, when the
	// browser has a decoder already and is the only place the result can be
	// shown before it is burned into a video.
	//
	// So the preview here is not a courtesy. It is the same reduction the
	// camera's overlay format forces (four bits a channel; one bit of alpha on
	// HiSilicon gen 1), applied here so that what you approve is what the
	// camera will draw — rather than a crisp picture in the page and a banded
	// one on the stream, with nowhere to see the difference until it is
	// recorded.
	function buildLogo(container, field, tplField, overlay, preview) {
		const wrap = el('div', 'mj-logo');
		container.insertBefore(wrap, container.firstChild);

		wrap.innerHTML =
			'<div class="mj-logo-head">' +
				'<span class="mj-cap">Logo</span>' +
				'<span class="mj-logo-note"></span>' +
			'</div>' +
			'<div class="mj-logo-body">' +
				'<canvas class="mj-logo-shot" hidden></canvas>' +
				'<p class="mj-logo-empty"></p>' +
			'</div>' +
			'<div class="mj-logo-acts">' +
				'<label class="mj-logo-pick">' +
					'<input type="file" accept="image/*" hidden>' +
					'<span class="mj-logo-pick-w">Choose a picture…</span>' +
				'</label>' +
				// "Use text instead", not "Remove": what it does is put the
				// overlay back to drawing its line, and naming the consequence
				// is the difference between a button you can predict and one
				// you have to try.
				'<button type="button" class="mj-logo-drop" hidden>' +
					'Use text instead</button>' +
			'</div>';

		const note = wrap.querySelector('.mj-logo-note');
		const shot = wrap.querySelector('.mj-logo-shot');
		const empty = wrap.querySelector('.mj-logo-empty');
		const input = wrap.querySelector('input[type=file]');
		const drop = wrap.querySelector('.mj-logo-drop');
		const pickWord = wrap.querySelector('.mj-logo-pick-w');
		let onBack = null;

		function say(msg, bad) {
			note.textContent = msg || '';
			note.classList.toggle('mj-logo-bad', !!bad);
		}

		// Declared ABOVE the first thing that reads them. paint() only runs
		// after this point today, but a `let` read before its declaration is a
		// ReferenceError rather than an undefined, and this file has already
		// lost a whole section of a form to exactly that.
		let drawn = false;   // the canvas holds this overlay's picture
		let asked = false;   // the camera has been asked for it
		// The picture as the stand-in on the video needs it: pixel size, the
		// frame width it is scaled against, and the pixels as a data URL.
		// Set when the camera has it — after an upload lands, or when it
		// hands one back — and cleared when the overlay stops drawing it.
		let pict = null;
		let onPicture = null;
		// WHICH PICTURE AN ANSWER IS ABOUT. The fetch, the upload and the
		// removal are all asynchronous against each other, and a reply
		// belongs to the picture that was current when it was asked for:
		// a fetch of the old picture that lands after a replacement was
		// uploaded used to paint the old pixels over the new ones and size
		// the stand-in to them, and an upload that landed after the cross
		// was pressed wrote the path back into a field just cleared. Every
		// start bumps this, every completion checks it, and a stale answer
		// is dropped on the floor.
		let gen = 0;

		function have(p) {
			pict = p;
			if (onPicture) onPicture();
		}

		function paint() {
			const has = !!String(field.getValue() || '').trim();
			drop.hidden = !has;
			// Choosing when there is nothing, replacing when there is.
			pickWord.textContent = has ? 'Replace picture…' : 'Choose a picture…';
			if (!has) {
				shot.hidden = true;
				empty.hidden = false;
				// The picture is gone, whoever took it: the button below, the
				// cross on the item row, a per-row reset, a save that put the
				// field back. Everything the picker holds of it goes with it,
				// and anything still in flight about it is disowned — a fetch
				// of it that lands now would otherwise hand the stand-in a
				// picture the overlay no longer draws, and a line added to
				// this index next would stand in as that picture.
				if (pict || drawn || asked) {
					drawn = false;
					asked = false;
					gen++;
					have(null);
				}
				// What happens if this is left empty, said honestly: it depends
				// on whether the overlay has anything else to say.
				const t = tplField ? String(tplField.getValue() || '').trim() : '';
				empty.textContent = t
					? 'No picture. The overlay draws “' +
						(t.length > 24 ? t.slice(0, 23) + '…' : t) + '”.'
					: 'No picture yet.';
				return;
			}
			// There IS one, so show it. Drawn already if it was chosen in this
			// visit; otherwise fetched, because a reload has had no visit and
			// an empty frame where a picture should be is the worst of the
			// three things this box can say.
			if (drawn) {
				shot.hidden = false;
				empty.hidden = true;
				return;
			}
			shot.hidden = true;
			empty.hidden = false;
			empty.textContent = 'Loading the picture…';
			fetchShot();
		}

		function fetchShot() {
			if (asked) return;
			asked = true;
			const my = ++gen;
			// Cleared on failure below: a transient network error left this
			// set for the life of the editor, so every later repaint refused
			// to look again and the picture stayed on its error message even
			// once the camera was answering.
			apiFetch('/api/v1/osd/image?overlay=' + overlay,
				{ credentials: 'same-origin' })
				.then((r) => {
					if (!r.ok) throw new Error('HTTP ' + r.status);
					const w = +r.headers.get('X-Osd-Width');
					const h = +r.headers.get('X-Osd-Height');
					if (!w || !h) throw new Error('no size');
					// The width the picture is scaled against, which the
					// camera keeps in the file. A file without one is drawn
					// pixel for pixel, and that is what its own width says.
					const ref = +r.headers.get('X-Osd-Ref') || w;
					return r.arrayBuffer().then(
						(b) => ({ w: w, h: h, b: b, ref: ref }));
				})
				.then(({ w, h, b, ref }) => {
					// Not this picture any more: replaced or removed while
					// the camera was answering.
					if (my !== gen) return;
					const src = new Uint8Array(b);
					if (src.length < w * h * 4) throw new Error('short');
					const ctx = shot.getContext('2d');
					shot.width = w;
					shot.height = h;
					const out = ctx.createImageData(w, h);
					// BGRA on the wire, RGBA in a canvas: the same swap the
					// upload does, in reverse.
					for (let i = 0; i < w * h * 4; i += 4) {
						out.data[i] = src[i + 2];
						out.data[i + 1] = src[i + 1];
						out.data[i + 2] = src[i];
						out.data[i + 3] = src[i + 3];
					}
					ctx.putImageData(out, 0, 0);
					drawn = true;
					have({ w: w, h: h, ref: ref, url: shot.toDataURL() });
					shot.hidden = false;
					empty.hidden = true;
					say(w + '×' + h + ' · on the camera');
				})
				.catch(() => {
					if (my !== gen) return;
					// Asked again next time. This is the difference between a
					// logo that is not there and one the camera did not answer
					// for just now, and only the second is worth retrying —
					// but the flag could not tell them apart and refused both
					// for the life of the editor.
					asked = false;
					// A path that is set and a picture that cannot be had are
					// not the same as no picture, and the box says which.
					shot.hidden = true;
					empty.hidden = false;
					empty.textContent =
						'A picture is set, but the camera could not hand it ' +
						'back. It may not be there any more.';
				});
		}

		// What the camera's overlay can carry. Four bits a channel is every
		// current part; gen 1's single alpha bit is not asked about here
		// because this page cannot know the generation — the camera applies it,
		// and a soft edge that comes out hard is the one difference between
		// this preview and the stream.
		function quantise(img) {
			const w = img.width, h = img.height;
			const c = document.createElement('canvas');
			c.width = w; c.height = h;
			const ctx = c.getContext('2d');
			ctx.drawImage(img, 0, 0);
			const d = ctx.getImageData(0, 0, w, h);
			const px = d.data;
			// (v >> 4) * 17 rather than (v >> 4) << 4: it maps the four bits
			// back over the whole range, so white stays 255 instead of 240 and
			// the preview does not read as a picture the camera has dimmed.
			for (let i = 0; i < px.length; i++)
				px[i] = (px[i] >> 4) * 17;
			ctx.putImageData(d, 0, 0);
			return { canvas: c, data: d, w: w, h: h };
		}

		// The frame the pixels are chosen for, so the camera can keep the same
		// share of every stream: it is sent with the upload as `ref` and the
		// camera scales the picture by it. The frame on screen is the one the
		// operator sized it against, so that is what is reported.
		function refWidth() {
			const f = preview && preview.frame && preview.frame();
			return f && f.w ? Math.floor(osdScaleWidth(f.w, f.h)) : 1920;
		}

		function upload(q) {
			const ref = refWidth();
			const my = ++gen;
			say('Sending ' + q.w + '×' + q.h + '…');
			return apiFetch(
				'/api/v1/osd/image?overlay=' + overlay + '&w=' + q.w +
					'&h=' + q.h + '&ref=' + ref,
				{
					method: 'POST',
					credentials: 'same-origin',
					headers: { 'Content-Type': 'application/octet-stream' },
					body: q.data.data,
				})
				.then((r) => (r.ok ? r.json() : r.text().then((t) => {
					throw new Error(t || ('HTTP ' + r.status));
				})))
				.then((j) => {
					// Overtaken: another picture was chosen, or this one
					// removed, before the camera answered. The file on the
					// camera is whichever request it took last, and that
					// request's own completion is the one that says so.
					if (my !== gen) return;
					// This upload has already overwritten the file, so a
					// removal staged earlier in this visit must not delete it.
					logoBin.delete(overlay);
					// What is on the canvas is this picture now, and the
					// camera's copy is worth asking for again if it is ever
					// wanted.
					drawn = true;
					asked = false;
					// What the canvas holds is what the camera now has, sized
					// against the frame this upload named.
					have({ w: q.w, h: q.h, ref: ref, url: shot.toDataURL() });
					// The camera decides the path; this only records it, and
					// it is a staged edit like any other until Save.
					field.setValue(j.path);
					field.control.dispatchEvent(
						new Event('change', { bubbles: true }));
					// A picture chosen is a picture asked for. This is where
					// a logo starts being drawn — "+ Logo" writes nothing
					// until one is picked — so this is where the switch that
					// draws it follows.
					drawWhatWasAdded();
					runVisibility();
					updateDirty();
					paint();
					// The camera's number, not this one's: it compresses the
					// pixels, so what lands in flash is not w*h*4 and saying
					// that would overstate the cost by a factor of fifty.
					// Only where the camera said. w*h*4 is what was SENT, and
					// the comment above says the stored file can be fifty
					// times smaller — so printing that number as the size on
					// the camera is not an estimate, it is the wrong figure
					// with a unit after it. A camera that does not report the
					// stored size gets a sentence with no size in it.
					const kb = j.stored
						? Math.max(1, Math.round(j.stored / 1024)) + ' KB · '
						: '';
					say(q.w + '×' + q.h + ' · ' + kb +
						Math.round(q.w * 100 / ref) +
						'% of the picture’s width. Press Save to draw it.');
				})
				.catch((e) => {
					if (my === gen) say('Could not send it: ' + e.message, true);
				});
		}

		input.addEventListener('change', () => {
			const file = input.files && input.files[0];
			input.value = '';
			if (!file) return;

			const img = new Image();
			const url = URL.createObjectURL(file);
			img.onload = () => {
				URL.revokeObjectURL(url);
				// Bounded by what the camera will store, and said before the
				// upload rather than refused after it: the file lands in the
				// camera's writable overlay and becomes region memory on every
				// stream carrying it.
				if (img.width > 1024 || img.height > 1024) {
					say('That picture is ' + img.width + '×' + img.height +
						'. The camera draws up to 1024 each way.', true);
					return;
				}
				if (img.width * img.height * 4 > (1 << 20)) {
					say('That picture is more than a megabyte of pixels, ' +
						'which is more than the camera will store.', true);
					return;
				}
				const q = quantise(img);
				shot.width = q.w;
				shot.height = q.h;
				shot.getContext('2d').drawImage(q.canvas, 0, 0);
				shot.hidden = false;
				empty.hidden = true;
				upload(q);
			};
			img.onerror = () => {
				URL.revokeObjectURL(url);
				say('That file is not a picture this browser can open.', true);
			};
			img.src = url;
		});

		drop.addEventListener('click', () => {
			if (onBack) setTimeout(onBack, 0);
			// The rest of what removal means — the canvas, the pixels held
			// for the stand-in, anything in flight — is done by paint() when
			// the field goes empty below, because the field can be emptied
			// from outside this picker too.
			// STAGED, like the field beside it. Deleting the file here made
			// one half of this change permanent the moment it was pressed
			// while the other half waited for Save — so leaving without
			// saving, or pressing the row's reset arrow, left a configuration
			// still naming a picture whose bytes were gone, and nothing could
			// put them back. logoBin carries the removal to Save, which is
			// where the rest of this edit lands.
			logoBin.add(overlay);
			field.setValue('');
			field.control.dispatchEvent(new Event('change', { bubbles: true }));
			shot.hidden = true;
			runVisibility();
			updateDirty();
			paint();
			const t = tplField ? String(tplField.getValue() || '') : '';
			say(t ? 'Removed. The overlay draws its text again.'
				: 'Removed. Give the overlay some text, or it draws nothing.');
		});

		field.control.addEventListener('change', paint);
		paint();

		// The two acts the kind switch above needs. `choose` has to be called
		// inside a press or the chooser will not open.
		return {
			choose: () => input.click(),
			remove: () => drop.click(),
			// Run after the picture goes, so the caller can make sure the
			// overlay still says something.
			onBack: (fn) => { onBack = fn; },
			// The picture itself, for the stand-in on the video, and a word
			// when it changes hands — the fetch lands whenever the camera
			// answers, and whoever draws from it has to be told.
			logo: () => pict,
			onPicture: (fn) => { onPicture = fn; },
		};
	}

	// The overlay's text, as pieces you can pick up.
	//
	// The template is a printf-ish string, and a wrong code in it is printed
	// as written: `AT %q END` puts "%q" on the picture where a value was meant.
	// Somebody who copied that off a forum sees the code and not why.
	//
	// So the chips are not a friendlier skin over the string. They are the only
	// version of this control that cannot produce a code the camera does not
	// know. The string stays underneath — it is how you learn what the chips did,
	// and how an expert pastes one in — but editing it directly is checked
	// before it reaches the camera.
	function buildTemplate(container, field) {
		const wrap = el('div', 'mj-tpl');
		container.insertBefore(wrap, container.firstChild);

		const row = el('div', 'mj-tpl-row');
		wrap.appendChild(row);
		// The pieces on offer, in flow under the row rather than floating over
		// it. This builder lives in the overlay panel, and the panel scrolls: a
		// list positioned on top of it is cut off at the panel's edge, which on
		// a phone left one piece of a dozen showing (#709). It is also taller
		// than the panel once every reading is offered, so there is no place
		// for a floating one to fit anyway.
		const menu = el('div', 'mj-tpl-menu');
		menu.hidden = true;
		wrap.appendChild(menu);
		const opts = el('div', 'mj-tpl-opts');
		opts.hidden = true;
		wrap.appendChild(opts);
		const raw = el('div');
		wrap.appendChild(raw);

		let parts = [];
		let open = -1;
		// Kept here rather than read off the DOM, so redrawing the chips (a
		// drag, a removal, a save) does not shut a list somebody is reading.
		let adding = false;

		// What this camera's template field says it reads decides the chips on
		// offer and what the raw box flags.
		const DIALECT = OSD_CODES.dialect(field.schema);
		const OSD_PARTS = osdParts(DIALECT);
		const KNOWN = [];
		OSD_PARTS.forEach((p) => {
			(p.opts || []).forEach(o => KNOWN.push({ id: p.id, fmt: o.fmt, shows: o.shows }));
		});
		const parse = t => OSD_CODES.parse(t, KNOWN);
		const serialize = () => parts.map(p => p.id === 'text' ? p.text : p.fmt).join('');

		function commit() {
			// The board is drawn only at the start of the line, so adding it,
			// choosing it or dragging it puts it there.
			const led = OSD_CODES.leadBoard ? OSD_CODES.leadBoard(parts, open) : null;
			if (led) { parts = led.parts; open = led.open; }
			field.setValue(serialize());
			updateDirty();
			draw();
		}

		// Anything the camera cannot print, named before it reaches the picture.
		const unknownCodes = t => OSD_CODES.unknownCodes(t, DIALECT);

		function drawRaw() {
			const t = serialize();
			const bad = unknownCodes(t);
			raw.innerHTML = '';
			const line = el('div', 'mj-tpl-rawline');
			const cap = el('span', 'mj-cap');
			cap.textContent = 'Sends';
			const code = el('code', 'mj-tpl-code');
			code.textContent = t || '(nothing)';
			const edit = el('button', 'mj-live-linkbtn');
			edit.type = 'button';
			edit.textContent = field.p.hidden ? 'Edit directly' : 'Done';
			edit.addEventListener('click', () => {
				field.p.hidden = !field.p.hidden;
				drawRaw();
				if (!field.p.hidden) field.control.focus();
			});
			line.appendChild(cap);
			line.appendChild(code);
			line.appendChild(edit);
			raw.appendChild(line);
			if (bad.length) {
				const w = el('p', 'mj-live-hint mj-md-warn');
				w.textContent = bad.join(', ') + (bad.length === 1 ? ' is not a code this camera knows' :
					' are not codes this camera knows') +
					' — ' + OSD_CODES.unknownEffect(DIALECT, bad.length > 1) + '.';
				raw.appendChild(w);
			}
			if (OSD_CODES.boardMisplaced && OSD_CODES.boardMisplaced(t)) {
				const w = el('p', 'mj-live-hint mj-md-warn');
				w.textContent = '%{plates} draws the board only at the start of the line; ' +
					'where it is now, the camera prints the newest plate as text.';
				raw.appendChild(w);
			}
		}

		function drawOpts() {
			opts.innerHTML = '';
			opts.hidden = open < 0;
			if (open < 0) return;
			const part = parts[open];
			const def = OSD_PARTS.find(p => p.id === part.id);
			if (!def) { opts.hidden = true; return; }
			const head = el('div', 'mj-live-grp-head');
			head.innerHTML = '<span class="mj-cap">' + esc(def.label) + ' reads</span>' +
				'<span class="mj-live-rule"></span>';
			opts.appendChild(head);
			if (def.free) {
				const inp = el('input', 'form-control form-control-sm');
				inp.type = 'text';
				inp.value = part.text || '';
				inp.placeholder = 'Anything you like';
				inp.addEventListener('input', () => {
					part.text = inp.value;
					field.setValue(serialize());
					updateDirty();
					drawChips();
					drawRaw();
				});
				opts.appendChild(inp);
				return;
			}
			(def.opts || []).forEach((o) => {
				const b = el('button', 'mj-tpl-opt' + (o.fmt === part.fmt ? ' mj-tpl-on' : ''));
				b.type = 'button';
				b.innerHTML = '<span class="mj-tpl-dot"></span><span>' + esc(o.shows) + '</span>' +
					'<code>' + esc(o.fmt) + '</code>';
				b.addEventListener('click', () => { part.fmt = o.fmt; commit(); });
				opts.appendChild(b);
			});
		}

		// Reordering is the ask: nobody should have to know that the date comes
		// before the time because of where %d sits in a string.
		let dragging = null;
		function onDown(e, i) {
			if (e.button) return;
			dragging = { i: i, id: e.pointerId, moved: false };
			try { e.currentTarget.setPointerCapture(e.pointerId); } catch (err) {}
		}
		function onMove(e) {
			if (!dragging || e.pointerId !== dragging.id) return;
			dragging.moved = true;
			const chips = Array.prototype.slice.call(row.querySelectorAll('.mj-tpl-chip'));
			let to = chips.length;
			for (let n = 0; n < chips.length; n++) {
				const r = chips[n].getBoundingClientRect();
				if (e.clientX < r.left + r.width / 2) { to = n; break; }
			}
			row.querySelectorAll('.mj-tpl-caret').forEach(c => c.remove());
			const caret = el('span', 'mj-tpl-caret');
			if (to >= chips.length) row.insertBefore(caret, row.querySelector('.mj-tpl-add'));
			else row.insertBefore(caret, chips[to]);
			dragging.to = to;
		}
		function onUp(e) {
			if (!dragging || e.pointerId !== dragging.id) return;
			const d = dragging;
			dragging = null;
			row.querySelectorAll('.mj-tpl-caret').forEach(c => c.remove());
			if (!d.moved || d.to === undefined) {
				open = open === d.i ? -1 : d.i;
				// One thing open under the row: a piece's choices or the list.
				if (open >= 0) setAdding(false);
				drawChips();
				drawOpts();
				return;
			}
			let to = d.to;
			if (to > d.i) to -= 1;
			if (to === d.i) { drawChips(); return; }
			const moved = parts.splice(d.i, 1)[0];
			parts.splice(to, 0, moved);
			open = -1;
			commit();
		}

		function drawChips() {
			row.innerHTML = '';
			parts.forEach((part, i) => {
				const def = OSD_PARTS.find(p => p.id === part.id) || { label: 'Text' };
				const chip = el('span', 'mj-tpl-chip' +
					(part.id === 'text' ? ' mj-tpl-lit' : '') + (i === open ? ' mj-tpl-sel' : ''));
				chip.innerHTML =
					'<span class="mj-tpl-grip"><i></i><i></i><i></i></span>' +
					'<span class="mj-tpl-k">' + esc(def.label) + '</span>' +
					'<span class="mj-tpl-v">' + esc(
						part.id === 'text' ? (part.text || '␣')
						: part.id === 'gap' ? '␣'.repeat(Math.min(6, (part.fmt || ' ').length))
						: ((def.opts || []).find(o => o.fmt === part.fmt) || {}).shows || part.fmt
					) + '</span>';
				const x = el('button', 'mj-tpl-x');
				x.type = 'button';
				x.innerHTML = '&times;';
				x.title = 'Remove';
				x.addEventListener('click', (ev) => {
					ev.stopPropagation();
					parts.splice(i, 1);
					open = -1;
					commit();
				});
				chip.appendChild(x);
				chip.addEventListener('pointerdown', (e) => {
					if (e.target.closest('.mj-tpl-x')) return;
					onDown(e, i);
				});
				chip.addEventListener('pointermove', onMove);
				chip.addEventListener('pointerup', onUp);
				chip.addEventListener('pointercancel', () => { dragging = null; });
				row.appendChild(chip);
			});

			const add = el('button', 'mj-tpl-chip mj-tpl-add' + (adding ? ' mj-tpl-sel' : ''));
			add.type = 'button';
			add.setAttribute('aria-expanded', adding ? 'true' : 'false');
			add.innerHTML = ICON.plus + '<span>Add</span>';
			add.addEventListener('click', () => { setAdding(!adding); focusAdd(); });
			row.appendChild(add);
		}

		function setAdding(v) {
			adding = v;
			if (adding && open >= 0) { open = -1; drawOpts(); }
			menu.hidden = !adding;
			drawChips();
			// A short panel scrolls; bring the list into it rather than leave
			// it opening below the fold of a box that does not look scrollable.
			if (adding && menu.scrollIntoView) menu.scrollIntoView({ block: 'nearest' });
		}

		function drawMenu() {
			OSD_PARTS.forEach((def) => {
				const b = el('button', 'mj-tpl-mi');
				b.type = 'button';
				b.innerHTML = '<span>' + esc(def.label) + '</span>' +
					'<span class="mj-tpl-mi-s">' + esc(def.free ? 'your own words'
						: def.id === 'gap' ? 'space between'
						: (def.opts[0] || {}).shows || '') + '</span>';
				b.addEventListener('click', () => {
					parts.push(def.free ? { id: 'text', text: ' ' }
						: { id: def.id, fmt: def.opts[0].fmt });
					open = parts.length - 1;
					adding = false;
					menu.hidden = true;
					commit();
				});
				menu.appendChild(b);
			});
			const hint = el('p', 'mj-tpl-mi-hint');
			// Only about the chips this camera was offered: telling an
			// older camera's owner how to use a chip it does not have
			// sends them looking for it.
			const has = id => OSD_PARTS.some(p => p.id === id);
			const words = [];
			if (has('zoom') && has('exposure'))
				words.push('Zoom needs a motorised lens and Shutter a camera that reports it; without one the camera prints x? or --ms.');
			else if (has('zoom'))
				words.push('Zoom needs a motorised lens; without one the camera prints x?.');
			if (has('own'))
				words.push('Your value shows /tmp/osd/value, or what is sent to /api/v1/osd/text/value; change the name in the line below.');
			hint.textContent = words.join(' ');
			hint.hidden = !words.length;
			menu.appendChild(hint);
			wrap.addEventListener('keydown', (e) => {
				if (e.key !== 'Escape' || !adding) return;
				e.stopPropagation();
				setAdding(false);
				focusAdd();
			});
		}

		// The redraw replaces the button that was pressed; keep the keyboard
		// where it was, without undoing the scroll that brought the list in.
		function focusAdd() {
			const a = row.querySelector('.mj-tpl-add');
			if (a) a.focus({ preventScroll: true });
		}

		function draw() { drawChips(); drawOpts(); drawRaw(); }

		// Re-read whenever the field moves under us — a save, a reset, or the
		// raw box being typed in. The field is the model; these chips are a view
		// of it, exactly as the region list is a view of the ROI field.
		function reload() {
			parts = parse(field.getValue() || '');
			if (open >= parts.length) open = -1;
			draw();
		}
		field.control.addEventListener('input', () => { parts = parse(field.getValue() || ''); draw(); });
		field.control.addEventListener('change', () => { parts = parse(field.getValue() || ''); draw(); });
		state.liveSync.push(reload);
		drawMenu();
		reload();
	}

	const isGroup = (sub) => !!(sub && sub.type === 'object' && sub.properties);

	// A section the Live leaf lifted a MINORITY of keeps its page, and says at
	// the top of it where the lifted part went. No section majestic ships today
	// is in that state — image, the one section with live knobs, is absorbed
	// whole (absorbed()) — so this is for the build that classes one exposure
	// control live. Only claims what is actually on the leaf: liveFields() is
	// the same list renderLive() mounts.
	//
	// Destination first. Led by the list of names, the note read as a
	// description of the page it was on — and a description naming six settings
	// the page did not have (#316).
	function liftedNote(sec) {
		// Press-applied keys are not dragged: the Turn row says what it does.
		const mine = liveFields().filter(f => f.section === sec && !treeOf().pressApplied(f.dot));
		if (!mine.length) return null;
		const names = mine.map(f => liveLabel(f.key, f.sub).toLowerCase());
		const list = names.length > 1
			? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1]
			: names[0];
		const p = el('p', 'mj-lifted');
		p.innerHTML = 'On the <a href="?tab=' + LIVE_ID + '">Picture</a> page, beside the ' +
			'preview: ' + esc(list) + '. They apply as you drag them.';
		return p;
	}

	// ── The IR-cut panel, on Day / Night ────────────────────────────────────
	//
	// This section's fields are pin numbers, and a pin number is the one kind
	// of setting whose page cannot show you whether it is right: the form will
	// happily hold 11 for a board that wants 8 and look identical either way.
	// So the section carries the two things the form cannot be — what the
	// current configuration already implies (passive, always on screen) and a
	// control that moves the filter and watches the picture change (active, on
	// request). The verdicts are in /a/ircut-check.js; this is only their page.
	const IRCUT = window.MajesticIrcut;
	const ircutTrack = IRCUT ? IRCUT.tracker() : null;
	let ircutSample = null;
	let ircutStats = { flips: 0, conflictS: 0 };
	let ircutBusy = false;
	// The motor driver's capability line (IRCUT.motorDriven): a filter the
	// pan/tilt chip moves has no pin to show, and without this the panel
	// said nothing moves it. null until the camera has answered, which
	// holds back only the finding a missing answer could make wrong. Asked
	// while the panel is painted, one ask at a time, and a failed one again
	// half a minute later rather than on every heartbeat.
	let ircutCaps = null, ircutCapsAsking = false, ircutCapsAt = 0;
	function askIrcutCaps() {
		if (!IRCUT || ircutCaps !== null || ircutCapsAsking ||
			Date.now() - ircutCapsAt < 30000) return;
		ircutCapsAsking = true;
		ircutCapsAt = Date.now();
		apiFetch('/ptz', { credentials: 'same-origin', cache: 'no-store' })
			.then(r => Promise.resolve(r.ok ? r.text() : '').then(t => IRCUT.motorLine(r.status, t)))
			.catch(() => null)
			.then((c) => {
				ircutCapsAsking = false;
				ircutCaps = c;
				paintFindings();
				syncTestBtn();
			});
	}

	// Subscribed once for the page rather than once per mount: main.js keeps no
	// unsubscribe, so re-subscribing on every visit to this section would leave
	// a live handler behind for each one.
	function watchIrcut() {
		if (!IRCUT || typeof mjMetricsSubscribe !== 'function') return;
		mjMetricsSubscribe((s) => {
			if (!s.ok) return;
			// The heartbeat's own sample, not a second one assembled here.
			// Which door is being watched (src) and the wait the camera is
			// currently applying (dwell) used to be read out of the raw metrics
			// on this page alone, so the Dashboard's copy of the same call had
			// neither and every finding that turns on them was decided from an
			// absence (#325). One place builds the sample now, and both pages
			// ask the same question of the same object.
			ircutSample = s;
			// The same question the Dashboard asks: a filter that does not
			// follow day/night is supposed to disagree with it, so the clock
			// behind the conflict finding must not run while it does not.
			ircutStats = ircutTrack.push(ircutSample, performance.now() / 1000,
				IRCUT.follows(nightCfg()));
			paintNightInert(ircutSample.src);
			paintFindings();
			paintMonitor(s);
		});
	}

	// Automatic day/night's live view: one sentence about what the camera is
	// doing and, where there is something continuous to watch, a chart of the
	// value with the switching bands shaded. What to show is decided in
	// ircut-check.js (monitorView, tested); this only mounts it. The chart is
	// remade when the mode or the bands change, and the superseded instance is
	// dropped from the registry.
	//
	// The block is hidden only while the camera has not answered at all. Every
	// other state — the switch off, a wired photocell, a monitor that stood
	// down — gets the sentence without the chart, because a section that
	// appears only in the configuration it is describing cannot be found from
	// any of the others (#325).
	let monChart = null;
	let monKey = '';
	function dropMonChart(MC, host) {
		if (MC) MC.dropChart(monChart);
		monChart = null;
		monKey = '';
		if (host) {
			host.innerHTML = '';
			// makeChart reserved this before it had a sample to draw; left
			// behind it is 129px of empty card under a one-line sentence.
			host.style.minHeight = '';
			host.hidden = true;
		}
	}
	// The last metric sample and when it arrived, so the sentence can be
	// re-read a second at a time between polls. The camera advances its streak
	// counter on its own schedule and the heartbeat polls on another, so a
	// countdown printed only on arrival lurches by whatever the two cadences
	// beat out — five seconds at a time, unevenly, on the board in #325.
	let monSample = null;
	let monTick = null;
	// When to project and by how much is decided in ircut-check.js, where it is
	// tested against a fake clock; this only turns the handle.
	const monClock = IRCUT.projector ? IRCUT.projector() : null;
	function retellMonitor() {
		const line = document.getElementById('mj-ircut-mon-line');
		const age = monClock && monClock.age(performance.now() / 1000);
		if (!line || !monSample || age == null) {
			// The section is gone, or the camera has stopped answering and
			// there is nothing honest left to count. Freeze on the last thing
			// it actually said.
			clearInterval(monTick);
			monTick = null;
			return;
		}
		const view = IRCUT.monitorView(nightCfg(), monSample, age, nightOpts());
		// The sentence only. Re-dealing the chart every second would push a
		// duplicate sample into it and re-render the whole plot for nothing.
		if (view) line.textContent = view.line;
	}
	function paintMonitor(s) {
		const box = document.getElementById('mj-ircut-mon');
		if (!box) return;
		const MC = window.MjCharts;
		monSample = (s.m && s.m.v) || null;
		const age = monClock
			? monClock.push(monSample, performance.now() / 1000) : 0;
		const view = IRCUT.monitorView(nightCfg(), monSample, age, nightOpts());
		if (!view) {
			box.hidden = true;
			return;
		}
		box.hidden = false;
		const line = document.getElementById('mj-ircut-mon-line');
		if (line) line.textContent = view.line;
		// Re-anchored on every sample rather than left free-running, so the
		// retell falls BETWEEN two polls instead of wherever it happened to
		// start. Free-running against a 2 s heartbeat it landed a fraction of
		// a second after each sample and said the same number twice.
		clearInterval(monTick);
		monTick = setInterval(retellMonitor, 1000);
		const host = document.getElementById('mj-ircut-mon-chart');
		if (!host) return;
		if (!view.chart || !MC) {
			dropMonChart(MC, host);
			return;
		}
		host.hidden = false;
		const key = view.mode + '|' + JSON.stringify(view.marks);
		if (!monChart || monChart.host !== host || monKey !== key) {
			// The superseded instance is unregistered, not merely abandoned:
			// every remount of this section makes a new host, and the chart
			// registry would otherwise keep each one for the life of the tab.
			MC.dropChart(monChart);
			host.innerHTML = '';
			// The dashboard's ink, read the way the dashboard reads it. A
			// hardcoded series colour is the light theme's, and a hairline
			// left at the module default is the light theme's too — both were
			// drawn as-is on this card's dark surface.
			const css = getComputedStyle(document.documentElement);
			const tok = (n, d) => (css.getPropertyValue(n) || d).trim();
			monChart = MC.makeChart(host, {
				h: 110, lo: 0, hi: null,
				colors: [tok('--st-c1', '#4c60d8')],
				grid: tok('--st-grid', '#e9ebf2'),
				marks: view.marks,
				fmt: view.mode === 'auto'
					? (x) => (x >= 10 ? String(Math.round(x)) : x.toFixed(1)) + 'x'
					: view.unit ? (x) => Math.round(x) + ' ' + view.unit
						: undefined,
			});
			monKey = key;
		}
		if (view.value != null) MC.pushChart(monChart, [view.value]);
	}

	function nightCfg() {
		return IRCUT ? IRCUT.wired(state.config)
			: (state.config && state.config.nightMode) || {};
	}
	// Whether the light sensors wait out the two delays, as this camera's
	// majestic declares it (IRCUT.sensorDwell): the status line and the
	// finding about ignored settings say what the camera does, not what the
	// newest majestic would.
	function nightOpts() {
		return { dwell: {
			pin: IRCUT.sensorDwell(state.schema, 'lightSensorPin'),
			adc: IRCUT.sensorDwell(state.schema, 'adcReadout'),
		}, adcUnit: (IRCUT.lightAdc(nightCfg(), state.schema) || {}).unit,
		ranges: IRCUT.gainRanges(state.schema) };
	}

	// The settings whose value decides what the filter test measures: which pad
	// each coil is on, whether one pad drives the filter and which level means
	// night there, and whether the daemon drives the filter at all. Narrower
	// than the map's whole set on purpose — moving the daylight sensor changes
	// nothing about a pulse, and a blocker that fires on it is one that gets
	// read past.
	const TEST_DEPENDS = [
		'nightMode.irCutPin1', 'nightMode.irCutPin2',
		'nightMode.irCutSingleInvert',
	].concat(...[1, 2, 3, 4].map((n) => ['irCutPin1', 'irCutPin2',
		'irCutSingleInvert'].map((k) => 'lens' + n + '.' + k)));
	// nightMode.irCut is in that set for one of its three values only. A
	// verdict is about what happens when the camera pulses the pads, and
	// moving day/night in or out of the job does not change that — a blocker
	// firing on manual-to-auto is one that gets read past. Whether the pads
	// are DRIVEN at all is a different matter, and it is what the blocker
	// below refuses on.
	const driveStaged = () => {
		const f = state.fields.find((x) => x.dot === 'nightMode.irCut');
		if (!f) return false;
		const was = String(state.initial['nightMode.irCut']) === 'off';
		return was !== (String(f.getValue()) === 'off');
	};
	function wiringStaged() {
		return driveStaged() ||
			state.fields.some((f) => TEST_DEPENDS.indexOf(f.dot) >= 0 &&
				f.getValue() !== state.initial[f.dot]);
	}

	// Why the button cannot run, or null. Each reason is specific: a disabled
	// control that will not say what it wants is the thing this whole panel
	// exists to stop being.
	function testBlocker() {
		const nm = nightCfg();
		// FIRST, because everything below it reads the configuration the camera
		// is running and this is the case where that is not what is on screen.
		//
		// The pin map only STAGES: it writes into the hidden fields and raises
		// the save bar, while the camera goes on driving the coils it was
		// already given. A test started now pulses the OLD pair and returns a
		// verdict about it — and the verdict is then stamped with the STAGED
		// assignment (`state.ircutTestedOn = fieldAssign()`), so syncVerdict()
		// finds nothing changed since and leaves it standing as though it
		// described what you can see.
		//
		// Measured on an hi3516ev300 wired 11 opening / 10 closing: swap the
		// two on the map, do not save, press Test — and the page answers "The
		// IR-cut filter is wired correctly" about an assignment that is
		// backwards and has never been on the camera. A wrong verdict that
		// reads as reassurance is the worst thing this panel can produce. The
		// rule was already written down for the sweep's own disabled tooltip
		// ("Set the coils by hand on the pin map, Save, then Test"); it had
		// simply never reached the button it matters most on.
		if (wiringStaged())
			return 'The wiring on the pin map has not been saved yet. This test ' +
				'moves the filter on the camera, which is still driving the coils ' +
				'it was given before — so save first, or the verdict is about the ' +
				'wiring you have just replaced.';
		if (!isNumish(nm.irCutPin1)) {
			// The test pulses the camera's own pads. A filter the motor chip
			// moves has none, and is moved only by a switch of day and night.
			// Until the camera has said which, neither sentence is said.
			if (ircutCaps === null)
				return 'No pin drives the filter. Asking the camera whether its ' +
					'motor driver does\u2026';
			if (!IRCUT.motorDriven(ircutCaps))
				return 'Nothing is connected to the filter yet, so there is nothing to test.';
			return 'The motor driver moves this filter, and this test drives only ' +
				'a filter wired to the camera\'s own pins.' + (IRCUT.follows(nm)
					? ' Switch the camera to night and back to see it move.' : '');
		}
		// The stills are camera 0's, which on a board that does not join its
		// lenses is lens 1. A filter on another lens alone would move out of
		// sight, and the verdict would be "stuck".
		if (nm.lens > 1)
			return 'This test looks through lens 1, and only lens ' + nm.lens +
				' has a filter. Switch the camera to night and back and watch ' +
				'that lens on the Live page.';
		// Parked outranks wired: the daemon refuses to move a parked filter,
		// so the test's toggle would silently do nothing and every verdict
		// would read "stuck" on a filter that is fine.
		if (IRCUT.mode(nm.irCut) === 'off')
			return 'The filter is set to off (its wiring is kept). Set ' +
				'"IR-cut filter" to manual or auto to test it.';
		if (!toBool(getDotted(state.config, 'jpeg.enabled')))
			return 'The test reads a still picture, and this camera has JPEG snapshots turned off.';
		// The switch above is the CONFIGURATION, and it is not the encoder. A
		// camera can have snapshots turned on and still have no encoder to take
		// one with — measured on an hi3516ev300 whose main stream sits below
		// the sensor's resolution with a substream beside it, which leaves no
		// hardware scaler for the MJPEG channel: jpeg.enabled true, /image.jpg
		// 503. Nothing readable answers that question in advance (the metrics
		// count requests and responses, so a camera nobody has asked looks
		// exactly like one that works), so the first press is what finds out —
		// and after it this stands here rather than the button inviting the
		// identical failure again. Cleared on arriving at this section and by
		// refresh(), so a camera that was only briefly busy is one navigation
		// or one save away from being asked again.
		//
		// The status is printed and the body is QUOTED rather than asserted.
		// What came back is only probably majestic's: a proxy, a captive portal
		// or anything else in the way can answer a short error of its own, and
		// this panel must not dress that up as the camera's own diagnosis. The
		// status is the part we do know.
		if (state.ircutNoSnap) {
			const s = state.ircutNoSnap;
			return 'The test reads a still picture and this camera did not ' +
				'return one (HTTP ' + s.status + ').' +
				(s.reason ? ' The reply said: “' + s.reason + '”' : '');
		}
		// The monitor re-drives the filter on its own schedule, and a snapshot
		// taken after it had snapped the filter back would read as "it never
		// moved" — convicting a correctly wired camera. Refusing to run beats
		// running and possibly lying.
		if (toBool(nm.lightMonitor))
			return 'Automatic day/night would drive the filter back mid-test. Turn it off, ' +
				'run the test, then turn it back on.';
		return null;
	}

	// Re-reads testBlocker() against the current config and dresses the button
	// accordingly. Asked at mount, whenever the map changes, and after a save:
	// the answer goes stale the moment a save gives the camera the pins the
	// button was refusing for want of.
	function syncTestBtn() {
		const btn = document.getElementById('mj-ircut-run');
		if (!btn) return;
		const why = testBlocker();
		btn.disabled = !!why;
		btn.title = why || 'Moves the filter and compares the picture in both positions.';
		// The reason goes on the page, not only in the title. A tooltip is not
		// an explanation on a touchscreen, where there is no hover at all, and
		// a control that refuses without saying why is the thing this whole
		// panel exists to stop happening.
		const note = document.getElementById('mj-ircut-why');
		if (note) {
			note.textContent = why || '';
			note.hidden = !why;
		}
	}

	function paintFindings() {
		const box = document.getElementById('mj-ircut-findings');
		if (!box || !IRCUT) return;
		askIrcutCaps();
		const found = IRCUT.diagnose(nightCfg(), ircutSample, ircutStats, null, null, ircutCaps,
			nightOpts());
		box.innerHTML = '';
		found.forEach((f) => {
			const cls = f.level === 'danger' ? 'alert-danger'
				: f.level === 'warning' ? 'alert-warning' : 'alert-secondary';
			const d = el('div', 'alert ' + cls + ' py-2 px-3 mb-2 small');
			d.innerHTML = '<b>' + esc(f.title) + '</b> ' + esc(f.detail);
			box.appendChild(d);
		});
	}

	// The one thing a browser knows about this camera that the camera does not:
	// somebody drove the filter and watched the picture follow. The Dashboard
	// reads it to stop asking a question this has answered (#498); the rule
	// that decides whether it still means anything lives beside the finding,
	// in ircut-check's settledBy().
	//
	// 'ok' is remembered and everything else FORGETS, deliberately: a verdict
	// that found a fault must not leave a stale "fine" standing behind it, and
	// re-testing after a repair is what replaces it.
	//
	// Both ends are guarded. localStorage throws outright in some privacy
	// configurations, and a store that cannot be written is a Dashboard that
	// goes on asking — which is the right way for this to fail.
	const IRCUT_TESTED = 'mj-ircut-tested';
	function rememberTest(wiring, id) {
		try {
			if (id === 'ok') {
				localStorage.setItem(IRCUT_TESTED, JSON.stringify({
					id: id, wiring: wiring, at: Math.floor(Date.now() / 1000),
				}));
			} else {
				localStorage.removeItem(IRCUT_TESTED);
			}
		} catch (e) { /* not remembered; the banner simply asks again */ }
	}

	const IRCUT_STEP = {
		first: 'Reading the picture…',
		toggle: 'Moving the filter…',
		second: 'Reading it again…',
		// Only ever reached when the first two frames agreed, which is the one
		// case two frames cannot decide.
		again: 'The picture did not change — moving it the other way…',
		third: 'Reading it once more…',
		restore: 'Putting the filter back…',
	};

	function runIrcutTest(btn, status, result) {
		if (ircutBusy) return;
		// The filter is a physical part and the picture jumps twice while this
		// runs, which is worth a sentence before it happens rather than an
		// explanation afterwards.
		if (!confirm('Move the IR-cut filter twice and compare the picture?\n\n' +
			'The live view will flicker for a couple of seconds. The filter is ' +
			'put back where it started.')) return;

		ircutBusy = true;
		btn.disabled = true;
		result.hidden = true;
		// The heartbeat's last sample is only a fallback — probe() reads the
		// filter's position from the camera itself, because which capture is
		// the day one turns on it and a stale answer does not mis-word the
		// verdict, it inverts it.
		const start = ircutSample ? (ircutSample.ircut | 0) : 0;
		// Snapshot the wiring now, not when the probe returns: it takes seconds
		// and the map stays live throughout, so reading the fields at the end
		// would stamp the verdict with an assignment it was never measured
		// against — and syncVerdict() would then find them matching and keep a
		// stale verdict on screen.
		const testedOn = fieldAssign();
		// The wiring this run is about to measure, in the form the Dashboard
		// compares against. Captured here for the same reason as the line
		// above — the run takes seconds and the configuration underneath it is
		// live — and read from the SAVED config rather than the fields,
		// because the camera is what the probe measures and the blocker has
		// already guaranteed the two agree.
		const wiringOn = IRCUT.wiringKey(nightCfg());
		// Forgotten BEFORE the first toggle, not after the last one. From the
		// moment this run starts, the filter is being moved and no earlier
		// verdict describes a camera at rest — and if the page goes away mid
		// run neither completion handler gets to say so, leaving a "fine" in
		// the store for a filter this run may have left open. Written again at
		// the end, if the end agrees.
		rememberTest(wiringOn, null);

		IRCUT.probe({
			settleMs: 1500,
			snap: () => IRCUT.snapshot('/image.jpg'),
			state: () => apiFetch('/metrics/night?value=ircut_enabled',
				{ credentials: 'same-origin' })
				.then(r => r.ok ? r.text() : Promise.reject(new Error('HTTP ' + r.status)))
				.then(t => (+t > 0 ? 1 : 0)),
			toggle: () => apiFetch('/night/ircut', { credentials: 'same-origin' })
				.then(r => r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status))),
			wait: (ms) => new Promise(r => setTimeout(r, ms)),
			onStep: (s) => { status.textContent = IRCUT_STEP[s] || ''; },
			// Read from the SAVED config, like every other input to this test:
			// the blocker above guarantees the two agree, and the camera is what
			// the probe measures. It decides only what a stuck filter is told to
			// go and look at — with a pair assigned, the likeliest cause is a
			// one-pad board being pulsed as two rather than anything unplugged.
		}, start, { twoCoil: isNumish(nightCfg().irCutPin2) }).then((out) => {
			const v = out.verdict;
			// A test that could not put the filter back outranks whatever it
			// found: the camera is sitting in the wrong position right now, and
			// on a board that holds its filter electrically that means daylight
			// is magenta until somebody fixes it.
			const cls = out.restored === false ? 'alert-danger'
				: v.level === 'danger' ? 'alert-danger'
					: v.level === 'warning' ? 'alert-warning'
						: v.level === 'ok' ? 'alert-success' : 'alert-secondary';
			result.className = 'alert ' + cls + ' py-2 px-3 mt-2 mb-0 small';
			result.innerHTML = (out.restored === false
				? '<b>The filter could not be put back.</b> It is still in the ' +
				'position the test left it in &mdash; use the IR-cut switch on ' +
				'the Picture page to move it back. The test itself found: '
				: '') + '<b>' + esc(v.title) + '</b> ' + esc(v.detail) +
				// Said after the verdict, because it explains why the test took
				// an extra move rather than changing what it found. The camera
				// keeps a RECORD of where the filter is and cannot see it, so
				// changing which pads the coils are on leaves that record
				// describing a position reached under the old assignment. The
				// first move then went where the filter already was and nothing
				// changed; the second proved it moves and put the two back in
				// step. Worth saying because the day/night switch was wrong
				// until this ran, and would have been until a restart.
				(out.resynced
					? ' <span class="d-block mt-1">The first move changed nothing: ' +
					'the camera’s record of where the filter was did not match ' +
					'where it actually was, which is what changing the coils leaves ' +
					'behind. Moving it again proved it works and put the two back in ' +
					'step, so day and night are the right way round from now on.</span>'
					: '');
			result.hidden = false;
			// What the Dashboard is owed: this filter has been driven and the
			// picture followed, so the suspicion it raises from the picture
			// alone has been answered (#498).
			//
			// A failed restore is NOT an answer, whatever the verdict says
			// about the wiring: the filter is sitting in the position the test
			// left it in, so if that is open the picture is magenta because
			// the filter really is open right now. Remembering "fine" there
			// would silence the one accusation that is true.
			rememberTest(wiringOn, out.restored === false ? null : v.id);
			state.ircutTestedOn = testedOn;
			// Edited while the probe ran: the verdict describes wiring that is
			// no longer on screen, so it goes straight back out.
			syncVerdict();
		}).catch((e) => {
			result.className = 'alert alert-danger py-2 px-3 mt-2 mb-0 small';
			// A test that could not finish reports that it could not finish. It
			// must never fall through to a verdict — half a measurement is not
			// evidence about the filter.
			// Where the filter is, said only as far as it is known. A run that
			// drove nothing left it alone and can say so. A run that drove it
			// and then failed cannot: the restore is skipped on an even number
			// of moves because the camera's RECORD is back where it began, and
			// in the out-of-step case that record was the thing that was wrong
			// — the filter really can be in the opposite position. Promising
			// otherwise is how somebody walks away from a camera that has been
			// left magenta.
			result.textContent = 'The test could not finish: ' +
				(e && e.message ? e.message : e) + '. ' +
				(e && e.moves ? 'It had already started moving the filter, so ' +
					'that may not be where it was — the picture says which, and ' +
					'the IR-cut switch on the Picture page moves it back.'
					: 'The filter was not moved.');
			result.hidden = false;
			// A camera that cannot take a still cannot run this test at all, so
			// the refusal is remembered and the button says it instead of
			// standing ready to fail the same way on the next press. Both
			// halves are kept: the status, which is a fact about the exchange,
			// and the body, which is only probably the camera's. `reason` is
			// absent where refusal() could not reduce the body to one plain
			// sentence, and the wording above drops the quotation with it.
			if (e && e.snapshot) {
				state.ircutNoSnap = { status: e.status, reason: e.reason || null };
			}
			// Half a measurement is not evidence about the filter, so it is
			// not evidence for the Dashboard either — and a run that stopped
			// part way may have left the filter moved. Any earlier answer for
			// this wiring goes with it.
			rememberTest(wiringOn, null);
			state.ircutTestedOn = testedOn;
			// Edited while the probe ran: the verdict describes wiring that is
			// no longer on screen, so it goes straight back out.
			syncVerdict();
		}).finally(() => {
			ircutBusy = false;
			// Re-asked rather than re-enabled. A run that has just found out the
			// camera cannot take a still has made the button unavailable, and a
			// bare `disabled = false` here would hand it straight back with the
			// reason printed underneath it — the one shape this panel is built
			// to avoid.
			status.textContent = '';
			syncTestBtn();
		});
	}

	// The wiring pins, by the name majestic's config gives them. Numbers
	// are plain running integers everywhere in the UI — the same 11 that goes
	// into nightMode.irCutPin1 and the same 11 the wiki's GPIO table lists. The
	// kernel's bank_pin spelling is deliberately never shown: a second
	// numbering nobody can map onto the one they have to type is worse than the
	// harder one alone.
	const PIN_KEYS = ['irCutPin1', 'irCutPin2', 'backlightPin', 'lightSensorPin',
		'whiteLightPin'];
	// The lenses this camera can give a filter of their own, by number; none on
	// a camera with one lens. Their coils are roles on the same map, under the
	// key the configuration spells: "lens2.irCutPin1".
	function filterLenses() {
		return treeOf().homedAt('nightMode').filter((sec) => /^lens[1-9]$/.test(sec))
			.map((sec) => Number(sec.slice(4))).sort((a, b) => a - b);
	}
	function mapKeys() {
		return PIN_KEYS.concat(...filterLenses().map((n) =>
			['lens' + n + '.irCutPin1', 'lens' + n + '.irCutPin2']));
	}
	// Where a role is kept: Day / Night's own keys are named bare.
	const pinDot = (k) => (k.indexOf('.') < 0 ? 'nightMode.' + k : k);
	const PIN_DOTS = {};
	PIN_KEYS.forEach((k) => { PIN_DOTS[pinDot(k)] = 1; });

	// The polarity of a pad is a fact about how the board is wired, and the map
	// is where wiring lives — so these ride the pin-map pattern too: real
	// fields, rendered hidden, driven by a chip on the role they belong to.
	// Between them they carried 375 characters of hint explaining WHEN the
	// setting applies; the chip's presence says it instead (#325).
	const POLARITY = {
		irCutPin1: 'irCutSingleInvert',
		backlightPin: 'backlightInvert',
		lightSensorPin: 'lightSensorInvert',
		whiteLightPin: 'whiteLightInvert',
	};
	// Derived from mj-tree's list rather than restated here, so the invariant
	// in tests/tree.test.js is checking the set this page actually hides.
	const MAP_DOTS = {};
	((TREE && TREE.mapDriven('nightMode')) || []).forEach((k) => {
		MAP_DOTS['nightMode.' + k] = 1;
	});
	for (let n = 1; n <= 9; n++) {
		((TREE && TREE.mapDriven('lens' + n)) || []).forEach((k) => {
			MAP_DOTS['lens' + n + '.' + k] = 1;
		});
	}
	// Angles the schema marks as lines of twilight (x-twilight) are drawn on
	// the strip sun-panel.js mounts rather than as bare sliders, and render
	// hidden the way the pins do. Only where the strip can actually be drawn:
	// its modules are on the page, and the section carries the night line the
	// strip is built around -- otherwise they are ordinary rows, never rows
	// nothing can reach.
	const SUN_MODULES = typeof window.MajesticSunPanel === 'object' &&
		typeof window.MajesticSunPlace === 'object';
	function twilightHidden(dot, sub) {
		if (!SUN_MODULES || !sub || !sub['x-twilight']) return false;
		const section = dot.slice(0, dot.lastIndexOf('.'));
		const props = getDotted(state.schema.properties, section.split('.').join('.properties.'));
		const own = (props && props.properties) || {};
		return Object.keys(own).some((k) => own[k] && own[k]['x-twilight'] === 'night' &&
			!EXCLUDE.has(section + '.' + k) && !!window.MajesticSunPanel.scale(own[k]));
	}

	function pinField(key) {
		const dot = pinDot(key);
		return state.fields.filter((f) => f.dot === dot)[0];
	}

	// The finds of a hunt over several lenses, staged in the fields they belong
	// to: Day / Night's own where one pair moves every lens, each lens's
	// otherwise. Answers what to say about it. A find with no field to go in is
	// said, never dropped.
	function stageLenses(finds, count, map) {
		const S = window.MajesticIrcutScan;
		const out = S.assign(finds, count, state.config);
		const lost = [];
		Object.keys(out).forEach((sec) => {
			Object.keys(out[sec]).forEach((key) => {
				const v = out[sec][key];
				const f = state.fields.filter((x) => x.dot === sec + '.' + key)[0];
				if (!f) {
					if (v !== null && lost.indexOf(sec) < 0) lost.push(sec);
					return;
				}
				if (key === 'irCutSingleInvert') f.setValue(v === true ? 'true' : 'false');
				else f.setValue(v === null ? '' : String(v));
			});
		});
		if (map) {
			const a = {};
			mapKeys().forEach((k) => {
				const f = pinField(k), v = f ? f.getValue() : null;
				if (isNumish(v)) a[k] = Number(v);
			});
			map.set(a);
		}
		runVisibility();
		updateDirty();
		return lost.length
			? 'This page has no field for ' + lost.map((s) =>
				s.replace(/^lens/, 'lens ')).join(' and ') +
				', so its pins were not filled in.'
			: 'The pins are filled in above and <b>nothing is saved yet</b>. ' +
				'Press Save to keep them.';
	}

	// A one-pin filter's polarity, from the pin hunt's measurement, staged in
	// the hidden field the polarity chip drives -- unsaved, like the pins.
	function stageSingleInvert(on) {
		const f = pinField('irCutSingleInvert');
		if (!f) return;
		f.setValue(on ? 'true' : 'false');
		updateDirty();
	}

	// A two-state chip over one hidden boolean. It reads the field rather than
	// keeping a copy, so a save, a refresh or a per-row reset moves it without
	// anything having to remember to.
	// The caller resolves the field first and does not build a chip without
	// one, so this reads it straight: a chip that cannot write is worse than no
	// chip, because it still states a signal level. `inert` is why the polarity
	// is not in use, or '' where it is.
	function polarityChip(pol, inert) {
		const f = pinField(pol.invert);
		const b = el('button', 'mj-pol' + (inert ? ' mj-pol-off' : ''));
		b.type = 'button';
		const paint = () => {
			const on = !toBool(f.getValue());
			b.textContent = on ? pol.on : pol.off;
			b.title = inert
				? inert + ' Press to clear it.'
				: 'Press to flip: ' + (on ? pol.off : pol.on);
		};
		b.addEventListener('click', (e) => {
			// The row beneath selects the pad; flipping polarity is not that.
			e.stopPropagation();
			f.setValue(toBool(f.getValue()) ? 'false' : 'true');
			paint();
			updateDirty();
		});
		paint();
		return b;
	}

	// ── the Legacy switch ───────────────────────────────────────────────────
	//
	// Two mechanisms decide day/night and the camera runs exactly one of them:
	// a pair of raw sensor-gain thresholds, or the calibration-free automatic
	// mode. Both sets of controls used to sit on the page together, which is the
	// confusion #325 is about — the reporter filled in three automatic settings
	// their camera was ignoring, and nothing said so.
	//
	// The switch stores nothing of its own. Legacy IS in use when either
	// threshold holds a value, because that is what the camera decides on; a
	// flag beside it would be a second copy of a fact the daemon already keeps,
	// and a second copy needs an invalidation rule (#367).
	//
	// The thresholds, and only the thresholds. "Seconds between light checks"
	// is the tick period of ALL three monitors — majestic arms the automatic
	// one from it too — so hiding it with the switch took automatic mode's only
	// polling knob off the page, and left the operator reading the legacy
	// position as the one with a delay in it (#325).
	//
	// Nor the two delays. They are the automatic mode's, and also the light
	// sensor's on the ADC (which decides on the thresholds, so Legacy is on
	// there) and on a wired pin (OpenIPC/majestic#436, OpenIPC/majestic#447); hiding them with
	// the switch took them off the page on exactly the cameras that use them.
	// Their x-requires notes say when they are not in use.
	const LEGACY_KEYS = ['minThreshold', 'maxThreshold'];
	const AUTO_KEYS = ['autoNightGain', 'autoDayGain', 'autoNightLuma'];

	// ── the photocell on the ADC ────────────────────────────────────────────
	//
	// The same two thresholds, read against a photocell's voltage. What they
	// mean then is IRCUT.lightAdc's to say; this puts it on the rows. Asked of
	// the page's own controls, so an edit is followed before it is saved.
	const PHOTOCELL_KEYS = ['lightSensorPin', 'adcReadout', 'adcInvert',
		'adcChannel', 'minThreshold', 'maxThreshold'];
	function nightValue(k) {
		const f = pinField(k);
		return f ? f.getValue() : nightCfg()[k];
	}
	function photocell() {
		if (!IRCUT) return null;
		const nm = {};
		PHOTOCELL_KEYS.forEach((k) => { nm[k] = nightValue(k); });
		return IRCUT.lightAdc(nm, state.schema);
	}

	// Choices of the exposure mode only, so nothing reads them while the
	// photocell decides: what day and night go by, and its set times. They
	// come back the moment it stops deciding, holding what they held (#815).
	const SCHEDULE_KEYS = ['switchBy', 'nightFrom', 'dayFrom', 'windowMinutes'];
	// Runs after the visibleWhen pass, which has just put each of these where
	// its own rule wants it; `switchBy` has no rule and is put back here.
	function showSchedule() {
		const cell = photocell();
		const off = !!cell && cell.decides;
		SCHEDULE_KEYS.forEach((k) => {
			const f = pinField(k);
			if (!f) return;
			if (off) f.p.style.display = 'none';
			else if (!visConds(f.schema.visibleWhen).length) f.p.style.display = '';
		});
		if (state.sunPanel) state.sunPanel.repaint();
	}

	// The angles' own rule names what can ask the sun: the switching, and the
	// white lamp. With the photocell deciding, only the lamp still can.
	// Where the camera is stays on the page either way: the lamp's choice of
	// the sun is held back until it is said, and this is where to say it.
	function sunVisible(night) {
		const cell = photocell();
		if (!cell || !cell.decides) return fieldVisible({ sub: night.schema, dot: night.dot });
		return visConds(night.schema.visibleWhen).some((c) =>
			c.field !== 'switchBy' && visMatches(c, nightValue(c.field)));
	}

	// The words: the two levels' names, and the switch above them. Off the
	// ADC each row goes back to what the schema calls it.
	let photocellSaid = '';
	function paintPhotocell() {
		const cell = photocell();
		[['minThreshold', 'min'], ['maxThreshold', 'max']].forEach(([k, side]) => {
			const f = pinField(k);
			if (f) f.rename(cell && cell[side], cell ? cell.unit : '');
		});
		if (state.legacyBox) {
			const p = state.legacyBox.closest('.mj-row');
			p.querySelector('.form-label').textContent =
				cell ? 'Photocell levels' : 'Legacy settings';
			p.querySelector('.hint').textContent = cell ? legacyHint(cell) : legacyHint(null);
		}
		// The wiring list only when its row reads differently: rebuilding it on
		// every keystroke would take the focus out from under a press on it.
		const said = JSON.stringify(cell);
		if (said !== photocellSaid) {
			photocellSaid = said;
			if (state.ircutRoles) state.ircutRoles();
		}
	}
	function legacyHint(cell) {
		return cell
			? 'On: the photocell on ' + cell.input + ' is compared with the two ' +
				'levels below. Off: both are cleared, and the camera decides ' +
				'from its own exposure.'
			: 'Off: the camera decides from its own exposure. On: the older pair ' +
				'of thresholds, in raw sensor gain.';
	}

	function legacyOn() {
		return ['minThreshold', 'maxThreshold']
			.some((k) => { const f = pinField(k); return f && String(f.getValue()) !== ''; });
	}

	// Rows are shown and hidden through `style.display`, the channel visibleWhen
	// uses, not the `hidden` attribute: paintStock skips a display:none row and
	// does not skip a hidden one, so the "N of M off stock" count stays true.
	// layoutCols is deliberately NOT re-run — the deal is decided at mount and
	// on resize, and re-dealing under a toggle used to move the control being
	// edited across the fold (#189).
	function showLegacy(on) {
		AUTO_KEYS.forEach((k) => { const f = pinField(k); if (f) f.p.style.display = on ? 'none' : ''; });
		LEGACY_KEYS.forEach((k) => { const f = pinField(k); if (f) f.p.style.display = on ? '' : 'none'; });
		paintStock();
	}

	// Turning legacy OFF empties BOTH thresholds — never one. A half-pair is
	// not a lighter version of the same thing: the camera installs no monitor at
	// all and reports the same source 0 a SoC with no exposure state reports
	// (#370). Emptying rather than deleting is what makes this an ordinary
	// staged edit: they are real fields, so clearsToNull sends null in the same
	// batch, stillSet checks the removal landed, and the save bar appears just
	// as it would for a typed number.
	function stageLegacy(on) {
		if (on) return;
		['minThreshold', 'maxThreshold'].forEach((k) => {
			const f = pinField(k);
			if (f && String(f.getValue()) !== '') f.setValue('');
		});
	}

	// The row this switch belongs above: the first of the numbers it swaps, in
	// document order, whichever of the two sets is on screen.
	//
	// It used to be anchored under "Automatic day/night" instead, on the
	// reading that both are mechanism switches. That is true and it is not
	// where the control belongs: everything this switch does happens inside
	// Levels and timing, so under the other heading it sat a column away from
	// the eight rows it was swapping, and it stood between Automatic day/night
	// and the two rows #548 asked to have directly beneath it.
	//
	// Resolved from the rows rather than named, because which of the two sets
	// exists is the camera's business and the hidden one is still a row in the
	// document. A camera declaring none of them gets no switch, which is
	// right: it would govern nothing.
	function legacyAnchor() {
		const rows = LEGACY_KEYS.concat(AUTO_KEYS)
			.map(pinField).filter(Boolean).map((f) => f.p);
		if (!rows.length) return null;
		return rows.reduce((first, row) =>
			(row.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING)
				? row : first);
	}

	// The sun panel (sun-panel.js), where the twilight angles' hidden rows
	// are: where the camera is, and the strip that edits the two angles.
	// Every field it drives is found by what the schema says it is -- a line
	// of twilight (x-twilight), an axis of the camera's place (x-geo) -- never
	// by its name. The place belongs to another section and is drawn hidden
	// here, so the panel stages it like any edit and one Save carries it with
	// the rest: the batch is built by dotted path, and nothing on this page
	// compares a field's section with the one on screen.
	let tzPlaces = null;
	function mountSun(container) {
		const SUNP = window.MajesticSunPanel, PLACE = window.MajesticSunPlace;
		if (state.sunPanel) {
			state.sunPanel.destroy();
			state.sunPanel = null;
		}
		if (!SUNP || !PLACE) return;
		const tw = (line) => state.fields.find((x) => x.schema && x.schema['x-twilight'] === line) || null;
		const night = tw('night');
		if (!night || !night.p) return;
		const geo = {};
		const props = state.schema.properties || {};
		Object.keys(props).forEach((sec) => {
			const own = (props[sec] && props[sec].properties) || {};
			Object.keys(own).forEach((k) => {
				const axis = own[k] && own[k]['x-geo'];
				if (axis !== 'latitude' && axis !== 'longitude') return;
				const dot = sec + '.' + k;
				if (EXCLUDE.has(dot)) return;
				let field = state.fields.find((x) => x.dot === dot);
				if (!field) {
					field = renderField(container, dot, k, own[k], getDotted(state.config, dot), { hidden: true });
					if (!field) return;
					state.fields.push(field);
					state.initial[dot] = field.getValue();
				}
				geo[axis] = field;
			});
		});
		const form = $('#mj-settings-form');
		state.sunPanel = SUNP.mount({
			night: night,
			day: tw('day'),
			lat: geo.latitude || null,
			lon: geo.longitude || null,
			set: (field, v) => {
				if (!field) return;
				field.setValue(v);
				runVisibility();
				updateDirty();
			},
			initial: (field) => state.initial[field.dot],
			visible: () => sunVisible(night),
			onChange: (fn) => {
				if (!form) return null;
				const h = () => fn();
				form.addEventListener('input', h);
				form.addEventListener('change', h);
				return () => {
					form.removeEventListener('input', h);
					form.removeEventListener('change', h);
				};
			},
			// Asked of the camera every time, with the place on the page:
			// the times are in the camera's time zone and the arithmetic is
			// the camera's. A refused or failed ask is no report -- the panel
			// then says nothing about tonight rather than something stale.
			report: (lat, lon) => fetch('/api/v1/sun' +
				(lat === null ? '' : '?lat=' + encodeURIComponent(lat) + '&lon=' + encodeURIComponent(lon)),
			{ credentials: 'same-origin' })
				.then((r) => (r.ok ? r.json() : null)).catch(() => null),
			zone: boot.tz || '',
			// Sixteen kilobytes nobody needs until a guess is offered, and
			// fetched once per page however often the section is drawn.
			places: () => tzPlaces || (tzPlaces = new Promise((resolve) => {
				const s = document.createElement('script');
				s.src = '/a/tz-places.js';
				s.onload = () => resolve(window.MajesticTzPlaces || null);
				s.onerror = () => resolve(null);
				document.head.appendChild(s);
			})),
			P: PLACE,
		});
	}

	function mountLegacy(container) {
		const anchor = legacyAnchor();
		if (!anchor) return;
		const id = 'mjf-nightMode-legacy';
		const p = el('p', 'boolean mj-row');
		// The same shape renderField gives a boolean once its reset wrap has run:
		// label above, then the switch and its lit word together inside
		// .mj-ctl > .mj-ctl-in. Built rather than borrowed because this row has
		// no config key of its own and so no ↺ to sit beside — but it has to
		// line up with the rows around it, and hand-rolling the inner markup
		// alone left the word wrapped under the switch.
		p.innerHTML =
			'<label for="' + id + '" class="form-label">Legacy settings</label>' +
			'<span class="mj-ctl"><span class="mj-ctl-in">' +
			'<span class="form-check form-switch">' +
			'<input type="checkbox" id="' + id + '" class="form-check-input">' +
			'</span>' +
			'<span class="mj-state" aria-hidden="true"></span>' +
			'</span></span>' +
			// What the pair is compared AGAINST is not the switch's to decide:
			// with the light level read from the ADC these same two fields are
			// a photocell's levels, and the switch is named for them. The words
			// are paintPhotocell()'s, so they follow that choice as it is made.
			'<div class="hint text-secondary"></div>';
		const box = p.querySelector('input');
		const word = p.querySelector('.mj-state');
		const paint = () => {
			word.textContent = box.checked ? 'On' : 'Off';
			word.classList.toggle('mj-state-on', box.checked);
		};
		box.addEventListener('change', () => {
			paint();
			stageLegacy(box.checked);
			showLegacy(box.checked);
			// setValue() writes a control without firing its events, so the
			// x-requires notes under the automatic rows — the ones saying a
			// threshold outranks them — would still be claiming a threshold
			// that this press has just emptied. They were painted while the
			// rows were hidden and turned up stale the moment the switch
			// revealed them (#325). runVisibility() is the repaint every other
			// programmatic write on this page already pairs with updateDirty();
			// nothing in nightMode carries a visibleWhen, so it cannot fight
			// the display writes showLegacy() has just made.
			runVisibility();
			updateDirty();
		});
		box.checked = legacyOn();
		paint();
		anchor.parentNode.insertBefore(p, anchor);
		state.legacyBox = box;
		showLegacy(box.checked);
		paintPhotocell();
		// On `change` and not `input`: a level being retyped is empty for a
		// moment, and rows appearing above it would move it from under the
		// cursor. runVisibility() carries every programmatic edit.
		PHOTOCELL_KEYS.forEach((k) => {
			const f = pinField(k);
			if (f) f.control.addEventListener('change', showSchedule);
		});
	}

	// refresh() re-reads the config and pushes it into every control, so the
	// switch has to be re-derived from what came back — otherwise a save, or a
	// per-row reset of a threshold, leaves it stating the opposite of what the
	// camera now holds.
	function syncLegacy() {
		const box = state.legacyBox;
		if (!box || !document.body.contains(box)) return;
		// Re-derived, never re-fired: the change handler STAGES a clear, and a
		// refresh that replayed it would empty two thresholds the operator had
		// just saved.
		box.checked = legacyOn();
		const word = box.closest('.mj-row').querySelector('.mj-state');
		if (word) {
			word.textContent = box.checked ? 'On' : 'Off';
			word.classList.toggle('mj-state-on', box.checked);
		}
		showLegacy(box.checked);
	}

	// Day / Night has THREE mechanisms that decide the same thing, and the
	// camera picks between them by what is filled in: a daylight sensor pin
	// wins, then the pair of legacy raw thresholds, and only with neither of
	// those does the calibration-free automatic mode run. Every control for
	// all three sits on the page at once, all of them enabled, and nothing
	// said which set was live — so the reporter of #325 filled in a night gain
	// multiple and both automatic delays, watched the camera go on using a
	// threshold pair set earlier, and reported the countdown as broken. Four
	// controls were doing nothing and the page was silent about it.
	//
	// Which one is live is not inferred from the config here: the camera
	// publishes the answer and its answer is the one that matters. Fields of a
	// mechanism that is not deciding get the same note an x-requires field
	// gets, for the same reason, and deliberately NOT by hiding or disabling
	// them — the value is real, it is what is causing the surprise, and it has
	// to stay findable and clearable. Hiding it would only move the surprise.
	//
	// A daemon that declares the precedence itself (OpenIPC/majestic#314) puts
	// the note on these fields through the ordinary x-requires path, from its
	// own schema; this table then stands down for them, since two notes under
	// one control is the clutter #325 objected to. It stays for an older
	// daemon, whose schema says nothing about it.
	const NIGHT_MECH = {
		'nightMode.minThreshold': 'thresholds',
		'nightMode.maxThreshold': 'thresholds',
		'nightMode.autoNightGain': 'auto',
		'nightMode.autoDayGain': 'auto',
		'nightMode.autoNightDelay': 'auto',
		'nightMode.autoDayDelay': 'auto',
	};
	// night_mode_source, as the endpoint documents it: 0 manual, 1 GPIO
	// sensor, 2 gain thresholds, 3 ADC, 4 automatic. 0 is nothing deciding,
	// which is not a verdict about any of these, so it marks nothing.
	// 5 (the sun) and 6 (set times) are automatic mode asking something other
	// than the picture, and handing back to it whenever they cannot answer, so
	// the automatic rows stay in use and only the thresholds are outranked.
	const MECH_OF_SRC = { 1: 'sensor', 2: 'thresholds', 3: 'adc', 4: 'auto', 5: 'auto', 6: 'auto' };
	// One line each. The finding at the top of the section carries the
	// explanation and the way out; repeating a paragraph under every ignored
	// control is the wall of text the reporter of #325 objected to in the same
	// breath, and four copies of it say nothing the first did not.
	const MECH_NAMED = {
		sensor: 'the daylight sensor is deciding.',
		adc: 'the sensor pad voltage is deciding.',
		thresholds: 'the day and night thresholds are deciding.',
		auto: 'automatic mode is deciding.',
	};
	function paintNightInert(src) {
		const decides = MECH_OF_SRC[src];
		state.fields.forEach((f) => {
			const mech = NIGHT_MECH[f.dot];
			if (!mech || !f.p) return;
			let note = f.p.querySelector('.mj-night-inert');
			if (f.schema && f.schema['x-requires']) {
				if (note) note.remove();
				return;
			}
			// An empty control misleads nobody; only a filled-in one that is
			// being ignored needs saying.
			const v = f.getValue();
			// The ADC reading is compared against the thresholds, so they are
			// in use whenever it decides.
			const inUse = mech === decides || (decides === 'adc' && mech === 'thresholds');
			const set = decides && !inUse &&
				String(v === undefined || v === null ? '' : v) !== '';
			if (!set) {
				if (note) note.remove();
				return;
			}
			if (!note) {
				note = el('div', 'hint mj-requires mj-night-inert');
				f.p.appendChild(note);
			}
			note.textContent = 'Not in use — ' + MECH_NAMED[decides];
		});
	}

	// The map reports; this writes what it reports into the real fields, so the
	// save bar appears exactly as it would have for a typed number.
	function pushAssign(a) {
		mapKeys().forEach((k) => {
			const f = pinField(k);
			if (f) f.setValue(a[k] === undefined ? '' : String(a[k]));
		});
		// A daylight sensor pin outranks both switching sets, so assigning or
		// clearing one on the map decides whether six other rows are inert —
		// and setValue() fires nothing that would repaint the notes saying so.
		runVisibility();
		updateDirty();
	}

	// A pin the save cleared has to be GONE from the config, not set to
	// something: majestic stores "" in an integer as 0, and 0 is a real GPIO —
	// the wiki lists it as RESET on several boards — so a camera whose coil was
	// "not connected" ended up configured to drive pad 0, with no missing-pin
	// warning anywhere because the key was, technically, set.
	//
	// A JSON null leaf in the ordinary save batch is how that is said now:
	// majestic removes the key, in the same round trip that writes the others,
	// so there is no window in which pad 0 is configured and no second endpoint
	// to keep in step. It replaced a `j/gpio.cgi?unset=` call that edited the
	// configuration file directly, behind majestic's back, and then waited out
	// a deferred SIGHUP.
	//
	// A majestic without that fix answers 202 and does nothing, so the check
	// below is what keeps this honest — the whole point of the feature is that
	// a coil reading "not connected" is not connected, and a save that silently
	// failed to clear one would say the opposite.
	// The name the page puts on screen, never the config key: a key is a second
	// vocabulary, readable only by someone who already knows the answer, and
	// this sentence is being read by someone who does not.
	function roleName(key) {
		const m = window.MajesticIrcutMap;
		const r = m && m.rolesFor && m.rolesFor(filterLenses()).filter((x) => x.key === key)[0];
		return r ? r.label : '';
	}

	// What this field is called on screen. A Day / Night pin has a role on the
	// map — "IR-cut filter, closing coil" — which is what every sentence in
	// that panel calls it; anything else is named by the caption printed above
	// its own control, derived exactly as renderField derives it. Never the
	// dotted key: a name readable only by someone who already knows the answer
	// is not a name.
	function fieldName(f) {
		const key = f.dot.slice(f.dot.lastIndexOf('.') + 1);
		const role = f.dot.indexOf('nightMode.') === 0 ? roleName(key) : roleName(f.dot);
		return role || f.named || (f.schema && f.schema.title) || titleCase(key);
	}

	// Which of the fields this save asked the camera to REMOVE are still
	// configured afterwards. Asked of the refreshed config, so it is the
	// camera answering and not the form: an older majestic accepts a null,
	// answers 202 and ignores it, and nothing else on the page would ever say
	// that a clear did not take.
	//
	// It used to look only under nightMode and only at pins, which was right
	// while pins were the only thing that could be cleared. Once any numeric
	// field with no default could be, that shape quietly stopped covering the
	// cases it was written for — a threshold or a speaker pad whose removal
	// was ignored would have been reported as a clean save, which is the exact
	// opposite of what this exists to guarantee.
	function stillSet(cleared) {
		return (cleared || [])
			.filter((f) => isNumish(getDotted(state.config, f.dot)))
			.map(fieldName);
	}

	// The filter test's verdict names a wiring and a fix for it ("swap the two
	// coils"), so it stops being true the moment the wiring is edited — and it
	// is worst when it stays: a stale "wired backwards" tells someone to undo a
	// swap they have already made. It is remembered as the assignment it was
	// measured against and dropped as soon as that stops matching, which covers
	// a map edit, a save, a per-row reset and the scan's proposal alike (#273).
	function fieldAssign() {
		const a = {};
		mapKeys().forEach((k) => {
			const f = pinField(k);
			a[k] = f ? String(f.getValue()) : '';
		});
		return JSON.stringify(a);
	}

	function syncVerdict() {
		const r = document.getElementById('mj-ircut-result');
		if (!r || r.hidden || !state.ircutTestedOn) return;
		// This element used to be shared with the pin hunt, which meant a
		// changed assignment could hide the Stop button out from under a sweep
		// that was still driving pads. The hunt lives on the Pins page now and
		// draws into a box of its own, so this holds a verdict and nothing
		// else.
		if (state.ircutTestedOn !== fieldAssign()) {
			r.hidden = true;
			state.ircutTestedOn = null;
		}
	}

	function currentAssign() {
		const a = {};
		mapKeys().forEach((k) => {
			const v = getDotted(state.config, pinDot(k));
			if (isNumish(v)) a[k] = Number(v);
		});
		return a;
	}

	/* What the cloud connection is doing, above the switch that turns it on.
	 *
	 * Its own panel rather than the destination row's machinery, and not for
	 * want of trying to share: that lives inside the object-array control, is
	 * keyed to `outgoing.servers`, and every part of it — the four-pass join,
	 * the address corroboration, the baseline — needs a row with a URL in a
	 * saved array. IPEYE is a section with a switch and no address. What is
	 * shared is the part worth sharing: mj-outgoing.js decides the words, so
	 * the two pages call one destination one thing.
	 */
	function ipeyePanel(sec) {
		const OUT = window.MajesticOutgoing;
		if (sec !== 'ipeye' || !OUT) return null;

		const box = el('div', 'mj-dest-status mj-sec-status');
		box.hidden = true;
		const badge = el('span', 'badge mj-dest-state');
		const line = el('span', 'mj-dest-line');
		const meter = el('span', 'mj-dest-meter');
		const rate = el('span', 'mj-dest-rate');
		const spark = el('span', 'spark spark-row mj-dest-spark');
		meter.appendChild(rate);
		meter.appendChild(spark);
		const more = el('button', 'btn btn-sm btn-link mj-dest-more');
		// Inside the settings form a bare button submits it, so this one
		// would save the camera.
		more.type = 'button';
		more.textContent = 'Details';
		more.setAttribute('aria-expanded', 'false');
		box.appendChild(badge);
		box.appendChild(line);
		box.appendChild(meter);
		box.appendChild(more);

		const panel = el('div', 'mj-dest-detail');
		panel.hidden = true;
		more.addEventListener('click', () => {
			const open = panel.hidden;
			panel.hidden = !open;
			more.setAttribute('aria-expanded', open ? 'true' : 'false');
			more.textContent = open ? 'Hide' : 'Details';
		});

		const wrap = el('div', '');
		wrap.appendChild(box);
		wrap.appendChild(panel);

		let feed = null, at = 0, fails = 0, seq = 0, gone = false, sig = '';
		let prev = null, chart = null, bps = null;

		const paint = () => {
			const on = document.getElementById('ipeye.enabled');
			const want = !!on && on.checked;
			// What the camera is running is what it was last told. A switch
			// flipped and not yet saved describes an intention, and the
			// status above it does not.
			const edited = !!on &&
				String(want) !== String(state.initial['ipeye.enabled']);
			const v = OUT.verdict(feed, {
				rowEnabled: want,
				ageMs: at ? Date.now() - at : 0,
			});
			const key = [v.known, v.sev, v.badge, v.short, v.reason, edited,
				!panel.hidden].join('\u0001');
			if (key === sig) return;
			sig = key;

			box.hidden = !v.known;
			if (!v.known) return;

			const TONE = { ok: 'success', warn: 'warning', danger: 'danger' };
			badge.className =
				'badge mj-dest-state text-bg-' + (TONE[v.sev] || 'secondary');
			badge.textContent = v.badge;
			badge.hidden = v.badge === '';
			line.textContent = edited
				? v.short + ' Changed here but not saved, so the camera is ' +
					'still on the previous settings.'
				: v.short;

			panel.innerHTML = '';
			v.detail.forEach((t) => {
				const p2 = el('p', 'mj-dest-explain');
				p2.textContent = t;
				panel.appendChild(p2);
			});
			if (v.reason) {
				const why = el('p', 'mj-dest-why');
				why.textContent = v.reasonLead + ' ';
				const q = el('span', 'mj-dest-reason');
				// The camera's own words, and partly the service's: text.
				q.textContent = v.reason;
				why.appendChild(q);
				panel.appendChild(why);
			}
			const rows = OUT.facts(feed, bps);
			if (rows.length) {
				const dl = el('dl', 'mj-dest-facts');
				rows.forEach(([k, val]) => {
					const dt = el('dt', ''); dt.textContent = k;
					const dd = el('dd', ''); dd.textContent = val;
					dl.appendChild(dt); dl.appendChild(dd);
				});
				panel.appendChild(dl);
			}
			v.limits.forEach((t) => {
				const li = el('p', 'mj-dest-limits');
				li.textContent = t;
				panel.appendChild(li);
			});
			const empty = panel.childElementCount === 0;
			more.hidden = empty;
			if (empty && !panel.hidden) {
				panel.hidden = true;
				more.textContent = 'Details';
				more.setAttribute('aria-expanded', 'false');
			}
		};

		const took = (st) => {
			// Same destination, or no rate: the connector restarts its byte
			// count with each life, so a counter that went backwards is a
			// fresh one rather than a slower link.
			const same = prev && !(typeof prev.since === 'number' &&
				typeof st.sinceMs === 'number' && st.sinceMs < prev.since);
			bps = same ? OUT.rate(prev.bytes, st.txBytes, at - prev.at) : null;
			rate.textContent = bps === null ? '' : OUT.bps(bps);
			const MC = window.MjCharts;
			if (bps !== null && MC && MC.pushSpark) {
				if (!chart) {
					const ink = (getComputedStyle(document.documentElement)
						.getPropertyValue('--st-c1') || '#4c60d8').trim();
					chart = MC.makeSpark(spark, ink, 0, null, 60, 2);
				}
				MC.pushSpark(chart, bps);
			}
			if (typeof st.txBytes === 'number') {
				prev = { bytes: st.txBytes, at: at, since: st.sinceMs };
			}
		};

		const lost = () => {
			feed = null;
			prev = null;
			bps = null;
			rate.textContent = '';
			sig = '';
			paint();
		};

		const poll = () => {
			if (gone) return;
			const my = ++seq;
			apiFetch('/api/v1/outgoing.json')
				.then((r) => {
					// A fact about the build, not about this visit.
					if (r.status === 404) { gone = true; return null; }
					if (!r.ok) return Promise.reject(r.status);
					return r.json();
				})
				.then((j) => {
					if (my !== seq || j === null) return;
					const read = OUT.read(j);
					// A reply nobody can read is not a reading, and counts the
					// same as one that never came.
					if (!read) {
						if (++fails >= 2) lost();
						return;
					}
					fails = 0;
					at = Date.now();
					// Absent means the connector is not running — switched
					// off, or the pipeline is down. Silence, not a stale green.
					const st = read.byId ? read.byId.ipeye : null;
					if (!st) { lost(); return; }
					feed = st;
					took(st);
					sig = '';
					paint();
				})
				.catch(() => {
					if (my !== seq) return;
					if (++fails >= 2) lost();
				});
		};

		poll();
		const t = setInterval(poll, 2000);
		// A second clock so a countdown ticks between polls rather than
		// lurching every two seconds.
		const t1 = setInterval(paint, 1000);
		state.liveCleanup.push(() => {
			clearInterval(t);
			clearInterval(t1);
			// An answer in flight is stale on arrival.
			seq++;
		});
		return wrap;
	}

	// ------------------------------------------------------------------
	// Speaker and microphone soundcheck
	//
	// Everything on this panel is measured in the browser, from samples the
	// camera already streams. There is no level anywhere in its API, and the
	// alternative — asking a camera with 32 MB of RAM and no floating point to
	// compute one — would be paying a running cost on every camera for a page
	// almost nobody has open. The raw capture stream is already there, and
	// arithmetic over it is free here.
	//
	// The shape of the panel follows the one on Day / Night: a gate that says
	// why it cannot run, a confirmation that names what will happen in the
	// room, progress in words, and a verdict whose class carries the severity.
	// ------------------------------------------------------------------

	const AUDIO = (typeof window === 'object' && window.MajesticAudio) || null;

	// How long each half of the probe listens. The quiet reading only has to
	// establish a floor; the sound is three seconds and is measured across the
	// middle of it.
	const AUDIO_QUIET_MS = 1200;
	const AUDIO_SOUND_MS = 2400;
	const AUDIO_CLIP_S = 3;
	// Enough for the slope to be learnt and acted on twice over; the loop
	// stops as soon as a reading lands in the window, so this is a ceiling
	// rather than a duration.
	const AUDIO_TUNE_ROUNDS = 8;

	const AUDIO_STEP = {
		quiet: 'Listening to the room…',
		playing: 'Playing the test sound…',
		done: 'Working it out…',
		tune: 'Measuring, adjusting, measuring again…',
	};

	let audioBusy = false;
	// The previous (level, reading) pair, which is what lets the step be read
	// off the camera's own curve instead of guessed. Reset at the start of
	// every run, or a second run would steer by the first one's numbers.
	let prevPoint = null;

	// The capture rate the camera says it is running at, or null when it has
	// not said — which is not the same as a default. The stream carries no
	// header, so a guessed rate plays the test sound at the wrong pitch for the
	// wrong length and then measures the result as though it meant something.
	// Better to say so and test nothing.
	function audioRate() {
		const v = mjGet(state.config, 'audio.srate');
		if (v === undefined || v === null || v === '') return null;
		const n = parseInt(v, 10);
		return n > 0 ? n : null;
	}

	// What stops the test, as a sentence. Re-asked rather than remembered: the
	// two switches it reads are on this very page, and a blocker that outlived
	// the reason for it would grey the button out for the rest of the visit.
	function audioBlocker() {
		if (!AUDIO) return { blocked: true, why: 'This page is missing part of itself.' };
		const d = AUDIO.diagnose(state.config);
		if (d) return d;
		if (!audioRate())
			return {
				blocked: true,
				why:
					'This camera has not said what rate it captures at, and its audio ' +
					'stream does not carry one — so there is no way to build a test ' +
					'sound it would play correctly.',
			};
		return null;
	}

	// Reads the camera's capture stream for `ms` and measures it.
	//
	// A reader over the response body rather than a whole-body fetch: the
	// stream never ends on its own, so awaiting it would await forever. The
	// controller is aborted on the way out, which is what closes the request —
	// leaving it open costs the camera a subscriber for the life of the page.
	async function audioListen(ms, onReady) {
		const ctl = new AbortController();
		const timer = setTimeout(() => ctl.abort(), ms + 2000);
		try {
			const res = await apiFetch('/audio.pcm', {
				signal: ctl.signal, cache: 'no-store', credentials: 'same-origin',
			});
			if (!res.ok || !res.body) return null;
			const reader = res.body.getReader();
			const out = await AUDIO.listen(async () => {
				const r = await reader.read();
				return r.done ? null : r.value;
			}, ms, onReady);
			try { await reader.cancel(); } catch (e) { /* already gone */ }
			return out;
		} catch (e) {
			return null; /* a failed fetch is not a reading */
		} finally {
			clearTimeout(timer);
			ctl.abort();
		}
	}

	// Plays one burst through the camera's speaker.
	//
	// The body is raw samples at the camera's own rate — the endpoint plays
	// what it is given and parses no container, so anything else arrives as
	// noise. Rejects with what the camera said, so the verdict can repeat it:
	// it distinguishes a speaker switched off from an upgrade in progress from
	// a clip it had no memory for, and "it failed" would throw all of that away.
	async function audioPlay(seconds, rate) {
		const pcm = AUDIO.stimulus(rate, seconds);
		const res = await apiFetch('/play_audio', {
			method: 'POST',
			headers: { 'Content-Type': 'application/octet-stream' },
			credentials: 'same-origin',
			body: pcm,
		});
		if (!res.ok) {
			const said = (await res.text().catch(() => '')).trim();
			throw new Error(said || ('the camera answered ' + res.status));
		}
	}

	// Push a level without saving it, so a drag is heard as it moves. The
	// camera applies it and forgets it; Save is what keeps it.
	//
	// Says which of the three things happened rather than folding two of them
	// into null. An older camera answers 404 here, and treating that as
	// "applied" is how every later round measures the saved level and the panel
	// then recommends one that was never in force.
	async function audioPreview(key, value) {
		const body = { audio: {} };
		body.audio[key] = String(value);
		let res;
		try {
			res = await apiFetch('/api/v1/live', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				credentials: 'same-origin',
				body: JSON.stringify(body),
			});
		} catch (e) {
			return { applied: false, why: 'the camera could not be reached' };
		}
		if (!res.ok)
			return {
				applied: false,
				status: res.status,
				why: res.status === 404
					? 'this camera cannot change a level without restarting its video'
					: 'the camera answered ' + res.status,
			};
		// {"refused":N,"keys":"audio.volume, ..."} — the count alone does not
		// say it was THIS key, and another key's refusal must not abandon a run
		// whose own level went through.
		const said = await res.json().catch(() => null);
		const named = said && String(said.keys || '').indexOf('audio.' + key) >= 0;
		if (named)
			return {
				applied: false,
				refused: true,
				why: 'this camera cannot change that level while you listen',
			};
		return { applied: true };
	}

	function audioSay(box, text) {
		const s = box.querySelector('#mj-audio-status');
		if (s) s.textContent = text || '';
	}

	function audioResult(box, v) {
		const out = box.querySelector('#mj-audio-result');
		if (!out) return;
		const cls = v.severity === 'success' ? 'alert-success'
			: v.severity === 'warning' ? 'alert-warning'
			: v.severity === 'danger' ? 'alert-danger' : 'alert-secondary';
		out.className = 'alert ' + cls + ' py-2 px-3 mt-2 mb-0 small';
		out.innerHTML = '<b>' + esc(v.title) + '</b> ' + esc(v.detail || '');
		out.hidden = false;
	}

	// Whether each control can be used, and why not when it cannot. Asked at
	// mount, after every save, and at the end of every run — never computed
	// once, because the two switches it reads are fields on this same page.
	function audioSync(box) {
		const b = audioBlocker();
		const why = box.querySelector('#mj-audio-why');
		const test = box.querySelector('#mj-audio-test');
		const tune = box.querySelector('#mj-audio-tune');
		const listen = box.querySelector('#mj-audio-listen');

		// Everything the panel does needs both halves of the audio block, the
		// speaker test included: the camera brings its output up with its
		// capture, so there is no state in which one of these three buttons is
		// usable and the others are not.
		const blocked = !!(b && b.blocked);

		if (test) test.disabled = audioBusy || blocked;
		if (tune) tune.disabled = audioBusy || blocked;
		if (listen) listen.disabled = audioBusy || blocked;

		if (why) {
			why.textContent = b ? b.why : '';
			why.hidden = !b;
		}
	}

	// The speaker test, and the measurement of what came back.
	async function audioRunTest(box) {
		if (audioBusy) return;
		const rate = audioRate();
		if (!rate) return;

		if (!confirm(
			'Play a test sound through this camera\'s speaker?\n\n' +
			'It is a short tone and sweep, loud enough to hear across a room. ' +
			'Anyone near the camera will hear it.'))
			return;

		audioBusy = true;
		audioSync(box);
		box.querySelector('#mj-audio-result').hidden = true;
		let outcome = null;

		try {
			outcome = await AUDIO.probe({
				onStep: (s) => audioSay(state.audioBox || box, AUDIO_STEP[s] || ''),
				quietMs: AUDIO_QUIET_MS,
				soundMs: AUDIO_SOUND_MS,
				listen: audioListen,
				play: () => audioPlay(AUDIO_CLIP_S, rate),
			});
		} catch (e) {
			// Never a verdict from a run that did not finish: half a
			// measurement is not evidence, and a confident sentence built on
			// one is worse than no sentence at all.
			outcome = {
				severity: 'danger',
				title: 'The test did not finish.',
				detail: String((e && e.message) || e),
			};
		} finally {
			audioBusy = false;
			// The panel on the page now, not the one this run started with:
			// after navigation they are different nodes and writing to the old
			// one leaves the new one disabled with no result on it.
			const live = state.audioBox || box;
			audioSay(live, '');
			audioSync(live);
			if (outcome) audioResult(live, outcome);
		}
	}

	// Find a microphone level by measuring, adjusting and measuring again.
	//
	// Each round plays the test sound and measures the microphone WHILE it
	// plays. Measuring a silent room instead would set the level against the
	// room's own noise floor — which drives the gain up until the air
	// conditioning reads at the target, and leaves anything anyone actually
	// says clipping. The speaker is the only sound here whose loudness is
	// known, so it is the one to calibrate against, and it is also the thing
	// this camera will be asked to reproduce.
	//
	// No table of what a level means in hardware, because that differs per chip
	// and per board. The step is read off the camera's own curve between the
	// last two rounds, after a first guess that only has to be in the right
	// direction. Nothing is saved: the value lands in the field and the
	// ordinary Save button is what keeps it, so the panel never writes behind
	// the form.
	async function audioRunTune(box) {
		if (audioBusy) return;
		const field = state.fields.filter((f) => f.dot === 'audio.volume')[0];
		const rate = audioRate();
		if (!field || !rate) return;

		if (!confirm(
			'Play the test sound a few times and set the microphone level from ' +
			'what comes back?\n\n' +
			'Anyone near the camera will hear it, several times over about half ' +
			'a minute. Nothing is saved until you press Save Changes.'))
			return;

		audioBusy = true;
		audioSync(box);
		box.querySelector('#mj-audio-result').hidden = true;
		audioSay(box, AUDIO_STEP.tune);

		prevPoint = null;
		const started = parseInt(field.getValue(), 10);
		let level = isFinite(started) ? started : 50;
		// The level the newest reading was actually taken at. Staged instead of
		// `level`, because the loop computes a next value before it exits and
		// staging that would recommend a setting nothing ever measured — and it
		// can be worse than the one that was.
		let measuredAt = null;
		let last = null;
		let outcome = null;
		let previewed = false;
		// Why the loop stopped, which the closing sentence is not allowed to
		// guess at. "The dial has nothing left" and "we ran out of rounds" look
		// identical from the outside and mean opposite things to somebody
		// deciding whether to go on by hand.
		let dialStopped = false;

		try {
			for (let round = 0; round < AUDIO_TUNE_ROUNDS; round++) {
				const applied = await audioPreview('volume', level);
				if (!applied.applied) {
					outcome = {
						severity: 'secondary',
						title: 'The level could not be changed for the test.',
						detail:
							'This camera says ' + applied.why + ', so every ' +
							'measurement would have used the saved level. Set it by ' +
							'hand and use Save Changes.',
					};
					return;
				}
				previewed = true;

				// Played and measured together, and the measurement is what
				// starts the sound — see probe() for why that order matters.
				let startPlaying;
				const listening = new Promise((r) => { startPlaying = r; });
				const measuring = audioListen(AUDIO_SOUND_MS, startPlaying);
				await Promise.race([listening, measuring]);
				const playing = audioPlay(AUDIO_CLIP_S, rate);
				const reading = await measuring;
				try { await playing; } catch (e) {
					outcome = {
						severity: 'danger',
						title: 'The camera stopped playing the test sound.',
						detail: String((e && e.message) || e),
					};
					return;
				}

				// No samples is not a quiet reading, and carrying on would spend
				// every remaining round measuring nothing and then stage a level
				// as though it had been checked.
				if (!reading) {
					outcome = {
						severity: 'danger',
						title: 'The microphone could not be measured.',
						detail:
							'The camera sent no samples while the test sound played, ' +
							'so there is nothing to choose a level from.',
					};
					return;
				}

				last = reading;
				measuredAt = level;
				const next = AUDIO.recommend(reading, level, { previous: prevPoint });
				if (next.failed) {
					outcome = {
						severity: 'danger',
						title: 'The microphone is not sending anything.',
						detail:
							'Its samples are all silence, which is not what a working ' +
							'input produces even in a quiet room. Nothing here can ' +
							'choose a level for an input that is not there.',
					};
					return;
				}
				if (next.done) { dialStopped = true; break; }
				prevPoint = isFinite(reading.rmsDb)
					? { level: level, rmsDb: reading.rmsDb } : null;
				level = next.level;
			}

			field.setValue(String(measuredAt));
			updateDirty();
			const landed = last && isFinite(last.rmsDb) &&
				Math.abs(last.rmsDb - AUDIO.TARGET_DBFS) <= AUDIO.TARGET_WINDOW;
			outcome = {
				severity: landed ? 'success' : 'warning',
				title: landed
					? 'Microphone level set to ' + measuredAt + '.'
					: 'Microphone level left at ' + measuredAt + '.',
				detail:
					'The test sound came back at ' + last.rmsDb.toFixed(1) + ' dBFS. ' +
					(landed
						? ''
						: dialStopped
							? 'That is as close as the dial gets on this camera. '
							: 'It was still moving when the test ran out of tries — ' +
								'run it again from here to go further. ') +
					'Nothing has been saved yet — use Save Changes to keep it, or ' +
					'leave the page to put it back.',
			};
		} catch (e) {
			outcome = {
				severity: 'danger',
				title: 'The measurement did not finish.',
				detail: String((e && e.message) || e),
			};
		} finally {
			// The camera must not be left on a level nobody chose, and if it
			// cannot be put back the operator has to be told — silently leaving
			// a temporary gain in force is the one outcome worse than failing.
			if (previewed) {
				const back = await audioPreview('volume', '');
				if (!back.applied)
					outcome = {
						severity: 'danger',
						title: 'The camera is still on the level used for the test.',
						detail:
							'Putting the saved one back failed: ' + back.why + '. Save ' +
							'this page, or reload it and press Apply, to settle it.',
					};
			}
			audioBusy = false;
			// The panel that is on the page now, which after navigation is not
			// the one this run started with. Syncing only the captured node
			// leaves the replacement disabled with nothing to re-enable it.
			const live = state.audioBox || box;
			audioSay(live, '');
			audioSync(live);
			if (outcome) audioResult(live, outcome);
		}
	}

	// Hear the microphone in the browser.
	//
	// The camera sends an Ogg stream with no useful content type, so the
	// element is told what it is rather than left to guess. Behind a button
	// because a browser will not start audio without one.
	function audioListenToggle(box, btn) {
		const host = box.querySelector('#mj-audio-monitor');
		if (!host) return;
		const playing = host.firstChild;
		if (playing) {
			host.innerHTML = '';
			btn.textContent = 'Listen to the microphone';
			return;
		}
		const a = el('audio');
		a.controls = true;
		a.autoplay = true;
		a.className = 'mj-audio-mon';
		const src = el('source');
		src.src = '/audio.opus';
		src.type = 'audio/ogg; codecs=opus';
		a.appendChild(src);
		host.appendChild(a);
		btn.textContent = 'Stop listening';
	}

	function audioPanel(sec) {
		if (sec !== 'audio' || !AUDIO) return null;

		const box = el('div', 'mj-audio');
		box.innerHTML =
			'<div class="mj-live-grp-head"><span class="mj-cap">Soundcheck</span>' +
			'<span class="mj-live-rule"></span></div>' +
			'<p class="small text-secondary mb-2">Play a sound through the speaker ' +
			'and measure what the microphone hears, to find levels that suit this ' +
			'camera and the room it is in.</p>' +
			'<div class="mj-audio-acts">' +
			'<button type="button" class="btn btn-primary btn-sm" id="mj-audio-test">Test the speaker</button>' +
			'<button type="button" class="btn btn-outline-secondary btn-sm" id="mj-audio-tune">Set the microphone level</button>' +
			'<button type="button" class="btn btn-outline-secondary btn-sm" id="mj-audio-listen">Listen to the microphone</button>' +
			'</div>' +
			'<div class="small text-secondary mt-2" id="mj-audio-why" hidden></div>' +
			'<div class="small text-secondary mt-2" id="mj-audio-status"></div>' +
			'<div id="mj-audio-result" class="small" hidden></div>' +
			'<div id="mj-audio-monitor" class="mt-2"></div>';

		const test = box.querySelector('#mj-audio-test');
		test.addEventListener('click', () => {
			if (!test.disabled) audioRunTest(box);
		});
		const tune = box.querySelector('#mj-audio-tune');
		tune.addEventListener('click', () => {
			if (!tune.disabled) audioRunTune(box);
		});
		const listen = box.querySelector('#mj-audio-listen');
		listen.addEventListener('click', () => {
			if (!listen.disabled) audioListenToggle(box, listen);
		});

		state.audioBox = box;
		audioSync(box);
		return box;
	}

	// Is this channel's encoder meeting the rate this very form sets?
	//
	// The camera reaches the verdict (venc*_rc_state, a thirty second window
	// with its own hysteresis) and rc-check.js turns it into a sentence; this
	// only mounts it beside the settings it names. Nothing here re-derives a
	// judgement -- the form and the camera log must not be able to disagree.
	//
	// Absent on a camera too old to publish the verdict, which is the same
	// thing as a camera with nothing wrong: the box simply stays empty.
	function rcPanel(sec) {
		const chn = sec === 'video0' ? 0 : sec === 'video1' ? 1 : -1;
		if (chn < 0 || !window.MajesticRcCheck) return null;
		state.rcChn = chn;
		const box = el('div');
		box.id = 'mj-rc-findings';
		// Not painted here: the box is still detached, and paintRcFindings()
		// looks the id up in the live document. Painting from the mount site
		// once everything is appended is what ircutPanel does, and for the
		// same reason -- a verdict the heartbeat had already delivered would
		// otherwise stay blank until the next one arrived.
		return box;
	}

	let rcSample = null;

	function paintRcFindings() {
		const box = document.getElementById('mj-rc-findings');
		if (!box || !window.MajesticRcCheck) return;
		const chn = state.rcChn;
		const cfg = {
			bitrate: getDotted(state.config, 'video' + chn + '.bitrate'),
			fps: getDotted(state.config, 'video' + chn + '.fps'),
		};
		const f = window.MajesticRcCheck.diagnose(rcSample, cfg, chn);
		box.innerHTML = '';
		if (!f) return;
		const cls = f.level === 'warning' ? 'alert-warning' : 'alert-secondary';
		const d = el('div', 'alert ' + cls + ' py-2 px-3 mb-2 small');
		d.innerHTML = '<b>' + esc(f.title) + '</b> ' + esc(f.detail);
		box.appendChild(d);
	}

	// Subscribed once for the page, not once per mount: main.js keeps no
	// unsubscribe, so re-subscribing on every visit to a video section would
	// leave a live handler behind for each one. The same reasoning, and the
	// same shape, as watchIrcut().
	function watchRc() {
		if (!window.MajesticRcCheck || typeof mjMetricsSubscribe !== 'function')
			return;
		mjMetricsSubscribe((s) => {
			// A verdict is a claim about right now, and an unreachable camera
			// has no right now to claim anything about.
			rcSample = s.ok ? s : null;
			paintRcFindings();
		});
	}

	// Licence plates: what the feature does, what it needs, where its reads go,
	// and the reads themselves as they arrive (mj-plates.js). The camera says
	// none of this anywhere else a person would look: a plate is published once
	// per vehicle on /ws/analytics, the ONVIF metadata track and the log, and
	// reading needs object detection reporting vehicles, a setting on another
	// page.
	function platesPanel(sec) {
		const P = window.MajesticPlates;
		if (sec !== 'lpr' || !P) return null;
		const box = el('div', 'mj-plates');
		const what = el('p', 'mj-live-hint');
		what.innerHTML = 'Reads the licence plate of each vehicle <a href="camera.cgi?tab=objectDetect">' +
			esc(label('objectDetect')) + '</a> finds, once per vehicle, on the camera\'s NPU. ' +
			'Which countries\' plates it reads is the installed plate model\'s; a model that tells countries ' +
			'apart also says each plate\'s country. A plate is reported when its reads agree: in the list ' +
			'below, at <code>/api/v1/analytics</code> and <code>/ws/analytics</code> ' +
			'(<code>"src":"plate"</code>), in the ONVIF metadata as the vehicle\'s ' +
			'<code>LicensePlateInfo</code>, in the system log, and in recordings with ' +
			'<code>records.metadata</code> on.';
		box.appendChild(what);
		// Drawn now and again after every save (refresh() runs liveSync), so
		// it describes the config the camera holds, not the one at mount.
		const warn = el('div', 'alert alert-warning mj-plates-need');
		box.appendChild(warn);
		const sayNeed = () => {
			const need = P.missing(state.config);
			warn.hidden = !need;
			if (!need) return;
			warn.innerHTML = 'No vehicles to read: ' + esc(need.join(', ')) + '. Turn on ' +
				'<b>Enable</b> and <b>Vehicles</b> in <a href="camera.cgi?tab=objectDetect">' +
				esc(label('objectDetect')) + '</a>.' +
				(state.config.lpr && state.config.lpr.fallback === false ? ''
					: ' Until then only the fallback reads, where something moves.');
		};
		sayNeed();
		(state.liveSync = state.liveSync || []).push(sayNeed);
		const head = el('div', 'mj-live-grp-head');
		head.innerHTML = '<span class="mj-cap">Plates read</span><span class="mj-live-rule"></span>';
		box.appendChild(head);
		const list = el('div', 'mj-plates-box');
		box.appendChild(list);
		// Pictures of a read are kept only while lpr.debug is on; a live read
		// is asked for them then, and the list is redrawn when a save turns
		// it on or off.
		const live = P.mount(list, {});
		// For a recorder: the plates in the picture itself. Only where this
		// camera's templates know the codes, which its schema says.
		if (OSD_CODES && OSD_CODES.dialect) {
			// Read off the schema, not the field tree: the tree holds the
			// section on screen, and this one is not it.
			const props = (state.schema && state.schema.properties) || {};
			const osd = (props.osd && props.osd.properties) || {};
			const d = osd.template ? OSD_CODES.dialect(osd.template) : null;
			if (d && d.names.indexOf('plates') >= 0) {
				const onVideo = el('p', 'mj-live-hint');
				onVideo.innerHTML = 'To keep the plates in the video a recorder stores, put ' +
					'<code>%{plates}</code> at the start of an overlay\'s template in ' +
					'<a href="camera.cgi?tab=osd">' + esc(label('osd')) + '</a>, with its ' +
					'<b>Enable</b> switch on: the last 8 ' +
					'reads as a board, each character green or amber by how sure it was. ' +
					'<code>%{plate:2}</code> puts a single read anywhere. Plates in the picture ' +
					'reach everyone who sees the video, recordings and share links included.';
				box.appendChild(onVideo);
			}
		}
		if (live) {
			state.liveCleanup.push(() => live.destroy());
			// after a save the camera may keep pictures or not: ask it again
			state.liveSync.push(() => (live.refresh || live.repaint)());
		}
		return box;
	}

	function ircutPanel(sec) {
		if (sec !== 'nightMode' || !IRCUT) return null;
		// A refused snapshot blanks the Test button until something says to ask
		// again, and arriving on this section is one of the two things that
		// does (refresh(), after a save, is the other). Without this the memory
		// outlived its cause: a camera that was merely busy for one request
		// kept the button greyed for the rest of the visit, with no way back to
		// it but saving something unrelated. Leaving and returning is a cheap,
		// obvious retry, so the blocker never has to guess which HTTP statuses
		// are transient and which are standing.
		state.ircutNoSnap = null;
		const box = el('div', 'mj-ircut');
		box.innerHTML =
			'<div id="mj-ircut-findings"></div>' +
			'<div class="mj-ircut-wire">' +
			'<div class="mj-ircut-map" id="mj-ircut-map"></div>' +
			'<div class="mj-ircut-roles">' +
			'<div class="mj-live-grp-head"><span class="mj-cap">Connected to</span>' +
			'<span class="mj-live-rule"></span></div>' +
			'<div id="mj-ircut-rolelist"></div>' +
			'<div class="mj-ircut-acts">' +
			// The two are not the same weight and must not look it. One starts
			// a search for wiring nobody knows; the other measures wiring that
			// is already set. While they matched, the only thing telling them
			// apart was their words (#552).
			//
			// The solid fill is in the shipped stylesheet; the outlined
			// variant of the same colour is not, because the sheet is purged
			// down to what this UI uses. That is why no comment here may SPELL
			// either class name: purgecss scans these files as text, so naming
			// one is enough to pull its rules back into the sheet -- the exact
			// cost this paragraph exists to avoid, paid by the paragraph.
			'<button type="button" class="btn btn-primary btn-sm" id="mj-ircut-find">Find them for me</button>' +
			'<button type="button" class="btn btn-outline-secondary btn-sm" id="mj-ircut-run">Test the filter</button>' +
			'</div>' +
			// Why the sweep may not run, where it may not. It is the camera's
			// refusal rather than this panel's -- the kernel would not say who
			// holds which pad -- and it is drawn under the button it disables
			// so the two are read together.
			'<div class="small text-secondary mt-2" id="mj-ircut-find-why" hidden></div>' +
			'<div class="small text-secondary mt-2" id="mj-ircut-why" hidden></div>' +
			'<div class="small text-secondary mt-2" id="mj-ircut-status"></div>' +
			'<div id="mj-ircut-result" class="small" hidden></div>' +
			'</div></div>' +
			// The sweep's own card, full width under the wiring rather than in
			// the roles column beside it: it carries a warning, a range and a
			// count of what is being left alone, and a 499px column turns that
			// into a ladder. Hidden until the button above asks for it.
			'<div id="mj-ircut-hunt" hidden></div>' +
			'<div id="mj-ircut-mon" hidden>' +
			'<div class="mj-live-grp-head mt-3"><span class="mj-cap">Automatic day/night</span>' +
			'<span class="mj-live-rule"></span></div>' +
			'<div class="small text-secondary mb-1" id="mj-ircut-mon-line"></div>' +
			'<div class="mj-chart" id="mj-ircut-mon-chart" hidden></div>' +
			'</div>';

		// Wired once, gated every time.
		const btn = box.querySelector('#mj-ircut-run');
		btn.addEventListener('click', () => {
			if (btn.disabled) return;
			runIrcutTest(btn, box.querySelector('#mj-ircut-status'),
				box.querySelector('#mj-ircut-result'));
		});
		syncTestBtn();
		// The map needs the camera's real pad list, which is a fetch, so it
		// mounts late. Everything else on the section is already usable.
		mountPinMap(box);
		return box;
	}

	// The pad map, plus the role list beside it. Both are driven by one
	// assignment object; clicking either side moves the same thing.
	async function mountPinMap(box) {
		const host = box.querySelector('#mj-ircut-map');
		const list = box.querySelector('#mj-ircut-rolelist');
		if (!host || !window.MajesticIrcutMap) return;
		let info;
		try {
			const r = await apiFetch('/api/v1/gpio', { credentials: 'same-origin' });
			// apiFetch only intercepts 401. Everything else arrives as an
			// ordinary response, and a firmware without this endpoint answers
			// with a perfectly parseable JSON error — which, mounted as pad
			// data, has no banks and draws an empty chip instead of falling
			// back to the plain number fields.
			if (!r.ok) throw new Error('HTTP ' + r.status);
			info = await r.json();
		} catch (e) {
			// No pad list, no map. The hidden number fields are still there, so
			// nothing is unreachable — say which door is shut and unhide them.
			host.innerHTML = '<p class="small text-secondary mb-0">' +
				'Could not read this camera\'s GPIO list, so the pin map is not available. ' +
				'The pin numbers below can still be set by hand.</p>';
			// Every field the map drives comes back as an ordinary row, the
			// polarity switches included — otherwise the three inverts would be
			// unreachable on a camera whose pad list cannot be read.
			Object.keys(MAP_DOTS).forEach((d) => {
				const f = state.fields.filter((x) => x.dot === d)[0];
				if (f) f.p.hidden = false;
			});
			document.querySelectorAll('[data-map-head]').forEach((h) => { h.hidden = false; });
			layoutCols();
			return;
		}

		state.ircutInfo = info;
		// Read the pads again after anything changes them. The list is the
		// camera's, so this re-reads rather than patching a local copy -- the
		// camera is the one that enforces it and the one that remembers it
		// across the reboot that may have caused it. The hunt holds a copy of
		// its own and takes this one too, or it would go on working from the
		// list it was mounted with. Only the newest read is believed: two
		// presses make two reads, and the older can arrive second.
		let padReads = 0;
		const rereadPads = () => {
			const read = ++padReads;
			return apiFetch('/api/v1/gpio', { credentials: 'same-origin' })
				// A refusal has a JSON body too, and painting the map from it would
				// replace a real pad list with an error object -- every pad quietly
				// unknown, on the drawing somebody reads to decide what is safe to
				// drive.
				.then((r) => r.ok ? r.json()
					: Promise.reject(new Error('HTTP ' + r.status)))
				.then((fresh) => {
					if (state.ircutMap !== map || read !== padReads) return;
					state.ircutInfo = fresh;
					map.reinfo(fresh);
					if (state.ircutHunt) state.ircutHunt.reinfo(fresh);
				})
				.catch(() => { /* the pads keep the state the camera has */ });
		};
		const hunting = window.MajesticPinHunt;
		const map = window.MajesticIrcutMap.mount(host, {
			info: info,
			assign: currentAssign(),
			lenses: filterLenses(),
			// Whether a channel is driving the lamp, which decides that its pad
			// is nobody's to pick. The map cannot work this out — it holds no
			// configuration — and the fact lives in one key, so it is passed
			// rather than inferred from the pad assignment.
			pwmLamp: !!pwmLamp(),
			soc: SOC + (info.banks ? (SOC ? ' · ' : '') + info.banks.length + ' banks' : ''),
			onChange: (a) => { pushAssign(a); paintRoles(); },
			// Ruling a pad out of the scan, from the pad itself. What the map
			// shows afterwards comes from the re-read rather than the reply,
			// so it is what the camera holds, whichever way the press went.
			onAvoid: hunting ? (pin, on) => {
				const hunt = state.ircutHunt;
				if (hunt) hunt.hold(true);
				hunting.avoid(pin, on).then(rereadPads, rereadPads)
					.then(() => { if (hunt) hunt.hold(false); });
			} : undefined,
		});
		// Leaving the section while this fetch was in flight means the panel
		// this map belongs to is already gone; mounting it now would strand a
		// second set of document listeners with nothing to remove them.
		if (state.sec !== 'nightMode') { map.destroy(); return; }
		state.ircutMap = map;

		// A find carried over from the pin hunt on the Pins page.
		//
		// The hunt drives the pads and works out which pair moves the filter;
		// this page owns the wiring fields, the dirty tracking and the Save
		// bar. So the find arrives as a PROPOSAL and is staged here through the
		// same path the map's own edits take -- nothing is written to majestic
		// behind anyone's back, which is what lets the filter test keep
		// refusing to run against wiring the camera has not been given.
		//
		// Read once and removed whatever happens next: a proposal that survived
		// being staged would re-apply itself over every later edit of these
		// fields, on the page where getting them backwards looks like a broken
		// camera.
		(function stageProposal() {
			let raw = null;
			try {
				raw = sessionStorage.getItem('mj-ircut-proposal');
				if (raw !== null) sessionStorage.removeItem('mj-ircut-proposal');
			} catch (e) {
				return; /* no storage, no proposal */
			}
			if (!raw) return;
			let p = null;
			try { p = JSON.parse(raw); } catch (e) { return; }
			if (p && Array.isArray(p.finds) && p.lenses > 1) {
				const words = stageLenses(p.finds, p.lenses, map);
				paintRoles();
				const where = box.querySelector('#mj-ircut-status');
				if (where) where.innerHTML = '<b>From the pin hunt:</b> ' + words;
				return;
			}
			const ok = (v) => typeof v === 'number' && isFinite(v) && v >= 0;
			const single = !!(p && p.single === true);
			if (!p || !ok(p.irCutPin1) || (!single && !ok(p.irCutPin2))) return;
			// As in use(): an inverted one-pin find is not staged without the
			// field that says so.
			if (single && p.irCutSingleInvert === true && !pinField('irCutSingleInvert')) {
				const n0 = box.querySelector('#mj-ircut-status');
				if (n0) {
					n0.innerHTML = '<b>From the pin hunt:</b> pin ' + p.irCutPin1 +
						' drives the filter, held LOW for night. This page has no ' +
						'field for that polarity, so nothing was filled in.';
				}
				return;
			}

			const a = Object.assign({}, currentAssign());
			a.irCutPin1 = p.irCutPin1;
			if (single) {
				delete a.irCutPin2;
				stageSingleInvert(p.irCutSingleInvert === true);
			} else {
				a.irCutPin2 = p.irCutPin2;
			}
			pushAssign(a);
			map.set(a);
			paintRoles();

			const note = box.querySelector('#mj-ircut-status');
			if (note && single) {
				note.innerHTML = '<b>From the pin hunt:</b> pin ' + p.irCutPin1 +
					' is filled in below on the opening coil, the closing one is ' +
					'cleared, and <b>nothing is saved yet</b>. Press Save to keep ' +
					'it, then Test the filter.';
			} else if (note) {
				note.innerHTML = '<b>From the pin hunt:</b> pins ' +
					p.irCutPin1 + ' and ' + p.irCutPin2 + ' are filled in ' +
					'below and <b>nothing is saved yet</b>. Press Save to keep ' +
					'them, then Test the filter.';
			}
		})();

		// refresh() re-syncs the map from config with `quiet`, which suppresses
		// onChange — and onChange is what repaints this list. Without a handle
		// to it the pads moved and the roles beside them did not, so a coil the
		// camera still drives could sit under the word "not set".
		state.ircutRoles = paintRoles;

		// The dimmable lamp, if one is configured, and the pad it took over
		// where the camera can name it.
		//
		// The CHANNEL alone decides. A lamp pin may be configured as well —
		// the camera ignores it while a channel is selected, and says so in
		// that field's own hint — so its presence proves nothing about how the
		// lamp is driven, and the first version of this used exactly that to
		// decide, which hid an active channel behind a pin nothing reads.
		//
		// The pad only where the camera reports exactly one for this role.
		// With a lamp pin also left configured the camera reports two, and
		// which of them the channel took is not something this page can tell
		// without guessing. The channel is the honest answer then, and it is
		// still an answer — unlike "not set", which was the bug.
		//
		// A board may have two lamps, IR and white, each on its own channel.
		// Either is a lamp on the map; with both, the channels are named and
		// no single pad is claimed, since which pad is which is again a guess.
		//
		// `only` ('IR' or 'white') asks about one lamp, for its own row: the
		// night illuminator's row is the IR channel's, and the white light's
		// row is the white channel's, which also makes a whiteLightPin left
		// beside it read as the channel it is ignored for. Without it, any
		// lamp on a channel -- which is what makes a pad nobody's to pick.
		//
		// Two lamps on channels is decided from both channels, not from the
		// one this row asked about: filtering first made each row see a
		// single lamp and claim the one pad it found, and the white light
		// showed the IR lamp's pad (an MC-J86 with white on pwm0 and IR on
		// pwm1, both rows reading 14).
		//
		// The camera names a lamp pad under the role of the key that put it
		// in its list: a configured backlightPin or whiteLightPin keeps its
		// own role, and a channel's pad that no key names comes as
		// backlightPin. So the one lamp's pad is looked for under both
		// roles -- less the pin of a lamp that is NOT on a channel, which is
		// a plain switched lamp and cannot be the pad being dimmed.
		function pwmLamp(only) {
			const lamps = [['IR', 'irLightPwmChannel', 'backlightPin'],
				['white', 'whiteLightPwmChannel', 'whiteLightPin']]
				.map(([name, k, pinKey]) => [name,
					getDotted(state.config, 'nightMode.' + k),
					getDotted(state.config, 'nightMode.' + pinKey)]);
			const onChannel = ([, ch]) => ch && ch !== 'none';
			const active = lamps.filter(onChannel);
			const chans = active.filter(([name]) => !only || name === only);
			if (!chans.length) return null;
			const switched = lamps.filter((l) => !onChannel(l))
				.map(([, , pin]) => Number(pin))
				.filter((pin) => Number.isInteger(pin));
			const pads = [];
			((state.ircutInfo && state.ircutInfo.assigned) || []).forEach((x) => {
				// Deduplicated, because a lamp pin left set to the pad the
				// channel took is reported twice and is still one pad. Two
				// entries naming the same number are not an ambiguity.
				if ((x.role === 'backlightPin' || x.role === 'whiteLightPin') &&
						switched.indexOf(x.pin) < 0 && pads.indexOf(x.pin) < 0) {
					pads.push(x.pin);
				}
			});
			return {
				channel: chans.length === 1 ? String(chans[0][1])
					: chans.map(([name, ch]) => name + ' on ' + ch).join(', '),
				hint: chans.length === 1 ? 'dimmable, on ' + chans[0][1]
					: 'dimmable: ' + chans.map(([name, ch]) => name + ' on ' + ch)
						.join(', '),
				pin: active.length === 1 && pads.length === 1 ? pads[0] : undefined,
			};
		}

		// One filter, one row, on a camera whose lenses can each have one: both
		// its pins on the line that says whose it is. `r` is the opening role.
		function filterRow(r, a) {
			const other = r.key.replace('irCutPin1', 'irCutPin2');
			const has = (k) => a[k] !== undefined;
			const set = has(r.key) || has(other);
			const polF = pinField(r.polarity.invert);
			const stored = polF && toBool(polF.getValue());
			// The pair every lens shares is worth a line only where there is one:
			// on a camera wired lens by lens it would read as something missing.
			if (!r.lens && !set && !stored) return;
			const shared = r.lens && !set && has('irCutPin1');
			const drawn = [r.key, other].filter(has).every((k) => map.has(a[k]));
			const row = el('button', 'mj-ircut-role' +
				(set && drawn ? '' : ' mj-ircut-role-unset'));
			row.type = 'button';
			const dot = el('span', 'mj-ircut-rdot');
			dot.style.background = set ? r.color : '';
			row.appendChild(dot);
			const t = el('span', 'mj-ircut-rtext');
			const l = el('b');
			l.textContent = r.lens ? 'Lens ' + r.lens + ' filter' : 'Filter of every lens';
			t.appendChild(l);
			const h = el('em');
			h.textContent = !drawn ? 'not a pin on this processor'
				: has(other) && !has(r.key) ? 'the pin that opens it is missing'
					: shared ? 'moves with the filter of every lens'
						: 'IR-cut, out of the way at night';
			t.appendChild(h);
			row.appendChild(t);
			// The polarity matters on one pin only, and shows beside two while it
			// is stored, or nothing on the page could clear it.
			if (polF && ((has(r.key) && !has(other)) || stored)) {
				row.appendChild(polarityChip(r.polarity, has(other)
					? 'Not in use while both coils are wired.' : ''));
			}
			const pin = el('span', 'mj-ircut-rpin');
			pin.textContent = !set ? (shared ? 'shared' : 'not set')
				: [has(r.key) ? 'opens ' + a[r.key] : '', has(other) ? 'closes ' + a[other] : '']
					.filter(Boolean).join(' \u00b7 ');
			row.appendChild(pin);
			row.addEventListener('click', () => {
				const k = [r.key, other].filter((x) => has(x) && map.has(a[x]))[0];
				if (k) map.select(a[k]);
			});
			list.appendChild(row);
		}

		function paintRoles() {
			syncTestBtn();
			const a = map.get();
			list.innerHTML = '';
			map.roles.forEach((r) => {
				if (r.lens !== undefined) {
					if (r.way === 'opens') filterRow(r, a);
					return;
				}
				const row = el('button', 'mj-ircut-role');
				row.type = 'button';
				// A dimmable lamp is connected, and was reported as "not set"
				// because the field this row draws from holds a pad and the
				// lamp is on a channel. Nothing was wrong with the camera; the
				// row was reading the one place the answer could not be.
				//
				// Not gated on the field being empty: a lamp pin left over
				// beside a selected channel is ignored by the camera, so
				// letting it suppress this would show a dimmable lamp as an
				// ordinary switched one and name a pad nothing drives.
				const lamp = r.key === 'backlightPin' ? pwmLamp('IR')
					: r.key === 'whiteLightPin' ? pwmLamp('white') : null;
				// A photocell on an ADC input has no pad on this chip, and is as
				// connected as one that has. A pin assigned here outranks it on
				// the camera, GPIO 0 included, so it does in this row too (#815).
				const cell = r.key === 'lightSensorPin' && a[r.key] === undefined
					? photocell() : null;
				const set = a[r.key] !== undefined || !!lamp || !!cell;
				if (!set) row.classList.add('mj-ircut-role-unset');
				const dot = el('span', 'mj-ircut-rdot');
				dot.style.background = set ? r.color : '';
				row.appendChild(dot);
				const t = el('span', 'mj-ircut-rtext');
				const l = el('b');
				l.textContent = r.label;
				t.appendChild(l);
				const h = el('em');
				h.textContent = lamp
					? lamp.hint
					: cell
						? 'photocell on the ADC' + (cell.decides ? ''
							: cell.both ? ', with its two levels the wrong way round'
								: ', waiting for its two levels')
						: r.hint;
				t.appendChild(h);
				row.appendChild(t);
				// The polarity chip: what this pad does in its active state, in
				// words, with a press to flip it. It replaces a boolean called
				// "inverted" and the paragraph that had to explain what
				// inverting meant — you read that the lamp lights on HIGH, see
				// it lit at noon, and press (#325).
				//
				// Only where a pad is actually assigned: polarity is a fact
				// about a wire, and there is no wire yet. The IR-cut chip is
				// further limited to single-coil mode, so the control's presence
				// carries the rule the daemon states in its own hint.
				const onChip = set && map.has(a[r.key]);
				// The chip is the only way to reach a polarity switch now, so
				// it appears wherever one is SET as well as wherever it
				// applies. Hiding a stored setting is how a camera ends up
				// holding an invert nobody can find: with both coils wired the
				// single-pin switch does nothing, diagnose() says so, and that
				// sentence would otherwise point at a control that is not on
				// the page at all.
				const pol = r.polarity;
				const polF = pol && pinField(pol.invert);
				const applies = !pol || !pol.single || a.irCutPin2 === undefined;
				const stored = polF && toBool(polF.getValue());
				// Deliberately `set` and not `onChip`: a pin this kernel does
				// not report is still a pin the config names, and its polarity
				// is still stored. Gating the chip on the pad being drawn left
				// a yaml carried from another board holding an invert with no
				// control anywhere on the page to see or clear it — the same
				// stranding the `stored` arm above exists to prevent, reached
				// by a different door.
				//
				// polF is required because the chip edits that field and
				// nothing else: without it the press would return silently
				// while the words went on naming a signal level, which is a
				// control that lies rather than one that is missing.
				// `set` now covers a lamp on a channel, which is what keeps the
				// active-low chip reachable for one: the invert is applied to
				// the duty just as it is to a switched pad, so a dimmable lamp
				// wired the other way round needs the same control.
				// A photocell's voltage has a polarity of its own, on its own row:
				// the pad's says nothing about it, and shows only to be cleared.
				if (pol && polF && (set || stored) && ((applies && !cell) || stored)) {
					row.appendChild(polarityChip(pol, !applies
						? 'Not in use while both coils are wired.'
						: cell ? 'Not in use while no sensor pin is set.' : ''));
				}
				const pin = el('span', 'mj-ircut-rpin');
				// The pad, where the camera could say which one the channel
				// took over; the channel alone otherwise. Never "not set",
				// which is the one thing that is certainly untrue here.
				pin.textContent = lamp
					? (lamp.pin === undefined ? lamp.channel : String(lamp.pin))
					: cell ? cell.input : (set ? String(a[r.key]) : 'not set');
				row.appendChild(pin);
				// `!lamp`, because a dimmable lamp reaches here with no pad of
				// its own in the assignment and would otherwise be accused of
				// naming a pin this processor does not have. Its pad, where the
				// camera reports one, is the camera's own answer and is drawn
				// like any other.
				if (set && !onChip && !lamp && !cell) {
					// Configured, but this kernel reports no such pad — a config
					// from another SoC, or a hand-edited yaml. Saying so beats a
					// row that points at a pad which is not drawn.
					row.classList.add('mj-ircut-role-unset');
					const h = row.querySelector('.mj-ircut-rtext em');
					if (h) h.textContent = 'not a pin on this processor';
				}
				// Clicking a role selects its pad, so the two halves of the
				// panel always point at the same thing.
				row.addEventListener('click', () => {
					// The lamp's own pad first, and it is not this row's to
					// edit — selecting it is only how the map says which pad
					// the channel took. It wins over a[r.key] because with a
					// channel selected that pin is the one the camera ignores.
					if (lamp && lamp.pin !== undefined && map.has(lamp.pin)) {
						map.select(lamp.pin);
					} else if (onChip) {
						map.select(a[r.key]);
					}
				});
				list.appendChild(row);
			});
		}
		paintRoles();

		// Finding the pins by driving them, here, beside the roles it fills
		// in. It was moved to the Pins page and moved back: what it DRIVES is
		// arbitrary pads, which is that page's subject, but what it can FIND
		// is an IR-cut filter and nothing else — its detector is the picture.
		// Sending the reader away for it measured at three presses and a page
		// change, two of which visibly did nothing because the door and then
		// the Start button were below the fold (#552). The Pins page keeps its
		// copy of the same door for somebody who arrives there instead.
		//
		// pin-hunt.js owns everything inside the host and never reaches out of
		// it; the map is lent to it the way the Pins page lends its drawing.
		const hunt = window.MajesticPinHunt && window.MajesticPinHunt.mount(
			box.querySelector('#mj-ircut-hunt'), {
				info: info,
				soc: SOC,
				only: 'filter',
				pins: {
					// The pair under the bridge, lit on the map the reader is
					// already looking at.
					sweep: (a, b) => { if (state.ircutMap === map) map.sweep(a, b); },
					select: (pin) => { if (state.ircutMap === map) map.select(pin); },
					changed: rereadPads,
					useLenses: (finds, count, said) => {
						const words = stageLenses(finds, count, map);
						paintRoles();
						if (said) said.innerHTML = words;
					},
					// A find made HERE has nowhere to travel to. It is staged
					// through the same path the map's own edits take, so the
					// save bar and the dirty tracking pick it up and nothing
					// reaches majestic until Save is pressed — which is what
					// lets the filter test go on refusing to judge wiring the
					// camera was never given.
					use: (found, said) => {
						// An inverted one-pin find needs the polarity field to
						// mean what was measured. Without it, staging the pin
						// alone would save a filter that moves the wrong way
						// at dusk, so the find is said rather than staged.
						if (found.single && found.irCutSingleInvert &&
								!pinField('irCutSingleInvert')) {
							if (said) {
								said.innerHTML = 'Pin ' + found.irCutPin1 + ' drives ' +
									'the filter, held LOW for night. This page has ' +
									'no field for that polarity, so nothing was filled in.';
							}
							return;
						}
						const a = Object.assign({}, currentAssign());
						a.irCutPin1 = found.irCutPin1;
						a.irCutPin2 = found.irCutPin2;
						// One pin (majestic#468): the closing coil is cleared
						// -- that is what puts majestic in single-pad mode --
						// and the polarity is the measurement's.
						if (found.single) {
							delete a.irCutPin2;
							stageSingleInvert(found.irCutSingleInvert);
						}
						pushAssign(a);
						map.set(a);
						paintRoles();
						if (said && found.single) {
							said.innerHTML = 'Pin ' + found.irCutPin1 + ' is filled in ' +
								'above on the opening coil, the closing one is cleared, and ' +
								'<b>nothing is saved yet</b>. Press Save to keep it, then ' +
								'<b>Test the filter</b>.';
						} else if (said) {
							said.innerHTML = 'Pins ' + found.irCutPin1 + ' and ' +
								found.irCutPin2 + ' are filled in above and ' +
								'<b>nothing is saved yet</b>. Press Save to keep ' +
								'them, then <b>Test the filter</b>.';
						}
					},
				},
			});
		state.ircutHunt = hunt || null;

		const find = box.querySelector('#mj-ircut-find');
		if (find && hunt) {
			// The camera's own refusal, said under the button rather than
			// discovered by pressing it: without a debugfs the kernel will not
			// name which pads it already holds, and nothing here drives a pad
			// it has not been told about.
			const why = hunt.blocked();
			if (why) {
				find.disabled = true;
				const w = box.querySelector('#mj-ircut-find-why');
				if (w) { w.textContent = why; w.hidden = false; }
			} else {
				find.addEventListener('click', () => {
					hunt.open();
					// The card is drawn below the wiring, so on a short window
					// the press would otherwise land entirely off screen — the
					// fault that made the old route read as a dead button.
					const h = box.querySelector('#mj-ircut-hunt');
					if (h && h.scrollIntoView)
						h.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
				});
			}
		} else if (find) {
			// No hunt module, no sweep. The pads are still settable by hand on
			// the map, so this is one button missing rather than a dead end.
			find.hidden = true;
		}
	}

	// The scan that finds these pins by driving them lives on the Pins page
	// now. What it does is drive arbitrary pads across the whole chip, and
	// everything that makes that safe is about GPIO in general -- it was here
	// only because the filter is what it was built to find. This page keeps
	// what is genuinely its own: which pad each coil is on, and testing the
	// filter once they are set.


	// "all N at stock" / "N of M off stock" for the section head, and the same
	// judgement marked on every row it counted — the head can say how many and
	// never which, and a reader who cannot find the four has been handed a
	// number they can do nothing with. Counted over what is on
	// screen (a visibleWhen-hidden row is not one of the section's N from here)
	// and over fields the schema records a default for, so the sentence is
	// provable: a key with no recorded default can never be shown to be either.
	//
	// Both hiding channels count, and they have to: a row goes off screen
	// either by inline display (visibleWhen) or by the hidden attribute (a
	// field some other control drives — the pin map's pads and their polarity
	// switches). Reading only the first put three defaulted booleans nobody
	// can see into the denominator of a sentence that promises to count the
	// rows on screen, and let a flipped polarity register as a row off stock
	// that the reader cannot find to reset.
	// Measured against the default rather than against the last save, so it goes
	// on saying "off stock" after Save — it is a fact about the camera.
	function paintStock() {
		openGroupFolds();
		let shown = 0, known = 0, offN = 0;
		for (const f of state.fields) {
			if (!f.p || f.p.style.display === 'none' || f.p.hidden) continue;
			shown++;
			if (!f.schema || !schemaHasDefault(f.schema)) continue;
			known++;
			const off = String(f.getValue()) !== stockOf(f.schema);
			if (off) offN++;
			// The same count, said row by row. Which four of the seventeen the
			// head is talking about is the one thing it cannot say, and nothing
			// else on the row could say it either: the amber left border is
			// taken (it means unsaved), and the value alone does not tell you
			// what stock was. The ↺ is the free channel and the honest one — it
			// is the undo for exactly this fact, so it lights when there is
			// something to undo and hides when there is not.
			f.p.classList.toggle('mj-off-stock', off);
			if (f.setStock) f.setStock(off);
		}
		const note = document.getElementById('mj-stock-note');
		// Painted on every leaf, the note only on the ones that have a head:
		// renderLive, renderOsd and renderMotion draw their own, and the rows
		// under them are the same rows with the same question about them. This
		// used to return here first, which left those three leaves marking
		// nothing.
		if (!note) return;
		// The denominator is the rows on screen, so it matches what can be
		// counted; "all at stock" carries no number at all, because the honest
		// one is the number of *defaulted* fields and printing "all 9" beside
		// twelve visible rows invites exactly the wrong reading.
		note.textContent = !known ? ''
			: offN ? offN + ' of ' + shown + ' off stock'
				: 'all at stock';
		note.classList.toggle('mj-off-stock', offN > 0);
	}

	// ── a group fold (#585) ─────────────────────────────────────────────────
	//
	// A button and a body under it. The body is hidden="until-found" rather
	// than display:none, so the browser's own find-in-page reaches a setting
	// inside it and opens it on the way (beforematch), the same as the "?"
	// folds.
	//
	// It goes UNDER the card's two columns, full width, and holds a pair of
	// columns of its own, dealt like any other card's when it opens. Inside
	// the first column it made the whole card one narrow column: the rows
	// above it fell under SOLO_MAX, and the fold's eleven rows then ran down
	// that same column when opened. For the same reason the rows above it are
	// never solo -- they are not a card of a handful of rows, they are the
	// head of one whose rest is folded. Returns the column the group's rows
	// are drawn into.
	function groupFold(box, sec, name) {
		const outer = box.parentNode;
		const wrap = el('div', 'mj-grp-fold');
		const btn = el('button', 'mj-grp-fold-btn');
		btn.type = 'button';
		btn.innerHTML = '<span class="mj-tree-caret"></span>';
		btn.appendChild(document.createTextNode(name));
		const body = el('div', 'mj-grp-fold-body');
		body.id = 'mj-fold-' + sec + '-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
		btn.setAttribute('aria-controls', body.id);
		const cols = el('div', 'mj-cols');
		cols.appendChild(el('div', 'mj-col'));
		cols.appendChild(el('div', 'mj-col'));
		body.appendChild(cols);
		state.cols.push(cols);
		wrap.appendChild(btn);
		wrap.appendChild(body);
		outer.dataset.solo = 'off';
		outer.after(wrap);
		setGroupFold(wrap, false);
		btn.addEventListener('click', () =>
			setGroupFold(wrap, btn.getAttribute('aria-expanded') !== 'true'));
		body.addEventListener('beforematch', () => setGroupFold(wrap, true));
		return cols.firstElementChild;
	}

	function setGroupFold(wrap, open) {
		const btn = wrap.querySelector(':scope > .mj-grp-fold-btn');
		const body = wrap.querySelector(':scope > .mj-grp-fold-body');
		if (!btn || !body) return;
		btn.setAttribute('aria-expanded', String(open));
		if (open) body.removeAttribute('hidden');
		else body.setAttribute('hidden', 'until-found');
		// Shut, the rows measure nothing and were dealt as nothing; open, they
		// are dealt now that they have a height. Moving them cannot move the
		// button, which is above them.
		if (open) {
			dealCols(body.querySelector(':scope > .mj-cols'));
			foldHints();
		}
	}

	// Opens, never shuts: a fold holding a row that is set away from stock, or
	// that has an unsaved edit, or that a search matched, is not allowed to
	// hide it. Shutting is the reader's own business. Run from paintStock(),
	// which every edit, save, reset and load already goes through.
	function openGroupFolds() {
		document.querySelectorAll('#mj-settings-form .mj-grp-fold').forEach(wrap => {
			const body = wrap.querySelector(':scope > .mj-grp-fold-body');
			if (!body || !body.hasAttribute('hidden')) return;
			const held = state.fields.some(f => f.p && body.contains(f.p) &&
				(f.getValue() !== state.initial[f.dot] ||
					String(f.getValue()) !== (f.schema && schemaHasDefault(f.schema)
						? stockOf(f.schema) : '')));
			if (held || body.querySelector('mark')) setGroupFold(wrap, true);
		});
	}

	function schemaHasDefault(schema) {
		return Object.prototype.hasOwnProperty.call(schema, 'default');
	}

	// The default as the CONTROL would serialise it, or the two are not
	// comparable: an array control reads back as ", "-joined (getValue →
	// _rows().join(', ')) while String([a,b]) joins on a bare comma, so an
	// untouched two-region default would count as off stock. Every array
	// default majestic ships today is [], which stringifies to "" either way —
	// this is the case that has not bitten yet, not the one that cannot.
	function stockOf(schema) {
		const def = schema.default;
		return Array.isArray(def) ? def.join(', ') : String(def);
	}

	// `skip` is a set of dots a caller has already mounted elsewhere on the same
	// leaf, so the ordinary rows do not draw them a second time.
	// The group head both an object subtree and a flat section's heading use:
	// micro-caps name and a hairline to the column edge, rather than a 20px
	// grey <h5> that outweighed every label under it.
	function head(container, label, note) {
		const h = el('div', 'mj-live-grp-head');
		const t = el('span', 'mj-cap');
		t.textContent = label;
		h.appendChild(t);
		h.appendChild(el('span', 'mj-live-rule'));
		if (note) {
			const n = el('span', 'mj-live-note');
			n.textContent = note;
			h.appendChild(n);
		}
		container.appendChild(h);
		return h;
	}

	// head() under a name renderLive can reach: it has a `head` of its own, the
	// leaf's title row, which shadows this one inside it.
	function groupHead(container, label, note) { return head(container, label, note); }

	// The named keys of `props`, in the order they were named.
	function pick(props, order) {
		const out = {};
		order.forEach((k) => { if (k in props) out[k] = props[k]; });
		return out;
	}

	// `flat` renders the given properties with no group walk. It is what the
	// group walk itself calls, so a section that has headings does not re-enter
	// them for every group and recurse forever.
	function renderProps(container, basePath, props, skip, flat) {
		// Scalars first, object subtrees after. An object renders as a labelled
		// group and everything below its heading reads as part of it, so a scalar
		// sibling that happens to come later in the schema is captured by it:
		// isp.blkCnt — memory blocks for the encoder — read as an iris setting,
		// which is where nobody would look for it.
		const keys = Object.keys(props);
		let ordered = keys.filter(k => !isGroup(props[k])).concat(keys.filter(k => isGroup(props[k])));

		// A flat section can still be grouped. nightMode has no object subtrees,
		// so every one of its nineteen controls arrived in one undifferentiated
		// deal; mj-tree.js names the headings and their order, and they are
		// drawn with the same micro-caps head an object group gets, so a reader
		// cannot tell the two apart. Anything the map does not name is rendered
		// after the last heading rather than dropped — a key the daemon adds
		// tomorrow appears, instead of silently not being there.
		const secGroups = flat ? null : sectionGroups(basePath);
		if (secGroups) {
			const named = new Set();
			secGroups.forEach(g => g.keys.forEach(k => named.add(k)));
			for (const g of secGroups) {
				const mine = g.keys.filter(k => keys.indexOf(k) >= 0);
				// A heading with nothing under it is furniture; a build without
				// these keys should not grow an empty rule.
				// Nor one whose rows are all drawn somewhere else: the isp
				// groups are lifted onto the Live leaf whole, and on the isp page
				// their headings would stand over nothing.
				if (!mine.some(k => {
					const d = basePath + '.' + k;
					return !EXCLUDE.has(d) && !MAP_DOTS[d] && !twilightHidden(d, props[k]) && !lifted().has(d) && !(skip && skip.has(d));
				})) continue;
				if (g.label) head(container, g.label, g.note);
				renderProps(container, basePath, pick(props, mine), skip, true);
			}
			ordered = ordered.filter(k => !named.has(k));
			if (!ordered.length) return;
		}

		for (const key of ordered) {
			const dot = basePath + '.' + key;
			if (EXCLUDE.has(dot)) continue;
			const sub = props[key];
			if (sub && sub['x-hidden']) continue; // superseded; see mj-tree.js
			if (lifted().has(dot)) continue;      // mounted on the Live leaf, beside the picture
			if (skip && skip.has(dot)) continue;
			if (isGroup(sub)) {
				head(container, sub.title || titleCase(key));
				renderProps(container, dot, sub.properties);
				continue;
			}
			const eff = getDotted(state.config, dot);
			// The four wiring pins render hidden rather than not at all: the pin
			// map above the form is what edits them, but they stay real fields
			// so dirty tracking, Save and the per-row reset keep working on them
			// without knowing a map exists.
			// A value that belongs on another field's rows (x-row-of: a
			// quality offset per region of interest) renders hidden the same
			// way, and that field's rows edit it.
			const rowOf = sub && sub['x-row-of'] && typeof sub['x-row-of'].field === 'string'
				&& props[sub['x-row-of'].field];
			const field = renderField(container, dot, key, sub, eff,
				(MAP_DOTS[dot] || twilightHidden(dot, sub) || rowOf) ? { hidden: true } : undefined);
			if (field) {
				state.fields.push(field);
				state.initial[dot] = field.getValue();
			}
		}
	}

	// Evaluate a visibleWhen condition against the controlling field's value.
	// Supports equals (v === value), notEquals (v !== value) and in (v is one
	// of a list). An unrecognised operator returns true — a field is shown
	// rather than stranded invisible when a newer schema uses a condition this
	// build does not know yet.
	// One implementation of "does this condition hold", shared with x-requires
	// and tested in mj-requires.js. A missing module leaves every conditional
	// row shown and every requirement satisfied, which is the same fail-open
	// direction the operator itself takes.
	function visMatches(vw, v) {
		return REQ ? REQ.matches(vw, v) : true;
	}

	// Is an x-requires condition met? Unlike visibleWhen, whose `field` is a
	// sibling, this one names an absolute dotted path — what decides a setting's
	// fate is rarely its neighbour, and the case this exists for
	// (outgoing.substream needing video1.enabled) spans two tabs. So the
	// controlling field is usually NOT mounted, and the value comes from the
	// saved config; a mounted control still wins where the two share a page, so
	// an unsaved edit is reflected the same way fieldVisible reflects one.
	//
	// Shares visMatches, and with it the fail-open rule: an operator this build
	// does not understand counts as satisfied, so a newer schema can never
	// strand a warning on screen that nothing on the page can clear.
	function reqNotice(req, getSelf) {
		if (!REQ) return '';
		return REQ.notice(req, {
			self: getSelf,
			mounted: (dot) => {
				const f = (state.fields || []).find(x => x.dot === dot);
				return f ? f.getValue() : undefined;
			},
			saved: (dot) => getDotted(state.config, dot),
			// withLive, or a live-classified controlling field has no default to
			// find: sectionFields skips x-live keys unless asked for them, since
			// the Picture leaf lifts those out of their own sections.
			// The lift is about where a control is DRAWN; this is asking the
			// schema what the key defaults to, and an unresolvable controlling
			// field makes met() fail open and the warning never draw at all.
			fallback: (dot) => {
				const g = sectionFields(dot.split('.')[0], true).find(x => x.dot === dot);
				return g && g.sub ? g.sub.default : undefined;
			},
		});
	}

	function applyVisibility() {
		state.visUpdaters = [];
		const controllers = new Set();
		const byDot = {};
		for (const f of state.fields) byDot[f.dot] = f;
		for (const f of state.fields) {
			const conds = visConds(f.schema && f.schema.visibleWhen);
			if (!conds.length) continue;
			const parent = f.dot.slice(0, f.dot.lastIndexOf('.'));
			const ctrls = conds.map((c) => ({ c: c, ctrl: byDot[parent + '.' + c.field] }))
				.filter((x) => x.ctrl);
			if (!ctrls.length) continue;
			// A row hidden for the strip (x-twilight) stays hidden whatever its
			// rule says: the strip is what shows for it.
			if (f.p.hidden) continue;
			const update = () => {
				f.p.style.display = ctrls.some((x) => visMatches(x.c, x.ctrl.getValue())) ? '' : 'none';
			};
			ctrls.forEach((x) => {
				x.ctrl.control.addEventListener('change', update);
				x.ctrl.control.addEventListener('input', update);
				controllers.add(x.ctrl);
			});
			state.visUpdaters.push(update);
			update();
		}
		// A frame-rate bound that depends on the chosen resolution has to move
		// with it. Same shape as the visibleWhen pass above — find the sibling,
		// listen to it — but what it updates is the control's range rather than
		// whether the row is on screen.
		//
		// The value is clamped as the bound falls: leaving 60 in a control whose
		// maximum has just become 26 offers a number the daemon will refuse, and
		// a <input type="range"> silently reports the maximum anyway while the
		// number box keeps showing 60. Neither is a state to save from.
		for (const f of state.fields) {
			if (!f.schema || !f.schema['x-fps-caps'] || !window.MajesticFps)
				continue;
			const parent = f.dot.slice(0, f.dot.lastIndexOf('.'));
			const sizeCtrl = byDot[parent + '.size'];
			if (!sizeCtrl || !f.control) continue;

			const retune = () => {
				const size = siblingSize(f.dot, 'size');
				const bound = window.MajesticFps.boundFor(f.schema, size);
				if (!isNum(bound)) return;

				// The SEMANTIC value, before touching max, and not
				// f.control.value. Two reasons, and they are different traps.
				//
				// Lowering the max of an <input type="range"> runs the browser's
				// value-sanitisation algorithm and clamps .value on the spot, so
				// a "did it need clamping?" test asked afterwards always answers
				// no — that is how a 2560x1440 row came to show 64 with the
				// slider sitting at its 26 maximum.
				//
				// And a range input cannot hold "no value" at all: given
				// value="" the browser parks the thumb at the midpoint and reads
				// that back as if somebody had chosen it. The page keeps the
				// truth beside the control and getValue() answers with it.
				const before = f.getValue ? String(f.getValue()) : String(f.control.value);

				f.control.max = String(bound);
				f.control.setAttribute('max', String(bound));
				const num = f.p && f.p.querySelector('.mj-live-num');
				if (num) {
					num.max = String(bound);
					num.setAttribute('max', String(bound));
				}

				// Repaint through the control's own setter, never by dispatching
				// `input`. The range branch treats an input event as a human
				// moving the thumb and records the field as chosen, so a
				// synthetic one would turn an untouched frame rate into an
				// invented number and put it in the next save — on page load, on
				// every camera, without anyone touching the control.
				const repaint = (val) => {
					if (f.control._set) f.control._set(val);
					else f.control.value = val;
				};

				// Unset stays unset. The track's meaning changed under it, which
				// is exactly what the repaint is for, but nothing was chosen.
				if (before === '') {
					repaint('');
					return;
				}

				const after = String(Math.min(Number(before), bound));
				repaint(after);

				// Only when the number actually moved: `change` is what the dirty
				// count and the save set read, and firing it on every resolution
				// touch would mark the field edited when nothing about it was.
				if (after !== before)
					f.control.dispatchEvent(new Event('change', { bubbles: true }));
			};

			// On the resolution's ROW, not its select. "Custom…" puts the
			// effective value in a separate text input beside the dropdown, so a
			// listener on the select alone never hears an operator type one —
			// the bound stayed tied to whatever preset was chosen before, and
			// offered a rate belonging to a resolution no longer selected.
			// Both events bubble, and siblingSize() reads the field's value
			// rather than the select's, so one listener covers both controls.
			const sizeRow = sizeCtrl.p || sizeCtrl.control;
			sizeRow.addEventListener('change', retune);
			sizeRow.addEventListener('input', retune);
			retune();
		}

		// An x-requires condition names an absolute path, so its controlling
		// field is usually on another tab and the saved config answers for it.
		// Where it does happen to share the page, an unsaved edit to it has to
		// repaint the warning, exactly as it moves a visibleWhen row.
		for (const u of state.reqUpdaters || []) {
			// Every field the condition consults, since `any` and `all` name
			// more than one. Missing the second of them would leave the warning
			// correct on mount and stale under exactly the edit that clears it.
			for (const dot of REQ ? REQ.fields(u.req) : []) {
				const ctrl = byDot[dot];
				if (!ctrl || ctrl.dot === u.dot) continue;
				ctrl.control.addEventListener('change', u.paint);
				ctrl.control.addEventListener('input', u.paint);
			}
		}

		// Flipping a controller changes which rows exist, so anything that counts
		// rows has to run again — once per controller, and only once every
		// dependent row has been shown or hidden.
		//
		// Registered after the loop, not inside it: listeners fire in the order
		// they were added, so attaching this beside the first dependent field's
		// update() ran it after that one row and before the other seven. Setting
		// isp.iris.type to DC reveals eight rows and the count read one of them —
		// "1 of 13 off stock" against thirteen rows on a screen showing twenty.
		for (const ctrl of controllers) {
			// foldHints, because a row this controller reveals was display:none
			// when the page last measured — height 0, which is deliberately
			// UNKNOWN rather than "it fits", so it is still carrying no verdict
			// at all. Not layoutCols: re-dealing the columns on a visibility
			// change is #189 exactly, and the comment on that function says so.
			const recount = () => {
				paintStock();
				foldHints();
				if (state.q.trim()) buildNav();
			};
			ctrl.control.addEventListener('change', recount);
			ctrl.control.addEventListener('input', recount);
		}
	}

	// Choices the schema says can do nothing until something else is set
	// (x-enum-requires, in x-requires' own vocabulary) are held back while it
	// is not, with the reason under the row -- rather than accepted and then
	// explained. Never the choice the field holds now or was saved with: that
	// is taken away from nobody, and moving off a saved choice must not make
	// it impossible to come back to.
	function paintEnumHolds() {
		(state.fields || []).forEach((f) => {
			const map = f.schema && f.schema['x-enum-requires'];
			if (!map || !f.control || !f.control.options || !f.p) return;
			const cur = String(f.getValue()), saved = String(state.initial[f.dot]);
			const held = [];
			let why = '';
			Array.prototype.forEach.call(f.control.options, (op) => {
				const req = map[op.value];
				const msg = req ? reqNotice(req, () => f.getValue()) : '';
				op.disabled = !!msg && op.value !== cur && op.value !== saved;
				op.title = op.disabled ? msg : '';
				if (op.disabled) {
					held.push(op.textContent);
					why = why || msg;
				}
			});
			let note = f.p.querySelector('.mj-enum-held');
			if (!held.length) {
				if (note) note.remove();
				return;
			}
			if (!note) {
				note = el('div', 'hint mj-requires mj-enum-held');
				f.p.appendChild(note);
			}
			note.textContent = held.join(', ') + ': ' + why;
		});
	}

	function runVisibility() {
		(state.visUpdaters || []).forEach(u => u());
		showSchedule();
		paintEnumHolds();
		// a saved edit can have met or broken a requirement on this page
		(state.reqUpdaters || []).forEach(u => u.paint());
		// what is on screen just changed, and the head counts what is on screen
		paintStock();
	}

	// At or below this many visible rows a section stays in one column.
	const SOLO_MAX = 4;

	// Deal the section's rows into the two columns of .mj-cols.
	//
	// The rows used to flow through a CSS multi-column box, which re-balances
	// itself every time a visibleWhen row is shown or hidden: flipping one
	// select pushed unrelated rows across the fold, and at some widths pushed
	// the very select being edited across it (#189). So the split is decided
	// here instead — at mount and on resize, never while a row toggles. Showing
	// or hiding a row then only moves what is under it in its own column, which
	// is what makes the form predictable to edit.
	// Every .mj-cols the page put up, not one. The Picture leaf can
	// carry more than one card under its deck — a section it lifted keys out of
	// gets a card of its own — and a box nobody deals keeps all of its rows in
	// the first column with the second one empty beside it, which is the
	// half-empty grid line tools/check-layout.mjs exists to catch.
	function layoutCols() {
		(state.cols || []).forEach(dealCols);
	}

	function dealCols(box) {
		// below md the columns stack, and every split reads the same stacked
		if (!box || !WIDE.matches) return;
		const a = box.children[0], b = box.children[1];
		if (!a || !b) return;
		// document order, wherever the last deal left them
		const items = Array.from(a.children).concat(Array.from(b.children));
		if (!items.length) return;

		// A handful of rows does not want two columns. Two rows dealt in half are
		// one row beside one row across 966px of card — image was that section
		// while its six live knobs sat on the Live leaf and the rest did not, and
		// a two-row section will exist again. Under the cut they stay in one
		// column at a readable measure and the second column is not drawn at all,
		// divider included.
		// Rows only: a group heading is not a setting, and counting it would spend
		// a section's budget on its own furniture — four controls under one
		// heading would be dealt into two columns while claiming to be under the
		// limit.
		const shown = items.filter(it => it.offsetHeight && it.classList.contains('mj-row')).length;
		const solo = box.dataset.solo !== 'off' && shown <= SOLO_MAX;
		box.classList.toggle('mj-solo', solo);
		if (solo) {
			if (b.childElementCount) {
				const held = grabFocus(box);
				items.forEach(it => a.appendChild(it));
				restoreFocus(held);
			}
			return;
		}

		// Both columns are flex: 1 1 0, so each row already measures at the
		// width it keeps on either side of the fold — nothing has to be moved
		// to size it first.
		const rows = rowBoxes(items);
		if (!rows.length) return;

		// Where each row would sit if they all ran down one column, so that a
		// candidate's two column heights can be read off as differences. Facing
		// margins between two rows in the same column collapse to the larger of
		// the pair; the top margin of the first row and the bottom margin of the
		// last are kept whole, because a flex item is its own block formatting
		// context and cannot collapse them away.
		const y = [];
		let run = rows[0].mt;
		rows.forEach((r, i) => {
			y.push(run);
			run += r.h + (i + 1 < rows.length ? Math.max(r.mb, rows[i + 1].mt) : r.mb);
		});
		const total = run;

		// visible rows lying to the left of each possible cut
		const seen = [0];
		items.forEach(it => seen.push(seen[seen.length - 1] + (it.offsetHeight ? 1 : 0)));

		// The cut that leaves the taller column as short as it can be. Both
		// heights come from the rows' own boxes rather than from where the last
		// deal put them, so a given width always picks the same cut however the
		// rows are arranged when this runs.
		// A section with headings is cut BETWEEN groups wherever one will do.
		// Cutting inside a group strands its tail at the top of the second
		// column under no heading at all — Day / Night's four switching
		// settings split that way, and the last of them read as belonging to
		// whatever heading came next (#325). Balance is worth less than a row
		// sitting under the words that name it.
		const heads = items.filter(it => it.offsetHeight &&
			it.classList.contains('mj-live-grp-head')).length;
		const onlyHeads = heads > 1;

		const choose = (headsOnly) => {
			let best = Infinity, at = items.length;
			for (let i = 1; i <= items.length; i++) {
				// a group heading belongs to the rows under it, so it must not
				// be left as the last thing in a column
				if (i < items.length && items[i - 1].classList.contains('mj-live-grp-head')) continue;
				// ...and the second column should open with one, not with the
				// remains of the group the first column was in the middle of.
				if (headsOnly && i < items.length &&
					!items[i].classList.contains('mj-live-grp-head')) continue;
				const n = seen[i];
				const left = n ? y[n - 1] + rows[n - 1].h + rows[n - 1].mb : 0;
				const right = n < rows.length ? rows[n].mt + total - y[n] : 0;
				const taller = Math.max(left, right);
				if (taller < best) { best = taller; at = i; }
			}
			return { best, at };
		};

		// Falling back rather than insisting: a section whose every group is
		// enormous would otherwise pile the whole thing into one column, which
		// is worse than a straddled heading.
		let pick = onlyHeads ? choose(true) : choose(false);
		if (onlyHeads && (pick.at === items.length || pick.best > total * 0.75)) pick = choose(false);
		const cut = pick.at;
		if (cut === a.children.length) return;   // already dealt this way

		// re-parenting blurs whatever control the user is in, which resizing
		// the window mid-edit would otherwise do
		const held = grabFocus(box);
		items.forEach((it, i) => (i < cut ? a : b).appendChild(it));
		restoreFocus(held);
	}

	// The visible rows with the box each one occupies. A row costs its column
	// more than offsetHeight — a column of short switch rows is mostly the
	// margins between them — so the margins are read too. Hidden rows are left
	// out entirely: they take up no space, and dropping them here is what keeps
	// them free on whichever side of the fold they fall.
	function rowBoxes(items) {
		return items.filter(it => it.offsetHeight).map(it => {
			const cs = getComputedStyle(it);
			return {
				h: it.offsetHeight,
				mt: parseFloat(cs.marginTop) || 0,
				mb: parseFloat(cs.marginBottom) || 0,
			};
		});
	}

	// Moving a node re-parents it, so anything focused inside has to be picked
	// up and put back — text selection included, or a caret mid-word jumps to
	// the end of the field.
	function grabFocus(box) {
		const node = document.activeElement;
		if (!node || !box.contains(node)) return null;
		let sel = null;
		// number and range inputs throw on .selectionStart rather than answer null
		try { sel = [node.selectionStart, node.selectionEnd]; } catch (e) { /* no selection */ }
		return { node, sel };
	}

	function restoreFocus(held) {
		if (!held) return;
		held.node.focus();
		if (!held.sel || held.sel[0] == null) return;
		try { held.node.setSelectionRange(held.sel[0], held.sel[1]); } catch (e) { /* no selection */ }
	}

	// The resolution a channel will actually run at, for a sibling field that
	// has to reason about it.
	//
	// Empty is a VALUE here, not a missing one: the picker's first entry is
	// "Auto · sensor native", which stores nothing and lets the camera use the
	// sensor's own size. Reading that as "unset, go and look at the saved
	// config" is how choosing Auto left the frame rate bounded by the
	// resolution the operator had just navigated away from.
	//
	// So an on-page control answers for itself, empty included, and empty then
	// resolves through the schema: `default` is what the daemon says an unset
	// size comes up as, `x-native` the sensor's own geometry behind it.
	function siblingSize(dot, key) {
		const parent = dot.slice(0, dot.lastIndexOf('.'));
		const sibDot = parent + '.' + key;
		const f = (state.fields || []).find(x => x.dot === sibDot);

		let v;
		if (f && f.getValue) {
			v = f.getValue();
		} else {
			v = getDotted(state.config, sibDot);
		}
		if (v !== undefined && v !== null && String(v) !== '') return String(v);

		const sub = f && f.schema
			? f.schema
			: (((state.schema.properties || {})[parent] || {}).properties || {})[key];
		if (sub) {
			if (sub.default) return String(sub.default);
			if (sub['x-native']) return String(sub['x-native']);
		}
		return '';
	}

	function renderField(container, dot, key, sub, eff, opts) {
		opts = opts || {};
		const live = !!opts.live;
		// One number the camera keeps as text (x-numeric: a font scale of
		// "1.0") is drawn as the number it is, with the bounds it declares.
		// What is saved is still the text the control holds.
		if (sub && sub.type === 'string' && sub['x-numeric'] && typeof sub['x-numeric'] === 'object') {
			const n = sub['x-numeric'];
			sub = Object.assign({}, sub, { type: 'number', minimum: n.minimum, maximum: n.maximum });
		}
		// The NETIP password is kept as the hash XMEye/CMS clients send, and
		// the schema names it for what is stored ("Hash of password"). The
		// owner knows the password, not the hash, so the row takes the
		// password and saves its hash (netip-hash.js); its name and hint say
		// what to type. Without the module the row stays the schema's.
		const netipHash = dot === 'netip.password' && sub && sub.type === 'string'
			&& window.NetipHash ? window.NetipHash : null;
		if (netipHash) {
			sub = Object.assign({}, sub, {
				title: 'Password',
				hint: 'What XMEye and CMS clients sign in with. The camera keeps only its hash. '
					+ 'With No password, any of them that can reach the camera signs in with the username alone.',
			});
		}
		// A field's sibling as it stands NOW: the control if it is on the page,
		// else the config it loaded with. What x-title-when is evaluated
		// against, so a name follows the mode select as it moves, not after a
		// save.
		const base = dot.slice(0, dot.lastIndexOf('.'));
		const siblingValue = (name) => {
			const d = base + '.' + name;
			const f = (state.fields || []).find(x => x.dot === d);
			return f ? f.getValue() : getDotted(state.config, d);
		};
		// Rows the camera runs by itself when they are empty: it publishes the
		// value in force (x-metric) or renames the row by mode (x-title-when),
		// and an empty box reads "Auto · <what it is running>". A unit alone
		// does not make one: x-unit is only what the number is in, and
		// treating it as Auto too would draw a real 0 — a 0 ms hold, a 0 s
		// pre-roll — as an empty box.
		// `sub.type` and not `type`: this runs above that const, and reading it
		// here is the temporal-dead-zone throw the accessor comment below
		// describes, which takes every later field on the leaf with it.
		const expRow = !!(EXP && !live && (sub.type === 'integer' || sub.type === 'number') &&
			(sub['x-metric'] || sub['x-title-when']));
		// What the number is in, printed beside the box or the slider's
		// readout rather than inside the title.
		const unit = sub['x-unit'] ? String(sub['x-unit']) : '';
		const withUnit = (v) => unit
			? (EXP ? EXP.withUnit(Number(v), unit) : v + ' ' + unit) : String(v);
		const unitHtml = unit
			? '<span class="input-group-text mj-unit">' + esc(unit) + '</span>' : '';
		// the field's `title` is the short label; older schemas only had
		// `description`. `let`, because a field with x-title-when is renamed
		// when its mode changes, and the reset's confirm has to use the name the
		// row is showing.
		let desc = expRow ? EXP.titleFor(sub, siblingValue, key)
			: (sub.title || sub.description || key);
		// live knobs use the short label; everything else uses the title.
		// data-hl carries the raw text so highlightPanel() can re-mark the label
		// in place when the search term changes, without re-rendering the control
		// (which would throw away unsaved edits)
		const hlSpan = (t) => '<span data-hl="' + esc(t) + '">' + esc(t) + '</span>';
		const labelHtml = hlSpan(live ? liveLabel(key, sub) : desc);
		const liveCls = live ? ' mj-live-row' : '';
		const type = sub.type;
		const id = 'mjf-' + dot.replace(/\./g, '-');
		const hasDefault = schemaHasDefault(sub);
		// Files the camera offers for a path field (x-choices): the sensor
		// configurations, the IQ profiles. Read by the daemon when it builds
		// the schema, so the page lists exactly what the camera can open.
		const files = type === 'string' && sub['x-files'] && typeof sub['x-files'] === 'object'
			&& typeof sub['x-files'].dir === 'string' ? sub['x-files'] : null;
		const choices = files ? (Array.isArray(files.choices) ? files.choices.map(String) : []) : null;
		// A fixed-length number list kept as text (x-list): one box per
		// number, a grid for a matrix.
		const xlist = type === 'string' && sub['x-list'] && typeof sub['x-list'] === 'object'
			&& window.MajesticTable ? sub['x-list'] : null;
		const isFontFile = isFontPath(dot) && FONTS.length > 0;
		const enumVals = Array.isArray(sub.enum) ? sub.enum : null;
		// resolution picker for the video/jpeg size fields: a dropdown of named
		// presets + a "Custom…" escape hatch. Selected by the backend's
		// x-resolution flag, or by an explicit path allow-list so it still works
		// against older firmware (NOT a /\.size$/ match — that caught osd.size,
		// which is a font scale, not a resolution).
		const isResolution = type === 'string' &&
			(sub['x-resolution'] ||
				dot === 'video0.size' || dot === 'video1.size' || dot === 'jpeg.size');

		let p, control;

		// The field's two value accessors. They are declared here, above the widget
		// dispatch that builds `control`, and they reach `control._get`/`._set` on
		// every call rather than capturing whichever function is there when this
		// line runs. Both halves are the fix, and the second is what makes the first
		// safe.
		//
		// Capturing is how this crashed. The accessors used to sit at the bottom of
		// the function, beside the return that hands them out, which meant they
		// could not be declared until the branch assigning the hatches had run --
		// and the x-requires block well above them paints its warning on mount,
		// reading `getValue` to ask what the field is set to. A `const` reached
		// before its declaration is a ReferenceError, not an undefined, so the paint
		// threw, the throw left renderField, and it took every field after the
		// annotated one with it -- and the save bar, which is built after the fields
		// are. On the first camera whose schema carried the annotation the Outgoing
		// tab rendered three of its seven rows and could not be saved.
		//
		// Reading the hatches late is what retires the hazard rather than ruling it
		// out of bounds: there is no longer a line in this function above which the
		// field's value may not be read, so a new widget branch or annotation block
		// cannot reintroduce it by being written in the wrong place.
		//
		// Array fields canonicalise to a comma-joined string so dirty-tracking (a
		// plain !== against state.initial) keeps working; onSubmit splits it back
		// into a list before POSTing.
		const getValue = () => {
			if (control._get) return control._get();
			if (type === 'boolean') return control.checked ? 'true' : 'false';
			if (type === 'array') return control._rows().join(', ');
			return String(control.value);
		};

		const setValue = (v) => {
			if (control._set) return control._set(v);
			if (type === 'boolean') {
				control.checked = toBool(v);
			} else if (type === 'array') {
				control.querySelectorAll('.mj-array-row').forEach(r => r.remove());
				const arr = Array.isArray(v) ? v : (v ? String(v).split(/\s*,\s*/) : []);
				arr.forEach(x => { if (x) control._addRow(x); });
				if (control._sync) control._sync();
			} else {
				control.value = v !== undefined && v !== null ? String(v) : '';
				const show = p.querySelector('.show-value');
				if (show) show.textContent = control.value;
			}
		};

		// The bound the control is drawn with. For a field carrying x-fps-caps
		// this depends on a sibling — the resolution — so it is not sub.maximum,
		// and applyFpsCaps() below keeps it in step when that sibling changes.
		const fpsBound = (window.MajesticFps && sub && sub['x-fps-caps'])
			? window.MajesticFps.boundFor(sub, siblingSize(dot, 'size'))
			: null;
		if (isNum(fpsBound)) sub = Object.assign({}, sub, { maximum: fpsBound });
		// Whether this number is a slider, and on what track: at most a
		// hundred steps on the camera's own grain (EXP.sliderOf). A value
		// with a name of its own (x-special) is said by that name wherever
		// the row prints its figure.
		const sliderSpec = EXP ? EXP.sliderOf(sub)
			: (type === 'integer' && isNum(sub.maximum) && sub.maximum <= 100
				? { min: isNum(sub.minimum) ? sub.minimum : 0, max: sub.maximum, step: 1 } : null);
		const specialOf = (v) => EXP ? EXP.specialFor(sub, v) : '';
		// A number box with exactly one named value draws it the way the
		// Picture page draws Auto: the box empty, the name as its placeholder,
		// and emptying the box is choosing it (the de-jitter buffer's
		// Passthrough, the speaker's Always powered). Not for a slider, which
		// cannot be empty and prints the name in its readout instead.
		const specialKeys = (sub && sub['x-special'] && typeof sub['x-special'] === 'object')
			? Object.keys(sub['x-special']).filter(k => k !== '' && Number.isFinite(Number(k))) : [];
		const emptySpecial = (!live && !sliderSpec && !expRow && specialKeys.length === 1
			&& (sub.type === 'integer' || sub.type === 'number')) ? specialKeys[0] : null;

		if (live && type === 'integer' && isNum(sub.maximum)) {
			// The detent slider. Its fill runs from the schema's own default to
			// the current value rather than from the minimum, so a stock camera
			// shows no fill at all and one look down the column answers the
			// question an installer actually has: has anyone touched this, and
			// which way. The tick marks the default; the signed delta says how
			// far in numbers.
			p = el('p', 'range mj-row mj-live-row');
			const min = isNum(sub.minimum) ? sub.minimum : 0;
			const max = sub.maximum;
			const span = (max - min) || 1;
			// No declared default means no detent to run from: the fill starts
			// at the minimum, the tick and the delta are omitted, and ↺ has
			// nothing to reset to.
			const hasDef = isNum(sub.default);
			const def = hasDef ? sub.default : min;
			const v = isNumish(eff) ? Number(eff) : def;
			const pct = (n) => ((n - min) / span * 100);
			const name = esc(liveLabel(key, sub));
			p.innerHTML =
				'<label class="mj-live-name" for="' + id + '">' + labelHtml + '</label>' +
				'<span class="mj-live-track">' +
				'<span class="mj-live-bg"></span>' +
				(hasDef ? '<span class="mj-live-tick" style="left:' + pct(def).toFixed(3) + '%"></span>' : '') +
				'<span class="mj-live-fill"></span>' +
				'<input type="range" class="mj-live-input" id="' + id + '" min="' + min + '" max="' + max + '" step="1" value="' + v + '">' +
				'</span>' +
				'<input type="number" class="mj-live-num" min="' + min + '" max="' + max + '" step="1" value="' + v + '" aria-label="' + name + ' value">' +
				'<span class="mj-live-delta" aria-hidden="true"></span>' +
				'<button type="button" class="mj-live-rst" aria-label="Reset ' + name + ' to ' + def + '">' + ICON.reset + '</button>';
			control = p.querySelector('.mj-live-input');
			const num = p.querySelector('.mj-live-num');
			const fill = p.querySelector('.mj-live-fill');
			const delta = p.querySelector('.mj-live-delta');
			const rst = p.querySelector('.mj-live-rst');

			const paint = () => {
				const cur = Number(control.value);
				const lo = Math.min(cur, def), hi = Math.max(cur, def);
				fill.style.left = pct(lo).toFixed(3) + '%';
				fill.style.width = (pct(hi) - pct(lo)).toFixed(3) + '%';
				const d = cur - def;
				delta.textContent = (!hasDef || d === 0) ? '' : (d > 0 ? '+' + d : '−' + (-d));
				p.classList.toggle('mj-live-off', hasDef && d !== 0);
				if (num.value !== String(cur)) num.value = cur;
				rst.disabled = !hasDef || d === 0;
			};

			// Snap to the detent, but only under a pointer. Snapping on every
			// input would trap the arrow keys at the default (49 -> 50, 51 ->
			// 50) and put both of those values permanently out of reach.
			let dragging = false;
			const endDrag = () => { dragging = false; };
			control.addEventListener('pointerdown', () => { dragging = true; });
			control.addEventListener('pointerup', endDrag);
			control.addEventListener('pointercancel', endDrag);
			// Registered before renderField's own updateDirty/pushLive listeners
			// below, so the snapped value is what they read.
			control.addEventListener('input', () => {
				if (dragging && hasDef && Math.abs(Number(control.value) - def) <= 1)
					control.value = def;
				paint();
			});

			// The readout is an input, not a label: typing an exact value is
			// what a number is for, and a slider alone cannot hit one.
			const fromNum = () => {
				if (num.value === '') return;      // mid-edit, not a value yet
				let n = Number(num.value);
				if (!isFinite(n)) return;
				n = Math.max(min, Math.min(max, Math.round(n)));
				if (String(n) === control.value) return;
				control.value = n;
				control.dispatchEvent(new Event('input', { bubbles: true }));
			};
			num.addEventListener('input', fromNum);
			num.addEventListener('change', () => { fromNum(); paint(); });

			// A LOCAL reset: put the control on its default and leave the row
			// dirty. Everywhere else on this page ↺ calls /api/v1/reset and
			// persists immediately — here that would be the only control on the
			// leaf that writes the camera before Save, which is exactly the
			// confusion the layout is trying to remove.
			rst.addEventListener('click', () => {
				if (!hasDef) return;
				control.value = def;
				control.dispatchEvent(new Event('input', { bubbles: true }));
			});

			control._set = (val) => {
				control.value = isNumish(val) ? Number(val) : def;
				paint();
			};
			paint();
		} else if (type === 'boolean') {
			// The label goes above the switch, like every other type's, instead of
			// beside it: a switch row was 26px where a select row is 64, so a
			// column mixing the two had no rhythm, and the ↺ — which trails the
			// control — sat at a different x on a boolean than on anything else.
			// The lit word carries the state, the way the Live bar's toggles do:
			// a bare switch states its position but not what the position means.
			//
			// Live rows keep the inline shape. They are not wrapped in .mj-ctl
			// (see below), so the two-line form would leave the label stranded
			// above a switch with no rail to line up against.
			p = el('p', 'boolean mj-row' + liveCls);
			p.innerHTML = live
				? '<span class="form-check form-switch">' +
					'<input type="checkbox" id="' + id + '" class="form-check-input">' +
					'<label for="' + id + '" class="form-check-label">' + labelHtml + '</label>' +
					'</span>'
				: '<label for="' + id + '" class="form-label">' + labelHtml + '</label>' +
					'<span class="form-check form-switch">' +
					'<input type="checkbox" id="' + id + '" class="form-check-input">' +
					'</span>' +
					'<span class="mj-state" aria-hidden="true"></span>';
			control = p.querySelector('input');
			control.checked = toBool(eff);
			const word = p.querySelector('.mj-state');
			if (word) {
				const paintState = () => {
					word.textContent = control.checked ? 'On' : 'Off';
					word.classList.toggle('mj-state-on', control.checked);
				};
				control.addEventListener('change', paintState);
				// refresh() and onReset() push values in through setValue and fire
				// no events, so the word has to be repainted on that path too —
				// the same _set hatch the detent slider uses.
				control._set = (v) => { control.checked = toBool(v); paintState(); };
				paintState();
			}
		} else if (sliderSpec) {
			p = el('p', 'range mj-row' + liveCls);
			// A frame rate of 0 is this field's own declared default — the
			// sensor's rate, which the camera names beside it — and a track
			// that starts at 1 cannot show it: the browser sanitises the value
			// up to the floor, so a camera delivering 25 reads as 1 frame a
			// second and the row counts as off stock. Where the camera names
			// the sensor's rate, the track starts at 0 whatever floor the
			// schema carries, which is what keeps this right on a camera whose
			// schema still puts the default outside its own range.
			const min = (isNum(sub['x-fps-sensor']) && Number(sub.default) === 0)
				? 0
				: sliderSpec.min;
			const max = sliderSpec.max;
			const v = isNumish(eff) ? String(eff) : '';
			p.innerHTML =
				'<label for="' + id + '" class="form-label">' + labelHtml + '</label>' +
				'<span class="input-group">' +
				'<input type="range" id="' + id + '" class="form-control form-range" min="' + min + '" max="' + max + '" step="' + sliderSpec.step + '" value="' + esc(v) + '">' +
				'<span class="input-group-text show-value"></span>' +
				'</span>';
			control = p.querySelector('input');
			const show = p.querySelector('.show-value');
			// A range input cannot be empty. Given value="" the browser runs its
			// value-sanitisation algorithm and parks the thumb at the midpoint of
			// the track — min + (max − min) / 2, snapped up to a whole step — and
			// .value then reads that number back as if somebody had chosen it.
			// So a field with no value in the config draws a thumb halfway along
			// a track, which is what a chosen value looks like: the night gain
			// multiple (1–64, no default) sits at 33, and the reference
			// enhancement layers (0–3) sit at 2 of 3, two thirds of the way
			// across (#416).
			//
			// `chosen` is the page's own record of whether anything is set, kept
			// beside the control rather than read back out of the display, and it
			// is what getValue() answers with — so an untouched field stays clean
			// through dirty tracking, Save and the x-requires notes.
			//
			// The row then has to SAY so, because the thumb cannot. The readout
			// beside the track prints the word instead of standing empty, and
			// .mj-unset takes the thumb off the track until the pointer or the
			// keyboard reaches for it: a blank readout is an absence, and an
			// absence is what the reporter of #416 read as the number 33.
			let chosen = v !== '';
			// A frame rate of 0 is not a rate: it is "run at whatever the sensor
			// mode gives", which the camera publishes as x-fps-sensor and is the
			// state a channel nobody has configured is in. Printing the number
			// says a camera delivering 25 is delivering 0 — and with the floor
			// that used to sit at 1, the control rounded that up and said 1.
			const sensorFps = isNum(sub['x-fps-sensor']) ? sub['x-fps-sensor'] : null;
			const paint = () => {
				show.textContent = !chosen ? UNSET_WORD
					: (sensorFps !== null && Number(control.value) === 0)
						? 'Auto · ' + withUnit(sensorFps)
						: specialOf(control.value) || withUnit(control.value);
				p.classList.toggle('mj-unset', !chosen);
			};
			// Any input is a choice — a drag, a click on the track, an arrow key.
			// Registered before renderField's own updateDirty listener below, so
			// the value it reads is already a chosen one.
			control.addEventListener('input', () => { chosen = true; paint(); });
			control._get = () => (chosen ? String(control.value) : '');
			control._set = (val) => {
				const s = val !== undefined && val !== null ? String(val) : '';
				chosen = s !== '';
				control.value = s;
				paint();
			};
			paint();
		} else if (expRow) {
			// A number the camera runs by itself when it is empty. A stored 0
			// draws empty too: to the daemon both hand the setting back, and a
			// box reading 0 says "off" to everyone else (#582). The greyed
			// placeholder says Auto and, where the camera publishes it, what
			// automatic currently resolves to — painted by paintExp below as
			// the heartbeat arrives. Typing a number overrides; emptying the box
			// posts null through clearsToNull, which removes the key.
			p = el('p', 'number mj-row mj-exp-row');
			const minA = isNum(sub.minimum) ? ' min="' + sub.minimum + '"' : '';
			const maxA = isNum(sub.maximum) ? ' max="' + sub.maximum + '"' : '';
			const stepA = type === 'number' ? ' step="any"' : ' step="1"';
			const v = isNumish(eff) && !EXP.isAuto(eff) ? String(eff) : '';
			p.innerHTML =
				'<label for="' + id + '" class="form-label">' + labelHtml + '</label>' +
				'<span class="input-group">' +
				'<input type="number" id="' + id + '" class="form-control text-end"' + minA + maxA + stepA +
				' value="' + esc(v) + '" placeholder="Auto">' +
				unitHtml +
				'</span>' +
				'<span class="mj-now"></span>';
			control = p.querySelector('input');
			// refresh() hands back what the config says, and a 0 there is Auto
			// here as well, or a save of an untouched row would read as a
			// change the next time the page looked.
			control._set = (val) => {
				control.value = EXP.isAuto(val) ? '' : String(val);
			};
		} else if (type === 'integer' || type === 'number') {
			p = el('p', 'number mj-row');
			const minA = isNum(sub.minimum) ? ' min="' + sub.minimum + '"' : '';
			const maxA = isNum(sub.maximum) ? ' max="' + sub.maximum + '"' : '';
			// A camera declares `number` for a quantity whose useful values sit
			// between the integers — isp.exposure, where the unit is a
			// millisecond and daylight is a fraction of one. `any` rather than a
			// step of our own: the schema says nothing about a grain, and
			// inventing one would refuse values the camera accepts.
			const xStep = isNum(sub['x-step']) && sub['x-step'] > 0 ? sub['x-step'] : null;
			const stepA = type === 'number' ? ' step="' + (xStep || 'any') + '"' : ' step="1"';
			const v = isNumish(eff) ? String(eff) : '';
			p.innerHTML =
				'<label for="' + id + '" class="form-label">' + labelHtml + '</label>' +
				'<span class="input-group">' +
				'<input type="number" id="' + id + '" class="form-control text-end"' + minA + maxA + stepA + ' value="' + esc(v) + '">' +
				unitHtml +
				'</span>' +
				(sub['x-special'] && emptySpecial === null ? '<span class="mj-now mj-special"></span>' : '');
			control = p.querySelector('input');
			if (emptySpecial !== null) {
				const name = specialOf(emptySpecial);
				control.placeholder = name;
				// The name is the reading here, as "Auto · 32" is on the
				// Picture page, so the box is sized to show all of it rather
				// than the 10rem a number gets: "Counted by the camera" was
				// cut to "Counted by th".
				p.classList.add('mj-named-row');
				control.style.setProperty('--mj-ph', (Math.max(name.length, 6) + 2) + 'ch');
				// Where a phone column still cannot hold it, the whole name is
				// a touch away, and the hint under the row says it too.
				control.title = name;
				const shown = (val) => (val === undefined || val === null || String(val).trim() === ''
					|| Number(val) === Number(emptySpecial)) ? '' : String(val);
				control.value = shown(eff);
				control._get = () => control.value.trim() === '' ? emptySpecial : control.value;
				control._set = (val) => { control.value = shown(val); };
			}
			// A value that names a mode says so beside the box: 0 on the
			// de-jitter buffer reads "Passthrough", not a buffer of nothing.
			const said = p.querySelector('.mj-special');
			if (said) {
				const paintSpecial = () => { said.textContent = specialOf(control.value); };
				control.addEventListener('input', paintSpecial);
				control.addEventListener('change', paintSpecial);
				control._set = (val) => {
					control.value = val === undefined || val === null ? '' : String(val);
					paintSpecial();
				};
				paintSpecial();
			}
		} else if (isResolution) {
			p = el('p', 'select mj-row mj-wide');
			const cur = eff !== undefined && eff !== null ? String(eff) : '';
			const max = parseWH(sub['x-max']);
			const min = parseWH(sub['x-min']);
			const native = parseWH(sub['x-native']);
			const arRef = native;                 // AR comes only from the real sensor native
			const nativeKey = native ? native.w + 'x' + native.h : '';
			// curated list filtered by the published caps (+ an optional extra
			// cap, used to keep the sub stream <= the live main resolution)
			const buildList = (extraMax) => {
				let list = RES_PRESETS.map(r => ({ w: r[0], h: r[1] }));
				if (max) list = list.filter(o => o.w <= max.w && o.h <= max.h);
				if (min) list = list.filter(o => o.w >= min.w && o.h >= min.h);
				// the sub stream has no x-native, so it inherits the main stream's
				// aspect ratio; jpeg (no native, no main) is left unfiltered by AR.
				// A sensor whose AR matches nothing at all keeps the whole list —
				// an advisory filter must never leave the user with no choice.
				const arSrc = arRef || extraMax;
				if (arSrc) {
					const target = arSrc.w / arSrc.h;
					const near = list.filter(o => arNear(o.w / o.h, target));
					if (near.length) list = near;
				}
				if (extraMax) list = list.filter(o => o.w <= extraMax.w && o.h <= extraMax.h);
				// the sensor native stays selectable even once it is no longer the
				// current value, so a stream can always be put back to full frame
				if (native && !list.some(o => o.w === native.w && o.h === native.h))
					list.push({ w: native.w, h: native.h });
				const c = parseWH(cur);   // always keep the current value selectable
				if (c && !list.some(o => o.w === c.w && o.h === c.h)) list.push(c);
				list.sort((a, b) => b.w * b.h - a.w * a.h);
				return list;
			};
			// An empty value means "let the firmware decide" for the fields that
			// document a fallback; elsewhere it is only offered when the field is
			// already unset, so the UI can show that state without inventing it.
			// A size whose empty value is not Auto but a mode of its own (the
			// custom-snapshot cap, where empty is off) says so by x-special.
			const emptyName = sub['x-special'] && typeof sub['x-special'][''] === 'string'
				? sub['x-special'][''] : '';
			const autoLabel = emptyName || RES_AUTO_LABEL[dot] || (cur ? '' : 'Auto · unset');
			const optsHtml = (list, selVal) => (autoLabel
				? '<option value=""' + (selVal === '' ? ' selected' : '') + '>' + esc(autoLabel) + '</option>'
				: '') + list.map(o => {
				const val = o.w + 'x' + o.h;
				const lbl = resLabel(o.w, o.h) + (val === nativeKey ? ' · Native' : '');
				return '<option value="' + esc(val) + '"' + (val === selVal ? ' selected' : '') + '>' + esc(lbl) + '</option>';
			}).join('') + '<option value="' + RES_CUSTOM + '">Custom…</option>';
			p.innerHTML =
				'<label for="' + id + '" class="form-label">' + labelHtml + '</label>' +
				'<select class="form-select" id="' + id + '">' + optsHtml(buildList(), cur) + '</select>' +
				'<input type="text" class="form-control mt-1 mj-res-custom" placeholder="custom, e.g. 1920x1080" value="' + esc(cur) + '" style="display:none">';
			control = p.querySelector('select');
			const txt = p.querySelector('.mj-res-custom');
			const inList = (v) => Array.from(control.options).some(o => o.value === v && o.value !== RES_CUSTOM);
			// the value an empty field selects: the Auto entry where one exists,
			// Custom (with an empty box) otherwise
			const emptyVal = () => autoLabel ? '' : RES_CUSTOM;
			const syncDisplay = () => {
				txt.style.display = control.value === RES_CUSTOM ? '' : 'none';
			};
			// focus belongs to syncCustom, which only ever runs from the select's
			// change event. Focusing from _set() would drag the viewport to
			// whichever custom box was refreshed last after every save (#127).
			const syncCustom = () => {
				syncDisplay();
				if (control.value === RES_CUSTOM) txt.focus();
			};
			// an off-list current value starts in Custom mode; an unset one
			// round-trips as "" and stays clean either way
			if (!cur) { control.value = emptyVal(); }
			else if (!inList(cur)) { control.value = RES_CUSTOM; }
			syncDisplay();
			control.addEventListener('change', syncCustom);
			txt.addEventListener('input', updateDirty);
			txt.addEventListener('change', updateDirty);
			// text box wins when Custom is active; otherwise the select value
			control._get = () => control.value === RES_CUSTOM ? String(txt.value).trim() : control.value;
			control._set = (v) => {
				const s = v == null ? '' : String(v);
				txt.value = s;
				control.value = s ? (inList(s) ? s : RES_CUSTOM) : emptyVal();
				syncDisplay();
			};
			// the sub stream is downscaled from the main, so it can't exceed it:
			// re-prune its options whenever the main resolution changes.
			if (dot === 'video1.size') {
				const rebuild = () => {
					const mainF = (state.fields || []).find(f => f.dot === 'video0.size');
					const mainWH = parseWH(mainF ? mainF.getValue() : (state.config.video0 || {}).size);
					const keep = control._get();
					control.innerHTML = optsHtml(buildList(mainWH), keep);
					control._set(keep);
				};
				p._rebuildRes = rebuild;
				rebuild();
			}
			if (dot === 'video0.size') {
				control.addEventListener('change', () => {
					const subF = (state.fields || []).find(f => f.dot === 'video1.size');
					if (subF && subF.p._rebuildRes) subF.p._rebuildRes();
				});
			}
		} else if (type === 'string' && enumVals && enumVals.length) {
			p = el('p', 'select mj-row');
			// short enums get a moderate width cap; long-option enums stay full-width.
			// Measured on the WORDS, not on the values: a titled member is as
			// long as its title, and a select does not wrap, it truncates --
			// so sizing "Follows day/night" by the four letters of `auto`
			// would clip it silently.
			const optText = enumVals.map(o => enumTitle(sub, o)
				|| (String(o) === '' ? 'Auto' : String(o)));
			if (optText.some(t => t.length > 14)) p.classList.add('mj-wide');
			// A select can only show a value it has an option for. majestic narrows
			// some enums to what that consumer can actually carry (outgoing.audioCodec
			// drops opus, which FLV cannot frame), but a hand-written majestic.yaml
			// can still pin one — and the daemon honours it deliberately. Without a
			// place to hold it the browser falls back to the first option and the page
			// reports a codec that is not the one in effect, so carry the live value
			// as an explicitly-unsupported entry instead.
			//
			// An ABSENT value is a different thing again, and the browser's
			// answer to it is the worst available: with nothing selected it
			// takes the FIRST option, which has no relationship to the key's
			// default — isp.slowShutter defaults to medium and would read
			// disabled, and nightMode.irCut defaults to auto and would read
			// off, which is a control claiming an actuator is parked and a
			// Save away from parking it. The schema states the default; a
			// reading that is not there resolves through it rather than
			// through option order.
			const dflt = sub.default === undefined || sub.default === null
				? '' : String(sub.default);
			const eff2 = eff === undefined || eff === null ? dflt : eff;
			const cur = eff2 === undefined || eff2 === null ? '' : String(eff2);
			const unlisted = cur !== '' && !enumVals.some(o => String(o) === cur);
			const opts =
				(unlisted ? option(cur, true, cur + ' (unsupported)') : '') +
				enumVals.map((o, i) => option(o, !unlisted && cur === String(o), optText[i])).join('');
			p.innerHTML =
				'<label for="' + id + '" class="form-label">' + labelHtml + '</label>' +
				'<select class="form-select" id="' + id + '">' + opts + '</select>';
			control = p.querySelector('select');
		} else if (type === 'string' && isFontFile) {
			// The faces installed on this camera, by name. The value is still the
			// path — nothing about the setting changes — and the row is a select
			// rather than a text box because the answer is a file that either
			// exists or does not, and a mistyped one draws nothing and says so
			// only in the log.
			//
			// The rule is that whatever is configured is always selectable, so
			// that the row states what is in effect rather than the first face
			// the scan happened to find — the same reason the enum branch above
			// carries an unsupported value. Three ways it can be something the
			// scan did not list. An overlay above the first may leave it empty,
			// which means the camera's own font. Overlay 0 has nowhere to
			// inherit from, so empty there is a font that will not load, and
			// saying "not set" is the only honest way to show it. And either may
			// name a file that is not there.
			p = el('p', 'select mj-row mj-wide');
			const cur = eff === undefined || eff === null ? '' : String(eff);
			const inherits = dot !== 'osd.font';
			const missing = cur !== '' && FONTS.indexOf(cur) < 0;
			const opts =
				(inherits ? option('', cur === '', 'Camera default')
					: cur === '' ? option('', true, 'Not set') : '') +
				(missing ? option(cur, true, fontName(cur) + ' (not installed)') : '') +
				FONTS.map(f => option(f, cur === f, fontName(f))).join('');
			p.innerHTML =
				'<label for="' + id + '" class="form-label">' + labelHtml + '</label>' +
				'<select class="form-select" id="' + id + '">' + opts + '</select>';
			control = p.querySelector('select');
		} else if (files) {
			// A file the camera keeps in one directory (x-files): what is
			// there, whatever is configured even when it is not there, and an
			// upload into the same place. The upload only puts the file on the
			// camera; choosing it is still an edit that Save sends.
			p = el('p', 'select mj-row mj-wide mj-file-row');
			const cur = eff === undefined || eff === null ? '' : String(eff);
			const emptyName = sub['x-special'] && typeof sub['x-special'][''] === 'string'
				? sub['x-special'][''] : 'Auto';
			const extra = cur !== '' && choices.indexOf(cur) < 0
				? option(cur, true, cur + (cur.indexOf('/') < 0 ? ' (by name)' : ' (not found)'))
				: '';
			const opts = option('', cur === '', emptyName) + extra +
				choices.map(c => option(c, cur === c, c.split('/').pop())).join('');
			p.innerHTML =
				'<label for="' + id + '" class="form-label">' + labelHtml + '</label>' +
				'<select class="form-select" id="' + id + '">' + opts + '</select>' +
				// Under the select rather than beside it: on a phone a
				// button in the same group squeezed the file name to a
				// few letters.
				'<button type="button" class="btn btn-sm btn-outline-secondary mt-1 mj-file-up">Upload…</button>' +
				'<input type="file" class="mj-file-in" hidden' +
				(files.accept ? ' accept="' + esc(String(files.accept)) + '"' : '') + '>' +
				'<span class="mj-now mj-file-note"></span>';
			control = p.querySelector('select');
			const pick = p.querySelector('.mj-file-in');
			const note = p.querySelector('.mj-file-note');
			p.querySelector('.mj-file-up').addEventListener('click', () => pick.click());
			pick.addEventListener('change', () => {
				const f = pick.files && pick.files[0];
				pick.value = '';
				if (!f) return;
				// A bare file name, into the declared directory and nowhere
				// else: the name comes from the reader's disk.
				if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(f.name)) {
					note.textContent = 'Rename the file to letters, digits, dots, dashes or underscores first.';
					return;
				}
				const dest = files.dir.replace(/\/+$/, '') + '/' + f.name;
				note.textContent = 'Uploading ' + f.name + '…';
				apiFetch('/upload', { method: 'POST', headers: { 'File-Location': dest }, body: f })
					.then(r => {
						if (!r.ok) throw new Error('HTTP ' + r.status);
						if (!Array.from(control.options).some(o => o.value === dest)) {
							const o = document.createElement('option');
							o.value = dest;
							o.textContent = f.name;
							control.appendChild(o);
						}
						control.value = dest;
						control.dispatchEvent(new Event('change', { bubbles: true }));
						note.textContent = f.name + ' is on the camera. Save to use it.';
					})
					.catch(e => { note.textContent = 'The camera did not take ' + f.name + ': ' + e.message; });
			});
		} else if (xlist) {
			// One labelled box per number, from what the camera declares: the
			// count, each cell's name and range, and a grid for a matrix. A
			// whole-number cell that can only be 0 or 1 is a switch. Empty in
			// every box clears the key (the camera's own value stands); a
			// partly filled list is sent as typed, for the camera to refuse.
			const TBL = window.MajesticTable;
			const cells = TBL.listCells(xlist);
			const rows = isNum(xlist.rows) && xlist.rows > 1 ? xlist.rows : 1;
			p = el('p', 'string mj-row mj-wide mj-list-row');
			p.innerHTML =
				'<label class="form-label">' + labelHtml + '</label>' +
				'<span class="mj-list' + (rows > 1 ? ' mj-list-grid' : '') + '" id="' + id + '"' +
				(rows > 1 ? ' style="--mj-list-cols:' + Math.ceil(cells.length / rows) + '"' : '') +
				'></span>';
			control = p.querySelector('.mj-list');
			const boxes = cells.map((c, i) => {
				const cell = el('label', 'mj-list-cell');
				const name = el('span', 'mj-list-name');
				name.textContent = c.label;
				const f = el('input', c.bool ? 'form-check-input' : 'form-control form-control-sm text-end');
				if (c.bool) {
					f.type = 'checkbox';
				} else {
					f.type = 'number';
					f.inputMode = c.integer ? 'numeric' : 'decimal';
					f.step = c.integer ? '1' : 'any';
					if (isNum(c.min)) f.min = c.min;
					if (isNum(c.max)) f.max = c.max;
				}
				f.setAttribute('aria-label', (desc || key) + ': ' + c.label);
				f.dataset.cell = String(i);
				cell.appendChild(name);
				cell.appendChild(f);
				control.appendChild(cell);
				return f;
			});
			control._get = () => TBL.joinList(boxes.map(f =>
				f.type === 'checkbox' ? (f.checked ? '1' : '0') : f.value));
			control._set = (val) => {
				const vals = TBL.parseList(val, cells.length);
				boxes.forEach((f, i) => {
					if (f.type === 'checkbox') {
						f.checked = vals[i] === '1';
						// Unset is not off: an empty list keeps the value
						// the camera shipped with, which may well be on.
						f.indeterminate = vals[i] === '';
					} else f.value = vals[i];
				});
			};
			control._set(eff);
			// A list of switches alone has no empty state to clear to, so an
			// untouched one must not read as a choice: the page sends nothing
			// until a switch is flipped.
			if (cells.every(c => c.bool)) {
				let touched = TBL.parseList(eff, cells.length).some(v => v !== '');
				const inner = control._get;
				control._get = () => touched ? inner() : '';
				const innerSet = control._set;
				control._set = (val) => {
					touched = TBL.parseList(val, cells.length).some(v => v !== '');
					innerSet(val);
				};
				boxes.forEach(f => f.addEventListener('change', () => { touched = true; }));
			}
			boxes.forEach(f => {
				f.addEventListener('input', () => updateDirty());
				f.addEventListener('change', () => updateDirty());
			});
		} else if (type === 'string' && sub['x-strings'] && window.MajesticTable) {
			// A list of text items the camera keeps comma-joined (x-strings:
			// the STUN/TURN servers): one row per item. A value that is a mode
			// rather than a list (x-special: "none" is local network only) is
			// a switch, and while it is on the rows are set aside, not lost.
			const TBL = window.MajesticTable;
			const ph = sub['x-strings'].placeholder ? String(sub['x-strings'].placeholder) : '';
			const modes = sub['x-special'] && typeof sub['x-special'] === 'object'
				? Object.keys(sub['x-special']).filter(k => k !== '' && typeof sub['x-special'][k] === 'string') : [];
			const mode = modes.length ? modes[0] : null;
			p = el('p', 'string mj-row mj-wide mj-strs-row');
			p.innerHTML =
				'<label class="form-label">' + labelHtml + '</label>' +
				'<span class="mj-strs" id="' + id + '">' +
				(mode ? '<span class="form-check form-switch mj-strs-mode"><input type="checkbox" class="form-check-input" id="' + id + '-mode">' +
					'<label class="form-check-label" for="' + id + '-mode">' + esc(sub['x-special'][mode]) + '</label></span>' : '') +
				'<span class="mj-strs-list"></span>' +
				'<button type="button" class="btn btn-sm btn-outline-secondary mt-1 mj-strs-add">+ Add</button>' +
				'</span>';
			control = p.querySelector('.mj-strs');
			const list = p.querySelector('.mj-strs-list');
			const addBtn = p.querySelector('.mj-strs-add');
			const sw = mode ? p.querySelector('.mj-strs-mode input') : null;
			const addRow = (val) => {
				const row = el('span', 'input-group input-group-sm mb-1 mj-strs-item');
				const inp = el('input', 'form-control');
				inp.type = 'text';
				inp.spellcheck = false;
				inp.placeholder = ph;
				inp.value = val || '';
				inp.addEventListener('input', () => updateDirty());
				const del = el('button', 'btn btn-outline-danger');
				del.type = 'button';
				del.textContent = '\u00d7';
				del.setAttribute('aria-label', 'Remove');
				del.addEventListener('click', () => { row.remove(); updateDirty(); });
				row.appendChild(inp);
				row.appendChild(del);
				list.appendChild(row);
			};
			const paintMode = () => {
				const on = !!(sw && sw.checked);
				list.hidden = on;
				addBtn.hidden = on;
			};
			control._get = () => (sw && sw.checked) ? mode
				: TBL.joinStrings(Array.from(list.querySelectorAll('input')).map(i => i.value));
			control._set = (val) => {
				list.innerHTML = '';
				const v = val === undefined || val === null ? '' : String(val).trim();
				const isMode = mode !== null && v.toLowerCase() === mode.toLowerCase();
				if (sw) sw.checked = isMode;
				(isMode ? [] : TBL.splitStrings(v)).forEach(addRow);
				paintMode();
			};
			control._set(eff);
			addBtn.addEventListener('click', () => {
				addRow('');
				const last = list.querySelector('.mj-strs-item:last-child input');
				if (last) last.focus();
				updateDirty();
			});
			if (sw) sw.addEventListener('change', () => { paintMode(); updateDirty(); });
		} else if (netipHash) {
			// The box is only ever the password being typed. What the camera
			// holds is a hash nobody can type back, so it is kept aside and
			// never put in the box: an untouched row reads as that hash, which
			// keeps it clean and is what a save sends for it, and a typed
			// password reads as its hash. The placeholder says whether one is
			// set. Clearing the setting is ↺, which goes through _set.
			//
			// An empty box therefore cannot also mean "the password is empty",
			// and a client signing in with no password still sends a hash —
			// the hash of nothing, which is not an empty setting: an empty
			// setting is majestic refusing everyone. So the empty password is
			// its own switch, saving that hash (OpenIPC/majestic#344).
			// Switching it off with nothing typed goes back to not set, the
			// direction that lets nobody in.
			p = el('p', 'string password mj-row');
			p.innerHTML =
				'<label for="' + id + '" class="form-label">' + labelHtml + '</label>' +
				'<div class="input-group">' +
				'<input type="password" id="' + id + '" class="form-control"' +
				' autocomplete="new-password" spellcheck="false">' +
				'<div class="input-group-text"><input class="form-check-input mt-0" type="checkbox"' +
				' data-for="' + id + '" aria-label="Show"></div>' +
				'</div>' +
				'<span class="form-check form-switch mt-1"><input type="checkbox" class="form-check-input" id="' + id + '-none">' +
				'<label class="form-check-label" for="' + id + '-none">No password</label></span>';
			control = p.querySelector('input[type=password]');
			const eye = p.querySelector('input[data-for]');
			if (eye) eye.addEventListener('change', () => {
				control.type = eye.checked ? 'text' : 'password';
			});
			const none = p.querySelector('#' + id + '-none');
			const EMPTY = netipHash.hash('');
			let stored = '';
			// What was typed is set aside while the switch is on, not lost:
			// switching it back off is "never mind", and must not leave the
			// row reading as the stored hash with the new password gone.
			let typed = '';
			const paintNone = () => {
				control.disabled = none.checked;
				if (none.checked) { typed = control.value || typed; control.value = ''; }
				else if (typed !== '') { control.value = typed; typed = ''; }
				control.placeholder = none.checked ? ''
					: stored !== '' && stored !== EMPTY ? 'Set — type a new one to replace it' : 'Not set';
			};
			control._get = () => none.checked ? EMPTY
				: control.value !== '' ? netipHash.hash(control.value)
				: stored === EMPTY ? '' : stored;
			control._set = (v) => {
				stored = v !== undefined && v !== null ? String(v) : '';
				control.value = '';
				typed = '';
				none.checked = stored === EMPTY;
				paintNone();
			};
			none.addEventListener('change', () => { paintNone(); updateDirty(); });
			control._set(eff);
		} else if (type === 'string' && (sub['x-secret'] || sub.writeOnly)) {
			// A secret the camera has asked not to be shown. It is not hidden
			// from anyone who can read this page — the value came down the same
			// authenticated request as everything else — so this is about
			// shoulders and screen shares, not about secrecy from the browser.
			// The markup is the shape p/common.cgi's field_password emits, but
			// the reveal toggle in main.js is wired once at page load and this
			// form is built long after — so the handler is attached here, to
			// the field that was just made, rather than relying on a scan that
			// has already run.
			p = el('p', 'string password mj-row');
			const v = eff !== undefined && eff !== null ? String(eff) : '';
			p.innerHTML =
				'<label for="' + id + '" class="form-label">' + labelHtml + '</label>' +
				'<div class="input-group">' +
				'<input type="password" id="' + id + '" class="form-control" value="' + esc(v) +
				'" autocomplete="off" spellcheck="false">' +
				'<div class="input-group-text"><input class="form-check-input mt-0" type="checkbox"' +
				' data-for="' + id + '" aria-label="Show"></div>' +
				'</div>';
			control = p.querySelector('input[type=password]');
			const eye = p.querySelector('input[type=checkbox]');
			if (eye) eye.addEventListener('change', () => {
				control.type = eye.checked ? 'text' : 'password';
			});
		} else if (type === 'string') {
			p = el('p', 'string mj-row');
			const v = eff !== undefined && eff !== null ? String(eff) : '';
			// A number the camera keeps as text (a keyframe interval of 1.5)
			// still has a unit to print beside it.
			p.innerHTML =
				'<label for="' + id + '" class="form-label">' + labelHtml + '</label>' +
				(unit
					? '<span class="input-group"><input type="text" id="' + id + '" class="form-control" value="' + esc(v) + '">' + unitHtml + '</span>'
					: '<input type="text" id="' + id + '" class="form-control" value="' + esc(v) + '">');
			control = p.querySelector('input');
		} else if (type === 'array' && sub.items && sub.items.type === 'object'
				&& sub.items.properties && !sub.items.properties.url) {
			// A list of objects with no address: plain data, drawn as a table.
			// One row per item, one labelled cell per member `items` declares,
			// typed by that member. The board below is for a list whose rows
			// are addresses; this is everything else — the calibration lens
			// table, its peers and pairings — which that board used to draw
			// with every member hidden behind an address it does not have.
			// What a cell holds and which rows are kept is mj-table.js's
			// business, tested there.
			const TBL = (typeof window === 'object' && window.MajesticTable) || null;
			if (!TBL) return null;
			const props = sub.items.properties;
			const required = Array.isArray(sub.items.required) ? sub.items.required : [];
			const members = Object.keys(props).filter(m => !props[m]['x-hidden']);
			const maxRows = isNum(sub.maxItems) ? sub.maxItems : Infinity;

			p = el('p', 'array objects mj-wide mj-row mj-tbl-field');
			p.innerHTML =
				'<label class="form-label">' + labelHtml + '</label>' +
				'<span class="mj-tbl" id="' + id + '"></span>' +
				'<button type="button" class="btn btn-sm btn-outline-secondary mt-1 mj-tbl-add">'
				+ '+ Add row</button>';
			control = p.querySelector('.mj-tbl');
			const addBtn = p.querySelector('.mj-tbl-add');

			const readRow = (r) => {
				const o = {};
				members.forEach(m => {
					const f = r.querySelector('[data-member="' + m + '"]');
					if (!f) return;
					o[m] = TBL.cellValue((props[m] || {}).type,
						f.type === 'checkbox' ? f.checked : f.value);
				});
				return o;
			};
			const rowsOf = () => Array.from(control.querySelectorAll('.mj-tbl-row'))
				.map(readRow);

			// Advisory: a row missing a required member is still sent, and
			// the camera is the one to refuse it.
			const paintRow = (row) => {
				const note = row.querySelector('.mj-tbl-note');
				const gone = TBL.missing(readRow(row), required, props);
				note.textContent = gone.length ? 'Needs ' + gone.join(', ') + '.' : '';
				note.hidden = gone.length === 0;
			};
			const paintAdd = () => {
				addBtn.disabled =
					control.querySelectorAll('.mj-tbl-row').length >= maxRows;
			};
			const onChange = (row) => { paintRow(row); updateDirty(); };

			const addTblRow = (values) => {
				const v = values || {};
				const row = el('span', 'mj-tbl-row');
				const cells = el('span', 'mj-tbl-cells');
				members.forEach(m => {
					const prop = props[m] || {};
					const xl = prop.type === 'string' && prop['x-list'] && typeof prop['x-list'] === 'object'
						? prop['x-list'] : null;
					const cell = el(xl ? 'span' : 'label', 'mj-tbl-cell' +
						(prop.type === 'string' && !Array.isArray(prop.enum)
							? ' mj-tbl-wide' : ''));
					const name = el('span', 'mj-tbl-name');
					name.textContent = prop.title || m;
					cell.appendChild(name);
					let f;
					if (xl) {
						// A member holding a fixed number of numbers (the
						// peer homography's nine): a grid of boxes, joined
						// into the hidden input the row reads.
						const cellsSpec = TBL.listCells(xl);
						const rows = isNum(xl.rows) && xl.rows > 1 ? xl.rows : 1;
						f = el('input', '');
						f.type = 'hidden';
						f.value = v[m] != null ? String(v[m]) : '';
						const grid = el('span', 'mj-list' + (rows > 1 ? ' mj-list-grid' : ''));
						if (rows > 1) grid.style.setProperty('--mj-list-cols', String(Math.ceil(cellsSpec.length / rows)));
						const vals = TBL.parseList(f.value, cellsSpec.length);
						const boxes = cellsSpec.map((c, i) => {
							// Text with a number keypad, not a number box: a
							// calibration figure like -0.000589854 needs the
							// room a spinner takes, and nobody steps a
							// homography by one.
							const b = el('input', 'form-control form-control-sm text-end');
							b.type = 'text';
							b.spellcheck = false;
							b.inputMode = c.integer ? 'numeric' : 'decimal';
							b.value = vals[i];
							b.setAttribute('aria-label', (prop.title || m) + ' ' + c.label);
							b.title = c.label;
							grid.appendChild(b);
							return b;
						});
						const sync = () => {
							f.value = TBL.joinList(boxes.map(b => b.value));
							onChange(row);
						};
						boxes.forEach(b => {
							b.addEventListener('input', sync);
							b.addEventListener('change', sync);
						});
						cell.appendChild(grid);
					} else if (Array.isArray(prop.enum)) {
						f = el('select', 'form-select form-select-sm');
						const cur = v[m] != null ? String(v[m]) : '';
						const opts = prop.enum.slice();
						if (cur !== '' && opts.indexOf(cur) < 0) opts.push(cur);
						opts.forEach(opt => {
							const o = document.createElement('option');
							o.value = opt;
							o.textContent = enumTitle(prop, opt) || (opt === '' ? 'Default' : opt);
							f.appendChild(o);
						});
						f.value = cur;
					} else if (prop.type === 'boolean') {
						f = el('input', 'form-check-input');
						f.type = 'checkbox';
						f.checked = v[m] != null
							? (v[m] !== false && v[m] !== 'false') : prop.default === true;
					} else {
						f = el('input', 'form-control form-control-sm');
						const num = prop.type === 'integer' || prop.type === 'number';
						f.type = num ? 'number'
							: (prop['x-secret'] || prop.writeOnly) ? 'password' : 'text';
						if (num) {
							f.inputMode = prop.type === 'integer' ? 'numeric' : 'decimal';
							f.step = prop.type === 'integer' ? '1' : 'any';
							if (isNum(prop.minimum)) f.min = prop.minimum;
							if (isNum(prop.maximum)) f.max = prop.maximum;
						}
						if (f.type === 'password') { f.autocomplete = 'off'; f.spellcheck = false; }
						f.value = v[m] != null ? String(v[m]) : '';
						if (prop['x-placeholder']) f.placeholder = prop['x-placeholder'];
					}
					f.setAttribute('data-member', m);
					f.addEventListener('input', () => onChange(row));
					f.addEventListener('change', () => onChange(row));
					cell.appendChild(f);
					cells.appendChild(cell);
				});
				const del = el('button', 'btn btn-sm btn-outline-danger mj-tbl-del');
				del.type = 'button';
				del.textContent = '×';
				del.setAttribute('aria-label', 'Remove this row');
				del.addEventListener('click', () => { row.remove(); paintAdd(); updateDirty(); });
				row.appendChild(cells);
				row.appendChild(del);
				const note = el('span', 'hint mj-tbl-note');
				note.hidden = true;
				row.appendChild(note);
				control.appendChild(row);
				paintRow(row);
				paintAdd();
				return row;
			};

			// What each column means, said once under the table rather than
			// under every cell of every row.
			const legend = members.filter(m => props[m] && props[m].hint);
			if (legend.length) {
				const dl = el('span', 'hint text-secondary mj-tbl-legend');
				legend.forEach(m => {
					const line = el('span', 'mj-tbl-legend-line');
					const b = el('strong', '');
					b.textContent = (props[m].title || m) + ': ';
					line.appendChild(b);
					line.appendChild(document.createTextNode(props[m].hint));
					dl.appendChild(line);
				});
				p.insertBefore(dl, addBtn.nextSibling);
			}

			control._addRow = addTblRow;
			control._get = () => TBL.canon(rowsOf());
			control._set = (val) => {
				control.querySelectorAll('.mj-tbl-row').forEach(r => r.remove());
				let arr = val;
				if (typeof arr === 'string') {
					try { arr = JSON.parse(arr); } catch (e) { arr = []; }
				}
				(Array.isArray(arr) ? arr : []).forEach(x => {
					if (x && typeof x === 'object') addTblRow(x);
				});
				paintAdd();
			};
			control._set(eff);
			addBtn.addEventListener('click', () => { addTblRow({}); updateDirty(); });
		} else if (type === 'array' && sub.items && sub.items.type === 'object'
				&& sub.items.properties) {
			// A list whose items are objects: one editable row per element, with
			// a control per member drawn from what `items` declares. The camera
			// publishes to as many destinations as it is given, and until the
			// schema described the list there was no way to see them, let alone
			// add one.
			//
			// Everything about the row comes from the schema rather than from a
			// list here: which members exist, what each is called, which is an
			// enum and which is a secret. A member added on the camera appears
			// with no change to this page, which is the same bargain every other
			// field in this form is drawn under.
			//
			// The one thing NOT taken from the schema is which members a given
			// row shows. That is the address's business — a bearer token means
			// nothing on an RTMP destination — and it lives in mj-servers.js
			// beside the rest of the reading of an address.
			const SRV = (typeof window === 'object' && window.MajesticServers) || null;
			// The verdict module. Absent on an older build of this page, and
			// everything below degrades to the list as it was.
			const OUT = (typeof window === 'object' && window.MajesticOutgoing) || null;
			const props = sub.items.properties;

			// What the camera last said, and when. Null until the first
			// answer, and null again after two failures — holding the last
			// good one is how a badge stays green through an outage.
			let outFeed = null;
			let outAt = 0;
			let outFails = 0;
			let outSeq = 0;
			// A fact about the build, not about this visit: an older camera
			// does not grow the endpoint while the page is open.
			let outGone = false;
			// Which rows the reader opened, by camera index, so a rebuild
			// does not close them.
			const outOpen = Object.create(null);

			// The expander now reveals the settings as well as the diagnostics,
			// so it says so: somebody looking for Source must not have to guess
			// it is behind a button labelled Details.
			const MORE_SHUT = 'Details & settings';
			const MORE_OPEN = 'Hide';

			// `settings` carries the open state, not the detail panel: the panel
			// is empty on a destination that has measured nothing, and an empty
			// panel is hidden whether the card is open or not.
			const isOpen = (row) => {
				const st = row.querySelector('.mj-dest-settings');
				return !!st && !st.hidden;
			};

			const setOpen = (row, open) => {
				const settings = row.querySelector('.mj-dest-settings');
				const panel = row.querySelector('.mj-dest-detail');
				const more = row.querySelector('.mj-dest-more');
				if (settings) settings.hidden = !open;
				if (panel) {
					panel.hidden = !open || panel.childElementCount === 0;
				}
				if (more) {
					more.textContent = open ? MORE_OPEN : MORE_SHUT;
					more.setAttribute('aria-expanded', open ? 'true' : 'false');
				}
				if (row._mjIdx !== undefined) {
					if (open) outOpen[row._mjIdx] = true;
					else delete outOpen[row._mjIdx];
				}
			};
			// Per index: the last byte count and when, for the rate.
			const outPrev = Object.create(null);
			// `url` first whatever order the schema lists them in: it is the one
			// that decides what the rest of the row means.
			//
			// x-hidden is skipped here for the same reason renderProps() and
			// mj-tree.js skip it: a member the camera has superseded is
			// offered to nobody. No item property carries it yet — this is
			// the third walker over the same schema, and the one that would
			// have gone on drawing and saving a member the other two had
			// stopped showing.
			const members = Object.keys(props)
				.filter(m => !props[m]['x-hidden'])
				.sort((a, b) => (a === 'url' ? -1 : b === 'url' ? 1 : 0));

			// mj-wide: opt out of the 20rem cap .array carries for the
			// MultiRect fields, which is half an address.
			p = el('p', 'array objects mj-wide mj-row mj-dest-board');
			// No field label. This is the only object array of addresses the
			// camera declares, it is lifted to the top of its own section, and
			// the section is already headed Outgoing — so a "Destinations" label
			// under it was the same word twice, with a rule between them.
			// Its text still reaches the search through the schema.
			p.innerHTML =
				'<div class="mj-dests" id="' + id + '"></div>' +
				'<button type="button" class="btn btn-sm btn-outline-secondary mt-1 mj-dest-add">'
				+ '+ Add destination</button>';
			control = p.querySelector('.mj-dests');

			// A member leaves here in the type `items` declares for it, which
			// is mj-servers.js's job — see memberValue() there for why a
			// string would be a 400.
			const readRow = (r) => {
				const o = {};
				members.forEach(m => {
					const f = r.querySelector('[data-member="' + m + '"]');
					if (!f) return;
					const t = (props[m] || {}).type;
					const raw = f.type === 'checkbox' ? f.checked : f.value;
					o[m] = SRV ? SRV.memberValue(t, raw) : raw;
				});
				return o;
			};

			const rowsOf = () => Array.from(control.querySelectorAll('.mj-dest'))
				.map(readRow);

			// Which camera index a row is showing, and how confident the
			// match is. The list being edited may not be the list the camera
			// is running: a row deleted here has not been deleted there until
			// Save, so matching by position alone would slide every later
			// row's numbers onto the wrong address.
			//
			// Four passes, each claiming a baseline entry once: exact content
			// in place, exact content anywhere, same address in place, same
			// address anywhere. Anything unmatched is a row the camera has
			// never seen.
			const joinRows = () => {
				if (!OUT || !SRV) return;
				let baseline = [];
				try {
					baseline = JSON.parse(state.initial[dot] || '[]');
				} catch (e) { baseline = []; }
				if (!Array.isArray(baseline)) baseline = [];

				const rows = Array.from(control.querySelectorAll('.mj-dest'));
				const mine = rows.map(r => {
					const o = readRow(r);
					const url = typeof o.url === 'string' ? o.url.trim() : '';
					return { row: r, url: url, canon: SRV.canon([o]) };
				});
				const base = baseline.map(b => ({
					url: typeof b.url === 'string' ? b.url.trim() : '',
					canon: SRV.canon([b]),
				}));
				const taken = base.map(() => false);
				mine.forEach(m => { m.row._mjIdx = undefined; m.row._mjTier = 'none'; });

				const claim = (m, i, tier) => {
					taken[i] = true;
					m.row._mjIdx = i;
					m.row._mjTier = tier;
					m.done = true;
				};
				// Both passes want an address on each side. canon() drops a
				// row that has none, so every blank row reduces to the same
				// string as every other — and would claim the first blank
				// baseline entry it came to, along with whatever index that
				// entry sits at.
				mine.forEach((m, i) => {
					if (m.done || i >= base.length || taken[i]) return;
					if (!m.url || !base[i].url) return;
					if (m.canon === base[i].canon) claim(m, i, 'exact');
				});
				mine.forEach(m => {
					if (m.done || !m.url) return;
					for (let i = 0; i < base.length; i++) {
						if (taken[i] || !base[i].url) continue;
						if (m.canon === base[i].canon) { claim(m, i, 'exact'); return; }
					}
				});
				mine.forEach((m, i) => {
					if (m.done || i >= base.length || taken[i] || !m.url) return;
					if (m.url === base[i].url) claim(m, i, 'edited');
				});
				mine.forEach(m => {
					if (m.done || !m.url) return;
					for (let i = 0; i < base.length; i++) {
						if (!taken[i] && m.url === base[i].url) { claim(m, i, 'edited'); return; }
					}
				});
			};

			// Draw one row's status. Everything below is a DOM write, so an
			// unchanged verdict returns before any of it.
			const paintDest = (row) => {
				if (!OUT) return;
				const bar = row.querySelector('.mj-dest-status');
				const panel = row.querySelector('.mj-dest-detail');
				if (!bar) return;

				const idx = row._mjIdx;
				const st = (outFeed && idx !== undefined)
					? (outFeed.byIndex[idx] || null) : null;

				// If the row's own address and the camera's answer disagree,
				// the join is wrong — one destination's numbers under
				// another's address is worse than none.
				const url = (row.querySelector('[data-member="url"]') || {}).value || '';
				const ok = !st || !SRV || OUT.agrees(st, SRV.protocolOf(url));

				const enabled = row.querySelector('[data-member="enabled"]');
				const v = OUT.verdict(ok ? st : null, {
					rowEnabled: !!enabled && enabled.checked,
					ageMs: outAt ? Date.now() - outAt : 0,
				});

				const open = isOpen(row);
				const sig = [v.known, v.sev, v.badge, v.short, v.reason,
					row._mjTier, open].join('\u0001');
				if (row._mjSig === sig) return;
				row._mjSig = sig;

				bar.hidden = !v.known;
				// The rail down the card's edge carries the same verdict as
				// the badge, so a grid of them is scannable without reading
				// a word. Written as whole class names: the stylesheet scan
				// cannot see one built by concatenation.
				row.classList.remove('mj-dest-sev-ok', 'mj-dest-sev-warn',
					'mj-dest-sev-danger', 'mj-dest-sev-none');
				row.classList.add(!v.known ? 'mj-dest-sev-none'
					: v.sev === 'ok' ? 'mj-dest-sev-ok'
					: v.sev === 'warn' ? 'mj-dest-sev-warn'
					: v.sev === 'danger' ? 'mj-dest-sev-danger' : 'mj-dest-sev-none');
				if (!v.known) return;

				const TONE = { ok: 'success', warn: 'warning', danger: 'danger' };
				const badge = bar.querySelector('.mj-dest-state');
				badge.className = 'badge mj-dest-state text-bg-' +
					(TONE[v.sev] || 'secondary');
				badge.textContent = v.badge;
				badge.hidden = v.badge === '';

				let line = v.short;
				// Said under the status rather than in it: the camera is
				// still running the settings it was last given.
				if (row._mjTier === 'edited') {
					line = line + ' Changed here but not saved, so the camera ' +
						'is still on the previous settings.';
				}
				bar.querySelector('.mj-dest-line').textContent = line;

				if (panel) {
					panel.innerHTML = '';
					v.detail.forEach(t => {
						const el2 = el('p', 'mj-dest-explain');
						el2.textContent = t;
						panel.appendChild(el2);
					});
					if (v.reason) {
						const why = el('p', 'mj-dest-why');
						why.textContent = v.reasonLead + ' ';
						const q = el('span', 'mj-dest-reason');
						// Device text, and for one protocol partly a remote
						// server's: textContent, never markup.
						q.textContent = v.reason;
						why.appendChild(q);
						panel.appendChild(why);
					}
					const rows2 = OUT.facts(st, row._mjBps);
					if (rows2.length) {
						const dl = el('dl', 'mj-dest-facts');
						rows2.forEach(([k, val]) => {
							const dt = el('dt', ''); dt.textContent = k;
							const dd = el('dd', ''); dd.textContent = val;
							dl.appendChild(dt); dl.appendChild(dd);
						});
						panel.appendChild(dl);
					}
					v.limits.forEach(t => {
						const li = el('p', 'mj-dest-limits');
						li.textContent = t;
						panel.appendChild(li);
					});
					// A switched-off destination has measured nothing and
					// explains nothing, so this half is empty — but the
					// expander stays, because the settings behind it are
					// not. It used to vanish with the panel, which is what
					// made the button an offer of a blank box.
					panel.hidden = !open || panel.childElementCount === 0;
				}
			};

			// Redraw what depends on the address: the protocol badge, which
			// members this row uses, and anything the row is worth being told.
			const repaint = (row) => {
				const url = (row.querySelector('[data-member="url"]') || {}).value || '';
				const badge = row.querySelector('.mj-dest-proto');
				const proto = SRV ? SRV.protocolOf(url) : null;
				// An address nobody can read gets no badge rather than a wrong
				// one — an empty box is honest about not knowing yet.
				if (badge) badge.textContent = proto || '—';
				members.forEach(m => {
					const wrap = row.querySelector('.mj-dest-member[data-for="' + m + '"]');
					if (!wrap) return;
					const on = SRV ? SRV.applies(m, url) : true;
					wrap.hidden = !on;
				});
				const note = row.querySelector('.mj-dest-note');
				if (note && SRV) {
					const said = SRV.says(readRow(row));
					note.textContent = said;
					note.hidden = said === '';
				}
				// A destination that is off is still configured, and still
				// worth reading — it is greyed rather than hidden, so the
				// list shows what the camera is doing at a glance without
				// losing what it would do if switched back on.
				const on = row.querySelector('[data-member="enabled"]');
				row.classList.toggle('mj-dest-off', !!on && !on.checked);
				paintDest(row);
			};

			const onChange = (row) => { repaint(row); updateDirty(); };

			const addRow = (values) => {
				const v = values || {};
				const row = el('div', 'mj-dest mb-2');

				const head = el('div', 'input-group input-group-sm');
				const badge = el('span', 'input-group-text mj-dest-proto');
				badge.textContent = '—';
				const url = el('input', 'form-control');
				url.type = 'text';
				url.setAttribute('data-member', 'url');
				url.value = v.url != null ? String(v.url) : '';
				const urlLabel = (props.url && props.url.title) || 'Address';
				url.setAttribute('aria-label', urlLabel);
				url.placeholder =
					(props.url && props.url['x-placeholder']) || urlLabel;
				const del = el('button', 'btn btn-outline-danger mj-dest-del');
				del.type = 'button';
				del.textContent = '\u00d7';
				del.setAttribute('aria-label', 'Remove this destination');
				del.addEventListener('click', () => { row.remove(); updateDirty(); });
				head.appendChild(badge);
				head.appendChild(url);
				head.appendChild(del);
				row.appendChild(head);
				if (props.url && props.url.hint) {
					const h = el('div', 'hint text-secondary');
					h.textContent = props.url.hint;
					row.appendChild(h);
				}

				// What the camera says this destination is doing. Built here
				// rather than appended later because _set() wipes and rebuilds
				// every row — on mount, on refresh, and on a per-row reset —
				// so anything attached outside addRow never comes back.
				// Everything a card holds beyond its address and its verdict
				// lives behind one expander: the diagnostics the camera sent,
				// and the settings for this destination alone. Collapsed, the
				// card is a reading; opened, it is the row it used to be.
				const settings = el('div', 'mj-dest-settings');
				settings.hidden = true;

				if (OUT) {
					const bar = el('div', 'mj-dest-status');
					bar.hidden = true;
					const badge = el('span', 'badge mj-dest-state');
					const line = el('span', 'mj-dest-line');
					// Rate and trace travel together: they are two readings
					// of one thing, and on a narrow column they wrap onto
					// their own line rather than squeezing the sentence into
					// a gutter.
					const meter = el('span', 'mj-dest-meter');
					const rateEl = el('span', 'mj-dest-rate');
					const spark = el('span', 'spark spark-row mj-dest-spark');
					meter.appendChild(rateEl);
					meter.appendChild(spark);
					bar.appendChild(badge);
					bar.appendChild(line);
					bar.appendChild(meter);
					row.appendChild(bar);

					const panel = el('div', 'mj-dest-detail');
					panel.hidden = true;
					row.appendChild(panel);
				}

				// Outside the status bar, and outside the `if (OUT)` with it:
				// a build without the status module still has settings to
				// reach, and a camera that has said nothing yet still has a
				// bar that paintDest keeps hidden.
				const more = el('button', 'btn btn-sm btn-link mj-dest-more');
				// Inside a form, a bare button submits it — clicking this
				// would save the camera.
				more.type = 'button';
				more.textContent = MORE_SHUT;
				more.setAttribute('aria-expanded', 'false');
				row.appendChild(more);
				row.appendChild(settings);
				more.addEventListener('click', () => {
					setOpen(row, settings.hidden);
					if (OUT) paintDest(row);
				});

				members.filter(m => m !== 'url').forEach(m => {
					const prop = props[m] || {};
					// The member is a block, not just the control row: its
					// explanation belongs to it and has to disappear with it.
					// Appending the hint as a sibling left every RTMP row
					// carrying a paragraph about WHIP bearer tokens.
					const wrap = el('div', 'mj-dest-member');
					wrap.setAttribute('data-for', m);
					const line = el('div', 'input-group input-group-sm mt-1');
					// Named, not positional: the width rule that lines these
					// up with the protocol badge has to find the label and
					// not whatever else a member's control puts in the group.
					const name = el('span', 'input-group-text mj-dest-name');
					name.textContent = prop.title || m;
					// The column is narrow on purpose, so a name that does not
					// fit is readable on hover rather than only guessable.
					name.title = prop.title || m;
					line.appendChild(name);

					let f;
					if (Array.isArray(prop.enum)) {
						f = el('select', 'form-select');
						prop.enum.forEach(opt => {
							const o = document.createElement('option');
							o.value = opt;
							// The empty member of an enum is the "follow the
							// setting above" choice, and reads as nothing at all
							// unless it is given words.
							o.textContent = enumTitle(prop, opt)
								|| (opt === '' ? 'Default' : opt);
							f.appendChild(o);
						});
						// A stored value the camera does not offer: a codec
						// compiled out of this build, or a config written for
						// a different one. Listing it keeps the select showing
						// what the file says instead of going blank — and
						// keeps a save from quietly replacing the value with
						// whichever option happened to be first.
						const cur = v[m] != null ? String(v[m]) : '';
						if (cur !== '' && prop.enum.indexOf(cur) < 0) {
							const o = document.createElement('option');
							o.value = cur;
							o.textContent = cur + ' (unsupported)';
							f.appendChild(o);
						}
					} else if (prop.type === 'boolean') {
						// The switch sits where every other member's control
						// sits, so the label column stays a column. Bootstrap
						// wants the checkbox inside something with a height
						// of its own or it collapses against the group.
						const box = el('span', 'input-group-text');
						f = el('input', 'form-check-input mt-0');
						f.type = 'checkbox';
						box.appendChild(f);
						line.appendChild(box);
						// Marked by what it is rather than by its name, so a
						// row drawn greyed-out because it is switched off
						// leaves the switch itself lit.
						wrap.classList.add('mj-dest-switch');
					} else if (prop.type === 'integer') {
						// A number, typed with the keyboard a number wants and
						// with whatever bounds the camera declared. Left empty
						// it means the member is unset, which is a different
						// thing from zero — tidy() drops an empty string and
						// the camera then falls back to its own default.
						f = el('input', 'form-control');
						f.type = 'number';
						f.inputMode = 'numeric';
						// Whole numbers only: without a step a browser accepts
						// a decimal here, and one fractional packet size is a
						// refusal of the whole save rather than of the field.
						f.step = '1';
						if (isNum(prop.minimum)) f.min = prop.minimum;
						if (isNum(prop.maximum)) f.max = prop.maximum;
					} else {
						f = el('input', 'form-control');
						f.type = (prop['x-secret'] || prop.writeOnly) ? 'password' : 'text';
						if (f.type === 'password') {
							f.autocomplete = 'off';
							f.spellcheck = false;
						}
					}
					f.setAttribute('data-member', m);
					f.setAttribute('aria-label', prop.title || m);
					if (f.type === 'checkbox') {
						// What the row says, or what the schema says a row
						// that says nothing means. A destination the camera
						// would publish to must not draw itself as off.
						f.checked = v[m] != null
							? (v[m] !== false && v[m] !== 'false')
							: prop.default !== false;
					} else {
						f.value = v[m] != null ? String(v[m]) : '';
						if (prop['x-placeholder'])
							f.placeholder = prop['x-placeholder'];
						line.appendChild(f);
					}
					wrap.appendChild(line);
					// Same markup every other field on this page puts under
					// its control.
					if (prop.hint) {
						const h = el('div', 'hint text-secondary');
						h.textContent = prop.hint;
						wrap.appendChild(h);
					}
					settings.appendChild(wrap);
				});

				const note = el('div', 'hint mj-dest-note');
				note.hidden = true;
				row.appendChild(note);

				row.querySelectorAll('[data-member]').forEach(f => {
					f.addEventListener('input', () => onChange(row));
					f.addEventListener('change', () => onChange(row));
				});

				control.appendChild(row);
				repaint(row);
				return row;
			};

			control._addRow = addRow;
			// One canonical string per field is what dirty-tracking compares,
			// the same bargain the string-array control makes with its
			// comma-join. onSubmit parses it back into the list it POSTs.
			control._get = () => SRV ? SRV.canon(rowsOf()) : JSON.stringify(rowsOf());
			control._set = (val) => {
				control.querySelectorAll('.mj-dest').forEach(r => r.remove());
				let arr = val;
				if (typeof arr === 'string') {
					try { arr = JSON.parse(arr); } catch (e) { arr = []; }
				}
				(Array.isArray(arr) ? arr : []).forEach(x => {
					// A camera upgraded from before destinations had a shape
					// still carries bare addresses, and majestic still reads
					// them. Drawing one as the row it means is what stops the
					// first save on such a camera from being a rewrite of a
					// list nobody touched.
					addRow(typeof x === 'string' ? { url: x } : x);
				});
				// The rows are new objects with no camera index yet, so
				// without this a refresh or a per-row reset blanks every
				// status until the next poll two seconds later.
				if (OUT) {
					joinRows();
					control.querySelectorAll('.mj-dest').forEach(r => paintDest(r));
				}
			};
			control._set(eff);
			p.querySelector('.mj-dest-add').addEventListener('click', () => {
				addRow({});
				updateDirty();
			});

			// Ask the camera how each of these is doing.
			//
			// Its own timer rather than the shared heartbeat: that one has no
			// unsubscribe, so a handler registered per mount would outlive
			// every visit to this tab. This one is torn down with the leaf.
			if (OUT && dot === 'outgoing.servers') {
				/* The cloud connection, read-only, above the list.
				 *
				 * It is a place this camera publishes to, and a page called
				 * Outgoing that does not list it is a page you can read to the
				 * end and still be wrong about where the uplink is going. It
				 * is not editable here because it is not one of these rows —
				 * it has a switch and no address, and its settings live on
				 * their own leaf. Outside `control`, so _set() does not sweep
				 * it away with the rows. */
				const cloud = el('div', 'mj-dest-cloud');
				cloud.hidden = true;
				const cloudName = el('span', 'mj-dest-proto');
				cloudName.textContent = 'IPEYE';
				const cloudBadge = el('span', 'badge mj-dest-state');
				const cloudLine = el('span', 'mj-dest-line');
				// Somewhere to go. Seeing that the cloud connection is in
				// trouble and having nowhere to click is worse than not
				// listing it: its settings are one leaf away and this says
				// which. A plain link, so it survives the page being
				// bookmarked or opened in another tab.
				const cloudTo = el('a', 'mj-dest-to');
				cloudTo.href = '?tab=ipeye';
				cloudTo.textContent = 'Settings';
				cloud.appendChild(cloudName);
				cloud.appendChild(cloudBadge);
				cloud.appendChild(cloudLine);
				cloud.appendChild(cloudTo);
				control.parentNode.insertBefore(cloud, control);

				const paintCloud = () => {
					const st = (outFeed && outFeed.byId)
						? outFeed.byId.ipeye : null;
					const v = OUT.verdict(st, { ageMs: outAt ? Date.now() - outAt : 0 });
					cloud.hidden = !v.known;
					if (!v.known) return;
					const TONE = { ok: 'success', warn: 'warning', danger: 'danger' };
					cloudBadge.className =
						'badge mj-dest-state text-bg-' + (TONE[v.sev] || 'secondary');
					cloudBadge.textContent = v.badge;
					cloudBadge.hidden = v.badge === '';
					cloudLine.textContent = v.short;
				};

				const paintAll = () => {
					paintCloud();
					joinRows();
					control.querySelectorAll('.mj-dest').forEach(r => {
						// The trace and the rate ride the poll, not the
						// verdict signature, so they are computed here.
						const st = (outFeed && r._mjIdx !== undefined)
							? outFeed.byIndex[r._mjIdx] : null;
						const host = r.querySelector('.mj-dest-spark');
						if (st && host) {
							const prev = outPrev[r._mjIdx];
							// The camera's index is a position in its saved
							// list, so a list re-saved elsewhere can put a
							// different destination at the same one — and two
							// publishers' counters subtract into a rate that
							// looks reasonable and is about nothing. A changed
							// protocol says so; a sinceMs that went backwards
							// says whatever is there restarted, which for a
							// rate is the same answer.
							const same = prev && prev.proto === st.protocol &&
								!(typeof prev.since === 'number' &&
									typeof st.sinceMs === 'number' &&
									st.sinceMs < prev.since);
							const bps = same
								? OUT.rate(prev.bytes, st.txBytes, outAt - prev.at)
								: null;
							r._mjBps = bps;
							const rateEl = r.querySelector('.mj-dest-rate');
							if (rateEl) rateEl.textContent = bps === null ? '' : OUT.bps(bps);
							// A rate that cannot be computed pushes nothing:
							// pushSpark would plot a confident zero.
							const MC = window.MjCharts;
							if (bps !== null && MC && MC.pushSpark) {
								if (!r._mjSpark) {
									const ink = (getComputedStyle(document.documentElement)
										.getPropertyValue('--st-c1') || '#4c60d8').trim();
									r._mjSpark = MC.makeSpark(host, ink, 0, null, 60, 2);
								}
								MC.pushSpark(r._mjSpark, bps);
							}
						}
						if (st && st.txBytes !== undefined) {
							outPrev[r._mjIdx] = { bytes: st.txBytes, at: outAt,
								proto: st.protocol, since: st.sinceMs };
						} else if (!st) {
							// The camera no longer lists this row. Its last
							// rate is now a number about nothing, and keeping
							// the sample would let the trace bridge the gap
							// if the same index comes back.
							const rateEl = r.querySelector('.mj-dest-rate');
							if (rateEl) rateEl.textContent = '';
							r._mjBps = null;
							if (r._mjIdx !== undefined) delete outPrev[r._mjIdx];
						}
						if (r._mjIdx !== undefined && outOpen[r._mjIdx]
							&& !isOpen(r)) {
							setOpen(r, true);
						}
						// Only the panel reads the rate, and only the poll
						// changes it: the sentence above has its own clock
						// and the signature already catches what it says.
						if (isOpen(r)) r._mjSig = undefined;
						paintDest(r);
					});
				};

				const poll = () => {
					if (outGone) return;
					const my = ++outSeq;
					apiFetch('/api/v1/outgoing.json')
						.then(r => {
							if (r.status === 404) { outGone = true; return null; }
							if (!r.ok) return Promise.reject(r.status);
							return r.json();
						})
						.then(j => {
							if (my !== outSeq || j === null) return;
							const read = OUT.read(j);
							// A reply nobody can read is not a reading. It
							// counts the same as a failed fetch, or a camera
							// answering 200 with rubbish would hold the last
							// good verdict open for as long as it kept doing
							// it.
							if (!read) {
								if (++outFails >= 2) { outFeed = null; paintAll(); }
								return;
							}
							outFeed = read;
							outAt = Date.now();
							outFails = 0;
							paintAll();
						})
						.catch(() => {
							if (my !== outSeq) return;
							// One dropped poll is not a camera that stopped
							// answering; two is, and then the rows go quiet
							// rather than showing an hour-old green.
							if (++outFails >= 2) { outFeed = null; paintAll(); }
						});
				};

				poll();
				const t = setInterval(poll, 2000);
				// A second clock so a countdown ticks between polls rather
				// than lurching every two seconds.
				const t1 = setInterval(() => {
					paintCloud();
					control.querySelectorAll('.mj-dest').forEach(r => paintDest(r));
				}, 1000);
				state.liveCleanup.push(() => {
					clearInterval(t);
					clearInterval(t1);
					// An answer in flight is stale on arrival.
					outSeq++;
					outFeed = null;
				});
			}

		} else if (type === 'array') {
			// MultiRect fields (motionDetect.roi, crop, privacyMasks) are a list of
			// "AxBxCxD" regions: render one editable row per region, not a single
			// comma-joined string.
			p = el('p', 'array mj-row');
			p.innerHTML =
				'<label class="form-label">' + labelHtml + '</label>' +
				'<div class="mj-array" id="' + id + '"></div>' +
				'<button type="button" class="btn btn-sm btn-outline-secondary mt-1 mj-array-add">+ Add region</button>';
			control = p.querySelector('.mj-array');
			// Whoever is drawing these rectangles wants to know when the list
			// moves — added, deleted, edited, reset. It used to be a reach into
			// a named iframe's window (`mj-roi-iframe`), which meant this field
			// could only ever be drawn by one thing, in one place, under one id.
			// A plain assignable hook says the same thing without knowing who
			// is listening, and stays a no-op where nobody is.
			control._sync = () => {};
			// A sibling that holds one number per row (x-row-of: the quality
			// offset per region) gets a box on each row, and every edit here
			// writes the joined list back into that hidden field.
			const parentProps = (() => {
				let n = state.schema;
				for (const seg of base.split('.')) n = n && n.properties && n.properties[seg];
				return (n && n.properties) || {};
			})();
			const qpKey = Object.keys(parentProps).find(k => {
				const r = parentProps[k] && parentProps[k]['x-row-of'];
				return r && r.field === key;
			});
			const qpSpec = qpKey ? parentProps[qpKey]['x-row-of'] : null;
			const qpDot = qpKey ? base + '.' + qpKey : null;
			const qpNow = () => {
				const f = qpDot && (state.fields || []).find(x => x.dot === qpDot);
				const v = f ? f.getValue() : getDotted(state.config, qpDot);
				return window.MajesticTable ? window.MajesticTable.splitStrings(v) : [];
			};
			const qpPush = () => {
				if (!qpDot || !window.MajesticTable) return;
				const f = (state.fields || []).find(x => x.dot === qpDot);
				if (!f) return;
				const cells = Array.from(control.querySelectorAll('.mj-array-row .mj-array-qp'))
					.map(i => i.value.trim());
				f.setValue(window.MajesticTable.joinRowNumbers(cells));
			};
			const onChange = () => { qpPush(); updateDirty(); control._sync(); };
			const addRow = (val) => {
				const row = el('div', 'input-group input-group-sm mb-1 mj-array-row');
				const inp = el('input', 'form-control mj-array-rect');
				inp.type = 'text';
				inp.placeholder = 'XxYxWxH';
				inp.value = val || '';
				inp.addEventListener('input', onChange);
				inp.addEventListener('change', onChange);
				const del = el('button', 'btn btn-outline-danger mj-array-del');
				del.type = 'button';
				del.textContent = '×';
				del.addEventListener('click', () => { row.remove(); onChange(); });
				row.appendChild(inp);
				if (qpSpec) {
					const idx = control.querySelectorAll('.mj-array-row').length;
					const lab = el('span', 'input-group-text mj-array-qp-name');
					lab.textContent = qpSpec.label || qpKey;
					const qp = el('input', 'form-control text-end mj-array-qp');
					qp.type = 'number';
					qp.step = '1';
					if (isNum(qpSpec.minimum)) qp.min = qpSpec.minimum;
					if (isNum(qpSpec.maximum)) qp.max = qpSpec.maximum;
					qp.placeholder = '0';
					qp.setAttribute('aria-label', qpSpec.label || qpKey);
					const now = qpNow()[idx];
					qp.value = now !== undefined && now !== '0' ? now : '';
					qp.addEventListener('input', onChange);
					qp.addEventListener('change', onChange);
					row.appendChild(lab);
					row.appendChild(qp);
				}
				row.appendChild(del);
				control.appendChild(row);
				return inp;
			};
			control._addRow = addRow;
			control._rows = () => Array.from(control.querySelectorAll('.mj-array-row input.mj-array-rect'))
				.map(i => i.value.trim()).filter(s => s.length);
			(Array.isArray(eff) ? eff : (eff ? String(eff).split(/\s*,\s*/) : []))
				.forEach(x => { if (x) addRow(x); });
			p.querySelector('.mj-array-add').addEventListener('click', () => { addRow(''); onChange(); });
			// Adding one from outside — a rectangle dragged on the picture — is
			// the same edit as typing one, so it goes through the same pair.
			control._add = (v) => { addRow(v || ''); onChange(); };
			control._drop = (i) => {
				const rows = Array.from(control.querySelectorAll('.mj-array-row'));
				if (rows[i]) { rows[i].remove(); onChange(); }
			};
		} else {
			return null;
		}

		// Assigned below on a row that has a default to be off, and called by
		// paintStock, which is the only place that knows whether it is.
		let setStock = null;
		// live knobs share one "Reset all" in the panel header — no per-knob reset
		if (!live) {
			const reset = document.createElement('button');
			reset.type = 'button';
			reset.className = 'mj-reset';
			// The Live deck's glyph, not U+21BA: a text arrow is a different shape
			// in every font stack, and these two controls do the same thing.
			reset.innerHTML = ICON.reset;
			// One button, two answers, because the camera's reset has two. A key
			// the schema declares a default for goes back to that value; a key it
			// declares none for is REMOVED, which is the unset state — and on a
			// slider that is the only way back to it, since a range input cannot
			// be emptied by hand.
			//
			// This used to be switched off wherever the schema had no default, on
			// the assumption that the camera would refuse. It does not: reset
			// answers 200 and removes the key, and 404 now means the camera has no
			// such setting at all. So the one control that could put the night
			// gain multiple back to "when the exposure runs out" — a different
			// day/night trigger, not a missing number — was the one control
			// disabled, and every value typed into it was permanent (#416). The
			// 404 is still handled, in onReset, where the camera's answer arrives.
			const clears = !hasDefault;
			// Where this press leaves a SWITCH, which is the one thing on this
			// page that can stop a stream — see onReset. Two ways to land on
			// off and the warning is owed for both: a declared default of
			// false, and no declared default at all, because a switch whose key
			// is absent reads off. The second is measured rather than assumed —
			// clearing the main stream's Enable stopped the encoder and the row
			// came back off — and it holds for every switch the camera
			// publishes no default for, since clearing one and turning it off
			// leave the camera in the same state.
			const offs = type === 'boolean' && (clears || stockOf(sub) === 'false');
			reset.setAttribute('aria-label',
				clears ? 'Clear ' + desc : 'Reset ' + desc + ' to default');
			// The default in the words the row itself uses: an empty default is
			// a real one — the crop region's [] is "the whole frame" — and a
			// frame rate of 0 is the sensor's own rate rather than no frames.
			const defWord = !hasDefault ? ''
				: (isNum(sub['x-fps-sensor']) && Number(sub.default) === 0)
					? 'Auto · ' + sub['x-fps-sensor']
					: (stockOf(sub) || 'empty');
			reset.title = clears
				? offs
					? 'Clear this setting. With no value set the camera reads it as off.'
					: 'Clear this setting and leave it to the camera.'
				: 'Reset to default: ' + defWord;
			// Asked at the press, not at mount: a switch already off has nothing
			// to be warned about, and a warning that fires anyway is one the
			// next reader presses through without looking.
			reset.addEventListener('click', () =>
				onReset(dot, reset, desc, clears, offs && String(getValue()) === 'true'));
			// Whether this row is off stock is not known here — it changes with
			// every keystroke — so the button lends paintStock a hatch and stays
			// out of the judgement. The colour is for the reader who can see it;
			// this is the same fact for the one who cannot.
			if (!clears) setStock = (off) => {
				// A 404 has already replaced both of these with the camera's own
				// answer, and that one outlives every repaint — same rule as the
				// button it left down.
				if (reset.dataset.gone) return;
				reset.title = (off ? 'Off stock. Reset to default: ' : 'Reset to default: ')
					+ defWord;
				reset.setAttribute('aria-label',
					'Reset ' + desc + ' to default' + (off ? ', currently off stock' : ''));
			};
			// Put the glyph on the control's own line instead of below it. The
			// live rows are left alone: .mj-live-row.range > .input-group is a
			// direct-child selector that this wrapper would break.
			const ctl = el('span', 'mj-ctl');
			const inner = el('span', 'mj-ctl-in');
			const kids = Array.from(p.children);
			const first = kids[0] && kids[0].tagName === 'LABEL' ? 1 : 0;
			kids.slice(first).forEach(n => inner.appendChild(n));
			ctl.appendChild(inner);
			ctl.appendChild(reset);
			p.appendChild(ctl);
		}

		// The explanation under the control, skipped on the compact live-panel
		// rows where a knob is four cells of an instrument with no room for
		// prose. Three tiers arrive here: the authored `hint`, the auto-context
		// (a value range, for bounded integers), and the authored `help` —
		// which goes behind a "?" so nobody pays for it who did not ask.
		//
		// Built with DOM calls rather than innerHTML. `dataset.hl = text` needs
		// no escaping at all, where the string form had to esc() into an
		// attribute and then parse it back out.
		//
		// Every [data-hl] node here must stay a TEXT-ONLY LEAF: highlightPanel()
		// empties and refills each one on every keystroke, so an element child
		// would vanish at the first character typed and never come back. That
		// is why the "?" is a sibling of the hint's leaf and not inside it.
		if (!live) {
			const helpText = HELP ? HELP.text(sub.help) : '';
			// only plain number inputs gain a range hint; sliders (max ≤ 100)
			// already show their bounds via the track and the live value box
			const isSlider = !!sliderSpec;
			const numeric = type === 'integer' || type === 'number';
			// On a row whose empty box already says Auto, the floor is that
			// same Auto spelled as 0 and says nothing new; the ceiling, in the
			// row's own unit, is the part worth reading.
			const range = (numeric && !isSlider && isNum(sub.minimum) && isNum(sub.maximum))
				? (expRow ? 'up to ' + EXP.withUnit(sub.maximum, unit)
					: EXP ? EXP.rangeText(sub.minimum, sub.maximum, unit)
					: sub.minimum + '–' + sub.maximum)
				: '';
			if (sub.hint || range || helpText || sub['x-special']) {
				// block-level so it sits on its own line below the control row
				const hint = el('div', 'hint text-secondary');
				const txt = el('span', 'mj-hint-txt');
				if (sub.hint) {
					const authored = el('span');
					authored.dataset.hl = sub.hint;
					authored.appendChild(hi(sub.hint));
					txt.appendChild(authored);
				}
				// Outside [data-hl] on purpose: the range is ours, not the
				// daemon's, and marking it would highlight a number nobody
				// searched for.
				// The named values ride with the range: "0–500 ms · 0:
				// Passthrough". Said on a slider too, where there is no range
				// line, because a name is only discoverable if it is listed.
				const named = emptySpecial !== null
					? 'Empty: ' + specialOf(emptySpecial)
					: (EXP ? EXP.specialsText(sub) : '');
				const tail = [range, named].filter(Boolean).join(' · ');
				if (tail) txt.appendChild(document.createTextNode(
					(sub.hint ? ' · ' : '') + tail));
				hint.appendChild(txt);

				// The long text, and the mark that opens it. The mark is built
				// hidden in the clamp world and revealed only by a positive
				// measurement (foldHints), so a row whose height could not be
				// read never grows a control that opens nothing.
				let body = null;
				if (helpText) {
					body = el('div', 'mj-help-body');
					body.id = 'mjh-' + dot.replace(/\./g, '-');
					// `until-found` rather than a bare `hidden`, so the
					// BROWSER's own find-in-page can reach the text and open
					// the fold on its own. Set as an attribute because in a
					// browser that has never heard of it any value still means
					// hidden, which is exactly the old behaviour.
					body.setAttribute('hidden', 'until-found');
					const long = el('span');
					long.dataset.hl = helpText;
					long.appendChild(hi(helpText));
					body.appendChild(long);
				}
				if (helpText || sub.hint) {
					hint.classList.add('mj-hint-fold');
					const more = el('button', 'mj-help');
					more.type = 'button';   // a bare button in this form saves the camera
					more.textContent = '?';
					more.setAttribute('aria-expanded', 'false');
					// A help row's mark is always there; a clamp row's waits
					// for a measurement to say the hint is actually cut.
					more.hidden = !helpText;
					// The mark owns whatever it can open. On a row with BOTH a
					// long hint and a help it owns the two together, because a
					// reader pressing "more" means both and a second control
					// beside the first would be two marks for one intent.
					txt.id = 'mjh-' + dot.replace(/\./g, '-') + '-h';
					more.setAttribute('aria-controls',
						body ? body.id + ' ' + txt.id : txt.id);
					// The two worlds do not promise the same thing and must not
					// say they do. `hidden` takes the long text out of the
					// accessibility tree, so the mark genuinely reveals it; a
					// clamp hides nothing from a screen reader, which is read
					// the whole hint either way, so there the mark is a visual
					// control and its name says so.
					more.dataset.nameKind = helpText ? 'more' : 'whole';
					nameHelpMark(more, desc);
					hint.appendChild(more);
				}
				p.appendChild(hint);
				// After the hint and before the x-requires warning below: what
				// the setting means, then what the camera is doing about it.
				if (body) p.appendChild(body);
			}
		}

		// A setting the daemon will quietly substitute for. The substitution is
		// the right behaviour — publishing the main stream beats publishing
		// nothing — but it used to be invisible outside the camera's log, and
		// nobody reads a camera's log. In OpenIPC/majestic#311 the reporter's
		// camera published 1080p H.265 at four times the bitrate his
		// configuration asked for, over a link he was already reporting as
		// troubled; asked to test the setting he toggled it and saw no change,
		// because with video1 off both positions mean the same thing, and
		// reported that it made no difference — which reads as the setting not
		// mattering rather than as it being inert.
		//
		// Drawn as a warning under the control rather than by hiding or
		// disabling it: the setting is a legitimate thing to want, it is
		// remembered, and it starts working the moment its requirement is met.
		// Hiding it would only move the surprise.
		// `.field`, `.any` or `.all`: a requirement carries one controlling
		// field, a list of alternatives for a rule that only bites when two
		// settings coincide, or a list that must all hold for a setting that
		// several others outrank. Every shape is decided by mj-requires.js;
		// this only has to recognise that there is a requirement to paint.
		// An actuator with nothing wired to it has nothing for its mode to
		// mean. All three choices do the same nothing, and a dropdown that
		// offers three of them is the page pretending to a decision the
		// camera cannot act on — which is what the reporter of #492 was
		// reading when he concluded a state must be redundant.
		//
		// Said rather than disabled, the same call x-requires makes: the mode
		// is a legitimate thing to set before the wire is on, it is
		// remembered, and it starts meaning something the moment a pad is
		// assigned. Repainted on every edit of the row's own value and on
		// every map change, because the pads are what it is about and they
		// are assigned on the same page.
		if (!live && (dot === 'nightMode.irCut' || dot === 'nightMode.backlight')) {
			const lamp = dot === 'nightMode.backlight';
			const warn = el('div', 'hint mj-requires');
			const paint = () => {
				// A control on the page wins over the saved value, per key —
				// the precedence mj-requires uses, and for the same reason: an
				// edit that has not been saved yet is what the operator can
				// see. Read as two lists and merged, a pad CLEARED on the map
				// went on being satisfied by the saved one underneath it, so
				// the sentence came back only after a save. Assigning worked
				// and clearing did not, which is the half nobody tests.
				const dotOf = (d) => {
					const f = (state.fields || []).find(x => x.dot === d);
					return f ? f.getValue() : getDotted(state.config, d);
				};
				const padOf = (k) => dotOf('nightMode.' + k);
				// isNumish, not a predicate of its own: GPIO 0 is a real pad
				// and Number(false) is 0, so a hand-edited `irCutPin1: false`
				// would otherwise read as one — the trap ircut-check's pin()
				// carries a paragraph about. One spelling of "is this a pad",
				// and it is the one testBlocker already asks with.
				// A filter on pads of its own lens is wired as well.
				const wiredPad = (lamp ? ['backlightPin'] : ['irCutPin1', 'irCutPin2'])
					.some((k) => isNumish(padOf(k))) ||
					(!lamp && [1, 2, 3, 4].some((n) => isNumish(dotOf('lens' + n + '.irCutPin1'))));
				// A dimmable lamp lives on a PWM channel and may have no pad at
				// all, so for the lamp that is the other way to be wired.
				const chans = lamp ? ['irLightPwmChannel', 'whiteLightPwmChannel']
					.map(padOf) : [];
				const wired = wiredPad || chans.some((c) => c && c !== 'none');
				// The filter's row is not like the lamp's in one case. With
				// nothing wired, Off is not three choices doing the same nothing:
				// it is how a camera with no filter fitted is told so, and the
				// only thing that stops the Dashboard's "cannot move the
				// filter" banner (#367). Saying "this will start to mean
				// something" there told exactly that owner their choice did
				// nothing, under a banner that sent them here to make it (#736).
				// The row's own control is read, as for the pads, so the
				// sentence follows the select before Save.
				// IRCUT.mode, so YAML's unquoted off (a boolean false) reads as off
				// here exactly as it does in the finding it silences.
				const offNow = !lamp && !!IRCUT &&
					IRCUT.mode(padOf('irCut')) === 'off';
				warn.textContent = wired ? '' : (lamp
					? 'Nothing is connected to the camera light yet — assign its pad on the map above, or a PWM channel below, and this will start to mean something.'
					: offNow
						? 'Nothing is connected and this is off, which is what a camera with no IR-cut filter fitted is set to: nothing will ask about the filter.'
						: 'Nothing is connected to the IR-cut filter. If this camera has no filter fitted, choose Off, and nothing will ask about it again. If it has one, assign its coils on the map above.');
				warn.hidden = wired;
			};
			paint();
			p.appendChild(warn);
			state.repaint.push(paint);
			// Its own value is half of the filter's sentence now, and an edit
			// of the row reaches updateDirty() and nothing else; the x-requires
			// block below binds the row for the same reason.
			if (!lamp) {
				p.addEventListener('input', paint);
				p.addEventListener('change', paint);
			}
		}

		if (!live && sub['x-requires']
			&& (sub['x-requires'].field || Array.isArray(sub['x-requires'].any)
				|| Array.isArray(sub['x-requires'].all))) {
			const req = sub['x-requires'];
			const warn = el('div', 'hint mj-requires');
			const paint = () => {
				const msg = reqNotice(req, getValue);
				warn.textContent = msg;
				warn.hidden = !msg;
			};
			paint();
			p.appendChild(warn);
			// Half the condition is this field's own value, so its own edits
			// have to repaint it. The ordinary input/change path runs
			// updateDirty() and nothing else, which knows nothing about this.
			//
			// Listened for on the ROW, not on `control`: both events bubble, and
			// a field's value does not always come from the one element this
			// variable points at. The resolution picker keeps its custom text box
			// as a SIBLING of the select — which is why the dirty tracker has to
			// bind that box separately — and an array field's value lives in rows
			// added and removed under it. Bound to the control alone the warning
			// would paint once at mount and then go stale under exactly the edit
			// that clears or triggers it, which is the same silence this whole
			// block exists to break.
			p.addEventListener('input', paint);
			p.addEventListener('change', paint);
			// The other half is a field that may or may not be on this page;
			// applyVisibility() wires the listener where it is.
			(state.reqUpdaters || []).push({ dot: dot, req: req, paint: paint });
		}

		// A field the orientation pad drives instead: still a real field, so
		// Save, dirty tracking and refresh() are untouched, just not drawn.
		if (opts.hidden) p.hidden = true;

		container.appendChild(p);

		control.addEventListener('input', updateDirty);
		control.addEventListener('change', updateDirty);

		// A live knob applies to the SDK as it moves, via POST /api/v1/image —
		// instant, no save, no reinit; the value still persists only on Save.
		// Two conditions, and the second is the one that matters: the schema's
		// x-live says the daemon CAN take the key live, and the leaf says this
		// page WIRES it. A live-classed key drawn on an ordinary section — the
		// bitrate, on Main stream — is applied by Save without a rebuild, which
		// is a different promise: pushing it here would send the endpoint a name
		// it ignores and then "revert" it to the same value on the way out.
		//
		// The lifted knobs are that set, and they are now the WHOLE of it. The
		// Overlay leaf used to be in it too, and cannot be any more: this
		// endpoint takes a query string and reads each key by its LAST dotted
		// segment, so osd.overlays.3.anchor arrives as `anchor=` and moves
		// overlay 0 — a control silently editing a different overlay from the
		// one it is drawn under. Placement pushes go through postLivePlace and
		// the document endpoint, which addresses overlays by their real path;
		// see revertOsdPlace() for the other half, the undo those pushes owe.
		const pushes = !!(sub && sub['x-live'] && lifted().has(dot));
		if (pushes) {
			control.addEventListener('input', pushLive);
			control.addEventListener('change', pushLive);
		}

		if (expRow) {
			const row = { p, control, sub, dot, unit: sub['x-unit'] ? String(sub['x-unit']) : '' };
			row.paint = () => paintExp(row, siblingValue, (t) => {
				desc = t;
				const r = p.querySelector('.mj-reset');
				if (r) r.setAttribute('aria-label', 'Clear ' + t);
				const more = p.querySelector('.mj-help');
				if (more) nameHelpMark(more, t);
			});
			// Every edit runs state.repaint, which is what renames the row the
			// moment the mode select moves; a refresh or a discard fires no
			// events and runs liveSync instead.
			(state.repaint = state.repaint || []).push(row.paint);
			(state.liveSync = state.liveSync || []).push(row.paint);
			control.addEventListener('input', row.paint);
			(state.expRows = state.expRows || []).push(row);
			// The placeholder is all a screen reader says about an empty box,
			// and it is only half of what the row shows: the running figure
			// beside it and the hint under it are what a sighted reader acts
			// on. Pointed at both, so focus reads "Auto · 32", then "now
			// 31.6×", then the hint. Not aria-live: the figure moves every
			// two seconds and would talk over everything else.
			const idBase = dot.replace(/\./g, '-');
			const now = p.querySelector('.mj-now');
			const said = [];
			if (now) { now.id = 'mjn-' + idBase; said.push(now.id); }
			const ht = p.querySelector('.mj-hint-txt');
			if (ht) { if (!ht.id) ht.id = 'mjh-' + idBase + '-h'; said.push(ht.id); }
			if (said.length) control.setAttribute('aria-describedby', said.join(' '));
			watchExp();
			row.paint();
		}

		// Another name, hint and unit for this row while a setting beside it
		// changes what its number means; null puts back the schema's. The range
		// and named values after the hint are not part of it and stay.
		const given = desc;
		const row = { dot, key, schema: sub, type, control, p, getValue, setValue, pushes, setStock };
		row.rename = (as, inUnit) => {
			const said = (node, t) => {
				if (!node || node.dataset.hl === t) return;
				node.dataset.hl = t;
				node.textContent = '';
				node.appendChild(hi(t));
			};
			const was = desc;
			desc = as ? as.title : given;
			row.named = as ? as.title : '';
			said(p.querySelector('.form-label [data-hl]'), desc);
			said(p.querySelector('.mj-hint-txt [data-hl]'), as ? as.hint : (sub.hint || ''));
			const more = p.querySelector('.mj-help');
			if (more) nameHelpMark(more, desc);
			const reset = p.querySelector('.mj-reset');
			if (reset) reset.setAttribute('aria-label',
				reset.getAttribute('aria-label').replace(was, () => desc));
			const box = p.querySelector('.input-group');
			let u = box && box.querySelector('.mj-unit');
			const want = as ? inUnit : unit;
			if (!want) {
				if (u) u.remove();
			} else if (box) {
				if (!u) box.appendChild(u = el('span', 'input-group-text mj-unit'));
				u.textContent = want;
			}
		};
		return row;
	}

	function updateDirty() {
		// A staged edit can meet or break what a held-back choice is waiting
		// for -- typing a place frees the sun choices -- so they are repainted
		// with every edit, not only when a row shows or hides.
		paintEnumHolds();
		let n = 0;
		for (const f of state.fields) {
			const d = f.getValue() !== state.initial[f.dot];
			f.p.classList.toggle('mj-dirty', d);
			if (d) n++;
		}
		state.dirtyN = n;
		// A new edit outranks the last save's confirmation. renderToolbar leaves
		// the label alone while a message is set, so leaving the flash up would
		// print "Saved and applied" beside a Save button that has work to do.
		if (n && state.flashPending) setToolbarMsg('');
		renderToolbar();
		paintStock();
		// Every edit funnels through here — the map, a save, a per-row reset,
		// and the four pin fields directly, which is the path that matters when
		// the pad map could not be read and they are exposed as plain numbers.
		syncVerdict();
		// And the same edits decide whether the filter test may run at all: it
		// measures the camera, so it must stand down the moment the screen and
		// the camera stop agreeing about the wiring. Hung off the funnel rather
		// than off the map's own onChange, for the reason above — the pin
		// fields are editable directly on a camera whose pad list could not be
		// read, and that is exactly the camera nobody is watching this on.
		syncTestBtn();
		// Rows whose text depends on OTHER fields — the actuator modes, which
		// say when nothing is wired to them — repaint here for the same reason
		// the test button does: the pads are assigned by the map, and the map
		// funnels through this and nothing else.
		state.repaint.forEach((fn) => fn());
		paintPhotocell();
	}

	// One visibility rule for both buttons: show each only while its action can
	// actually be taken. A save that needs a pipeline reload leaves applyPending
	// set, so Save stands down and Apply takes its place until the reload runs.
	function renderToolbar() {
		const bar = document.getElementById('mj-toolbar');
		if (!bar) return;
		const n = state.dirtyN || 0;
		const apply = !!state.applyPending;
		const show = !!(n || apply || state.flashPending);
		bar.classList.toggle('d-flex', show);
		bar.classList.toggle('d-none', !show);
		// A sticky bar does not push anything; it sits on whatever is at the
		// bottom of the window — which can be a control, and a covered control
		// is one that does nothing when pressed. The form grows by the bar's
		// height while it is there, so the last row has somewhere to scroll
		// to; a picture on the leaf keeps its size either way. See
		// .mj-has-toolbar in the stylesheet for why the room comes from the
		// page rather than from the stage.
		if (bar.parentNode) bar.parentNode.classList.toggle('mj-has-toolbar', show);

		const lbl = document.getElementById('mj-dirty-count');
		if (lbl && !state.toolbarMsg) {
			// mj-apply-note rather than Bootstrap's text-warning: that utility is
			// not in the PurgeCSS subset we ship (tools/purgecss.config.cjs)
			lbl.className = 'me-auto small ' + (apply && !n ? 'mj-apply-note' : 'text-secondary');
			// nothing pending: leave the hidden bar empty rather than parked on a
			// stale message
			lbl.textContent = n
				? (n + ' change' + (n === 1 ? '' : 's') + ' pending. ' + pendingCost() +
					(apply ? ' A pipeline reload is still due.' : ''))
				: (apply
					? 'Saved. This change needs a pipeline reload before it takes effect (the video streams will blink briefly).'
					: '');
		}
		const save = document.getElementById('mj-save');
		if (save) save.classList.toggle('d-none', n === 0);
		// Apply reloads the pipeline and the page with it, which would throw
		// away unsaved edits — and two buttons at once is a fourth state the
		// three-state model does not have. Save first; Apply comes back after.
		const applyBtn = document.getElementById('mj-apply-btn');
		if (applyBtn) applyBtn.classList.toggle('d-none', !(apply && n === 0));
	}

	// What Save will cost, said before it is pressed. The page used to say it
	// only afterwards — "the video streams will blink briefly" once the save had
	// gone through — and the reporter of #316, once the Quarter turn row said
	// "on Save", asked for every setting that restarts the streams to say so.
	// On a HiSilicon build that is most of them: 156 of 202 keys carry no
	// cheaper class, so a mark on each row would be a mark on nearly every row
	// and would say nothing. The bar is the one place every page shares, and it
	// already knows the answer for the set that is actually pending from the
	// daemon's own classification (changeCost), so that is where it is said.
	function pendingCost() {
		const dirty = state.fields.filter(f => f.getValue() !== state.initial[f.dot]);
		if (!dirty.length) return '';
		// Not "after Save, a reload": on a HiSilicon camera the save IS the
		// reload — the camera rebuilds its pipeline before the POST's effects
		// can be read back — and a sentence promising a second step that never
		// comes is a promise the camera breaks in front of the operator. Where
		// the camera cannot rebuild on a save, Apply does it, and the streams
		// restart then. Either way this is the change that restarts them, which
		// is all this sentence claims.
		return needsPipelineReload(dirty)
			? 'This change restarts the video streams.'
			: 'Save keeps the streams running.';
	}

	// A message that outranks the computed status until it is cleared (the
	// reload-took-too-long case, which has nowhere else to go now the banner
	// is gone).
	function setToolbarMsg(text, cls) {
		state.toolbarMsg = text || '';
		// Clearing the message also ends a flash. A flash IS a message with a
		// timer on it, and leaving flashPending set would hold the bar open
		// around nothing.
		if (!text) {
			if (state.flashTimer) clearTimeout(state.flashTimer);
			state.flashTimer = null;
			state.flashPending = false;
		}
		const lbl = document.getElementById('mj-dirty-count');
		if (!lbl) return;
		if (!text) { renderToolbar(); return; }
		lbl.className = 'me-auto small ' + (cls || 'text-danger');
		lbl.textContent = text;
	}

	// How long a save's confirmation stays up. It is the only thing holding the
	// bar open, so it has to go away on its own.
	const FLASH_MS = 6000;

	// What a successful save says when it leaves nothing pending. An in-place
	// change is carried by the save itself — no reload, no blink — so without
	// this the bar vanishes the instant Save is pressed and the operator is
	// left to guess whether anything happened. `flashPending` is the third
	// reason for the bar to exist, beside dirty changes and a due reload, and
	// renderToolbar already knows it.
	//
	// It did not exist. The call site shipped without it, inside onSubmit's
	// try, so a save that had SUCCEEDED threw a ReferenceError on its way out
	// and the catch reported "Save failed: Can't find variable: flashToolbar"
	// over a change the camera had already taken (#273).
	//
	// `hold` keeps it up with no timer, for a message that stands until the
	// page replaces it: the wait for a save's rebuild can outlast FLASH_MS (a
	// reading can start just inside the deadline and take its whole timeout),
	// and a timer running out mid-wait would take the bar away before the page
	// has decided whether Apply is owed.
	function flashToolbar(text, hold) {
		if (state.flashTimer) clearTimeout(state.flashTimer);
		state.flashTimer = null;
		setToolbarMsg(text, 'text-secondary');
		state.flashPending = true;
		renderToolbar();
		if (hold) return;
		state.flashTimer = setTimeout(() => {
			state.flashTimer = null;
			setToolbarMsg('');
		}, FLASH_MS);
	}

	// What a change costs, as the camera itself declares it, reduced to the
	// three answers this page can act on.
	//
	// `x-reload` is the daemon's own classification, and it is the answer to a
	// question this page used to guess at. The guess was binary: x-live, or else
	// assume the whole pipeline has to come down. That was true when the only
	// classified keys WERE the live image knobs, and it has been wrong since the
	// daemon learned the middle classes: a camera that restarts its overlay in
	// place, encoders untouched, was being reported to the operator as a pipeline
	// reload with blinking streams, and then offered a button that reloads
	// nothing.
	//
	// Matched against the vocabulary rather than passed through, because an
	// unrecognised string must fall to `pipeline` and not off the end of the
	// world: a class this page has never heard of is one it cannot claim was
	// carried, and saying nothing about it would leave the setting unapplied with
	// no Apply offered — the exact failure this function exists to prevent,
	// reached from the other side.
	//
	//   none, live            nothing left to do; the save carried it
	//   service:x, channel:n  carried too, in place, streams left running
	//   service, channel      NAMING NOTHING, which the daemon itself answers
	//                         with a pipeline rebuild, so this must agree
	//   pipeline, anything    the operator is still owed a reload
	//
	// x-live is the fallback, not the rule, because an older majestic publishes
	// it and no x-reload at all. There it still means live, and everything else
	// still means pipeline — exactly today's behaviour on those builds. A key
	// with neither is pipeline for the same reason the daemon says so: an
	// undeclared key costs the most until somebody proves otherwise.
	function changeCost(f) {
		const sc = (f && f.schema) || {};
		const spec = sc['x-reload'];
		if (typeof spec !== 'string' || !spec)
			return sc['x-live'] ? 'none' : 'pipeline';
		if (spec === 'none' || spec === 'live') return 'none';
		// The colon is the whole test: it is what tells a class that names its
		// subsystem or its channel from one that names neither.
		if (spec.indexOf('service:') === 0 || spec.indexOf('channel:') === 0)
			return spec.length > spec.indexOf(':') + 1 ? 'inplace' : 'pipeline';
		return 'pipeline';
	}

	// Only a pipeline rebuild is something the operator still has to ask for.
	// The live setters run during the save, and so do the service restarts and
	// the per-channel rebuilds — all three are carried by the same
	// POST /api/v1/config round trip, which is why none of them leaves anything
	// pending afterwards.
	function needsPipelineReload(fields) {
		return fields.some(f => changeCost(f) === 'pipeline');
	}

	// Whether the save moved anything the streams did not notice, so the page can
	// say what happened instead of going quiet. Deliberately not a count and
	// deliberately not a key name: what the operator wants to know is whether the
	// picture was interrupted.
	function appliedInPlace(fields) {
		return fields.some(f => changeCost(f) === 'inplace');
	}

	// Does emptying this control mean "remove this key"?
	//
	// A NUMBER field has no way to say "empty" other than by being empty: an
	// empty string reaches the config walker and an integer key stores ZERO,
	// which is a real value and a different statement. The reporter of #325
	// found that the hard way — told by this very page to clear the day and
	// night thresholds to hand day/night back to automatic mode, they cleared
	// both, and the save wrote 0 and 0. Measured on an hi3516ev300: the
	// camera goes on reporting the threshold mechanism, so the advice could
	// not be followed at all. Sent as null instead, both keys are removed and
	// the camera returns to automatic on the same save.
	//
	// Only where the schema declares no `default`. A key with one has a
	// defined unconfigured state that is not absence — it is re-seeded on
	// every load — so removing it would read as absent now and as the default
	// after the next restart, which is what the reset control is for.
	//
	// Strings are deliberately left alone: an empty string is a value someone
	// can mean, and an overlay line cleared to nothing is not the same request
	// as an overlay key that does not exist.
	function clearsToNull(f) {
		if (String(f.getValue()) !== '') return false;
		if (PIN_DOTS[f.dot]) return true;
		const sch = f.schema || {};
		if (sch.type !== 'integer' && sch.type !== 'number') return false;
		return sch.default === undefined || sch.default === null;
	}

	async function onSubmit(ev) {
		ev.preventDefault();
		const all = state.fields.filter(f => f.getValue() !== state.initial[f.dot]);
		// A cleared field rides the same batch as everything else, as a null —
		// which majestic removes rather than stores. Withholding it and tidying
		// up afterwards was the older shape, and it left the two halves of one
		// save able to disagree.
		const cleared = all.filter(clearsToNull);
		const dirty = all;
		if (!all.length) return;

		const body = {};
		// What each field was worth when the body was built, not when the
		// response comes back: the snapshot below has to record what was
		// actually sent, and a knob can be dragged again while the POST is in
		// flight.
		const sent = new Map();
		for (const f of dirty) {
			let val = f.getValue();
			sent.set(f, val);
			// array-typed schema fields post as a list, not as the single
			// canonical string the control reduces to for dirty-tracking. Which
			// list depends on what the schema says an item is: objects for the
			// destination rows, strings for the MultiRect fields
			// (roi/crop/privacyMasks).
			if (f.schema && f.schema.type === 'array'
					&& f.schema.items && f.schema.items.type === 'object') {
				try { val = JSON.parse(val); } catch (e) { val = []; }
			} else if (f.schema && f.schema.type === 'array')
				val = String(val).split(',').map(s => s.trim()).filter(s => s.length);
			// null is "remove this key" — see clearsToNull for which emptied
			// controls mean it and which mean an empty string someone chose.
			else if (cleared.indexOf(f) >= 0)
				val = null;
			setDotted(body, f.dot, val);
		}

		const btn = document.getElementById('mj-save');
		btn.disabled = true;
		btn.textContent = 'Saving…';
		setToolbarMsg('');
		clearError();
		liveSaving++;
		// Whether the camera has already taken the change. Everything after the
		// POST answers ok is the PAGE catching up — re-reading the config,
		// re-baselining, dressing the toolbar — and a throw in any of it is not
		// a save that failed. Reported as one, it tells the operator to redo a
		// change the camera is already holding, and hides a real page bug
		// behind a plausible sentence about the camera. That is what happened
		// when the toolbar's confirmation helper turned out never to have been
		// defined: the save landed and the page said "Save failed" (#273).
		let landed = false;
		// Read before the POST, because the rebuild it may cause is what the
		// count is compared against afterwards.
		const pipeline = needsPipelineReload(dirty);
		const rebuildsBefore = pipeline ? await pipelineRebuilds() : null;
		try {
			if (dirty.length) {
				const res = await apiFetch('/api/v1/config', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					credentials: 'same-origin',
					body: JSON.stringify(body),
				});
				if (!res.ok) {
					const txt = await safeText(res);
					showError('Save failed (HTTP ' + res.status + '). ' + txt);
					return;
				}
			}
			landed = true;
			// The camera now holds these, so the snapshot the revert is built
			// from has to say so before anything can read it again. refresh()
			// sets the same values a moment later from the config itself — but
			// it can throw, and leaving state.initial stale through a failed
			// refresh would let a later discard "revert" the camera to values
			// that are no longer what was saved (#259).
			sent.forEach((v, f) => { state.initial[f.dot] = v; });
			// The camera empties its preview table when it applies the save --
			// but a preview still queued or on the wire can land AFTER that
			// apply and put an override back, which would then shadow the value
			// just saved with nothing left on the page to drop it. So the drops
			// are sent anyway, through the same queue: they follow any preview
			// still in flight, and the camera ends on the config whatever the
			// order the save and the previews arrived in. The pending debounced
			// push is the save's own value and goes with it.
			if (liveTimer) { clearTimeout(liveTimer); liveTimer = null; }
			postKnobs(liveDocOf(null));
			// The drag's override has done its job: the config now says what it
			// was saying, so it can come off. Left installed it would go on
			// overriding the saved placement for the life of the daemon, and a
			// later change made anywhere else — the CLI, another browser — would
			// be written, reported saved, and not appear.
			revertOsdPlace();
			// The config no longer names them, so the files can go.
			flushLogoBin();
			await readBack(pipeline, refresh, pollUp, () =>
				flashToolbar('Saved. Waiting for the camera to come back…', true));
			// refresh() has just re-read the config, so this asks the camera
			// rather than the form. A pin still holding a number here means the
			// null did not take — an older majestic, which answers 202 and
			// ignores it — and nothing else on the page would ever say so.
			const kept = stillSet(cleared);
			if (kept.length)
				// Joined with semicolons, because the role names have commas in
				// them: "IR-cut filter, closing coil, IR-cut filter, opening
				// coil" reads as four things and names none of them.
				showError('Saved, but these could not be cleared: ' +
					kept.join('; ') + '. The camera is still configured with ' +
					'them; its firmware may be too old to clear a setting.');
			// Ask the camera what this cost rather than assuming the worst.
			// A service restart or a channel rebuild already happened inside
			// the save, with the rest of the pipeline left running. A
			// pipeline-class change is owed a reload only if the save did not
			// already run one — see rebuiltSince for when it does.
			if (pipeline) {
				// The count is all that holds the bar open while the camera is
				// asked, and the bar is the only place Save's outcome is said.
				if (rebuildsBefore !== null)
					flashToolbar('Saved. Waiting for the camera to restart the video streams…', true);
				if (await rebuiltSince(rebuildsBefore))
					flashToolbar('Saved and applied. The video streams restarted to take the change.');
				else {
					state.applyPending = true;
					setToolbarMsg('');
				}
			} else if (appliedInPlace(dirty))
				flashToolbar(
					'Saved and applied. The video streams were not interrupted.');
		} catch (e) {
			// Accepted, not verified. The POST answering ok means majestic
			// took every leaf and saved once — but the page's own confirmation
			// of what the camera now holds is the step that just threw, and on
			// an older daemon a cleared pin comes back 202 and is ignored. So
			// this says what is known and hands the reader the way to find out
			// the rest, rather than swapping one confident wrong answer for
			// another.
			showError(landed
				? 'The camera accepted the change, but the page could not ' +
					'read back what it is holding now: ' + e.message +
					'. Reload the page before changing anything else.'
				: 'Save failed: ' + e.message);
		} finally {
			liveSaving--;
			btn.disabled = false;
			btn.textContent = 'Save Changes';
			updateDirty();
		}
	}

	// How many times the camera has torn its pipeline down and built it again
	// since majestic started, or null when it could not be asked. Null is "could
	// not ask", never zero: a zero would let any later reading look like a
	// rebuild had happened.
	async function pipelineRebuilds() {
		const ctl = new AbortController();
		const t = setTimeout(() => ctl.abort(), 3000);
		try {
			const r = await apiFetch('/metrics?comments=0',
				{ cache: 'no-store', credentials: 'same-origin', signal: ctl.signal });
			if (!r.ok) return null;
			const m = /^pipeline_rebuilds_total\s+(\d+)\s*$/m.exec(await r.text());
			return m ? Number(m[1]) : null;
		} catch (e) {
			return null;
		} finally {
			clearTimeout(t);
		}
	}

	// How long a save is given to show its rebuild. Measured on an
	// hi3516av300: the counter has moved by the first reading that is not
	// answered ahead of the rebuild, about a second after the POST.
	const REBUILD_WAIT_MS = 4000;

	// Did the save just made rebuild the pipeline itself?
	//
	// Measured on a HiSilicon camera, a POST /api/v1/config of a
	// pipeline-class key is followed within about a second by the same rebuild
	// Apply sends, with no Apply pressed. A resolution saved there is in force
	// by the time the page could offer Apply, and the operator who was told the
	// change waits for the button watched it happen on Save instead. A camera
	// that does not rebuild on a save still needs Apply to bring such a change
	// into force.
	//
	// The page cannot tell the two kinds of camera apart, so it asks the camera
	// what happened: the rebuild counter before the save against the counter
	// after. Any change counts, a drop included — majestic restarting starts
	// the count again, and a fresh start reads the saved file. Nor does it
	// matter who asked for the rebuild: one that runs after the save builds
	// from what the save wrote, so it carries the change — which is all Apply
	// would have done. What cannot be told apart is a rebuild that finished
	// between the baseline and the POST, and carried the old configuration;
	// the baseline is read immediately before the POST to keep that gap as
	// short as it can be. A reading taken straight after the POST was seen to
	// come back before the rebuild had run; hence the wait. Only a counter SEEN to move removes Apply.
	// A camera that could not be asked keeps it, because a redundant Apply costs
	// one more blink and a missing one costs a change that never takes effect.
	async function rebuiltSince(before) {
		if (before === null) return false;
		const deadline = Date.now() + REBUILD_WAIT_MS;
		for (;;) {
			const now = await pipelineRebuilds();
			if (now !== null && now !== before) return true;
			if (Date.now() >= deadline) return false;
			await new Promise(res => setTimeout(res, 500));
		}
	}

	// How long a save waits for a camera that restarted to take it.
	const RESTART_WAIT_MS = 30000;

	// The read-back after a save. Some cameras cannot rebuild their pipeline
	// in place (the AX620E, Goke, Fullhan, Xiongmai's V200): majestic
	// restarts for a pipeline-class change, and the read that follows the POST
	// lands in the second or two its web server is down -- "Failed to fetch",
	// on a save that had landed and a camera that came back with it. A
	// pipeline save that cannot be read back waits for the camera to answer
	// again, then reads once more; anything else fails as before.
	async function readBack(pipeline, refresh, pollUp, waiting) {
		try {
			return await refresh();
		} catch (e) {
			if (!pipeline) throw e;
			waiting();
			if (!(await pollUp(RESTART_WAIT_MS))) throw e;
			return await refresh();
		}
	}

	// majestic is the HTTP server, so we don't restart the process — we SIGHUP
	// it (via j/mj-apply.cgi) for an in-process reload that rebuilds the encoder
	// pipeline while the web server stays up, then poll until it answers again.
	async function pollUp(maxMs) {
		const deadline = Date.now() + maxMs;
		while (Date.now() < deadline) {
			try {
				const ctl = new AbortController();
				const t = setTimeout(() => ctl.abort(), 3000);
				const r = await apiFetch('/api/v1/config.json',
					{ cache: 'no-store', credentials: 'same-origin', signal: ctl.signal });
				clearTimeout(t);
				if (r.ok) return true;
			} catch (e) { /* loop is busy reloading / connection blipped */ }
			await new Promise(res => setTimeout(res, 1000));
		}
		return false;
	}

	async function applyReload() {
		const btn = document.getElementById('mj-apply-btn');
		if (btn) { btn.disabled = true; btn.textContent = 'Applying…'; }
		setToolbarMsg('');
		stopLivePreview();   // the stream drops while the pipeline rebuilds
		try {
			await apiFetch('j/mj-apply.cgi', { credentials: 'same-origin' });
		} catch (e) { /* the reload may sever this request — expected */ }
		const up = await pollUp(30000);
		if (up) {
			state.applyPending = false;
			location.reload();   // clean re-fetch of schema/config + preview
			return;
		}
		setToolbarMsg('The reload is taking longer than expected — the camera may still be applying changes.');
		if (btn) { btn.disabled = false; btn.textContent = 'Retry'; }
	}

	// `desc` and `clears` are the field's on-screen name and which of the two
	// things this press does, both settled by renderField. The question names
	// the setting the way the row above it does rather than by its dotted key:
	// a key is a second vocabulary, readable only by someone who already knows
	// the answer, and this sentence is asked of someone deciding.
	//
	// `offs` is the third thing, and it is the one that had to be said out loud:
	// this press is about to turn a switch that is currently on off. Neither of
	// the two questions said so. "Leave it to the camera" reads as a promise
	// that the camera has a sensible answer of its own, and on a switch with no
	// declared default it has exactly one, which is off; "reset to its default"
	// says nothing about what the default IS. Pressed on this lab camera's
	// video0.Enable, it took the main stream down — the encoder stopped and the
	// page then correctly showed a switch nobody had touched sitting at off.
	async function onReset(dot, btn, desc, clears, offs) {
		const name = desc || dot;
		if (!confirm(clears
			? offs
				? 'Clear "' + name + '"?\n\nThis camera publishes no default for it, '
					+ 'and with no value set it reads the switch as OFF.'
				: 'Clear "' + name + '" and leave it to the camera?'
			: offs
				? 'Reset "' + name + '" to its default?\n\nThe default is OFF, '
					+ 'so this switches it off.'
				: 'Reset "' + name + '" to its default?')) return;
		btn.disabled = true;
		// innerHTML, not textContent: the glyph is an inline SVG, so the button's
		// text is the empty string — saving that and putting it back at the end
		// left an empty 13px target where the arrow had been, on success and on
		// failure alike, for the rest of the leaf's life. It was invisible while
		// only defaulted keys could be pressed and one press is usually the last
		// thing anybody does to a row; a page where every no-default key can be
		// cleared is a page where the second press has to find the button.
		const orig = btn.innerHTML;
		btn.innerHTML = '…';
		clearError();
		// A 404 is the camera saying it has no such setting — the button stays
		// down afterwards, and nothing else may lift it. Tracked as a flag
		// rather than re-read off the title, which the finally clause used to
		// match by its opening words: the sentence and the state then had to be
		// kept in step by hand, and rewording one silently re-enabled the button.
		let gone = false;
		try {
			const res = await apiFetch('/api/v1/reset?key=' + encodeURIComponent(dot), { credentials: 'same-origin' });
			if (!res.ok) {
				if (res.status === 404) {
					btn.title = 'This camera has no such setting.';
					btn.dataset.gone = '1';
					gone = true;
				} else {
					const txt = await safeText(res);
					showError('Reset failed (HTTP ' + res.status + '). ' + txt);
				}
				return;
			}
			await refresh();
		} catch (e) {
			showError('Reset failed: ' + e.message);
		} finally {
			btn.innerHTML = orig;
			btn.disabled = gone;
		}
	}

	async function refresh() {
		state.config = await fetchJson('/api/v1/config.json');
		for (const f of state.fields) {
			const eff = getDotted(state.config, f.dot);
			f.setValue(eff);
			state.initial[f.dot] = f.getValue();
		}
		runVisibility();
		// setValue fires no events, so anything that mirrors a field rather than
		// owning it — the orientation pad — has to be told to re-read.
		(state.liveSync || []).forEach(fn => fn());
		// The stage settles one thing at mount that this may have just changed:
		// whether there is a substream to offer. Enabling video1 is done on
		// another section of this same page, so the picker would otherwise go on
		// refusing a channel that now exists until the leaf was re-opened.
		if (state.preview) state.preview.syncConfig();
		// The map holds its own copy of the assignments, taken once at mount.
		// A save or a per-row reset changes the fields underneath it, and the
		// next edit on the map would push its whole stale set back — restoring
		// pins the refresh had just removed.
		if (state.ircutMap) state.ircutMap.set(currentAssign(), { quiet: true });
		// The pads are only half of it; the role list is drawn from onChange,
		// which `quiet` just skipped.
		if (state.ircutRoles) state.ircutRoles();
		// A refused snapshot is usually a fact about the encoder, and the
		// encoder is what a save can have just changed — turning a substream
		// off, or raising the main stream to the sensor's own size, is exactly
		// how the scaler that was missing comes back. Ask again rather than
		// hold the refusal over a camera that has since been fixed. Mounting
		// the section clears it too, which is what keeps a merely-busy moment
		// from greying the button for the rest of the visit.
		state.ircutNoSnap = null;
		syncLegacy();
		if (state.sunPanel) state.sunPanel.sync();
		syncTestBtn();
		// The soundcheck's gate reads the two audio switches, which are fields
		// on this very page — so a save that turns one on has to hand the panel
		// back, and one that turns it off has to take it away. Asking again is
		// the whole reason the blocker is a function rather than a value.
		if (state.audioBox) audioSync(state.audioBox);
		updateDirty();
	}

	/* helpers */

	async function fetchJson(url) {
		const r = await apiFetch(url, { credentials: 'same-origin' });
		if (!r.ok) throw new Error('HTTP ' + r.status + ' for ' + url);
		return r.json();
	}

	async function safeText(r) {
		try { return (await r.text()) || ''; } catch (_) { return ''; }
	}

	function getDotted(obj, dot) {
		return dot.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
	}

	function setDotted(obj, dot, val) {
		const parts = dot.split('.');
		let cur = obj;
		for (let i = 0; i < parts.length - 1; i++) {
			const k = parts[i];
			if (typeof cur[k] !== 'object' || cur[k] === null) cur[k] = {};
			cur = cur[k];
		}
		cur[parts[parts.length - 1]] = val;
	}

	function toBool(v) {
		if (typeof v === 'boolean') return v;
		if (typeof v === 'string') return v === 'true';
		return Boolean(v);
	}

	function isNum(v) { return typeof v === 'number' && !isNaN(v); }
	function isNumish(v) { return isNum(v) || (typeof v === 'string' && v !== '' && !isNaN(Number(v))); }

	function el(tag, cls) {
		const e = document.createElement(tag);
		if (cls) e.className = cls;
		return e;
	}

	function esc(s) {
		return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
	}

	// The word a value goes by on screen, where the schema gives it one.
	//
	// An enum member is a machine token -- `auto`, `off`, `pwm1` -- and a page
	// that prints it raw asks the reader to infer the behaviour from it. That
	// is the same job `title` does for the row, so it is the schema's to
	// answer, and `x-enum-titles` is where: the daemon's per-value title,
	// beside the enum it belongs to.
	//
	// A MAP keyed by value rather than a list parallel to `enum`, for two
	// reasons. A schema can name the one member that needs words and leave the
	// obvious ones alone; and neither side can silently mis-align, which a
	// parallel list does the moment a member is inserted -- relabelling every
	// option after it with no error anywhere.
	//
	// The value written is untouched either way: this is what the option SAYS,
	// never what it posts.
	function enumTitle(sub, v) {
		const m = sub && sub['x-enum-titles'];
		// An ARRAY is refused rather than read. It is the shape a parallel
		// list would arrive in, and indexing one by the member's value is
		// nonsense for a string enum and quietly plausible for a numeric one
		// -- `["Off","On"]` against the values 0 and 1 would appear to work
		// and relabel by position the day a member is inserted.
		if (!m || typeof m !== 'object' || Array.isArray(m)) return '';
		if (!Object.prototype.hasOwnProperty.call(m, String(v))) return '';
		const t = m[String(v)];
		// An empty or absent title is not a title. Handing one back would
		// print an option with no words in it, which is worse than the token
		// it was meant to replace.
		return typeof t === 'string' && t.trim() ? t : '';
	}

	// An empty enum member is a real choice — majestic uses it for "inherit"
	// (outgoing/records audioCodec follow audio.codec) and for "auto-detect"
	// (isp.sensorConfig). Rendered verbatim it is an invisible blank row that
	// reads as a separator, so give it the same word the resolution pickers
	// use for the same idea (OpenIPC/majestic#291). `label` overrides the text
	// for callers that need to say more about the value than its own name.
	function option(v, selected, label) {
		const text = label !== undefined ? label : (String(v) === '' ? 'Auto' : v);
		return '<option value="' + esc(v) + '"' + (selected ? ' selected' : '') + '>' +
			esc(text) + '</option>';
	}

	// The mark has to be rebuilt each time, since the message is written as
	// text into the notice and would otherwise take the drawn mark with it.
	// textContent for the message itself: it is majestic's own response body,
	// which on a rejected leaf is whatever the daemon chose to say.
	function showError(msg) {
		const e = document.querySelector('#mj-settings-form .mj-error');
		if (!e) return;
		e.innerHTML = mjNoticeIcon('danger') + '<div class="mj-notice-txt"></div>';
		e.querySelector('.mj-notice-txt').textContent = msg;
		e.classList.remove('d-none');
	}

	function clearError() {
		const e = document.querySelector('#mj-settings-form .mj-error');
		if (!e) return;
		e.textContent = '';
		e.classList.add('d-none');
	}

	function showFatal(container, msg) {
		const a = document.createElement('div');
		a.className = 'mj-notice mj-notice-danger';
		a.setAttribute('role', 'alert');
		a.innerHTML = mjNoticeIcon('danger') + '<div class="mj-notice-txt"></div>';
		// textContent: msg carries an HTTP status the camera handed back.
		a.querySelector('.mj-notice-txt').textContent = msg;
		container.appendChild(a);
	}
})();
