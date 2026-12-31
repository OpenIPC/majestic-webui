#!/usr/bin/haserl
<%in p/common.cgi %>
<%
syslog_defaults=/etc/default/syslogd

# Set the size and leave every other line alone: the same file says whether the
# log is also kept in a file or forwarded to a collector, and writing it afresh
# switched both off without a word. Written beside it and moved into place, so
# a full flash leaves the old settings rather than half of them. awk rather
# than sed, because it ends a last line that has no newline of its own.
syslog_set_size() {
	{ [ ! -f "$1" ] || awk '!/^[ \t]*SYSLOG_SIZE=/' "$1"; } > "$1.new" &&
		echo "SYSLOG_SIZE=$2" >> "$1.new" &&
		mv "$1.new" "$1" && return 0
	rm -f "$1.new"
	return 1
}

if [ "$REQUEST_METHOD" = "POST" ]; then
	size=$POST_syslog_size
	if echo "$size" | grep -qE '^[0-9]+$' && [ "$size" -ge 16 ] && [ "$size" -le 4096 ]; then
		mkdir -p /etc/default
		syslog_set_size "$syslog_defaults" "$size" ||
			redirect_to "$SCRIPT_NAME" "danger" "The log buffer size could not be saved."
		/etc/init.d/S01syslogd restart >/dev/null 2>&1
		redirect_to "$SCRIPT_NAME" "success" "Log buffer set to ${size} KiB (existing buffer cleared)."
	else
		redirect_to "$SCRIPT_NAME" "danger" "Invalid buffer size."
	fi
fi

SYSLOG_SIZE=64
[ -r "$syslog_defaults" ] && . "$syslog_defaults"
%>
<%in p/header.cgi %>
<div class="card"><div class="card-body">
	<div class="row g-2 align-items-center mb-3">
		<div class="col-auto">
			<select id="log-source" class="form-select form-select-sm">
				<option value="all">Everything</option>
				<option value="majestic">Majestic</option>
				<option value="kernel">Kernel</option>
<%
# Where SYSLOG_FILE is set in /etc/default/syslogd, the firmware's persistlog
# service mirrors syslogd's in-RAM buffer to /var/log/messages and keeps the
# rotated copies behind it as .1-.4. One source per file that is
# actually there, so a camera with none serves this selector exactly as
# before. The names are this fixed list, matched again by j/logfile.cgi;
# nothing from the request chooses a file. SYSLOG_FILE being configurable is
# why the list stays fixed: a camera pointed anywhere else simply gets no
# persistent sources, and a value written into the config can never steer
# what these pages read.
for f in messages messages.1 messages.2 messages.3 messages.4; do
	[ -r "/var/log/$f" ] || continue
	persist=1
	case $f in
	messages)	lbl="Persistent (current)" ;;
	*)		lbl="Persistent (.${f#messages.})" ;;
	esac
%>
				<option value="file:<%= $f %>"><%= $lbl %></option>
<% done %>
			</select>
		</div>
		<div class="col">
			<input id="log-filter" type="text" class="form-control form-control-sm" placeholder="filter…" autocomplete="off">
		</div>
		<div class="col-auto">
			<button id="log-pause" type="button" class="btn btn-sm btn-outline-secondary">⏸ Pause</button>
			<button id="log-clear" type="button" class="btn btn-sm btn-outline-secondary">Clear</button>
			<button id="log-download" type="button" class="btn btn-sm btn-outline-secondary">⬇ Download</button>
			<button id="log-reload" type="button" class="btn btn-sm btn-outline-secondary" hidden title="Read the file from the camera again">⟳ Reload</button>
			<a id="log-raw" target="_blank" class="btn btn-sm btn-outline-secondary" hidden title="The whole file, exactly as it is on the camera">⬇ Raw</a>
			<a href="/cgi-bin/j/dmesg.cgi" target="_blank" class="btn btn-sm btn-outline-secondary" title="Full kernel ring buffer (dmesg)">dmesg</a>
		</div>
	</div>
	<div id="log" class="border rounded bg-body-tertiary"></div>
	<p class="text-secondary small mt-1 mb-0">Times are shown in your browser's timezone. The clock in the top bar is the camera's.</p>
<% if [ -n "$persist" ]; then %>
	<p class="text-secondary small mt-1 mb-0">A persistent source is a snapshot: it is read when you select it, and again when you press Reload. Everything is the live log. Saved times are converted with the camera's current timezone, so lines written before a daylight-saving or timezone change can be off by the difference; Raw has them as written.</p>
<% fi %>
	<details class="mt-3">
		<summary class="text-secondary small">Log buffer size — currently <%= $SYSLOG_SIZE %> KiB</summary>
		<form action="<%= $SCRIPT_NAME %>" method="post" class="row g-2 align-items-end mt-1" style="max-width:30rem">
			<div class="col">
				<% field_string "syslog_size" "In-RAM syslog buffer (KiB)" "$SYSLOG_SIZE" "64 128 256 512 1024" "More backlog but more RAM. Default 64. Applies immediately and clears the current buffer." %>
			</div>
			<div class="col-auto">
				<% button_submit "Apply" %>
			</div>
		</form>
	</details>
</div></div>
<script src="/a/logs.js"></script>
<%in p/footer.cgi %>
