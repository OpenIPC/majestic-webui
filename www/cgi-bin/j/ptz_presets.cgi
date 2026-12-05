#!/bin/sh
# CGI endpoint for Named PTZ & Focus Presets
# Stores presets in /etc/ptz_presets.tsv:
#   id|name|mag|run_af|zoom_restore|pan_ms|tilt_ms
# Tracks dead-reckoned open-loop pan/tilt position in /tmp/ptz_pos.conf.
# /etc/ptz_pos.conf, which is flash, is written only at the end of a
# deliberate move (a preset arrival, Zero, Calibrate, Home) and by
# act=persist, which the Live page sends once the pad has been idle: a
# write per pad move would wear the flash for nothing a reboot needs.

. "$(dirname "$0")/../p/ptz_common.sh"

PRESETS_FILE="/etc/ptz_presets.tsv"
BOOT_HOME_FILE="/etc/ptz_boot_home"
MAP_BG_FILE="/tmp/ptz_map_bg.jpg"
HOME_REF_FILE="/tmp/ptz_home_ref.jpg"
BL_REF_FILE="/tmp/ptz_bl_ref.jpg"
TR_REF_FILE="/tmp/ptz_tr_ref.jpg"

ref_file_for() {
	case "$1" in
		bl) echo "$BL_REF_FILE" ;;
		tr) echo "$TR_REF_FILE" ;;
		*)  echo "$HOME_REF_FILE" ;;
	esac
}

if [ ! -f "$PRESETS_FILE" ]; then
	touch "$PRESETS_FILE" 2>/dev/null
fi

read_boot_home() {
	if [ -f "$BOOT_HOME_FILE" ]; then
		bh=$(tr -cd '0-9' < "$BOOT_HOME_FILE" 2>/dev/null)
		if [ -n "$bh" ] && grep -q "^${bh}|" "$PRESETS_FILE" 2>/dev/null; then
			echo "$bh"
			return
		fi
	fi
	echo "null"
}

urldecode() {
	printf '%b' "$(echo "$1" | sed 's/+/ /g; s/%\([0-9A-Fa-f][0-9A-Fa-f]\)/\\x\1/g')"
}

get_current_mag() {
	z=""
	if [ -x /usr/bin/motorsctl ] && [ -S /run/motorsd.sock ]; then
		z=$(/usr/bin/motorsctl --socket /run/motorsd.sock '{"version":1,"id":"mag","op":"status"}' 2>/dev/null | sed -n 's/.*"zoom_magnification":[[:space:]]*\([0-9.]*\).*/\1/p')
	fi
	if [ -z "$z" ] && [ -f /etc/majestic-af.zoom ]; then
		z=$(head -n 1 /etc/majestic-af.zoom 2>/dev/null | tr -d '\r\n ')
	fi
	case "$z" in
		''|*[!0-9.]*) echo "" ;;
		*) echo "$z" ;;
	esac
}

motor_service_ready() {
	[ -x /usr/bin/motors-cli ] && [ -x /usr/bin/motorsctl ] && [ -S /run/motorsd.sock ]
}

restore_zoom_and_af() {
	target_mag="$1"
	run_af="$2"
	zoom_restore="$3"
	dpan="$4"
	dtilt="$5"
	dfocus="$6"

	/usr/bin/motorsctl --socket /run/motorsd.sock \
		'{"version":1,"id":"preempt-af","op":"acquire","axis":"focus","role":"manual","lease_ms":50}' >/dev/null 2>&1 || true
	/usr/bin/motors-cli --socket /run/motorsd.sock stop >/dev/null 2>&1
	usleep 120000 2>/dev/null || true

	# 1-2. Drive Pan and Tilt deltas (diagonally when both >= 30ms)
	if [ -n "$dpan" ] || [ -n "$dtilt" ]; then
		ptz_drive_pan_tilt_ms "${dpan:-0}" "${dtilt:-0}" automation || return 1
	fi

	# 3. Closed-loop optical zoom restoration
	if [ "$zoom_restore" = "1" ] && [ -n "$target_mag" ] && [ "$target_mag" != "null" ]; then
		step=0
		prev_mag=""
		stall=0
		while [ "$step" -lt 30 ]; do
			[ -f /tmp/ptz_job.cancel ] && return 1
			cur_mag=$(get_current_mag)
			[ -n "$cur_mag" ] || break
			if [ "$cur_mag" = "$prev_mag" ]; then
				stall=$((stall + 1))
				[ "$stall" -ge 6 ] && break
			else
				stall=0
			fi
			prev_mag="$cur_mag"

			cmd=$(awk -v cur="$cur_mag" -v tgt="$target_mag" -v stall="$stall" 'BEGIN {
				diff = tgt - cur;
				adiff = (diff < 0) ? -diff : diff;
				if (tgt <= 1.15) {
					if (cur <= 1.15) { print "done 0"; exit; }
				} else {
					tol = (tgt > 15.0) ? 0.8 : 0.4;
					if (adiff < tol) { print "done 0"; exit; }
				}
				dir = (diff > 0) ? "tele" : "wide";
				rate = (cur < 6.0 || tgt < 6.0) ? 250 : ((cur < 15.0 || tgt < 15.0) ? 140 : 60);
				ms = int(adiff * rate * (1.0 + stall * 0.5));
				min_ms = (tgt <= 1.15 && cur > 1.5) ? 450 : 200;
				if (ms < min_ms) ms = min_ms;
				if (ms > 2500) ms = 2500;
				print dir " " ms;
			}')
			zdir="${cmd%% *}"
			zms="${cmd#* }"
			if [ "$zdir" = "done" ] || [ -z "$zdir" ]; then
				break
			fi
			/usr/bin/motors-cli --socket /run/motorsd.sock --role automation "$zdir" "$zms" >/dev/null 2>&1 || return 1
			usleep 200000 2>/dev/null || sleep 1
			step=$((step + 1))
		done
	fi

	# 4. Drive Focus delta if saved
	if [ -n "$dfocus" ] && [ "$dfocus" -ne 0 ] 2>/dev/null; then
		if [ "$dfocus" -gt 0 ]; then
			fdir="far"
			fabs="$dfocus"
		else
			fdir="near"
			fabs=$((0 - dfocus))
		fi
		if [ "$fabs" -ge 30 ]; then
			ptz_drive_axis_ms "$fdir" "$fabs" automation || return 1
			usleep 120000 2>/dev/null || true
		fi
	fi
	return 0
}

json_escape() {
	printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g; s/	/ /g' | tr -d '\r\n'
}

ptz_read_live_pos() {
	ptz_read_pos
	LIVE_MOVING=0
	LIVE_DP=0
	LIVE_DT=0
	if [ -f /tmp/ptz_live.conf ]; then
		BASE_PAN="$PAN_MS"
		BASE_TILT="$TILT_MS"
		BASE_FOCUS="$FOCUS_MS"
		DP=0; DT=0; DF=0; START_MS=0; END_MS=0; MOVING=0
		. /tmp/ptz_live.conf 2>/dev/null
		NOW_MS=$(ptz_now_ms)
		case "$NOW_MS" in ''|*[!0-9]*) NOW_MS=0 ;; esac
		case "$START_MS" in ''|*[!0-9]*) START_MS=0 ;; esac
		case "$END_MS" in ''|*[!0-9]*) END_MS=0 ;; esac
		case "$DP" in ''|*[!0-9-]*) DP=0 ;; esac
		case "$DT" in ''|*[!0-9-]*) DT=0 ;; esac
		case "$DF" in ''|*[!0-9-]*) DF=0 ;; esac
		CLAMPED="$NOW_MS"
		[ "$END_MS" -gt 0 ] && [ "$NOW_MS" -gt "$END_MS" ] && CLAMPED="$END_MS"
		ELAPSED=0
		[ "$CLAMPED" -gt "$START_MS" ] && ELAPSED=$((CLAMPED - START_MS))
		PAN_MS=$((BASE_PAN + DP * ELAPSED))
		TILT_MS=$((BASE_TILT + DT * ELAPSED))
		FOCUS_MS=$((BASE_FOCUS + DF * ELAPSED))
		if [ "$MOVING" = "1" ] && [ "$NOW_MS" -lt "$END_MS" ]; then
			LIVE_MOVING=1
			LIVE_DP="$DP"
			LIVE_DT="$DT"
		fi
	fi
}

