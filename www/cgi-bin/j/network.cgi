#!/bin/sh
# Wi-Fi scan: GET ?scan=1 -> {"networks":[{ssid,signal,security}],"error":""}
# (signal is dBm; security is open/WEP/WPA/WPA2). Always returns valid JSON.
DEV=wlan0

printf 'HTTP/1.1 200 OK\nContent-Type: application/json\nCache-Control: no-store\n\n'

json_str() { printf '%s' "$1" | tr -d '\000-\037' | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'; }
num() { printf '%s' "$1" | grep -oE '^-?[0-9]+' || printf '0'; }

fail() { printf '{"networks":[],"error":"%s"}' "$1"; exit 0; }

[ -e "/sys/class/net/$DEV" ] || fail "no Wi-Fi interface"

# One scan at a time: a second one would find the first one's temporary
# wpa_supplicant and lose it halfway. The lock is the one S41wlanap and qrscan.sh
# hold while they change wlan0, so neither starts its own during a scan.
LOCK=/var/run/wlan0.lock

# Kernels built without CONFIG_FILE_LOCKING fail every flock, and with the same
# exit code as a held lock. A file nobody else has tells the two apart.
flock_works() {
	probe=$(mktemp /tmp/wifiscan.XXXXXX) || return 1
	( flock -n 8 ) 8>"$probe" 2>/dev/null
	rc=$?
	rm -f "$probe"
	return $rc
}

# touch first: ash exits when exec cannot open its file
if touch "$LOCK" 2>/dev/null && exec 9>"$LOCK" && ! flock -n 9 2>/dev/null && flock_works; then
	i=0
	until flock -n 9; do
		i=$((i + 1))
		[ $i -le 20 ] || fail "the Wi-Fi is busy, try again in a minute"
		sleep 1
	done
fi

# Whether a wpa_supplicant runs on $DEV. The setup access point has its own, on
# wlan1 where the driver has one.
supplicant_runs() {
	for p in /proc/[0-9]*; do
		comm=""
		read -r comm 2>/dev/null < "$p/comm"
		[ "$comm" = wpa_supplicant ] || continue
		case "$(tr '\0' ' ' 2>/dev/null < "$p/cmdline")" in
			*"-i $DEV "* | *"-i$DEV "*) return 0 ;;
		esac
	done
	return 1
}

ip link set "$DEV" up 2>/dev/null

# intermediate lines: "signal|security|ssid"
raw=""
scanned=""
error="the Wi-Fi scan failed"

# Stops the wpa_supplicant started below, and waits for it to go: it takes the
# control socket with it, and the next scan must not find it half gone.
tmp=""
cleanup() {
	[ -n "$tmp" ] || return
	pid=$(cat "$tmp/pid" 2>/dev/null)
	if [ -n "$pid" ] && kill "$pid" 2>/dev/null; then
		i=0
		while [ $i -lt 5 ] && kill -0 "$pid" 2>/dev/null; do
			i=$((i + 1))
			sleep 1
		done
	fi
	rm -rf "$tmp"
	tmp=""
	kill "$watcher" 2>/dev/null
}
trap cleanup EXIT
# ash does not run the EXIT trap when a signal ends it
trap 'exit 1' HUP INT PIPE TERM

# When the browser goes away mid-scan the web server ends this script with
# nothing a trap can catch, and the wpa_supplicant below would stay on wlan0. So
# a process of its own does the cleanup then. It keeps fd 9 open, and its sleeps
# do not: the lock is free as soon as wlan0 is, and not before.
watch_script() {
	setsid sh -c '
		while [ -d "$2" ] && kill -0 "$1"; do sleep 1 9>&-; done
		[ -d "$2" ] || exit 0
		# the script may have gone before the pid was written
		sleep 1 9>&-
		pid=$(cat "$2/pid") && kill "$pid"
		i=0
		while [ -n "$pid" ] && [ $i -lt 5 ] && kill -0 "$pid"; do
			i=$((i + 1))
			sleep 1 9>&-
		done
		rm -rf "$2"
	' wifiscan $$ "$1" </dev/null >/dev/null 2>&1 &
	watcher=$!
}

