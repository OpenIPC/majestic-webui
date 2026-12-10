// The list of plates on the Licence plates page, and what it says is missing.
//
// Both fail silently. The camera publishes a plate once per vehicle and takes
// it back two seconds later, so a list that kept only the latest event, or
// dropped reads it should keep, is an empty panel on a camera that is reading
// plates -- a false statement about the camera, with nothing on screen to say
// so. And a warning about object detection that misreads the config either
// nags on a working camera or stays quiet on one that reads nothing.
'use strict';

const path = require('path');
const { check, group, done } = require('./assert');

const P = require(path.join(__dirname, '..', 'www', 'a', 'mj-plates.js'));

const plate = (text, over) => Object.assign({
	src: 'plate', active: true, w: 3840, h: 2160, n: 1, total: 1, text: text,
	r: [[1000, 900, 600, 400, 2, 87, 5]],
}, over || {});

group('a read is kept, newest first, and the clearing event is not a read');
{
	const s = P.store();
	check('a plate is taken', s.offer(plate('A123BC77'), 1000) === true);
	check('the inactive event that takes it back is not a read',
		s.offer({ src: 'plate', active: false, r: [] }, 3000) === false);
	check('and the read stays listed', s.reads().length === 1);
	s.offer(plate('X001XX799'), 4000);
	check('newest first', s.reads()[0].text === 'X001XX799' && s.reads()[1].text === 'A123BC77');
	check('the vehicle is carried', s.reads()[0].vehicle === 5);
	// the box's score is the detector's, not the plate's: the whole plate's
	// figure waits for the camera's account of the read
	check('the box score is not taken for the plate\'s', s.reads()[0].score === null);
}

group('other sources, and malformed plates, are not reads');
{
	const s = P.store();
	check('object events are not plates',
		s.offer({ src: 'object', active: true, r: [[1, 1, 1, 1, 2, 50, 3]] }, 1) === false);
	check('a plate event without text is not a read', s.offer(plate(''), 1) === false);
	check('nor with text that is not a string', s.offer(plate(42), 1) === false);
	check('a plate with no box is still a read', s.offer(plate('A123BC77', { r: [] }), 1) === true);
	// no box says nothing about a vehicle either way
	check('and its vehicle is unknown, not none', s.reads()[0].score === null && s.reads()[0].vehicle === null &&
		P.describe(s.reads()[0], null).source === null);
}

group('the same read arriving twice is one read; the same plate later is another');
{
	const s = P.store();
	s.offer(plate('A123BC77'), 1000);
	check('a repeat within SAME_MS is dropped',
		s.offer(plate('A123BC77'), 1000 + P.SAME_MS - 1) === false);
	check('the same plate after it is a new read',
		s.offer(plate('A123BC77'), 1000 + P.SAME_MS + 1) === true);
}

group('two vehicles that read alike are two reads');
{
	const s = P.store();
	s.offer(plate('A123BC77'), 1000);
	check('the same text on another vehicle is kept',
		s.offer(plate('A123BC77', { r: [[1, 1, 1, 1, 2, 80, 9]] }), 1500) === true);
	check('and both are listed', s.reads().length === 2);
}

group('the list is capped');
{
	const s = P.store(3);
	for (let i = 0; i < 5; i++) s.offer(plate('A00' + i + 'AA77'), i * 10000);
	check('at its cap', s.reads().length === 3);
	check('keeping the newest', s.reads()[0].text === 'A004AA77' && s.reads()[2].text === 'A002AA77');
}

group('each glyph keeps its own confidence, and the weakest one is found');
{
	const s = P.store();
	s.offer(plate('A123BC77', { chars: [99, 98, 100, 61, 97, 99, 100, 100], read: 12 }), 1000);
	const r = s.reads()[0];
	check('one per glyph', r.chars.length === 8 && r.chars[3] === 61);
	check('the read is numbered', r.seq === 12);
	check('the least sure glyph', P.weakest(r) === 61);
	s.offer(plate('Ж1234ЛП', { chars: [90, 91, 92, 93, 94, 95, 96, 97, 98], read: 13 }), 2000);
	check('glyphs, not bytes: a Cyrillic plate gets seven',
		s.reads()[0].chars.length === 7);
	s.offer(plate('X001XX799', { chars: ['x', -5, 300, 88] }), 3000);
	const odd = s.reads()[0].chars;
	check('a value that is not a percentage is unknown, not 0% sure',
		odd[0] === null && odd[1] === null && odd[2] === null && odd[3] === 88);
	check('and the weakest ignores the unknown ones', P.weakest(s.reads()[0]) === 88);
	check('a read with no per-glyph confidence has no weakest', P.weakest({ chars: [] }) === null);
	check('nor one whose every value is unknown', P.weakest({ chars: [null, null] }) === null);
}

