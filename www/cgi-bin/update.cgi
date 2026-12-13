#!/usr/bin/haserl
<%in p/common.cgi %>
<%

	# Latest build available for THIS board, through p/firmware.sh -- the same
	# question, asked the same way, as the notice and the scheduled install.
	#
	# Asked live on every draw, never from j/fw-latest.cgi's cache. That endpoint
	# exists so the banner on every other page can be cheap; this page is where
	# somebody has come to act, and it must not offer — or withhold — an image on
	# the strength of an answer up to six hours old.
	#
	# Live, but not while the page waits. The ask is a round trip to OpenIPC
	# through sysupgrade — three seconds on a good day, and up to its 15-second
	# bound on a camera with a route and no internet — and the page used to
	# render nothing until it came back (#683). So the page is drawn first with
	# the offer in a "checking" state, and update.js asks this same file again
	# as update.cgi?part=offer, which runs the check and returns only the blocks
	# that depend on its answer (the fw_* functions below). One file, so the
	# words cannot drift apart between the two. Two cases still answer in place,
	# because both are instant and a "checking" that flashes past is noise: no
	# default route (fw_latest_build returns at once), and a flash under way (no
	# check at all, see fw_active).
	. ./p/firmware.sh

	# The scheduled install. sbin/fw-autoupdate's header says why it is a
	# script and not a bare sysupgrade line; this is the part that edits the
	# schedule and reads back what the last run did.
	#
	# The crontab line IS the schedule -- minute, hour, weekday -- so nothing
	# else on the camera holds a copy that could disagree with what crond runs.
	au_job=/usr/sbin/fw-autoupdate
	au_tab=/etc/crontabs/root
	# Comments are skipped: crond runs nothing on a commented-out line, so it
	# must not turn the switch on.
	au_line=$(grep -v '^[[:space:]]*#' "$au_tab" 2>/dev/null | grep " $au_job\$" | head -1)
	au_min=""; au_hour=""; au_day=""; au_foreign=""
	if [ -n "$au_line" ]; then
		au_min=$(echo "$au_line" | awk '{print $1}')
		au_hour=$(echo "$au_line" | awk '{print $2}')
		au_day=$(echo "$au_line" | awk '{print $5}')
		# Only the shape this page writes is read as a schedule it can show. A
		# hand-written line is still in force, so it is shown as it stands and
		# not rounded to the nearest thing the form can say.
		case "$au_min" in [0-9] | [1-5][0-9]) ;; *) au_foreign=1 ;; esac
		case "$au_hour" in [0-9] | 1[0-9] | 2[0-3]) ;; *) au_foreign=1 ;; esac
		case "$au_day" in '*' | [0-6]) ;; *) au_foreign=1 ;; esac
		[ "$(echo "$au_line" | awk '{print $3 $4}')" = '**' ] || au_foreign=1
	fi

	if [ "$REQUEST_METHOD" = "POST" ] && [ "$POST_action" = "autoupdate" ]; then
		# The form posts 0..23. "0" is midnight, so no leading zero is
		# stripped here: ${h#0} turned it into an empty string and refused
		# 00:00 as no hour at all (#630).
		h=$POST_au_hour
		case "$h" in [0-9] | 1[0-9] | 2[0-3]) ;; *)
			redirect_to "$SCRIPT_NAME" "danger" "Choose the hour the camera should update at." ;;
		esac
		case "$POST_au_day" in '*' | [0-6]) ;; *)
			redirect_to "$SCRIPT_NAME" "danger" "Choose the day the camera should update on." ;;
		esac
		# On the hour, because that is the time the form offers. A minute
		# picked at random to spread the load turned "03:00" into 03:12 on one
		# camera and something else on the next (#630); the build list and
		# the images are served from a CDN that does not need the help.
		m=0
		sed -i "\\# $au_job\$#d" "$au_tab"
		if [ "$POST_au_enabled" != "true" ]; then
			redirect_to "$SCRIPT_NAME" "success" "Automatic updates are off."
		fi
		echo "$m $h * * $POST_au_day $au_job" >>"$au_tab"
		# The hour means the camera's local time only if crond keeps it.
		if ! crond_tz_sync; then
			redirect_to "$SCRIPT_NAME" "warning" "Automatic updates are on, but the scheduler could not be restarted in this camera's time zone, so the hour may be off until the camera restarts."
		fi
		redirect_to "$SCRIPT_NAME" "success" "Automatic updates are on."
	fi

	# A date a sentence can carry. Every other date on this page is ISO because it
	# sits in a dl.list beside a version string, where a column of them lines up;
	# the headline is prose, and "Firmware from 2026-09-08 is ready" reads like a
	# log line rather than like a sentence.
	#
	# A month table rather than `date -d`: busybox's -d parses a much narrower set
	# of inputs than GNU's and differs between builds, and getting it wrong here
	# would print an empty month into the one line everybody reads.
	say_date() {
		local y=${1%%-*} rest=${1#*-} m d
		m=${rest%%-*}; d=${rest#*-}
		d=${d#0}
		case "$m" in
			01) m=January ;;   02) m=February ;; 03) m=March ;;     04) m=April ;;
			05) m=May ;;       06) m=June ;;     07) m=July ;;      08) m=August ;;
			09) m=September ;; 10) m=October ;;  11) m=November ;;  12) m=December ;;
			*) printf '%s' "$1"; return ;;
		esac
		printf '%s %s %s' "$d" "$m" "$y"
	}

	# An upgrade is already running when the camera is holding upgrade mode, which
	# it advertises by keeping the file /tmp/majestic-upgrade-owner present for as
	# long as it lasts and removing it when the upgrade ends. update.js reads the
	# flag below and reattaches to the running /ws/upgrade instead of offering a
	# fresh one, so a page reloaded mid-flash shows the live transcript and the
	# "do not power off" warning again rather than a bare Update card. Without it
	# a reload during a flash lost both: the camera keeps a single upgrade session
	# and answers a second connection with 503, and the user cut power blind.
	fw_active=""
	[ -f /tmp/majestic-upgrade-owner ] && fw_active=1

	# Skip the network-touching build check while a flash is under way: the page
	# goes straight to the progress view, so there is nothing to offer, and
	# `sysupgrade --list-builds` would only add load to a camera mid-upgrade.
	#
	# fw_part is set only on the request update.js makes once the page is up.
	fw_part=""
	[ "$GET_part" = "offer" ] && fw_part=offer
	fw_checking=""
	if [ -n "$fw_active" ]; then
		ver=""
	elif [ -z "$fw_part" ] && fw_has_route; then
		ver=""; fw_checking=1
	else
		ver=$(fw_latest_build)
	fi
	if [ -n "$ver" ]; then
		# nightly-20260717-027aae1 -> 2026-07-17
		fw_date=$(echo "$ver" | grep -Eo '[0-9]{8}' | head -1 | sed -E 's/(....)(..)(..)/\1-\2-\3/')
		[ -z "$fw_date" ] && fw_date="$ver"
	else
		fw_date=""
	fi

	# What state the page is in, decided here so the hero can say one thing
	# plainly instead of printing two versions and leaving the arithmetic to the
	# reader. $fw_build is GITHUB_VERSION out of /etc/os-release, shaped
	# "<branch>+<rev>, <date>", so it carries both the revision this camera was
	# built from and the day it was built.
	#
	# The comparison is fw_newer's, the one j/fw-latest.cgi and the scheduled
	# install make too: two surfaces that disagree about whether this camera is
	# current is the fault that endpoint exists to prevent (#348), and it must
	# not arrive by this road instead.
	#
	#   offline   — there is nothing to offer.
	#   current   — both revisions known and the same.
	#   available — there is an image to install.
	#
	# Two of those carry a second variable, because a state is not a reason and
	# this page must not turn one into the other. An absent reading is not a zero
	# and a failed fetch is not a fact:
	#
	#   fw_why  noroute — the camera has no default route. Provable, and the only
	#                     case in which the page may say the internet is the
	#                     problem.
	#           nocheck — it has a route and still came back with nothing: no
	#                     updater, a request that timed out, a manifest that did
	#                     not parse. Says it could not check, and names no cause.
	#
	#   fw_cmp  newer   — both revisions read, they differ, and the build on
	#                     offer is dated after this camera's.
	#           unknown — the image is offered (which is what this page has
	#                     always done) but not called an update. "Firmware X is
	#                     ready" is a claim about two builds, and there is
	#                     nothing to claim when this camera reports no revision
	#                     (fw_why noid) or runs a different build that the one
	#                     on offer is not later than (fw_why notlater).
	inst_sha=$(fw_sha_of "$fw_build")
	inst_date=$(echo "$fw_build" | grep -Eo '[0-9]{4}-[0-9]{2}-[0-9]{2}' | head -1)
	latest_sha=$(fw_build_sha "$ver")
	fw_why=""
	fw_cmp=""
	# The rule and the mark, which follow the severity and not the state: an
	# image this camera cannot be compared against is not a warning, and a check
	# that did not happen is not a fault.
	fw_sev=""
	if [ -n "$fw_checking" ]; then
		# Not a state of the camera's, a state of this page: the answer is on
		# its way. update.js replaces every block that reads it.
		fw_state="checking"
		fw_sev="info"
	elif [ -z "$ver" ]; then
		fw_state="offline"
		fw_sev="info"
		if [ -z "$network_gateway" ]; then fw_why="noroute"; else fw_why="nocheck"; fi
		_fw_cache_newer="null"
	else
		fw_cmp=$(fw_newer "$fw_build" "$ver")
		_fw_cache_newer="$fw_cmp"
		if [ "$fw_cmp" = false ]; then
			fw_state="current"; fw_cmp=""
			fw_sev="ok"
		elif [ "$fw_cmp" = true ]; then
			fw_state="available"; fw_cmp="newer"
			fw_sev="warn"
		else
			fw_state="available"; fw_cmp="unknown"
			fw_sev="info"
			if [ -n "$inst_sha" ] && [ -n "$latest_sha" ]; then fw_why="notlater"; else fw_why="noid"; fi
		fi
	fi
	if [ -n "$fw_part" ] && [ -z "$fw_active" ]; then
		# Keep j/fw-latest.cgi's cache in step with this live offer check (settled or failed),
		# taking its .busy lock so an in-flight background check cannot race or overwrite us.
		_fw_cache=/tmp/fw-latest.json
		if mkdir "$_fw_cache.busy" 2>/dev/null; then
			_fw_tmp=$(mktemp "${_fw_cache%/*}/fw-latest.XXXXXX" 2>/dev/null)
			if [ -n "$_fw_tmp" ]; then
				printf '{"installed":"%s","latest":"%s","latestSha":"%s","newer":%s}' \
					"$inst_sha" "$ver" "$latest_sha" "$_fw_cache_newer" > "$_fw_tmp" 2>/dev/null &&
					mv -f "$_fw_tmp" "$_fw_cache" 2>/dev/null || rm -f "$_fw_tmp" 2>/dev/null
			fi
			rmdir "$_fw_cache.busy" 2>/dev/null
		fi
	fi

	# What the last scheduled run did, from the record sbin/fw-autoupdate keeps
	# in /etc so that it survives the reboot a successful run ends in. Read with
	# sed, never sourced. "started" is only an intention -- the run cannot write
	# down its own success -- so whether it took is decided here, by comparing
	# the build it set out to install with the one this camera now runs.
	au_rec=/etc/webui/fw-autoupdate.last
	au_get() { sed -n "s/^$1=\"\(.*\)\"\$/\1/p" "$au_rec" 2>/dev/null | head -1; }
	au_result=$(au_get au_result)
	au_when=$(au_get au_when)
	au_target=$(au_get au_target)
	au_code=$(au_get au_code)
	au_took=""
	if [ "$au_result" = "started" ]; then
		au_took=$(fw_newer "$fw_build" "$au_target")
	fi

	au_dayname() {
		case "$1" in
			'*') printf 'Every day' ;;
			0) printf 'Every Sunday' ;;    1) printf 'Every Monday' ;;
			2) printf 'Every Tuesday' ;;   3) printf 'Every Wednesday' ;;
			4) printf 'Every Thursday' ;;  5) printf 'Every Friday' ;;
			6) printf 'Every Saturday' ;;
		esac
	}

	# The page title is rendered by this page rather than by header.cgi, the way
	# camera.cgi does it and for the same arithmetic: the full-width band above
	# the content costs 94px of every window — a 2rem margin, a 32px heading and
	# the gutter under it — and here it bought a copy of a word the nav's active
	# item, the browser tab and the card immediately below it all already carry.
	# Still a real <h2>, so the document keeps its heading (#239).
	hide_title=1

	fw_kernel="true"
	fw_rootfs="true"
