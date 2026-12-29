#!/bin/sh
# PTZ handler for every backend U-Boot ptz_control can name. Two request
# shapes:
#
#   ?h=<±N>&v=<±N>   step move — GPIO stepper (gpio-motors) or profile motor
#                    (/usr/bin/motor)
#   ?act=<verb>      serial motor — majestic drives it (GET /ptz), because
#                    majestic owns that wire: up down left right stop wide
#                    tele near far
#
# Both shapes answer 200 first, like the rest of j/; the pad never reads the
# body. act= wins when both are present — a caller that sends both knows the
# camera better than this script does.

. "$(dirname "$0")/../p/majestic.sh"
. "$(dirname "$0")/../p/ptz_common.sh"

# Moving hardware is not a safe method. A GET is what a browser issues on its
# own -- a prefetch, a restored tab, an <img> or a form on somebody else's page
# -- and it carries the session with it. The camera refuses a GET on its own
# /ptz for exactly that reason, and refusing it here too is what stops this
# endpoint being the deputy that turns an attacker's GET into a legitimate
# POST: everything below either drives a motor or steps a pad.
if [ "$REQUEST_METHOD" != "POST" ] &&
	{ [ "$REQUEST_METHOD" != "GET" ] || [ "$QUERY_STRING" != "describe=1" ]; }; then
	echo "HTTP/1.1 405 Method Not Allowed
Content-type: text/plain; charset=UTF-8
Allow: POST
Cache-Control: no-store

Use POST to move the camera."
	exit 1
fi

# POST alone was never enough, and the comment above says why in the GET case:
# this must not be the deputy that launders somebody else's request into a
# camera command. A cross-site HTML form POSTs with no preflight and no custom
# header, so `enctype=multipart/form-data` on a page the operator merely visits
# reaches this script. The session cookie is SameSite=Strict and does not ride
# -- but a browser holding cached HTTP Basic credentials attaches those, and
# that is the ordinary state of a WebUI session.
#
# The camera's own /ptz answers this by asking the browser where the request
# came from, and the header it reads is not among the few this script is given.
# So two tests, and the ORDER of trust matters: the second is the one that
# actually holds.
#
# 1. A Referer naming another origin is refused. Cheap, and it catches the
#    ordinary case -- but an attacker sets `Referrer-Policy: no-referrer` and
#    sends none at all, so its absence can prove nothing and must be allowed
#    (that is also every command-line caller).
#
# 2. A form's Content-Type is refused outright. This is the half that cannot be
#    sidestepped: a cross-site POST that carries no preflight is exactly a POST
#    a plain HTML form could have made, and a form can only send these three
#    types. Anything wanting another type needs a preflight, which this endpoint
#    never answers, so the browser stops it before it arrives.
#
# What still gets through is what should: this page's own fetch, which sends its
# arguments in the query string and so carries no body and no Content-Type at
# all, and a command-line POST, which carries none either.
ptz_reject_cross_site

echo "HTTP/1.1 200 OK
Content-type: text/plain; charset=UTF-8
Cache-Control: no-store
Pragma: no-cache

"

HORIZONTAL=0
VERTICAL=0
ACTION=""
DURATION_MS=""
SPEED_PCT=""
DESCRIBE=""
COMMAND=""
VALUE=""
for param in $(echo "$QUERY_STRING" | tr '&' ' '); do
	case "$param" in
		h=*) HORIZONTAL="${param#*=}" ;;
		v=*) VERTICAL="${param#*=}" ;;
		act=*) ACTION="${param#*=}" ;;
		duration_ms=*|ms=*) DURATION_MS="${param#*=}" ;;
		speed=*) SPEED_PCT="${param#*=}" ;;
		describe=*) DESCRIBE="${param#*=}" ;;
		command=*) COMMAND="${param#*=}" ;;
		value=*) VALUE="${param#*=}" ;;
	esac
done

