#!/usr/bin/haserl
<%in p/common.cgi %>

<%
params="address dhcp gateway hostname nameserver netmask interface wlan_ssid wlan_password"

# -x, so these are the two interfaces and not every name containing them. The
# loose form matched veth0, br-eth0 and eth0.100 as well, and those reach an
# href, a page heading and a setnetwork argument.
network_list="$(ls /sys/class/net | grep -x -e eth0 -e wlan0)"
# Four U-Boot variables, one read of the environment. fw_printenv costs about
# 50 ms on this flash -- it is the single most expensive thing this page does --
# and asking it four separate times was a fifth of a second for nothing. The
# loop forks nothing: `case` on each line.
#
# wlandev is the adapter the firmware loads a driver for and netaddr_fallback
# the address it parks the Ethernet port on while it does. Until this page
# wrote them the only way to set either was a shell (#457).
network_wlan_ssid=""
network_wlan_password=""
network_adapter=""
network_fallback=""
modem_power=""
modem_apn=""
wlanap_mode=""
wlanap_ssid=""
wlanap_pass=""
wlanap_ip=""
env_netmode=""
env_diag=""
while IFS="=" read -r _k _v; do
	case "$_k" in
		wlanssid) network_wlan_ssid=$_v ;;
		wlanpass) network_wlan_password=$_v ;;
		wlandev) network_adapter=$_v ;;
		netaddr_fallback) network_fallback=$_v ;;
		netmode) env_netmode=$_v ;;
		modem) modem_power=$_v ;;
		modem_apn) modem_apn=$_v ;;
		wlanap) wlanap_mode=$_v ;;
		wlanapssid) wlanap_ssid=$_v ;;
		wlanappass) wlanap_pass=$_v ;;
		wlanapip) wlanap_ip=$_v ;;
	esac
	case "$_k" in
		wlanpass) env_diag="${env_diag}wlanpass=<hidden>
" ;;
		wlanappass) env_diag="${env_diag}wlanappass=<hidden>
" ;;
		*) case "${_k}=${_v}" in
			*wlan*|*netaddr*) env_diag="${env_diag}${_k}=${_v}
" ;;
		esac ;;
	esac
done <<EOF
$(fw_printenv 2>/dev/null)
EOF
env_wlanssid=$network_wlan_ssid
network_wlan_password_env=$network_wlan_password

# The adapters THIS firmware can actually bring up.
#
# /etc/wireless/{usb,sdio,modem} name 66 boards between them, and offering all
# 66 asks the owner of a camera to pick their hardware out of a catalogue. It
# is also a catalogue of things that cannot work here: an image ships one or
# two wireless drivers, so nearly every id in those scripts modprobes a module
# that is not on this camera and could only fail.
#
# An entry survives on two conditions. Every module its arm loads has to be
# present under /lib/modules -- exact, not a guess, and what cuts 66 to single
# figures. And where the id names a SoC it has to be this camera's: those
# entries differ only in which pad they raise before the modprobe, and another
# board's pad is another board's wiring. Ids naming no SoC are kept.
#
# One more cut is a decision the image itself has recorded, not a guess from
# its tree: it may name its own adapters outright, one id per line in
# /etc/wireless/adapters. The arm scripts ship to every image alike, so a
# board whose radio is held powered off until its pad is raised still sees
# the same driver's generic arm, the one that loads the module and leaves the
# rail down -- an option that can only promise a dongle that never appears.
# The file narrows and cannot invent: an id the modules or the SoC would
# refuse stays refused whatever it names.
#
# The scan returns only what is offered, and never asks what this camera is
# already set to. An adapter wlandev names that no cut here would admit is
# not hidden: the renderer lists it apart, marked as set on this camera but
# not offered by this firmware, and the save accepts it back -- so the value
# the camera already carries stays visible and manageable instead of reading
# as no adapter at all.
#
# NOTHING IS ADDED TO THE IMAGE BY THIS. The scripts are the firmware's own and
# ship on every camera already; this reads them.
#
# Scanned ONCE into a cache, and the scan itself forks nothing per candidate.
# The first cut of this called out to `echo | grep` for every module of every
# id and re-scanned for each caller -- some 800 processes, which took a
# 1 GHz camera 2.9 s to render this page against 0.2 s for its neighbours.
# Everything per-candidate is a `case` on strings now, and the whole page costs
# one find and four awks.
adapter_cache=""
adapter_scan() {
	[ -n "$adapter_cache" ] && return
	local cache_file="/tmp/webui/adapters.cache"
	local ref stale="" scan_dirs="" newer="" cached=""
	# The image's own declaration of the adapters it supports, if it makes
	# one: /etc/wireless/adapters, one id per line. Read BEFORE anything
	# judges anything, because two things below compare against the same
	# answer: the cache says which declaration the list it holds was
	# judged with, and a fresh scan narrows by the declaration there is
	# now. Every line is trimmed, so an indented comment is a comment and
	# a line of blanks is nothing; blank and # lines are dropped and the
	# rest squeezed to single spaces, so the match below is one case on a
	# wrapped word. Empty is no declaration at all -- the same answer a
	# missing file is: a file holding only blanks and comments has not
	# decided anything.
	local d="" allowed=""
	[ -r /etc/wireless/adapters ] && d=$(awk '
		{ gsub(/[ \t\r]+/, " "); sub(/^ /, ""); sub(/ $/, "") }
		$0 == "" || /^#/ { next }
		{ ids = ids $0 " " }
		END { sub(/ $/, "", ids); printf "%s", ids }
		' /etc/wireless/adapters 2>/dev/null)
	[ -n "$d" ] && allowed=" $d "
	if [ -f "$cache_file" ] && [ ! -L "$cache_file" ]; then
		# The page and the OS release, the files this list reads beside the
		# tree. The declaration is deliberately not in this loop: the cache
		# carries the answer it was judged with, and the comparison below
		# catches that answer changing -- created, edited or deleted --
		# which a newer-than test cannot, a deleted file leaving nothing
		# to be newer.
		for ref in /etc/os-release /var/www/cgi-bin/network.cgi; do
			[ "$ref" -nt "$cache_file" ] && { stale=1; break; }
		done
		if [ -z "$stale" ]; then
			for ref in /lib/modules /etc/wireless; do
				[ -d "$ref" ] && scan_dirs="$scan_dirs $ref/"
			done
			if [ -n "$scan_dirs" ]; then
				newer=$(find $scan_dirs -newer "$cache_file" 2>/dev/null) || stale=1
				[ -n "$newer" ] && stale=1
			fi
		fi
		if [ -z "$stale" ]; then
			cached=$(cat "$cache_file" 2>/dev/null)
			# The last line records the declaration the list was judged
			# with, exactly as the read above reports it now. A cache
			# without the line predates it; any other answer means the
			# declaration has changed since. Both re-scan.
			case "$cached" in
			*"#sig=$d")
				cached="${cached%"#sig=$d"}"
				if [ -n "$cached" ]; then
					adapter_cache="$cached"
					return
				fi ;;
			esac
		fi
	fi
	local have_list scan_ok=1
	have_list=$(find /lib/modules -name '*.ko' 2>/dev/null) || scan_ok=""
	local have=" $(printf '%s\n' "$have_list" | sed 's|.*/||; s|\.ko$||' | tr '\n' ' ') "
	local bus f id pad tok ms m ok driver parsed
	local TAB=$(printf '\t')
	for bus in usb sdio modem; do
		f="/etc/wireless/$bus"
		[ -r "$f" ] || continue
		parsed=$(awk '
	/^if \[ "\$1" = "/ { split($0, a, "\""); id = a[4]; mods = ""; pad = "-"; next }
	id != "" && /set_gpio/ {
		if (pad == "-") { n = split($0, g, /[ \t]+/); for (k = 1; k < n; k++) if (g[k] == "set_gpio") pad = g[k + 1] }
	}
	id != "" && /modprobe/ {
		m = $0; sub(/.*modprobe[ \t]+/, "", m); sub(/[ \t].*/, "", m); mods = mods " " m
	}
	id != "" && /^fi/ {
		tok = "-"
		n = split(id, part, "-")
		for (k = 1; k <= n; k++)
			if (part[k] ~ /^(t[0-9]+|hi[0-9]{4}[a-z0-9]*|gk[0-9]{4}[a-z0-9]*|ssc[0-9]{3}[a-z0-9]*)$/) tok = part[k]
		print id "\t" pad "\t" tok "\t" mods
		id = ""
	}
' "$f") || { scan_ok=""; continue; }
		# One pass: the id, the pad it raises first, the SoC its name claims,
		# and every module it loads. Doing the name-splitting here keeps the
		# shell loop below free of subshells.
		while IFS="$TAB" read -r id pad tok ms; do
			[ -n "$id" ] || continue
			# The cut the image records, argued above. Nothing here is
			# exempt for being what the camera is already set to: the
			# renderer and the save keep that value visible and accepted
			# on their own, and a scan that bent for it would list an
			# unsupported adapter as offered and cache it as such.
			if [ -n "$allowed" ]; then
				case "$allowed" in *" $id "*) ;; *) continue ;; esac
			fi
			ok=1
			driver=""
			for m in $ms; do
				case "$have" in *" $m "*) ;; *) ok="" ;; esac
				# mac80211 and cfg80211 are the 802.11 stack, not a device
				# driver: an arm loading only those brings nothing up.
				# /etc/wireless/usb has one -- mt7601u-t31-camhi modprobes
				# mac80211 and stops, on images carrying no mt7601u at all --
				# and offering it is offering a failure.
				case "$m" in mac80211|cfg80211|rfkill) ;; *) driver="$m" ;; esac
			done
			[ -n "$ok" ] && [ -n "$driver" ] || continue
			if [ "$tok" != "-" ]; then
				case "$soc" in
					"$tok"*) ;;
					*) case "$tok" in "$soc"*) ;; *) continue ;; esac ;;
				esac
			fi
			adapter_cache="${adapter_cache}${bus}${TAB}${driver}${TAB}${id}${TAB}${pad}
"
		done <<EOF
