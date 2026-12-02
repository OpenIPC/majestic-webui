<!-- PTZ pad(s). Emitted after the player (p/player.cgi has already closed the
     stage by the time this include runs) and hidden: preview-ptz.js relocates
     everything into the stage's #mj-ptz mount and unhides it, so a failed
     script leaves no stray pad below the video. Real buttons with names — the
     emoji pads before this read as glyph soup to a screen reader and took no
     keyboard at all.

     Which pad depends on the backend common.cgi detected. The stepped
     backends (gpio-motors, motor) take eight directions with magnitudes; the
     Pelco backend speaks four directions, holding while the button is down,
     and adds zoom and focus.

     The glyphs are gone. Every arrow was Unicode geometry (U+25B2 and
     friends) and the two focus buttons were emoji diamonds, U+1F536 and
     U+1F537, carried over from the old sandbox pad — a shape that says
     nothing about focus, in a typeface nobody controls. They are inline SVG
     on a 20px grid now, the same set the rest of the stage uses.

     Zoom and focus also gained direct labels. A magnifier is read by
     everybody, so zoom keeps its icon and adds IN/OUT; focus has no glyph
     anyone decodes — photography's flower and mountain mean close-up and
     landscape MODES on a stills camera, not "pull focus nearer" on a moving
     lens — so NEAR and FAR carry it, with the icon holding only the idea of
     focus: one bracket frame, its subject large for near and small for far.
     Those four words are literally what the buttons send.

     ptz_caps (from sysinfo, sanitised by update_caminfo) gates what is
     emitted at all: an XM zoom block accepts pan frames and ignores them,
     and a pad must not render what cannot work. Empty means every axis —
     cameras without the variable keep today's markup byte for byte. On
     both pads a missing axis leaves a void in the 3x3 grid so the geometry
     holds; the stepped pad's diagonals need both axes, and the centre
     (stop/home) stays whenever the pad renders. j/ptz.cgi holds the same
     line server-side. -->
<%
[ -n "$ptz_control" ] || ptz_control=$(fw_printenv -n ptz_control 2>/dev/null)
ptz_orient=$(fw_printenv -n ptz_orient 2>/dev/null)
# Near and Far are only "manual" focus in contrast to something automatic, so
# the caption starts plain and preview-ptz.js promotes it once the camera has
# answered that an engine is there. Server-side this cannot be known without
# asking majestic on every page load, and the cached answer that used to be
# here went stale the moment anybody saved the setting (see p/common.cgi).
focus_label="Focus"
%>
<% if [ "$ptz_backend" = "pelco" ]; then %>
<!-- Why the pads will not move anything. Set when the camera declares a
     motorized lens (ptz_control) but majestic has no motor driver to serve
     it, which is one install away and worth saying: the alternative is a
     camera that looks like it never had PTZ at all.

     A sentence, so it belongs outside the pads and not in one. Both are CSS
     grids with no width of their own: prose put inside either is a grid item
     and sizes the track it lands in, which is how this line once took a
     quarter of the picture. preview-ptz.js moves it into #mj-toasts instead,
     where the standing explanations already live -- the served-channel
     message is the same shape, true for the whole session with nothing to
     time out -- and that stack bounds its own width.

     Emitted for the pelco backend as a whole rather than inside the
     zoom/focus group, so a camera whose ptz_caps names only pan/tilt gets
     the explanation too. Pressing a button says the same thing -- j/ptz.cgi
     answers with this text -- so nothing is lost if the relocation never
     happens. -->
<% if [ -n "$ptz_reason" ]; then %>
<p id="mj-ptz-why" class="mj-adapt-toast mj-ptz-why small" role="status" hidden><%= $ptz_reason %></p>
<% fi %>
<!-- What the autofocus is doing, when it is doing something. Empty and hidden
     at render: this says nothing until this page has itself started or booked a
     pass, because /autofocus/status is STICKY -- `preempted` and `failed:` stand
     until the next pass overwrites them, so a freshly loaded page reading the
     status out loud would announce an interruption from last week as news.

     It joins the toast stack rather than the pad for the same reason
     #mj-ptz-why does: preview-hero.js measures the pad to place the control bar
     (--mj-ptz-h, .mj-ptz-beside), so a line appearing and disappearing inside
     it would re-flow the bar mid-pass, under the operator's finger. -->