# Small signed integers only — these become argv of a binary that drives
# hardware. The pad sends ±5; ±99 leaves room for a coarser caller. ptz_step
# can multiply that, so the gpio branch below also limits how long one move
# runs. Anything else is a step of zero, same as j/time.cgi's pattern.
echo "$HORIZONTAL" | grep -qE '^-?[0-9]{1,2}$' || HORIZONTAL=0
echo "$VERTICAL" | grep -qE '^-?[0-9]{1,2}$' || VERTICAL=0
echo "$DURATION_MS" | grep -qE '^[0-9]{1,5}$' || DURATION_MS=""
if [ -n "$DURATION_MS" ] &&
	{ [ "$DURATION_MS" -lt 1 ] || [ "$DURATION_MS" -gt 10000 ]; }; then
	DURATION_MS=""
fi
echo "$SPEED_PCT" | grep -qE '^[0-9]{1,3}$' || SPEED_PCT=""
if [ -n "$SPEED_PCT" ] &&
	{ [ "$SPEED_PCT" -lt 1 ] || [ "$SPEED_PCT" -gt 100 ]; }; then
	SPEED_PCT=""
fi

ptz_control=$(fw_printenv -n ptz_control 2>/dev/null)

service_ok=0
if [ "$ptz_control" = "motorsd" ] || [ "$ptz_control" = "anjoy" ] ||
	[ "$DESCRIBE" = 1 ] || [ -n "$COMMAND" ]; then
	if [ -x /usr/bin/motorsctl ] && [ -S /run/motorsd.sock ]; then
		motor_caps=$(/usr/bin/motorsctl --socket /run/motorsd.sock \
			'{"version":1,"id":"webui-caps","op":"capabilities"}' 2>/dev/null)
		case "$motor_caps" in *'"available":true'*) service_ok=1 ;; esac
	fi
fi

if [ "$DESCRIBE" = 1 ]; then
	[ "$service_ok" = 1 ] || {
		echo '{"version":1,"id":"webui-settings","ok":false,"error":"motor service unavailable"}'
		exit 1
	}
	exec /usr/bin/motorsctl --socket /run/motorsd.sock \
		'{"version":1,"id":"webui-settings","op":"describe"}'
fi

if [ -n "$COMMAND" ]; then
	if [ "$service_ok" != 1 ] ||
		! echo "$COMMAND" | grep -qE '^[a-z0-9]+([.][a-z0-9]+)*$'; then
		echo "Invalid or unavailable motor command."
		exit 1
	fi
	if [ "$COMMAND" = "ircut" ] && [ -x /usr/bin/af-trigger-check ]; then
		/usr/bin/af-trigger-check --ircut-event >/dev/null 2>&1 &
	fi
	if [ -n "$VALUE" ]; then
		echo "$VALUE" | grep -qE '^[A-Za-z0-9_-]{1,64}$' || {
			echo "Invalid motor command value."
			exit 1
		}
		exec /usr/bin/motorsctl --socket /run/motorsd.sock \
			"{\"version\":1,\"id\":\"webui-command\",\"op\":\"command\",\"name\":\"$COMMAND\",\"value\":\"$VALUE\"}"
	fi
	exec /usr/bin/motorsctl --socket /run/motorsd.sock \
		"{\"version\":1,\"id\":\"webui-command\",\"op\":\"command\",\"name\":\"$COMMAND\"}"
fi

