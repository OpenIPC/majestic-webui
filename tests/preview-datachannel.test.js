// The data-channel feed: the header it unwraps, the parts it joins, and the
// session it runs on stubs — a camera that declines, one that is busy, one
// that never opens, one that opens and sends nothing, and one that works and
// loses frames. Every outcome is judged by what reaches the consumer and
// what is remembered, because those are the two things a page acts on.
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { check, group, done } = require('./assert');

const A = (f) => path.join(__dirname, '..', 'www', 'a', f);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function header(kind, flags, part, parts, seq, queueMs, payload) {
	const u8 = new Uint8Array(16 + payload.length);
	u8[0] = 0xA5; u8[1] = 1; u8[2] = kind; u8[3] = flags;
	u8[4] = part >> 8; u8[5] = part & 255; u8[6] = parts >> 8; u8[7] = parts & 255;
	u8[8] = seq >>> 24; u8[9] = (seq >>> 16) & 255; u8[10] = (seq >>> 8) & 255; u8[11] = seq & 255;
	u8[12] = queueMs >> 8; u8[13] = queueMs & 255;
	u8.set(payload, 16);
	return u8.buffer;
}
const bytes = (s) => new TextEncoder().encode(s);

function load(o) {
	o = o || {};
	const env = { sockets: [], pcs: [], store: {}, now: 1000000 };
	function WebSocket(url) {
		this.url = url; this.readyState = 1; this.sent = [];
		env.sockets.push(this);
		setTimeout(() => { if (this.onopen) this.onopen(); }, 0);
	}
	WebSocket.prototype.send = function (d) { this.sent.push(JSON.parse(d)); };
	WebSocket.prototype.close = function () { this.readyState = 3; };
	function Channel() { this.readyState = 'connecting'; this.sent = []; }
	Channel.prototype.send = function (d) { this.sent.push(d); };
	Channel.prototype.close = function () { this.readyState = 'closed'; };
	function RTCPeerConnection(cfg) {
		this.cfg = cfg; this.remote = null; this.iceConnectionState = 'new'; this.closed = false;
		env.pcs.push(this);
	}
	RTCPeerConnection.prototype.createDataChannel = function (label, opts) {
		this.dc = new Channel(); this.dcOpts = opts; return this.dc;
	};
	RTCPeerConnection.prototype.createOffer = function () { return Promise.resolve({ sdp: 'v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n' }); };
	RTCPeerConnection.prototype.setLocalDescription = function (d) { this.localDescription = d; return Promise.resolve(); };
	RTCPeerConnection.prototype.setRemoteDescription = function (d) { this.remote = d; return Promise.resolve(); };
	RTCPeerConnection.prototype.addIceCandidate = function () { return Promise.resolve(); };
	RTCPeerConnection.prototype.getStats = function () { return Promise.resolve({ forEach() {} }); };
	RTCPeerConnection.prototype.close = function () { this.closed = true; };
	const localStorage = {
		getItem: (k) => (k in env.store ? env.store[k] : null),
		setItem: (k, v) => { env.store[k] = String(v); },
		removeItem: (k) => { delete env.store[k]; },
	};
	const win = { RTCPeerConnection: RTCPeerConnection, MJ_FEED: o.feed };
	const timers = { pending: [] };
	const ctx = {
		window: win, RTCPeerConnection: RTCPeerConnection, WebSocket: WebSocket,
		localStorage: localStorage, location: { protocol: 'http:', host: 'camera' },
		TextDecoder: TextDecoder, TextEncoder: TextEncoder, Uint8Array: Uint8Array, DataView: DataView,
		ArrayBuffer: ArrayBuffer, Date: { now: () => env.now },
		setTimeout: (fn, ms) => { const t = { fn, at: env.now + ms, id: timers.pending.length + 1 }; timers.pending.push(t); return t.id; },
		clearTimeout: (id) => { timers.pending = timers.pending.filter((t) => t.id !== id); },
		setInterval: () => 0, clearInterval: () => {},
		console: console, JSON: JSON, Promise: Promise, RegExp: RegExp, Object: Object, Array: Array, String: String, parseInt: parseInt, isFinite: isFinite,
	};
	ctx.globalThis = ctx;
	vm.createContext(ctx);
	for (const f of ['preview-signal.js', 'preview-transport.js', 'preview-datachannel.js']) vm.runInContext(fs.readFileSync(A(f), 'utf8'), ctx);
	env.DC = win.MajesticDataChannel;
	env.T = win.MajesticTransport;
	// Advance the fake clock and fire what became due.
	env.tick = async (ms) => {
		env.now += ms;
		const due = timers.pending.filter((t) => t.at <= env.now);
		timers.pending = timers.pending.filter((t) => t.at > env.now);
		due.forEach((t) => t.fn());
		await sleep(2);
	};
	env.sock = () => env.sockets[env.sockets.length - 1];
	env.pc = () => env.pcs[env.pcs.length - 1];
	env.reply = (m) => env.sock().onmessage({ data: JSON.stringify(m) });
	return env;
}

