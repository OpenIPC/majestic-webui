#!/usr/bin/haserl
<%in p/pages.cgi %>
<%
# A partial, not a page. majestic execs this file for anyone who asks for
# /cgi-bin/p/header.cgi, and haserl then runs it with none of p/common.cgi's
# helpers defined -- so the shell fails to find every one it calls, a line each
# on a stderr the service sends nowhere, and serves a fragment with an empty
# <title> from a URL nothing links to and nobody can use.
#
# Every real page includes common.cgi before this one, so the helpers ARE the
# test. Inside this block rather than one of its own: what follows the closing
# tag is the response's own headers, and a block above them would put a newline
# in front of the status line.
#
# An `HTTP/1.1` line sets the code, the way j/fw-latest.cgi does it; a CGI
# `Status:` header does not -- measured, it arrives as a response header of
# that name and the reply is a 500. Plain \n for the same reason: a \r survives
# into the header value.
command -v esc >/dev/null 2>&1 || {
	printf 'HTTP/1.1 404 Not Found\nContent-type: text/plain; charset=UTF-8\n\n'
	printf 'Not a page.\n'
	exit 0
}

# The page's name, from the one place it is written. This runs here rather
# than in p/common.cgi because a page's own block sits between the two
# includes -- so a page that needs a name this file cannot know (one built
# from a filename, say) can still set page_title itself and be left alone.
# Nothing does today; the lint rule accepts either.
[ -z "$page_title" ] && page_title=$(page_label "$pagename")
%>Content-type: text/html; charset=UTF-8
Cache-Control: no-store
Pragma: no-cache

