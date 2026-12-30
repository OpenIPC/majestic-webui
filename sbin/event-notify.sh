#!/bin/sh
#
# What the camera runs when it recognises someone or counts a crossing.
#
#     event-notify.sh object human
#     event-notify.sh in human door
#
# majestic starts /usr/sbin/event.sh for every arrival and every counting
# event; that file is a shim the notification pages write, and this is what it
# hands over to. Movement has a path of its own (motion-notify.sh) and neither
# asks what the other did: a person is worth a message whether or not movement
# is.
#
# Unlike movement, no event here may be dropped because a send is under way --
# a crossing is a fact about somebody, not a restatement that something is
# still going on. So each run writes its event down and leaves if another is
# already sending. The one sending picks up what arrived meanwhile: its first
# message carries the picture or the clip, the ones after it are text alone, as
# another clip would start long after what it is about.

CONF_DIR=/etc/webui
DIR=/tmp/event-notify
MEMINFO=/proc/meminfo
# Kilobytes that must be left for a clip to go on or a picture to be taken. A
# picture is 50 KB to send and several megabytes to make: on an emulated T31N
# at 1080p one asked for with 3.5 MB left hung the camera.
SPARE=8192

# The same list, in the same order, as sbin/motion-notify.sh, which says why it
# is repeated; tools/lint-templates.sh fails the build when they disagree.
SENDERS='telegram ntfy max'

sender_bin() {
	case "$1" in
	telegram) printf '%s' '/usr/sbin/telegram' ;;
	ntfy) printf '%s' '/usr/bin/ntfy.sh' ;;
	max) printf '%s' '/usr/sbin/max' ;;
	*) return 1 ;;
	esac
}

say() { logger -t event-notify "$1" 2>/dev/null || true; }

# The switch on the page that asks for this event; 1 for one no page offers.
switch_of() {
	case "$1 $2" in
	'object human') echo people ;;
	'object vehicle') echo vehicles ;;
	'in '* | 'out '*) echo lines ;;
	*) return 1 ;;
	esac
}

# One setting of one sender, in a subshell so no config leaks into the next.
setting() {
	( . "$CONF_DIR/$1.conf" 2>/dev/null; eval "printf '%s' \"\$${1}_$2\"" )
}

wants() {
	_bin=$(sender_bin "$1") && [ -x "$_bin" ] && [ -e "$CONF_DIR/$1.conf" ] &&
		[ "$(setting "$1" enabled)" = true ] && [ "$(setting "$1" "$2")" = true ]
}

# What happened, in the words of the page the sender is set up on: MAX's is
# Russian and the other two are English.
words() {
	if [ "$1" = max ]; then
		case "$2 $3" in
		'object human') echo 'Человек в кадре' ;;
		'object vehicle') echo 'Машина в кадре' ;;
		'in vehicle') echo "$4: въезд" ;;
		'out vehicle') echo "$4: выезд" ;;
		'in '*) echo "$4: вход" ;;
		'out '*) echo "$4: выход" ;;
		esac
		return
	fi
	case "$2 $3" in
	'object human') echo 'Person seen' ;;
	'object vehicle') echo 'Vehicle seen' ;;
	'in vehicle') echo "$4: vehicle in" ;;
	'out vehicle') echo "$4: vehicle out" ;;
	'in '*) echo "$4: in" ;;
	'out '*) echo "$4: out" ;;
	esac
}

# The batch in $DIR/now as sender $1 should say it: one line for each thing
# that happened, with how often where it was more than once.
message() {
	while read -r _ev _cls _where; do
		_sw=$(switch_of "$_ev" "$_cls") || continue
		[ "$(setting "$1" "$_sw")" = true ] && words "$1" "$_ev" "$_cls" "$_where"
	done < "$DIR/now" |
		awk '!n[$0]++ { o[++k] = $0 }
			END { for (i = 1; i <= k; i++) print o[i] (n[o[i]] > 1 ? " ×" n[o[i]] : "") }'
}

# A clip is a file in RAM until it is sent. On a camera with 30 MB for Linux a
# long one takes the memory the running programs' own code is read into, and the
# camera stops answering until its power is cut. What is counted is what can
# still be given out: free pages and the page cache, without what /tmp holds.
# Some kernels (SSC373, SSC375) do not say what /tmp holds and leave it in the
# cache, so there the clip $1 is taken off by its size.
roomy() {
	_kb=$(du -k "$1" 2>/dev/null | cut -f1)
	awk -v spare="$SPARE" -v clip="${_kb:-0}" '
		/^(MemFree|Buffers|Cached):/ { n += $2 }
		/^Shmem:/ { held = $2 }
		END { exit !(n - (held > 0 ? held : clip) >= spare) }' "$MEMINFO"
}