%>
<%# Everything that depends on the build check, one function per block, so the
    page and update.cgi?part=offer render it from the same source. Each block's
    root carries data-fw-part, the name update.js swaps it by; a state with
    nothing to show still renders an empty hidden root, so there is always a
    node to replace. Nothing may stand between these tags but the one newline
    haserl drops after each: anything else is output, and here that comes
    before the HTTP header. %>
<% fw_head() { %>
	<%# The page's one decision, first on the page: what is on offer, what it is
	    worth, and the button. Everything below it is detail for somebody who has
	    already decided or wants to know more.

	    A card rather than a banner, though it borrows .mj-notice's severity rule
	    and 28px mark: a banner is a thing you close, and this is the page. The
	    data attributes are what the header's notice slot carries elsewhere —
	    update.js needs them here because this page renders no slot. %>
	<div id="fw-head" data-fw-part="head" class="card mj-hero-card mj-sev-<% esc "$fw_sev" %>"
	     data-mj-version="<% attr_escape "$mj_version" %>"
	     data-soc-vendor="<% attr_escape "$soc_vendor" %>"
	     data-fw-state="<% attr_escape "$fw_state" %>"
	     data-fw-latest="<% attr_escape "$ver" %>">
		<div class="card-body">
			<div class="mj-hero">
				<% if [ "$fw_state" = "available" ]; then %>
					<svg class="mj-hero-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v11m0 0 4-4m-4 4-4-4M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/></svg>
				<% elif [ "$fw_state" = "current" ]; then %>
					<svg class="mj-hero-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z"/><path d="m8 12 2.6 2.6L16 9.5"/></svg>
				<% elif [ "$fw_state" = "checking" ]; then %>
					<svg class="mj-hero-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z"/><path d="M12 7v5l3 2"/></svg>
				<% else %>
					<svg class="mj-hero-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M6.3 8.1A5 5 0 0 1 16.6 8.9a4 4 0 0 1 2.6 6.8"/><path d="M15 18H6.5a4.5 4.5 0 0 1-1.6-8.7"/><path d="M3 3l18 18"/></svg>
				<% fi %>

				<div class="mj-hero-txt">
					<% if [ "$fw_state" = "checking" ]; then %>
						<%# Two texts, one shown. The second is for update.js to swap in when
						    update.cgi?part=offer brings back no blocks: a timeout, an error
						    status, a body that is something else. What failed is not known
						    -- the camera may have answered with anything -- so it names no
						    cause, only that there is no result. %>
						<div data-fw-asking>
							<p class="mj-hero-kick">Checking</p>
							<h3 class="mj-hero-hl">Looking for new firmware&hellip;</h3>
							<p class="mj-hero-sub">
								The camera is asking OpenIPC&rsquo;s build list what has been published for
								<% esc "$soc" %> on <% esc "$(echo "$flash_type" | tr 'a-z' 'A-Z')" %> flash. This can take a few seconds,
								and up to fifteen when the internet is out of reach.
							</p>
						</div>
						<div data-fw-unasked hidden>
							<p class="mj-hero-kick">Not checked</p>
							<h3 class="mj-hero-hl">Couldn&rsquo;t check for new firmware</h3>
							<p class="mj-hero-sub">
								The check did not bring a result back to this page, so nothing here
								says whether there is newer firmware. Try again, or install an image
								from a file.
							</p>
						</div>
					<% elif [ "$fw_state" = "available" ] && [ "$fw_cmp" = "newer" ]; then %>
						<p class="mj-hero-kick">Update available</p>
						<h3 class="mj-hero-hl">Firmware from <% esc "$(say_date "$fw_date")" %> is ready</h3>
						<p class="mj-hero-sub">
							<span class="mj-mono"><% esc "$ver" %></span> &middot; built for
							<% esc "$soc" %> on <% esc "$(echo "$flash_type" | tr 'a-z' 'A-Z')" %> flash. This camera has been
							running <span class="mj-mono"><% esc "${fw_version}-${fw_variant}" %></span><% if [ -n "$inst_date" ]; then %> since <% esc "$inst_date" %><% fi %>.
						</p>
					<% elif [ "$fw_state" = "available" ]; then %>
						<%# The image is offered, but nothing here calls it an update: either
						    there are not two revisions to compare, or the one on offer is
						    not dated after what this camera runs. %>
						<p class="mj-hero-kick">Build available</p>
						<h3 class="mj-hero-hl">Firmware from <% esc "$(say_date "$fw_date")" %> is available</h3>
						<p class="mj-hero-sub">
							<span class="mj-mono"><% esc "$ver" %></span> &middot; built for
							<% esc "$soc" %> on <% esc "$(echo "$flash_type" | tr 'a-z' 'A-Z')" %> flash.
							<% if [ "$fw_why" = "notlater" ]; then %>
								This camera runs a different build<% if [ -n "$inst_date" ]; then %>, from <% esc "$inst_date" %><% fi %>,
								and this one is not dated after it, so this page does not call it an update.
							<% else %>
								This camera reports no revision of its own, so whether that is newer than
								what it is running cannot be established here.
							<% fi %>
						</p>
					<% elif [ "$fw_state" = "current" ]; then %>
						<p class="mj-hero-kick">Up to date</p>
						<h3 class="mj-hero-hl">This camera runs the newest firmware</h3>
						<p class="mj-hero-sub">
							<span class="mj-mono"><% esc "$ver" %></span> &middot; the latest build
							published for <% esc "$soc" %> on <% esc "$(echo "$flash_type" | tr 'a-z' 'A-Z')" %> flash.
						</p>
					<% elif [ "$fw_why" = "noroute" ]; then %>
						<p class="mj-hero-kick">No connection</p>
						<h3 class="mj-hero-hl">Can&rsquo;t reach the update server</h3>
						<p class="mj-hero-sub">
							This camera has no route to the internet, so it cannot check for new
							firmware or download any. Everything else on the camera keeps working.
						</p>
					<% else %>
						<%# It has a route and still came back with nothing. That is not evidence
						    of a network fault, so this names none. %>
						<p class="mj-hero-kick">Not checked</p>
						<h3 class="mj-hero-hl">Couldn&rsquo;t check for new firmware</h3>
						<p class="mj-hero-sub">
							The camera has a network route, but nothing came back from OpenIPC&rsquo;s
							build list &mdash; it may be temporarily unreachable, or this build may have
							no updater. Nothing here says which, and nothing on the camera has changed.
						</p>
					<% fi %>

					<%# Filled by update.js from the public feed, and staying empty is the
					    correct result on a browser that cannot reach it. %>
					<div id="fw-counts" class="mj-pills" hidden></div>
				</div>

				<% if [ "$fw_state" = "available" ]; then %>
					<div class="mj-hero-act">
						<button id="fw-install-github" type="button" class="btn btn-primary btn-lg">Install</button>
					</div>
				<% elif [ "$fw_state" = "current" ]; then %>
					<%# The write-options card offers "Reflash even if the same version", and
					    on a camera that IS current this was the only page with no button to
					    act on it — a switch you can set and cannot use. Reinstalling the
					    build you are on is a real thing to want (a flash you suspect), so
					    the state that makes it meaningful is the state that offers it.
					    data-force because that is what the word means here: without it
					    sysupgrade answers "same version, nothing to update" and writes
					    nothing, which is a button that does nothing by another road. %>
					<div class="mj-hero-act">
						<button id="fw-install-github" type="button" class="btn btn-outline-secondary"
						        data-force="1"
						        data-confirm="Reinstall the build this camera is already running?&#10;&#10;It writes the same firmware over itself. Video stops and the camera reboots.">Reinstall</button>
					</div>
				<% elif [ "$fw_state" = "offline" ] && [ "$fw_why" = "noroute" ]; then %>
					<div class="mj-hero-act">
						<a href="network.cgi" class="btn btn-outline-secondary">Check network settings</a>
					</div>
				<% elif [ "$fw_state" = "checking" ]; then %>
					<div class="mj-hero-act">
						<button id="fw-recheck" type="button" class="btn btn-outline-secondary" hidden>Try again</button>
					</div>
				<% fi %>
			</div>
		</div>

		<div class="mj-foot">
			<% if [ "$fw_state" = "available" ]; then %>
				<span class="mj-foot-note">Writes the kernel and the rootfs. Video stops and the camera reboots &mdash; do not power it off.</span>
				<span class="mj-foot-note ms-auto">about 2 minutes</span>
			<% elif [ "$fw_state" = "current" ]; then %>
				<span class="mj-foot-note">Checked against OpenIPC&rsquo;s build list just now. Nothing to install &mdash; Reinstall writes this same build again.</span>
			<% else %>
				<span class="mj-foot-note">Nothing has been downloaded, and nothing on this camera has changed.</span>
			<% fi %>
		</div>
	</div>
<% } %>
<% fw_wide() { %>
		<%# The wide column. With an image on offer it is the changelog, which the
		    browser fetches; with none it is the file route, which is then the only
		    way to update at all. Either way it is the thing a reader came to read,
		    and the rail beside it is reference.

		    #fw-news carries `hidden` until the feed answers, and the stylesheet
		    widens the rail when it stays that way — an empty two-thirds beside a
		    narrow rail is the dead margin this layout exists to remove. %>
		<% if [ "$fw_state" = "offline" ]; then %>
			<div class="col-12 col-lg-7 mj-fw-wide" data-fw-part="wide">
				<div class="card h-100"><div class="card-body d-flex flex-column">
					<% card_head "Install from a file" "the only route from here" %>
					<p class="hint text-secondary">On a machine that does have internet, download the image for
						<code><% esc "$soc" %></code> on <% esc "$(echo "$flash_type" | tr 'a-z' 'A-Z')" %> flash, then upload it here.
						The camera checks the image before it writes anything.</p>
					<p class="string mj-row mt-3">
						<label for="fw-file" class="form-label">Image</label>
						<span class="mj-ctl"><span class="mj-ctl-in">
							<input id="fw-file" type="file" accept=".tgz,.gz" class="form-control">
						</span></span>
					</p>
					<div class="mj-foot mt-auto">
						<span class="mj-foot-note">Writes the kernel and the rootfs. Video stops and the camera reboots &mdash; do not power it off.</span>
						<button id="fw-install-upload" type="button" class="btn btn-primary">Upload &amp; install</button>
					</div>
				</div></div>
			</div>
		<% else %>
			<div id="fw-news" class="col-12 col-lg-7 mj-fw-wide" data-fw-part="wide" hidden>
				<div class="card"><div class="card-body">
					<% card_head "What&rsquo;s new" "since your build" %>
					<div id="fw-news-body"></div>
				</div></div>
			</div>
		<% fi %>
<% } %>
<% fw_ifback() { %>
				<% if [ "$fw_state" = "available" ]; then %>
					<%# The question somebody asks with a finger over Install. It is
					    answered here rather than after the fact, because after the
					    fact this page is not reachable. %>
					<div class="col-12" data-fw-part="ifback">
						<div class="card h-100"><div class="card-body">
							<% card_head "If it does not come back" %>
							<p class="hint text-secondary">The camera stops answering while it writes and returns in about
								two minutes. If it has not returned after five, power it off and on
								once, then reload this page.</p>
						</div></div>
					</div>
				<% else %>
					<div class="col-12" data-fw-part="ifback" hidden></div>
				<% fi %>
<% } %>
<% fw_railfile() { %>
				<% if [ "$fw_state" != "offline" ]; then %>
					<%# From a file, at the weight it is actually used at: last in the
					    rail, one line and a way in. It is not a second half of a pair
					    of equal choices — almost nobody arrives here with a .tgz —
					    and presenting it as one is what made the download route hard
					    to find. The button stays btn-sm even once a file is chosen:
					    size carries the hierarchy, so it can be the real action
					    without competing with Install. %>
					<div class="col-12" data-fw-part="railfile">
						<div class="card h-100"><div class="card-body">
							<% card_head "Install from a file" %>
							<p class="hint text-secondary mb-3">Have a <code>.tgz</code> image on your computer? Use it instead of downloading.</p>
							<p class="string mj-row mb-0">
								<label for="fw-file" class="form-label">Image</label>
								<span class="mj-ctl"><span class="mj-ctl-in">
									<input id="fw-file" type="file" accept=".tgz,.gz" class="form-control form-control-sm">
								</span></span>
							</p>
							<div class="mj-foot mt-3">
								<span class="mj-foot-note">Same reboot, same caution.</span>
								<button id="fw-install-upload" type="button" class="btn btn-sm btn-primary">Install this file</button>
							</div>
						</div></div>
					</div>
				<% else %>
					<div class="col-12" data-fw-part="railfile" hidden></div>
				<% fi %>
<% } %>
<%
	# The answer, without the page around it. Nothing above has written a
	# byte yet, so the header is this request's to send.
	#
	# A flash that started after the page was drawn ran no check, and the
	# blocks would read that as one that came back empty -- "nothing on the
	# camera has changed", over a camera writing its flash. So it is not drawn:
	# the marker sends update.js back for a page, which attaches to the flash.
	if [ -n "$fw_part" ]; then
		printf 'Content-type: text/html; charset=UTF-8\nCache-Control: no-store\n\n'
		if [ -n "$fw_active" ]; then
			printf '<div data-fw-active></div>\n'
		else
			fw_head; fw_wide; fw_ifback; fw_railfile
		fi
		exit 0
	fi