<!DOCTYPE html>
<%
# The document's language. Every page but one is English; the MAX page is
# Russian throughout, and a page that says lang="en" while its text is Russian
# tells a screen reader to pronounce it with the wrong voice. A page sets
# page_lang before including this file, exactly as it may set page_title.
: "${page_lang:=en}"
%>
<html lang="<% attr_escape "$page_lang" %>" data-bs-theme="<% attr_escape "${webui_theme:=dark}" %>">
<head>
	<meta charset="utf-8">
	<meta name="viewport" content="width=device-width, initial-scale=1">
	<!-- the page ships its own light/dark theme; tell Dark Reader to leave colours alone -->
	<meta name="darkreader-lock">
	<title><% html_title %></title>
	<script>if(document.documentElement.getAttribute('data-bs-theme')==='auto')document.documentElement.setAttribute('data-bs-theme',matchMedia('(prefers-color-scheme:dark)').matches?'dark':'light');</script>
	<link rel="preconnect" href="https://fonts.googleapis.com">
	<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
	<!-- The brand fonts come from a CDN, but the page must paint without it
	     (#31): a camera with no internet — or behind a route that blackholes
	     instead of refusing — must not hold first paint on fonts.googleapis.com.
	     media="print" keeps the fetch off the render path; onload promotes the
	     sheet once it actually arrives, and until then the system stack from
	     bootstrap.override.css is what you read. No <noscript> twin: it would
	     be render-blocking again, and without JS this UI is inert anyway. -->
	<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Montserrat:wght@400;500;600;700&family=PT+Mono&display=swap" media="print" onload="this.onload=null;this.media='all'">
	<link rel="stylesheet" href="/a/bootstrap.min.css">
	<link rel="stylesheet" href="/a/bootstrap.override.css">
	<!-- No bootstrap.bundle.min.js: the few behaviours the UI used from it
	     (modals, dropdowns, the navbar toggler, alert dismiss) live in main.js
	     against the same markup and CSS. -->
	<script src="/a/main.js"></script>
	<script src="/a/cameras-switch.js" defer></script>
	<%# fw-changes.js first: it is the counting both the banner here and the
	    Firmware page's own changelog read, and neither can run without it. %>
	<script src="/a/fw-changes.js" defer></script>
	<script src="/a/update-check.js" defer></script>
	<script src="/a/storage-verdict.js" defer></script>
	<script src="/a/storage-check.js" defer></script>
	<script src="/a/share.js" defer></script>
</head>

<body id="page-<% attr_escape "$pagename" %>" class="<% attr_escape "$fw_variant" %>">
	<nav class="navbar navbar-expand-lg bg-body-tertiary">
		<div class="container">
			<a class="navbar-brand" href="dashboard.cgi"><img alt="Image: OpenIPC logo" height="32" src="/a/logo.svg"><span class="x-small ms-1"><% esc "$fw_variant" %></span></a>
			<button class="navbar-toggler" type="button" data-bs-toggle="collapse" data-bs-target="#navbarNav" aria-controls="navbarNav" aria-expanded="false" aria-label="Toggle navigation">
				<span class="navbar-toggler-icon"></span>
			</button>
			<div class="collapse navbar-collapse" id="navbarNav">
				<ul class="navbar-nav">
					<!-- The bar is grouped by task, not by which subsystem owns the
					     page: viewing jobs are flat links up front, then what is
					     being configured — the camera, the box it runs on, and the
					     optional services on top. "Majestic" the daemon is not a
					     word here on purpose: newcomers asked what it meant, and
					     the answer was "the settings menu". -->
					<li class="nav-item"><a class="nav-link" href="dashboard.cgi"><% page_label dashboard %></a></li>
					<li class="nav-item"><a class="nav-link" href="live.cgi"><% page_label live %></a></li>
					<!-- Top level rather than under a menu: browsing an archive is
					     a viewing job like Live, and the File Manager route it
					     replaces was the thing nobody found. An SD card is the
					     usual storage, but records.path may point at an internal
					     eMMC partition, a USB stick or a network mount, so the
					     guard is the card OR an existing configured recordings
					     directory. has_mmc_card is asked once per page (#803);
					     the SD Card entry below still uses the same answer. -->
					<% _has_mmc=""; has_mmc_card && _has_mmc=1
					_has_recordings="$_has_mmc"
					if [ -z "$_has_recordings" ] && has_recording_path; then
						_has_recordings=1
					fi
					if [ -n "$_has_recordings" ]; then %>
						<li class="nav-item"><a class="nav-link" href="recordings.cgi"><% page_label recordings %></a></li>
					<% fi %>
					<li class="nav-item dropdown">
						<a aria-expanded="false" class="nav-link dropdown-toggle" data-bs-toggle="dropdown" href="#" id="dropdownCamera" role="button">Camera</a>
						<ul aria-labelledby="dropdownCamera" class="dropdown-menu">
							<li><a class="dropdown-item" href="camera.cgi"><% page_label camera %></a></li>
							<!-- On a camera whose majestic counts at all, and whose
							     firmware carries the page: one without object detection
							     has no counting section, and the page would only ever say
							     it cannot count; a build without the page option
							     (BR2_PACKAGE_MAJESTIC_WEBUI_COUNTING) has nothing to link to.
							     Under Camera rather than on the bar: the bar is for the
							     pages everyone opens. -->
							<% if [ "$counting_support" = 1 ] && [ -f /var/www/cgi-bin/counting.cgi ]; then %>
								<li><a class="dropdown-item" href="counting.cgi"><% page_label counting %></a></li>
							<% fi %>
							<!-- Only where the USB port can actually be switched. Same
							     shape as the SD Card guard: a camera whose port is
							     soldered to one role has nothing to choose, and the
							     page would offer a choice that does nothing.
							     usr/sbin is where firmware installs the tool; usr/bin
							     is where the gk7205v200 OTG profile used to, and
							     cameras in the field still have it there. -->
							<% if [ -x /usr/sbin/usb-mode ] || [ -x /usr/bin/usb-mode ]; then %>
								<li><a class="dropdown-item" href="usb.cgi"><% page_label usb %></a></li>
							<% fi %>
							<li><a class="dropdown-item" href="stream-urls.cgi"><% page_label stream-urls %></a></li>
							<li><a class="dropdown-item" href="raw.cgi"><% page_label raw %></a></li>
							<li><a class="dropdown-item" href="config.cgi"><% page_label config %></a></li>
						</ul>
					</li>
					<li class="nav-item dropdown">
						<a aria-expanded="false" class="nav-link dropdown-toggle" data-bs-toggle="dropdown" href="#" id="dropdownSystem" role="button">System</a>
						<ul aria-labelledby="dropdownSystem" class="dropdown-menu">
							<li><h6 class="dropdown-header">Setup</h6></li>
							<li><a class="dropdown-item" href="network.cgi"><% page_label network %></a></li>
							<!-- A cellular modem's messages and short codes. Shown where the
							     firmware carries the page -- it is a build option, for boards
							     with a modem -- and there is a serial port a modem could answer
							     on; the page itself says so when that port turns out not to be
							     one. -->
							<% if [ -x /usr/sbin/modem-at ] && [ -n "$(ls /dev/ttyUSB* /dev/ttyACM* 2>/dev/null)" ]; then %>
								<li><a class="dropdown-item" href="sms.cgi"><% page_label sms %></a></li>
							<% fi %>
							<li><a class="dropdown-item" href="time.cgi"><% page_label time %></a></li>
							<li><a class="dropdown-item" href="access.cgi"><% page_label access %></a></li>
							<li><h6 class="dropdown-header">Maintenance</h6></li>
							<li><a class="dropdown-item" href="update.cgi"><% page_label update %></a></li>
							<li><a class="dropdown-item" href="backup.cgi"><% page_label backup %></a></li>
							<%# The one item in this bar that ACTS rather than goes somewhere:
							    following it reboots the camera. Hence the confirm, whose
							    wording is the same sentence the pending-changes banner and
							    the Backup page ask, and the colour -- a menu whose every
							    other item is navigation should not hide a restart among
							    them looking identical.

							    It is a FORM rather than a link, and that is the part that
							    is load-bearing rather than tidy. main.js hangs its
							    confirm() off the `click` event, and a middle click fires
							    `auxclick` and never `click`, while "Open link in new tab"
							    fires nothing at all -- both were measured. As an <a> this
							    entry would therefore reboot the camera, with no question
							    asked, for anyone who opened a menu item the way they open
							    every other menu item. A button has no URL to open in a new
							    tab, none to prefetch or restore with a tab, and nothing to
							    middle-click. %>
							<li>
								<form action="restart.cgi" method="post">
									<button type="submit" class="dropdown-item confirm text-danger"
											data-confirm="Restart the camera now?&#10;&#10;Settings are kept. Video and recording stop for about half a minute while it comes back."><% page_label restart %></button>
								</form>
							</li>
							<li><h6 class="dropdown-header">Diagnostics</h6></li>
							<li><a class="dropdown-item" href="logs.cgi"><% page_label logs %></a></li>
							<li><a class="dropdown-item" href="console.cgi"><% page_label console %></a></li>
							<li><a class="dropdown-item" href="files.cgi"><% page_label files %></a></li>
							<% if [ -n "$_has_mmc" ]; then %>
								<li><a class="dropdown-item" href="sdcard.cgi"><% page_label sdcard %></a></li>
							<% fi %>
						</ul>
					</li>
					<li class="nav-item dropdown">
						<a aria-expanded="false" class="nav-link dropdown-toggle" data-bs-toggle="dropdown" href="#" id="dropdownServices" role="button">Services</a>
						<ul aria-labelledby="dropdownServices" class="dropdown-menu">
							<li><h6 class="dropdown-header">Notifications</h6></li>
							<!-- First, and hidden from almost everyone.
							     MAX is a Russian service whose bots only a Russian
							     business can register, and this page is Russian
							     throughout, so it is revealed only to a browser that
							     says its reader speaks Russian -- for whom it is the
							     most likely choice of the three, which is why it leads.
							     Everyone else sees the list starting at OpenWall, with
							     no gap where this was: an entry nobody else can read is
							     not a thing they are missing.
							     main.js does the revealing. Hiding it is not access
							     control -- the page still answers a direct link, which
							     is what a bookmark and the webhook URLs rely on. -->
							<li id="nav-max" hidden><a class="dropdown-item" href="max.cgi"><% page_label max %></a></li>
							<li><a class="dropdown-item" href="openwall.cgi"><% page_label openwall %></a></li>
							<li><a class="dropdown-item" href="telegram.cgi"><% page_label telegram %></a></li>
							<li><a class="dropdown-item" href="ntfy.cgi"><% page_label ntfy %></a></li>
							<li><h6 class="dropdown-header">Networking</h6></li>
							<li><a class="dropdown-item" href="https://openipc.cloud">P2P network</a></li>
							<li><a class="dropdown-item" href="vtun.cgi"><% page_label vtun %></a></li>
							<li><a class="dropdown-item" href="wireguard.cgi"><% page_label wireguard %></a></li>
							<li><a class="dropdown-item" href="proxy.cgi"><% page_label proxy %></a></li>
							<%# Applications that bring their own settings page: one entry per
							    plugin page found on this camera, and no heading without any. %>
							<% plugins=$(plugin_pages)
							   if [ -n "$plugins" ]; then %>
								<li><h6 class="dropdown-header">Plugins</h6></li>
								<% for plugin in $plugins; do %>
									<li><a class="dropdown-item" href="<% attr_escape "$plugin" %>.cgi"><% esc "$(plugin_label "$plugin")" %></a></li>
								<% done %>
							<% fi %>
						</ul>
					</li>
					<!-- Other OpenIPC cameras on this link. Hidden until
					     /a/cameras-switch.js confirms there are peers; inert
					     markup, filled by JS with textContent (peer names are
					     untrusted), so nothing is interpolated server-side. -->
					<li class="nav-item dropdown d-none" id="cam-switch">
						<!-- The label is this camera's own hostname, which the user
						     can set to anything, so it is given a camera glyph and
						     extra weight to read as "the device you are on" rather
						     than another menu word. Not the brand accent: in light
						     theme the navbar IS the brand colour, and the accent
						     vanished into it completely. -->
						<a aria-expanded="false" class="nav-link dropdown-toggle d-inline-flex align-items-center gap-1" data-bs-toggle="dropdown" href="#" id="cam-switch-toggle" role="button">
							<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" fill="currentColor" viewBox="0 0 16 16" aria-hidden="true">
								<path d="M0 5a2 2 0 0 1 2-2h7.5a2 2 0 0 1 1.983 1.738l3.11-1.382A1 1 0 0 1 16 4.269v7.462a1 1 0 0 1-1.406.913l-3.111-1.382A2 2 0 0 1 9.5 13H2a2 2 0 0 1-2-2z"/>
							</svg>
							<span class="fw-semibold" id="cam-switch-name">This camera</span>
							<!-- "+N" for the other cameras: reads as "N more" rather
							     than a bare count, and stays muted so it does not
							     compete with the accented hostname. -->
							<span class="small fw-normal" id="cam-switch-count"></span>
						</a>
						<ul aria-labelledby="cam-switch-toggle" class="dropdown-menu dropdown-menu-end" id="cam-switch-menu"></ul>
					</li>
					<li class="nav-item nav-push-end"><a class="nav-link" data-camera="<% attr_escape "$network_hostname" %>" href="#" id="nav-share" title="Share this camera by link">Share</a></li>
					<li class="nav-item"><a class="nav-link" href="#" id="nav-logout" title="Sign out">Sign out</a></li>
				</ul>
			</div>
		</div>
	</nav>

<%
# A camera that recovered from a crash raises it on every page until the owner
# has done something about it: the firmware leaves /etc/crash/pending (a
# preserved kernel log) or /etc/crash/failsafe (a boot-failure fall-back), and
# keeps earlier crashes under /etc/crash/older until they are dismissed;
# majestic leaves /etc/crash/majestic.dump when it dies of a signal, and the
# firmware /etc/crash/majestic.loop when it stopped restarting it. This links to
# the report.
# A crash already sent to openipc.org -- by Send, or on its own -- raises
# nothing: sending is what the banner asks for, and with sending on its own the
# owner would otherwise have to Dismiss every crash cron had already sent.
# Which crashes are sent is sbin/crashlog-send's to say, from its own notes
# (--unsent). That reads every dump through md5sum, so its answer is kept in
# /tmp against a listing of /etc/crash, and asked again only when a file there
# changed. majestic stopped is raised however it was sent: there is no video
# until someone acts.
# Suppressed on the report page itself, which says the same thing in full.
crash_banner() {
	local key
	[ -f /etc/crash/majestic.loop ] && ! pidof majestic >/dev/null 2>&1 && return 0
	key=$(ls -ln --full-time /etc/crash /etc/crash/older 2>/dev/null)
	[ -n "$key" ] || { /usr/sbin/crashlog-send --unsent; return; }
	key=$(echo "$key" | md5sum | cut -d' ' -f1)
	case "$(cat /tmp/crashlog-banner 2>/dev/null)" in
	"$key yes") return 0 ;;
	"$key no") return 1 ;;
	esac
	if /usr/sbin/crashlog-send --unsent; then
		echo "$key yes" > /tmp/crashlog-banner
		return 0
	fi
	echo "$key no" > /tmp/crashlog-banner
	return 1
}
if [ "$pagename" != "crashlog" ] && [ -d /etc/crash ] && crash_banner; then %>
	<div class="container mt-3">
		<div class="alert alert-warning d-flex align-items-center justify-content-between flex-wrap gap-2 mb-0" role="alert">
			<% if [ -f /etc/crash/majestic.loop ] && ! pidof majestic >/dev/null 2>&1; then %>
			<span><strong>majestic kept crashing and was stopped: there is no video.</strong> Open the crash report.</span>
			<% else %>
			<span><strong>This camera recovered from a crash.</strong> Open the crash report.</span>
			<% fi %>
			<a class="btn btn-sm btn-warning" href="crashlog.cgi">View crash report</a>
		</div>
	</div>