# $2 = 1 marks the reply as a move that did not complete: the list and the
# tracked position are still current, so the page refreshes from them, but
# the caller must not treat it as an arrival.
emit_list() {
	extra_msg="$1"
	failed="${2:-0}"
	cur_mag=$(get_current_mag)
	ptz_read_live_pos
	ptz_read_limits
	lim_sup_bool="false"; [ "$LIMITS_SUPPORTED" = "1" ] && lim_sup_bool="true"
	pos_tr_bool="true"; [ "$POS_TRUSTED" = "0" ] && pos_tr_bool="false"
	pan_lim_bool="false"; [ "$PAN_LIMIT_ENABLED" = "1" ] && pan_lim_bool="true"
	tilt_lim_bool="false"; [ "$TILT_LIMIT_ENABLED" = "1" ] && tilt_lim_bool="true"
	hpan_lim_bool="false"; [ "$HARD_PAN_ENABLED" = "1" ] && hpan_lim_bool="true"
	htilt_lim_bool="false"; [ "$HARD_TILT_ENABLED" = "1" ] && htilt_lim_bool="true"
	boot_home=$(read_boot_home)
	has_bg="false"
	[ -s "$MAP_BG_FILE" ] && has_bg="true"
	has_href="false"
	[ -s "$HOME_REF_FILE" ] && has_href="true"
	has_blref="false"
	[ -s "$BL_REF_FILE" ] && has_blref="true"
	has_trref="false"
	[ -s "$TR_REF_FILE" ] && has_trref="true"
	printf '{"ok":true,"current_mag":%s,"pan_ms":%s,"tilt_ms":%s,"focus_ms":%s,"boot_home":%s,"has_map_bg":%s,"refs":{"home":%s,"bl":%s,"tr":%s},"limits_supported":%s,"pos_trusted":%s,"limits":{"pan_enabled":%s,"pan_min_ms":%s,"pan_max_ms":%s,"tilt_enabled":%s,"tilt_min_ms":%s,"tilt_max_ms":%s,"hard_pan_enabled":%s,"hard_pan_min_ms":%s,"hard_pan_max_ms":%s,"hard_tilt_enabled":%s,"hard_tilt_min_ms":%s,"hard_tilt_max_ms":%s}' \
		"${cur_mag:-null}" "$PAN_MS" "$TILT_MS" "$FOCUS_MS" "$boot_home" "$has_bg" "$has_href" "$has_blref" "$has_trref" "$lim_sup_bool" "$pos_tr_bool" \
		"$pan_lim_bool" "$PAN_MIN_MS" "$PAN_MAX_MS" "$tilt_lim_bool" "$TILT_MIN_MS" "$TILT_MAX_MS" \
		"$hpan_lim_bool" "$HARD_PAN_MIN_MS" "$HARD_PAN_MAX_MS" "$htilt_lim_bool" "$HARD_TILT_MIN_MS" "$HARD_TILT_MAX_MS"
	[ "$failed" = "1" ] && printf ',"failed":true'
	if [ -n "$extra_msg" ]; then
		esc_msg=$(json_escape "$extra_msg")
		printf ',"message":"%s"' "$esc_msg"
	fi
	printf ',"presets":['
	first=1
	if [ -f "$PRESETS_FILE" ]; then
		while IFS='|' read -r pid pname pmag paf pzoom ppan ptilt pfocus; do
			# Every field is printed into JSON unquoted but the name, so each
			# is held to its shape here, whatever the file says.
			case "$pid" in '' | *[!0-9]*) continue ;; esac
			case "$pmag" in "" | *[!0-9.]* | *.*.* | .* | *.) pmag="null" ;; esac
			case "$paf" in 0 | 1) ;; *) paf="1" ;; esac
			case "$pzoom" in 0 | 1) ;; *) pzoom="1" ;; esac
			case "$ppan" in ''|*[!0-9-]*) ppan=0 ;; esac
			case "$ptilt" in ''|*[!0-9-]*) ptilt=0 ;; esac
			case "$pfocus" in ''|*[!0-9-]*) pfocus="null" ;; esac
			esc_name=$(json_escape "$pname")
			if [ "$first" -eq 0 ]; then
				printf ','
			fi
			first=0
			printf '{"id":%s,"name":"%s","mag":%s,"run_af":%s,"zoom_restore":%s,"pan_ms":%s,"tilt_ms":%s,"focus_ms":%s}' \
				"$pid" "$esc_name" "$pmag" "$paf" "$pzoom" "$ppan" "$ptilt" "$pfocus"
		done < "$PRESETS_FILE"
	fi
	printf ']}\n'
}

RAW_QS="$QUERY_STRING"
if [ "$REQUEST_METHOD" = "POST" ] && [ "${CONTENT_LENGTH:-0}" -gt 0 ] 2>/dev/null; then
	BODY=$(dd bs=1 count="$CONTENT_LENGTH" 2>/dev/null)
	if [ -n "$BODY" ]; then
		RAW_QS="${RAW_QS}&${BODY}"
	fi
fi

ACT="list"
ID=""
NAME=""
DIR=""
RUN_AF="1"
ZOOM_RESTORE="1"
IN_PAN=""
IN_TILT=""
IN_FOCUS=""
IN_MAG=""
PERSIST="0"
LIMIT_MODE=""
LIMIT_SCOPE="soft"
REF_KEY="home"
IN_SPEED="0"
IN_PAN_EN=""
IN_PAN_MIN=""
IN_PAN_MAX=""
IN_TILT_EN=""
IN_TILT_MIN=""
IN_TILT_MAX=""
IN_HPAN_EN=""
IN_HPAN_MIN=""
IN_HPAN_MAX=""
IN_HTILT_EN=""
IN_HTILT_MIN=""
IN_HTILT_MAX=""

for param in $(echo "$RAW_QS" | tr '&' ' '); do
	case "$param" in
		act=*) ACT="${param#*=}" ;;
		id=*) ID=$(echo "${param#*=}" | tr -cd '0-9') ;;
		name=*) NAME=$(urldecode "${param#*=}") ;;
		dir=*) DIR=$(echo "${param#*=}" | tr -cd 'a-z') ;;
		run_af=*) RUN_AF=$(echo "${param#*=}" | tr -cd '0-1') ;;
		zoom_restore=*) ZOOM_RESTORE=$(echo "${param#*=}" | tr -cd '0-1') ;;
		pan_ms=*) IN_PAN=$(ptz_sanitize_int "${param#*=}" "") ;;
		tilt_ms=*) IN_TILT=$(ptz_sanitize_int "${param#*=}" "") ;;
		focus_ms=*) IN_FOCUS=$(ptz_sanitize_int "${param#*=}" "") ;;
		mag=*) IN_MAG=$(echo "${param#*=}" | tr -cd '0-9.') ;;
		persist=1) PERSIST="1" ;;
		limit_mode=*) LIMIT_MODE=$(echo "${param#*=}" | tr -cd 'a-z_') ;;
		limit_scope=*) LIMIT_SCOPE=$(echo "${param#*=}" | tr -cd 'a-z') ;;
		ref=*) REF_KEY=$(echo "${param#*=}" | tr -cd 'a-z') ;;
		pan_enabled=*) IN_PAN_EN=$(echo "${param#*=}" | tr -cd '0-1') ;;
		pan_min_ms=*) IN_PAN_MIN=$(ptz_sanitize_int "${param#*=}" "") ;;
		pan_max_ms=*) IN_PAN_MAX=$(ptz_sanitize_int "${param#*=}" "") ;;
		tilt_enabled=*) IN_TILT_EN=$(echo "${param#*=}" | tr -cd '0-1') ;;
		tilt_min_ms=*) IN_TILT_MIN=$(ptz_sanitize_int "${param#*=}" "") ;;
		tilt_max_ms=*) IN_TILT_MAX=$(ptz_sanitize_int "${param#*=}" "") ;;
		hard_pan_enabled=*) IN_HPAN_EN=$(echo "${param#*=}" | tr -cd '0-1') ;;
		hard_pan_min_ms=*) IN_HPAN_MIN=$(ptz_sanitize_int "${param#*=}" "") ;;
		hard_pan_max_ms=*) IN_HPAN_MAX=$(ptz_sanitize_int "${param#*=}" "") ;;
		hard_tilt_enabled=*) IN_HTILT_EN=$(echo "${param#*=}" | tr -cd '0-1') ;;
		hard_tilt_min_ms=*) IN_HTILT_MIN=$(ptz_sanitize_int "${param#*=}" "") ;;
		hard_tilt_max_ms=*) IN_HTILT_MAX=$(ptz_sanitize_int "${param#*=}" "") ;;
	esac
done

if [ "$ACT" = "map_bg" ] || [ "$ACT" = "home_ref" ] || [ "$ACT" = "get_ref" ]; then
	_img="$MAP_BG_FILE"
	[ "$ACT" = "home_ref" ] && _img="$HOME_REF_FILE"
	[ "$ACT" = "get_ref" ] && _img=$(ref_file_for "$REF_KEY")
	if [ -s "$_img" ]; then
		echo "HTTP/1.1 200 OK"
		echo "Content-Type: image/jpeg"
		echo "Cache-Control: no-store"
		echo ""
		cat "$_img"
	else
		echo "HTTP/1.1 404 Not Found"
		echo "Content-Type: text/plain"
		echo ""
		echo "No reference image"
	fi
	exit 0
fi

if [ "$ACT" != "list" ] && [ "$ACT" != "pos" ] && [ "$REQUEST_METHOD" != "POST" ]; then
	echo "HTTP/1.1 405 Method Not Allowed"
	echo "Allow: POST"
	echo "Content-Type: application/json"
	echo "Cache-Control: no-store"
	echo ""
	echo '{"ok":false,"error":"Use POST for preset actions"}'
	exit 1
fi

[ "$REQUEST_METHOD" = "POST" ] && ptz_reject_cross_site

echo "HTTP/1.1 200 OK"
echo "Content-Type: application/json"
echo "Cache-Control: no-store, no-cache, must-revalidate"
echo ""

acquire_ptz_lock() {
	ptz_acquire_lock
}

