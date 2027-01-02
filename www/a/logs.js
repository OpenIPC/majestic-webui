// Live log viewer for logs.cgi.
// Streams majestic's /ws/logs WebSocket (a single `logread -f` over which klogd
// has already merged kernel + application logs) and renders it with a source
// selector, free-text filter, pause, clear and download. Where the camera also
// keeps its log in a file (SYSLOG_FILE in /etc/default/syslogd) the selector
// gains an entry per file that exists, and picking one swaps the live stream
// for a one-shot read of that file from j/logfile.cgi: a snapshot, not a feed.
// The WebSocket is dropped while a file is on screen -- its lines must not
// interleave into, or scroll away, what the file shows -- and picked back up
// when a live source returns. Vanilla JS, no deps.
//
// The buffer holds raw syslog lines; timestamps are converted to the viewer's
// timezone only at render time (see fmtLine), so filtering and severity classing
// keep working on the untouched wire format. The saved files carry the same
// syslogd line format as the stream, so everything below -- severity classing,
// the timezone fix-up, the text filter, download -- works on either without
// knowing which is on screen.
(function () {
	const MAX_LINES = 2000;
	const el = $('#log');
	const elSource = $('#log-source');
	const elFilter = $('#log-filter');
	const elPause = $('#log-pause');
	const elClear = $('#log-clear');
	const elDownload = $('#log-download');
	const elReload = $('#log-reload');
	const elRaw = $('#log-raw');

	const lines = []; // ring buffer of raw syslog lines
	let paused = false;
	let fileLines = null; // the snapshot a file source is showing; null = the live stream
	let fileState = null; // { text, err }: the note above the lines while a read runs or has failed
	let fileSeq = 0;      // one read at a time wins: the selection may move on before a slow read lands

	// The file sources logs.cgi emits are "file:<name>" values, where <name> is
	// one of the whitelist j/logfile.cgi serves -- never a path. The server
	// decides what exists; this only has to recognise its own values.
	function isFile() {
		return elSource.value.slice(0, 5) === 'file:';
	}
	function fileName() {
		return elSource.value.slice(5);
	}

	// Each syslog line is: "<Mon DD HH:MM:SS> <host> <facility>.<severity> <prog>[pid]: msg"
	const SOURCES = {
		all: () => true,
		majestic: l => /\bmajestic[[:]/.test(l),
		kernel: l => /\bkernel:|\bkern\./.test(l),
	};
	function matches(l) {
		const src = SOURCES[elSource.value] || SOURCES.all;
		if (!src(l)) return false;
		const q = elFilter.value.trim().toLowerCase();
		return !q || l.toLowerCase().includes(q);
	}
	function active() {
		return fileLines !== null ? fileLines : lines;
	}

	function sevClass(l) {
		const m = l.match(/^\S+\s+\d+\s+\S+\s+\S+\s+\w+\.(\w+)\s/);
		switch (m && m[1]) {
			case 'emerg': case 'alert': case 'crit': case 'err':
				return 'log-err';
			case 'warning': case 'warn':
				return 'log-warn';
			case 'debug':
				return 'log-debug';
			default:
				return '';
		}
	}

	// syslogd formats every line with ctime() in its own timezone and stores only
	// the resulting string (busybox sysklogd/syslogd.c), discarding the time_t --
	// so the stamp arrives device-local with no year and no zone, and nothing
	// downstream can re-zone it unaided. j/logmeta.cgi supplies both missing
	// halves: the offset syslogd is actually running under, and the camera clock
	// the year is inferred from. Until it answers, lines render as they arrive.
	const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
	const TS_RE = /^(\w{3})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+/;
	let tzOffsetMs = null; // null until logmeta.cgi answers
	let deviceSkewMs = 0;  // device epoch - browser epoch

	function fmtLine(raw) {
		if (tzOffsetMs === null) return raw;
		const m = TS_RE.exec(raw);
		if (!m) return raw;
		const mon = MONTHS.indexOf(m[1]);
		if (mon < 0) return raw;
		// The fields are device-local wall clock; Date.UTC reads them as UTC, so
		// subtracting the offset lands on the true instant.
		const deviceNow = Date.now() + deviceSkewMs;
		const year = new Date(deviceNow + tzOffsetMs).getUTCFullYear();
		let ms = Date.UTC(year, mon, +m[2], +m[3], +m[4], +m[5]) - tzOffsetMs;
		// No year in the wire format, so every January a December line looks like
		// the future. More than a day ahead of the camera's own clock means it
		// belongs to last year.
		if (ms > deviceNow + 86400000)
			ms = Date.UTC(year - 1, mon, +m[2], +m[3], +m[4], +m[5]) - tzOffsetMs;
		// Only the stamp is replaced; host, facility.severity and the message stay
		// exactly as syslogd wrote them.
		return new Date(ms).toLocaleString(undefined, mjTimeOpts()) + ' ' + raw.slice(m[0].length);
	}

	apiFetch('/cgi-bin/j/logmeta.cgi', { credentials: 'same-origin' }).then(r => r.json()).then(meta => {
		const off = parseTzOffsetMs(meta.tz_offset); // main.js; null if unusable
		if (off === null) return; // leave tzOffsetMs null: raw beats wrongly shifted
		tzOffsetMs = off;
		deviceSkewMs = (Number(meta.time_now) * 1000) - Date.now();
		render(); // redraw whatever arrived while this was in flight
	}).catch(() => {});

	function atBottom() {
		return el.scrollHeight - el.clientHeight - el.scrollTop < 4;
	}
	function makeRow(l) {
		const d = document.createElement('div');
		// Severity is read off the *raw* line: sevClass counts whitespace-separated
		// tokens, and a localised stamp ("8/12/2026, 6:52:37 PM") has a different
		// shape, so classing the formatted string would silently match nothing.
		d.className = 'log-line ' + sevClass(l);
		d.textContent = fmtLine(l);
		return d;
	}
	function noteRow(text, cls) {
		const d = document.createElement('div');
		d.className = 'log-line ' + cls;
		d.textContent = text;
		return d;
	}
	function render() {
		const stick = atBottom();
		el.textContent = '';
		const frag = document.createDocumentFragment();
		if (fileState) frag.appendChild(noteRow(fileState.text, fileState.err ? 'log-err' : 'log-debug'));
		for (const l of active()) if (matches(l)) frag.appendChild(makeRow(l));
		el.appendChild(frag);
		if (stick) el.scrollTop = el.scrollHeight;
	}
	function pushLine(l) {
		lines.push(l);
		if (lines.length > MAX_LINES) lines.shift();
		if (paused || !matches(l)) return;
		const stick = atBottom();
		el.appendChild(makeRow(l));
		while (el.childElementCount > MAX_LINES) el.removeChild(el.firstChild);
		if (stick) el.scrollTop = el.scrollHeight;
	}

	// One read of one file. The response is raw text in the same syslog shape
	// the stream uses, so it drops straight into the machinery above; the
	// sequence guard throws away a read that lost the race with a later
	// selection instead of letting it paint over that selection, and the
	// previous source's lines are dropped with the selection too: until this
	// read lands there is nothing of the new file to show, and showing the old
	// buffer under the new note would let Download export it as the new file.
	function loadFile(name) {
		const seq = ++fileSeq;
		fileLines = [];
		fileState = { text: 'reading ' + name + '…' };
		render();
		apiFetch('/cgi-bin/j/logfile.cgi?file=' + encodeURIComponent(name) + '&lines=' + MAX_LINES,
			{ credentials: 'same-origin' }).then(r => {
			if (!r.ok)
				throw new Error(r.status === 404 ? 'no such log file on the camera'
					: r.status === 400 ? 'the camera did not recognise the request'
					: 'the camera answered ' + r.status);
			return r.text();
		}).then(text => {
			if (seq !== fileSeq) return;
			fileLines = text.split('\n');
			if (fileLines[fileLines.length - 1] === '') fileLines.pop(); // the trailing newline is not a line
			if (fileLines.length > MAX_LINES) fileLines = fileLines.slice(-MAX_LINES);
			fileState = null;
			render();
		}).catch(e => {
			if (seq !== fileSeq) return;
			fileLines = [];
			fileState = { text: e && e.message ? e.message : 'could not read the file', err: true };
			render();
		});
	}

	const proto = location.protocol === 'https:' ? 'wss' : 'ws';
	let ws = null;
	function connectWS() {
		if (ws) return;
		const sock = new WebSocket(proto + '://' + location.host + '/ws/logs');
		ws = sock;
		sock.binaryType = 'arraybuffer';
		const dec = new TextDecoder('utf-8');
		let partial = '';
		// Every connection opens with the camera's whole backlog, so what an
		// earlier one collected is about to arrive again, along with whatever was
		// logged in between. Emptied on open rather than before it: a camera that
		// does not answer must not cost the reader the lines already here.
		sock.onopen = () => {
			lines.length = 0;
			if (!paused) render();
		};
		sock.onmessage = e => {
			const parts = (partial + dec.decode(new Uint8Array(e.data), { stream: true })).split('\n');
			partial = parts.pop();
			for (const p of parts) if (p) pushLine(p);
		};
		sock.onclose = () => {
			if (ws === sock) ws = null; // a later connectWS() may have taken the slot already
			pushLine('--- log stream closed ---');
		};
		sock.onerror = () => pushLine('--- connection error ---');
	}
	function dropWS() {
		if (!ws) return;
		const sock = ws;
		ws = null;
		// Handlers go before close(): this drop is the page's own doing, and the
		// fault markers the live handlers would write read as a broken camera.
		sock.onopen = sock.onclose = sock.onerror = sock.onmessage = null;
		sock.close();
	}

	// What the selector says is what is on screen. The browser can also hand a
	// restored selection back on a reload, so this runs once at load, not only
	// on change -- a page that opens on a saved file must not quietly connect
	// the stream underneath it.
	function applySource() {
		if (isFile()) {
			dropWS();
			// The raw copy is download.cgi's job; the path here is built only from
			// the names logs.cgi put in the selector, which are the same whitelist
			// j/logfile.cgi answers for -- the request never spells a path.
			elRaw.href = '/cgi-bin/j/download.cgi?path=' + encodeURIComponent('/var/log/' + fileName());
			elRaw.hidden = false;
			elReload.hidden = false;
			loadFile(fileName());
		} else {
			const fromFile = fileLines !== null;
			fileSeq++; // a read still in flight is stale the moment its file is deselected
			fileLines = null;
			fileState = null;
			elRaw.hidden = true;
			elReload.hidden = true;
			connectWS();
			render();
			// Where the reader had scrolled to in the file says nothing about the
			// live log, which is followed from its end.
			if (fromFile) el.scrollTop = el.scrollHeight;
		}
	}

	elSource.addEventListener('change', applySource);
	// Picking the option already selected fires no change event, so this is the
	// way back from Clear or a failed read, and to lines written since.
	elReload.addEventListener('click', () => { if (isFile()) loadFile(fileName()); });
	elFilter.addEventListener('input', render);
	elPause.addEventListener('click', () => {
		paused = !paused;
		elPause.textContent = paused ? '▶ Resume' : '⏸ Pause';
		if (!paused) render();
	});
	elClear.addEventListener('click', () => {
		// Whatever is on screen: the live buffer, or the snapshot's view of the
		// file, which Reload brings back. A read still in
		// flight is invalidated with the view: left alone it would land after
		// the clear and quietly repaint the lines just thrown away.
		if (isFile()) { fileSeq++; fileLines = []; fileState = null; }
		else lines.length = 0;
		render();
	});
	elDownload.addEventListener('click', () => {
		// Exactly what is on screen: same filter as render(), same localised
		// stamps. Dumping the whole buffer would hand back lines the user had
		// deliberately filtered out, which is a surprising thing to then share.
		// The raw, unfiltered form is what `logread` over SSH already gives you
		// -- and, for a saved file, the Raw button beside it.
		const blob = new Blob([active().filter(matches).map(l => fmtLine(l)).join('\n') + '\n'], { type: 'text/plain' });
		const a = document.createElement('a');
		a.href = URL.createObjectURL(blob);
		a.download = isFile() ? fileName() + '.txt' : 'majestic-logs.txt';
		a.click();
		URL.revokeObjectURL(a.href);
	});

	applySource();
})();