<% fi %>

<% if [ -n "$full_bleed" ]; then %>
	<!-- A page that IS its content (live.cgi, and so far only it). <main> is
	     a flex column: this container holds whatever banners the camera has to
	     raise and collapses to nothing when it has none, and the page body
	     below it takes the rest of the window. Every reading the status strip
	     carries is on the Dashboard, so none of it is lost by leaving it out.
	     The heartbeat writes each of those through a `$('#…')` guard, so an
	     absent strip and an absent footer are already accounted for. -->
	<main class="mj-fullbleed">
		<div class="container">
<% else %>
	<main class="pb-4">
		<div class="container" style="min-height: 85vh">
			<div class="row mt-1 x-small">
				<div class="col-lg-2">
					<div id="pb-memory" class="progress my-1" role="progressbar" aria-valuenow="0" aria-valuemin="0" aria-valuemax="100"><div class="progress-bar"></div></div>
					<div id="pb-overlay" class="progress my-1" role="progressbar" aria-valuenow="0" aria-valuemin="0" aria-valuemax="100"><div class="progress-bar"></div></div>
				</div>

				<div class="col-md-6 mb-2">
					<% [ -z "$hide_signature" ] && signature %>
				</div>

				<div class="col-md-6 col-lg-4 mb-2 text-end">
					<!-- The reader's clock, not the camera's. This bar used to print
					     the camera's wall time and its timezone label — "8/29/2026,
					     5:47:07 PM Etc/GMT" — which is a time nobody looking at the
					     page is in: a camera whose zone was never set says GMT, and
					     the reader is wherever they are. Both spans are filled by
					     main.js; the camera's clock survives only as the drift
					     warning, which appears when it is actually wrong. -->
					<div><time id="time-local"></time><span id="clock-drift" role="status" aria-live="polite"></span></div>
					<div class="text-secondary" id="soc-temp"></div>
					<!-- The battery, on a camera that has one: main.js fills it
					     from the battery_* gauges and leaves it hidden on any
					     other (#777). -->
					<div class="text-secondary" id="battery-state" hidden></div>
				</div>
			</div>
<% fi %>

<%# The banners the camera raises, all four in the one shape the rest of the UI
    uses -- p/common.cgi's `notice`, over .mj-notice. They were Bootstrap's
    filled .alert until the notice component was lifted out of the Dashboard,
    each with whatever markup its author reached for: an h3 at 28px on one, a
    bare paragraph on two, a form on the fourth.

    Each says what is wrong and then what it costs, and points at the page that
    fixes it. None of them carries the fix itself: a control inside a banner is
    a banner that can never be one line, and these are on every page at once. %>

<% if [ -r /var/run/wlanap/state ]; then
	ap_st_mode=""; ap_st_ssid=""; ap_st_ip=""
	while IFS="=" read -r _k _v; do
		case "$_k" in
			mode) ap_st_mode=$_v ;;
			ssid) ap_st_ssid=$_v ;;
			ip) ap_st_ip=$_v ;;
		esac
	done < /var/run/wlanap/state
	ap_st_where=""
	[ -n "$ap_st_ip" ] && ap_st_where=" (<code>$(esc "$ap_st_ip")</code>)"
	if [ "$ap_st_mode" = "setup" ]; then
		notice warn "<b>Temporary access point active</b> &mdash; this camera is not connected to a Wi-Fi network yet and is broadcasting <code>$(esc "$ap_st_ssid")</code>${ap_st_where}. It closes within a few minutes of the root password being set; configure Wi-Fi or switch the access point to a managed mode." '<a class="btn btn-sm btn-primary" href="network.cgi#wlanap">Wi-Fi &amp; AP settings</a>'
	elif [ "$ap_st_mode" = "fallback" ]; then
		notice warn "<b>Fallback access point active</b> &mdash; saved Wi-Fi is unreachable, so this camera is broadcasting <code>$(esc "$ap_st_ssid")</code>${ap_st_where}." '<a class="btn btn-sm btn-primary" href="network.cgi#wlanap">Network settings</a>'
	fi
