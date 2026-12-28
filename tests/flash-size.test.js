// How big the flash is, as the Dashboard and the OpenWall upload report it.
//
// It used to be the sum of the partitions, which is the chip only when they
// tile it end to end. mtdparts may define partitions that overlap, and then the
// overlap counts twice: a gk7205v500 showed "29 MB" (#642). Any layout gives a
// plausible-looking number, so nothing on the page says it is wrong.
//
// The shipped p/flash.sh runs here against fake sysfs trees. A transcription
// would be a test of the transcription.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { check, group, done } = require('./assert');

const SH = path.join(__dirname, '..', 'www', 'cgi-bin', 'p', 'flash.sh');
const K = 1024, M = 1024 * 1024;

// parts: [{ type, size, name?, offset?, chip?, inside? }]. null is a directory with no type
// file, 'gap' is a number with no directory at all, and chip: false is an entry
// with no device link; inside: N links mtdN, the partition it was split from.
function tree(parts, cmdline) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flash-'));
	const mtd = path.join(root, 'sys', 'class', 'mtd');
	fs.mkdirSync(mtd, { recursive: true });
	parts.forEach((p, i) => {
		if (p === 'gap') return;
		const d = path.join(mtd, 'mtd' + i);
		fs.mkdirSync(d);
		if (!p) return;
		fs.writeFileSync(path.join(d, 'type'), p.type + '\n');
		fs.writeFileSync(path.join(d, 'size'), p.size + '\n');
		if (p.offset !== undefined) fs.writeFileSync(path.join(d, 'offset'), p.offset + '\n');
		if (p.name) fs.writeFileSync(path.join(d, 'name'), p.name + '\n');
		if (p.chip === false) return;
		if (p.inside !== undefined) return fs.symlinkSync(path.join(mtd, 'mtd' + p.inside), path.join(d, 'device'));
		const chip = path.join(root, 'devices', p.chip || 'hisi_spi_nor.0');
		fs.mkdirSync(chip, { recursive: true });
		fs.symlinkSync(chip, path.join(d, 'device'));
	});
	// The ro twin of mtd0 sits beside it on a real camera, with no type.
	fs.mkdirSync(path.join(mtd, 'mtd0ro'));
	fs.mkdirSync(path.join(root, 'proc'));
	if (cmdline !== undefined) fs.writeFileSync(path.join(root, 'proc', 'cmdline'), cmdline + '\n');
	return root;
}

function bytes(root) {
	return execFileSync('sh', ['-c', '. "$1"; flash_bytes "$2"', 'sh', SH, root], { encoding: 'utf8' }).trim();
}

// Lay out a list of [name, size] end to end, as the kernel would.
function tiled(list, extra) {
	let pos = 0;
	return list.map(([, size]) => {
		const p = Object.assign({ type: 'nor', size, offset: pos }, extra);
		pos += size;
		return p;
	});
}

const strip = (list) => list.map(({ offset, ...p }) => p);

group('offsets in sysfs');
// The lab hi3516av300: 32 MB NOR, ultimate layout.
const av300 = [['boot', 256 * K], ['env', 64 * K], ['kernel', 3072 * K], ['rootfs', 24576 * K], ['rootfs_data', 4800 * K]];
check('a chip tiled end to end is its size', bytes(tree(tiled(av300))) === String(32 * M));

// 16 MB with an upgrade span over kernel and rootfs: the sum is 29 MB.
const sixteen = tiled([['boot', 256 * K], ['env', 64 * K], ['kernel', 2048 * K], ['rootfs', 8192 * K], ['rootfs_data', 5824 * K]]);
sixteen.push({ type: 'nor', size: 13 * M, offset: 320 * K });
check('an overlapping partition is not counted twice', bytes(tree(sixteen)) === String(16 * M));

const whole = tiled([['boot', 256 * K], ['env', 64 * K], ['kernel', 2048 * K], ['rootfs', 13952 * K]]);
whole.push({ type: 'nor', size: 16 * M, offset: 0 });
check('a whole-chip "all" partition is not counted twice', bytes(tree(whole)) === String(16 * M));

const two = tiled([['boot', 256 * K], ['env', 64 * K], ['rest', 7872 * K]])
	.concat(tiled([['ubi', 128 * M]], { type: 'nand', chip: 'nand.0' }));
check('two chips add up', bytes(tree(two)) === String(8 * M + 128 * M));

const ram = tiled(av300);
ram.push({ type: 'ram', size: 64 * M, offset: 0, chip: 'ram.0' });
check('a partition that is not flash is not counted', bytes(tree(ram)) === String(32 * M));

check('no flash at all says nothing, not zero', bytes(tree([])) === '');

// A partitioned master: the whole chip as an entry of its own, with no offset
// file, beside partitions that have one.
const master = [{ type: 'nor', size: 16 * M }].concat(tiled([['boot', 1 * M], ['rest', 15 * M]]));
check('a whole-chip entry without an offset is not counted on top', bytes(tree(master)) === String(16 * M));

const gapped = tiled(av300);
gapped.splice(2, 0, 'gap');
check('a gap in the numbering does not end the scan', bytes(tree(gapped)) === String(32 * M));
check('nor does a missing mtd0', bytes(tree(['gap'].concat(tiled(av300)))) === String(32 * M));
// Eleven 1 MB partitions and a span over all of them as mtd11. Read in glob
// order, mtd11 would be paired with the fourth partition on the command line.
const many = strip(tiled(Array.from({ length: 11 }, (_, i) => ['p' + i, 1 * M])));
many.push({ type: 'nor', size: 11 * M });
check('mtd10 and up are paired with mtdparts in number order',
	bytes(tree(many, 'mtdparts=sfc:' + Array.from({ length: 11 }, (_, i) => '1M(p' + i + ')').join(',') + ',11M@0(all)')) === String(11 * M));