# For an action that rewrites the presets or the tracked position: it must
# not run under a preset move, which ends by writing a position computed in
# the frame it started in.
need_ptz_lock() {
	if ! acquire_ptz_lock; then
		echo '{"ok":false,"error":"Another PTZ move is in progress"}'
		exit 0
	fi
	trap 'if [ "$(cat /tmp/ptz_job.lock/pid 2>/dev/null)" = "$$" ]; then rm -rf /tmp/ptz_job.lock 2>/dev/null || true; fi' EXIT
}

upsert_preset_row() {
	target_id="$1"
	new_row="$2"
	# Through the environment, not -v: awk -v processes escapes, so a `\n` in
	# a preset name became a newline -- a second row of the caller's making,
	# with an id that reached the page as markup.
	ID_="$target_id" ROW_="$new_row" awk '
		BEGIN { done = 0; id = ENVIRON["ID_"]; row = ENVIRON["ROW_"] }
		/^[[:space:]]*$/ { next }
		{
			split($0, f, "|")
			if (f[1] == id) {
				if (!done) { print row; done = 1 }
			} else {
				print $0
			}
		}
		END { if (!done) print row }
	' "$PRESETS_FILE" > "${PRESETS_FILE}.tmp" && mv "${PRESETS_FILE}.tmp" "$PRESETS_FILE"
}