fi %>

<% if [ -z "$network_gateway" ]; then %>
<%# What is known here is the absence of a default route, and that is what the
    sentence says. Naming the time server was a consequence nobody measured:
    an NTP server on the camera's own subnet is reachable with no gateway at
    all, and a static-network camera pointed at one would have been told every
    page that its clock was broken when it was not. %>
<% notice warn '<b>No default gateway</b> &mdash; nothing outside the local network is reachable from this camera.' '<a class="btn btn-sm btn-primary" href="network.cgi">Network settings</a>' %>
<% fi %>

<%# The whole 00:00:23:34:45:xx prefix, not one literal: the last octet tracks
    the bootloader build rather than the camera, and :88 turns up in the field
    alongside the more common :66. 00:00:23 is a registered OUI OpenIPC does
    not own, so none of the 256 belongs to any camera here.

    What the banner is entitled to claim depends on what the firmware can do,
    so it asks rather than assumes. Where the camera repairs this itself at
    boot, an address in this range is one somebody chose deliberately -- this
    very page will set one -- so the notice stays on the collision and says
    nothing about firmware age. Where it cannot, an upgrade is the lasting fix
    and it says so.

    Prefix-stripped rather than matched with a case or a grep: this runs on
    every page of every camera, and the expansion costs no fork. %>
