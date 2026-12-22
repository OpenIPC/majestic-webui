# Day / Night — the IR-cut filter

The four `ircut-*.js` modules and the pad endpoint they drive.

## `ircut-check.js`, `ircut-map.js`, `ircut-scan.js`, `ircut-pads.js`

A misconfigured IR-cut filter is invisible everywhere else: the camera streams,
records, answers ONVIF and reports healthy counters while sending a magenta
picture, and the commonest fault is a *missing* value — with no
`nightMode.irCutPin1` majestic never drives the filter at all. So the four
modules are a ladder of evidence. `ircut-check.js` is the verdict module and the
only one with opinions: `diagnose()` reads config and the metrics the heartbeat
already polls (free, passive, catches the missing pin outright), `stats()`
computes the colour statistics that recognise an open filter, and `probe()`
drives the filter and watches the picture change — the only one that can tell
"wired backwards" from "not wired". `ircut-map.js` draws the pads,
`ircut-scan.js` finds the wiring by driving it, and `ircut-pads.js` is what the
sweep knows about the part before it drives anything.

Each file argues its own case at length, including why there is no brightness
gate, why two agreeing frames buy a third trial, and why a stuck filter is
usually a configuration rather than a wire. What reaches beyond those files:

- **The scan proposes; the test adjudicates.** Nothing is written to majestic
  behind anyone's back — a proposal is staged into the hidden fields and the
  ordinary save bar appears — and a pad assignment is only ever *claimed* correct
  by `probe()`, which measures.