case "$ACT" in
	save)
		if [ -z "$ID" ] || [ "$ID" -lt 1 ] || [ "$ID" -gt 32 ]; then
			echo '{"ok":false,"error":"Preset ID must be between 1 and 32"}'
			exit 0
		fi
		CLEAN_NAME=$(printf '%s' "$NAME" | tr '\t\r\n|' '    ' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//' | cut -c1-32)
		[ -z "$CLEAN_NAME" ] && CLEAN_NAME="Preset $ID"
		[ -z "$RUN_AF" ] && RUN_AF="1"
		[ -z "$ZOOM_RESTORE" ] && ZOOM_RESTORE="1"

		CUR_MAG=$(get_current_mag)
		if [ -n "$IN_MAG" ]; then
			case "$IN_MAG" in
				*[!0-9.]*|.*|*.|*.*.*) ;;
				[0-9]*) CUR_MAG="$IN_MAG" ;;
			esac
		fi
		ptz_read_pos || { echo '{"ok":false,"error":"Failed to read current position"}'; exit 0; }
		SAVE_PAN="$PAN_MS"
		SAVE_TILT="$TILT_MS"
		SAVE_FOCUS="$FOCUS_MS"
		if [ -n "$IN_PAN" ]; then
			case "$IN_PAN" in ''|*[!0-9-]*) ;; *) SAVE_PAN="$IN_PAN" ;; esac
		fi
		if [ -n "$IN_TILT" ]; then
			case "$IN_TILT" in ''|*[!0-9-]*) ;; *) SAVE_TILT="$IN_TILT" ;; esac
		fi
		if [ -n "$IN_FOCUS" ]; then
			case "$IN_FOCUS" in ''|*[!0-9-]*) ;; *) SAVE_FOCUS="$IN_FOCUS" ;; esac
		fi

		upsert_preset_row "$ID" "${ID}|${CLEAN_NAME}|${CUR_MAG}|${RUN_AF}|${ZOOM_RESTORE}|${SAVE_PAN}|${SAVE_TILT}|${SAVE_FOCUS}"

		emit_list "Saved '${CLEAN_NAME}' (Pan ${SAVE_PAN}ms, Tilt ${SAVE_TILT}ms, Focus ${SAVE_FOCUS}ms, Zoom ${CUR_MAG:-unknown}x)"
		;;

	rename)
		if [ -z "$ID" ] || [ "$ID" -lt 1 ] || [ "$ID" -gt 32 ]; then
			echo '{"ok":false,"error":"Invalid preset ID"}'
			exit 0
		fi
		ROW=$(grep "^${ID}|" "$PRESETS_FILE" | head -n 1)
		if [ -z "$ROW" ]; then
			echo '{"ok":false,"error":"Preset not found"}'
			exit 0
		fi
		CLEAN_NAME=$(printf '%s' "$NAME" | tr '\t\r\n|' '    ' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//' | cut -c1-32)
		if [ -z "$CLEAN_NAME" ]; then
			echo '{"ok":false,"error":"Preset name cannot be empty"}'
			exit 0
		fi
		IFS='|' read -r pid pname pmag paf pzoom ppan ptilt pfocus <<EOF
$ROW
EOF
		upsert_preset_row "$ID" "${pid}|${CLEAN_NAME}|${pmag}|${paf}|${pzoom:-1}|${ppan}|${ptilt}|${pfocus}"
		emit_list "Renamed preset #${ID} to '${CLEAN_NAME}'"
		;;

	move)
		if [ -z "$ID" ] || [ "$ID" -lt 1 ] || [ "$ID" -gt 32 ]; then
			echo '{"ok":false,"error":"Invalid preset ID"}'
			exit 0
		fi
		if [ "$DIR" != "up" ] && [ "$DIR" != "down" ]; then
			echo '{"ok":false,"error":"Invalid move direction"}'
			exit 0
		fi
		awk -v id="$ID" -v dir="$DIR" '
			/^[[:space:]]*$/ { next }
			{ lines[++n] = $0; split($0, f, "|"); ids[n] = f[1] }
			END {
				for (i = 1; i <= n; i++) {
					if (ids[i] == id) {
						j = (dir == "up") ? i - 1 : i + 1
						if (j >= 1 && j <= n) {
							tmp = lines[i]; lines[i] = lines[j]; lines[j] = tmp
						}
						break
					}
				}
				for (i = 1; i <= n; i++) print lines[i]
			}
		' "$PRESETS_FILE" > "${PRESETS_FILE}.tmp" && mv "${PRESETS_FILE}.tmp" "$PRESETS_FILE"
		emit_list ""
		;;

	zero)
		need_ptz_lock
		ptz_read_pos || { echo '{"ok":false,"error":"Failed to read current position"}'; exit 0; }
		ptz_read_limits
		_shifted_lim=0
		if [ "$LIMITS_SUPPORTED" = "1" ] && { [ "$PAN_LIMIT_ENABLED" = "1" ] || [ "$TILT_LIMIT_ENABLED" = "1" ] || [ "$PAN_MIN_MS" -ne 0 ] || [ "$PAN_MAX_MS" -ne 0 ] || [ "$TILT_MIN_MS" -ne 0 ] || [ "$TILT_MAX_MS" -ne 0 ] || [ "$HARD_PAN_ENABLED" = "1" ] || [ "$HARD_TILT_ENABLED" = "1" ] || [ "$HARD_PAN_MIN_MS" -ne 0 ] || [ "$HARD_PAN_MAX_MS" -ne 0 ] || [ "$HARD_TILT_MIN_MS" -ne 0 ] || [ "$HARD_TILT_MAX_MS" -ne 0 ]; }; then
			if ! ptz_write_limits "$PAN_LIMIT_ENABLED" $((PAN_MIN_MS - PAN_MS)) $((PAN_MAX_MS - PAN_MS)) "$TILT_LIMIT_ENABLED" $((TILT_MIN_MS - TILT_MS)) $((TILT_MAX_MS - TILT_MS)) \
				"$HARD_PAN_ENABLED" $((HARD_PAN_MIN_MS - PAN_MS)) $((HARD_PAN_MAX_MS - PAN_MS)) "$HARD_TILT_ENABLED" $((HARD_TILT_MIN_MS - TILT_MS)) $((HARD_TILT_MAX_MS - TILT_MS)); then
				echo '{"ok":false,"error":"Failed to shift limits to new Origin"}'
				exit 0
			fi
			_shifted_lim=1
		fi
		if ! ptz_write_pos 0 0 0 1; then
			[ "$_shifted_lim" = "1" ] && ptz_write_limits "$PAN_LIMIT_ENABLED" "$PAN_MIN_MS" "$PAN_MAX_MS" "$TILT_LIMIT_ENABLED" "$TILT_MIN_MS" "$TILT_MAX_MS" \
				"$HARD_PAN_ENABLED" "$HARD_PAN_MIN_MS" "$HARD_PAN_MAX_MS" "$HARD_TILT_ENABLED" "$HARD_TILT_MIN_MS" "$HARD_TILT_MAX_MS" >/dev/null 2>&1 || true
			echo '{"ok":false,"error":"Failed to re-anchor position"}'
			exit 0
		fi
		if [ -f "$PRESETS_FILE" ] && { [ "$PAN_MS" -ne 0 ] || [ "$TILT_MS" -ne 0 ] || [ "$FOCUS_MS" -ne 0 ]; }; then
			if ! awk -F'|' -v OFS='|' -v dp="$PAN_MS" -v dt="$TILT_MS" -v df="$FOCUS_MS" '
				/^[[:space:]]*$/ { next }
				{
					$6 = ($6 + 0) - dp
					$7 = ($7 + 0) - dt
					if ($8 != "" && $8 != "null") $8 = ($8 + 0) - df
					print $0
				}
			' "$PRESETS_FILE" > "${PRESETS_FILE}.tmp" || ! mv "${PRESETS_FILE}.tmp" "$PRESETS_FILE"; then
				rm -f "${PRESETS_FILE}.tmp" 2>/dev/null || true
				echo '{"ok":false,"error":"Origin updated, but failed to shift saved presets"}'
				exit 0
			fi
		fi
		emit_list "Current camera direction set as new Origin (0, 0, 0); saved presets shifted to match"
		;;

	set_limits)
		need_ptz_lock
		ptz_read_limits
		[ "$LIMITS_SUPPORTED" = "1" ] || { echo '{"ok":false,"error":"Limits require motorsd"}'; exit 0; }
		[ "$POS_TRUSTED" = "0" ] && { echo '{"ok":false,"error":"Position unknown since preset/raw move; Sync or Set Origin first"}'; exit 0; }
		ptz_read_pos || { echo '{"ok":false,"error":"Failed to read current position"}'; exit 0; }
		_old_hpmin="$HARD_PAN_MIN_MS"; _old_hpmax="$HARD_PAN_MAX_MS"
		_old_htmin="$HARD_TILT_MIN_MS"; _old_htmax="$HARD_TILT_MAX_MS"
		_old_pmin="$PAN_MIN_MS"; _old_pmax="$PAN_MAX_MS"
		_old_tmin="$TILT_MIN_MS"; _old_tmax="$TILT_MAX_MS"
		_msg="End-stops updated"
		if [ "$LIMIT_MODE" = "clear_hard" ]; then
			HARD_PAN_ENABLED=0; HARD_PAN_MIN_MS=0; HARD_PAN_MAX_MS=0
			HARD_TILT_ENABLED=0; HARD_TILT_MIN_MS=0; HARD_TILT_MAX_MS=0
			_msg="Hard end-stops cleared"
		elif [ "$LIMIT_SCOPE" = "hard" ]; then
			case "$LIMIT_MODE" in
				mark_pan_min)
					HARD_PAN_MIN_MS="$PAN_MS"
					[ "$HARD_PAN_MAX_MS" -le "$HARD_PAN_MIN_MS" ] && HARD_PAN_ENABLED=0
					_msg="Hard Left stop set to ${HARD_PAN_MIN_MS}ms"
					;;
				mark_pan_max)
					HARD_PAN_MAX_MS="$PAN_MS"
					[ "$HARD_PAN_MAX_MS" -le "$HARD_PAN_MIN_MS" ] && HARD_PAN_ENABLED=0
					_msg="Hard Right stop set to ${HARD_PAN_MAX_MS}ms"
					;;
				mark_tilt_min)
					HARD_TILT_MIN_MS="$TILT_MS"
					[ "$HARD_TILT_MAX_MS" -le "$HARD_TILT_MIN_MS" ] && HARD_TILT_ENABLED=0
					_msg="Hard Down stop set to ${HARD_TILT_MIN_MS}ms"
					;;
				mark_tilt_max)
					HARD_TILT_MAX_MS="$TILT_MS"
					[ "$HARD_TILT_MAX_MS" -le "$HARD_TILT_MIN_MS" ] && HARD_TILT_ENABLED=0
					_msg="Hard Up stop set to ${HARD_TILT_MAX_MS}ms"
					;;
				mark_bl)
					HARD_PAN_MIN_MS="$PAN_MS"; HARD_TILT_MIN_MS="$TILT_MS"
					[ "$HARD_PAN_MAX_MS" -le "$HARD_PAN_MIN_MS" ] && HARD_PAN_ENABLED=0
					[ "$HARD_TILT_MAX_MS" -le "$HARD_TILT_MIN_MS" ] && HARD_TILT_ENABLED=0
					_msg="Hard Bottom-Left stop set (Pan ${HARD_PAN_MIN_MS}ms, Tilt ${HARD_TILT_MIN_MS}ms)"
					;;
				mark_tr)
					HARD_PAN_MAX_MS="$PAN_MS"; HARD_TILT_MAX_MS="$TILT_MS"
					[ "$HARD_PAN_MAX_MS" -le "$HARD_PAN_MIN_MS" ] && HARD_PAN_ENABLED=0
					[ "$HARD_TILT_MAX_MS" -le "$HARD_TILT_MIN_MS" ] && HARD_TILT_ENABLED=0
					_msg="Hard Top-Right stop set (Pan ${HARD_PAN_MAX_MS}ms, Tilt ${HARD_TILT_MAX_MS}ms)"
					;;
				clear_all)
					HARD_PAN_ENABLED=0; HARD_PAN_MIN_MS=0; HARD_PAN_MAX_MS=0
					HARD_TILT_ENABLED=0; HARD_TILT_MIN_MS=0; HARD_TILT_MAX_MS=0
					_msg="Hard end-stops cleared"
					;;
			esac
			if [ "$LIMIT_MODE" != "clear_all" ]; then
				if [ "$PAN_LIMIT_ENABLED" = "1" ] || [ "$PAN_MAX_MS" -gt "$PAN_MIN_MS" ]; then
					if [ "$_old_hpmax" -gt "$_old_hpmin" ]; then
						PAN_MIN_MS=$((PAN_MIN_MS + HARD_PAN_MIN_MS - _old_hpmin))
						PAN_MAX_MS=$((PAN_MAX_MS + HARD_PAN_MAX_MS - _old_hpmax))
					fi
					if [ "$HARD_PAN_MAX_MS" -gt "$HARD_PAN_MIN_MS" ]; then
						[ "$PAN_MIN_MS" -lt "$HARD_PAN_MIN_MS" ] && PAN_MIN_MS="$HARD_PAN_MIN_MS"
						[ "$PAN_MAX_MS" -gt "$HARD_PAN_MAX_MS" ] && PAN_MAX_MS="$HARD_PAN_MAX_MS"
						if [ "$PAN_MIN_MS" -ge "$PAN_MAX_MS" ]; then
							PAN_MIN_MS="$HARD_PAN_MIN_MS"
							PAN_MAX_MS="$HARD_PAN_MAX_MS"
						fi
					fi
				fi
				if [ "$TILT_LIMIT_ENABLED" = "1" ] || [ "$TILT_MAX_MS" -gt "$TILT_MIN_MS" ]; then
					if [ "$_old_htmax" -gt "$_old_htmin" ]; then
						TILT_MIN_MS=$((TILT_MIN_MS + HARD_TILT_MIN_MS - _old_htmin))
						TILT_MAX_MS=$((TILT_MAX_MS + HARD_TILT_MAX_MS - _old_htmax))
					fi
					if [ "$HARD_TILT_MAX_MS" -gt "$HARD_TILT_MIN_MS" ]; then
						[ "$TILT_MIN_MS" -lt "$HARD_TILT_MIN_MS" ] && TILT_MIN_MS="$HARD_TILT_MIN_MS"
						[ "$TILT_MAX_MS" -gt "$HARD_TILT_MAX_MS" ] && TILT_MAX_MS="$HARD_TILT_MAX_MS"
						if [ "$TILT_MIN_MS" -ge "$TILT_MAX_MS" ]; then
							TILT_MIN_MS="$HARD_TILT_MIN_MS"
							TILT_MAX_MS="$HARD_TILT_MAX_MS"
						fi
					fi
				fi
				if [ "$PAN_MIN_MS" -ne "$_old_pmin" ] || [ "$PAN_MAX_MS" -ne "$_old_pmax" ] || [ "$TILT_MIN_MS" -ne "$_old_tmin" ] || [ "$TILT_MAX_MS" -ne "$_old_tmax" ]; then
					_msg="${_msg} (Soft limits adjusted to match)"
				fi
			fi
		else
		case "$LIMIT_MODE" in
			mark_pan_min)
				PAN_MIN_MS="$PAN_MS"
				if [ "$PAN_MAX_MS" -gt "$PAN_MIN_MS" ]; then
					_msg="Left Pan stop set to ${PAN_MIN_MS}ms (${PAN_MIN_MS}..${PAN_MAX_MS}ms)"
				else
					PAN_LIMIT_ENABLED=0
					_msg="Left Pan stop saved (${PAN_MIN_MS}ms); set Right stop > ${PAN_MIN_MS}ms to enable"
				fi
				;;
			mark_pan_max)
				PAN_MAX_MS="$PAN_MS"
				if [ "$PAN_MAX_MS" -gt "$PAN_MIN_MS" ]; then
					_msg="Right Pan stop set to ${PAN_MAX_MS}ms (${PAN_MIN_MS}..${PAN_MAX_MS}ms)"
				else
					PAN_LIMIT_ENABLED=0
					_msg="Right Pan stop saved (${PAN_MAX_MS}ms); set Left stop < ${PAN_MAX_MS}ms to enable"
				fi
				;;
			clear_pan)
				PAN_LIMIT_ENABLED=0
				PAN_MIN_MS=0
				PAN_MAX_MS=0
				_msg="Pan software end-stops cleared"
				;;
			mark_tilt_min)
				TILT_MIN_MS="$TILT_MS"
				if [ "$TILT_MAX_MS" -gt "$TILT_MIN_MS" ]; then
					_msg="Down Tilt stop set to ${TILT_MIN_MS}ms (${TILT_MIN_MS}..${TILT_MAX_MS}ms)"
				else
					TILT_LIMIT_ENABLED=0
					_msg="Down Tilt stop saved (${TILT_MIN_MS}ms); set Up stop > ${TILT_MIN_MS}ms to enable"
				fi
				;;
			mark_tilt_max)
				TILT_MAX_MS="$TILT_MS"
				if [ "$TILT_MAX_MS" -gt "$TILT_MIN_MS" ]; then
					_msg="Up Tilt stop set to ${TILT_MAX_MS}ms (${TILT_MIN_MS}..${TILT_MAX_MS}ms)"
				else
					TILT_LIMIT_ENABLED=0
					_msg="Up Tilt stop saved (${TILT_MAX_MS}ms); set Down stop < ${TILT_MAX_MS}ms to enable"
				fi
				;;
			clear_tilt)
				TILT_LIMIT_ENABLED=0
				TILT_MIN_MS=0
				TILT_MAX_MS=0
				_msg="Tilt software end-stops cleared"
				;;
			mark_bl)
				PAN_MIN_MS="$PAN_MS"
				TILT_MIN_MS="$TILT_MS"
				[ "$PAN_MAX_MS" -le "$PAN_MIN_MS" ] && PAN_LIMIT_ENABLED=0
				[ "$TILT_MAX_MS" -le "$TILT_MIN_MS" ] && TILT_LIMIT_ENABLED=0
				_msg="Bottom-Left stop set (Pan ${PAN_MIN_MS}ms, Tilt ${TILT_MIN_MS}ms)"
				;;
			mark_tr)
				PAN_MAX_MS="$PAN_MS"
				TILT_MAX_MS="$TILT_MS"
				[ "$PAN_MAX_MS" -le "$PAN_MIN_MS" ] && PAN_LIMIT_ENABLED=0
				[ "$TILT_MAX_MS" -le "$TILT_MIN_MS" ] && TILT_LIMIT_ENABLED=0
				_msg="Top-Right stop set (Pan ${PAN_MAX_MS}ms, Tilt ${TILT_MAX_MS}ms)"
				;;
			clear_all)
				PAN_LIMIT_ENABLED=0
				PAN_MIN_MS=0
				PAN_MAX_MS=0
				TILT_LIMIT_ENABLED=0
				TILT_MIN_MS=0
				TILT_MAX_MS=0
				_msg="All software end-stops cleared"
				;;
			*)
				[ -n "$IN_PAN_EN" ] && PAN_LIMIT_ENABLED="$IN_PAN_EN"
				[ -n "$IN_PAN_MIN" ] && PAN_MIN_MS="$IN_PAN_MIN"
				[ -n "$IN_PAN_MAX" ] && PAN_MAX_MS="$IN_PAN_MAX"
				[ -n "$IN_TILT_EN" ] && TILT_LIMIT_ENABLED="$IN_TILT_EN"
				[ -n "$IN_TILT_MIN" ] && TILT_MIN_MS="$IN_TILT_MIN"
				[ -n "$IN_TILT_MAX" ] && TILT_MAX_MS="$IN_TILT_MAX"
				[ -n "$IN_HPAN_EN" ] && HARD_PAN_ENABLED="$IN_HPAN_EN"
				[ -n "$IN_HPAN_MIN" ] && HARD_PAN_MIN_MS="$IN_HPAN_MIN"
				[ -n "$IN_HPAN_MAX" ] && HARD_PAN_MAX_MS="$IN_HPAN_MAX"
				[ -n "$IN_HTILT_EN" ] && HARD_TILT_ENABLED="$IN_HTILT_EN"
				[ -n "$IN_HTILT_MIN" ] && HARD_TILT_MIN_MS="$IN_HTILT_MIN"
				[ -n "$IN_HTILT_MAX" ] && HARD_TILT_MAX_MS="$IN_HTILT_MAX"
				;;
		esac
		fi
		if [ "$LIMIT_MODE" != "clear_all" ] && [ "$LIMIT_MODE" != "clear_pan" ] && [ "$HARD_PAN_ENABLED" = "1" ] && [ "$HARD_PAN_MAX_MS" -gt "$HARD_PAN_MIN_MS" ]; then
			if [ "$PAN_LIMIT_ENABLED" = "1" ] || [ "$PAN_MIN_MS" -ne 0 ] || [ "$PAN_MAX_MS" -ne 0 ]; then
				_adj_p=0
				if [ "$PAN_MIN_MS" -lt "$HARD_PAN_MIN_MS" ]; then PAN_MIN_MS="$HARD_PAN_MIN_MS"; _adj_p=1; fi
				if [ "$PAN_MAX_MS" -gt "$HARD_PAN_MAX_MS" ]; then PAN_MAX_MS="$HARD_PAN_MAX_MS"; _adj_p=1; fi
				if [ "$PAN_MIN_MS" -ge "$PAN_MAX_MS" ]; then
					_span=$((HARD_PAN_MAX_MS - HARD_PAN_MIN_MS))
					_ins=$((_span / 10)); [ "$_ins" -gt 300 ] && _ins=300
					[ $((_ins * 2)) -ge "$_span" ] && _ins=0
					PAN_MIN_MS=$((HARD_PAN_MIN_MS + _ins))
					PAN_MAX_MS=$((HARD_PAN_MAX_MS - _ins))
					_adj_p=1
				fi
				[ "$_adj_p" = "1" ] && _msg="${_msg} (Soft Pan clamped inside Hard)"
			fi
		fi
		if [ "$LIMIT_MODE" != "clear_all" ] && [ "$LIMIT_MODE" != "clear_tilt" ] && [ "$HARD_TILT_ENABLED" = "1" ] && [ "$HARD_TILT_MAX_MS" -gt "$HARD_TILT_MIN_MS" ]; then
			if [ "$TILT_LIMIT_ENABLED" = "1" ] || [ "$TILT_MIN_MS" -ne 0 ] || [ "$TILT_MAX_MS" -ne 0 ]; then
				_adj_t=0
				if [ "$TILT_MIN_MS" -lt "$HARD_TILT_MIN_MS" ]; then TILT_MIN_MS="$HARD_TILT_MIN_MS"; _adj_t=1; fi
				if [ "$TILT_MAX_MS" -gt "$HARD_TILT_MAX_MS" ]; then TILT_MAX_MS="$HARD_TILT_MAX_MS"; _adj_t=1; fi
				if [ "$TILT_MIN_MS" -ge "$TILT_MAX_MS" ]; then
					_span=$((HARD_TILT_MAX_MS - HARD_TILT_MIN_MS))
					_ins=$((_span / 10)); [ "$_ins" -gt 300 ] && _ins=300
					[ $((_ins * 2)) -ge "$_span" ] && _ins=0
					TILT_MIN_MS=$((HARD_TILT_MIN_MS + _ins))
					TILT_MAX_MS=$((HARD_TILT_MAX_MS - _ins))
					_adj_t=1
				fi
				[ "$_adj_t" = "1" ] && _msg="${_msg} (Soft Tilt clamped inside Hard)"
			fi
		fi
		if [ "$PAN_LIMIT_ENABLED" = "1" ] && [ "$PAN_MIN_MS" -ge "$PAN_MAX_MS" ]; then
			echo '{"ok":false,"error":"Pan min must be less than Pan max"}'
			exit 0
		fi
		if [ "$TILT_LIMIT_ENABLED" = "1" ] && [ "$TILT_MIN_MS" -ge "$TILT_MAX_MS" ]; then
			echo '{"ok":false,"error":"Tilt min must be less than Tilt max"}'
			exit 0
		fi
		if [ "$HARD_PAN_ENABLED" = "1" ] && [ "$HARD_PAN_MIN_MS" -ge "$HARD_PAN_MAX_MS" ]; then
			echo '{"ok":false,"error":"Hard Pan min must be less than Hard Pan max"}'
			exit 0
		fi
		if [ "$HARD_TILT_ENABLED" = "1" ] && [ "$HARD_TILT_MIN_MS" -ge "$HARD_TILT_MAX_MS" ]; then
			echo '{"ok":false,"error":"Hard Tilt min must be less than Hard Tilt max"}'
			exit 0
		fi
		if ptz_write_limits "$PAN_LIMIT_ENABLED" "$PAN_MIN_MS" "$PAN_MAX_MS" "$TILT_LIMIT_ENABLED" "$TILT_MIN_MS" "$TILT_MAX_MS" \
			"$HARD_PAN_ENABLED" "$HARD_PAN_MIN_MS" "$HARD_PAN_MAX_MS" "$HARD_TILT_ENABLED" "$HARD_TILT_MIN_MS" "$HARD_TILT_MAX_MS"; then
			emit_list "$_msg"
		else
			echo '{"ok":false,"error":"Failed to apply software end-stops"}'
		fi
		;;

	reanchor)
		need_ptz_lock
		ptz_read_limits
		[ "$LIMITS_SUPPORTED" = "1" ] || { echo '{"ok":false,"error":"Limits require motorsd"}'; exit 0; }
		ptz_read_pos || { echo '{"ok":false,"error":"Failed to read current position"}'; exit 0; }
		if [ "$LIMIT_SCOPE" = "soft" ]; then
			_slabel="Soft"
			_rpmin="$PAN_MIN_MS"; _rpmax="$PAN_MAX_MS"
			_rtmin="$TILT_MIN_MS"; _rtmax="$TILT_MAX_MS"
		else
			_slabel="Hard"
			_rpmin="$HARD_PAN_MIN_MS"; _rpmax="$HARD_PAN_MAX_MS"
			_rtmin="$HARD_TILT_MIN_MS"; _rtmax="$HARD_TILT_MAX_MS"
		fi
		_has_rpan=0; [ "$_rpmax" -gt "$_rpmin" ] && _has_rpan=1
		_has_rtilt=0; [ "$_rtmax" -gt "$_rtmin" ] && _has_rtilt=1
		_rmsg=""
		case "$LIMIT_MODE" in
			mark_pan_min)
				[ "$_has_rpan" = "1" ] || { echo "{\"ok\":false,\"error\":\"Set ${_slabel} Pan limits first before syncing Left\"}"; exit 0; }
				PAN_MS="$_rpmin"
				_rmsg="Synced Pan to ${_slabel} Left (${PAN_MS}ms)"
				;;
			mark_pan_max)
				[ "$_has_rpan" = "1" ] || { echo "{\"ok\":false,\"error\":\"Set ${_slabel} Pan limits first before syncing Right\"}"; exit 0; }
				PAN_MS="$_rpmax"
				_rmsg="Synced Pan to ${_slabel} Right (${PAN_MS}ms)"
				;;
			mark_tilt_min)
				[ "$_has_rtilt" = "1" ] || { echo "{\"ok\":false,\"error\":\"Set ${_slabel} Tilt limits first before syncing Down\"}"; exit 0; }
				TILT_MS="$_rtmin"
				_rmsg="Synced Tilt to ${_slabel} Down (${TILT_MS}ms)"
				;;
			mark_tilt_max)
				[ "$_has_rtilt" = "1" ] || { echo "{\"ok\":false,\"error\":\"Set ${_slabel} Tilt limits first before syncing Up\"}"; exit 0; }
				TILT_MS="$_rtmax"
				_rmsg="Synced Tilt to ${_slabel} Up (${TILT_MS}ms)"
				;;
			mark_bl)
				[ "$_has_rpan" = "1" ] && [ "$_has_rtilt" = "1" ] || { echo "{\"ok\":false,\"error\":\"Set ${_slabel} Pan and Tilt limits first before syncing Bottom-Left\"}"; exit 0; }
				PAN_MS="$_rpmin"
				TILT_MS="$_rtmin"
				_rmsg="Synced to ${_slabel} Bottom-Left (Pan ${PAN_MS}ms, Tilt ${TILT_MS}ms)"
				;;
			mark_tr)
				[ "$_has_rpan" = "1" ] && [ "$_has_rtilt" = "1" ] || { echo "{\"ok\":false,\"error\":\"Set ${_slabel} Pan and Tilt limits first before syncing Top-Right\"}"; exit 0; }
				PAN_MS="$_rpmax"
				TILT_MS="$_rtmax"
				_rmsg="Synced to ${_slabel} Top-Right (Pan ${PAN_MS}ms, Tilt ${TILT_MS}ms)"
				;;
			*)
				echo '{"ok":false,"error":"Invalid sync target"}'
				exit 0
				;;
		esac
		ptz_write_pos "$PAN_MS" "$TILT_MS" "$FOCUS_MS" 1
		emit_list "$_rmsg"
		;;

	goto_limit)
		if ! motor_service_ready; then
			echo '{"ok":false,"error":"Motor service is unavailable"}'
			exit 0
		fi
		if ! acquire_ptz_lock; then
			old_pid=$(cat /tmp/ptz_job.lock/pid 2>/dev/null)
			: > /tmp/ptz_job.cancel 2>/dev/null || true
			/usr/bin/motors-cli --socket /run/motorsd.sock stop >/dev/null 2>&1 || true
			w=0
			while [ $w -lt 15 ] && [ -d /tmp/ptz_job.lock ]; do
				usleep 80000 2>/dev/null || sleep 1
				w=$((w + 1))
			done
			if [ -d /tmp/ptz_job.lock ]; then
				[ -n "$old_pid" ] && kill -9 "$old_pid" 2>/dev/null || true
				rm -rf /tmp/ptz_job.lock 2>/dev/null || true
			fi
			if ! acquire_ptz_lock; then
				echo '{"ok":false,"error":"Another PTZ move is in progress"}'
				exit 0
			fi
		fi
		trap 'rm -f /tmp/ptz_job.cancel 2>/dev/null || true; if [ "$(cat /tmp/ptz_job.lock/pid 2>/dev/null)" = "$$" ]; then rm -rf /tmp/ptz_job.lock 2>/dev/null || true; fi' EXIT
		ptz_read_limits
		[ "$LIMITS_SUPPORTED" = "1" ] || { echo '{"ok":false,"error":"Limits require motorsd"}'; exit 0; }
		[ "$POS_TRUSTED" = "0" ] && { echo '{"ok":false,"error":"Position unknown since preset/raw move; Sync or Set Origin first"}'; exit 0; }
		ptz_read_pos || { echo '{"ok":false,"error":"Failed to read current position"}'; exit 0; }
		_tp="$PAN_MS"
		_tt="$TILT_MS"
		_glabel=""
		if [ "$LIMIT_SCOPE" = "hard" ]; then
			_has_p=0; [ "$HARD_PAN_MAX_MS" -gt "$HARD_PAN_MIN_MS" ] && _has_p=1
			_has_t=0; [ "$HARD_TILT_MAX_MS" -gt "$HARD_TILT_MIN_MS" ] && _has_t=1
			case "$LIMIT_MODE" in
				mark_pan_min) [ "$_has_p" = "1" ] || { echo '{"ok":false,"error":"Hard Pan limits not set"}'; exit 0; }; _tp="$HARD_PAN_MIN_MS"; _glabel="Hard Left" ;;
				mark_pan_max) [ "$_has_p" = "1" ] || { echo '{"ok":false,"error":"Hard Pan limits not set"}'; exit 0; }; _tp="$HARD_PAN_MAX_MS"; _glabel="Hard Right" ;;
				mark_tilt_min) [ "$_has_t" = "1" ] || { echo '{"ok":false,"error":"Hard Tilt limits not set"}'; exit 0; }; _tt="$HARD_TILT_MIN_MS"; _glabel="Hard Down" ;;
				mark_tilt_max) [ "$_has_t" = "1" ] || { echo '{"ok":false,"error":"Hard Tilt limits not set"}'; exit 0; }; _tt="$HARD_TILT_MAX_MS"; _glabel="Hard Up" ;;
				mark_bl) [ "$_has_p" = "1" ] && [ "$_has_t" = "1" ] || { echo '{"ok":false,"error":"Hard Pan & Tilt limits not set"}'; exit 0; }; _tp="$HARD_PAN_MIN_MS"; _tt="$HARD_TILT_MIN_MS"; _glabel="Hard Bottom-Left" ;;
				mark_tr) [ "$_has_p" = "1" ] && [ "$_has_t" = "1" ] || { echo '{"ok":false,"error":"Hard Pan & Tilt limits not set"}'; exit 0; }; _tp="$HARD_PAN_MAX_MS"; _tt="$HARD_TILT_MAX_MS"; _glabel="Hard Top-Right" ;;
				*) echo '{"ok":false,"error":"Invalid limit target"}'; exit 0 ;;
			esac
			if { [ "$PAN_LIMIT_ENABLED" = "1" ] && { [ "$_tp" -lt "$PAN_MIN_MS" ] || [ "$_tp" -gt "$PAN_MAX_MS" ]; }; } || \
			   { [ "$TILT_LIMIT_ENABLED" = "1" ] && { [ "$_tt" -lt "$TILT_MIN_MS" ] || [ "$_tt" -gt "$TILT_MAX_MS" ]; }; }; then
				echo '{"ok":false,"error":"Turn Soft Limits OFF first to move to an outer Hard Limit"}'
				exit 0
			fi
		else
			_has_p=0; [ "$PAN_MAX_MS" -gt "$PAN_MIN_MS" ] && _has_p=1
			_has_t=0; [ "$TILT_MAX_MS" -gt "$TILT_MIN_MS" ] && _has_t=1
			case "$LIMIT_MODE" in
				mark_pan_min) [ "$_has_p" = "1" ] || { echo '{"ok":false,"error":"Soft Pan limits not set"}'; exit 0; }; _tp="$PAN_MIN_MS"; _glabel="Soft Left" ;;
				mark_pan_max) [ "$_has_p" = "1" ] || { echo '{"ok":false,"error":"Soft Pan limits not set"}'; exit 0; }; _tp="$PAN_MAX_MS"; _glabel="Soft Right" ;;
				mark_tilt_min) [ "$_has_t" = "1" ] || { echo '{"ok":false,"error":"Soft Tilt limits not set"}'; exit 0; }; _tt="$TILT_MIN_MS"; _glabel="Soft Down" ;;
				mark_tilt_max) [ "$_has_t" = "1" ] || { echo '{"ok":false,"error":"Soft Tilt limits not set"}'; exit 0; }; _tt="$TILT_MAX_MS"; _glabel="Soft Up" ;;
				mark_bl) [ "$_has_p" = "1" ] && [ "$_has_t" = "1" ] || { echo '{"ok":false,"error":"Soft Pan & Tilt limits not set"}'; exit 0; }; _tp="$PAN_MIN_MS"; _tt="$TILT_MIN_MS"; _glabel="Soft Bottom-Left" ;;
				mark_tr) [ "$_has_p" = "1" ] && [ "$_has_t" = "1" ] || { echo '{"ok":false,"error":"Soft Pan & Tilt limits not set"}'; exit 0; }; _tp="$PAN_MAX_MS"; _tt="$TILT_MAX_MS"; _glabel="Soft Top-Right" ;;
				*) echo '{"ok":false,"error":"Invalid limit target"}'; exit 0 ;;
			esac
		fi
		_dp=$((_tp - PAN_MS))
		_dt=$((_tt - TILT_MS))
		rm -f /tmp/ptz_job.cancel 2>/dev/null || true
		wget -qO- -T 1 --post-data="" "http://127.0.0.1/ptz?move=stop" >/dev/null 2>&1 || true
		/usr/bin/motorsctl --socket /run/motorsd.sock \
			'{"version":1,"id":"preempt-af","op":"acquire","axis":"focus","role":"manual","lease_ms":50}' >/dev/null 2>&1 || true
		/usr/bin/motors-cli --socket /run/motorsd.sock stop >/dev/null 2>&1 || true
		usleep 80000 2>/dev/null || true
		if [ "$_dp" -gt 0 ]; then
			ptz_drive_axis_ms right "$_dp" automation || { emit_list "Move to ${_glabel} stopped early" 1; exit 0; }
		elif [ "$_dp" -lt 0 ]; then
			ptz_drive_axis_ms left "$((0 - _dp))" automation || { emit_list "Move to ${_glabel} stopped early" 1; exit 0; }
		fi
		if [ "$_dt" -gt 0 ]; then
			ptz_drive_axis_ms up "$_dt" automation || { emit_list "Move to ${_glabel} stopped early" 1; exit 0; }
		elif [ "$_dt" -lt 0 ]; then
			ptz_drive_axis_ms down "$((0 - _dt))" automation || { emit_list "Move to ${_glabel} stopped early" 1; exit 0; }
		fi
		ptz_read_pos
		ptz_persist_pos || true
		emit_list "Moved to ${_glabel} (Pan ${PAN_MS}ms, Tilt ${TILT_MS}ms)"
		;;

	shift_all)
		need_ptz_lock
		case "$IN_PAN" in ''|*[!0-9-]*) IN_PAN=0 ;; esac
		case "$IN_TILT" in ''|*[!0-9-]*) IN_TILT=0 ;; esac
		if [ -f "$PRESETS_FILE" ] && { [ "$IN_PAN" -ne 0 ] || [ "$IN_TILT" -ne 0 ]; }; then
			awk -F'|' -v OFS='|' -v dp="$IN_PAN" -v dt="$IN_TILT" '
				/^[[:space:]]*$/ { next }
				{
					$6 = ($6 + 0) + dp
					$7 = ($7 + 0) + dt
					print $0
				}
			' "$PRESETS_FILE" > "${PRESETS_FILE}.tmp" && mv "${PRESETS_FILE}.tmp" "$PRESETS_FILE"
		fi
		emit_list "Shifted all presets by Pan ${IN_PAN}ms, Tilt ${IN_TILT}ms"
		;;

	sync_pos)
		if [ -z "$ID" ] || [ "$ID" -lt 1 ] || [ "$ID" -gt 32 ]; then
			echo '{"ok":false,"error":"Invalid preset ID"}'
			exit 0
		fi
		need_ptz_lock
		ROW=$(grep "^${ID}|" "$PRESETS_FILE" 2>/dev/null | head -n 1)
		if [ -z "$ROW" ]; then
			echo '{"ok":false,"error":"Preset not found"}'
			exit 0
		fi
		ptz_read_pos
		IFS='|' read -r pid pname pmag paf pzoom ppan ptilt pfocus <<EOF
