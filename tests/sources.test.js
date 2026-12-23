// mj-sources.js — what the camera's /api/v1/sources answer means.
//
// Every page that shows video makes the same three decisions from this payload:
// which sources can be watched, which stream of one of them, and what transport
// its codec implies. They are here rather than in each of preview-page.js,
// mj-preview.js and the Stream URLs panel so there is one copy to be right, and
// they are tested here because a wrong answer shows up as a picture — a black
// rectangle, or the wrong camera — which is what a human glance cannot catch.
'use strict';

const path = require('path');
const { check, group, done } = require('./assert');

const S = require(path.join(__dirname, '..', 'www', 'a', 'mj-sources.js'));

// The shape /api/v1/sources actually answers with — copied from a camera, not
// from what this UI wishes were there.
//
// `subtype` is a NAME on the wire, not an index. Writing these fixtures with
// integers instead is what let a real bug through review and CI both: the
// module compared the name against 0/1/2 and matched nothing, so a camera with
// three healthy streams reported none to watch and the source chooser never
// appeared — and the tests agreed, because they had been written from the same
// wrong model as the code. A fixture that does not match the wire tests only
// that the author was consistent.
//
// `flowing` is absent on an MJPEG stream for the same fidelity reason: there
// are no parameter sets to report, and treating a missing key as false is
// exactly the mistake that would hide every USB webcam.
const SUBTYPE_NAME = ['main', 'sub', 'mjpeg'];

function stream(camera, subtype, codec, extra) {
	return Object.assign({
		id: 3 * camera + subtype,
		subtype: SUBTYPE_NAME[subtype],
		codec: codec,
		configured: true, present: true, rtsp: true,
	}, extra || {});
}

const SENSOR = {
	camera: 0, kind: 'sensor', streams: [
		stream(0, 0, 'h264', { flowing: true, fps: 25, width: 1920, height: 1080 }),
		stream(0, 1, 'h264', { flowing: false, fps: 15, width: 640, height: 360 }),
		stream(0, 2, 'mjpeg', { fps: 5, rtsp: false }),
	],
};

const USB_MJPEG = {
	camera: 1, kind: 'external', streams: [
		stream(1, 2, 'mjpeg', { fps: 30, width: 1280, height: 720, rtsp: false }),
	],
};

const USB_H264 = {
	camera: 1, kind: 'external', streams: [
		stream(1, 0, 'h264', { flowing: true, fps: 30 }),
	],
};

// A payload captured verbatim from a running camera — a gk7205v200 with a USB
// webcam on it — rather than one assembled here. This is the test that would
// have caught the subtype mismatch on the day it was written: everything else
// in this file describes what the module should do WITH a payload, and this one
// pins what a payload actually looks like.
const FROM_A_REAL_CAMERA = {
	"sources": [
		{
			"camera": 0, "kind": "sensor", "streams": [
				{ "id": 0, "subtype": "main", "codec": "h264", "fps": 20,
					"width": 1920, "height": 1080, "flowing": true,
					"configured": true, "present": true, "rtsp": true },
				{ "id": 2, "subtype": "mjpeg", "codec": "mjpeg", "fps": 5,
					"configured": true, "present": true, "rtsp": false }
			]
		},
		{
			"camera": 1, "kind": "external", "streams": [
				{ "id": 5, "subtype": "mjpeg", "codec": "mjpeg", "fps": 30,
					"width": 640, "height": 480, "configured": true,
					"present": true, "rtsp": false }
			]
		}
	]
};

group('a payload from a real camera');
{
	const list = FROM_A_REAL_CAMERA.sources;
	check('the wire spells subtype as a name, not an index',
		typeof list[0].streams[0].subtype === 'string',
		typeof list[0].streams[0].subtype);
	check('both sources are watchable',
		S.watchableSources(list).length === 2,
		String(S.watchableSources(list).length));
	// The one the camera actually caught: this was false, so the Live page
	// built no chooser and the USB camera was unreachable from the UI.
	check('so a chooser is built', S.multi(list) === true);
	check('the sensor offers main and mjpeg',
		S.streams(list[0]).map(x => x.subtype).join(',') === '0,2',
		S.streams(list[0]).map(x => x.subtype).join(','));
	check('the webcam offers its mjpeg stream',
		S.streams(list[1]).map(x => x.id).join(',') === '5');
	check('and the index is derived, whatever the name says',
		S.subtypeOf({ id: 5, subtype: 'mjpeg' }) === 2 &&
		S.subtypeOf({ id: 4, subtype: 'sub' }) === 1 &&
		S.subtypeOf({ id: 3, subtype: 'main' }) === 0);
	// id is the authority: stream_id = 3*camera + subtype is the protocol's own
	// definition, so a subtype name this UI has never heard of still places.
	check('an unknown subtype name still places by id',
		S.subtypeOf({ id: 4, subtype: 'something-new' }) === 1);
	check('resolving with no memory lands on the sensor',
		S.resolve(list, null).source.camera === 0);
	check('and a remembered webcam resolves to its stream',
		S.resolve(list, { camera: 1, subtype: 2 }).stream.id === 5);
}