$parsed
EOF
	done
	# Only persist a complete, non-empty scan; a transient error must retry next request.
	if [ -n "$scan_ok" ] && [ -n "$adapter_cache" ] && [ -d /tmp/webui ] && [ ! -L /tmp/webui ] && [ -w /tmp/webui ]; then
		local tmp_cache
		tmp_cache=$(mktemp /tmp/webui/adapters.cache.XXXXXX 2>/dev/null)
		if [ -n "$tmp_cache" ]; then
			# The signature line travels with the list: the declaration
			# answer this scan narrowed by, so a later read can tell the
			# list it holds from what another declaration would produce.
			printf '%s#sig=%s\n' "$adapter_cache" "$d" > "$tmp_cache" 2>/dev/null &&
				mv -f "$tmp_cache" "$cache_file" 2>/dev/null || rm -f "$tmp_cache" 2>/dev/null
		fi
	fi
	# A scan that finds nothing must not re-run on every later call.
	[ -n "$adapter_cache" ] || adapter_cache="$TAB$TAB$TAB"
}

# bus, driver, id, pad -- for one bus.
adapter_list() {
	adapter_scan
	printf '%s' "$adapter_cache" | awk -F'\t' -v b="$1" '$1 == b { print $2 "\t" $3 "\t" $4 }'
}

# Just the ids, for the places that only need to know what is legal.
adapter_ids() {
	adapter_list "$1" | cut -f2
}

# The word a person uses for the interface, with the kernel's name kept beside
# it rather than instead of it. Someone setting up a camera thinks "Wi-Fi";
# someone reading a support thread thinks "wlan0", and the two have to be the
# same row on the screen or the page is teaching a private vocabulary.
iface_word() {
	case "$1" in
		eth0) printf 'Ethernet' ;;
		wlan0) printf 'Wi-Fi' ;;
		# Escaped: the two words above are literals, but anything else is a
		# device name on its way into page text, and a kernel interface name
		# may hold characters that are markup here.
		*) esc "$1" ;;
	esac
}

# Will the firmware actually apply this interface's file at boot?
#
# /etc/init.d/S40network branches on one variable and nothing else. With an
# adapter set it loads that driver, `ifup wlan0`, and then puts eth0 on
# `ifconfig eth0 ${netaddr_fallback:-192.168.2.10}` -- a static address with no
# gateway, and NOT `ifup eth0`, so /etc/network/interfaces.d/eth0 is never
# read. With no adapter set it is the other way round: `ifup eth0`, and no
# wireless driver is ever loaded so wlan0 does not exist at all.
#
# The page has to know this or it lies twice: it offers a form whose file
# nothing will open, and it raises a restart banner for a difference no
# restart can resolve.
# Is the configured adapter a cellular modem rather than Wi-Fi? Asked of the
# script itself rather than of the filtered list, so the answer holds for an id
# this image has no driver for -- which is exactly the camera whose owner needs
# to be told the truth about it.
adapter_is_modem() {
	[ -n "$network_adapter" ] || return 1
	grep -qF "\"$network_adapter\"" /etc/wireless/modem 2>/dev/null
}

# What the installed S40network does with eth0 beside a wireless adapter. Read
# from the script itself, because updatewebui puts this page on firmware of any
# age. Newer firmware keeps eth0 on DHCP from its file while no Wi-Fi network
# is saved, and once one is brings eth0 and wlan0 both up from their files,
# the cable preferred -- unless `netmode wifi` asks for the older Wi-Fi-only
# layout, where eth0 sits on the fixed fallback address. Older firmware parks
# eth0 on that fixed address as soon as there is a wireless adapter.
# env_wlanssid and env_netmode were read in the single fw_printenv pass above.
fw_s40_has() {
	grep -qF "$1" /etc/init.d/S40network 2>/dev/null
}
eth0_beside_wifi() {
	[ -e /sys/class/net/eth0 ] || return 1
	if [ -z "$env_wlanssid" ]; then
		fw_s40_has 'fw_printenv -n wlanssid'
	else
		[ "$env_netmode" != wifi ] && fw_s40_has 'start_dual'
	fi
}

# eth0 on the dual layout once a Wi-Fi network is saved: up from boot, but
# its file is read only when a cable arrives. Every other interface the boot
# script reads, it reads at boot. Only meaningful where iface_is_booted holds.
waits_for_cable() {
	[ "$1" = "eth0" ] && [ -n "$network_adapter" ] && [ -n "$env_wlanssid" ]
}

iface_is_booted() {
	if [ -z "$network_adapter" ]; then
		[ "$1" = "eth0" ]
		return
	fi
	# set_wireless tries usb, then sdio, then modem. A modem takes the third
	# arm, which runs `ifup usb0` and `ifup eth1` -- wlan0 is never brought up
	# at all, and eth0 still gets the fixed address. So on a modem camera
	# NEITHER of the two interfaces this page edits comes up from its file, and
	# saying wlan0 does would promise a restart that changes nothing.
	adapter_is_modem && return 1
	[ "$1" = "eth0" ] && { eth0_beside_wifi; return; }
	[ "$1" = "wlan0" ]
}

# A change sbin/netapply is holding open, waiting for proof the camera can
# still be reached on it before it is kept. Sets pending_token, pending_iface
# and pending_phase (starting, applying, then applied). pending_dead is set
# when the record is there and its process is not: a worker that was killed,
# which leaves the file the camera boots from on the previous settings.
netapply_pending() {
	local p
	pending_token=""; pending_iface=""; pending_phase=""; pending_dead=""
	p=$(cat /tmp/netapply.pending 2>/dev/null) || return 1
	set -- $p
	pending_token=$2
	pending_iface=$3
	pending_phase=$4
	[ -n "$1" ] && kill -0 "$1" 2>/dev/null && return 0
	pending_dead=1
	return 1
}

# Takes the one-change-at-a-time record, atomically: noclobber creates it only
# if it is not there, so of two saves at once only one gets it. A record whose
# process is gone is left from a worker that was killed, and is cleared.
netapply_hold() {
	netapply_pending
	[ -n "$pending_dead" ] && rm -f /tmp/netapply.pending
	(set -C; echo "$$ $1 $2 starting" > /tmp/netapply.pending) 2>/dev/null
}

# How long a fixed address is held open for proof that it can be reached.
# netapply keeps it as soon as the browser that saved it connects to the new
# address -- a sign-in page is enough. Asking for a confirmation request
# instead put a sign-in in the way, since a session belongs to the address it
# was made at, and the change rolled back under the form (#690). The window
# is still long enough for that sign-in, the one proof left when the browser
# reaches the camera some other way. A DHCP change has no address for the
# browser to follow -- its lease is the proof -- so it keeps the short window.
# Both are passed to netapply, so the notice below and the rollback cannot
# disagree.
netapply_wait=180
netapply_wait_dhcp=30

# "token outcome" of the last change netapply finished, for TOKEN ($1).
netapply_outcome() {
	local t o
	read -r t o 2>/dev/null < /tmp/netapply.done
	[ "$t" = "$1" ] && outcome=$o
}

# What the page tells the owner a finished change came to. A finished change
# has moved the kernel's address -- to the new one, or back again -- so the
# cache the signature bar reads is rebuilt here, where the outcome is first
# seen: nothing else would rebuild it before majestic next restarts (#810).
netapply_report() {
	[ -n "$1" ] && update_caminfo
	case "$1" in
		kept)
			redirect_to "network.cgi?iface=${edit_iface}" "success" "Network settings kept." ;;
		unsaved)
			redirect_to "network.cgi?iface=${edit_iface}" "warning" \
				"The new network settings are in effect, but they could not be saved, so the camera goes back to the previous ones when it restarts. The log has the reason." ;;
		rolledback)
			redirect_to "network.cgi?iface=${edit_iface}" "danger" \
				"That change was not confirmed in time, so the previous settings were put back." ;;
	esac
}

# The interface the camera is on. The default route names it when there is
# one and it is one of the two edited here; a route through a tunnel or a
# modem must not point the form at a file it cannot show. Without one -- a
# static setup with no gateway, which is what a save on this page can
# produce -- it is the interface the firmware's boot script brought up from
# its file, which is also the only file a restart will read.
now_iface=""
for i in $network_list; do
	[ "$i" = "$network_interface" ] && now_iface=$i
done
if [ -z "$now_iface" ]; then
	if [ -n "$network_adapter" ] && echo "$network_list" | grep -qx wlan0; then
		now_iface=wlan0
	else
		now_iface=eth0
	fi
fi

# The interface the page is ABOUT -- which is a different question, and
# conflating the two is the fault this page was reported for. The select used
# to name only the file a save would land in, while every field on the form
# went on showing the interface the camera happened to be using: picking
# wlan0 on a camera plugged into Ethernet and pressing Save wrote eth0's
# address into wlan0's file, said nothing about when it would take effect,
# and had reverted to eth0 by the next page load (#458).
#
# Now it is a tab strip, the whole page follows it, and the only thing the
# form carries is which interface it is editing. `?iface=` is honoured only
# for an interface this camera actually has: it reaches awk and setnetwork
# arguments below, and it comes from the query string.
edit_iface=""
for i in $network_list; do
	[ "$i" = "${POST_network_interface:-$GET_iface}" ] && edit_iface=$i
done
[ -z "$edit_iface" ] && edit_iface=$now_iface