$ROW
EOF
		case "$ppan" in ''|*[!0-9-]*) ppan=0 ;; esac
		case "$ptilt" in ''|*[!0-9-]*) ptilt=0 ;; esac
		case "$pfocus" in ''|*[!0-9-]*) pfocus="$FOCUS_MS" ;; esac
		ptz_write_pos "$ppan" "$ptilt" "$pfocus" 1
		emit_list "Re-homed camera coordinates to '${pname}' (#${ID}: Pan ${ppan}ms, Tilt ${ptilt}ms)"
		;;

	set_home_here)
		need_ptz_lock
		ptz_read_pos
		CUR_MAG=$(get_current_mag)
		# Home is the boot-home preset and nothing else -- not a guess from
		# a name. Without one, the first free slot; with none free, refuse
		# rather than overwrite somebody's preset.
		bh=$(read_boot_home)
		if [ "$bh" = "null" ] || [ -z "$bh" ]; then
			bh=1
			while [ "$bh" -le 32 ]; do
				grep -q "^${bh}|" "$PRESETS_FILE" 2>/dev/null || break
				bh=$((bh + 1))
			done
			if [ "$bh" -gt 32 ]; then
				echo '{"ok":false,"error":"All 32 preset slots are in use. Pick a preset and make it Home, or delete one first."}'
				exit 0
			fi
		fi
		EXISTING_NAME=""
		EXISTING_AF="0"
		EXISTING_ZOOM="1"
		ROW=$(grep "^${bh}|" "$PRESETS_FILE" 2>/dev/null | head -n 1)
		if [ -n "$ROW" ]; then
			IFS='|' read -r pid pname pmag paf pzoom ppan ptilt pfocus <<EOF
