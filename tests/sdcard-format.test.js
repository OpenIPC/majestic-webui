// Which filesystem the Format dialog offers first, and when it warns about
// FAT32.
//
// A card that loses power while mounted is checked at the next boot only when
// the check fits in memory, and fsck.fat needs about 8 bytes per cluster: 37 MB
// for a 128 GiB card, more than a 48 MB camera can spare. A wrong default here
// fails silently and late -- the card formats, mounts and records perfectly,
// and only after the first power cut does it go unrepaired, turn read-only and
// stop recording, which nobody connects to a dropdown chosen weeks earlier.
'use strict';

const { check, group, done } = require('./assert');
const H = require('../www/a/sdcard-health.js');

const G = 1073741824;
const NT98566 = 40824;   // MemTotal of a mem=48M NT98566, the camera in the report
const BIG = 384 * 1024;  // a camera with RAM to spare

group('the estimate follows mkfs.fat\'s cluster table');
// 128 GiB at 32 KiB clusters: 4 M clusters, 32 MB of FAT, plus the margin.
check('128 GiB: ~36 MB', H.fatCheckKb(128 * G) === 32768 + 4096, String(H.fatCheckKb(128 * G)));
// 32 GiB is 16 KiB clusters, so as many clusters as an 8 GiB card at 4 KiB.
check('32 GiB and 8 GiB need the same', H.fatCheckKb(32 * G) === H.fatCheckKb(8 * G));
check('16 GiB: 8 KiB clusters', H.fatCheckKb(16 * G) === 16 * G / 8192 / 128 + 4096);
check('no size, no figure', H.fatCheckKb(undefined) === 0 && H.fatCheckKb(0) === 0 && H.fatCheckKb(NaN) === 0);

group('a card the camera could not check after a power cut');
let a = H.formatAdvice({ mkfs: ['vfat', 'exfat'], sizeBytes: 128 * G, memTotalKb: NT98566 });
check('exFAT is offered first', a.first === 'exfat', a.first);
check('FAT32 is flagged', a.fatTooBig === true);
check('the figures behind the warning are there', a.needKb === 36864 && a.memTotalKb === NT98566);
a = H.formatAdvice({ mkfs: ['vfat'], sizeBytes: 128 * G, memTotalKb: NT98566 });
check('no exFAT on the image: FAT32 is still the default', a.first === 'vfat', a.first);
check('...and still flagged, so the dialog can say why', a.fatTooBig === true && a.exfat === false);

group('nothing to warn about');
a = H.formatAdvice({ mkfs: ['vfat', 'exfat'], sizeBytes: 128 * G, memTotalKb: BIG });
check('enough RAM: the list order stands', a.first === 'vfat' && a.fatTooBig === false);
a = H.formatAdvice({ mkfs: ['vfat', 'exfat'], sizeBytes: 2 * G, memTotalKb: NT98566 });
check('a 2 GiB card fits in a 48 MB camera', a.first === 'vfat' && a.fatTooBig === false, String(a.needKb));
// No MemTotal is no evidence, and no evidence is no warning.
a = H.formatAdvice({ mkfs: ['vfat', 'exfat'], sizeBytes: 128 * G, memTotalKb: null });
check('MemTotal unknown: no claim made', a.fatTooBig === false && a.first === 'vfat');
a = H.formatAdvice({ mkfs: ['vfat', 'exfat'], memTotalKb: NT98566 });
check('size unknown: no claim made', a.fatTooBig === false);
a = H.formatAdvice({ mkfs: ['exfat'], sizeBytes: 128 * G, memTotalKb: NT98566 });
check('no FAT32 on offer: nothing to flag', a.fatTooBig === false && a.first === 'exfat');
a = H.formatAdvice({});
check('an empty state still answers', a.first === 'vfat' && a.fatTooBig === false);

group('the camera\'s list is authoritative');
// An explicit empty list is the camera saying it can format nothing it could
// then mount -- not a missing field to paper over with FAT32.
a = H.formatAdvice({ mkfs: [], sizeBytes: 128 * G, memTotalKb: NT98566 });
check('empty list: nothing offered', a.first === '' && a.none === true);
check('empty list: no FAT32 warning either', a.fatTooBig === false);
check('no list at all: FAT32, as before', H.formatChoices({}).join() === 'vfat');
check('the list is copied, not shared', (() => { const s = { mkfs: ['exfat'] }; H.formatChoices(s).push('x'); return s.mkfs.length === 1; })());

group('mkfs sees the partition, 1 MiB smaller than the card');
// A card a hair over 8 GiB is in the 8 KiB tier; its partition, 1 MiB less,
// is in the 4 KiB tier with twice the clusters. The larger figure counts.
const justOver8 = 8 * G + 512 * 1024;
a = H.formatAdvice({ mkfs: ['vfat', 'exfat'], sizeBytes: justOver8, memTotalKb: NT98566 });
check('the partition\'s tier is the one estimated', a.needKb === H.fatCheckKb(justOver8 - 1048576), String(a.needKb));
check('...and it is the larger one', a.needKb > H.fatCheckKb(justOver8));

done();
