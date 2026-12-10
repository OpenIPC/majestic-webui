// The plates the camera reads: the panel on the Licence plates settings page.
//
// The camera publishes a plate ONCE per vehicle, as a `plate` event on
// /ws/analytics -- {"src":"plate","active":true,"text":"A123BC77",
// "chars":[99,98,...],"read":12,"r":[[x,y,w,h,cls,score,id]]} -- and two
// seconds later an inactive one that takes it back. It also keeps the last
// reads itself, at GET /api/v1/plates, so the list starts with what was read
// before the page was opened and the socket adds to it; each live read is
// then asked of the camera again, for what only it knows about the read.
//
// Each row answers what people asked of it:
// - where the read came from: a vehicle object detection found ("vehicle
//   #650"), or the fallback's look where something moved and no vehicle was
//   seen;
// - how sure: every glyph's own confidence under it, and the WHOLE plate's --
//   the chance every glyph is right at once, always below the least sure
//   one -- with the reads that agreed on it, which is why a doubtful plate is
//   reported at all;
// - its pictures (lpr.debug), or why it has none: off when it was read
//   (they cannot be taken afterwards), pushed out by 12 newer reads, removed
//   when pictures were turned off.
//
// A plate model that tells countries apart says each plate's country with it
// -- "region":{"code":"nl","conf":94}, ISO 3166 "cc" or "cc-sub" (OpenIPC/
// majestic#408) -- on the socket and in /api/v1/plates alike. A camera whose
// model does not tell them apart leaves the key out, and the row says
// nothing of a country rather than guess one.
//
// Every string here comes off the camera. It reaches the DOM through
// textContent and attributes set one by one, never as HTML.
(function () {
	'use strict';

	const MAX = 32;
	// The same plate, on the same vehicle, again this soon is the same read
	// reaching a page that reconnected, not a second car.
	const SAME_MS = 5000;
	// A glyph read less surely than this is drawn as doubtful.
	const FLOOR = 90;
	// Reads the camera keeps pictures for.
	const EVIDENCE = 12;
	// A plate shorter than this (main-stream pixels) is too small to read
	// surely; the camera judges plateHeight by the same size.
	const SMALL_PX = 16;

	// --- the store: no DOM, so the tests can reach it ---------------------

	function glyphs(text) { return Array.from(text); }

	// A plate's country as the camera says it, and how sure (0..100, null
	// where it does not say). Null for no country, and for anything that is
	// not a country's code: it is drawn as is, so only a code passes.
	const REGION = /^[a-z]{2}(-[a-z0-9]{1,3})?$/;
	// Whether two letters are a country's: the browser names it (an
	// unassigned code, XX, has no name, and ZZ is "Unknown Region"). A
	// browser without the names lets the code stand.
	function assigned(cc) {
		try {
			const n = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' }).of(cc);
			return !!n && cc !== 'ZZ';
		} catch (e) {
			return true;
		}
	}
	function region(v) {
		if (!v || typeof v !== 'object' || typeof v.code !== 'string' || !REGION.test(v.code) ||
			!assigned(v.code.slice(0, 2).toUpperCase())) return null;
		return { code: v.code, conf: typeof v.conf === 'number' && v.conf >= 0 && v.conf <= 100 ? v.conf : null };
	}

	// A code as a person reads it: "NL", and the country's English name where
	// the browser knows it ("cc-sub" as "Country (SUB)"); null for the name
	// where it does not, so the code alone stands.
	function countryOf(code) {
		const cc = code.slice(0, 2).toUpperCase();
		const sub = code.length > 2 ? code.slice(3).toUpperCase() : null;
		let name = null;
		try {
			name = new Intl.DisplayNames(['en'], { type: 'region' }).of(cc);
		} catch (e) {
			name = null;
		}
		if (!name || name === cc) name = null;
		return { code: cc + (sub ? '-' + sub : ''), name: name && sub ? name + ' (' + sub + ')' : name };
	}

	function pct(v) { return typeof v === 'number' && v >= 0 && v <= 100 ? Math.round(v) : null; }

	function store(max) {
		const cap = max || MAX;
		const list = [];

		// A value that is not a percentage is unknown, not "0% sure": the
		// camera did not say, and saying it was unsure would be a claim.
		function chars(a, n) {
			if (!Array.isArray(a)) return [];
			return a.slice(0, n).map(pct);
		}

		// Newest first; a read whose time is unknown goes last.
		function order() {
			list.sort((a, b) => (b.at === null ? -Infinity : b.at) - (a.at === null ? -Infinity : a.at));
			if (list.length > cap) list.length = cap;
		}

		function put(read, authoritative) {
			// A read the camera numbered is the same read however it arrived;
			// what the camera keeps about it (its time, its score, whether it
			// has pictures, the reads that agreed) is the better account of
			// it than the socket's.
			const same = read.seq ? list.find(r => r.seq === read.seq) : null;
			if (same) {
				if (!authoritative) return false;
				Object.assign(same, read);
				order();
				return true;
			}
			// Two reads the camera numbered differently are two reads. An
			// unnumbered one alike to another this soon is the same read
			// reaching a page that reconnected.
			for (const r of list) {
				if (read.seq && r.seq) continue;
				if (read.at === null || r.at === null || Math.abs(read.at - r.at) >= SAME_MS) continue;
				if (r.text === read.text && r.vehicle === read.vehicle) return false;
			}
			list.push(read);
			order();
			return true;
		}

		const HOWS = ['votes', 'consensus', 'known'];
		const REASONS = ['kept', 'off', 'aged', 'dropped', 'failed'];
		let keeping = null;
		let vehicles = null;
		const num = (v) => typeof v === 'number' && v >= 0 ? v : null;

		return {
			// An event as /ws/analytics sends it. True when it added a read.
			offer: function (ev, now) {
				if (!ev || ev.src !== 'plate' || !ev.active) return false;
				if (typeof ev.text !== 'string' || !ev.text) return false;
				const text = ev.text.slice(0, 24);
				const b = Array.isArray(ev.r) && Array.isArray(ev.r[0]) ? ev.r[0] : [];
				return put({
					seq: typeof ev.read === 'number' ? ev.read : 0,
					text: text,
					chars: chars(ev.chars, glyphs(text).length),
					// The box's score is not the plate's: the whole plate's
					// figure waits for the camera's account of the read.
					score: null,
					// a box without an id is a read with no vehicle; no box
					// at all says nothing either way
					vehicle: b.length ? (typeof b[6] === 'number' ? b[6] : 0) : null,
					images: null, // not said on the socket: try, and hide on 404
					pictures: null,
					agreed: null,
					agreedCount: null,
					unconfirmed: ev.unconfirmed === true,
					why: null,
					how: null,
					region: region(ev.region),
					looks: null,
					plateHeight: null,
					told: false, // the camera's own account of it not in yet
					at: now,
				}, false);
			},
			// GET /api/v1/plates. True when it added or changed any.
			history: function (doc) {
				if (!doc || !Array.isArray(doc.reads)) return false;
				keeping = typeof doc.keepingPictures === 'boolean' ? doc.keepingPictures : null;
				// How vehicles ended over the last hour: what the scene's
				// health strip says. A camera from before says nothing.
				const v = doc.vehicles;
				// A count it does not give is unknown, not none.
				vehicles = v && typeof v === 'object' && typeof v.read === 'number' ? {
					read: num(v.read), unconfirmed: num(v.unconfirmed),
					blownOut: num(v.blownOut), tooSmall: num(v.tooSmall),
					noPlate: num(v.noPlate), unreadable: num(v.unreadable),
				} : null;
				let any = false;
				for (const r of doc.reads) {
					if (!r || typeof r.text !== 'string' || !r.text) continue;
					const text = r.text.slice(0, 24);
					// A camera from before these fields says nothing of them:
					// null, and the row says only what it knows.
					const agreed = Array.isArray(r.agreedReads)
						? r.agreedReads.filter(a => a && typeof a.t === 'number').map(a => ({ at: a.t, conf: pct(a.conf) }))
						: null;
					// How many agreed, which the list can be shorter than: it
					// holds the first and the deciding ones.
					const count = typeof r.agreed === 'number' && r.agreed > 0 ? r.agreed
						: agreed && agreed.length ? agreed.length : null;
					any = put({
						seq: typeof r.seq === 'number' ? r.seq : 0,
						text: text,
						chars: chars(r.chars, glyphs(text).length),
						score: pct(r.conf),
						vehicle: typeof r.vehicle === 'number' ? r.vehicle : null,
						images: typeof r.images === 'boolean' ? r.images : null,
						pictures: REASONS.indexOf(r.pictures) >= 0 ? r.pictures : null,
						agreed: agreed && agreed.length ? agreed : null,
						agreedCount: count,
						unconfirmed: r.unconfirmed === true,
						why: r.unconfirmed === true && (r.why === 'small' || r.why === 'unsure') ? r.why : null,
						// what confirmed it: agreeing reads, the vehicle's
						// reads combined, or a plate this camera knew
						how: r.unconfirmed !== true && HOWS.indexOf(r.how) >= 0 ? r.how : null,
						region: region(r.region),
						looks: num(r.looks),
						plateHeight: num(r.plateHeight),
						told: true,
						at: typeof r.t === 'number' && r.t > 0 ? r.t : null,
					}, true) || any;
				}
				return any;
			},
			reads: function () { return list.slice(); },
			// Whether the camera keeps pictures of new reads: what the last
			// history said, null where it does not say (a build that cannot
			// make them, or one from before it said).
			keeping: function () { return keeping; },
			// The last hour's vehicles by how they ended, or null.
			vehicles: function () { return vehicles; },
		};
	}

	// The least sure glyph, or null without per-glyph confidence. A glyph
	// the camera gave no value for is not counted either way.
	function weakest(read) {
		const known = (read.chars || []).filter(v => v !== null);
		return known.length ? Math.min.apply(null, known) : null;
	}

	const ORD = ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th', '9th', '10th', '11th', '12th'];

	// What a row says about a read, as words: no DOM, so the tests can ask.
	// `picturesOn`: whether lpr.debug is on now (null where this camera
	// cannot keep pictures).
	function describe(read, picturesOn) {
		const low = weakest(read);
		const doubtful = low !== null && low < FLOOR;
		let weakText = null;
		if (doubtful) {
			const i = read.chars.indexOf(low);
			const g = glyphs(read.text)[i];
			weakText = (ORD[i] || (i + 1) + 'th') + ' character “' + g + '”, ' + low + '%';
		}
		let agreedText = null;
		const count = read.agreedCount || (read.agreed ? read.agreed.length : 0);
		if (read.how === 'known') agreedText = 'a plate seen before';
		else if (read.how === 'consensus') agreedText = 'reads combined';
		else if (count > 1) agreedText = count + ' reads agreed';
		else if (count === 1) {
			// "sure enough on its own" only when the camera said how sure
			const c = read.agreed && read.agreed[0] ? read.agreed[0].conf : null;
			agreedText = c !== null && c >= FLOOR ? 'one read, ' + FLOOR + '% or surer' : 'one read';
		}
		const source = typeof read.vehicle !== 'number' ? null
			: read.vehicle
				? 'Vehicle #' + read.vehicle + ' \u00b7 found by object detection'
				: 'No vehicle detected \u00b7 read where something moved';
		let noPictures = null;
		// Only when the camera said there are none: an unknown is not a no.
		if (read.images === false) {
			noPictures = {
				off: 'No pictures: they were off when this plate was read',
				aged: 'No pictures: kept for the last ' + EVIDENCE + ' reads only',
				dropped: 'No pictures: removed when pictures were turned off',
				failed: 'No pictures: the camera could not make them',
			}[read.pictures] || 'No pictures of this read';
		}
		// Reported without a confirmed plate: its best read, and why that
		// was not surer.
		let unconfirmed = null;
		if (read.unconfirmed) {
			unconfirmed = read.why === 'small'
				? 'The plate was too small to read surely' + (read.plateHeight ? ' (' + read.plateHeight + ' px tall)' : '') +
					': zoom in, or move the camera closer'
				: 'No read of it was sure enough to confirm';
		}
		const small = typeof read.plateHeight === 'number' && read.plateHeight > 0 && read.plateHeight < SMALL_PX;
		return {
			doubtful: doubtful && !read.unconfirmed,
			unconfirmed: unconfirmed,
			known: read.how === 'known',
			combined: read.how === 'consensus',
			looks: typeof read.looks === 'number' && read.looks > 0
				? (read.looks === 1 ? 'read in one look' : 'read in ' + read.looks + ' looks') : null,
			plateHeight: typeof read.plateHeight === 'number' && read.plateHeight > 0 ? read.plateHeight : null,
			small: small,
			whole: typeof read.score === 'number' ? read.score : null,
			agreed: agreedText,
			weakest: weakText,
			source: source,
			fallback: read.vehicle === 0,
			noPictures: noPictures,
			// {code, name, conf}, or null where the camera said no country
			country: read.region ? Object.assign(countryOf(read.region.code), { conf: read.region.conf }) : null,
		};
	}

	// The last hour's vehicles in a line, and a tip for each kind that went
	// unread: no DOM, so the tests can ask. Null with none, or nothing said.
	function describeHealth(v) {
		if (!v) return null;
		const counts = [v.read, v.unconfirmed, v.blownOut, v.tooSmall, v.noPlate, v.unreadable];
		const known = counts.filter(c => typeof c === 'number');
		const some = known.reduce((a, c) => a + c, 0);
		if (!some) return null;
		// The whole hour's total only when the camera gave every count.
		const parts = known.length === counts.length ? [some + (some === 1 ? ' vehicle' : ' vehicles')] : [];
		if (typeof v.read === 'number') parts.push(v.read + ' read');
		if (v.unconfirmed) parts.push(v.unconfirmed + ' unconfirmed');
		if (v.blownOut) parts.push(v.blownOut + ' plate' + (v.blownOut === 1 ? '' : 's') + ' blown out');
		if (v.tooSmall) parts.push(v.tooSmall + ' too small');
		if (v.noPlate) parts.push(v.noPlate + ' with no plate seen');
		if (v.unreadable) parts.push(v.unreadable + ' unreadable');
		const tips = [];
		if (v.blownOut) tips.push('Blown out: the plate is overexposed, mostly at night under IR. Lower the IR lamp\'s power or the exposure.');
		if (v.tooSmall) tips.push('Too small: plates under ' + SMALL_PX + ' px tall cannot be read surely. Zoom in, or move the camera closer to where vehicles pass.');
		return { line: 'Last hour: ' + parts.join(' \u00b7 '), tips: tips };
	}

	// The list's filters: each is a test of a read and how its button reads.
	const FILTERS = [
		{ id: 'all', label: 'All', test: () => true },
		{ id: 'doubt', label: 'Check these', test: (r) => describe(r, null).doubtful },
		{ id: 'unconfirmed', label: 'Unconfirmed', test: (r) => r.unconfirmed === true },
		{ id: 'fallback', label: 'No vehicle detected', test: (r) => r.vehicle === 0 },
		{ id: 'nopics', label: 'No pictures', test: (r) => r.images === false },
	];

	// What the page tells someone about the settings plates depend on: they
	// are read off the vehicles object detection reports, so with detection
	// off, or vehicles not asked for, plate reading has nothing to read but
	// what the motion fallback finds. Null when nothing is missing -- and
	// only what the camera's config SAYS is missing: a key it did not send is
	// not reported as off.
	function missing(config) {
		const od = (config && config.objectDetect) || {};
		const lpr = (config && config.lpr) || {};
		if (lpr.enabled !== true) return null;
		const out = [];
		if (od.enabled === false) out.push('object detection is off');
		else if (od.vehicles === false) out.push('object detection does not report vehicles');
		return out.length ? out : null;
	}

	// --- the mount: the DOM half -----------------------------------------

	function timeOpts() {
		return typeof window === 'object' && window.mjTimeOpts ? window.mjTimeOpts() : {};
	}

	function clock(t) {
		if (t === null) return 'time unknown';
		const d = new Date(t);
		const today = new Date().toDateString() === d.toDateString();
		return today
			? d.toLocaleTimeString([], Object.assign({ hour: '2-digit', minute: '2-digit', second: '2-digit' }, timeOpts()))
			: d.toLocaleString([], Object.assign({ month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }, timeOpts()));
	}

	function ago(t, now) {
		if (t === null) return '';
		const s = Math.max(0, Math.round((now - t) / 1000));
		if (s < 60) return 'just now';
		const m = Math.round(s / 60);
		if (m < 60) return m + ' min ago';
		const h = Math.round(m / 60);
		return h < 48 ? h + ' h ago' : '';
	}

	function node(tag, cls, text) {
		const n = document.createElement(tag);
		if (cls) n.className = cls;
		if (text !== undefined) n.textContent = text;
		return n;
	}

	const SVG = 'http://www.w3.org/2000/svg';
	// A small stroke icon, decor only.
	function icon(paths) {
		const s = document.createElementNS(SVG, 'svg');
		s.setAttribute('viewBox', '0 0 24 24');
		s.setAttribute('width', '16');
		s.setAttribute('height', '16');
		s.setAttribute('fill', 'none');
		s.setAttribute('stroke', 'currentColor');
		s.setAttribute('stroke-width', '2');
		s.setAttribute('stroke-linecap', 'round');
		s.setAttribute('stroke-linejoin', 'round');
		s.setAttribute('aria-hidden', 'true');
		s.setAttribute('class', 'mj-plates-ico');
		for (const d of paths) {
			const p = document.createElementNS(SVG, 'path');
			p.setAttribute('d', d);
			s.appendChild(p);
		}
		return s;
	}
	const ICON = {
		car: ['M5 16v-5l2-5h10l2 5v5', 'M3 16h18v3H3z'],
		motion: ['M3 12h4l2-5 4 10 2-5h6'],
		warn: ['M12 4l9 16H3z', 'M12 10v4', 'M12 17h.01'],
		nopic: ['M3 8a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', 'M4 4l16 16'],
		info: ['M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18', 'M12 8h.01', 'M11 12h1v5h1'],
	};

	// One column per glyph, its bar under it, so a doubtful position is
	// under the glyph it is about; with `numbers`, its percentage too.
	function plateGlyphs(read, numbers) {
		const wrap = node('span', 'mj-plates-text' + (numbers ? ' mj-plates-text-lg' : ''));
		wrap.setAttribute('role', 'img');
		wrap.setAttribute('aria-label', 'Plate ' + read.text);
		glyphs(read.text).forEach((g, i) => {
			const col = node('span', 'mj-plates-glyph');
			const c = read.chars[i];
			const ch = node('span', 'mj-plates-g', g);
			if (c !== undefined && c !== null && c < FLOOR) ch.classList.add('mj-plates-low');
			col.appendChild(ch);
			if (c !== undefined) {
				const bar = node('span', 'mj-plates-bar');
				if (c === null) {
					bar.classList.add('mj-plates-unknown');
					col.title = g + ': confidence not given';
				} else {
					if (c < FLOOR) bar.classList.add('mj-plates-low');
					col.title = g + ': ' + c + '% sure';
				}
				col.appendChild(bar);
				if (numbers) {
					const n = node('span', 'mj-plates-pct', c === null ? '–' : c + '%');
					if (c !== null && c < FLOOR) n.classList.add('mj-plates-low');
					col.appendChild(n);
				}
			}
			wrap.appendChild(col);
		});
		return wrap;
	}

	function picture(read, what, onGone) {
		const a = node('a', 'mj-plates-pic mj-plates-' + what);
		a.href = '/api/v1/plates/' + read.seq + '/' + what + '.jpg';
		a.target = '_blank';
		a.rel = 'noopener';
		a.setAttribute('aria-label', what === 'plate' ? 'The plate as read, full size' : 'The vehicle, the plate outlined, full size');
		const img = node('img');
		img.loading = 'lazy';
		img.alt = what === 'plate' ? 'The plate as read' : 'The vehicle, the plate outlined';
		img.src = a.href;
		img.addEventListener('error', () => { a.remove(); if (onGone) onGone(); });
		a.appendChild(img);
		return a;
	}

	function noPictures(text) {
		const box = node('span', 'mj-plates-nopics');
		box.appendChild(icon(ICON.nopic));
		box.appendChild(node('span', null, text));
		return box;
	}

	// The read opened: each glyph's percentage, what the whole plate's is,
	// the reads that agreed and where it came from.
	function details(read, d) {
		const box = node('div', 'mj-plates-details');
		box.appendChild(plateGlyphs(read, true));
		const cols = node('div', 'mj-plates-detail-cols');

		const why = node('div');
		why.appendChild(node('h4', null, 'Why it was reported'));
		const count = read.agreedCount || (read.agreed ? read.agreed.length : 0);
		if (d.known) {
			why.appendChild(node('p', null, 'Its reads were not sure of every character, but they fit a plate this camera ' +
				'has confirmed before, differing only in characters they were unsure of, so it was taken as that plate.'));
		} else if (d.combined) {
			why.appendChild(node('p', null, 'No two reads gave the same text, but put together character by character ' +
				'over ' + (read.looks ? read.looks + ' looks' : 'its looks') + ' they were sure of this plate.'));
		} else if (d.unconfirmed) {
			why.appendChild(node('p', null, d.unconfirmed + '. This is its best read of ' +
				(read.looks ? read.looks + ' looks' : 'its looks') +
				', reported so the vehicle is not missed' +
				(read.images === true ? ', and marked so it is checked against its pictures.' : '.')));
		} else if (read.agreed && count > 1) {
			why.appendChild(node('p', null, count + ' separate reads of it gave the same text, so the plate counts as confirmed' +
				(d.doubtful ? ' \u2014 even though none was sure of every character.' : '.')));
			if (count > read.agreed.length) {
				why.appendChild(node('p', 'mj-plates-hint', 'The first ' + (read.agreed.length - 1) +
					' and the one that decided are shown.'));
			}
			const ol = node('ol', 'mj-plates-agreed');
			for (const a of read.agreed) {
				const li = node('li');
				li.appendChild(node('span', null, clock(a.at)));
				const c = node('span', null, a.conf === null ? '–' : a.conf + '%');
				if (a.conf !== null && a.conf < FLOOR) c.classList.add('mj-plates-lowtext');
				li.appendChild(c);
				ol.appendChild(li);
			}
			why.appendChild(ol);
		} else if (read.agreed && read.agreed[0].conf !== null && read.agreed[0].conf >= FLOOR) {
			why.appendChild(node('p', null, 'One read was ' + FLOOR + '% sure or more of a plate in a known format, which is enough on its own.'));
		} else if (read.agreed) {
			why.appendChild(node('p', null, 'One read confirmed it.'));
		} else if (read.told === false) {
			why.appendChild(node('p', null, 'Asking the camera about this read\u2026'));
		} else {
			why.appendChild(node('p', null, 'This camera does not say which reads agreed on it.'));
		}
		if (d.doubtful) {
			why.appendChild(node('p', 'mj-plates-hint',
				'For fewer doubtful plates, ask for more agreeing reads: “Agreeing reads to report a plate” below.'));
		}
		cols.appendChild(why);

		const sure = node('div');
		sure.appendChild(node('h4', null, 'How sure'));
		sure.appendChild(node('p', null, 'Each character’s own confidence is under it. The whole plate’s is the chance that all of them are right at once, so one weak character pulls it down.'));
		// Worked out only when every character's figure is known and the
		// product is the camera's own (to rounding): otherwise it would
		// explain a number it does not give.
		const all = read.chars.length && read.chars.every(c => c !== null);
		if (all && d.whole !== null) {
			const product = read.chars.reduce((p, c) => p * c / 100, 1);
			if (Math.abs(product * 100 - d.whole) <= 2) {
				sure.appendChild(node('p', 'mj-plates-formula',
					read.chars.map(c => (c / 100).toFixed(2)).join(' \u00d7 ') + ' \u2248 ' + product.toFixed(2) + ' = ' + d.whole + '%'));
			}
		}
		if (d.weakest) sure.appendChild(node('p', 'mj-plates-lowtext', 'Least sure: ' + d.weakest + '.'));
		cols.appendChild(sure);

		const from = node('div');
		from.appendChild(node('h4', null, 'Where it came from'));
		const src = node('p', 'mj-plates-src');
		if (d.source) {
			src.appendChild(icon(d.fallback ? ICON.motion : ICON.car));
			src.appendChild(node('span', null, d.fallback
				? 'No vehicle was detected here: the camera looked for a plate where something moved. At night, a car that shows mostly as headlights is often read this way.'
				: 'Vehicle #' + read.vehicle + ', found by object detection and followed while it moved.'));
		} else {
			src.appendChild(node('span', null, 'This camera does not say.'));
		}
		from.appendChild(src);
		if (d.country) {
			const c = d.country;
			from.appendChild(node('p', null, 'Country: ' + (c.name ? c.name + ' (' + c.code + ')' : c.code) +
				(c.conf !== null ? ', ' + c.conf + '% sure' : '') + '. The plate model\'s guess from how the plate ' +
				'looks' + (d.source && !d.fallback ? ', over the vehicle\'s reads,' : '') +
				' weighed by whether the number fits that country\'s plate formats.'));
		}
		if (d.plateHeight) {
			from.appendChild(node('p', d.small ? 'mj-plates-lowtext' : 'mj-plates-hint',
				'The plate was ' + d.plateHeight + ' px tall in the picture' +
				(d.small ? ': too small to read well. Zoom in, or move the camera closer.' : '.')));
		}
		if (d.noPictures) from.appendChild(noPictures(d.noPictures));
		cols.appendChild(from);

		box.appendChild(cols);
		return box;
	}

	function mount(box, opts) {
		opts = opts || {};
		if (!box) return null;
		const st = store();
		let filter = 'all';
		const open = new Set();

		const bar = node('div', 'mj-plates-bar-row');
		const filters = node('div', 'mj-plates-filters');
		filters.setAttribute('role', 'group');
		filters.setAttribute('aria-label', 'Show');
		bar.appendChild(filters);
		const notice = node('div', 'mj-plates-notice');
		// How the last hour's vehicles ended, and what to change for those
		// that were not read.
		const health = node('div', 'mj-plates-health');
		const empty = node('p', 'mj-plates-empty');
		// What the list can and cannot say: until the camera has answered
		// for its earlier reads an empty list means nothing, and if it does
		// not answer, the list holds only what arrived since.
		const lost = node('p', 'mj-plates-empty',
			'The camera\'s earlier reads could not be loaded; this list holds only the ones made since the page was opened.');
		lost.hidden = true;
		const list = node('ol', 'mj-plates-list');
		const legend = node('div', 'mj-plates-legend');
		[['', 'character read clearly, ' + FLOOR + '% or surer'], ['mj-plates-low', 'character in doubt'],
			['mj-plates-unknown', 'no confidence given']].forEach(([cls, text]) => {
			const s = node('span');
			s.appendChild(node('span', 'mj-plates-bar ' + cls));
			s.appendChild(node('span', null, text));
			legend.appendChild(s);
		});
		const legendNote = node('span', 'mj-plates-legend-note');
		legend.appendChild(legendNote);
		box.appendChild(bar);
		box.appendChild(health);
		box.appendChild(notice);
		box.appendChild(empty);
		box.appendChild(lost);
		box.appendChild(list);
		box.appendChild(legend);
		let history = 'loading'; // then 'ok' or 'failed'

		function picturesOn() { return st.keeping(); }

		function paintNotice(on) {
			while (notice.firstChild) notice.removeChild(notice.firstChild);
			notice.hidden = on === null;
			if (on === null) return;
			notice.className = 'mj-plates-notice ' + (on ? 'mj-plates-notice-on' : 'mj-plates-notice-off');
			notice.appendChild(icon(on ? ICON.info : ICON.nopic));
			notice.appendChild(node('span', null, on
				? 'Pictures are on: the camera keeps the vehicle and the plate it read for the last ' + EVIDENCE +
					' reads. Reads made while pictures were off have none — they cannot be taken afterwards.'
				: 'Pictures are off, so reads have no evidence to check them against. Turn on keeping pictures of the reads in the settings below to keep the vehicle and the plate for each of the next ' +
					EVIDENCE + ' reads.'));
		}

		function paintFilters(reads) {
			while (filters.firstChild) filters.removeChild(filters.firstChild);
			for (const f of FILTERS) {
				const n = reads.filter(f.test).length;
				if (f.id !== 'all' && !n && filter !== f.id) continue;
				const b = node('button', 'mj-plates-filter');
				b.type = 'button';
				b.setAttribute('aria-pressed', filter === f.id ? 'true' : 'false');
				b.appendChild(document.createTextNode(f.label + ' '));
				b.appendChild(node('span', 'mj-plates-count', String(n)));
				b.addEventListener('click', () => { filter = f.id; paint(); });
				filters.appendChild(b);
			}
			bar.hidden = reads.length === 0;
		}

		function row(r, on, now) {
			const d = describe(r, on);
			const li = node('li');
			if (d.doubtful) li.classList.add('mj-plates-doubt');
			if (d.unconfirmed) li.classList.add('mj-plates-unconfirmed');
			const main = node('div', 'mj-plates-row');

			const when = node('span', 'mj-plates-when');
			when.appendChild(node('span', 'mj-plates-time', clock(r.at)));
			when.appendChild(node('span', 'mj-plates-ago', ago(r.at, now)));
			main.appendChild(when);
			// a column of its own, so the words beside it line up row to row
			const cell = node('span', 'mj-plates-cell');
			cell.appendChild(plateGlyphs(r, false));
			main.appendChild(cell);

			const meta = node('div', 'mj-plates-info');
			const l1 = node('div', 'mj-plates-line');
			if (d.doubtful) {
				const badge = node('span', 'mj-plates-badge');
				badge.appendChild(icon(ICON.warn));
				badge.appendChild(node('span', null, 'Check this read'));
				l1.appendChild(badge);
			}
			if (d.known) {
				const badge = node('span', 'mj-plates-badge mj-plates-badge-known');
				badge.appendChild(icon(ICON.car));
				badge.appendChild(node('span', null, 'Seen before'));
				l1.appendChild(badge);
			}
			if (d.unconfirmed) {
				const badge = node('span', 'mj-plates-badge mj-plates-badge-grey');
				badge.appendChild(icon(ICON.warn));
				badge.appendChild(node('span', null, 'Unconfirmed'));
				l1.appendChild(badge);
			}
			if (d.whole !== null) {
				l1.appendChild(node('span', 'mj-plates-whole' + (d.doubtful || d.unconfirmed ? ' mj-plates-lowtext' : ''),
					(d.unconfirmed ? 'Best read ' : 'Whole plate ') + d.whole + '%'));
			}
			if (d.country) {
				const c = d.country;
				const chip = node('span', 'mj-plates-country', c.code);
				chip.title = (c.name || c.code) + (c.conf !== null ? ', ' + c.conf + '% sure' : '');
				l1.appendChild(chip);
				if (c.name) l1.appendChild(node('span', 'mj-plates-muted', c.name));
			}
			if (d.agreed && !d.unconfirmed) l1.appendChild(node('span', 'mj-plates-muted', d.agreed));
			if (d.looks) l1.appendChild(node('span', 'mj-plates-muted', d.looks));
			meta.appendChild(l1);
			if (d.unconfirmed) meta.appendChild(node('div', 'mj-plates-lowtext', d.unconfirmed));
			if (d.weakest) meta.appendChild(node('div', 'mj-plates-lowtext', 'Least sure: ' + d.weakest));
			if (d.source) {
				const src = node('div', 'mj-plates-src');
				src.appendChild(icon(d.fallback ? ICON.motion : ICON.car));
				src.appendChild(node('span', null, d.source));
				meta.appendChild(src);
			}
			main.appendChild(meta);

			const pics = node('div', 'mj-plates-pics');
			// A read the camera says has pictures, or a live one while it
			// keeps them: both are asked for, and the reason stands in on a
			// 404. Otherwise the reason, in the pictures' place.
			if (r.seq && (r.images === true || (r.images === null && on === true))) {
				let gone = 0;
				const fallback = () => { if (++gone === 2) pics.appendChild(noPictures(d.noPictures || 'No pictures of this read')); };
				pics.appendChild(picture(r, 'plate', fallback));
				pics.appendChild(picture(r, 'vehicle', fallback));
			} else if (d.noPictures && on !== null) {
				pics.appendChild(noPictures(d.noPictures));
			}
			main.appendChild(pics);

			const key = r.seq || r.text + '@' + r.at;
			const more = node('button', 'mj-plates-more', open.has(key) ? 'Hide details' : 'Details');
			more.type = 'button';
			more.setAttribute('aria-expanded', open.has(key) ? 'true' : 'false');
			more.addEventListener('click', () => {
				if (open.has(key)) open.delete(key);
				else open.add(key);
				paint();
			});
			meta.appendChild(more);
			li.appendChild(main);
			if (open.has(key)) li.appendChild(details(r, d));
			return li;
		}

		function paintHealth() {
			while (health.firstChild) health.removeChild(health.firstChild);
			const h = describeHealth(st.vehicles());
			health.hidden = !h;
			if (!h) return;
			health.appendChild(node('div', 'mj-plates-health-line', h.line));
			for (const tip of h.tips) health.appendChild(node('div', 'mj-plates-health-tip', tip));
		}

		function paint() {
			const reads = st.reads();
			const on = picturesOn();
			const now = Date.now();
			paintHealth();
			paintNotice(reads.length ? on : null);
			paintFilters(reads);
			const shown = reads.filter((FILTERS.find(f => f.id === filter) || FILTERS[0]).test);
			empty.hidden = shown.length > 0;
			empty.textContent = reads.length
				? 'No reads match this filter.'
				: history === 'loading'
					? 'Loading the camera\'s last reads…'
					: history === 'ok'
						? 'No plates read yet. The camera keeps its last ' + MAX + ' reads; new ones appear here as they are made.'
						: 'No plates read since this page was opened.';
			lost.hidden = history !== 'failed' || reads.length === 0;
			legend.hidden = reads.length === 0;
			// How a plate comes to be reported, as far as this camera says:
			// one that reports how its vehicles ended reports its guesses too.
			legendNote.textContent = 'Whole plate is the chance that every character is right at once, so it is always below the least sure character. ' +
				(st.vehicles()
					? 'A plate is reported once reads of it that are sure enough agree; a vehicle that never gets them is reported as Unconfirmed, with its best read.'
					: 'A plate is reported once separate reads of it agree.');
			// Redrawn on every read: kept where the person had scrolled to.
			const top = list.scrollTop;
			while (list.firstChild) list.removeChild(list.firstChild);
			for (const r of shown) list.appendChild(row(r, on, now));
			list.scrollTop = top;
		}

		// One request at a time, so an older answer never lands on a newer
		// one; a refresh asked for meanwhile runs when it is done.
		let inflight = false, queued = false;
		function load() {
			if (inflight) { queued = true; return; }
			inflight = true;
			fetch('/api/v1/plates', { credentials: 'same-origin' })
				.then(r => r.ok ? r.json() : Promise.reject(new Error(String(r.status))))
				.then(doc => {
					if (closed) return;
					if (doc && Array.isArray(doc.reads)) history = 'ok';
					else if (history === 'loading') history = 'failed';
					st.history(doc);
					paint();
				})
				.catch(() => {
					if (closed) return;
					if (history === 'loading') history = 'failed';
					paint();
				})
				.then(() => {
					inflight = false;
					if (queued && !closed) { queued = false; load(); }
				});
		}

		// A live read is asked of the camera again a moment later: the
		// socket does not carry its agreeing reads or its pictures. A
		// history that failed once is asked again all the same.
		let again = null;
		function soon() {
			if (again) return;
			again = setTimeout(() => { again = null; if (!closed) load(); }, 800);
		}

		let ws = null, closed = false, retry = 1000;
		function connect() {
			if (closed) return;
			const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
			try {
				ws = new WebSocket(proto + '//' + location.host + '/ws/analytics');
			} catch (e) {
				return;
			}
			ws.onmessage = function (m) {
				let ev = null;
				try { ev = JSON.parse(m.data); } catch (e) { return; }
				if (st.offer(ev, Date.now())) { paint(); soon(); }
			};
			ws.onopen = function () { retry = 1000; };
			ws.onclose = function () {
				ws = null;
				if (closed) return;
				// Backing off, as the overlay does: a camera whose subscriber
				// slots are full will refuse the next session too.
				setTimeout(connect, retry);
				retry = Math.min(retry * 2, 30000);
			};
		}

		// The last hour moves on whether or not a plate is read: asked again
		// once a minute (load() keeps it to one request at a time).
		const hourly = setInterval(() => { if (!closed) load(); }, 60000);

		load();
		connect();
		paint();

		return {
			repaint: paint,
			// after a save: whether pictures are kept may have changed
			refresh: load,
			destroy: function () {
				closed = true;
				if (again) clearTimeout(again);
				clearInterval(hourly);
				if (ws) { try { ws.close(); } catch (e) {} }
			},
		};
	}

	const api = { store: store, missing: missing, weakest: weakest, describe: describe,
		describeHealth: describeHealth, mount: mount,
		MAX: MAX, SAME_MS: SAME_MS, FLOOR: FLOOR, EVIDENCE: EVIDENCE };
	if (typeof module === 'object' && module.exports) module.exports = api;
	if (typeof window === 'object') window.MajesticPlates = api;
})();