# Two readings, kept apart, because they are only the same thing between a
# restart and the next save. sbin/setnetwork writes
# /etc/network/interfaces.d/<iface> and applies nothing but the hostname; the
# boot script's ifup is what reads the file, so a saved address exists nowhere
# but in that file until the camera restarts. The FORM shows the file, since
# that is what it edits. The CARD shows the kernel, since that is what
# "current connection" means. The form used to be drawn from the kernel too,
# so a static address that had just been saved came back as the DHCP lease
# still in use, and the only place the save was visible was the file dumped
# under Diagnostics (OpenIPC/majestic#311).
_ip4_routes=""
_ip4_routes_loaded=""
_resolv_ns=""
_resolv_loaded=""
_wpa_parsed=""
_wpa_now_ssid=""
_wpa_now_psk=""
net_read_invalidate() {
	_ip4_routes=""; _ip4_routes_loaded=""
	_resolv_ns=""; _resolv_loaded=""
	_wpa_parsed=""; _wpa_now_ssid=""; _wpa_now_psk=""
}
net_read() {
	local f="/etc/network/interfaces.d/$1"
	local k a b c d line tok gw dev prev
	# While netapply holds a change open the file keeps the previous stanza
	# -- the one the camera comes back on if it restarts -- and the stanza
	# being tried is beside it.
	netapply_pending && [ "$pending_iface" = "$1" ] && [ -f "/tmp/netapply.new.$1" ] &&
		f="/tmp/netapply.new.$1"
	# This interface's own hardware address. sysinfo's network_macaddr is the
	# DEFAULT ROUTE's, which is a different interface as soon as there are two
	# -- the eth0 tab was printing wlan0's address under eth0's name.
	now_macaddr=""
	[ -r "/sys/class/net/$1/address" ] && read -r now_macaddr < "/sys/class/net/$1/address" 2>/dev/null
	cfg_mode=""; cfg_address=""; cfg_netmask=""; cfg_gateway=""; cfg_nameserver=""
	if [ -r "$f" ]; then
		while read -r k a b c d || [ -n "$k" ]; do
			case "$k" in
				iface) [ -z "$cfg_mode" ] && cfg_mode=$c ;;
				address) [ -z "$cfg_address" ] && cfg_address=$a ;;
				netmask) [ -z "$cfg_netmask" ] && cfg_netmask=$a ;;
				gateway) [ -z "$cfg_gateway" ] && cfg_gateway=$a ;;
				pre-up)
					if [ -z "$cfg_nameserver" ] && [ "$a" = "echo" ] && [ "$b" = "nameserver" ]; then
						cfg_nameserver=$c
					fi
					;;
			esac
		done < "$f"
	fi

	# Empty here is an absence, not a failed reading: the tools are busybox's
	# own, and an interface with no address, no route or no resolver is a
	# fact about it that the file may well disagree with.
	local inet=$(ifconfig "$1" 2>/dev/null | sed -n 's/.*inet addr:\([^ ]*\).*Mask:\([^ ]*\).*/\1 \2/p')
	now_address=${inet% *}
	now_netmask=${inet#* }
	if [ -z "$_ip4_routes_loaded" ]; then
		_ip4_routes=$(ip -4 route 2>/dev/null)
		_ip4_routes_loaded=1
	fi
	now_gateway=""
	while read -r line || [ -n "$line" ]; do
		case "$line" in
			default\ *)
				gw=""; dev=""; prev=""
				for tok in $line; do
					[ "$prev" = "via" ] && gw=$tok
					[ "$prev" = "dev" ] && dev=$tok
					prev=$tok
				done
				if [ "$dev" = "$1" ] && [ -n "$gw" ]; then
					now_gateway=$gw
					break
				fi
				;;
		esac
	done <<EOF
$_ip4_routes
EOF
	# /etc/resolv.conf is the camera's, not this interface's. Reported beside
	# three empty boxes on an interface that is not up, it read as a resolver
	# eth0 had been given -- so it is shown only where there is a connection
	# for it to belong to.
	if [ -z "$_resolv_loaded" ]; then
		_resolv_loaded=1
		if [ -r /etc/resolv.conf ]; then
			while read -r k a b || [ -n "$k" ]; do
				if [ "$k" = "nameserver" ]; then
					_resolv_ns=$a
					break
				fi
			done < /etc/resolv.conf
		fi
	fi
	now_nameserver=""
	[ -n "$now_address" ] && now_nameserver=$_resolv_ns
	# A live udhcpc for the interface is what being on DHCP means; ifup
	# leaves its pid where ifdown will look for it. An address with no
	# udhcpc behind it is static. No address at all is neither, and the card
	# says so rather than picking one.
	local pid=""
	[ -r "/var/run/udhcpc.$1.pid" ] && read -r pid < "/var/run/udhcpc.$1.pid" 2>/dev/null
	if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
		now_mode=dhcp
	elif [ -n "$now_address" ]; then
		now_mode=static
	else
		now_mode=""
	fi
	# The wireless network in use is the one wpa_supplicant was started
	# with: the pre-up wrote it from the U-Boot variables of that moment,
	# and a later save changes the variables and nothing else.
	# Whether a cable or an access point is there. Only "0" is a reading: the
	# file cannot be read on an interface that is administratively down, and
	# that silence is not the same as a link that is known to be dark.
	now_carrier=""
	[ -r "/sys/class/net/$1/carrier" ] && read -r now_carrier < "/sys/class/net/$1/carrier" 2>/dev/null
	if [ "$1" = "wlan0" ]; then
		if [ -z "$_wpa_parsed" ]; then
			_wpa_parsed=1
			if [ -r /tmp/wpa_supplicant.conf ]; then
				while read -r line || [ -n "$line" ]; do
					case "$line" in
						ssid=\"*\")
							[ -z "$_wpa_now_ssid" ] && { _wpa_now_ssid=${line#ssid=\"}; _wpa_now_ssid=${_wpa_now_ssid%\"}; }
							;;
						psk=*)
							if [ -z "$_wpa_now_psk" ]; then
								tok=${line#psk=}
								case "$tok" in *[!0-9a-f]*|"") ;; *) _wpa_now_psk=$tok ;; esac
							fi
							;;
					esac
				done < /tmp/wpa_supplicant.conf
			fi
		fi
		now_ssid=$_wpa_now_ssid
		now_psk=$_wpa_now_psk
	else
		now_ssid=""
		now_psk=""
	fi
}

# True while the file says something the kernel is not doing. Judged from the
# two readings every time rather than flagged at save time, so it clears
# itself on a restart, on a save that puts things back, and for a file edited
# by hand -- a flag left in /tmp would say "waiting for a restart" about a
# change that had since been undone.
#
# An interface the boot script will not read is never pending, however far its
# file has drifted: on a camera with an adapter set, eth0's file says DHCP for
# ever while the kernel holds the static fallback, and judging that difference
# raised a restart banner that no restart could clear.
#
# Nor is eth0 waiting for a cable with nothing on it. With Wi-Fi and Ethernet
# both in use, the firmware raises eth0 and reads its file only once a cable
# arrives, so a camera booted on Wi-Fi with the cable out has eth0 up, dark
# and empty -- and boots straight back into that state, which kept the banner
# up through every restart the banner asked for (#720). The cable arriving is
# what applies the file, not a restart. Narrowly that: a fixed address stays
# on a dark interface, so one that has an address is still judged, and an
# interface the boot script reads AT boot -- Wi-Fi among them -- is judged
# however dark it is, since its file has had its chance and a restart gives
# it another. The wireless credentials below are judged either way.
net_pending() {
	iface_is_booted "$1" || return 1
	[ -n "$cfg_mode" ] || return 1
	if waits_for_cable "$1" && [ -z "$now_mode" ] && [ "$now_carrier" = "0" ]; then
		:
	elif [ "$cfg_mode" != "$now_mode" ]; then
		return 0
	elif [ "$cfg_mode" = "static" ]; then
		[ "$cfg_address" = "$now_address" ] || return 0
		[ "$cfg_netmask" = "$now_netmask" ] || return 0
		[ "$cfg_gateway" = "$now_gateway" ] || return 0
		[ "$cfg_nameserver" = "$now_nameserver" ] || return 0
	fi
	if [ "$1" = "wlan0" ] && [ -n "$now_ssid" ] && command -v wpa_passphrase >/dev/null; then
		[ "$network_wlan_ssid" = "$now_ssid" ] || return 0
		local psk=$(wpa_passphrase "$network_wlan_ssid" "$network_wlan_password" 2>/dev/null | sed -n 's/^[[:space:]]*psk=//p')
		[ "$psk" = "$now_psk" ] || return 0
	fi
	return 1
}

# The banner is a statement about the CAMERA, so it asks every interface and
# not just the one on screen -- otherwise a save made on one tab stopped
# announcing itself the moment you looked at the other. The loop leaves the
# readings on the edited interface, which is what the rest of the page draws.
any_pending=""
_net_last_iface=""
for i in $network_list; do
	net_read "$i"
	_net_last_iface=$i
	net_pending "$i" && any_pending=1
done
[ "$_net_last_iface" = "$edit_iface" ] || net_read "$edit_iface"

# The browser arriving with the token -- at the new address, or over a
# connection the change did not touch -- is the proof netapply waits for.
# Hex only: it becomes part of a file name.
if [ -n "$GET_confirm" ]; then
	case "$GET_confirm" in *[!0-9a-f]*) GET_confirm="" ;; esac
fi
# Reaching this URL is the proof, so the request that does is what confirms;
# the answer waits for netapply to say what it did with it, since the window
# can close between the two.
if [ -n "$GET_confirm" ]; then
	outcome=""
	if netapply_pending && [ "$pending_token" = "$GET_confirm" ] && [ "$pending_phase" = "applied" ]; then
		touch "/tmp/netapply.ok.$GET_confirm"
		i=0
		while [ $i -lt 30 ] && ! netapply_outcome "$GET_confirm"; do
			i=$((i + 1))
			usleep 100000
		done
	else
		netapply_outcome "$GET_confirm"
	fi
	netapply_report "$outcome"
	if [ "$pending_token" = "$GET_confirm" ] && [ -n "$pending_dead" ]; then
		redirect_to "network.cgi?iface=${edit_iface}" "danger" \
			"Applying that change was interrupted. The previous settings are the saved ones, and the camera comes back on them when it restarts."
	fi
fi