group('the camera\'s history and the live socket make one list');
{
	const s = P.store();
	check('history is taken', s.history({ reads: [
		{ seq: 7, t: 5000, text: 'X001XX799', conf: 97, chars: [99, 99, 99, 99, 99, 99, 99, 99, 99], vehicle: 3, images: true },
		{ seq: 6, t: 1000, text: 'A123BC77', conf: 90, chars: [], vehicle: 0, images: false },
	] }) === true);
	check('newest first', s.reads()[0].seq === 7 && s.reads()[1].seq === 6);
	check('pictures as the camera says', s.reads()[0].images === true && s.reads()[1].images === false);
	check('the same read arriving live is not listed twice',
		s.offer(plate('X001XX799', { read: 7 }), 5200) === false);
	check('a new live read goes on top', s.offer(plate('B222BB22', { read: 8 }), 9000) === true &&
		s.reads()[0].seq === 8);
	check('a live read does not know about pictures', s.reads()[0].images === null);
}

group('a read seen live first takes the camera\'s account of it from history');
{
	const s = P.store();
	s.offer(plate('X001XX799', { read: 9, chars: [] }), 7000);
	check('it is listed', s.reads().length === 1 && s.reads()[0].images === null);
	s.history({ reads: [{ seq: 9, t: 6500, text: 'X001XX799', conf: 97,
		chars: [99, 99, 99, 99, 99, 99, 99, 99, 99], vehicle: 3, images: true }] });
	const r = s.reads()[0];
	check('still once', s.reads().length === 1);
	check('with the camera\'s time, score, glyphs and pictures',
		r.at === 6500 && r.score === 97 && r.chars.length === 9 && r.images === true);
}

group('reads the camera numbered differently are two reads, however alike');
{
	const s = P.store();
	s.offer(plate('A123BC77', { read: 20 }), 1000);
	check('a second numbered read of the same plate and vehicle is kept',
		s.offer(plate('A123BC77', { read: 21 }), 1500) === true && s.reads().length === 2);
}

group('a read whose time is not known says so, and goes last');
{
	const s = P.store();
	s.history({ reads: [
		{ seq: 2, text: 'A123BC77', conf: 90, chars: [], vehicle: 0, images: false },
		{ seq: 1, t: 1000, text: 'X001XX799', conf: 90, chars: [], vehicle: 0, images: false },
	] });
	check('no time is not the epoch', s.reads()[1].at === null && s.reads()[0].seq === 1);
	check('a document that is not one is ignored', s.history({}) === false && s.history(null) === false);
}