<% if [ "${network_macaddr#00:00:23:34:45:}" != "$network_macaddr" ] && [ -f /etc/shadow- ] && [ -n $(grep root /etc/shadow- | cut -d: -f2) ]; then %>
<% if command -v get_mac >/dev/null 2>&1; then mac_advice="Set a different one here."; else mac_advice="Firmware that replaces it at boot is available, and upgrading is the lasting fix."; fi %>
<% notice danger "<b>This camera's MAC address is a placeholder</b> &mdash; <code>$(esc "$network_macaddr")</code> is one of the addresses a bootloader hands out when the camera's own was never set, and two cameras carrying it on one network will collide. $mac_advice" '<a class="btn btn-sm btn-primary" href="network.cgi#mac">Set the MAC address</a>' %>
<% fi %>

<%# Warning rather than danger: it reports something you asked for and have not
    finished, not something broken. The button keeps btn-danger because main.js
    hangs the confirmation prompt off that class -- restyling it would quietly
    drop the "restart now?" question. %>
<%# Filled by /a/update-check.js once it has the feed. Server-rendered banners
    above are things the camera knows on its own; this one needs the public
    release-notes feed, which the reader's browser fetches -- the camera itself
    never reaches the internet for it. Empty, and staying empty, is the correct
    result on a camera with no route out. %>