<% if has_cap focus; then %>
<p id="mj-af-say" class="mj-adapt-toast mj-ptz-why small" role="status" aria-live="polite" hidden></p>
<% fi %>
<% if has_cap zoom || has_cap focus || has_cap iris; then %>
<div id="mj-ptz-fn" class="mj-ptz-fn" role="group" aria-label="Zoom, focus and iris" data-ptz-control="<%= $ptz_control %>" data-ptz-caps="<%= $ptz_caps %>" hidden>
	<% if has_cap zoom; then %>
	<span id="mj-ptz-zoom-label" class="mj-ptz-group">Zoom</span>
	<button type="button" class="mj-ptz-fnbtn" data-act="wide" aria-label="Zoom out" title="Zoom out (wide)">
		<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
			<circle cx="8.8" cy="8.8" r="5.6"></circle><path d="M12.9 12.9 17 17M6.4 8.8h4.8"></path>
		</svg>
		<span>Out</span>
	</button>
	<button type="button" class="mj-ptz-fnbtn" data-act="tele" aria-label="Zoom in" title="Zoom in (tele)">
		<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
			<circle cx="8.8" cy="8.8" r="5.6"></circle><path d="M12.9 12.9 17 17M6.4 8.8h4.8M8.8 6.4v4.8"></path>
		</svg>
		<span>In</span>
	</button>
	<% fi %>
	<% if has_cap focus; then %>
	<span class="mj-ptz-group" id="mj-focus-cap"><%= $focus_label %></span>
	<button type="button" class="mj-ptz-fnbtn" data-act="near" aria-label="Focus near" title="Pull focus nearer">
		<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
			<path d="M3.2 7V3.6h3.4M16.8 7V3.6h-3.4M3.2 13v3.4h3.4M16.8 13v3.4h-3.4"></path>
			<circle cx="10" cy="10" r="3.1"></circle>
		</svg>
		<span>Near</span>
	</button>
	<button type="button" class="mj-ptz-fnbtn" data-act="far" aria-label="Focus far" title="Push focus further away">
		<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
			<path d="M3.2 7V3.6h3.4M16.8 7V3.6h-3.4M3.2 13v3.4h3.4M16.8 13v3.4h-3.4"></path>
			<circle cx="10" cy="10" r="1.4"></circle>
		</svg>
		<span>Far</span>
	</button>
	<% fi %>
	<% if has_cap focus; then %>
	<!-- One-shot contrast autofocus: majestic's engine drives the same
	     focus motor off the ISP's focus statistic. The icon is the focus
	     bracket family with a filled subject: the camera choosing the
	     distance itself.

	     Drawn on the focus axis alone -- a U-Boot fact that does not change
	     under anybody's feet -- and WITHDRAWN at runtime by preview-ptz.js if
	     majestic answers 404 to the status probe, which is what a camera with
	     the engine switched off says. The gate used to be a cached
	     `af_support` that mixed this permanent fact with a config key, and
	     nothing invalidated it when the key changed.

	     It gets a caption and a row of its own, spanning both columns,
	     because it is not a fifth direction. Wide, Tele, Near and Far are
	     movements the operator owns; this is a procedure that drives the
	     same motor for up to three minutes, is cancelled by touching any of
	     them, and runs by itself after every zoom. Sharing their grid cell
	     said it was their sibling, and that is what the pad was read as.
	     The button can spell the word out at this width. -->
	<span class="mj-ptz-group" id="mj-af-cap">Autofocus</span>
	<button type="button" class="mj-ptz-fnbtn mj-ptz-af" data-act="af" aria-label="Autofocus" title="Focus the camera once, now. Trim with Near and Far AFTER it finishes: a manual move first makes the next autofocus search the whole range.">
		<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
			<path d="M3.2 7V3.6h3.4M16.8 7V3.6h-3.4M3.2 13v3.4h3.4M16.8 13v3.4h-3.4"></path>
			<circle cx="10" cy="10" r="2.2" fill="currentColor" stroke="none"></circle>
		</svg>
		<span>Autofocus</span>
	</button>
	<% fi %>
	<% case " $ptz_caps " in *" iris "*) %>
	<span id="mj-ptz-iris-label" class="mj-ptz-group">Iris</span>
	<button type="button" class="mj-ptz-fnbtn" data-act="close" aria-label="Iris close" title="Close iris">
		<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
			<circle cx="10" cy="10" r="7"></circle><path d="M10 3v4M15 6l-3.5 2M17 11.5l-3.8-1.2M13 16.5l-2-3.5M7 17v-4M4.5 13l3.5-2M3 8.5l3.8 1.2M7 3.5l2 3.5"></path>
		</svg>
		<span>Close</span>
	</button>
	<button type="button" class="mj-ptz-fnbtn" data-act="open" aria-label="Iris open" title="Open iris">
		<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
			<circle cx="10" cy="10" r="7"></circle><circle cx="10" cy="10" r="3.2"></circle>
		</svg>
		<span>Open</span>
	</button>
	<% ;; esac %>
