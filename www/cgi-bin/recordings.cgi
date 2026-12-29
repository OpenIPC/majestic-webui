#!/usr/bin/haserl
<%in p/common.cgi %>

<%
# The name of this page is already on the nav bar, lit, and in the browser tab.
# A full-width band under both of them said it a third time and cost about a
# hundred pixels of every window -- and on this page those pixels are the
# difference between seeing the day and not: measured on a 1470x866 Mac window,
# the ribbon and the scrub band sat below the fold and "Whole day" was the last
# thing on screen. camera.cgi hid the band for the same reason and put its
# heading in the rail beside the picture (#239); this page has no rail, so the
# heading stays in the document and stops being drawn. Not deleted: a page with
# no heading at all is worse for anything reading the document rather than
# looking at it.
hide_title=1
%>
<%in p/header.cgi %>

<h2 class="mj-sr"><%= $page_title %></h2>

<!-- Two banners, and they are not interchangeable. #rec-health is about the
     card and stays put for as long as the card is in trouble; #rec-note is the
     transient one the player writes to and clears on every clip and day change,
     so a card warning parked in it would be wiped by the first seek. -->
<div id="rec-health" class="d-none"></div>
<div id="rec-note" class="d-none"></div>

<noscript>
	<% notice warn 'This page reads the archive off its storage in the browser, so it needs JavaScript.' %>
</noscript>

<!-- Hidden until recordings.js knows there is an archive to show. Almost all of
     this — a full-width player, a ribbon, a Clips card — means nothing until the
     card has been read, and two fetches later it may turn out there is nothing
     on it. Painted first and then withdrawn, it flashes a whole video player at
     someone for a fifth of a second and takes it away again. -->
<div id="rec-main" hidden>

	<div id="rec-daynav" class="d-flex flex-wrap align-items-center gap-2 mb-2"></div>

	<div class="row g-4">
		<div class="col-12 col-lg-8">
			<div class="card"><div class="card-body">

				<!-- The lock sits inside the stage, in place of the picture, and
				     not in #rec-note above: the note is wiped by the next seek and
				     by the card poll, and a question about a passphrase has to
				     outlive both. -->
				<div class="rec-stage">
					<video id="rec-video" class="rec-video" controls playsinline preload="metadata"></video>
					<div id="rec-lock" class="rec-lock" hidden></div>
				</div>

				<div class="d-flex flex-wrap align-items-center gap-2 mt-2">
					<span class="small text-secondary" id="rec-status"></span>
					<button class="btn btn-sm btn-outline-secondary ms-auto" id="rec-verify" type="button" hidden>Check integrity</button>
					<button class="btn btn-sm btn-outline-secondary" id="rec-dl" type="button">Save whole clip</button>
				</div>

				<div class="rec-lbl mt-2">Whole day</div>
				<div class="rec-strip" id="rec-strip"></div>
				<!-- The camera's own 24 hours. Relabelled by recordings.js when the
				     viewer asks to read the day on their clock instead; left exactly
				     as written here when the two zones agree, which is most cameras. -->
				<div class="rec-hours" id="rec-hours">
					<span>00</span><span>02</span><span>04</span><span>06</span><span>08</span><span>10</span>
					<span>12</span><span>14</span><span>16</span><span>18</span><span>20</span><span>22</span><span>24</span>
				</div>

				<div class="d-flex justify-content-between align-items-center mt-2">
					<span class="rec-lbl" id="rec-view-label"></span>
					<span class="x-small text-secondary">drag to scrub · shift-drag to select · scroll to zoom</span>
				</div>
				<div class="rec-band" id="rec-band"></div>

				<!-- The camera's own record of when it saw movement, which it now
				     keeps and serves: /api/v1/analytics/day. This lane was reserved
				     and empty for a long time because nothing wrote that.

				     PRESENCE ONLY, and that is the design rather than a limitation.
				     The camera reports WHEN it saw movement and never where in
				     frame: the rectangles live inside the clip as a metadata track,
				     sealed with the media when the recording is encrypted, and a
				     lane in the clear showing where somebody moved would hand back
				     exactly what that encryption withholds.

				     Three things are drawn: blips for movement, hatching for
				     stretches nobody was watching, and — when the camera gave no
				     answer at all — hatching over the whole lane. The last two
				     matter as much as the first: "nothing moved" and "nobody was
				     looking" are indistinguishable on a plain empty lane and mean
				     opposite things. recordings.js sets the caption. -->
				<div class="rec-motion" id="rec-motion"></div>
				<div class="rec-ticks" id="rec-ticks"></div>
				<div class="x-small text-secondary mt-1" id="rec-motion-note">Motion</div>

				<div id="rec-export" class="d-none"></div>

			</div></div>
		</div>

		<div class="col-12 col-lg-4">
			<div class="card h-100"><div class="card-body">
				<%# "newest first" is exactly what the head's note is for, so the
				    hand-rolled flex row that held the two apart is gone %>
				<% card_head "Clips" "newest first" %>
				<div id="rec-clips" class="mt-3"><div class="text-secondary small">loading…</div></div>
			</div></div>
		</div>
	</div>

	<!-- Collapsed by default: most cameras record in the clear and this is a
	     card about keys they do not have. The recordings page opens it the
	     first time a clip turns out to be sealed. -->
	<div class="card mt-4" id="rec-keys"><div class="card-body">
		<div class="d-flex flex-wrap align-items-center gap-2">
			<% card_head "Encryption keys" "for recordings this camera sealed" %>
			<span class="ms-auto" id="rec-keys-chip"></span>
			<button class="btn btn-sm btn-outline-secondary" type="button"
				data-bs-toggle="collapse" data-bs-target="#rec-keys-wrap">Show</button>
		</div>
		<div class="collapse" id="rec-keys-wrap">
			<div class="mt-3" id="rec-keys-body"></div>
			<div class="d-none" id="rec-keys-say"></div>
		</div>
	</div></div>

	<div class="card mt-4" id="rec-storage-card" hidden><div class="card-body">
		<div id="rec-storage"></div>
	</div></div>

</div>

<script src="/a/timeline.js"></script>
<script src="/a/mp4index.js"></script>
<script src="/a/mp4meta.js"></script>
<script src="/a/mjcrypto.js"></script>
<script src="/a/mp4crypt.js"></script>
<script src="/a/reckeys.js"></script>
<script src="/a/sdcard-health.js" defer></script>
<script src="/a/recordings.js" defer></script>

<%in p/footer.cgi %>
