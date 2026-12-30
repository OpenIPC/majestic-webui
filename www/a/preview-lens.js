// Which of a camera's two lenses films.
//
// Some boards wire two lenses to one video input, a wide one and a tele one in
// the same moving head, and only one of them can film at a time
// (OpenIPC/majestic#496). Both belong to one camera, so neither is a source of
// its own and the Source chooser cannot offer the second: /api/v1/lens says
// which cameras have two and changes between them.
//
// It is on the Live page, which otherwise changes nothing on the camera, for
// the reason the PTZ pad is: it steers the head rather than configuring it.
// Nothing is saved. The change reaches every viewer and the recording, and a
// restart goes back to the wide lens.
//
// So what is lit is what the camera says, never what was pressed: somebody else
// can change it, and so can a restart. It is read again every few seconds while
// the control is on screen.
//
// `$`, `apiFetch` and `mjSources` are globals from main.js. preview-page.js
// does not know this file exists; it announces a change of source and this
// listens.
window.MajesticLens = (function () {
	'use strict';

	const URL = '/api/v1/lens';
	const POLL_MS = 10000;

	// The camera whose lens the picture on screen depends on, as its entry in
	// the camera's answer, or null for no control.
	//
	// Camera 0 is the one to think about. Where the board combines its sensors,
	// the two-lens camera is part of that picture and the control belongs there
	// too. With the combined picture off, camera 0 is the first sensor again,
	// which no lens change touches: MajesticSources drops the camera that
	// repeats another, so every camera still being listed is the evidence that
	// camera 0 is a picture of its own. Sources nobody has answered for are no
	// evidence, and show nothing.
	function entryFor(shown, cameras, sources) {
		const two = (Array.isArray(cameras) ? cameras : [])
			.filter((c) => c && c.lenses > 1);
		const own = two.find((c) => c.camera === shown);
		if (own) return own;
		const S = window.MajesticSources;
		if (shown !== 0 || !S || !Array.isArray(sources)) return null;
		const sensors = sources.filter((s) => s && s.kind !== 'external');
		const kept = S.watchableSources(sensors);
		if (sensors.length < 3 || kept.length !== sensors.length) return null;
		return two.find((c) => kept.some((s) => s.camera === c.camera)) || null;
	}

	// The camera numbers its lenses, and 0 is the wide one it starts with. The
	// words are the PTZ pad's. More than two would be a board nobody has seen,
	// so those are only counted.
	function name(lens, lenses) {
		return lenses === 2 ? ['Wide', 'Tele'][lens] : 'Lens ' + (lens + 1);
	}

	// What to say about a change the camera did not make.
	function refusal(status) {
		if (status === 409) return 'The camera is still changing lens. Try again in a moment.';
		if (status === 503) return 'No picture came from that lens. Try again.';
		return 'Could not change the lens.';
	}

	function wire() {
		const box = $('#mj-lens');
		if (!box || typeof apiFetch !== 'function') return;
		const note = $('#mj-lens-note');
		let entry = null;	// what the control on screen is about
		let drawn = '';		// camera:lenses it was built for
		let inputs = [];
		let busy = false;
		let asked = false;	// the camera has answered at least once
		let seq = 0;		// a reading older than the last change is dropped
		let noteTimer = null;

		function say(text) {
			if (!note) return;
			clearTimeout(noteTimer);
			note.textContent = text;
			note.hidden = !text;
			if (text) noteTimer = setTimeout(() => say(''), 8000);
		}

		function draw() {
			box.hidden = !entry;
			if (!entry) return;
			const key = entry.camera + ':' + entry.lenses;
			if (key !== drawn) {
				drawn = key;
				box.textContent = '';
				inputs = [];
				for (let n = 0; n < entry.lenses; n++) {
					const input = document.createElement('input');
					input.type = 'radio';
					input.className = 'mj-seg-in';
					input.name = 'mj-lens-pick';
					input.id = 'mj-lens-' + n;
					input.autocomplete = 'off';
					// Its own name: the More sheet gives one without it the
					// row's, and both would be read out as "Lens".
					input.setAttribute('aria-label', name(n, entry.lenses));
					input.addEventListener('change', () => change(n));
					const label = document.createElement('label');
					label.className = 'mj-seg-lbl';
					label.htmlFor = input.id;
					label.textContent = name(n, entry.lenses);
					label.title = 'This camera has more than one lens and films with one at a time. ' +
						'Changing it changes the picture for everyone watching, and the recording.';
					inputs.push(input);
					box.append(input, label);
				}
			}
			inputs.forEach((el, n) => {
				el.checked = n === entry.lens;
				el.disabled = busy;
			});
		}

		function refresh() {
			if (busy) return Promise.resolve();
			const mine = ++seq;
			return Promise.all([
				apiFetch(URL, { credentials: 'same-origin' })
					.then((r) => (r.ok ? r.json() : Promise.reject(r))),
				typeof mjSources === 'function' ? mjSources() : null,
			]).then(([j, sources]) => {
				if (mine !== seq) return;
				asked = Array.isArray(sources);
				const shown = window.MajesticLiveCamera ? window.MajesticLiveCamera() : 0;
				entry = entryFor(shown, j && j.cameras, sources);
				draw();
			}).catch(() => {
				// Nobody answered, which says nothing about the lenses: leave
				// what is on screen, and the next reading puts it right.
			});
		}

		function change(n) {
			if (busy || !entry) return;
			const el = document.activeElement;
			const had = inputs.indexOf(el) >= 0;
			busy = true;
			seq++;
			say('');
			inputs.forEach((i) => { i.disabled = true; });
			apiFetch(URL + '?camera=' + entry.camera + '&lens=' + n,
				{ method: 'POST', credentials: 'same-origin' })
				.then((r) => { if (!r.ok) say(refusal(r.status)); })
				.catch(() => say('The camera did not answer.'))
				.then(() => {
					busy = false;
					// A failed reading leaves the last lens the camera named.
					return refresh();
				})
				.then(() => {
					draw();
					// Disabling a radio drops the focus on it, and a keyboard
					// would be back at the top of the page.
					const on = inputs.find((i) => i.checked);
					if (had && on && document.activeElement === document.body) on.focus();
				});
		}

		window.addEventListener('mj-source-changed', refresh);
		document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
		// Only where there is a lens to follow, or no answer yet: a camera with
		// one lens a sensor, which is nearly all of them, is not asked again.
		setInterval(() => {
			if ((entry || !asked) && !document.hidden) refresh();
		}, POLL_MS);
		refresh();
	}

	if (typeof document !== 'undefined') wire();

	return { entryFor: entryFor, name: name, refusal: refusal };
})();