# The same switch update_caminfo honours (#227): ptz_control names the
# method outright. Unset means no PTZ, same as "none" or an unknown method —
# the reporter ruled that a camera without ptz_control serves nobody, so the
# old auto-detection from gpio_motors/ptz alone is gone.
pelco_ok=0
ptz_line=""
pelco_why=""
gpio_ok=0
motor_ok=0
profile=""
case "$ptz_control" in
	# Lenses majestic itself drives: the camera holds the wire and the WebUI asks
	# it for a verb (mj_ptz). Two are Pelco-shaped serial protocols and visca is a
	# Sony VISCA zoom block's lens MCU on a UART (the N51813L); ms41908 is the
	# Panasonic MS41908M SPI stepper on the Hi3516A V100 boards, driven off the ISP
	# by the majestic-af plugin -- no tty, but the same mj_ptz relationship, so the
	# same action path serves it. gpiostep is a pan/tilt head of GPIO steppers
	# that majestic-af drives through the gpiostep kernel module, likewise, and
	# kmotor a Xiongmai V200 pan/tilt head on its motor driver (/dev/motor). This used to exec /usr/bin/btzoom(-xm), which
	# opened the tty the camera was already driving for autofocus and raced it.
	pelco-d|pelco-xm|ms41908|gpiostep|kmotor|visca|motorsd|anjoy)
		ptz_line=$(mj_ptz 2>/dev/null)
		case $? in
			0) pelco_ok=1 ;;
			3) pelco_why="This camera has no PTZ driver installed: add the majestic-af package to its firmware." ;;
			1) pelco_why="This camera reports no motorized lens." ;;
			# Could not ask is not an answer about the hardware: keep the
			# verb reachable and let the attempt report its own failure.
			*) pelco_ok=1 ;;
		esac
		[ "$pelco_ok" = 1 ] || [ "$service_ok" != 1 ] || pelco_ok=1
		;;
	gpio)
		# Binary AND a pin list (either name — the binary reads ptz_gpio
		# first, legacy gpio_motors second), mirroring update_caminfo.
		if command -v gpio-motors >/dev/null 2>&1 &&
			{ [ -n "$(fw_printenv -n ptz_gpio 2>/dev/null)" ] || [ -n "$(fw_printenv -n gpio_motors 2>/dev/null)" ]; }; then
			gpio_ok=1
		fi
		;;
	motor)
		profile=$(fw_printenv -n ptz_profile 2>/dev/null)
		[ -n "$profile" ] || profile=$(fw_printenv -n ptz 2>/dev/null)
		[ -x /usr/bin/motor ] && [ -n "$profile" ] && motor_ok=1
		;;
esac

# ptz_caps mirrors update_caminfo's sanitising: it declares which axes the
# hardware actually has (an XM zoom block accepts pan frames and ignores
# them), and the endpoint must refuse what the pad no longer draws — the
# pad is a convenience, this is the contract. Empty means every axis.
ptz_caps=""
for cap in $(fw_printenv -n ptz_caps 2>/dev/null); do
	case "$cap" in
		pan|tilt|zoom|focus|iris) ptz_caps="$ptz_caps $cap" ;;
	esac
done
# The same defaults update_caminfo applies: what majestic lists for a lens it
# drives, else pan and tilt for a gpiostep or kmotor head.
[ -z "$ptz_caps" ] && [ -n "$ptz_line" ] && ptz_caps=" $(mj_ptz_axes "$ptz_line")"
[ -z "${ptz_caps# }" ] && ptz_caps=""
case "$ptz_control" in gpiostep|kmotor) [ -n "$ptz_caps" ] || ptz_caps=" pan tilt" ;; esac

has_cap() {
	[ -z "$ptz_caps" ] && return 0
	case " $ptz_caps " in *" $1 "*) return 0 ;; esac
	return 1
}

# The verb is matched against the closed list, never passed through. majestic
# validates it too — the word becomes a frame on a wire, and it refuses
# anything not in its own table — but this endpoint must not be the layer that
# relies on that. (day/night exist on the Pelco-D wire but are lens
# maintenance, not viewing controls: reachable by name through majestic, never
# from here.) Both Pelco variants take the same nine verbs, which is why one
# pad serves them both.
# Is majestic's autofocus engine switched on?
#
# Asked separately from the rest of the gate so that "the camera did not
# answer" cannot arrive at the operator as "Autofocus not available on this
# camera." -- a confident statement about the hardware, drawn from a request
# that failed. A camera that cannot be asked keeps the button and lets the
# attempt report its own failure; only a camera that answered and said no
# withdraws it.
af_configured() {
	_af=$(mj_cfg ptz.enabled)
	case $? in
		0) [ "$_af" = "true" ] ;;
		1) return 1 ;;
		*) return 0 ;;
	esac
}