</div>
<% fi %>
<% if has_cap pan || has_cap tilt; then %>
<span id="mj-ptz-xy-label" class="mj-ptz-group" style="display:block;width:100%;" hidden>Pan / Tilt</span>
<div id="mj-ptz-pad" class="mj-ptz-pad" role="group" aria-label="Pan and tilt" data-ptz-control="<%= $ptz_control %>" data-ptz-caps="<%= $ptz_caps %>" data-ptz-orient="<%= $ptz_orient %>" hidden>
	<span class="mj-ptz-void"></span>
	<% if has_cap tilt; then %>
	<button type="button" class="mj-ptz-btn" data-act="up" aria-label="Tilt up">
		<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.4 12.4 10 7.6l4.6 4.8"></path></svg>
	</button>
	<% else %>
	<span class="mj-ptz-void"></span>
	<% fi %>
	<span class="mj-ptz-void"></span>
	<% if has_cap pan; then %>
	<button type="button" class="mj-ptz-btn" data-act="left" aria-label="Pan left">
		<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12.4 5.4 7.6 10l4.8 4.6"></path></svg>
	</button>
	<% else %>
	<span class="mj-ptz-void"></span>
	<% fi %>
	<button type="button" class="mj-ptz-btn mj-ptz-stop" data-act="stop" aria-label="Stop" title="Stop">
		<svg viewBox="0 0 20 20" width="18" height="18" fill="none" aria-hidden="true"><rect x="6" y="6" width="8" height="8" rx="2.2" fill="currentColor"></rect></svg>
	</button>
	<% if has_cap pan; then %>
	<button type="button" class="mj-ptz-btn" data-act="right" aria-label="Pan right">
		<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.6 5.4 12.4 10l-4.8 4.6"></path></svg>
	</button>
	<% else %>
	<span class="mj-ptz-void"></span>
	<% fi %>
	<span class="mj-ptz-void"></span>
	<% if has_cap tilt; then %>
	<button type="button" class="mj-ptz-btn" data-act="down" aria-label="Tilt down">
		<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.4 7.6 10 12.4l4.6-4.8"></path></svg>
	</button>
	<% else %>
	<span class="mj-ptz-void"></span>
	<% fi %>
	<span class="mj-ptz-void"></span>
</div>
<!-- Follow (ptz.track): the head turns toward what the object detector
     sees, of the classes chosen on the PTZ settings tab. Revealed by
     preview-ptz.js only when GET /ptz says " steps=" (a motor that counts)
     and " follow=" (something to follow with; ptz-follow.js); anywhere else
     it would switch a setting that does nothing. A press on the pad pauses
     following on the camera for ptz.trackResumeSec. -->
<div id="mj-ptz-follow" class="mj-ptz-speed mj-ptz-follow" hidden>
	<div class="form-check form-switch m-0">
		<input class="form-check-input" type="checkbox" role="switch" id="mj-ptz-follow-in">
		<label class="form-check-label" for="mj-ptz-follow-in">Follow</label>
	</div>
</div>
<!-- Presets: the head's stored positions. Revealed by
     preview-ptz.js only when GET /ptz says " presets=1-N" (ptz-presets.js):
     a head without stored positions has nothing to go to. The list is the
     camera's rows of names; Home is preset 1, the position the head returns
     to by itself. Its buttons are single presses, never held moves. -->
<div id="mj-ptz-presets" class="mj-ptz-speed mj-ptz-presets" role="group" aria-label="Presets" hidden>
	<select id="mj-ptz-preset-sel" class="mj-ptz-preset-sel" aria-label="Preset"></select>
	<div class="mj-ptz-preset-row">
		<button type="button" class="mj-ptz-fnbtn mj-ptz-preset-btn" data-preset="go" title="Go to this preset">Go</button>
		<button type="button" class="mj-ptz-fnbtn mj-ptz-preset-btn" data-preset="set" title="Store where the head is now, as this preset or as a new one">Save</button>
		<button type="button" class="mj-ptz-fnbtn mj-ptz-preset-btn" data-preset="clear" title="Forget this preset">Delete</button>
	</div>