group('a read from a camera that says which reads agreed and why it has no pictures');
{
	const st = P.store();
	st.history({ reads: [
		{ seq: 5, t: 1795900000000, text: 'T618HE00', conf: 33, chars: [96, 93, 88, 54, 91, 90, 97, 98], vehicle: 650,
			images: false, pictures: 'off', agreed: 2, agreedReads: [{ t: 1795899999000, conf: 35 }, { t: 1795900000000, conf: 33 }] },
		{ seq: 4, t: 1795899990000, text: 'A512KM00', conf: 97, chars: [99, 99, 99, 99, 99, 99, 99, 99], vehicle: 0,
			images: true, pictures: 'kept', agreed: 1, agreedReads: [{ t: 1795899990000, conf: 97 }] },
		{ seq: 3, t: 1795899980000, text: 'B730OP00', conf: 98, chars: [99, 99, 99, 99, 99, 99, 99, 99], vehicle: 3,
			images: false, pictures: 'aged' },
		{ seq: 2, t: 1795899970000, text: 'E204XA00', conf: 98, chars: [99, 99, 99, 99, 99, 99, 99, 99], vehicle: 3,
			images: false, pictures: 'something new' },
	] });
	const [doubt, sure, aged, odd] = st.reads();
	check('the reads that agreed are kept', doubt.agreed.length === 2 && doubt.agreed[0].conf === 35);
	const d = P.describe(doubt, true);
	check('a weak glyph makes it one to check', d.doubtful);
	check('the whole plate is the camera\'s score', d.whole === 33);
	check('two reads agreed', d.agreed === '2 reads agreed');
	check('the least sure glyph is named by place', d.weakest === '4th character \u201c8\u201d, 54%');
	check('it came from a vehicle', !d.fallback && d.source.indexOf('Vehicle #650') === 0);
	check('no pictures because they were off', d.noPictures === 'No pictures: they were off when this plate was read');
	const s2 = P.describe(sure, true);
	check('a sure read is not one to check', !s2.doubtful && s2.weakest === null);
	check('one read sure on its own says so', s2.agreed === 'one read, 90% or surer');
	check('no vehicle: read where something moved', s2.fallback && s2.source.indexOf('No vehicle detected') === 0);
	check('a read with pictures has no reason', s2.noPictures === null);
	check('pushed out by newer reads', P.describe(aged, true).noPictures === 'No pictures: kept for the last 12 reads only');
	check('a reason it does not know is not shown as one', odd.pictures === null &&
		P.describe(odd, true).noPictures === 'No pictures of this read');
	check('a camera without the fields leaves them unknown', aged.agreed === null && P.describe(aged, true).agreed === null);
	check('the camera says whether it keeps pictures; this one did not', st.keeping() === null);
}
{
	// live first, then the camera's account fills in what the socket lacks
	const st = P.store();
	st.offer({ src: 'plate', active: true, text: 'K881MT00', chars: [99, 99, 99, 99, 99, 99, 99, 99], read: 9, r: [[1, 2, 3, 4, 2, 97, 0]] }, 1795900000000);
	const live = st.reads()[0];
	check('a live read does not know its agreeing reads or its pictures yet', live.agreed === null && live.images === null &&
		live.told === false);
	check('the history then fills them in', st.history({ reads: [{ seq: 9, t: 1795900000000, text: 'K881MT00', conf: 97,
		chars: [99, 99, 99, 99, 99, 99, 99, 99], vehicle: 0, images: true, pictures: 'kept', agreedReads: [{ t: 1795900000000, conf: 97 }] }] }));
	check('and the row has them', st.reads()[0].images === true && st.reads()[0].agreed.length === 1 &&
		st.reads()[0].told === true);
}

group('what the camera did not say is not said for it');
{
	const st = P.store();
	st.history({ keepingPictures: false, reads: [
		// an older camera: no images, no vehicle
		{ seq: 7, t: 1795900000000, text: 'A123BC77', conf: 97, chars: [99, 99, 99, 99, 99, 99, 99, 99] },
		// one read, not sure enough on its own to say "90% or surer"
		{ seq: 6, t: 1795899990000, text: 'B222BB22', conf: 60, chars: [99, 99, 99, 60, 99, 99, 99, 99], vehicle: 4,
			images: false, pictures: 'off', agreed: 1, agreedReads: [{ t: 1795899990000, conf: 60 }] },
		// twelve agreed, eight listed: the first seven and the deciding one
		{ seq: 5, t: 1795899980000, text: 'C333CC33', conf: 30, chars: [90, 90, 90, 70, 90, 90, 90, 90], vehicle: 0,
			images: true, pictures: 'kept', agreed: 12,
			agreedReads: [1, 2, 3, 4, 5, 6, 7, 12].map(i => ({ t: 1795899970000 + i * 100, conf: 30 })) },
	] });
	const [old, one, many] = st.reads();
	check('the camera says it does not keep pictures now', st.keeping() === false);
	check('an older camera\'s read: pictures unknown, so no reason claimed', old.images === null && P.describe(old, false).noPictures === null);
	check('and its vehicle unknown, so no source claimed', old.vehicle === null && P.describe(old, false).source === null);
	check('nor counted as a read with no vehicle', !P.describe(old, false).fallback);
	check('one read below the floor is not called sure', P.describe(one, false).agreed === 'one read');
	check('the true count, not the listed one', P.describe(many, true).agreed === '12 reads agreed' && many.agreed.length === 8);
	check('a fallback read is one with vehicle 0', P.describe(many, true).fallback);
}