af_enabled() {
	# The same three gates the pad's af_support carries: a usable backend
	# (unset/none ptz_control keeps every PTZ procedure inactive, the #227
	# ruling — the engine drives a motor this camera must actually have),
	# the focus axis, and majestic's engine turned on.
	{ [ "$pelco_ok" = 1 ] || [ "$gpio_ok" = 1 ] || [ "$motor_ok" = 1 ]; } &&
		has_cap focus &&
		af_configured
}

if [ -n "$ACTION" ]; then
	# Autofocus is majestic's engine, not a pelco verb: the daemon reads the
	# ISP's focus statistic and drives the same motor it drives for the pad.
	# The request stays open while the pass runs — request lifetime is how the
	# pad paces itself — but the trigger answers immediately, so a poll loop
	# stands in for the pass's duration.
	if [ "$ACTION" = "af" ]; then
		if ! af_enabled; then
			echo "Autofocus not available on this camera."
			exit 1
		fi
		r=$(curl -s -m 2 "http://127.0.0.1/autofocus")
		case "$r" in
			# `restarted` is what the engine answers when this trigger
			# preempted a pass that was already running and re-armed it —
			# a second press, which is a legitimate "the scene changed, go
			# again". It was missing here, so the one case where autofocus
			# had most obviously just started was reported as a camera that
			# never answered.
			started|restarted|busy) ;;
			*)
				# A transport failure is not a pass: say so and fail, or the
				# pad reads a dead engine as instant success.
				echo "Autofocus: engine did not answer."
				exit 1
				;;
		esac
		# Hold the request while the pass runs — request lifetime is how the
		# pad paces itself. An empty poll is a transport blip and is retried
		# inside the same budget, never read as completion: releasing early
		# would let a held button fire again while the engine owns the port.
		i=0
		s="running"
		while [ $i -lt 60 ]; do
			sleep 1
			s=$(curl -s -m 2 "http://127.0.0.1/autofocus/status")
			case "$s" in
				running|"") i=$((i + 1)) ;;
				*) break ;;
			esac
		done
		echo "Autofocus: ${s:-unknown}"
		case "$s" in
			done*) exit 0 ;;
			*) exit 1 ;;
		esac
	fi
	if [ "$pelco_ok" = 1 ]; then
		case "$ACTION" in
			up|down|left|right|stop|wide|tele|near|far|open|close)
				# stop is always allowed — a caps change must never take
				# away the one verb that halts a motor already moving.
				case "$ACTION" in
					wide|tele) has_cap zoom || ACTION="" ;;
					near|far) has_cap focus || ACTION="" ;;
					open|close)
						case " $ptz_caps " in
							*" iris "*) ;;
							*) [ "$ptz_control" = "motorsd" ] || [ "$ptz_control" = "anjoy" ] || ACTION="" ;;
						esac
						;;
					up|down) has_cap tilt || ACTION="" ;;
					left|right) has_cap pan || ACTION="" ;;
				esac
				if [ -z "$ACTION" ]; then
					echo "Not supported by this camera's PTZ."
					exit 1
				fi
				# One request per press, and one more every quarter second
				# while the button is held: each re-arms the camera's own
				# auto-stop deadline, so the motor runs continuously and
				# stops by itself if the release never arrives. The
				# follow-up focus after a zoom is booked inside majestic
				# now -- it knows when the operator stopped driving, which
				# is what the old ?settle call was trying to guess from a
				# lock file.
				if [ -n "$SPEED_PCT" ] && [ "$service_ok" = 1 ] && [ -x /usr/bin/motors-cli ] &&
					{ [ "$ACTION" = "up" ] || [ "$ACTION" = "down" ] || [ "$ACTION" = "left" ] || [ "$ACTION" = "right" ]; }; then
					PELCO_MAX_SPEED=63
					pelco_spd=$(( (SPEED_PCT * PELCO_MAX_SPEED + 50) / 100 ))
					[ "$pelco_spd" -lt 1 ] && pelco_spd=1
					[ "$pelco_spd" -gt "$PELCO_MAX_SPEED" ] && pelco_spd="$PELCO_MAX_SPEED"
					/usr/bin/motors-cli --socket /run/motorsd.sock --speed "$pelco_spd" "$ACTION" "${DURATION_MS:-250}"
					exit $?
				fi
				if [ -n "$DURATION_MS" ] && [ "$ACTION" != "stop" ]; then
					out=$(mj_ptz "$ACTION:$DURATION_MS")
					rc=$?
					if [ "$rc" -ne 0 ] && [ "$service_ok" != 1 ]; then
						out=$(mj_ptz "$ACTION")
						rc=$?
					fi
				else
					out=$(mj_ptz "$ACTION")
					rc=$?
				fi
				if { [ "$rc" -ne 0 ] || [ "$out" = "unavailable" ]; } &&
					[ "$service_ok" = 1 ] && [ -x /usr/bin/motors-cli ]; then
					/usr/bin/motors-cli --socket /run/motorsd.sock "$ACTION" "$DURATION_MS"
					exit $?
				fi
				[ -n "$out" ] && echo "$out"
				exit $rc
				;;
		esac
		echo "Unknown PTZ action."
		exit 1
	fi
	echo "${pelco_why:-Pelco PTZ not available on this device.}"
	exit 1