$ROW
EOF
			EXISTING_NAME="$pname"
			[ -n "$paf" ] && EXISTING_AF="$paf"
			[ -n "$pzoom" ] && EXISTING_ZOOM="$pzoom"
		fi
		CLEAN_NAME=$(printf '%s' "$NAME" | tr '\t\r\n|' '    ' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//' | cut -c1-32)
		[ -z "$CLEAN_NAME" ] && CLEAN_NAME="${EXISTING_NAME:-Home}"
		upsert_preset_row "$bh" "${bh}|${CLEAN_NAME}|${CUR_MAG}|${EXISTING_AF}|${EXISTING_ZOOM}|${PAN_MS}|${TILT_MS}|${FOCUS_MS}"
		printf '%s\n' "$bh" > "$BOOT_HOME_FILE"
		if wget -q -T 3 -O "${HOME_REF_FILE}.tmp" "http://127.0.0.1/image.jpg" 2>/dev/null && [ -s "${HOME_REF_FILE}.tmp" ]; then
			mv "${HOME_REF_FILE}.tmp" "$HOME_REF_FILE"
		else
			rm -f "${HOME_REF_FILE}.tmp"
		fi
		emit_list "Home set to '${CLEAN_NAME}' (#${bh} at Pan ${PAN_MS}ms, Tilt ${TILT_MS}ms, Zoom ${CUR_MAG:-unknown}x)"
		;;

	toggle_af)
		if [ -z "$ID" ] || [ "$ID" -lt 1 ] || [ "$ID" -gt 32 ]; then
			echo '{"ok":false,"error":"Invalid preset ID"}'
			exit 0
		fi
		ROW=$(grep "^${ID}|" "$PRESETS_FILE" | head -n 1)
		if [ -z "$ROW" ]; then
			echo '{"ok":false,"error":"Preset not found"}'
			exit 0
		fi
		IFS='|' read -r pid pname pmag paf pzoom ppan ptilt pfocus <<EOF