group('no device links');
const unlinked = (list) => list.map((p) => Object.assign({}, p, { chip: false }));
const nor8 = tiled([['boot', 256 * K], ['env', 64 * K], ['rest', 7872 * K]]);
const nand = tiled([['ubi', 128 * M]], { type: 'nand' });
check('two chips are told apart by mtdparts',
	bytes(tree(unlinked(nor8.concat(nand)), 'mtdparts=sfc:256k(boot),64k(env),-(rest);nand:-(ubi)')) === String(136 * M));
check('without mtdparts they are taken as one chip, not summed',
	bytes(tree(unlinked(sixteen))) === String(16 * M));

// An SSC377D: mtdparts agrees for boot and env, then does not. Those two were
// left on a chip of their own, and 16 MB read as 16.3125.
check('mtdparts that agrees only at first changes nothing',
	bytes(tree([['boot', 262144, 0], ['env', 65536, 262144], ['firmware', 16449536, 327680], ['kernel', 1966080, 327680], ['rootfs', 6029312, 2293760], ['rootfs_data', 8454144, 8323072]]
		.map(([name, size, offset]) => ({ type: 'nor', name, size, offset, chip: false })),
	'mtdparts=nor0:256k(boot),64k(env),1920k(kernel),5888k(rootfs),7808k@0x50000(firmware),-(rootfs_data)')) === String(16 * M));

group('split partitions that link their parent (5.10 and later)');
check('are not a second chip',
	bytes(tree([{ size: 0x40000, offset: 0 }, { size: 0x10000, offset: 0x40000 }, { size: 0xfb0000, offset: 0x50000 },
		{ size: 0x200000, offset: 0, inside: 2 }, { size: 0xdb0000, offset: 0x200000, inside: 2 }, { size: 0x800000, offset: 0x5b0000, inside: 4 }]
		.map((p) => Object.assign({ type: 'nor' }, p)))) === String(16 * M));

group('no offsets in sysfs (3.x kernels)');
check('rebuilt from mtdparts, "-" taking the rest',
	bytes(tree(strip(tiled(av300)),
		'mem=64M console=ttyAMA0,115200 mtdparts=hi_sfc:256k(boot),64k(env),3072k(kernel),24576k(rootfs),-(rootfs_data)')) === String(32 * M));
check('an @offset span is not counted twice',
	bytes(tree(strip(sixteen),
		'mtdparts=hi_sfc:256k(boot),64k(env),2048k(kernel),8192k(rootfs),-(rootfs_data),13M@0x50000(upgrade) rootfstype=squashfs')) === String(16 * M));
check('a command line that does not match sysfs is not trusted: the sum',
	bytes(tree(strip(tiled(av300)), 'mtdparts=hi_sfc:256k(boot),64k(env),2048k(kernel),-(rootfs)')) === String(32 * M));
// Layouts read off cameras; nor() is an entry with no offset and no device link.
const nor = ([name, size, offset]) => ({ type: 'nor', name, size, offset, chip: false });
check('split NOR, 8 MB GM8135: mtdparts still has the fixed slots (#835)',
	bytes(tree([['boot', 0x40000], ['env', 0x10000], ['firmware', 0x7b0000], ['kernel', 0x140000], ['rootfs', 0x4a0000], ['rootfs_data', 0x1d0000]].map(nor),
		'mtdparts=nor-flash:256k(boot),64k(env),1280k(kernel),4680k(rootfs),5960k@0x50000(firmware),-(rootfs_data)')) === String(8 * M));
check('split NOR, 16 MB GM8135: mtdparts ends at firmware (#835)',
	bytes(tree([['boot', 0x50000], ['env', 0x10000], ['firmware', 0xfa0000], ['kernel', 0x140000], ['rootfs', 0x4a0000], ['rootfs_data', 0x9c0000]].map(nor),
		'mtdparts=nor-flash:320k(boot),64k(env),-(firmware)')) === String(16 * M));
check('rootfs_data inside rootfs inside firmware',
	bytes(tree([['boot', 0x40000], ['env', 0x10000], ['firmware', 0xfb0000], ['kernel', 0x1f0000], ['rootfs', 0xdc0000], ['rootfs_data', 0x800000]].map(nor),
		'mtdparts=hi_sfc:256k(boot),64k(env),-(firmware)')) === String(16 * M));
check('the fixed slots with a firmware alias and no mtdparts',
	bytes(tree([['boot', 0x40000], ['env', 0x10000], ['kernel', 0x200000], ['rootfs', 0x500000], ['firmware', 0x700000], ['rootfs_data', 0xb0000]].map(nor),
		'console=ttyS0')) === String(8 * M));
check('partitions that only share the names are all counted',
	bytes(tree([['boot', 1 * M], ['firmware', 4 * M], ['kernel', 1 * M], ['rootfs', 2 * M]].map(nor), 'console=ttyS0')) === String(8 * M));
check('firmware that was never split is counted',
	bytes(tree([['boot', 0x40000], ['env', 0x10000], ['firmware', 0x7b0000]].map(nor), 'console=ttyS0')) === String(8 * M));
check('no mtdparts at all: the sum', bytes(tree(strip(sixteen), 'console=ttyS0')) === String(29 * M));

done();