%>
<%in p/header.cgi %>

<h2 class="mj-rail-title mj-page-title"><%= $page_title %></h2>

<%# Where update.js reports what a flash is doing. Above everything and outside
    #fw-controls, because it also carries the two refusals that happen BEFORE a
    flash starts — nothing selected to write, no file chosen — and those must not
    land in a block that is still hidden. %>
<div id="fw-status" role="status" aria-live="polite"></div>

<%# Set when the camera is holding upgrade mode (the marker file checked above).
    update.js reads data-active and reattaches to /ws/upgrade instead of offering
    a fresh upgrade, so a page reloaded mid-flash shows the live transcript and
    the "do not power off" warning again rather than a bare Update card. Always
    present so the reader is `$('#fw-inflight')`, never a missing node. %>
<div id="fw-inflight" hidden data-active="<% attr_escape "$fw_active" %>"></div>

<div id="fw-controls">

	<% fw_head %>

	<div class="row g-4 mt-0 mj-fw-cols">

		<% fw_wide %>

		<div class="col-12 col-lg-5 mj-fw-rail">
			<div class="row g-4">

				<div class="col-12">
					<div class="card h-100"><div class="card-body">
						<% card_head "This camera" %>
						<dl class="small list mb-0">
							<%# id and data-build/data-stamp/data-kernel are a contract with
							    update.js: after the camera reboots it re-fetches this page and
							    compares rootfs (GITHUB_VERSION + TIME_STAMP) and kernel (uname -v)
							    separately against the partitions requested (issue #120). %>
							<dt>Installed</dt><dd id="fw-installed" data-build="<% esc "$fw_build" %>" data-stamp="<% esc "$fw_stamp" %>" data-kernel="<% esc "$fw_kern" %>"><% esc "${fw_version}-${fw_variant}" %></dd>
							<% if [ -n "$inst_date" ]; then %>
								<dt>Built</dt><dd><% esc "$inst_date" %></dd>
							<% fi %>
							<dt>SoC</dt><dd><% esc "$soc" %> <span class="text-secondary">(<% esc "$soc_family" %>)</span></dd>
							<dt>Sensor</dt><dd><% esc "$sensor" %></dd>
							<dt>Flash</dt><dd><% esc "$flash_type" %></dd>
						</dl>
					</div></div>
				</div>

				<%# Kept visible rather than folded behind a disclosure: they govern
				    both routes, and a switch nobody can see is a switch nobody
				    knows they have. Subordinate to the hero by position and size,
				    which is what the complaint about this page was about. %>
				<div class="col-12">
					<div class="card h-100"><div class="card-body">
						<% card_head "What gets written" %>
						<p class="hint text-secondary mb-3">Both are written unless you turn one off.</p>
						<% field_switch "fw_kernel" "Upgrade kernel" "true" %>
						<% field_switch "fw_rootfs" "Upgrade rootfs" "true" %>
						<details class="mt-2">
							<summary class="text-secondary small">Advanced options</summary>
							<div class="mt-2">
								<% field_switch "fw_reset" "Reset config (wipe overlay)" "false" "Erases every setting on this camera; it comes back as a fresh flash. <span class='text-danger'>Destroys all changes, and cannot be undone.</span>" "Wipe ALL settings during this upgrade?&#10;&#10;Every configuration change on this camera is erased: network and Wi-Fi, video and image settings, timezone, passwords, and every extension you have configured.&#10;&#10;It comes back as if freshly flashed. This cannot be undone.&#10;&#10;Leave this off unless you specifically want a factory reset." %>
								<% field_switch "fw_force" "Reflash even if the same version" "false" "Re-writes flash even when installed and target versions match." %>
							</div>
						</details>
					</div></div>
				</div>

				<%# The scheduled install. Its own form, because the switches in
				    the card above are not saved anywhere -- they shape the one upgrade
				    started from this page -- and a submit must not carry them. The
				    scheduled run always writes both and never wipes anything, and the
				    card says so rather than letting it look like those switches apply. %>
				<div class="col-12">
					<div class="card h-100"><div class="card-body">
						<% card_head "Automatic updates" "$([ -n "$au_line" ] && echo on || echo off)" %>
						<form action="<%= $SCRIPT_NAME %>" method="post">
							<% field_hidden "action" "autoupdate" %>
							<% field_switch "au_enabled" "Install new firmware on a schedule" "$([ -n "$au_line" ] && echo true || echo false)" %>
							<p class="select mj-row">
								<label for="au_day" class="form-label">Day</label>
								<span class="mj-ctl"><span class="mj-ctl-in">
									<select class="form-select" id="au_day" name="au_day">
										<% for d in '*' 1 2 3 4 5 6 0; do %>
											<option value="<% printf "%s" "$d" %>"<% [ "$au_day" = "$d" ] && printf ' selected' %>><% au_dayname "$d" %></option>
										<% done %>
									</select>
								</span></span>
							</p>
							<p class="select mj-row">
								<label for="au_hour" class="form-label">Hour</label>
								<span class="mj-ctl"><span class="mj-ctl-in">
									<select class="form-select" id="au_hour" name="au_hour">
										<% for h in $(seq 0 23); do %>
											<option value="<% printf "%s" "$h" %>"<% [ "${au_hour:-3}" = "$h" ] && printf ' selected' %>><% printf '%02d:00' "$h" %></option>
										<% done %>
									</select>
								</span></span>
								<span class="hint text-secondary">In the camera&rsquo;s time zone, <% esc "$tz_name" %>, which is set on the <a href="time.cgi">Time</a> page.</span>
							</p>
							<p class="hint text-secondary">
								<% if [ -n "$au_foreign" ]; then %>
									Set by a crontab line this page did not write, <code><% esc "$au_line" %></code>. Saving replaces it.
								<% elif [ -n "$au_line" ]; then %>
									<% au_dayname "$au_day" %> at <% esc "$(printf '%02d:%02d' "$au_hour" "$au_min")" %> the camera checks OpenIPC&rsquo;s build list.
								<% else %>
									When it is on, the camera checks OpenIPC&rsquo;s build list at that time.
								<% fi %>
								If a newer build exists it installs the kernel and the rootfs, keeping every
								setting; video stops and the camera reboots. If not, nothing happens.
							</p>
							<% if [ "$au_result" = "started" ] && [ "$au_took" = "false" ]; then %>
								<p class="hint mb-0">Updated automatically to <span class="mj-mono"><% esc "$au_target" %></span> on <% esc "$au_when" %>.</p>
							<% elif [ "$au_result" = "started" ] && [ "$au_took" = "true" ]; then %>
								<p class="hint text-warning mb-0">Started installing <span class="mj-mono"><% esc "$au_target" %></span> on <% esc "$au_when" %>, and this camera is still running <span class="mj-mono"><% esc "$fw_build" %></span>.</p>
							<% elif [ "$au_result" = "started" ]; then %>
								<p class="hint mb-0">Started installing <span class="mj-mono"><% esc "$au_target" %></span> on <% esc "$au_when" %>.</p>
							<% elif [ "$au_result" = "failed" ]; then %>
								<p class="hint text-warning mb-0">On <% esc "$au_when" %> the updater stopped (exit <% esc "$au_code" %>) without installing <span class="mj-mono"><% esc "$au_target" %></span>. The camera kept its firmware.</p>
							<% elif [ "$au_result" = "current" ]; then %>
								<p class="hint mb-0">Last checked <% esc "$au_when" %>: already running the newest build.</p>
							<% elif [ "$au_result" = "nocheck" ]; then %>
								<p class="hint mb-0">Last checked <% esc "$au_when" %>, and could not tell whether a newer build exists. Nothing was installed.</p>
							<% elif [ "$au_result" = "busy" ]; then %>
								<p class="hint mb-0">On <% esc "$au_when" %> another upgrade was already running, so the scheduled one did not start.</p>
							<% fi %>
							<% button_submit "Save" %>
						</form>
					</div></div>
				</div>

				<% fw_ifback %>

				<% fw_railfile %>

			</div>
		</div>
	</div>
</div>

<div id="fw-progress" class="mt-4" style="display:none">
	<%# While it writes there is nothing else to do on this page, so there is
	    nothing else on it: #fw-controls goes and this takes its place. The log
	    used to open BELOW two install cards that stayed live under a flash
	    already under way. %>
	<div class="card mj-hero-card mj-sev-progress">
		<div class="card-body">
			<div class="mj-hero">
				<svg class="mj-hero-ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6" rx="1"/><path d="M9 1v3M15 1v3M9 20v3M15 20v3M1 9h3M1 15h3M20 9h3M20 15h3"/></svg>
				<div class="mj-hero-txt">
					<p class="mj-hero-kick">Installing</p>
					<h3 class="mj-hero-hl" id="fw-progress-hl">Writing firmware</h3>
					<%# Only ever a percentage sysupgrade itself printed. A bar that
					    invents its own progress is worse than none: this one is
					    hidden whenever nothing on the camera is reporting a number,
					    and shows whatever the camera last said otherwise.

					    The line above it names what the number is a percentage OF.
					    One upgrade drives this from zero seven times — the download,
					    then an erase, a write and a read-back over each partition,
					    and an eighth if the overlay is wiped too — and a bar doing
					    that unlabelled reads as one that keeps falling back to the
					    start. %>
					<div id="fw-meter" class="mj-meter" hidden>
						<div class="mj-meter-head">
							<span id="fw-meter-what"></span>
							<span id="fw-meter-pct" class="mj-mono"></span>
						</div>
						<div id="fw-bar" class="progress" role="progressbar"
						     aria-valuemin="0" aria-valuemax="100"><div class="progress-bar"></div></div>
					</div>
					<%# The step names deliberately avoid the words the bar's own
					    passes use -- "Erasing", "Writing", "Verifying" -- so the
					    strip and the bar under it never show the same word meaning
					    two different things: a step "Writing kernel" above a bar
					    reading "Writing 40%" read as one thing said twice (#426).
					    So the flash steps say "Update", and the pre-flash image
					    check is "Checking image" rather than a second "Verifying".
					    "Erasing settings" is the overlay wipe, here because the bar
					    now reports it: without a row of its own the strip would say
					    "Rebooting" while the bar said the overlay was being erased;
					    it names what is erased, which the bar's bare "Erasing" does
					    not. update.js hides it unless this run asked for the wipe. %>
					<ol id="fw-steps" class="mj-steps">
						<li data-step="download">Downloading</li>
						<li data-step="verify">Checking image</li>
						<li data-step="kernel">Update kernel</li>
						<li data-step="rootfs">Update rootfs</li>
						<li data-step="overlay">Erasing settings</li>
						<li data-step="reboot">Rebooting</li>
					</ol>
				</div>
			</div>
		</div>
		<div class="mj-foot mj-foot-loud">
			<svg class="mj-foot-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 9v5m0 3.5h.01M10.3 3.9 1.9 18.3A2 2 0 0 0 3.6 21.3h16.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/></svg>
			<span class="mj-foot-note">Do not power the camera off, and do not close this page.</span>
		</div>
	</div>

	<div class="card mt-4"><div class="card-body">
		<% card_head "Progress" "sysupgrade" %>
		<div class="mj-fw-logwrap">
			<button type="button" id="fw-copy-log" class="mj-fw-logcopy" title="Copy log" aria-label="Copy log">
				<svg class="mj-ico-copy" viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5V3.5A1.5 1.5 0 0 0 9 2H3.5A1.5 1.5 0 0 0 2 3.5V9a1.5 1.5 0 0 0 1.5 1.5h2"/></svg>
				<svg class="mj-ico-ok" viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8.5 6.5 12 13 4.5"/></svg>
			</button>
			<pre id="fw-output" class="border rounded p-2 bg-body-tertiary mb-0" style="height:50vh;overflow:auto;white-space:pre-wrap;font-size:12px"></pre>
		</div>
	</div></div>
</div>

<script src="/a/update.js"></script>
<%in p/footer.cgi %>