$ROW
EOF
		[ "$paf" = "1" ] && new_af="0" || new_af="1"
		upsert_preset_row "$ID" "${pid}|${pname}|${pmag}|${new_af}|${pzoom:-1}|${ppan}|${ptilt}|${pfocus}"
		emit_list ""
		;;

	goto)
		if [ -z "$ID" ] || [ "$ID" -lt 1 ] || [ "$ID" -gt 32 ]; then
			echo '{"ok":false,"error":"Invalid preset ID"}'
			exit 0
		fi
		if ! motor_service_ready; then
			echo '{"ok":false,"error":"Motor service is unavailable"}'
			exit 0
		fi
		if ! acquire_ptz_lock; then
			old_pid=$(cat /tmp/ptz_job.lock/pid 2>/dev/null)
			: > /tmp/ptz_job.cancel 2>/dev/null || true
			/usr/bin/motors-cli --socket /run/motorsd.sock stop >/dev/null 2>&1 || true
			w=0
			while [ $w -lt 15 ] && [ -d /tmp/ptz_job.lock ]; do
				usleep 80000 2>/dev/null || sleep 1
				w=$((w + 1))
			done
			if [ -d /tmp/ptz_job.lock ]; then
				[ -n "$old_pid" ] && kill -9 "$old_pid" 2>/dev/null || true
				if [ -f /tmp/ptz_live.conf ]; then
					ptz_read_live_pos
					ptz_write_pos "$PAN_MS" "$TILT_MS" "$FOCUS_MS" 1
					rm -f /tmp/ptz_live.conf 2>/dev/null || true
				fi
				rm -rf /tmp/ptz_job.lock 2>/dev/null || true
			fi
			if ! acquire_ptz_lock; then
				echo '{"ok":false,"error":"Another PTZ move is in progress"}'
				exit 0
			fi
		fi
		rm -f /tmp/ptz_job.cancel 2>/dev/null || true
		trap 'if [ "$(cat /tmp/ptz_job.lock/pid 2>/dev/null)" = "$$" ]; then rm -rf /tmp/ptz_job.lock /tmp/ptz_job.cancel /tmp/ptz_live.conf 2>/dev/null || true; fi' EXIT
		ROW=$(grep "^${ID}|" "$PRESETS_FILE" | head -n 1)
		if [ -n "$ROW" ]; then
			IFS='|' read -r pid pname pmag paf pzoom ppan ptilt pfocus <<EOF