fi

# The stepped backends take magnitudes, so a missing axis zeroes its
# component rather than refusing the request whole.
has_cap pan || HORIZONTAL=0
has_cap tilt || VERTICAL=0

if [ "$gpio_ok" = 1 ]; then
	# The pad's centre button asks for no movement. A board whose head has no
	# end switches can still centre it, and says how in /usr/sbin/ptz-home.
	# The query is compared as sent: a value zeroed above must not count.
	# Its output is dropped: a move it leaves running in the background would
	# hold this reply open, and the pad takes no press until the reply ends.
	if [ "$QUERY_STRING" = "h=0&v=0" ] && [ -x /usr/sbin/ptz-home ]; then
		/usr/sbin/ptz-home >/dev/null 2>&1
		exit $?
	fi
	# How far and how fast a press moves is a property of the gearbox: the pad's
	# five steps at 10 ms barely turn a high-reduction head. ptz_step multiplies
	# the steps asked for, ptz_step_delay is the milliseconds per micro-step.
	step=$(fw_printenv -n ptz_step 2>/dev/null)
	case "$step" in [1-9]|[1-9][0-9]) ;; *) step=1 ;; esac
	delay=$(fw_printenv -n ptz_step_delay 2>/dev/null)
	case "$delay" in [1-9]|[1-9][0-9]) ;; *) delay=10 ;; esac
	# Shell arithmetic reads a leading zero as octal and stops at 08.
	HORIZONTAL=$(echo "$HORIZONTAL" | sed 's/^\(-\{0,1\}\)0\([0-9]\)/\1\2/')
	VERTICAL=$(echo "$VERTICAL" | sed 's/^\(-\{0,1\}\)0\([0-9]\)/\1\2/')
	HORIZONTAL=$((HORIZONTAL * step))
	VERTICAL=$((VERTICAL * step))
	# The pad gives up on a request after 8 s and accepts the next press, and a
	# second gpio-motors on top of a running one can hang GPIO until a reboot
	# (OpenIPC/firmware#3350). So a move gets 5 s, pan and tilt together, and a
	# longer one is shortened on both axes. A step is eight micro-steps. Each
	# takes longer than its delay: about half a millisecond more, and where the
	# kernel's timer is one 10 ms tick, a delay of 3 or more ends on the tick
	# after it.
	if [ "$delay" -lt 3 ]; then
		micro=$((delay + 1))
	else
		micro=$(((delay / 10 + 1) * 10))
	fi
	most=$((5000 / (8 * micro)))
	total=$((${HORIZONTAL#-} + ${VERTICAL#-}))
	if [ "$total" -gt "$most" ]; then
		HORIZONTAL=$((HORIZONTAL * most / total))
		VERTICAL=$((VERTICAL * most / total))
	fi
	gpio-motors "$HORIZONTAL" "$VERTICAL" "$delay"
	exit $?
fi

if [ "$motor_ok" = 1 ]; then
	/usr/bin/motor "$profile" "$HORIZONTAL" "$VERTICAL"
	exit $?
fi

echo "PTZ not available on this device."
exit 1
