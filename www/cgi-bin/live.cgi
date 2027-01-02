#!/usr/bin/haserl
<%in p/common.cgi %>

<%
# full_bleed asks header.cgi and footer.cgi for a page that IS its content: no
# container, no status strip, no footer, and a body that is exactly the
# viewport with the stage taking whatever the navbar and any banner leave.
#
# The strip goes because all four of its readings -- the memory and overlay
# bars, the signature, the clock, the SoC temperature -- are on the Dashboard,
# which is where somebody goes to read them; here they were a band of small
# text between the menu and the picture. Only this page asks for it: the same
# argument applies to the other twenty, but that is a different change.
hide_title=1; full_bleed=1
%>
<%in p/header.cgi %>
<!-- No page heading: the nav underlines "Live", and a heading here would be a
     row taken off the picture.

     This page is deliberately settings-free: it is the page every user of a
     future multi-user system gets, read-only, so nothing on it changes the
     camera. Every setting -- including the night/IR/light toggles that used
     to sit here -- lives in camera.cgi, whose Live section pairs the same
     preview with the real-time adjustments. The exceptions are the PTZ pad and
     the choice of a moving head's lens, which steer rather than configure; they
     stay on the video until the multi-user split decides who may steer.

     No "Stream URLs" link either: it is a menu item under Camera, and a
     second copy under the picture was the only body text on the page. -->

<%in p/player.cgi %>
<!-- The `:` is what keeps this an if. An image with no motor driver carries
     p/motor.cgi as an empty stub, and an empty include leaves haserl handing
     sh `then fi` -- a syntax error that ends the page right here, every
     preview script below it included, so Live renders a stage with no
     player. tools/lint-templates.sh checks the templates with the stub in. -->
<% if [ -n "$ptz_support" ]; then : %>
	<%in p/motor.cgi %>
<% fi %>

<script src="/a/preview.js"></script>
<script src="/a/preview-signal.js"></script>
<script src="/a/preview-ice.js"></script>
<script src="/a/preview-datachannel.js"></script>
<script src="/a/preview-webrtc.js"></script>
<script src="/a/preview-sound.js"></script>
<script src="/a/preview-talk-relay.js"></script>
<script src="/a/preview-swap.js"></script>
<script src="/a/preview-wasm.js"></script>
<script src="/a/mj-sources.js"></script>
<script src="/a/preview-multipart.js"></script>
<script src="/a/preview-transport.js"></script>
<script src="/a/preview-chain.js"></script>
<script src="/a/preview-served.js"></script>
<script src="/a/charts.js"></script>
<script src="/a/mj-outgoing.js"></script>
<script src="/a/preview-adapt.js"></script>
<script src="/a/preview-stats.js"></script>
<!-- preview-zoom.js before preview-page.js, and that order is load-bearing:
     the page registers a chip repaint with the module, so the module has to
     exist by the time the page runs. The dependency is one-way and guarded --
     the module needs nothing from the page, and the page checks before it
     asks -- so a build missing either file still works. -->
<script src="/a/preview-zoom.js"></script>
<script src="/a/preview-page.js"></script>
<!-- Where the camera spends its bits: whatever the viewer has zoomed in on
     becomes an encoder region. After the page, because it asks it which
     channel is on screen; before nothing, because nothing asks it anything.
     mj-region.js is the coordinate map it borrows -- the same one the settings
     page uses to land a rectangle from one stream on another. -->
<script src="/a/mj-region.js"></script>
<script src="/a/preview-roi.js"></script>
<!-- The uncompressed still. After mj-region.js, whose main-to-shown map it
     inverts to say which rectangle of the MAIN channel is on screen, and after
     preview-zoom.js, which is what tells it. Like preview-roi.js it is in
     neither test's SRCS list: preview-page.js does not know it exists. -->
<script src="/a/preview-still.js"></script>
<!-- Focus by ear. The grammar first, a window.Majestic* module the glue
     checks for like every other; then the glue, which is in neither test's
     SRCS list -- preview-page.js does not know it exists. After
     preview-stats.js, whose best it keeps in step with its own. -->
<script src="/a/focus-ear.js"></script>
<!-- Part of the picture: which cells of the camera's focus grid a rectangle
     covers, and one number from them. Pure, tested; after mj-region.js, whose
     map it takes, and before the glue that draws the rectangle. -->
<script src="/a/focus-area.js"></script>
<script src="/a/preview-focus.js"></script>
<!-- The other camera's picture laid over this one where its calibration
     says it belongs: an outline while Peer is on, the live picture warped
     onto it on a click inside. After preview-zoom.js, whose placement and
     view events it follows, and after preview-still.js for the same reason.
     Guarded like it: a build missing the file, or a camera without the
     door, leaves the page as it was. -->
<!-- The embeddable player (the settings pages' picture), which the peer
     control mounts inside its overlay to play the OTHER camera. After the
     transport modules it hangs together -- preview.js, preview-swap.js,
     preview-transport.js, preview-chain.js -- and before preview-peer.js,
     which checks for it and falls back to snapshots without it. -->
<script src="/a/mj-preview.js"></script>
<script src="/a/preview-peer.js"></script>
<!-- Which of two lenses films. After preview-page.js, which says what camera is
     on screen and announces a change of it. -->
<script src="/a/preview-lens.js"></script>
<script src="/a/preview-hero.js"></script>
<script src="/a/preview-bar-sheet.js"></script>
<!-- Is the camera seeing anything? Nothing the player can answer — a camera on
     the wrong sensor driver plays perfectly and plays black — so this reads the
     exposure gauges off the heartbeat and the picture off the decoded frame,
     and hands the viewer to the Dashboard when neither has anything in it.
     mj-luma.js is the histogram it measures the frame with, the same one the
     Picture panel uses; video-check.js is the verdict. Both before it,
     and both guarded, so a build missing either leaves the page as it was. -->
<script src="/a/mj-luma.js"></script>
<script src="/a/video-check.js"></script>
<script src="/a/preview-health.js"></script>

<%in p/footer.cgi %>
