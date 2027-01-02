#!/bin/sh

# === LOADING CONFIGURATION ===
# `.` rather than `source`: busybox ash takes either, but /bin/sh on a
# developer machine is often dash, which has only the POSIX spelling.
CONFIG_FILE="/etc/webui/ntfy.conf"
if [ -e "$CONFIG_FILE" ]; then
    . "$CONFIG_FILE"
else
    echo "Config file $CONFIG_FILE not found"
    exit 1
fi

# === CHECKS ===
# Non-zero, like every other refusal here. It used to exit 0, which told
# ntfy.cgi's test button that a switched-off integration had sent something.
if [ "$ntfy_enabled" != "true" ]; then
    echo "Sending to Ntfy is not enabled"
    exit 1
fi

if [ -z "$ntfy_topic" ]; then
    echo "Ntfy topic not found in config"
    exit 1
fi

# Default values
[ -z "$ntfy_server" ] && ntfy_server="https://ntfy.sh"
[ -z "$ntfy_priority" ] && ntfy_priority="3"

# Formation of the message text
if [ -z "$ntfy_caption" ]; then
    ntfy_message="$(hostname -s), $(date +'%F %T')"
else
    ntfy_message="$(echo "$ntfy_caption" | sed "s/%hostname/$(hostname -s)/;s/%datetime/$(date +"%F %T")/;s/%soctemp/$(ipcinfo --temp)/")"
fi

# === WHAT TO SEND ===
# A private directory rather than a predictable /tmp path: this runs as root,
# from a webhook anyone who can reach the camera can fire, and the old
# hostname-and-timestamp name was guessable enough for a symlink planted there
# to be followed and clobbered. sbin/telegram carries the same note.
workdir=$(mktemp -d /tmp/ntfy.XXXXXX) || exit 1
trap 'rm -rf "$workdir"' EXIT INT TERM

# --caption comes first and says what happened, ahead of the usual wording:
# what sbin/event-notify.sh sends with.
caption=""
if [ "$1" = "--caption" ]; then
    caption=$2
    shift 2
fi

# What to send, in the order the answers are allowed to win: the caller's file,
# the caller's word, then the configuration.
#
# --clip and --image are for a webhook that knows what it wants -- a doorbell
# button asking for video, a dashboard asking for a thumbnail -- and are read
# before the path, because a path is the one argument that means "send this, I
# have already made it". sbin/telegram takes the same two.
mode=config
case "$1" in
--clip)
    mode=clip
    shift
    ;;
--image)
    mode=image
    shift
    ;;
--text)
    # A message rather than a picture, read from stdin, as sbin/telegram has it.
    mode=text
    shift
    ;;
esac

# A clip of one's own: how many seconds of it, clamped. A configured value is
# an operator's, so it is checked rather than trusted -- it reaches a URL and
# an arithmetic expansion, and the page that usually writes it is not the only
# thing that can.
clip_seconds=$ntfy_video_seconds
case "$clip_seconds" in
'' | *[!0-9]* | ????*) clip_seconds=10 ;;
esac
[ "$clip_seconds" -lt 1 ] && clip_seconds=10
[ "$clip_seconds" -gt 60 ] && clip_seconds=60

filename="$(hostname -s | tr ' ' '-')"-"$(date +'%Y%m%d-%H%M%S')"

# Called with a path, send that file instead of taking a picture -- that is how
# majestic hands over a finished recording. The file belongs to the caller, so
# it is never put in the workdir and never removed.
if [ "$mode" = "text" ]; then
    cat > "$workdir/text"
    if [ ! -s "$workdir/text" ]; then
        echo "Nothing to send"
        exit 1
    fi
elif [ -n "$1" ]; then
    snapshot=$1
    if [ ! -s "$snapshot" ]; then
        echo "Nothing to send: $snapshot"
        exit 1
    fi
    case "$snapshot" in
    *.mp4) content_type="video/mp4" ;;
    *.heif) content_type="image/heif" ;;
    *) content_type="image/jpeg" ;;
    esac
elif [ "$mode" = "clip" ] ||
    { [ "$mode" = "config" ] && [ "$ntfy_video" = "true" ]; }; then
    # record-clip has the camera record it, and stops where memory runs short.
    snapshot=$workdir/${filename}.mp4
    content_type="video/mp4"
    why=$(/usr/sbin/record-clip "$clip_seconds" "$snapshot")
    case $? in
    0) echo "Recorded ${clip_seconds}s" ;;
    2)
        # A picture instead, where there is memory to make one.
        echo "$why"
        /usr/sbin/record-clip --room || exit 1
        snapshot=''
        ;;
    *)
        echo "$why"
        exit 1
        ;;
    esac