const ANSWER_OK = 'v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=sctp-port:5000\r\n';
const ANSWER_DECLINED = 'v=0\r\nm=application 0 UDP/DTLS/SCTP webrtc-datachannel\r\n';

(async () => {
	group('the header');
	{
		const env = load();
		const m = env.DC.unwrap(header(3, 0x09, 0, 1, 42, 7, bytes('moof')));
		check('kind, flags, parts, seq, queue delay read big-endian', m && m.kind === 3 && m.flags === 9 && m.part === 0 && m.parts === 1 && m.seq === 42 && m.queueMs === 7);
		check('payload follows the 16-byte header', m && new TextDecoder().decode(m.payload) === 'moof');
		check('a short message is not ours', env.DC.unwrap(new Uint8Array([1, 2, 3]).buffer) === null);
		const bad = header(3, 0, 0, 1, 1, 0, bytes('x')); new Uint8Array(bad)[0] = 0x55;
		check('another magic is not ours', env.DC.unwrap(bad) === null);
	}

	group('parts');
	{
		const env = load();
		const r = env.DC.reassembler();
		check('a single part is complete at once', r.push(env.DC.unwrap(header(3, 0, 0, 1, 1, 0, bytes('one')))) !== null);
		check('the second part of two, alone, waits', r.push(env.DC.unwrap(header(3, 0, 1, 2, 2, 0, bytes('B')))) === null);
		const whole = r.push(env.DC.unwrap(header(3, 0, 0, 2, 2, 0, bytes('A'))));
		check('parts join in index order whatever order they arrived', whole && new TextDecoder().decode(whole) === 'AB');
		// The camera sends in order, so a message that completes after a
		// partial — split or not — is proof the partial's missing parts
		// will never come; it goes then, not when the next split message
		// happens to complete, or a lost part per keyframe would pile up.
		r.push(env.DC.unwrap(header(3, 0, 0, 2, 5, 0, bytes('x'))));
		check('a partial left by a lost part waits', r.stats().pending === 1);
		r.push(env.DC.unwrap(header(3, 0, 0, 1, 6, 0, bytes('y'))));
		check('a later single-part message evicts the stale partial', r.stats().pending === 0 && r.stats().partsDropped === 1);
		r.push(env.DC.unwrap(header(3, 0, 0, 2, 7, 0, bytes('x'))));
		r.push(env.DC.unwrap(header(3, 0, 0, 2, 8, 0, bytes('p'))));
		r.push(env.DC.unwrap(header(3, 0, 1, 2, 8, 0, bytes('q'))));
		check('and so does a later split message completing', r.stats().pending === 0 && r.stats().partsDropped === 2);
		check('more parts than a message can have are refused', r.push(env.DC.unwrap(header(3, 0, 0, 100, 9, 0, bytes('z')))) === null && r.stats().partsDropped === 3);
	}

	group('eligibility');
	{
		let env = load();
		check('eligible with WebRTC, the signalling module and no memory', env.DC.eligible() === true);
		env.T.remember(env.DC.FEED_KEY);
		check('a fresh demotion makes the WebSocket first', env.DC.eligible() === false);
		env.now += 7 * 60 * 60 * 1000;
		check('an expired demotion is cleared and the channel tried again', env.DC.eligible() === true && env.store['mj-feed-auto'] === undefined);
		env.store['mj-feed-auto'] = String(env.now + 60 * 60 * 1000);
		check('a demotion from the future is a clock that moved: cleared', env.DC.eligible() === true && env.store['mj-feed-auto'] === undefined);
		env = load({ feed: 'websocket' });
		check('MJ_FEED=websocket forces the socket', env.DC.eligible() === false);
		env = load({ feed: 'datachannel' });
		env.T.remember(env.DC.FEED_KEY);
		check('MJ_FEED=datachannel forces the channel past a demotion', env.DC.eligible() === true);
	}

	group('a camera that declines the section');
	{
		const env = load();
		const f = env.DC.open({ stream: 1 });
		const closes = [];
		f.onclose = (e) => closes.push(e.reason);
		await sleep(5);
		check('signalling opened on the exact stream', env.sock().url === 'ws://camera/ws/webrtc?stream=1');
		check('one pre-negotiated unordered channel, id 0, no retransmits', env.pc().dcOpts.negotiated === true && env.pc().dcOpts.id === 0 && env.pc().dcOpts.ordered === false && env.pc().dcOpts.maxRetransmits === 0);
		check('the offer went out on the socket', env.sock().sent[0] && env.sock().sent[0].req === 'offer');
		env.reply({ reply: 'answer', data: ANSWER_DECLINED });
		await sleep(2);
		check('closed as declined', closes.length === 1 && closes[0] === 'declined');
		check('the declined answer was never applied', env.pc().remote === null);
		check('peer connection and socket both closed', env.pc().closed && env.sock().readyState === 3);
		check('the demotion is remembered', /^\d+$/.test(env.store['mj-feed-auto'] || ''));
		check('and this page does not try again', env.DC.eligible() === false);
	}

	group('busy is never remembered');
	{
		const env = load();
		const f = env.DC.open({ stream: 0 });
		const closes = [];
		f.onclose = (e) => closes.push(e.reason);
		await sleep(5);
		env.reply({ reply: 'busy', data: 'full' });
		await sleep(2);
		check('busy closes the feed and writes nothing', closes[0] === 'busy' && env.store['mj-feed-auto'] === undefined);
	}

	group('timeouts');
	{
		let env = load();
		let f = env.DC.open({ stream: 0 });
		let closes = [];
		f.onclose = (e) => closes.push(e.reason);
		await sleep(5);
		env.reply({ reply: 'answer', data: ANSWER_OK });
		await sleep(2);
		check('a real answer is applied', env.pc().remote && env.pc().remote.sdp === ANSWER_OK);
		await env.tick(6001);
		check('a channel that never opens times out and is remembered', closes[0] === 'timeout' && /^\d+$/.test(env.store['mj-feed-auto'] || ''));

		env = load();
		f = env.DC.open({ stream: 0 });
		closes = [];
		const opens = [];
		f.onopen = () => opens.push(1);
		f.onclose = (e) => closes.push(e.reason);
		await sleep(5);
		env.reply({ reply: 'answer', data: ANSWER_OK });
		env.pc().dc.readyState = 'open';
		env.pc().dc.onopen();
		check('the channel opening opens the feed', opens.length === 1 && f.readyState === 1);
		await env.tick(3001);
		check('an open channel that sends nothing closes as no-message', closes[0] === 'no-message');
	}

	group('a working feed');
	{
		const env = load();
		const f = env.DC.open({ stream: 0 });
		const got = [], metas = [], closes = [];
		f.onmeta = (m) => metas.push(m);
		f.onmessage = (e) => got.push(e.data);
		f.onclose = (e) => closes.push(e.reason);
		await sleep(5);
		env.reply({ reply: 'answer', data: ANSWER_OK });
		env.reply({ reply: 'served', channel: 0, data: 0, transport: 'data' });
		env.reply({ reply: 'stats', data: 'ice=up dc=up dcq=1/2 sr=123:1788954000000' });
		env.pc().dc.readyState = 'open';
		env.pc().dc.onopen();
		const dc = env.pc().dc;
		dc.onmessage({ data: header(1, 0, 0, 1, 1, 3, bytes('{"type":"init","codec":"h265"}')) });
		dc.onmessage({ data: header(2, 0, 0, 1, 1, 3, bytes('ftypmoov')) });
		dc.onmessage({ data: header(3, 0x01, 0, 1, 1, 4, bytes('moof1')) });
		dc.onmessage({ data: header(3, 0x00, 0, 1, 2, 4, bytes('moof2')) });
		check('the init text arrives as a string', typeof got[0] === 'string' && JSON.parse(got[0]).type === 'init');
		check('the init segment arrives as bytes', got[1] instanceof ArrayBuffer && new TextDecoder().decode(got[1]) === 'ftypmoov');
		check('onmeta precedes onmessage with kind and keyframe', metas.length === 4 && metas[0].kind === 1 && metas[1].kind === 2 && metas[2].kind === 3 && metas[2].key === true && metas[3].key === false);
		check('the camera\'s queue delay is passed on', metas[2].queueMs === 4);
		// A hole the camera did not flag: seq 3 lost, 4 arrives.
		dc.onmessage({ data: header(3, 0x00, 0, 1, 4, 0, bytes('moof4')) });
		check('a hole in seq is reported as a gap', metas[4].gap === true && f.stats().seqGaps === 1);
		check('and a keyframe is asked for, on the channel and on the socket', dc.sent.some((s) => /idr/.test(s)) && env.sock().sent.some((s) => s.req === 'idr'));
		const asked = env.sock().sent.filter((s) => s.req === 'idr').length;
		dc.onmessage({ data: header(3, 0x00, 0, 1, 6, 0, bytes('moof6')) });
		check('a second hole within three seconds asks nothing', env.sock().sent.filter((s) => s.req === 'idr').length === asked);
		// The camera's own flag: no request from this end.
		env.now += 5000;
		dc.onmessage({ data: header(3, 0x02, 0, 1, 7, 0, bytes('moof7')) });
		check('a camera-flagged gap is passed on and needs no request', metas[metas.length - 1].gap === true && f.stats().camGaps === 1 && env.sock().sent.filter((s) => s.req === 'idr').length === asked);
		// A hole the camera flagged on the very message that follows it: its
		// own drop, its own keyframe already asked for. Asking again would
		// cost the link a second keyframe.
		env.now += 5000;
		dc.onmessage({ data: header(3, 0x03, 0, 1, 9, 0, bytes('moof9')) });
		check('a hole the camera flagged asks nothing either', f.stats().seqGaps === 3 && f.stats().camGaps === 2 && env.sock().sent.filter((s) => s.req === 'idr').length === asked);
		// Seqs 1 2 4 6 7 9 arrived; 3, 5 and 8 did not. Counted in frames,
		// not holes, so the Live stats grade a share rather than an event —
		// and 8 was the camera's own drop (9 carries its flag), which says
		// nothing about the link the stats panel is grading.
		check('frames are counted in, and only the link\'s holes as missing', f.stats().frames === 6 && f.stats().framesMissed === 2, JSON.stringify([f.stats().frames, f.stats().framesMissed]));
		// Late: an older seq after a newer one is dropped.
		const before = got.length;
		dc.onmessage({ data: header(3, 0x00, 0, 1, 5, 0, bytes('moof5')) });
		// The channel is unordered: a hole can be filled late. Too late for
		// the picture, but the link delivered it, so it is not a loss.
		check('a frame that arrives late gives its hole back', f.stats().framesMissed === 1, String(f.stats().framesMissed));
		check('a late frame is dropped', got.length === before && f.stats().late === 1);
		const st = f.stats();
		check('stats carry the feed, the served reply, the camera line and its clock', st.feed === 'datachannel' && st.served && st.served.transport === 'data' && st.cam.dc === 'up' && st.clock && st.clock.wallMs === 1788954000000);
		check('an unmeasured RTT is absent, not zero', st.rttMs === null);
		f.send('{"request":"idr"}');
		check('the consumer\'s own request goes to the signalling socket too', env.sock().sent.filter((s) => s.req === 'idr').length === asked + 1);
		dc.onclose();
		check('a session that worked and ended blocks this page only', closes[0] === 'closed' && env.store['mj-feed-auto'] === undefined && env.DC.eligible() === false);
	}

	group('a two-part frame');
	{
		const env = load();
		const f = env.DC.open({ stream: 0 });
		const got = [];
		f.onmessage = (e) => got.push(e.data);
		await sleep(5);
		env.reply({ reply: 'answer', data: ANSWER_OK });
		env.pc().dc.readyState = 'open';
		env.pc().dc.onopen();
		const dc = env.pc().dc;
		dc.onmessage({ data: header(3, 0x01, 1, 2, 1, 0, bytes('B')) });
		dc.onmessage({ data: header(3, 0x01, 0, 2, 1, 0, bytes('A')) });
		check('delivered once, joined, whatever order the parts came in', got.length === 1 && new TextDecoder().decode(got[0]) === 'AB');
		f.close();
		check('the consumer\'s close tears everything down', f.readyState === 3 && env.pc().closed);
	}

	group('the loss judge');
	{
		const env = load();
		// 15 fps, judged over 10 s, more than half lost, at least 10 frames.
		let j = env.DC.lossJudge(10000, 0.5, 10);
		let t = 0, out = false;
		check('an unobserved window has no share, not a clean one', j.share() === null);
		// Twenty seconds: two whole windows, well past the first judgement.
		for (let i = 0; i < 300; i++) { out = j.frame(t, 0, true) || out; t += 66; }
		check('a clean stream is never judged lost', out === false && j.share() === 0 && t > 19000);
		j = env.DC.lossJudge(10000, 0.5, 10);
		t = 0; out = false;
		// Every frame after a hole of four, never a keyframe: 80% lost.
		for (let i = 0; i < 20 && !out; i++) { out = j.frame(t, 4, false); t += 330; }
		check('a window that lost most of its frames is not judged before it is whole', out === false || t >= 10000);
		let at = 0;
		for (let i = 0; i < 20 && !out; i++) { at = t; out = j.frame(t, 4, false); t += 330; }
		check('and is judged lost once it is', out === true && at >= 10000 && at < 10400, String(at));
		j = env.DC.lossJudge(10000, 0.5, 10);
		t = 0; out = false;
		// A third lost: a congested path the camera is coping with.
		for (let i = 0; i < 200; i++) { out = j.frame(t, i % 3 === 0 ? 1 : 0, true) || out; t += 66; }
		check('a third lost is coped with, not judged', out === false && j.share() > 0.2 && j.share() < 0.4, String(j.share()));
		j = env.DC.lossJudge(10000, 0.5, 10);
		// A hole counts its frames: four lost here, against the ten needed.
		out = j.frame(0, 0, true); out = j.frame(10000, 3, false) || out;
		check('a window with too few frames is not judged', out === false);
	}

	// Opens a working feed and returns it with its channel.
	async function working(env) {
		const f = env.DC.open({ stream: 0 });
		const closes = [], got = [];
		f.onclose = (e) => closes.push(e.reason);
		f.onmessage = (e) => got.push(e.data);
		await sleep(5);
		env.reply({ reply: 'answer', data: ANSWER_OK });
		env.pc().dc.readyState = 'open';
		env.pc().dc.onopen();
		const dc = env.pc().dc;
		dc.onmessage({ data: header(1, 0, 0, 1, 1, 0, bytes('{"type":"init","codec":"h264"}')) });
		dc.onmessage({ data: header(2, 0, 0, 1, 1, 0, bytes('ftypmoov')) });
		return { f, dc, closes, got };
	}

	group('a feed that stays open and loses most frames');
	{
		const env = load();
		const { f, dc, closes } = await working(env);
		// #790: 15 fps offered, the channel delivering one frame in five and
		// the camera flagging none of it, so nothing after a hole decodes
		// until a keyframe that comes once a second.
		let seq = 1;
		for (let i = 0; i < 80 && !closes.length; i++) {
			const key = i % 3 === 0;
			dc.onmessage({ data: header(3, key ? 0x01 : 0x00, 0, 1, seq, 0, bytes('m')) });
			seq += 5;
			env.now += 330;
		}
		check('it ends as loss', closes[0] === 'loss', JSON.stringify(closes));
		check('within a second of the window filling', env.now - 1000000 <= 11000, String(env.now - 1000000));
		check('and only this page stops trying the channel', env.store['mj-feed-auto'] === undefined && env.DC.eligible() === false);
		check('the channel is torn down', env.pc().closed && f.readyState === 3);
	}

	group('a feed that copes with ordinary loss');
	{
		const env = load();
		const { dc, closes } = await working(env);
		// A thin path under the camera's own frame dropping: every tenth
		// frame lost, each loss flagged on the keyframe the camera sends next.
		let seq = 1;
		for (let i = 0; i < 300; i++) {
			const drop = i % 10 === 9;
			if (drop) { seq++; dc.onmessage({ data: header(3, 0x03, 0, 1, seq, 0, bytes('k')) }); }
			else dc.onmessage({ data: header(3, i % 15 === 0 ? 0x01 : 0, 0, 1, seq, 0, bytes('m')) });
			seq++;
			env.now += 66;
		}
		check('twenty seconds of it do not end the feed', closes.length === 0, JSON.stringify(closes));
	}

	group('a feed that goes silent');
	{
		const env = load();
		const { closes, dc } = await working(env);
		dc.onmessage({ data: header(3, 0x01, 0, 1, 1, 0, bytes('k')) });
		await env.tick(9000);
		check('nine seconds of nothing is waited out', closes.length === 0);
		dc.onmessage({ data: header(3, 0x00, 0, 1, 2, 0, bytes('m')) });
		await env.tick(9000);
		check('a frame restarts the wait', closes.length === 0);
		await env.tick(1001);
		check('ten seconds of nothing ends it as silent', closes[0] === 'silent', JSON.stringify(closes));
		check('which is not remembered past the page', env.store['mj-feed-auto'] === undefined && !env.DC.durable('silent'));
	}

	group('a feed that sends an init and no frame');
	{
		const env = load();
		const { closes } = await working(env);
		await env.tick(9000);
		check('is waited for', closes.length === 0);
		await env.tick(1001);
		check('and ends as silent ten seconds after the init', closes[0] === 'silent', JSON.stringify(closes));
	}

	group('a feed whose first message is part of a frame');
	{
		const env = load();
		const f = env.DC.open({ stream: 0 });
		const closes = [];
		f.onclose = (e) => closes.push(e.reason);
		await sleep(5);
		env.reply({ reply: 'answer', data: ANSWER_OK });
		env.pc().dc.readyState = 'open';
		env.pc().dc.onopen();
		env.pc().dc.onmessage({ data: header(3, 0x01, 0, 2, 1, 0, bytes('A')) });
		await env.tick(10001);
		check('ends as silent when nothing follows', closes[0] === 'silent', JSON.stringify(closes));
	}

	group('frames with no init segment');
	{
		const env = load();
		const f = env.DC.open({ stream: 0 });
		const closes = [];
		f.onclose = (e) => closes.push(e.reason);
		await sleep(5);
		env.reply({ reply: 'answer', data: ANSWER_OK });
		env.pc().dc.readyState = 'open';
		env.pc().dc.onopen();
		const dc = env.pc().dc;
		// The init segment was lost: nothing after it can be decoded.
		for (let seq = 1; seq < 300 && !closes.length; seq++) {
			dc.onmessage({ data: header(3, seq % 15 === 1 ? 0x01 : 0, 0, 1, seq, 0, bytes('m')) });
			env.now += 66;
		}
		check('end as loss once the window is whole', closes[0] === 'loss' && env.now - 1000000 <= 10200, JSON.stringify([closes, env.now - 1000000]));
	}

	group('a camera that flags its gaps on deltas');
	{
		const env = load();
		const { closes, dc } = await working(env);
		// Contiguous seqs, but four frames in five follow a flagged delta
		// and wait for a keyframe: undecodable, whatever the seq says.
		let seq = 1;
		for (let i = 0; i < 300 && !closes.length; i++) {
			const key = i % 5 === 0;
			const flags = key ? 0x01 : (i % 5 === 1 ? 0x02 : 0);
			dc.onmessage({ data: header(3, flags, 0, 1, seq++, 0, bytes('m')) });
			env.now += 66;
		}
		check('loses the frames the player discards, and ends as loss', closes[0] === 'loss', JSON.stringify(closes));
	}

	group('a camera that skips most frames itself');
	{
		const env = load();
		const { closes, dc } = await working(env);
		// Every frame it sends is a keyframe after four it dropped and
		// flagged: thin, but every frame sent arrives and decodes.
		let seq = 1;
		for (let i = 0; i < 100; i++) {
			dc.onmessage({ data: header(3, 0x03, 0, 1, seq, 0, bytes('k')) });
			seq += 5;
			env.now += 330;
		}
		check('is not judged on frames it never sent', closes.length === 0, JSON.stringify(closes));
	}

	done();
})();