# A clip of $1 seconds, recorded once for every sender that asks for that
# length: the file is there once it was tried, and empty where there is none,
# with a .short beside it where that was for want of memory. Its path on stdout,
# or nothing. No ?pre=: a lone request gets no run-up, and the camera spends
# megabytes on keeping one all the same.
clip() {
	_f=$DIR/clip-$1.mp4
	if [ ! -e "$_f" ]; then
		_part=$_f.part
		: > "$_part"
		: > "$DIR/http"
		_rc=1
		_short=''
		if roomy "$_part"; then
			curl --silent --max-time $(($1 + 30)) \
				--output "$_part" --write-out '%{http_code}' \
				"localhost/video.mp4?duration=${1}" > "$DIR/http" &
			_pid=$!
			while kill -0 "$_pid" 2>/dev/null; do
				if ! roomy "$_part"; then
					_short=1
					kill "$_pid" 2>/dev/null
					break
				fi
				sleep 1
			done
			wait "$_pid" 2>/dev/null
			_rc=$?
		fi
		_http=$(cat "$DIR/http")
		# Asked once more: the last of it may have come since the last look.
		if [ -n "$_short" ] || ! roomy "$_part"; then
			: > "$_part"
			: > "$_f.short"
		elif [ "$_rc" -ne 0 ] || [ "$_http" != 200 ] || [ ! -s "$_part" ]; then
			say "the camera would not record a clip (HTTP ${_http:-none}); sending the text alone"
			: > "$_part"
		fi
		mv "$_part" "$_f"
	fi
	[ -s "$_f" ] && printf '%s' "$_f"
}

# Clamped as the senders clamp it: the figure reaches a URL.
seconds() {
	_s=$(setting "$1" video_seconds)
	case "$_s" in
	'' | *[!0-9]* | ????*) _s=10 ;;
	esac
	[ "$_s" -lt 1 ] && _s=10
	[ "$_s" -gt 60 ] && _s=60
	printf '%s' "$_s"
}

# Send the batch. $1 is `media` for the first of a run, `text` after it.
send() {
	_clips=''
	for _name in $SENDERS; do
		wants "$_name" enabled || continue
		_msg=$(message "$_name")
		[ -n "$_msg" ] || continue
		_prog=$(sender_bin "$_name")
		_how=text
		if [ "$1" = media ]; then
			_how=image
			if [ "$(setting "$_name" video)" = true ]; then
				_secs=$(seconds "$_name")
				_file=$(clip "$_secs")
				_clips="$_clips $_secs"
				_how=clip
				if [ -z "$_file" ]; then
					_how=text
					[ -e "$DIR/clip-$_secs.mp4.short" ] && _how=image &&
						say "${_name}: too little memory for a clip of ${_secs} s"
				fi
			fi
		fi
		if [ "$_how" = image ] && ! roomy ''; then
			say "${_name}: too little memory for a picture, sending the text alone"
			_how=text
		fi
		case "$_how" in
		clip) _out=$("$_prog" --caption "$_msg" "$_file" 2>&1) ;;
		image) _out=$("$_prog" --caption "$_msg" --image 2>&1) ;;
		text) _out=$(printf '%s\n%s\n' "$_msg" "$(hostname -s), $(date +'%F %T')" |
			"$_prog" --text 2>&1) ;;
		esac || {
			rc=1
			say "${_name}: ${_out}"
		}
	done
	for _secs in $_clips; do
		rm -f "$DIR/clip-$_secs.mp4" "$DIR/clip-$_secs.mp4.short"
	done
}

# Only what take() made: a directory with one file in it.
drop() {
	rm -f "$DIR/lock/pid"
	rmdir "$DIR/lock" 2>/dev/null
}

take() {
	if ! mkdir "$DIR/lock" 2>/dev/null; then
		# A holder that is gone never comes back for its queue. One that has
		# not written its number yet is only starting.
		_held=$(cat "$DIR/lock/pid" 2>/dev/null)
		[ -n "$_held" ] || return 1
		kill -0 "$_held" 2>/dev/null && return 1
		# Renamed before it is removed: of two runs that both saw the dead
		# holder, the second must not remove the lock the first has just taken.
		mv "$DIR/lock" "$DIR/lock.$$" 2>/dev/null || return 1
		if [ "$(cat "$DIR/lock.$$/pid" 2>/dev/null)" != "$_held" ]; then
			mv "$DIR/lock.$$" "$DIR/lock" 2>/dev/null
			return 1
		fi
		rm -f "$DIR/lock.$$/pid"
		rmdir "$DIR/lock.$$"
		mkdir "$DIR/lock" 2>/dev/null || return 1
	fi
	echo $$ > "$DIR/lock/pid"
	# Nor is a clip left here one of what happened now.
	rm -f "$DIR"/clip-*
	# A batch still here is one whose sender died before it was done.
	if [ -e "$DIR/batch" ]; then
		cat "$DIR/batch" >> "$DIR/queue"
		rm -f "$DIR/batch"
	fi
}

sw=$(switch_of "$1" "$2") || exit 0
heard=''
for name in $SENDERS; do
	wants "$name" "$sw" && heard=1
done
[ -n "$heard" ] || exit 0

mkdir -p "$DIR" || exit 1
# One short line in one write, so two runs cannot mix theirs.
printf '%s %s %s\n' "$1" "$2" "$3" >> "$DIR/queue"

rc=0
kind=media
# Taken again after it is let go while anything is left: an event written down
# between the last look and the letting go would otherwise wait for the next.
while [ -s "$DIR/queue" ]; do
	take || exit 0
	while [ -s "$DIR/queue" ]; do
		mv "$DIR/queue" "$DIR/batch"
		cat "$DIR/batch" > "$DIR/now"
		send "$kind"
		kind=text
		# A run that had the queue open when it was renamed wrote its event
		# into the batch, perhaps after the copy was made.
		sed "1,$(wc -l < "$DIR/now")d" "$DIR/batch" >> "$DIR/queue"
		rm -f "$DIR/batch"
		# A busy door is one message every few seconds, not one a person.
		[ -s "$DIR/queue" ] && sleep 3
	done
	drop
done

exit "$rc"