# 1) wpa_cli (when wpa_supplicant runs with a control socket): scan + scan_results
if command -v wpa_cli >/dev/null 2>&1; then
	# wpa_supplicant only runs once a network has been saved, so on first setup
	# there is nothing for wpa_cli to talk to: run one for the scan alone.
	if ! supplicant_runs; then
		tmp=$(mktemp -d /tmp/wifiscan.XXXXXX) && {
			echo 'ctrl_interface=/var/run/wpa_supplicant' > "$tmp/conf"
			watch_script "$tmp"
			wpa_supplicant -B -i "$DEV" -D nl80211,wext -c "$tmp/conf" -P "$tmp/pid" >/dev/null 2>&1 9>&-
			sleep 1
		}
	elif ! wpa_cli -i "$DEV" ping >/dev/null 2>&1; then
		# Settings saved before setnetwork wrote a ctrl_interface.
		error="save the Wi-Fi settings once more, then scan again"
	fi
	# FAIL-BUSY is a scan already under way, whose results are as good.
	case "$(wpa_cli -i "$DEV" scan 2>/dev/null)" in
		OK | FAIL-BUSY)
			sleep 4
			sr=$(wpa_cli -i "$DEV" scan_results 2>/dev/null) && scanned=1
			;;
		*) sr="" ;;
	esac
	cleanup
	raw=$(printf '%s\n' "$sr" | awk -F'\t' '
		NR>1 && NF>=5 && $5!="" {
			sec="open";
			if ($4 ~ /WPA2/) sec="WPA2"; else if ($4 ~ /WPA/) sec="WPA"; else if ($4 ~ /WEP/) sec="WEP";
			print $3"|"sec"|"$5
		}')
fi

# 2) fallback to iwlist
if [ -z "$raw" ] && command -v iwlist >/dev/null 2>&1; then
	iw=$(iwlist "$DEV" scan 2>/dev/null) && scanned=1
	raw=$(printf '%s\n' "$iw" | awk '
		/Signal level/      { s=$0; sub(/.*Signal level[=:]/,"",s); sub(/[ ].*/,"",s); sig=s }
		/Encryption key:on/  { enc=1 }
		/Encryption key:off/ { enc=0 }
		/IEEE 802.11i\/WPA2/ { sec="WPA2" }
		/WPA Version 1/      { if (sec=="") sec="WPA" }
		/ESSID:/ {
			e=$0; sub(/.*ESSID:"/,"",e); sub(/"[ ]*$/,"",e);
			if (e!="" && e!="<hidden>")
				printf "%s|%s|%s\n", sig, (enc ? (sec ? sec : "WEP") : "open"), e;
			sig=""; enc=0; sec=""
		}')
fi

[ -n "$raw" ] || [ -n "$scanned" ] || fail "$error"

# dedup by ssid keeping the strongest signal (largest dBm)
dedup=$(printf '%s\n' "$raw" | awk -F'|' '
	$3!="" { if (!($3 in seen) || $1+0 > sig[$3]+0) { sig[$3]=$1; sec[$3]=$2; seen[$3]=1 } }
	END { for (s in seen) print sig[s]"|"sec[s]"|"s }')

networks=""
OLDIFS=$IFS
IFS='
'
for line in $dedup; do
	[ -z "$line" ] && continue
	sig=${line%%|*}; rest=${line#*|}; sec=${rest%%|*}; ssid=${rest#*|}
	[ -z "$ssid" ] && continue
	networks="$networks${networks:+,}{\"ssid\":\"$(json_str "$ssid")\",\"signal\":$(num "$sig"),\"security\":\"$(json_str "$sec")\"}"
done
IFS=$OLDIFS

printf '{"networks":[%s],"error":""}' "$networks"
