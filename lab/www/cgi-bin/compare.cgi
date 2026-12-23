#!/usr/bin/haserl
<%in p/common.cgi %>

<%
# Two cameras' pictures of one scene, for whoever is tuning this one's: this
# camera beside another on the network, usually the same hardware on its stock
# firmware. It is of no use to somebody who owns a camera rather than works on
# one, so it lives outside www/ and no camera is shipped it, which is also why
# it names itself: p/pages.cgi knows only the pages that ship. lab/README.md
# has how to put it on a camera.
#
# full_bleed for the reason live.cgi has: the pictures are the page.
page_title="Compare"; hide_title=1; full_bleed=1
%>
<%in p/header.cgi %>

<link rel="stylesheet" href="/a/compare.css">
<div class="cmp">
	<form class="cmp-bar" id="cmp-form" autocomplete="off">
		<label class="cmp-field">Other camera
			<input class="form-control form-control-sm" id="cmp-host" inputmode="decimal" placeholder="192.168.1.10" required></label>
		<label class="cmp-field">User
			<input class="form-control form-control-sm" id="cmp-user" value="admin" maxlength="32" required></label>
		<label class="cmp-field">Password
			<input class="form-control form-control-sm" id="cmp-pass" type="password" placeholder="blank on many"></label>
		<button class="btn btn-sm btn-primary" id="cmp-go">Connect</button>
		<div class="cmp-around">
			<button type="button" class="btn btn-sm btn-secondary" id="cmp-search">Search again</button>
			<div id="cmp-found" role="status"></div>
		</div>
	</form>
	<div class="cmp-bar" id="cmp-tools" hidden>
		<label class="cmp-field">This camera
			<select class="form-select form-select-sm" id="cmp-view"></select></label>
		<label class="cmp-field">Other camera
			<select class="form-select form-select-sm" id="cmp-lens"></select></label>
		<label class="cmp-field">Stream
			<select class="form-select form-select-sm" id="cmp-stream">
				<option value="0">Main</option><option value="1">Sub</option></select></label>
		<label class="cmp-field">Layout
			<select class="form-select form-select-sm" id="cmp-layout">
				<option value="side">Side by side</option><option value="split">Split</option></select></label>
		<button type="button" class="btn btn-sm btn-secondary" id="cmp-fit">Whole picture</button>
		<button type="button" class="btn btn-sm btn-secondary" id="cmp-chart" aria-pressed="false">Color chart</button>
		<button type="button" class="btn btn-sm btn-secondary" id="cmp-restore" hidden>Put the lens back</button>
		<button type="button" class="btn btn-sm btn-secondary" id="cmp-leave">Disconnect</button>
	</div>
	<p class="cmp-say" id="cmp-say" role="status">Connects to an XM camera on this network and shows its picture beside this one's.</p>

	<div class="cmp-stage" id="cmp-stage" hidden>
		<div class="cmp-pane" id="cmp-ours"><div class="cmp-pic"></div><div class="cmp-marks" hidden></div><div class="cmp-chip"></div></div>
		<div class="cmp-pane" id="cmp-theirs"><div class="cmp-pic"></div><div class="cmp-marks" hidden></div><div class="cmp-chip"></div></div>
		<div class="cmp-divider" id="cmp-divider" role="slider" tabindex="0" aria-label="Split" aria-valuemin="0" aria-valuemax="100" hidden></div>
	</div>

	<div class="cmp-report" id="cmp-report" hidden>
		<div class="cmp-bar">
			<button type="button" class="btn btn-sm btn-primary" id="cmp-measure">Measure</button>
			<button type="button" class="btn btn-sm btn-secondary" id="cmp-find">Find the chart again</button>
			<span id="cmp-hint" role="status"></span>
		</div>
		<div id="cmp-result"></div>
	</div>
</div>

<script src="/a/preview.js"></script>
<script src="/a/preview-signal.js"></script>
<script src="/a/preview-wasm.js"></script>
<script src="/a/mj-sources.js"></script>
<script src="/a/preview-transport.js"></script>
<script src="/a/preview-chain.js"></script>
<script src="/a/netip-hash.js"></script>
<script src="/a/raw-loader.js"></script>
<script src="/a/compare-color.js"></script>
<script src="/a/compare-chart.js"></script>
<script src="/a/compare.js"></script>

<%in p/footer.cgi %>