</div>
<!-- Calibrate: drive the head into both of its stops so its step count is
     right again. Revealed by preview-ptz.js only when GET /ptz says
     " calibrate=1", or " calibrating=1" while one runs (ptz-presets.js). -->
<div id="mj-ptz-calibrate" class="mj-ptz-speed mj-ptz-presets" role="group" aria-label="Calibration" hidden>
	<button type="button" id="mj-ptz-calibrate-btn" class="mj-ptz-fnbtn mj-ptz-preset-btn" title="Drive the head into both of its stops, so it knows where it is again">Calibrate</button>
</div>
<% fi %>
<% else %>
<% if has_cap pan || has_cap tilt; then %>
<span id="mj-ptz-xy-label-alt" class="mj-ptz-group" style="display:block;width:100%;" hidden>Pan / Tilt</span>
<div id="mj-ptz-pad" class="mj-ptz-pad" role="group" aria-label="Pan and tilt" data-ptz-control="<%= $ptz_control %>" data-ptz-caps="<%= $ptz_caps %>" data-ptz-orient="<%= $ptz_orient %>" hidden>
	<% if has_cap pan && has_cap tilt; then %>
	<button type="button" class="mj-ptz-btn" data-dir="ul" aria-label="Pan up-left">
		<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.6 12.6V6.6h6"></path></svg>
	</button>
	<% else %>
	<span class="mj-ptz-void"></span>
	<% fi %>
	<% if has_cap tilt; then %>
	<button type="button" class="mj-ptz-btn" data-dir="uc" aria-label="Tilt up">
		<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.4 12.4 10 7.6l4.6 4.8"></path></svg>
	</button>
	<% else %>
	<span class="mj-ptz-void"></span>
	<% fi %>
	<% if has_cap pan && has_cap tilt; then %>
	<button type="button" class="mj-ptz-btn" data-dir="ur" aria-label="Pan up-right">
		<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.4 6.6h6v6"></path></svg>
	</button>
	<% else %>
	<span class="mj-ptz-void"></span>
	<% fi %>
	<% if has_cap pan; then %>
	<button type="button" class="mj-ptz-btn" data-dir="lc" aria-label="Pan left">
		<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12.4 5.4 7.6 10l4.8 4.6"></path></svg>
	</button>
	<% else %>
	<span class="mj-ptz-void"></span>
	<% fi %>
	<button type="button" class="mj-ptz-btn mj-ptz-stop" data-dir="cc" aria-label="Center" title="Centre">
		<svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="10" cy="10" r="3.4"></circle></svg>
	</button>
	<% if has_cap pan; then %>
	<button type="button" class="mj-ptz-btn" data-dir="rc" aria-label="Pan right">
		<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.6 5.4 12.4 10l-4.8 4.6"></path></svg>
	</button>
	<% else %>
	<span class="mj-ptz-void"></span>
	<% fi %>
	<% if has_cap pan && has_cap tilt; then %>
	<button type="button" class="mj-ptz-btn" data-dir="dl" aria-label="Pan down-left">
		<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.6 7.4v6h6"></path></svg>
	</button>
	<% else %>
	<span class="mj-ptz-void"></span>
	<% fi %>
	<% if has_cap tilt; then %>
	<button type="button" class="mj-ptz-btn" data-dir="dc" aria-label="Tilt down">
		<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.4 7.6 10 12.4l4.6-4.8"></path></svg>
	</button>
	<% else %>
	<span class="mj-ptz-void"></span>
	<% fi %>
	<% if has_cap pan && has_cap tilt; then %>
	<button type="button" class="mj-ptz-btn" data-dir="dr" aria-label="Pan down-right">
		<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.4 7.4v6h-6"></path></svg>
	</button>
	<% else %>
	<span class="mj-ptz-void"></span>
	<% fi %>
</div>
<% fi %>
<% fi %>
<!-- Before the pad: preview-ptz.js reads window.MajesticAfState at mount. It
     degrades rather than breaks if this one is missing — the pad still drives
     the lens, it just stops narrating the autofocus. -->
<script src="/a/af-state.js"></script>
<script src="/a/ptz-speed.js"></script>
<script src="/a/ptz-stick.js"></script>
<script src="/a/ptz-orient.js"></script>
<script src="/a/ptz-centre.js"></script>
<script src="/a/ptz-follow.js"></script>
<script src="/a/ptz-presets.js"></script>
<script src="/a/preview-ptz.js"></script>
<script src="/a/preview-af-peaks.js"></script>
<script src="/a/preview-ptz-presets.js"></script>
<script src="/a/preview-box-ptz.js"></script>