group('a vehicle reported without a confirmed plate');
{
	const st = P.store();
	st.history({ vehicles: { minutes: 60, read: 18, unconfirmed: 2, blownOut: 3, tooSmall: 1, noPlate: 1, unreadable: 0 }, reads: [
		{ seq: 9, t: 1795900000000, text: 'X404XX150', conf: 7, chars: [90, 90, 90, 90, 90, 90, 90, 40, 90], vehicle: 701,
			images: false, pictures: 'off', agreed: 1, agreedReads: [{ t: 1795900000000, conf: 7 }],
			unconfirmed: true, why: 'unsure', looks: 9, plateHeight: 22 },
		{ seq: 8, t: 1795899990000, text: 'A123BC77', conf: 12, chars: [60, 60, 60, 60, 60, 60, 60, 60], vehicle: 3,
			images: false, pictures: 'off', unconfirmed: true, why: 'small', looks: 6, plateHeight: 11 },
		{ seq: 7, t: 1795899980000, text: 'K777KK99', conf: 96, chars: [99, 99, 99, 99, 99, 99, 99, 99], vehicle: 4,
			images: false, pictures: 'off', agreed: 2, looks: 2, plateHeight: 40 },
	] });
	const [unsure, small, sure] = st.reads();
	const du = P.describe(unsure, true);
	check('an unconfirmed read is not one to "check", it is unconfirmed', !du.doubtful && /No read of it was sure enough/.test(du.unconfirmed));
	check('its looks are told', du.looks === 'read in 9 looks');
	check('its plate size is known and not small', du.plateHeight === 22 && !du.small);
	const ds = P.describe(small, true);
	check('one too small says so, with its size and what to do', /too small to read surely \(11 px tall\): zoom in/.test(ds.unconfirmed) && ds.small);
	const dk = P.describe(sure, true);
	check('a confirmed read is neither', dk.unconfirmed === null && !dk.small && dk.looks === 'read in 2 looks');
	check('a live unconfirmed event is unconfirmed too',
		(() => { const s2 = P.store(); s2.offer({ src: 'plate', active: true, text: 'A1', read: 1, unconfirmed: true, r: [[1, 2, 3, 4, 2, 5, 6]] }, 1); return s2.reads()[0].unconfirmed; })());
	const kst = P.store();
	kst.history({ reads: [
		{ seq: 3, t: 1795900100000, text: 'X404XX150', conf: 40, chars: [95, 95, 95, 95, 61, 95, 95, 95, 95], vehicle: 9,
			images: false, pictures: 'off', agreed: 1, how: 'known', looks: 1, plateHeight: 15 },
		{ seq: 2, t: 1795900090000, text: 'X401XX150', conf: 92, chars: [99, 99, 99, 99, 99, 99, 99, 99, 99], vehicle: 8,
			images: false, pictures: 'off', agreed: 1, how: 'consensus', looks: 5, plateHeight: 20 },
		{ seq: 1, t: 1795900080000, text: 'X402XX150', conf: 96, chars: [99, 99, 99, 99, 99, 99, 99, 99, 99], vehicle: 7,
			images: false, pictures: 'off', agreed: 2, how: 'bogus', looks: 2, plateHeight: 30 },
	] });
	const [kn, co, bo] = kst.reads();
	const dkn = P.describe(kn, true);
	check('a known plate says it was seen before', dkn.known && !dkn.combined && dkn.agreed === 'a plate seen before');
	const dco = P.describe(co, true);
	check('reads combined say so', dco.combined && !dco.known && dco.agreed === 'reads combined');
	const dbo = P.describe(bo, true);
	check('a how not known is no how', bo.how === null && !dbo.known && !dbo.combined && dbo.agreed === '2 reads agreed');
	check('an unconfirmed read has no how', du.known === false && unsure.how === null);
	const h = P.describeHealth(st.vehicles());
	check('the hour in a line', h.line === 'Last hour: 25 vehicles · 18 read · 2 unconfirmed · 3 plates blown out · 1 too small · 1 with no plate seen');
	check('with what to do for blown out and too small plates', h.tips.length === 2 && /IR lamp/.test(h.tips[0]) && /Zoom in/.test(h.tips[1]));
	check('nothing to say without vehicles', P.describeHealth({ read: 0, unconfirmed: 0, blownOut: 0, tooSmall: 0, noPlate: 0, unreadable: 0 }) === null);
	// a camera that gives some counts and not others: no total claimed
	const partial = P.store();
	partial.history({ vehicles: { read: 4, blownOut: 2 }, reads: [] });
	const hp = P.describeHealth(partial.vehicles());
	check('an absent count is unknown, not none', partial.vehicles().noPlate === null);
	check('and no total is claimed from the counts it gave', hp.line === 'Last hour: 4 read \u00b7 2 plates blown out');
	check('nor from a camera that does not say', P.describeHealth(null) === null && P.store().vehicles() === null);
	// a camera from before: no unconfirmed, no looks, no size
	const old = P.store();
	old.history({ reads: [{ seq: 1, t: 1, text: 'A123BC77', conf: 90, chars: [99, 99, 99, 99, 99, 99, 99, 99] }] });
	const d0 = P.describe(old.reads()[0], null);
	check('an older camera\'s read claims none of it', d0.unconfirmed === null && d0.looks === null && d0.plateHeight === null);
}