if [ "$REQUEST_METHOD" = "POST" ]; then
	case "$POST_action" in
		changemac)
			# Which addresses are usable is the firmware's call, not this
			# page's. Shape is all a regex can check, and the camera refuses
			# more than that -- the bootloader placeholders it repairs at boot,
			# a multicast address, the all-zero one. Accepting any of those
			# here reported success, asked for a reboot, and brought the camera
			# back on a different address than the one that was typed, because
			# the boot-time repair had replaced it.
			#
			# So it asks the applet that owns the rule and reports what it
			# says. Empty is answered first: called with no address, set_mac
			# mints a fresh random one, which is not what an empty field means.
			#
			# The reflected value is escaped. The flash message is rendered as
			# HTML by notice(), and this is the one handler that echoes a POST
			# field back into it.
			mac_shown=$(esc "$POST_mac_address" | tr -d '\r\n')

			if [ -z "$POST_mac_address" ]; then
				redirect_back "warning" "Empty MAC address."
			elif command -v set_mac >/dev/null 2>&1; then
				# stderr only -- the applet prints the address it stored on stdout.
				if mac_err=$(set_mac "$POST_mac_address" 2>&1 >/dev/null); then
					update_caminfo
					touch /tmp/system-reboot
					redirect_back "success" "MAC address updated."
				else
					# The applet's own sentence already names the address,
					# so it is shown as-is rather than with it appended twice.
					mac_err=$(printf '%s' "${mac_err#set_mac: }" | tr -d '\r\n')
					redirect_back "warning" "$(esc "${mac_err:-Invalid MAC address: $POST_mac_address}" | tr -d '\r\n')"
				fi
			elif echo "$POST_mac_address" | grep -Eiq '^([0-9a-f]{2}[:-]){5}([0-9a-f]{2})$'; then
				# Firmware without the applet: shape is all there is to go on.
				fw_setenv ethaddr "$POST_mac_address"
				update_caminfo
				touch /tmp/system-reboot
				redirect_back "success" "MAC address updated."
			else
				redirect_back "warning" "Invalid MAC address: ${mac_shown}"
			fi
			;;

		adapter)
			# The id becomes the argument of a shell script the boot runs as
			# root, so it is accepted only by being one of the ids that script
			# already answers to. Empty is the other legal value and means no
			# wireless adapter at all.
			adapter_ok=""
			[ -z "$POST_network_adapter" ] && adapter_ok=1
			# The value already set counts as legal whatever the filter thinks
			# of it. adapter_ids only offers what this image can load, and a
			# camera configured before that filter existed -- or by hand, or by
			# a firmware that shipped another driver -- must be able to save the
			# rest of this card without its adapter being refused or wiped.
			[ -n "$network_adapter" ] && [ "$POST_network_adapter" = "$network_adapter" ] && adapter_ok=1
			for i in $(adapter_ids usb; adapter_ids sdio; adapter_ids modem); do
				[ "$i" = "$POST_network_adapter" ] && adapter_ok=1
			done
			[ -z "$adapter_ok" ] && set_error_flag "Unknown wireless adapter: $(esc "$POST_network_adapter")"

			# Every octet 0-255. Four groups of up to three digits also
			# describes 999.999.999.999, which would reach fw_setenv and leave
			# the Ethernet port with no usable address after a restart -- on a
			# camera whose Wi-Fi is the only other way in.
			if [ -n "$POST_network_fallback" ] &&
				! echo "$POST_network_fallback" | grep -Eq '^((25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])\.){3}(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])$'; then
				set_error_flag "Ethernet fallback address is not an IPv4 address: $(esc "$POST_network_fallback")"
			fi

			if [ -z "$error" ]; then
				# fw_setenv with no value deletes the variable, which is what
				# an empty choice has to mean: the boot script tests
				# `[ -n "$dev" ]`, so a variable set to the empty string and
				# one that is absent behave alike there, but only the absent
				# one leaves the environment as a camera without an adapter
				# has it.
				# fw_setenv writes flash and can fail -- a full or bad-block
				# environment sector, a read-only mount. Reporting a save that
				# did not happen is bad here in a particular way: the answer it
				# gives is "restart the camera", and a camera restarted onto an
				# adapter that was never stored comes back somewhere its owner
				# may not be able to reach.
				#
				# The second write is guarded by the first: wlandev alone
				# decides whether there is Wi-Fi at all, so if the fallback
				# address cannot be stored the adapter is put back rather than
				# left set with an unknown Ethernet address beside it.
				if [ -n "$POST_network_adapter" ]; then
					out=$(fw_setenv wlandev "$POST_network_adapter" 2>&1)
				else
					out=$(fw_setenv wlandev 2>&1)
				fi
				if [ $? -ne 0 ]; then
					redirect_back "danger" "The wireless adapter was not saved: $(esc "$out")"
				fi

				if [ -n "$POST_network_fallback" ]; then
					out=$(fw_setenv netaddr_fallback "$POST_network_fallback" 2>&1)
				else
					out=$(fw_setenv netaddr_fallback 2>&1)
				fi
				if [ $? -ne 0 ]; then
					if [ -n "$network_adapter" ]; then
						fw_setenv wlandev "$network_adapter" 2>/dev/null
					else
						fw_setenv wlandev 2>/dev/null
					fi
					redirect_back "danger" "The Ethernet fallback address was not saved, so the adapter was left as it was: $(esc "$out")"
				fi

				update_caminfo
				touch /tmp/system-reboot
				redirect_to "network.cgi" "success" \
					"Wireless adapter saved. It takes effect when the camera restarts."
			fi
			;;

		wlanap)
			[ -x /etc/init.d/S41wlanap ] || redirect_back "danger" "SoftAP package is not installed on this camera."
			if [ -n "$HTTP_ORIGIN" ]; then
				_req_host="${HTTP_ORIGIN#*://}"
				_req_host="${_req_host%%/*}"
				[ "$_req_host" = "$HTTP_HOST" ] || redirect_back "danger" "Cross-site request refused."
			elif [ -n "$HTTP_REFERER" ]; then
				_req_host="${HTTP_REFERER#*://}"
				_req_host="${_req_host%%/*}"
				[ "$_req_host" = "$HTTP_HOST" ] || redirect_back "danger" "Cross-site request refused."
			fi
			case "$POST_wlanap_mode" in
				""|off|auto|always) ;;
				*) set_error_flag "Choose Default, Off, Automatic fallback, or Always on." ;;
			esac
			if [ "$(printf '%s' "$POST_wlanap_ssid" | wc -c)" -gt 32 ]; then
				set_error_flag "Access point name must be 32 bytes or fewer."
			fi
			if [ "$(printf '%s' "$POST_wlanap_ssid" | tr -d '\r\n')" != "$POST_wlanap_ssid" ]; then
				set_error_flag "Access point name cannot contain line breaks."
			fi
			if [ -n "$POST_wlanap_ip" ]; then
				if ! printf '%s' "$POST_wlanap_ip" | grep -Eq '^([0-9]{1,3}\.){3}[0-9]{1,3}$'; then
					set_error_flag "Access point IP must be an IPv4 address."
				else
					_ip_ok=1
					_old_ifs=$IFS; IFS=.; set -- $POST_wlanap_ip; IFS=$_old_ifs
					for _o in "$1" "$2" "$3" "$4"; do
						case "$_o" in ''|*[!0-9]*|0[0-9]*) _ip_ok=0 ;; esac
						[ "$_ip_ok" = 1 ] && [ "$_o" -le 255 ] || _ip_ok=0
					done
					[ "$_ip_ok" = 1 ] && [ "$1" -ge 1 ] && [ "$1" -ne 127 ] && [ "$1" -le 223 ] && [ "$4" -ge 1 ] && [ "$4" -le 254 ] ||
						set_error_flag "Access point IP must be a valid unicast host IPv4 address (not loopback or multicast)."
				fi
			fi
			if [ "$POST_wlanap_mode" = "auto" ] || [ "$POST_wlanap_mode" = "always" ] || [ -n "$POST_wlanap_pass" ]; then
				if [ "${#POST_wlanap_pass}" -lt 8 ] || [ "${#POST_wlanap_pass}" -gt 63 ]; then
					set_error_flag "Access point password must be 8 to 63 characters."
				elif [ "$(printf '%s' "$POST_wlanap_pass" | tr -cd '\040-\176')" != "$POST_wlanap_pass" ]; then
					set_error_flag "Access point password must use printable ASCII characters only."
				fi
			fi
			if [ -z "$error" ]; then
				ap_save_err=""
				if [ -n "$POST_wlanap_mode" ]; then
					out=$(fw_setenv wlanap "$POST_wlanap_mode" 2>&1) || ap_save_err="wlanap: $out"
				else
					out=$(fw_setenv wlanap 2>&1) || ap_save_err="wlanap: $out"
				fi
				if [ -z "$ap_save_err" ]; then
					if [ -n "$POST_wlanap_ssid" ]; then
						out=$(fw_setenv wlanapssid "$POST_wlanap_ssid" 2>&1) || ap_save_err="wlanapssid: $out"
					else
						out=$(fw_setenv wlanapssid 2>&1) || ap_save_err="wlanapssid: $out"
					fi
				fi
				if [ -z "$ap_save_err" ] && [ -n "$POST_wlanap_pass" ]; then
					out=$(fw_setenv wlanappass "$POST_wlanap_pass" 2>&1) || ap_save_err="wlanappass: $out"
				fi
				if [ -z "$ap_save_err" ]; then
					if [ -n "$POST_wlanap_ip" ]; then
						out=$(fw_setenv wlanapip "$POST_wlanap_ip" 2>&1) || ap_save_err="wlanapip: $out"
					else
						out=$(fw_setenv wlanapip 2>&1) || ap_save_err="wlanapip: $out"
					fi
				fi
				if [ -n "$ap_save_err" ]; then
					redirect_back "danger" "Access point settings could not be saved: $(esc "$ap_save_err")"
				fi
				if command -v setsid >/dev/null 2>&1; then
					setsid sh -c 'sleep 1; /etc/init.d/S41wlanap restart' </dev/null >/dev/null 2>&1 &
				else
					( trap '' HUP; sleep 1; /etc/init.d/S41wlanap restart ) </dev/null >/dev/null 2>&1 &
				fi
				redirect_to "network.cgi?iface=${edit_iface}#wlanap" "success" "Access point settings saved. Restarting access point service."
			fi
			;;

		reset)
			netapply_pending && redirect_back "warning" \
				"A network change is waiting to be confirmed. Reset once it has been kept or put back."
			# The firmware's set is staged beside the directory and swapped in
			# only once every copy succeeded, so a copy that fails -- the
			# overlay full, say -- leaves what was there rather than a camera
			# with no interface file to boot from. Staged rather than copied
			# onto the merged path, because a file the overlay has never
			# copied up is the firmware's own inode showing through, and cp
			# refuses to copy a file onto itself.
			#
			# Every path below is written out in full rather than built from a
			# variable. This runs as root on a camera, and `rm -f "$d"/*` is
			# one edit that empties $d away from `rm -f /*` -- a saving of
			# nothing against a blast radius of everything.
			rm -rf /etc/network/interfaces.d.new
			if ! out=$({ mkdir /etc/network/interfaces.d.new &&
				cp -f /rom/etc/network/interfaces.d/* /etc/network/interfaces.d.new/; } 2>&1); then
				rm -rf /etc/network/interfaces.d.new
				redirect_back "danger" "Network configuration was not reset: $(esc "$out")"
			fi
			rm -f /etc/network/interfaces.d/*
			mv /etc/network/interfaces.d.new/* /etc/network/interfaces.d/ &&
				rmdir /etc/network/interfaces.d.new
			if [ -x /etc/init.d/S41wlanap ]; then
				for _k in wlanap wlanapssid wlanappass wlanapip; do
					fw_setenv "$_k" 2>/dev/null || true
				done
				rm -f /etc/wlanap.pass
				/etc/init.d/S41wlanap stop >/dev/null 2>&1 || true
			fi
			net_read_invalidate
			net_read "$edit_iface"
			msg="Network configuration reset to the firmware's."
			net_pending "$edit_iface" && msg="$msg It takes effect when the camera restarts."
			redirect_back "success" "$msg"
			;;

		update)
			for p in $params; do
				eval network_${p}=\$POST_network_${p}
			done

			# Not the select's value any more but the tab that was open, and
			# it has already been held to the interfaces this camera has.
			network_interface=$edit_iface

			if [ "$network_interface" = "wlan0" ]; then
				[ -z "$network_wlan_ssid" ] && set_error_flag "WLAN SSID cannot be empty."
				[ -z "$network_wlan_password" ] && set_error_flag "WLAN Password cannot be empty."
			fi

			if [ "$network_dhcp" = "false" ]; then
				network_mode="static"
				[ -z "$network_address" ] && set_error_flag "IP address cannot be empty."
				[ -z "$network_netmask" ] && set_error_flag "Networking mask cannot be empty."
			else
				network_mode="dhcp"
			fi

			if [ -z "$error" ]; then
				# An argument list, not a command line handed to eval.
				#
				# These are the values an operator typed, and a passphrase is
				# entitled to contain a space, a quote or a dollar sign. The
				# lines this replaced pasted each one into a string that was
				# then eval'd, so the shell parsed the operator's input as
				# shell: `my camera` reached setnetwork as -h my with a stray
				# word after it and the page still reported the save as done,
				# a quote or an apostrophe anywhere ended the save with a raw
				# "unterminated quoted string" on screen, and a semicolon ran
				# what followed it (#547).
				#
				# setnetwork was never the problem -- it reads getopts, so it
				# has always taken its values as separate arguments. It just
				# had no way to receive them as separate arguments while the
				# caller was building one string. Nothing here needs quoting
				# rules now: "$@" carries each value whole, whatever is in it.
				set -- -i "$network_interface" -m "$network_mode" -h "$network_hostname"

				if [ "$network_interface" = "wlan0" ]; then
					set -- "$@" -s "$network_wlan_ssid" -p "$network_wlan_password"
				fi

				if [ "$network_mode" != "dhcp" ]; then
					set -- "$@" -a "$network_address" -n "$network_netmask"
					[ -n "$network_gateway" ] && set -- "$@" -g "$network_gateway"
					[ -n "$network_nameserver" ] && set -- "$@" -d "$network_nameserver"
				fi

				# What was asked for, for the Diagnostics dump -- rendered
				# separately from the arguments actually passed, and with the
				# wireless passphrase held back. The line this replaced echoed
				# the command it was about to eval, so /tmp/webui.log kept the
				# WiFi password of every camera it had ever been set on, in
				# clear, for anyone who could read a log. Both notification
				# senders stopped echoing their curl line for that same reason.
				log_line="setnetwork"
				log_hide=
				for log_arg in "$@"; do
					if [ -n "$log_hide" ]; then
						log_line="$log_line ********"
						log_hide=
						continue
					fi
					[ "$log_arg" = "-p" ] && log_hide=1
					log_line="$log_line $(shq "$log_arg")"
				done
				printf '%s\n' "$log_line" >> /tmp/webui.log

				# Applied now rather than at the next restart, wherever the
				# firmware brings this interface up from its file: sbin/netapply
				# bounces it once this answer has reached the browser, and puts
				# the old stanza back unless the camera is shown to be reachable
				# on the new one. A reboot used to be the only way to change an
				# address. New Wi-Fi credentials still wait for the restart: they
				# live in the environment, which netapply does not roll back.
				apply_now=""
				if iface_is_booted "$edit_iface" && command -v netapply >/dev/null 2>&1; then
					apply_now=1
					if [ "$edit_iface" = "wlan0" ] &&
						{ [ "$network_wlan_ssid" != "$env_wlanssid" ] ||
						[ "$network_wlan_password" != "$network_wlan_password_env" ]; }; then
						apply_now=""
					fi
				fi
				if [ -n "$apply_now" ]; then
					token=$(tr -dc 'a-f0-9' < /dev/urandom | head -c 16)
					netapply_hold "$token" "$edit_iface" || redirect_back "warning" \
						"The last network change is still waiting to be confirmed. Try again once it has been kept or put back."
					backup="/tmp/netapply.backup.$edit_iface"
					if ! { cp -f "/etc/network/interfaces.d/$edit_iface" "$backup" 2>/dev/null ||
						cp -f "/rom/etc/network/interfaces.d/$edit_iface" "$backup" 2>/dev/null; }; then
						rm -f /tmp/netapply.pending
						apply_now=""
					fi
				fi

				# setnetwork refuses on its own checks and says why on stdout;
				# its status used to be dropped, so a refused save was
				# reported as a save.
				if ! out=$(setnetwork "$@" 2>&1); then
					[ -n "$apply_now" ] && rm -f "$backup" /tmp/netapply.pending
					redirect_back "danger" "Network settings were not saved: $(esc "$out")"
				fi

				# Where the page follows the camera to: the address that was
				# typed, taken before update_caminfo below replaces
				# network_address with the one the kernel still has.
				to=""
				[ "$network_mode" = "static" ] && to=$network_address

				# Rebuilt here, before either answer leaves, and not after the
				# live branch: setnetwork has already renamed the camera, and
				# the cache is otherwise rebuilt only when majestic restarts.
				# Done after the apply, as it was, a save that took the live
				# path skipped it, and the Name field, the signature bar and
				# the Dashboard went on showing the old name -- the field
				# reading as though the save had failed (#810).
				update_caminfo

				if [ -n "$apply_now" ]; then
					NETAPPLY_WAIT=$netapply_wait NETAPPLY_WAIT_DHCP=$netapply_wait_dhcp setsid netapply "$edit_iface" "$token" "$backup" "$network_mode" </dev/null >/dev/null 2>&1 &
					# The page that answers must find the change pending, and
					# a worker that did not take the record over within two
					# seconds is not applying anything: the save then stands
					# as a save, for the next restart, and the record goes so
					# that a worker starting late finds it gone and gives up.
					i=0
					while [ $i -lt 20 ] && ! { netapply_pending && [ "$pending_token" = "$token" ] && [ "$pending_phase" != "starting" ]; }; do
						i=$((i + 1))
						usleep 100000
					done
					if [ "$pending_token" = "$token" ] && [ "$pending_phase" != "starting" ] && [ -z "$pending_dead" ]; then
						redirect_to "network.cgi?iface=${edit_iface}&applying=${token}&to=${to}" "success" \
							"Network settings saved. Applying them now."
					fi
					[ "$pending_token" = "$token" ] && [ "$pending_phase" = "starting" ] && rm -f /tmp/netapply.pending
					rm -f "$backup"
				fi

				# $edit_iface, not $network_interface. update_caminfo above
				# RE-ASSIGNS network_interface to whichever interface carries
				# the default route -- so on a camera saving the other one,
				# everything below here was judging and naming the wrong
				# interface, and the redirect landed on the wrong tab. It
				# reported a wlan0 verdict for an eth0 save and called it
				# eth0's. edit_iface is the interface this POST was for and
				# nothing touches it.
				#
				# What the save is worth, judged for the interface that was
				# SAVED -- which the page can now always do, because it reads
				# that interface. It used to be asked only when the save
				# happened to target the interface the camera was using, so
				# saving the other one reported a bare "Network settings
				# saved." that reads as applied.
				net_read_invalidate
				net_read "$edit_iface"
				msg="Network settings saved."
				if ! iface_is_booted "$edit_iface"; then
					msg="$msg They are stored, but the camera does not bring $(iface_word "$edit_iface") up from this file."
				elif net_pending "$edit_iface"; then
					msg="$msg They take effect when the camera restarts."
				elif waits_for_cable "$edit_iface" && [ -z "$now_mode" ] && [ "$now_carrier" = "0" ]; then
					msg="$msg They take effect when $(iface_word "$edit_iface") is connected."
				fi
				redirect_to "network.cgi?iface=${edit_iface}" "success" "$msg"
			fi
			;;
	esac
fi

# The header reads network_gateway for its no-default-route banner, and that
# is a statement about the kernel; so the banner it does draw for the pending
# save is asked for by name, and the form's variables are filled in below it.
# Not while netapply is applying a change: the file and the kernel differ for
# the seconds before it takes effect, and a restart is exactly what the change
# no longer needs.
[ -n "$any_pending" ] && ! netapply_pending && restart_pending=1

# This page draws its own title, because the interface switcher sits on the
# same line as it. Without this the header prints one too and the page opens
# with the word Network twice -- the same opt-out camera.cgi, dashboard.cgi
# and recordings.cgi take for the same reason.
hide_title=1
%>
<%in p/header.cgi %>

<%
# The fields carry the file. Under Automatic the address fields show the lease
# in use rather than nothing: it is the answer to "what did the router give
# me", and it is the starting point for switching to Manual, which is what
# most people mean to do when they pin an address. A save the checks above
# refused falls through to here with the posted values still in the
# variables, and they stay: the page is showing the person their own attempt
# beside what was wrong with it.
if [ -z "$error" ]; then
	network_interface=$edit_iface
	network_dhcp=$([ "$cfg_mode" = "dhcp" ] && echo true)
	if [ "$cfg_mode" = "static" ]; then
		network_address=$cfg_address
		network_netmask=$cfg_netmask
		network_gateway=$cfg_gateway
		network_nameserver=$cfg_nameserver
	else
		# A link-local address is not a lease. It is what the camera gives
		# itself when no DHCP server answered (169.254.0.0/16, from the
		# firmware's leasefail), and carried into the fields it became the
		# starting point for Manual: a 255.255.0.0 mask, no router (#690).
		case "$now_address" in
			169.254.*)
				# Emptied, not left alone: sysinfo has already set these to
				# the address in use.
				network_address=""
				network_netmask=""
				network_gateway=""
				network_nameserver=""
				;;
			*)
				network_address=$now_address
				network_netmask=$now_netmask
				network_gateway=$now_gateway
				network_nameserver=$now_nameserver
				;;
		esac
	fi
fi

%>

<div class="mj-net-head">
	<h2 class="mj-page-title">Network</h2>
	<%# One interface is not a choice, so the switcher only appears where there
	    is something to switch between. Links rather than a select: switching
	    redraws the whole page for that interface, and a control that navigates
	    is reachable without script. %>
	<% if [ "$(echo "$network_list" | wc -w)" -gt 1 ]; then %>
	<div class="mj-seg" role="group" aria-label="Interface">
		<% for i in $network_list; do %>
		<a class="mj-seg-lbl<% [ "$i" = "$edit_iface" ] && printf ' active' %>" href="?iface=<% attr_escape "$i" %>"><% iface_word "$i" %></a>
		<% done %>
	</div>
	<% fi %>
</div>

<% if ! iface_is_booted "$edit_iface"; then %>
	<% if adapter_is_modem; then %>
	<% notice warn "<b>The camera does not bring $(iface_word "$edit_iface") up from this file.</b> A cellular modem is the configured adapter, so the firmware brings up <code>usb0</code>/<code>eth1</code> instead &mdash; which this page does not edit &mdash; and puts the Ethernet port on a fixed address (<code>$(esc "${network_fallback:-192.168.2.10}")</code>). What you save here applies if the adapter is cleared." %>
	<% elif [ -n "$network_adapter" ]; then %>
	<% notice warn "<b>The camera does not bring $(iface_word "$edit_iface") up from this file.</b> While a wireless adapter is set, the firmware puts the Ethernet port on a fixed address (<code>$(esc "${network_fallback:-192.168.2.10}")</code>) and never reads this interface's file. What you save here applies if the adapter is cleared." %>
	<% else %>
	<% notice warn "<b>The camera does not bring $(iface_word "$edit_iface") up from this file.</b> No wireless adapter is set, so no driver is loaded for it. What you save here applies once one is chosen under <b>Wireless adapter</b>." %>
	<% fi %>
<% fi %>

<%# The nine-row table this replaces answered one question -- what is this
    camera on -- and made you read all nine to find it. One line, the values
    that identify the camera on the right in the face addresses are legible
    in, and the rest is below in the controls that set it. %>
<div class="mj-status<% [ -z "$now_address" ] && printf ' mj-status-off' %>">
	<span class="mj-status-ico">
		<% if [ "$edit_iface" = "wlan0" ]; then %>
		<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.55a11 11 0 0 1 14.08 0"/><path d="M1.42 9a16 16 0 0 1 21.16 0"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><circle cx="12" cy="20" r="1"/></svg>
		<% else %>
		<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="14" width="20" height="7" rx="1.5"/><path d="M6.5 17.5h.01"/><path d="M10 17.5h.01"/><path d="M12 14V9"/><path d="M7 9h10"/><path d="M7 9V6.5"/><path d="M17 9V6.5"/></svg>
		<% fi %>
	</span>
	<span class="mj-status-txt">
		<%# The headline is what IDENTIFIES this connection, and on a wired
		    interface that is not its name -- the switcher printed that word one
		    line above, and printing it again gave the eth0 tab "Ethernet" twice
		    in three lines. A network name where there is one, the state where
		    there is not; the interface word then appears once, in the line
		    underneath, where it is describing rather than repeating. %>
		<b><% if [ -n "$now_ssid" ] && [ "$edit_iface" = "wlan0" ]; then
				esc "$now_ssid"
			elif [ -n "$now_address" ]; then
				printf 'Connected'
			else
				printf 'Not connected'
			fi %></b>
		<span><%
			printf '%s' "$(iface_word "$edit_iface")"
			if [ -z "$now_address" ]; then
				[ "$edit_iface" != "$now_iface" ] && printf ' &middot; the camera is on %s' "$(iface_word "$now_iface")"
			elif [ "$now_mode" = "dhcp" ]; then
				printf ' &middot; address from DHCP'
			else
				printf ' &middot; fixed address'
			fi
		%></span>
	</span>
	<span class="mj-status-val">
		<b><% esc "${now_address:-—}" %></b>
		<%# Nothing rather than sysinfo's, which is the DEFAULT ROUTE's address:
		    falling back to it would put the other interface's MAC under this
		    one's name, which is the error this reading exists to avoid. %>
		<span><% esc "${now_macaddr:-—}" %></span>
	</span>
</div>

<%# A change netapply is holding open. The browser is on the interface being
    changed when it reached the camera at that interface's address -- then a
    new fixed address is where it must go next; otherwise nothing it relies on
    is moving, and confirming over the same connection is enough. Without
    script the text says what to do, and the link carries the token. %>
<% if [ -n "$GET_applying" ] && netapply_pending && [ "$pending_token" = "$GET_applying" ]; then
	applying_to=""
	echo "$GET_to" | grep -Eq '^([0-9]{1,3}\.){3}[0-9]{1,3}$' && applying_to=$GET_to
	applying_same=""
	[ "${HTTP_HOST%%:*}" = "$now_address" ] && applying_same=1
	keep="network.cgi?iface=${edit_iface}&confirm=${pending_token}"
	applying_acts="<a class=\"btn btn-sm btn-outline-secondary\" href=\"$(attr_escape "$keep")\">Keep these settings</a>"
	# Scheme-relative, and on the port this page came in on, so the link
	# reaches the same server at the new address.
	applying_port=""
	case "$HTTP_HOST" in
		*:*) case "${HTTP_HOST##*:}" in '' | *[!0-9]*) ;; *) applying_port=":${HTTP_HOST##*:}" ;; esac ;;
	esac
	# The deadline is the one netapply is counting down, which depends on the
	# mode of the stanza it is trying -- read from that stanza, not inferred
	# from the query string, which a page viewed over the other interface
	# does not carry a reliable answer in.
	applying_mode=$(awk '$1 == "iface" { print $4; exit }' "/tmp/netapply.new.$pending_iface" 2>/dev/null)
	if [ "$applying_mode" = "dhcp" ]; then
		applying_wait="$netapply_wait_dhcp seconds"
	else
		applying_wait="$((netapply_wait / 60)) minutes"
	fi
	if [ -n "$applying_same" ] && [ -n "$applying_to" ] && [ "$applying_to" != "$now_address" ]; then
		applying_text="<b>The camera is moving to $(esc "$applying_to").</b> This page follows it to <a href=\"$(attr_escape "//${applying_to}${applying_port}/cgi-bin/${keep}")\">$(esc "${applying_to}${applying_port}")</a> in a few seconds, and the camera keeps the new settings as soon as this browser reaches it there, even if it is only asked to sign in again. If it is not reached within ${applying_wait}, the camera goes back to the previous ones by itself."
		# The button would point at the address being left.
		applying_acts=""
	elif [ -n "$applying_same" ] && [ -z "$applying_to" ]; then
		applying_text="<b>The camera is asking for an address by DHCP.</b> It keeps the change once it has one, and goes back to the previous settings if none comes within ${applying_wait}. If the address changes, your router shows the new one."
	else
		applying_text="<b>Applying the new settings.</b> They are kept once this page can reach the camera again; otherwise the previous ones come back within ${applying_wait}."
		# Only a fixed address gives the page somewhere new to follow the
		# camera to.
		[ "$applying_mode" = "dhcp" ] || applying_text="$applying_text Reaching the camera at its new address keeps them too, even if only its sign-in page."
	fi %>
<div id="net-applying" data-token="<% attr_escape "$pending_token" %>" data-to="<% attr_escape "$applying_to" %>" data-same="<%= $applying_same %>" data-iface="<% attr_escape "$edit_iface" %>">
	<% notice warn "$applying_text" "$applying_acts" %>
</div>
<% fi %>

<%# The form's cards are dealt into equal columns sized to how many there are
    -- three on a wireless interface, two on a wired one -- so the row fills
    rather than leaving one card alone on a second line with a hole beside it.
    h-100 makes them equal height, which is what stops a short card and a tall
    one reading as a mistake. %>
<% if [ "$edit_iface" = "wlan0" ]; then card_col="col-12 col-lg-4"; else card_col="col-12 col-lg-6"; fi %>
<form action="<%= $SCRIPT_NAME %>" method="post">
	<% field_hidden "action" "update" %>
	<% field_hidden "network_interface" "$edit_iface" %>
	<div class="row g-4">

	<% if [ "$edit_iface" = "wlan0" ]; then %>
	<div class="<%= $card_col %>">
	<div class="card h-100"><div class="card-body">
		<% card_head "Wi-Fi network" "wlan0" %>
		<div id="wifi-section">
			<% field_text "network_wlan_ssid" "Network name" %>
			<div class="mj-inline-act">
				<button type="button" class="btn btn-sm btn-outline-secondary" id="wifi-scan">Scan</button>
				<span id="wifi-scan-status" class="small text-secondary"></span>
			</div>
			<select id="wifi-results" class="form-select form-select-sm d-none"></select>
			<% field_password "network_wlan_password" "Password" %>
		</div>
	</div></div>
	</div>
	<% fi %>

	<div class="<%= $card_col %>">
	<div class="card h-100"><div class="card-body">
		<% card_head "IP address" "$([ "$(echo "$network_list" | wc -w)" -gt 1 ] && attr_escape "$edit_iface")" %>
		<%# A segmented pair of radios rather than a switch labelled "Use DHCP":
		    the two states have names, and naming them is what stops the reader
		    working out what the off position of a switch means. Radios so the
		    control still posts, and still works, with no script. %>
		<div class="mj-seg" role="group" aria-label="How the address is set">
			<input type="radio" class="mj-seg-in" name="network_dhcp" id="network_dhcp_auto" value="true"<% [ "$network_dhcp" = "true" ] && printf ' checked' %>>
			<label class="mj-seg-lbl" for="network_dhcp_auto">Automatic</label>
			<input type="radio" class="mj-seg-in" name="network_dhcp" id="network_dhcp_manual" value="false"<% [ "$network_dhcp" != "true" ] && printf ' checked' %>>
			<label class="mj-seg-lbl" for="network_dhcp_manual">Manual</label>
		</div>
		<div class="mj-ip-grid">
			<% field_text "network_address" "Address" %>
			<% field_text "network_netmask" "Subnet mask" %>
			<% field_text "network_gateway" "Router" %>
			<% field_text "network_nameserver" "DNS" %>
		</div>
		<%# Emitted only in Automatic. It used to render always and be hidden by
		    toggleStatic(), so a statically configured camera whose script did
		    not load told its owner that the address they had typed was set by
		    the router. network.js still toggles it; this decides the state the
		    page ARRIVES in. %>
		<% if [ "$network_dhcp" = "true" ]; then %>
		<p class="mj-card-note" id="ip-auto-note">Set by the router. Choose Manual to enter them yourself.</p>
		<% fi %>
		<%# A fixed address without a resolver saves and applies like any other,
		    and the names keep resolving until the next restart if the last
		    lease left its servers behind. After that everything that needs a
		    name fails, each with an error of its own that does not say DNS.
		    network.js follows the field; this decides the state on arrival. %>
		<p class="mj-card-note text-warning" id="ip-nodns-note"<% [ "$network_dhcp" != "true" ] && [ -z "$network_nameserver" ] || printf ' hidden' %>>No DNS server is set. <% [ "$(echo "$network_list" | wc -w)" -gt 1 ] && printf 'Unless another connection supplies one, the' || printf 'The' %> camera cannot look up names, so clock sync, firmware updates and Telegram will not work. Your router's address usually works here.</p>
	</div></div>
	</div>

	<div class="<%= $card_col %>">
	<div class="card h-100"><div class="card-body">
		<% card_head "Camera" %>
		<% field_text "network_hostname" "Name" "What this camera calls itself on the network." %>
	</div></div>
	</div>

	<div class="col-12 mj-save"><% button_submit %></div>
	</div>
</form>

<%# The cellular modem: majestic reads it over its AT port and publishes it in
    /metrics, so everything the modem says about itself -- hardware, SIM, cell,
    signal, data session -- is filled in by network.js from the heartbeat, the
    same sample the Dashboard draws from. What the camera knows and majestic
    does not -- the address on usb0, the route, the resolvers, the switches in
    the U-Boot environment -- is read here. Shown wherever there is a modem
    interface or a modem setting; a camera with neither gets no card. %>
<%
cell_addr=$(ip -4 addr show dev usb0 2>/dev/null | awk '$1 == "inet" { print $2; exit }')
cell_gw=$(ip -4 route show default dev usb0 2>/dev/null | awk '{ for (n = 1; n < NF; n++) if ($n == "via") { print $(n + 1); exit } }')
cell_metric=$(ip -4 route show default dev usb0 2>/dev/null | awk '{ for (n = 1; n < NF; n++) if ($n == "metric") { print $(n + 1); exit } }')
# Which interface the kernel would send internet traffic out of right now:
# asking it beats re-deriving its choice from metrics and link states.
cell_via=$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{ for (n = 1; n < NF; n++) if ($n == "dev") { print $(n + 1); exit } }')
cell_dns=$(awk '$1 == "nameserver" { printf "%s%s", s, $2; s = ", " }' /etc/resolv.conf 2>/dev/null)
%>
<% if [ -d /sys/class/net/usb0 ] || [ -n "$modem_power$modem_apn" ] || adapter_is_modem; then %>
<div class="row g-4 mt-0">
<div class="col-12">
<div class="card" id="cellular"><div class="card-body">
	<% card_head "Cellular modem" "usb0" %>
	<p id="cell-state" class="x-small mb-2 text-secondary">Waiting for the modem&hellip;</p>
	<div class="row g-4">
		<div class="col-12 col-md-6 col-lg-4">
			<% group_head "Signal" %>
			<dl class="small list mb-0">
				<dt>RSRP</dt><dd id="cell-rsrp">&ndash;</dd>
				<dt>RSRQ</dt><dd id="cell-rsrq">&ndash;</dd>
				<dt>SINR</dt><dd id="cell-sinr">&ndash;</dd>
				<dt>RSSI</dt><dd id="cell-rssi">&ndash;</dd>
				<dt>CSQ</dt><dd id="cell-csq">&ndash;</dd>
			</dl>
		</div>
		<div class="col-12 col-md-6 col-lg-4">
			<% group_head "Network" %>
			<dl class="small list mb-0">
				<dt>Operator</dt><dd id="cell-op">&ndash;</dd>
				<dt>Cell</dt><dd id="cell-cell">&ndash;</dd>
				<dt>Band</dt><dd id="cell-band">&ndash;</dd>
				<dt>Data session</dt><dd id="cell-bearer">&ndash;</dd>
				<dt>On usb0</dt><dd id="cell-netdev">&ndash;</dd>
				<dt>usb0 address</dt><dd><% esc "${cell_addr:-none}" %><% [ -n "$cell_gw" ] && printf ' <span class="x-small text-secondary">via %s%s</span>' "$(esc "$cell_gw")" "$([ -n "$cell_metric" ] && esc ", metric $cell_metric")" %></dd>
				<dt>Internet via</dt><dd><% esc "${cell_via:-no route}" %></dd>
				<dt>Resolvers</dt><dd class="text-break"><% esc "${cell_dns:-none}" %></dd>
			</dl>
		</div>
		<div class="col-12 col-md-6 col-lg-4">
			<% group_head "Hardware" %>
			<dl class="small list mb-0">
				<dt>Model</dt><dd id="cell-model">&ndash;</dd>
				<dt>Firmware</dt><dd class="text-break" id="cell-rev">&ndash;</dd>
				<dt>IMEI</dt><dd id="cell-imei">&ndash;</dd>
				<dt>SIM</dt><dd id="cell-sim">&ndash;</dd>
				<dt>ICCID</dt><dd class="text-break" id="cell-iccid">&ndash;</dd>
				<dt>APN</dt><dd><% if [ -n "$modem_apn" ]; then esc "$modem_apn"; else printf 'the network&rsquo;s default'; fi %></dd>
				<% if [ "$modem_power" = "off" ]; then %><dt>Power</dt><dd class="text-warning">turned off in the firmware environment</dd><% fi %>
			</dl>
		</div>
	</div>
	<p class="x-small text-secondary mb-0 mt-2" id="cell-age"></p>
	<% if [ -x /usr/sbin/modem-at ]; then %>
	<p class="x-small mb-0 mt-1"><a href="sms.cgi">Messages, balance and packages</a> &mdash; what the operator has sent to the SIM, and its short codes.</p>
	<% fi %>
</div></div>
</div>
</div>
<% fi %>

<% if [ -x /etc/init.d/S41wlanap ]; then
	ap_mac4=$(tr -d ':\n' < /sys/class/net/wlan0/address 2>/dev/null | tail -c 4 | tr 'A-F' 'a-f')
	[ -n "$ap_mac4" ] || ap_mac4=0000
	ap_default_ssid="OpenIPC_${ap_mac4}"
	ap_live_mode=""
	ap_live_iface=""
	if [ -r /var/run/wlanap/state ]; then
		while IFS="=" read -r _k _v; do
			case "$_k" in
				mode)
					case "$_v" in
						setup|fallback|always) ap_live_mode=$_v ;;
					esac
					;;
				iface) ap_live_iface=$_v ;;
			esac
		done < /var/run/wlanap/state
	fi
	ap_cur_mode=$wlanap_mode
	case "$ap_cur_mode" in
		off|0|false|no|OFF|FALSE|NO) ap_cur_mode=off ;;
		auto|AUTO) ap_cur_mode=auto ;;
		always|on|1|true|yes|ALWAYS|ON|TRUE|YES) ap_cur_mode=always ;;
		*) ap_cur_mode="" ;;
	esac
	ap_cur_pass=$wlanap_pass
	if [ -z "$ap_cur_pass" ] && [ -r /etc/wlanap.pass ]; then
		read -r ap_cur_pass 2>/dev/null < /etc/wlanap.pass
	fi
	ap_badge="${ap_live_mode:-${ap_cur_mode:-default}}"
	ap_has_conc=0
	ap_has_wlan=0
	[ -e /sys/class/net/wlan0 ] && ap_has_wlan=1
	[ -e /sys/class/net/wlan1 ] && ap_has_conc=1
%>
<div class="row g-4 mt-0">
<div class="col-12">
<div class="card" id="wlanap"><div class="card-body">
	<% card_head "Access point" "$(esc "$ap_badge")" %>
	<p class="mj-card-note">Local Wi-Fi hotspot for onboarding or direct recovery when the camera cannot reach your router.<% if [ "$ap_has_conc" = 1 ]; then %> A second wireless interface (<code>wlan1</code>) is present, so the access point can run alongside your Wi-Fi connection if supported by the driver.<% elif [ "$ap_has_wlan" = 1 ]; then %> Only <code>wlan0</code> is present, so fallback mode switches between Wi-Fi client and access point.<% else %> No Wi-Fi interface is currently present; settings apply once a wireless adapter is active.<% fi %></p>
	<div class="row g-4">
		<div class="col-12 col-lg-8">
			<form action="<%= $SCRIPT_NAME %>" method="post">
				<% field_hidden "action" "wlanap" %>
				<% field_hidden "network_interface" "$edit_iface" %>
				<p class="select mj-wide mj-row" id="wlanap_mode_wrap">
					<label for="wlanap_mode" class="form-label">Mode</label>
					<span class="mj-ctl"><span class="mj-ctl-in">
					<select class="form-select" id="wlanap_mode" name="wlanap_mode">
						<option value=""<% [ -z "$ap_cur_mode" ] && printf ' selected' %>>Default &mdash; setup access point on first boot only</option>
						<option value="off"<% [ "$ap_cur_mode" = "off" ] && printf ' selected' %>>Off &mdash; disabled</option>
						<option value="auto"<% [ "$ap_cur_mode" = "auto" ] && printf ' selected' %>>Automatic fallback &mdash; on only when Wi-Fi is down</option>
						<option value="always"<% [ "$ap_cur_mode" = "always" ] && printf ' selected' %>>Always on &mdash; permanent access point<% [ "$ap_has_conc" = 1 ] && printf ' (wlan1)' %></option>
					</select>
					</span></span>
				</p>
				<p class="string mj-row" id="wlanap_ssid_wrap">
					<label for="wlanap_ssid" class="form-label">Network name (SSID)</label>
					<span class="mj-ctl"><span class="mj-ctl-in">
					<input type="text" id="wlanap_ssid" name="wlanap_ssid" class="form-control" maxlength="32" placeholder="<% attr_escape "$ap_default_ssid" %>" value="<% attr_escape "$wlanap_ssid" %>">
					</span></span>
				</p>
				<p class="string mj-row" id="wlanap_pass_wrap">
					<label for="wlanap_pass" class="form-label">Password</label>
					<span class="mj-ctl"><span class="mj-ctl-in">
					<input type="password" id="wlanap_pass" name="wlanap_pass" class="form-control" minlength="8" maxlength="63" placeholder="8&ndash;63 characters" value="<% attr_escape "$ap_cur_pass" %>">
					</span></span>
					<span class="d-flex gap-2 mt-2">
						<button type="button" class="btn btn-sm btn-outline-secondary" id="wlanap-toggle-pass">Show</button>
						<button type="button" class="btn btn-sm btn-outline-secondary" id="wlanap-gen-pass">Generate 12-char</button>
					</span>
					<span class="hint text-secondary">WPA2-PSK (AES/CCMP), 8&ndash;63 characters.</span>
				</p>
				<p class="string mj-row" id="wlanap_ip_wrap">
					<label for="wlanap_ip" class="form-label">Access point IP</label>
					<span class="mj-ctl"><span class="mj-ctl-in">
					<input type="text" id="wlanap_ip" name="wlanap_ip" class="form-control" placeholder="192.168.42.1" value="<% attr_escape "$wlanap_ip" %>">
					</span></span>
				</p>
				<% button_submit "Save access point" "primary" %>
			</form>
		</div>
		<div class="col-12 col-lg-4">
			<% group_head "Connect by QR" %>
			<div id="wlanap-qr" class="mb-2" data-default-ssid="<% attr_escape "$ap_default_ssid" %>"></div>
			<p class="x-small text-secondary mb-0" id="wlanap-qr-caption">Scan with a phone camera to join <code id="wlanap-qr-ssid"><% esc "${wlanap_ssid:-$ap_default_ssid}" %></code>, then open <code id="wlanap-qr-url">http://<% esc "${wlanap_ip:-192.168.42.1}" %></code> in your browser.</p>
		</div>
	</div>
</div></div>
</div>
</div>
<% fi %>

<div class="row g-4 mt-0">
<div class="col-12 col-lg-6">
<div class="card h-100" id="adapter"><div class="card-body">
	<% card_head "Wireless adapter" "$([ -n "$network_adapter" ] && echo on || echo off)" %>
	<p class="mj-card-note">Whether this camera has Wi-Fi at all. The firmware loads the driver named here at boot and brings <code>wlan0</code> up. Only adapters this firmware carries a driver for are listed &mdash; an image ships one or two. <span class="text-danger">Requires a reboot.</span></p>
	<form action="<%= $SCRIPT_NAME %>" method="post">
		<% field_hidden "action" "adapter" %>
		<%# mj-wide because .select .mj-ctl-in caps at 16rem and these ids do not
			    fit in it: "rtl8188fu-generic &mdash; no power-up pad" came out as
			    "rtl8188fu-generic - no po". A <select> does not wrap, it clips. %>
			<p class="select mj-wide mj-row" id="network_adapter_wrap">
			<label for="network_adapter" class="form-label">Adapter</label>
			<span class="mj-ctl"><span class="mj-ctl-in">
			<select class="form-select" id="network_adapter" name="network_adapter">
				<%# The whole list is emitted by ONE awk, escaping included.
				    Built a row at a time it cost about forty processes -- an
				    attr_escape sed per option, and the candidate list re-run
				    per group -- which on a 1 GHz camera is most of a second on
				    a page that is already the slowest in the UI. Nothing here
				    is data this repo ships: it is /etc/wireless/{usb,sdio,
				    modem}, the firmware's own scripts, read at render time.

				    Grouped by DRIVER rather than by bus, because that is the
				    honest shape of the choice. An image carries one or two
				    wireless drivers; the entries under each are that same
				    driver with a different board's power-up pad raised first,
				    and listing them flat read as seven drivers on a camera
				    that has one. The pad is printed because it is the entire
				    difference between the rows, and a dongle that never powers
				    up is the symptom that sends somebody here. %>
				<% adapter_scan %>
				<% printf '%s' "$adapter_cache" | awk -F'\t' -v cur="$network_adapter" '
					function e(x) {
						gsub(/&/, "\\&amp;", x); gsub(/</, "\\&lt;", x)
						gsub(/>/, "\\&gt;", x); gsub(/"/, "\\&quot;", x)
						return x
					}
					function opt(id, pad, quiet,   sel, tail) {
						sel = (id == cur) ? " selected" : ""
						# Short because the row has to fit the control: on a
						# 390px phone the longest option missed by seven pixels,
						# and a <select> does not wrap, it clips. The group
						# heading above already says these rows are the board
						# variants of one driver, so the pad number alone is the
						# whole of what separates them.
						#
						# No apostrophes in here. This is an awk program inside
						# a shell single-quoted string, so one closes the string
						# and hands the rest of the program to the shell.
						tail = quiet ? "" \
							: (pad == "-" || pad == "") ? " &mdash; no pad" \
							: " &mdash; pad " e(pad)
						printf "<option value=\"%s\"%s>%s%s</option>\n", e(id), sel, e(id), tail
					}
					$3 == "" { next }
					{
						if ($3 == cur) seen = 1
						if ($1 == "modem") { mo[++mn] = $3 "\t" $4; next }
						if (!(($2) in first)) { first[$2] = ++dn; drv[dn] = $2 }
						k = first[$2]
						rows[k] = rows[k] $3 "\t" $4 "\n"
					}
					END {
						printf "<option value=\"\"%s>None &mdash; wired Ethernet only</option>\n", \
							(cur == "" ? " selected" : "")
						if (cur != "" && !seen)
							# Unseen two ways: the firmware has no driver
							# for the id any more, or the recorded cuts left
							# it out. Stated as the fact, not as a cause --
							# the notice above a modem carries the cause.
							printf "<option value=\"%s\" selected>%s &mdash; set on this camera, not offered by this firmware</option>\n", e(cur), e(cur)
						for (i = 1; i <= dn; i++) {
							printf "<optgroup label=\"Wi-Fi &mdash; driver %s\">\n", e(drv[i])
							n = split(rows[i], line, "\n")
							for (j = 1; j <= n; j++) {
								if (line[j] == "") continue
								split(line[j], f, "\t"); opt(f[1], f[2])
							}
							print "</optgroup>"
						}
						if (mn) {
							print "<optgroup label=\"Cellular modem &mdash; brings up usb0/eth1, not wlan0\">"
							for (i = 1; i <= mn; i++) { split(mo[i], f, "\t"); opt(f[1], "-", 1) }
							print "</optgroup>"
						}
					}
				' %>
			</select>
			</span></span>
			<span class="hint text-secondary">Within a Wi-Fi driver, start with the entry that needs no pad. The others are that same driver for boards which hold the dongle powered off until a GPIO pad is raised, and each names the pad &mdash; pick the one named after your board, or try them if your adapter never appears.</span>
		</p>
		<%# Not field_string: the effective address belongs in the box as a
		    placeholder, so an empty field shows what the camera will actually
		    do instead of looking unset. %>
		<p class="string mj-row" id="network_fallback_wrap">
			<label for="network_fallback" class="form-label">Ethernet fallback address</label>
			<span class="mj-ctl"><span class="mj-ctl-in">
			<input type="text" id="network_fallback" name="network_fallback" class="form-control" placeholder="192.168.2.10" value="<% attr_escape "$network_fallback" %>">
			</span></span>
			<span class="hint text-secondary">Used only while a Wi-Fi adapter is set: the Ethernet port is not brought up from its own file then, so it keeps this address and you can always plug in.</span>
		</p>
		<% button_submit "Save radio" "warning" %>
	</form>
</div></div>
</div>

<div class="col-12 col-lg-6">
<details class="mj-advanced">
	<summary>Advanced</summary>
	<div class="row g-4 mt-1">
		<div class="col-12">
			<%# id="mac": the placeholder-MAC banner in p/header.cgi links here, so
			    this is the anchor it lands on. It also carries the generator the
			    banner used to hold -- that helper was only ever reachable from a
			    banner most cameras never raise, on the page nobody looking for
			    the MAC address would find it on. %>
			<div class="card" id="mac"><div class="card-body">
				<% card_head "Change MAC address" %>
				<%# The self-assignment sentence is true only where the firmware can
				    actually do it, so it is gated on that being so rather than
				    asserted for every camera this WebUI runs on. %>
				<% if command -v get_mac >/dev/null 2>&1; then %>
				<p class="small text-secondary">The camera gives itself a stable unique address on first boot and keeps it, so you do not need to set one. This is for overriding that &mdash; to put back the address on the camera's own label, or to separate two cameras that ended up sharing one. <span class="text-danger">Requires a reboot.</span> The camera will most likely come back on a different IP address, because the DHCP server hands out leases by MAC.</p>
				<% else %>
				<p class="small text-secondary">Override the Ethernet MAC address &mdash; to put back the address on the camera's own label, or to separate two cameras that ended up sharing one. <span class="text-danger">Requires a reboot.</span> The camera will most likely come back on a different IP address, because the DHCP server hands out leases by MAC.</p>
				<% fi %>
				<form action="<%= $SCRIPT_NAME %>" method="post">
					<% field_hidden "action" "changemac" %>
					<% field_string "mac_address" "MAC address" "$network_macaddr" %>
					<p class="small mb-3"><a href="#" id="generate-mac-address">Or generate a random one</a></p>
					<% button_submit "Update MAC" "danger" %>
				</form>
				<hr class="my-3">
				<% group_head "Reset network configuration" %>
				<p class="mj-card-note">Restore the config bundled with the firmware. All changes are lost.</p>
				<form action="<%= $SCRIPT_NAME %>" method="post">
					<% field_hidden "action" "reset" %>
					<% button_submit "Reset config" "outline-danger confirm" %>
				</form>
			</div></div>
		</div>

		<div class="col-12">
			<div class="card"><div class="card-body">
				<% card_head "Diagnostics" %>
				<% for dev in $network_list; do %>
					<% ex "cat /etc/network/interfaces.d/$dev" %>
				<% done %>
				<%# The passphrase is masked. This block exists to be copied into a
		    support thread, and wlanpass in clear is the one line in it that
		    must not travel. %>
		<% if [ -n "$network_adapter" ]; then %>
					<div class="ex"><h6># fw_printenv | grep -e wlan -e netaddr</h6><pre class="small"><% esc "$env_diag" %></pre></div>
				<% fi %>
				<% ex "ifconfig" %>
			</div></div>
		</div>
	</div>
</details>
</div>
</div>

<script src="/a/ip-octets.js" defer></script>
<% [ -x /etc/init.d/S41wlanap ] && printf '<script src="/a/qr.js" defer></script>\n' %>
<script src="/a/network.js" defer></script>

<%in p/footer.cgi %>
