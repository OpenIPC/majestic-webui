#!/usr/bin/haserl
<%
# pages.cgi -- the one place a page's name is written.
#
# p/header.cgi renders the nav bar from this file, and every page's <h2> and
# browser title default to the same row, so the word in the menu and the word
# on the page cannot disagree. They used to, because each name was written
# twice: once as nav markup and once as a page_title= line at the top of the
# page. Across a month of renames nine of them drifted apart -- the bar said
# Live, Network, Config file, Ntfy while the pages called themselves Live View,
# Network Settings, Configuration File, Ntfy Notifications.
#
# A `case` rather than a $var lookup, deliberately: page names contain hyphens,
# which are not legal in a shell variable name, so a variable table would need
# either an eval or a second spelling of every name. `case` needs neither, and
# called inline from a template block it forks nothing.
#
# tools/lint-templates.sh gates both directions -- a nav href with no row here,
# or a page with neither a row nor its own page_title=, fails the build.

# page_label <pagename>   the word the menu uses, and the page's own heading
page_label() {
	case "$1" in
	# Viewing
	dashboard)      printf '%s' "Dashboard" ;;
	live)           printf '%s' "Live" ;;
	recordings)     printf '%s' "Recordings" ;;
	# Camera
	camera)         printf '%s' "Settings" ;;
	counting)       printf '%s' "Counting" ;;
	usb)            printf '%s' "USB" ;;
	stream-urls)    printf '%s' "Stream URLs" ;;
	raw)            printf '%s' "Raw" ;;
	config)         printf '%s' "Config file" ;;
	# System
	network)        printf '%s' "Network" ;;
	sms)            printf '%s' "SMS" ;;
	time)           printf '%s' "Time" ;;
	access)         printf '%s' "Access" ;;
	update)         printf '%s' "Update" ;;
	backup)         printf '%s' "Backup &amp; Restore" ;;
	restart)        printf '%s' "Restart camera" ;;
	logs)           printf '%s' "Logs" ;;
	console)        printf '%s' "Console" ;;
	files)          printf '%s' "File Manager" ;;
	sdcard)         printf '%s' "SD Card" ;;
	# Services
	openwall)       printf '%s' "OpenWall" ;;
	telegram)       printf '%s' "Telegram" ;;
	ntfy)           printf '%s' "Ntfy" ;;
	max)            printf '%s' "MAX" ;;
	vtun)           printf '%s' "VTun" ;;
	wireguard)      printf '%s' "WireGuard" ;;
	proxy)          printf '%s' "Proxy" ;;
	# Reached from a page rather than from the bar
	editor)         printf '%s' "Text Editor" ;;
	factory-reset)  printf '%s' "Factory reset" ;;
	# For tuning the picture; not in any nav, reachable by URL
	compare)        printf '%s' "Compare" ;;
	# FPV builds only; not in any nav, reachable by URL
	wfb)            printf '%s' "WFB Settings" ;;
	# A page with no row prints its own filename. That is visibly wrong on
	# screen rather than a blank heading, and the lint rule is what stops one
	# reaching a camera in the first place.
	*)              printf '%s' "$1" ;;
	esac
}

# page_menu <pagename>   which bar menu holds it, or nothing for a top-level page
#
# Only the browser tab uses this, so a window of camera tabs reads
# "System - Network - OpenIPC" rather than four tabs all called Network. The
# page's own heading stays the bare word: the bar is on screen right above it
# and does not need repeating.
page_menu() {
	case "$1" in
	camera|counting|usb|stream-urls|raw|config)
		printf '%s' "Camera" ;;
	network|sms|time|access|update|backup|logs|console|files|sdcard)
		printf '%s' "System" ;;
	openwall|telegram|ntfy|max|vtun|wireguard|proxy|plugin-*)
		printf '%s' "Services" ;;
	esac
}

# plugin_pages   the installed plugin pages, one name per line, in menu order
#
# A plugin is an application that is not part of this WebUI and ships its own
# settings page under a reserved name, plugin-NAME. The file being there is the
# whole registration: nothing here lists plugins, so a package adds or removes
# its menu entry with the page itself. The shell sorts the glob.
#
# The name ends up in a URL and in markup, hence the strict alphabet.
plugin_pages() {
	local f n
	for f in /var/www/cgi-bin/plugin-*.cgi; do
		[ -f "$f" ] || continue
		n=${f##*/}
		n=${n%.cgi}
		case "${n#plugin-}" in
		""|*[!a-z0-9-]*) continue ;;
		esac
		printf '%s\n' "$n"
	done
}

# plugin_label <pagename>   the page's own page_title="...", or its bare name
#
# Read out of the file, never run: the bar is drawn on every page, and a broken
# plugin must not take them all down. Only a literal, double-quoted assignment
# counts, so nothing in it is ever expanded; the caller escapes it. It has to be
# in the first 50 lines, so that a long page costs no more than a short one.
plugin_label() {
	local t
	t=$(sed -n '/^[[:space:]]*page_title="[^"$`\\]*"[[:space:]]*$/{s/^[^"]*"//;s/".*$//;p;q;}
		50q' \
		"/var/www/cgi-bin/${1}.cgi" 2>/dev/null)
	printf '%s' "${t:-${1#plugin-}}"
}
%>
