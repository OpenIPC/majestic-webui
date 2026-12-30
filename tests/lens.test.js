// preview-lens.js — on which picture the lens control belongs.
//
// Wrong either way is silent: a control over the fixed sensor's picture changes
// a lens nobody watching can see, and a missing one is a lens the owner is never
// told they have (OpenIPC/majestic#496). Reaching both needs a board with a
// two-lens head.
'use strict';

const path = require('path');
const { check, group, done } = require('./assert');

global.window = { MajesticSources: require(path.join(__dirname, '..', 'www', 'a', 'mj-sources.js')) };
require(path.join(__dirname, '..', 'www', 'a', 'preview-lens.js'));
const L = global.window.MajesticLens;

// As an IPG-X6-WEQ2 answers: a fixed lens, a head with two, and camera 0.
const main = (id) => ({ id: id, subtype: 'main', codec: 'h265', configured: true, present: true, rtsp: true });
const sensor = (camera, id) => ({ camera: camera, kind: 'sensor', streams: [main(id)] });
const COMBINED = [sensor(0, 0), sensor(1, 3), sensor(2, 6)];
// The combined picture off: camera 1 carries camera 0's own stream.
const APART = [sensor(0, 0), sensor(1, 0), sensor(2, 6)];
const USB = { camera: 3, kind: 'external', streams: [main(9)] };
const HEAD = [{ camera: 2, lens: 0, lenses: 2 }];

const at = (shown, cameras, sources) => {
	const e = L.entryFor(shown, cameras, sources);
	return e ? e.camera : null;
};

group('the picture on screen');
{
	check('the head itself', at(2, HEAD, COMBINED) === 2);
	check('the head, sources unknown', at(2, HEAD, null) === 2);
	check('the fixed lens has none', at(1, HEAD, COMBINED) === null);
	check('a combined picture contains the head', at(0, HEAD, COMBINED) === 2);
	check('a USB camera beside them changes nothing', at(0, HEAD, COMBINED.concat(USB)) === 2);
	check('the USB camera has none', at(3, HEAD, COMBINED.concat(USB)) === null);
}

group('camera 0 with the combined picture off is the fixed lens');
{
	check('no control', at(0, HEAD, APART) === null);
	check('the head keeps its own', at(2, HEAD, APART) === 2);
	check('nor with a USB camera', at(0, HEAD, APART.concat(USB)) === null);
}

group('no evidence, no control');
{
	check('sources nobody answered for', at(0, HEAD, null) === null);
	check('no camera with two lenses', at(0, [], COMBINED) === null);
	check('one lens is nothing to choose', at(2, [{ camera: 2, lens: 0, lenses: 1 }], COMBINED) === null);
	check('an answer without the list', at(2, undefined, COMBINED) === null);
}

group('names');
{
	check('two are the wide and the tele', L.name(0, 2) === 'Wide' && L.name(1, 2) === 'Tele');
	check('more are only counted', L.name(0, 3) === 'Lens 1' && L.name(2, 3) === 'Lens 3');
}

done();