- **The sweep's UI is `pin-hunt.js`, mounted twice.** The Pins page offers both
  hunts; Day / Night passes `only: 'filter'` and gets that half alone, opened by
  the panel's own button rather than by a resting card. The two differ in the
  door and in where a find lands — nowhere else, and the pure half stays in
  `ircut-scan.js`. The split is by *detector*, not by page: the general hunt
  holds one pin and diffs the camera's device inventory, so it can find
  anything and belongs with the chip; this one pulses **pairs** and reads the
  **picture**, so an IR-cut filter is the only thing it can ever find, and it
  belongs beside the wiring fields its answer goes into. Running it from the
  other page cost three presses, a page change, and two presses that visibly
  did nothing because the door and then `Start` were below the fold (#552).
  A find made on Day / Night is staged through the host's `pins.use`; only one
  made on the Pins page has to cross in `sessionStorage`, and it must stay
  session-scoped — a proposal that outlived the tab would raise a save bar next
  week holding pins from a board no longer on the desk. The hunt keeps its own
  copy of the pad list, so a host that changes the list must hand it the fresh
  answer through the mount's `reinfo`, or the sweep goes on skipping a pad the
  owner has just allowed. `hold` keeps Start from running in the gap before that
  answer arrives.
- **The test refuses to run while the pin map has unsaved wiring**, and the check
  hangs off `updateDirty()` — the funnel every settings edit goes through — not
  off the map's own `onChange`, because the pin fields stay editable directly on
  a camera whose pad list could not be read. A test run against staged wiring
  pulses the *old* pair and then stamps its verdict with the *new* assignment:
  measured, the page said "wired correctly" about wiring that had never been on
  the camera.
- **The picture is never a verdict on its own, and a frame that looks fine
  produces no finding at all** — a filter stuck *closed* is invisible until
  nightfall, so silence here must never read as a clean bill of health.
- **`ircut-pads.js` is generated** from the wiki's GPIO table by
  `tools/harvest-gpio-table.js`; re-run it after that table changes. It demotes
  pads the table names as something else (reset lines, USB enables, illuminators)
  rather than excluding them, because those rows are per *board* and a pad that
  is a coil on any board with the part is never demoted.
- **A filter the motor chip moves is a driven filter.** On a camera whose
  IR-cut coil sits behind a pan/tilt or lens chip (the Reolink E340), no pin is
  configured and none should be: the camera hands the switch to the motor
  driver, which says so with ` ircut=night` on `GET /ptz`'s capability line.
  `diagnose()` treats that as an opening pin for every rule that asks whether
  the filter is driven, so the "cannot move" finding stays away and the picture
  checks still speak; the rules about what the pads do (one coil, the inverted
  level, a parked pad) still ask the pins. `day`/`night` among the verbs are
  not the token, because a Pelco lens carries them as aux commands to its MCU.
  The line is three answers (`motorLine()`): what the camera said, `''` for a
  camera with no motor driver, and `null` for one that could not be asked,
  which holds the "cannot move" finding back rather than raising it. The
  filter test pulses pads, so it is not offered on such a filter, and says why
  (OpenIPC/majestic#405).
- **Pads carry plain running integers** — the same number that goes into
  `nightMode.irCutPin1` and the same the wiki lists. The kernel's `bank_pin`
  spelling appears nowhere.

## Driving pads

**`gpio.cgi` is a tombstone (410).** The pads moved into majestic, which already
drove them: `GET /api/v1/gpio` enumerates, `POST` with `?pair=` or `?park=` moves
one. The file stays because deleting it would not remove it — `sbin/updatewebui`
prunes the overlay copy of a file a release stops shipping, uncovering the
firmware's own older copy underneath, and that copy reads config out of a file
that omits every defaulted key, coordinates with nothing, and actuates on a GET.
What the daemon's endpoint guarantees, and anything touching pads must preserve:

- **Pad count is never assumed.** `/sys/class/gpio/gpiochip*` carries base and
  ngpio for every bank the kernel registered — 9 banks on most HiSilicon V2/V3,
  10 on EV300/DV200, 17 on a 3516AV100, pads numbered from 224 on Novatek.
  Anything hardcoding 80 is wrong on most cameras in the field.
- **The guards refuse what they cannot see.** Ownership comes from
  `/sys/kernel/debug/gpio`, which separates two claims that are not the same: a
  line a **driver** holds is hardware somebody wired on purpose and is refused
  outright, while `sysfs` is only an export — and on OpenIPC that export is
  majestic's own, keeping IR-cut pads driven because on a brake-held filter that
  is what holds the day position. A debugfs that cannot be read, more held lines
  than fit, or a boot environment that will not parse are **not** an absence of
  owners; they reach the page as `ownersUnknown`/`ptzUnknown`, which disables the
  sweep rather than printing "free" for a pad nobody checked.
- `?pair=a,b` raises a against b then **brakes both**. The brake is not tidiness:
  most IR-cut filters are an H-bridge across two pads, no single-pad pulse
  actuates one, and on a brake-held board the brake is what *holds* the position
  the actuation reached. `?park=a,b&mode=float` is the explicit release.
- **Some filters are on one pad with a spring** (majestic#468, an AK3918EV200:
  pad 42 held high swings it out and keeps it there, let go it springs back). A
  pulse across any pair is two clicks that leave it where it was, so the pairs
  find nothing. Once they are exhausted, `ircut-scan.js` holds each pad instead,
  with the camera's `?hold=N&level=high&ms=2000` (majestic bounds a hold to two
  seconds for exactly the case of a pad that is a coil), and reads the picture
  *while* it is held — the request answers only when it lets go. A hit has to
  move the picture while held, come back when let go, and do both again on a
  second hold: a brake-held bridge springs open on the release and stays open,
  and a latching filter stays where it went, so neither is taken for one pad. A
  find is `irCutPin1` alone, with `irCutPin2` cleared (majestic's single-pad
  mode) and `irCutSingleInvert` set when holding the pad *closed* the filter.
- **A coil burns if current is left in it.** The pulse ceiling (40–400 ms) is a
  hardware limit, not a tuning knob, and is clamped whatever the request asks.
  Pads are braked on every exit including the client hanging up mid-pulse, an
  abandoned actuation still serves out its cooldown, and there is one actuation
  at a time camera-wide — the daemon's own day/night transition stands aside
  while a scan holds the pads, *before* it updates the gauge `/metrics` reports,
  so a move that did not happen cannot leave the camera claiming otherwise.
- **The journal is the one write whose failure stops the actuation**, because it
  is what keeps a pair that took the camera down from being offered again. Synced
  before any pad is touched, written to a temp file and renamed rather than
  truncated in place; a pair whose journal says it began before this boot and
  never finished is refused outright.

## The sun: `sun-place.js`, `sun-panel.js`, `tz-places.js`

`nightMode.switchBy` lets automatic day/night ask something other than the
picture: the sun's height, two set times, or the picture with no day allowed in
the dark hours. `nightMode.whiteLight` lets the white lamp follow the sun too.
The panel under *Switch day and night by* is where the sun's two settings are
made, and what reaches beyond its own header is this:

- **Chosen by what the schema says, never by name.** The two angles carry
  `x-twilight` (`night`, `day`). The strip's range is their minimum and maximum,
  and its named lines are their `x-special` values. The place is the pair
  carrying `x-geo` (`latitude`, `longitude`). The module is handed those fields
  and knows no key.
- **An angle, chosen on a strip.** The angle rows are drawn hidden and driven
  by `setValue`, the pin map's pattern. They are hidden only where the section
  has a night line for the strip to edit; anywhere else they are ordinary rows.
  The place fields are drawn hidden too, though they belong to another section:
  the save batch is built by dotted path, and nothing on the page compares a
  field's section with the one on screen. One Save carries both sections.
- **The page computes no time.** Every time on the strip comes from the camera,
  `GET /api/v1/sun[?lat=&lon=]`, in the camera's own time zone, which need not
  be the browser's. A place typed but not saved is asked about too, so the times
  follow the typing. The endpoint is owner-only, since it answers where the
  camera stands.
- **A night the sun does not reach is said, never left blank.** The case is a
  camera told "night at nautical dusk" in Moscow in June: it looks set up and
  never goes to night. The panel names it in words and draws the unreached lines
  struck through. The sentence is pure (`tonight()`), and
  `tests/sun-panel.test.js` holds it to the cases, because it reads just as
  confidently when it picks the wrong line.
- **No place, no sun choices.** The camera marks the choices that need a place
  with `x-enum-requires`, and the page holds those back generically, for any
  select (`paintEnumHolds()`), with the reason under the row. A choice the field
  holds now, or was saved with, is never held back. The strip itself shows
  while the angles' own `visibleWhen` holds; it is an `any` of the switching
  and the white lamp, since either can ask the sun.
- **A reply is believed only as far as it goes.** A reply with no `place` or
  `clock` flag, or without the times or the lowest sun a sentence needs, is
  said nothing about. A new place empties the strip until the camera has
  answered for it. Text that does not read as a place stages nothing and puts
  back what is saved. Clearing the box stages 0, 0, which is the camera's own
  "not said".
- **Where the camera is comes from the owner.** Over plain HTTP the browser will
  not give the page a location. So it is typed, or pasted from a map link that
  `sun-place.js` reads by each host's own convention: Yandex writes longitude
  first, and a Google place link carries both the pin and the view. Every
  misreading of a link is silent, which is why `tests/sun-place.test.js` exists.
  The camera's time zone offers its city as a first guess. The table is
  generated from tzdata by `tools/harvest-tz-places.js`, fetched only when the
  guess is offered, and the guess is staged like any edit, never saved by
  itself.
- **The live line.** The monitor line under Automatic day/night reads sources 5
  (the sun) and 6 (set times) from `night_mode_source`. It says why the picture
  is deciding when the sun or the clock handed back (`night_sun_state`), and
  when the dark hours are refusing a day (`night_window_closed`,
  `night_days_refused_total`). A gauge the camera did not publish adds nothing.

## A photocell on the ADC

With the light read from the ADC, the two thresholds are a photocell's levels,
and everything the page says about them comes from one place, `lightAdc()` in
`ircut-check.js` (#815):

- **Named by direction, never by key.** The keys were named for sensor gain,
  where high is dark. A photocell that reads high in daylight goes to night
  under the "day" one, so the rows, the findings and the chart's marks all take
  their words from which way the reading runs.
- **It decides only as the camera would have it.** A sensor pin on the map
  outranks it, GPIO 0 included, and a pair with the lower level not under the
  upper one decides nothing. Only while it decides does the page put away what
  the exposure mode alone reads: what day and night go by, and its set times.
  They keep their values and come back when it stops. The two delays and the
  time between checks stay, with the schema's own notes on them.
- **The sun is not only the switching's.** A white lamp can follow it whatever
  decides day and night, so the strip stays for a lamp that does, and the place
  stays always: the lamp's choice is held back until it is said.
- **The unit is the camera's to give.** Parts differ, millivolts or raw counts,
  and the schema says which only in the text of the ADC channel. A camera that
  does not say gets "the ADC's own units".