else
    snapshot=''
fi

if [ "$mode" != text ] && [ -z "$snapshot" ]; then
    # Format verification (HEIF or JPG)
    if [ "$ntfy_heif" = "true" ]; then
        snapshot=$workdir/${filename}.heif
        content_type="image/heif"
        wget -q -T1 localhost/image.heif -O "$snapshot" || rm -f "$snapshot"
    else
        snapshot=$workdir/${filename}.jpg
        content_type="image/jpeg"
        wget -q -T1 localhost/image.jpg -O "$snapshot" || rm -f "$snapshot"
    fi

    if [ ! -s "$snapshot" ]; then
        echo "The camera did not give a whole picture"
        exit 1
    fi
fi

# === SENDING TO NTFY ===
#
# An argument list, not a command line handed to eval.
#
# Every value below crosses into curl from somewhere a person can type: the
# server, topic, priority and credentials come off the ntfy page, the message
# is free prose, and the path is a recording name built from an operator's
# strftime pattern. The version this replaced pasted them all into one string
# and eval'd it, so a single quote anywhere ended the quoting and handed the
# rest of the upload to sh. Three of the values were escaped by hand against
# exactly that; the password, which is the likeliest of the lot to hold a
# space or a dollar sign, was pasted in bare (#547).
#
# Passing "$@" retires the question. Nothing here is re-parsed by a shell, so
# no value needs escaping and none can be split, globbed or truncated -- and
# the hand-rolled escaping those three carried is gone with the eval that
# required it.
# http or https only, the server included: curl also speaks file://, and a
# server of file:///etc/<x> would have had -T write the snapshot over it.
set -- curl -s --connect-timeout 100 --max-time 100 --proto =http,https --proto-redir =http,https

# Add a proxy, if available
if [ "$ntfy_proxy" = "true" ] && [ -e "/etc/webui/proxy.conf" ]; then
    . /etc/webui/proxy.conf
    set -- "$@" --socks5-hostname "${socks5_host}:${socks5_port}"
    if [ -n "$socks5_username" ] && [ -n "$socks5_password" ]; then
        set -- "$@" --proxy-user "${socks5_username}:${socks5_password}"
    fi
fi

# Headlines
# A header is one line, so several things that happened are joined into one.
title="Motion Detected"
[ "$mode" = "text" ] && title=$(hostname -s)
[ -n "$caption" ] && title=$(printf '%s' "$caption" | tr -d '\r' | awk '{ printf "%s%s", (NR > 1 ? ", " : ""), $0 }')
set -- "$@" -H "Title: ${title}"
set -- "$@" -H "Priority: ${ntfy_priority}"
set -- "$@" -H "Tags: warning,rotating_light"
if [ "$mode" = "text" ]; then
    # The body is the message itself.
    set -- "$@" -H "Content-Type: text/plain; charset=utf-8" --data-binary "@$workdir/text"
else
    set -- "$@" -H "Message: ${ntfy_message}"
    set -- "$@" -H "Filename: $(basename "$snapshot")"
    set -- "$@" -H "Content-Type: ${content_type}"

    # Sending a file
    set -- "$@" -T "$snapshot"
fi
set -- "$@" "${ntfy_server}/${ntfy_topic}"

# Login and password
if [ -n "$ntfy_user" ]; then
    set -- "$@" -u "${ntfy_user}:${ntfy_pass}"
fi

# Execution
#
# The command line is not echoed: it carries -u user:pass. And the send is
# judged on the HTTP code rather than assumed -- this used to end in a bare
# `exit 0`, so a rejected topic, a wrong password and a delivered notification
# were one answer, and ntfy.cgi's test button printed OK for all three.
#
# --write-out rather than --fail-with-body: curl is pinned at 7.76.0 in the
# firmware, the very release that added --fail-with-body, so going through the
# status code leaves no version floor to trip over later.
body=$workdir/response.txt
set -- "$@" --output "$body" --write-out '%{http_code}'

http=$("$@")
[ -s "$body" ] && cat "$body"

case "$http" in
2*) exit 0 ;;
*)
    echo "ntfy refused the upload (HTTP ${http:-none})"
    exit 1
    ;;
esac