$ROW
EOF
			case "$ppan" in ''|*[!0-9-]*) ppan=0 ;; esac
			case "$ptilt" in ''|*[!0-9-]*) ptilt=0 ;; esac
			case "$pfocus" in ''|*[!0-9-]*) pfocus="" ;; esac
			ptz_read_limits
			[ "$POS_TRUSTED" = "0" ] && { echo '{"ok":false,"error":"Position unknown since preset/raw move; Sync or Set Origin first"}'; exit 0; }
			ptz_read_pos || { echo '{"ok":false,"error":"Failed to read current position"}'; exit 0; }
			DPAN=$((ppan - PAN_MS))
			DTILT=$((ptilt - TILT_MS))
			DFOCUS=""
			NEW_FOCUS="$FOCUS_MS"
			if [ -n "$pfocus" ]; then
				DFOCUS=$((pfocus - FOCUS_MS))
				NEW_FOCUS="$pfocus"
			fi
			if restore_zoom_and_af "$pmag" "$paf" "$pzoom" "$DPAN" "$DTILT" "$DFOCUS"; then
				ptz_write_pos "$ppan" "$ptilt" "$NEW_FOCUS" 1
				emit_list "Moved to '${pname}' (dPan=${DPAN}ms, dTilt=${DTILT}ms)"
			elif [ -f /tmp/ptz_job.cancel ]; then
				emit_list "Move to '${pname}' was replaced by a newer move; position tracked to where it stopped" 1
			elif ! motor_service_ready; then
				emit_list "Move to '${pname}' did not complete: the motor service stopped answering. Position tracked to where it stopped" 1
			else
				# motors-cli's exit does not tell a manual move that took the
				# head over from a step the motor refused, so say both.
				emit_list "Move to '${pname}' stopped before it arrived: a manual move takes over from a preset move, or the motor refused a step. Position tracked to where it stopped" 1
			fi
		else
			echo '{"ok":false,"error":"Preset not found"}'
		fi
		;;

	capture_home_ref|capture_ref)
		ptz_read_pos
		CUR_MAG=$(get_current_mag)
		_rf=$(ref_file_for "$REF_KEY")
		_rlabel="Home"
		[ "$REF_KEY" = "bl" ] && _rlabel="Bottom-Left"
		[ "$REF_KEY" = "tr" ] && _rlabel="Top-Right"
		if wget -q -T 5 -O "${_rf}.tmp" "http://127.0.0.1/image.jpg" 2>/dev/null && [ -s "${_rf}.tmp" ]; then
			mv "${_rf}.tmp" "$_rf"
			emit_list "Captured ${_rlabel} alignment snapshot (Pan ${PAN_MS}ms, Tilt ${TILT_MS}ms, Zoom ${CUR_MAG:-1.0}x)"
		else
			rm -f "${_rf}.tmp"
			echo '{"ok":false,"error":"Snapshot capture failed"}'
		fi
		;;

	capture_map_bg)
		ptz_read_pos
		CUR_MAG=$(get_current_mag)
		if wget -q -T 5 -O "${MAP_BG_FILE}.tmp" "http://127.0.0.1/image.jpg" 2>/dev/null && [ -s "${MAP_BG_FILE}.tmp" ]; then
			mv "${MAP_BG_FILE}.tmp" "$MAP_BG_FILE"
			emit_list "Captured map background at current view (Pan ${PAN_MS}ms, Tilt ${TILT_MS}ms, Zoom ${CUR_MAG:-1.0}x)"
		else
			rm -f "${MAP_BG_FILE}.tmp"
			echo '{"ok":false,"error":"Snapshot capture failed"}'
		fi
		;;

	delete)
		if [ -n "$ID" ] && [ -f "$PRESETS_FILE" ]; then
			# grep -v answers 1 when it kept nothing, which is a list of one
			# preset deleted; 2 is a failure -- a full overlay -- and replacing
			# the list then would lose every preset.
			grep -v "^${ID}|" "$PRESETS_FILE" > "${PRESETS_FILE}.tmp" 2>/dev/null
			if [ $? -le 1 ]; then
				mv "${PRESETS_FILE}.tmp" "$PRESETS_FILE"
			else
				rm -f "${PRESETS_FILE}.tmp"
				emit_list "Preset could not be deleted"
				exit 0
			fi
			if [ "$(read_boot_home)" = "$ID" ] || { [ -f "$BOOT_HOME_FILE" ] && [ "$(tr -cd '0-9' < "$BOOT_HOME_FILE" 2>/dev/null)" = "$ID" ]; }; then
				rm -f "$BOOT_HOME_FILE"
			fi
		fi
		emit_list "Preset deleted"
		;;

	set_boot_home)
		cur_bh=$(read_boot_home)
		if [ -z "$ID" ] || [ "$ID" = "$cur_bh" ]; then
			rm -f "$BOOT_HOME_FILE"
			emit_list "Boot home preset cleared"
		elif grep -q "^${ID}|" "$PRESETS_FILE" 2>/dev/null; then
			printf '%s\n' "$ID" > "$BOOT_HOME_FILE"
			emit_list "Preset #${ID} set as Boot Home"
		else
			emit_list "Preset #${ID} not found"
		fi
		;;

	pos)
		if [ -x /usr/bin/motorsctl ] && [ -S "$MOTORSD_SOCK" ]; then
			_mst=$(/usr/bin/motorsctl --socket "$MOTORSD_SOCK" '{"version":1,"id":"p","op":"status"}' 2>/dev/null)
			if [ -n "$_mst" ]; then
				_mp=$(printf '%s' "$_mst" | sed -n 's/.*"pan_ms":[[:space:]]*\([-0-9]*\).*/\1/p')
				_mt=$(printf '%s' "$_mst" | sed -n 's/.*"tilt_ms":[[:space:]]*\([-0-9]*\).*/\1/p')
				_mf=$(printf '%s' "$_mst" | sed -n 's/.*"focus_ms":[[:space:]]*\([-0-9]*\).*/\1/p')
				_mm=$(printf '%s' "$_mst" | sed -n 's/.*"moving_axes":[[:space:]]*\([0-9]*\).*/\1/p')
				_mz=$(printf '%s' "$_mst" | sed -n 's/.*"zoom_magnification":[[:space:]]*\([0-9.]*\).*/\1/p')
				if [ -n "$_mp" ] && [ -n "$_mt" ]; then
					_mv=0; [ -n "$_mm" ] && [ "$_mm" -ne 0 ] 2>/dev/null && _mv=1
					printf '{"ok":true,"pan_ms":%s,"tilt_ms":%s,"focus_ms":%s,"moving":%s,"dp":0,"dt":0,"live_source":"motorsd","current_mag":%s}\n' \
						"$_mp" "$_mt" "${_mf:-0}" "$_mv" "${_mz:-null}"
					exit 0
				fi
			fi
		fi
		ptz_read_live_pos
		cur_mag=$(get_current_mag)
		printf '{"ok":true,"pan_ms":%s,"tilt_ms":%s,"focus_ms":%s,"moving":%s,"dp":%s,"dt":%s,"live_source":"file","current_mag":%s}\n' \
			"$PAN_MS" "$TILT_MS" "$FOCUS_MS" "$LIVE_MOVING" "$LIVE_DP" "$LIVE_DT" "${cur_mag:-null}"
		;;

	track)
		case "$IN_PAN" in ''|*[!0-9-]*) IN_PAN=0 ;; esac
		case "$IN_TILT" in ''|*[!0-9-]*) IN_TILT=0 ;; esac
		case "$IN_FOCUS" in ''|*[!0-9-]*) IN_FOCUS=0 ;; esac
		[ "$IN_FOCUS" -ne 0 ] 2>/dev/null && ptz_af_track_focus "$IN_FOCUS"
		if [ -S "$MOTORSD_SOCK" ]; then
			ptz_read_pos
			[ "$PERSIST" = "1" ] && ptz_persist_pos
		else
			ptz_read_pos
			PAN_MS=$((PAN_MS + IN_PAN))
			TILT_MS=$((TILT_MS + IN_TILT))
			FOCUS_MS=$((FOCUS_MS + IN_FOCUS))
			# persist=1 is the page leaving with a move not yet committed: the
			# last delta and the flash copy in one request, in that order.
			ptz_write_pos "$PAN_MS" "$TILT_MS" "$FOCUS_MS" "$PERSIST"
		fi
		emit_list ""
		;;

	persist)
		# The idle commit for manual moves: one flash write per spell of
		# steering, and none if the position is what /etc already holds.
		if ptz_persist_pos; then
			echo '{"ok":true}'
		else
			echo '{"ok":false,"error":"Could not save the camera position to flash; it is kept until the next reboot"}'
		fi
		;;

	*)
		emit_list ""
		;;
esac