<%# Data attributes rather than a <script> block: attr_escape is the escaping
    this file already trusts everywhere else, and nothing the camera reports
    can close the tag it sits in.

    NOT on the Firmware page. Its own button is how a reader gets there, so the
    same sentence waiting for them on arrival is a summons answered twice -- and
    it was the top complaint about that page. update.cgi says all of it as its
    own subject instead: the counts beside the Install button, the changes in a
    card of their own, opened rather than collapsed. update-check.js needs no
    guard for this; a missing slot is already its "say nothing" path. %>
<% if [ "$pagename" != "update" ]; then %>
<div id="update-notice"
     data-mj-version="<% attr_escape "$mj_version" %>"
     data-soc-vendor="<% attr_escape "$soc_vendor" %>"></div>
<% fi %>

<%# Filled by /a/storage-check.js while the camera is recording and its card is
    not taking the footage. Client-side, and on every page, because that is the
    shape of the fault: a card dies while somebody is looking at a page rather
    than between two of them, and everything else about the camera goes on
    looking perfect -- the picture is live, the counters are healthy, and the
    archive simply stops growing. It used to be said on Recordings and SD card
    only, so finding out required already suspecting it.

    The wording is the one those pages use, out of /a/storage-verdict.js: two
    vocabularies for one fault is how a camera comes to describe its card one
    way in a banner and another way on the page the banner points at. %>