group('one camera');
{
	check('a lone sensor is not a chooser',
		S.multi([SENSOR]) === false);
	check('all three of its streams are watchable',
		S.streams(SENSOR).length === 3);
	check('display order is main, sub, mjpeg',
		S.streams(SENSOR).map(s => s.subtype).join(',') === '0,1,2');
	check('an empty answer resolves to nothing, not to a guess',
		S.resolve([], null) === null);
	check('a malformed answer is an empty one',
		S.watchableSources(null).length === 0 && S.multi(undefined) === false);
}

group('what can be watched');
{
	// The distinction the endpoint exists to draw: configured says the operator
	// asked for it, present says it came up. A channel that failed to start is
	// worth SHOWING on the settings page and is not worth OFFERING as a picture.
	const failed = { camera: 0, kind: 'sensor', streams: [
		stream(0, 0, 'h264', { present: false }),
		stream(0, 1, 'h264'),
	] };
	check('a configured stream that never came up is not offered',
		S.streams(failed).map(s => s.subtype).join(',') === '1');

	// A camera whose channels are all down is not a source to watch, even
	// though it is a real camera the settings page has business with.
	const dark = { camera: 0, kind: 'sensor', streams: [
		stream(0, 0, 'h264', { present: false }),
	] };
	check('a source with nothing up stays out of the picker',
		S.watchableSources([dark]).length === 0);

	// The one that would break every USB webcam if it were got wrong: an MJPEG
	// stream reports no `flowing` key at all, because it has no keyframes to
	// report. A gate that read that as false would hide the source entirely.
	check('a missing flowing key is not a dead stream',
		S.streams(USB_MJPEG).length === 1);
	check('and neither is flowing:false — the keyframe may be a moment away',
		S.streams(SENSOR).some(s => s.subtype === 1));

	// A codec from a build newer than this UI is left out rather than handed to
	// a player that will fail on it.
	const future = { camera: 0, kind: 'sensor', streams: [stream(0, 0, 'av1')] };
	check('an unknown codec is not offered', S.streams(future).length === 0);
	check('and has no transport family', S.family(stream(0, 0, 'av1')) === null);
}

group('transport family');
{
	check('h264 is a NAL stream', S.family(stream(0, 0, 'h264')) === 'nal');
	check('h265 is a NAL stream', S.family(stream(0, 0, 'h265')) === 'nal');
	check('mjpeg is multipart', S.family(stream(0, 2, 'mjpeg')) === 'multipart');
	check('so is the on-board jpeg channel',
		S.family(stream(0, 2, 'jpeg')) === 'multipart');
	check('nothing at all has no family', S.family(null) === null);
}

group('two sources');
{
	const both = [SENSOR, USB_MJPEG];
	check('a second source makes a chooser worth building', S.multi(both) === true);

	const r = S.resolve(both, { camera: 1, subtype: 2 });
	check('a remembered choice is honoured',
		r.source.camera === 1 && r.stream.id === 5);

	// A preference, not a promise. Someone who last watched the sub stream on
	// the sensor and then selects a webcam that only publishes MJPEG must get
	// the webcam's picture, not a blank panel.
	const fell = S.resolve(both, { camera: 1, subtype: 1 });
	check('an absent subtype falls back within the same source',
		fell.source.camera === 1 && fell.stream.subtype === 2);

	// The webcam has been unplugged since the choice was remembered.
	const gone = S.resolve([SENSOR], { camera: 1, subtype: 2 });
	check('a source that has gone falls back to the first one, not to nothing',
		gone.source.camera === 0);

	check('no remembered choice defaults to the sub stream of the first source',
		S.resolve(both, null).stream.subtype === 1);
}

group('a USB webcam that changes mode');
{
	// The same physical camera moves from stream 5 to stream 3 when its codec
	// setting changes, because the stream id is 3*camera + subtype. What is
	// remembered is the camera, so the choice survives the move — and the
	// transport follows the codec rather than the memory.
	const before = S.resolve([SENSOR, USB_MJPEG], { camera: 1, subtype: 2 });
	const after = S.resolve([SENSOR, USB_H264], { camera: 1, subtype: 2 });
	check('the source survives a codec change', after.source.camera === 1);
	check('the stream id moves with it',
		before.stream.id === 5 && after.stream.id === 3);
	check('and so does the transport family',
		S.family(before.stream) === 'multipart' && S.family(after.stream) === 'nal');
}