group('what plate reading is missing');
{
	check('nothing, with detection on and vehicles asked for', P.missing({
		lpr: { enabled: true }, objectDetect: { enabled: true, vehicles: true } }) === null);
	check('nothing to say while plate reading is off', P.missing({
		lpr: { enabled: false }, objectDetect: { enabled: false } }) === null);
	check('settings the camera did not send are not called off',
		P.missing({ lpr: { enabled: true } }) === null &&
		P.missing({ lpr: { enabled: true }, objectDetect: { enabled: true } }) === null);
	const off = P.missing({ lpr: { enabled: true }, objectDetect: { enabled: false } });
	check('detection off is said', off && off[0] === 'object detection is off');
	const noVeh = P.missing({ lpr: { enabled: true }, objectDetect: { enabled: true, vehicles: false } });
	check('vehicles not asked for is said',
		noVeh && noVeh[0] === 'object detection does not report vehicles');
	check('a config with no sections at all does not throw', P.missing({}) === null);
}

group("a plate's country is the camera's, and only a country's code is one");
{
	const s = P.store();
	s.offer(plate('12ABC3', { region: { code: 'nl', conf: 94 } }), 1000);
	check("the socket's country is kept", s.reads()[0].region && s.reads()[0].region.code === 'nl' &&
		s.reads()[0].region.conf === 94);
	const d = P.describe(s.reads()[0], null);
	check("described by its code and the country's name", d.country.code === 'NL' &&
		d.country.name === 'Netherlands' && d.country.conf === 94);
	s.history({ reads: [{ seq: 3, t: 2000, text: 'A123BC77', conf: 97, region: { code: 'ru', conf: 99 } }] });
	check("so is the history's", s.reads()[0].region.code === 'ru');
	const none = P.store();
	none.offer(plate('A123BC77'), 1000);
	check('a camera that says no country has none, not a guess', none.reads()[0].region === null &&
		P.describe(none.reads()[0], null).country === null);
	const bad = P.store();
	bad.offer(plate('A123BC77', { region: { code: 'NL<script>', conf: 90 } }), 1000);
	check('what is not a code is no country', bad.reads()[0].region === null);
	bad.offer(plate('A123BC78', { region: { code: 'xx', conf: 90 } }), 2000);
	check('a code no country has is no country', bad.reads()[0].region === null);
	bad.offer(plate('A123BC79', { region: { code: 'zz', conf: 90 } }), 3000);
	check('nor is the unknown region', bad.reads()[0].region === null);
	bad.offer(plate('X001XX799', { region: { code: 'ru', conf: 140 } }), 9000);
	check('a share that is not one is unknown, not 100%', bad.reads()[0].region.conf === null);
	const sub = P.store();
	sub.offer(plate('A123BC77', { region: { code: 'ru-mow', conf: 80 } }), 1000);
	const ds = P.describe(sub.reads()[0], null);
	check('a region of a country is the country, and the region', ds.country.code === 'RU-MOW' &&
		ds.country.name === 'Russia (MOW)');
}

done();