<div id="storage-notice"></div>

<%# The flag file is how a page says so from a POST it has already left.
    restart_pending is how a page that can SEE the pending state on every
    draw says so without leaving a flag nothing can clear: network.cgi
    compares the saved interface file with what the kernel is doing, so its
    banner clears itself on a restart and on a save that puts things back,
    where a flag would go on saying "waiting for a restart" about a change
    that had since been undone. %>
<% if [ -e /tmp/system-reboot ] || [ -n "$restart_pending" ]; then %>
<% notice warn '<b>Settings are waiting for a restart</b> &mdash; video and recording stop for about half a minute while the camera comes back.' '<form method="post" action="restart.cgi" class="d-inline"><button type="submit" class="btn btn-sm btn-danger confirm" data-confirm="Restart the camera now?&#10;&#10;Settings are kept. Video and recording stop for about half a minute while it comes back.">Restart camera</button></form>' %>
<% fi %>

<% if [ -z "$hide_title" ]; then %><h2><%= $page_title %></h2><% fi %>
<% log_read %>
<% if [ -n "$full_bleed" ]; then %>
	<!-- Banners and flash messages end here; what follows is the page body,
	     which on a full-bleed page is a sibling of this container rather than
	     a child of it, and takes the height the banners did not. -->
	</div>
<% fi %>
