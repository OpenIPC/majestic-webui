<%
# What the three notification pages share about object detection and counting:
# the rows that offer them, and what the page's status line is told was saved.
#
# Drawn only on a camera that has counting, which is the same set that has
# object detection, and where the image carries the script that sends them.

event_offered() {
	[ "$counting_support" = 1 ] && [ -x "$event_hook_worker" ]
}

event_hour() {
	case "$1" in
	[0-9] | 1[0-9] | 2[0-3]) echo "$1" ;;
	*) echo 20 ;;
	esac
}

# The fields a/notify.js compares with the form to say a change is not saved.
event_saved() {
	for _k in people vehicles lines report; do
		eval "_v=\$${1}_${_k}"
		[ "$_v" = true ] || _v=false
		printf '"%s":%s,' "$_k" "$_v"
	done
	eval "_v=\$${1}_report_hour"
	printf '"reportHour":%s' "$(event_hour "$_v")"
}

# event_row <sender> <key> <title> <text> [hidden] [markup under the text]
event_row() {
	eval "_v=\$${1}_${2}"
	_c=''
	[ "$_v" = true ] && _c=' checked'
	_x=''
	[ -n "$5" ] && [ -z "$_c" ] && _x=' hidden'
	cat <<-ROW
		<div class="mj-trig" id="mj-trig-$2"$_x>
			<span class="mj-trig-t">
				<b>$3</b>
				<span>$4</span>$6
				<span class="mj-trig-why" id="mj-trig-$2-why" hidden></span>
			</span>
			<span class="form-check form-switch">
				<input type="hidden" name="$1_$2" value="false">
				<input type="checkbox" class="form-check-input" id="$1_$2" name="$1_$2" value="true"$_c aria-label="$3">
			</span>
		</div>
	ROW
}

event_rows() {
	# Not offered can be a camera that has not answered yet, just after a
	# restart. What was chosen goes round with the form, or saving anything else
	# on the page would switch it off.
	if ! event_offered; then
		for _k in people vehicles lines report; do
			eval "_v=\$${1}_${_k}"
			[ "$_v" = true ] || _v=false
			echo "<input type=\"hidden\" name=\"$1_$_k\" value=\"$_v\">"
		done
		eval "_h=\$${1}_report_hour"
		echo "<input type=\"hidden\" name=\"$1_report_hour\" value=\"$(event_hour "$_h")\">"
		return 0
	fi
	eval "_h=\$${1}_report_hour"
	_h=$(event_hour "$_h")
	_opts=''
	_i=0
	while [ "$_i" -lt 24 ]; do
		_s=''
		[ "$_i" = "$_h" ] && _s=' selected'
		_z=$_i
		[ "$_i" -lt 10 ] && _z=0$_i
		_opts="$_opts<option value=\"$_i\"$_s>$_z:00</option>"
		_i=$((_i + 1))
	done
	if [ "$1" = max ]; then
		_at='Во сколько'
		event_row "$1" people "Когда в кадре человек" "Когда человек появился и идёт. С движением не связано; если включено и то и другое, о человеке может прийти два сообщения."
		event_row "$1" vehicles "Когда в кадре машина" "Когда машина приехала или уезжает, но не пока она стоит." hidden
		event_row "$1" lines "Когда кто-то пересекает линию" "С названием линии и направлением. Линии рисуются в настройках подсчёта."
		_t="Отчёт о подсчёте раз в сутки"
		_d="Сколько прошло через каждую линию и зону за последние 24 часа. Без карты памяти перезапуск камеры стирает подсчёт."
	else
		_at='At what time'
		event_row "$1" people "When a person is seen" "Once someone has come into view and is moving. Movement has nothing to do with it; with both switched on, a person can bring two messages."
		event_row "$1" vehicles "When a vehicle is seen" "When one arrives or drives off, and not while it is parked." hidden
		event_row "$1" lines "When someone crosses a line" "With the line's name and which way they went. Lines are drawn in the counting settings."
		_t="A daily count"
		_d="How many crossed each line and entered each zone in the last 24 hours. With no memory card, restarting the camera loses the count."
	fi
	event_row "$1" report "$_t" "$_d" "" "<select class=\"form-select form-select-sm\" id=\"$1_report_hour\" name=\"$1_report_hour\" aria-label=\"$_at\">$_opts</select>"
}
%>
