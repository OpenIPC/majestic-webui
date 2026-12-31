#!/bin/sh
# The tail of one of the persistent syslog files a camera keeps beside its
# in-RAM buffer: /var/log/messages and the rotated siblings kept behind it as
# .1-.4. The firmware's persistlog service writes and rotates them, and only
# where SYSLOG_FILE is set in /etc/default/syslogd; syslogd itself stays
# RAM-only. logs.cgi offers a source per file it finds there.
#
# The request never names a path: "file" selects one of five hardcoded names
# and log_path maps nothing else, so no query can reach outside /var/log, and
# no request value reaches the response headers. lines is bounded because the
# viewer only ever keeps 2000: an unbounded tail of a file a camera has
# written for months is a browser tab that stops answering. Read-only and
# side-effect-free, like dmesg.cgi beside it.
#
# The whole decision lives in the two functions, and tests/logfile.test.js
# runs them as they ship, the way it runs setnetwork's is_ipv4.

# The five names, or nothing. A full path, a traversal, a fifth rotation, a
# case variation -- all of it is just "nothing".
log_path() {
	case "$1" in
	messages)	echo /var/log/messages ;;
	messages.1)	echo /var/log/messages.1 ;;
	messages.2)	echo /var/log/messages.2 ;;
	messages.3)	echo /var/log/messages.3 ;;
	messages.4)	echo /var/log/messages.4 ;;
	esac
}

# The request's line count folded into 1..10000, 2000 when it says nothing
# usable. Anything with a non-digit in it -- including a sign, a space or a
# second line -- is the default. Leading zeros are stripped ("0099" is 99,
# "0000" is nothing) and the five-digit cap is re-applied to what is left:
# decided by shape before and after the strip, so nothing longer than four
# digits ever reaches the comparisons below -- the camera's test answers
# "out of range" past what a long holds, and the guard would then pass the
# unclamped count to tail. The rest is clamped at both ends.
clamp_lines() {
	case "$1" in
	''|*[!0-9]*)	set -- 2000 ;;
	0*)		while :; do
				case "$1" in
				0?*)	set -- "${1#?}" ;;
				*)	break ;;
				esac
			done
			case "$1" in
			[1-9]????*)	set -- 10000 ;;
			esac ;;
	[1-9]????*)	set -- 10000 ;;
	esac
	[ "$1" -gt 10000 ] && set -- 10000
	[ "$1" -lt 1 ] && set -- 1
	echo "$1"
}

case "$REQUEST_METHOD" in
GET) ;;
*)
	printf 'HTTP/1.1 405 Method Not Allowed\nAllow: GET\nContent-Type: text/plain; charset=UTF-8\nCache-Control: no-store\n\nGET only.\n'
	exit 0
	;;
esac

file=$(log_path "$GET_file")
if [ -z "$file" ]; then
	printf 'HTTP/1.1 400 Bad Request\nContent-Type: text/plain; charset=UTF-8\nCache-Control: no-store\n\nno such log file\n'
	exit 0
fi
if [ ! -r "$file" ]; then
	printf 'HTTP/1.1 404 Not Found\nContent-Type: text/plain; charset=UTF-8\nCache-Control: no-store\n\nno such log file\n'
	exit 0
fi

lines=$(clamp_lines "$GET_lines")

printf 'HTTP/1.1 200 OK\nContent-Type: text/plain; charset=UTF-8\nCache-Control: no-store\n\n'
tail -n "$lines" "$file"