group('naming');
{
	const one = S.label(SENSOR, [SENSOR, USB_MJPEG]);
	check('a lone sensor needs no ordinal',
		one.key === 'mj_source_sensor' && one.ordinal === 0);
	check('an external source is named as one',
		S.label(USB_MJPEG, [SENSOR, USB_MJPEG]).key === 'mj_source_usb');

	// Rockchip's dual sensor: two sources, same kind. "Sensor" twice would name
	// neither, which is why the ordinal exists at all.
	const second = { camera: 1, kind: 'sensor', streams: [stream(1, 0, 'h264')] };
	const pair = [SENSOR, second];
	check('two sensors are numbered',
		S.label(SENSOR, pair).ordinal === 1 && S.label(second, pair).ordinal === 2);
}

group('two sensors with no combined picture (Hi3519DV500)');
{
	// Copied from the camera: camera 0 is sensor 0, camera 1 is sensor 0
	// again (its stream is camera 0's id 0, not an encode of its own), and
	// camera 2 is the second sensor on id 6.
	const main = (id) => ({ id: id, subtype: 'main', codec: 'h265', fps: 60,
		width: 1920, height: 1080, flowing: true, configured: true, present: true, rtsp: true });
	const dv500 = [
		{ camera: 0, kind: 'sensor', streams: [main(0)] },
		{ camera: 1, kind: 'sensor', streams: [main(0)] },
		{ camera: 2, kind: 'sensor', streams: [main(6)] },
	];
	const w = S.watchableSources(dv500);
	check('the repeat of camera 0 is not offered',
		w.map(x => x.camera).join(',') === '0,2', w.map(x => x.camera).join(','));
	check('so two sensors are Sensor 1 and Sensor 2',
		S.label(dv500[0], dv500).ordinal === 1 && S.label(dv500[2], dv500).ordinal === 2);
	check('a remembered camera 1 lands on camera 0, the same picture',
		S.resolve(dv500, { camera: 1, subtype: 0 }).source.camera === 0);
	check('the second sensor resolves to its own stream',
		S.resolve(dv500, { camera: 2, subtype: 0 }).stream.id === 6);

	// A board whose camera 0 is a real combined picture: every camera has
	// ids of its own, so nothing is dropped.
	const splice = [
		{ camera: 0, kind: 'sensor', streams: [main(0)] },
		{ camera: 1, kind: 'sensor', streams: [main(3)] },
		{ camera: 2, kind: 'sensor', streams: [main(6)] },
	];
	check('a combined picture keeps all three cameras',
		S.watchableSources(splice).length === 3);
	// Not a repeat when the owner of the ids is not in the list.
	check('ids owned by an absent camera are not a repeat',
		S.watchableSources([dv500[1], dv500[2]]).length === 2);
}

group('remembering a choice');
{
	check('a choice is camera and subtype, not arithmetic over both',
		S.key(USB_MJPEG, USB_MJPEG.streams[0]) === '1:2');
	check('and reads back', JSON.stringify(S.parse('1:2')) === '{"camera":1,"subtype":2}');
	check('junk in storage is no choice at all',
		S.parse('') === null && S.parse('x:y') === null && S.parse(null) === null);
}

group('which RTSP URLs majestic will answer');
{
	// Copied from a camera with the sub stream switched off and jpeg.rtsp at
	// its default: the sub stream is not in the payload at all, and the JPEG
	// track is present but not served over RTSP.
	const onboard = [{ camera: 0, kind: 'sensor', streams: [
		{ id: 0, subtype: 'main', codec: 'h264', fps: 15, flowing: true,
			configured: true, present: true, rtsp: true },
		{ id: 2, subtype: 'mjpeg', codec: 'mjpeg', fps: 5, configured: true,
			present: true, rtsp: false },
	] }];
	check('the main stream is served', S.rtspServes(onboard, 0) === true);
	check('a switched-off sub stream is not', S.rtspServes(onboard, 1) === false);
	check('nor is a JPEG track with jpeg.rtsp off', S.rtspServes(onboard, 2) === false);
	check('no answer is no verdict', S.rtspServes(null, 1) === null);
	// An empty or malformed reply ({} arrives here as []) names no camera, and
	// calling every stream off on it would strike out URLs that work.
	check('a reply that names no camera is no verdict', S.rtspServes([], 0) === null);
	// A build too old to report the flag says nothing about RTSP.
	const noFlag = [{ camera: 0, kind: 'sensor', streams: [
		{ id: 0, subtype: 'main', codec: 'h264', present: true },
	] }];
	check('a stream without the flag is no verdict', S.rtspServes(noFlag, 0) === null);
}

done();
