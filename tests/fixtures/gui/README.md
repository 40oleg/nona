# Retained GUI fixtures

These fixtures belong to Nona and exercise #664. The two-screen interactive
application is [`site/samples/gui.linux.mjs`](../../../site/samples/gui.linux.mjs).
Stage 4's `desktop.py` owns the isolated display, D-Bus and application process
groups. `weston-input.c` injects native seat input on a disposable Weston 13
compositor and changes its live output scale; it must never be installed on a
person's desktop. `desktop-layout.json` independently specifies the sample's
initial logical bounds and device conversions at scales 1/2. The driver uses
the mapped surface's measured scale for those conversions. `desktop_receipts.py`
rejects incomplete observations; `test_desktop_receipts.py` tests those rejection
paths without a display. `build-desktop.mjs` explicitly selects compiler GC
instrumentation. `no-display.mjs` checks failure without a display and `console.js`
is the identical-source dependency/headless control for both compiler revisions.
See [installation, commands and pending receipt status](../../../docs/gui.md).

Desktop geometry has three distinct sources. `layout.json` records retained
intent and its device conversion. `control-native.json` records actual GTK
`compute_bounds` queries of **both** interactive controls and each actual
`GtkViewport`, separately relative to the real `GtkWindow`. A separate native
`compute_point({0,0})` query records the control's CSS content origin.
`control-atspi.json` preserves fresh raw WINDOW GetExtents plus role, name,
owned PID, object reference and live ancestry. `input.json` additionally retains
raw AT-SPI receipts for each pointer target. Those input rectangles are never
rewritten as border bounds. `control-allocations.json` contains exact independent
fixture comparisons for both native borders and viewports, including measured
scale conversion. Native receipts and raw AT-SPI observations are saved before
asserting their agreement.

`allocation-tree.json` preserves the complete 33-node desktop tree from failed
job 141393030411 (source `3c8e6bbc60049cd55ba4f32fb5c03e5afd5c8aaa`),
including its actual interactive nodes and their shifted raw origins. The
original `work/desktop-d396432c` failures, screenshot and empty input receipt
remain untouched. The allocation tests label their hypothetical native query
returns explicitly; the original job did not collect native border queries.
They reject moved/shrunk widgets inside correct viewports, either wrong viewport,
missing controls and stale/foreign input identity. The full snapshot regression
replays every node in deterministic order; it does not prune the tree or extend
the 8-second snapshot/800 ms RPC deadlines. These tests and the managed/native
instruction data-flow checks do not establish hosted GTK execution. The full
X11/Wayland × scales 1/2 × GC off/on workload, pointer, IME, chooser and lifecycle
assertions remain required. Builds/native runs stay hosted; local checks are
small, targeted and serial.

With `build-desktop.mjs ... --allocation-negatives` and
`desktop.py launch ... --allocation-negatives`, the hosted matrix first completes
the full ordinary production workload. It then requires four deliberately faulty
native binaries from the same application source to reject the original fixture:
`input-move`, `input-shrink`, `run-move`, `run-shrink`. Test-only native commit
wrappers mutate the actual GTK child, never its scrolled wrapper/viewport.
They expose no product mutation API. Each negative keeps separate image hashes,
raw receipts and `REJECTED.json`; it can neither generate production `PASS.json`
nor compensate for a production failure. A wrong/missing fault or a moved/shrunk
viewport fails. All existing per-driver/watchdog deadlines remain unchanged.
Each negative starts a fresh display/compositor at the requested scale after
production cleanup, so the live-scale row cannot contaminate later scale-1
negative controls. The display-free launcher regression also rejects starting
negatives after a production failure.

Stage 3's `controls.mjs` and `drive-controls.py` exercise native controls,
AT-SPI roles/names, Unicode text, folder selection/cancellation and close/reopen
with background timers, Promises and child stdout. X11 additionally injects
pointer and keyboard input through XTest/xdotool, including GTK simple-IM
composition commit/cancellation across redraws. The chooser checks cover modal
background progress and parent disposal before late completion. The driver
retains raw output, accessibility snapshots and an injected-input trace per
backend/scale/GC mode under
`work/gui-evidence/controls-*`. These are configured tests, not a claim that
this Windows checkout has run a Linux desktop or a real IME session.

Both drivers use explicit AT-SPI character counts/ranges and retain independent
nonempty text observations, including actual values on mismatches. Discovery
JSONL traces survive first-lookup timeouts and distinguish PID, tree and role
filter failures. A bounded failure-only bus probe runs before owned-process
cleanup to separate an absent connection from unserved root/cache objects.
Controls stdout timestamps initialization, native events/mapping and real redraw
duration. These diagnostics supplement the unchanged input/chooser/disposal
acceptance; the GC-on registration cause remains pending hosted evidence.

The controls acceptance test compiles the real production fixture in both GC
modes. Only explicit `NONA_GUI_SERVICE_DIAGNOSTIC=1` requests an additional
**diagnostic-only** native recorder through `tests/helpers/gui-service-trace.ts`.
The bridge workflow exposes this as the manual `service_diagnostic` input;
ordinary PR runs always use production acceptance without the replay.
The replay writes a separate `controls-*-service-diagnostic` evidence directory,
uses the driver flag `--service-diagnostic`, and retains its own source, image,
output and result identity. It has the same 180-second driver watchdog and
8/60/80-second lookup/ready/application bounds. Its success cannot change the
production result or assertions. Normal compiler/CLI builds do not contain
the recorder. Only the diagnostic driver preallocates `controls.service.bin` (8 MiB plus a 64-byte
header), and decodes it to `controls.service.json` after its normal process-group
cleanup, on success and failure. `controls.service-schema.json` maps numeric
phase IDs. MAP_SHARED stores survive killing the app; no application exit hook
or managed flush is required. The first 262,144 complete records are retained;
`dropped` counts overflow, and unmatched entries remain visibly incomplete.
The display-free `test_desktop_service_trace.py` executes the actual driver's success
and timeout/forced-kill teardown with substituted processes, and checks the
decoded interrupted poll. Native recorder execution still needs hosted Linux.
The cross-link regression checks every stack-map table's original code-base
relocation in both GC modes while calls, direct entries and stored callable
identities use recorder wrappers. Safepoint offsets still belong to the original
function bodies.

Both desktop drivers share `desktop_accessibility.write_snapshot` for complete
passive evidence. It pipelines at most 32 real GIO requests on the existing
connection, with five live reads per node and snapshot-local parent metadata.
Every child edge, Parent, role, state and extent remains required; start/end
root identity and PID validation remain independent. Output keeps depth-first
child order regardless of reply order. The eight-second total and 800 ms RPC
limits remain, with depth 24 and at most 4096 nodes. Missing/late replies or
stale/foreign/defunct objects fail with incomplete receipts and cancellation.
Production cleanup consumes outstanding cancellation results on the default
GLib context within a separate 100 ms / 256-iteration teardown bound, including
after budget exhaustion. It admits no new requests or acceptance results and
freezes query evidence before dispatching cleanup. Missing callbacks cannot
hang teardown; exceptionally late callbacks cannot change saved evidence.
No passive data authorizes actions or physical input. `snapshot-tree.json`
preserves the full 29-node ordinary-GC production tree from `d396432c` for
deterministic Windows/display-free tests;
its simulated latency results do not establish hosted GTK success. Both GC
modes and the eight desktop configurations still need real hosted proof.

The production follow-up `46288541525`, job `141426627526`, at `b4bdfc24`
failed earlier: forced GC exhausted the **first** Service name lookup before
any complete snapshot or input. `work/bridge-b4bdfc24` retains that failure and
the completed ordinary controls driver. Readiness preceded the lookup; the
owned tree appeared 911 ms into its existing eight-second wait. Discovery then
spent 7089 ms on serial requests, reaching 19 nodes/18 edges with 15 GetChildren
calls and six cache attempts (missing, then 3/5/10/14/17 rows). Ordinary discovery
found the entry in 401 ms at 21 nodes/20 edges with two cache attempts. The
earlier stressed snapshot failure is therefore a different failure point.

General wire discovery now shares the snapshot pipeline's bounded GIO result
ownership and cancellation lifecycle. It looks ahead at most eight metadata
jobs and eight parent lists, consumes candidates in deterministic tree order,
and refreshes partial caches concurrently. Modal filesystem containers stay
deferred, indexed fallback stays lazy, and the original libatspi path remains.
Independent current name/numeric role/state/PID validation reads overlap;
dependent Parent links and final current root attachment remain mandatory.
Retained modal controls also recheck the exact scope identity and MODAL state
before input. Discovery reserves capacity for validation so combined outstanding
requests stay at most 32. Early success cancels speculative work without waiting
for unrelated replies; cancellation cannot extend the acceptance deadline.
Shared admission spans observations and connections, including synchronous wire
calls. Undelivered callbacks retain capacity after bounded teardown until their
results are consumed by `call_finish()`; exhaustion fails closed. Cancellation
exceptions still attempt bounded draining and remain failures. Tests assert
production cleanup before dispatching callbacks themselves, and repeat lookups
with cancellation callbacks undelivered before checking late capacity recovery.

[`discovery-tree.json`](discovery-tree.json) copies the complete ordinary tree,
both initial lookup observations and stressed ready/wait timestamps, with SHA256
provenance for the production JSONL files. The single-threaded clock regression
uses the observed service intervals and cache sizes, with explicitly simulated
60 ms service opportunities. Cache rows grow in captured discovery order; the
first 17 cannot reveal the target. It reaches and freshly validates node 21 in
6229 ms (7140 ms including registration) and repeats in 6120 ms, peaking at nine
outstanding requests. Running that same regression against the original helper
fails on an absent result at the unchanged deadline. These model results do not
establish hosted GTK success. Additional regressions retain the wide-tree cases
and cover reordered, stale, foreign, malformed, hung and late replies, failed
cleanup, cancelled early stops, live focus and modal identity changes. Complete
snapshots still require every live result and retain their original bounds.

Records contain CLOCK_MONOTONIC nanoseconds, phase ID and two numeric scalars:
native GUI operation/requested idle milliseconds, GLib iteration result or
requested sleep microseconds. Managed GUI service/poll/run, child poll/run, timer
poll/dispatch and fixture background entry/exit delimit the allocation/callback
work between native polls. There is no observer callback, per-event managed
allocation/formatting, input/environment capture, extra thread or GTK thread
transfer. Each record costs a clock syscall and bounded native stores. The
sleep wrapper additionally checks default-context readiness immediately before
sleep, on the owning thread, without dispatching it. `sleeps.pending_before`
detects sleeping over already-ready GLib work; false does not exclude work
arriving during the sleep. Instrumentation overhead has not been measured.

The decoded `queries` correlate every existing driver request interval with
outside-poll gaps, native iteration time/dispatched count, sleep time, poll
count and zero-budget poll count. Raw phase events allow attributing gaps to
managed child/timer/background work. A long unfinished iteration differs from
an idle pump (completed iterations returning false). Timely nonempty dispatch
during a timeout narrows the investigation to GTK/GDBus handling; it does not
identify an individual GLib source or prove that a reply was sent. This is
diagnosis, with no acceptance claim. Operation-12 service-only opportunities
are included in gap/request correlation alongside operation-3 polls.
`unfinished_iteration_ms`/`unfinished_sleep_ms` are censored observation
intervals through the driver's last live cleanup observation, not completed
service durations. Overflow limits all correlation to the last retained event;
`capture_status: empty` means no native service evidence was captured.

- `layout.json`: independently specified logical bounds at 200×120 and 240×160.
- `pixels.json`: analytically specified interior ARGB pixels for clipping,
  drawing and the image, replayed by real Cairo at device scales 1 and 2.
  Text checks use an ink-area bound instead of requiring identical rasterizer
  antialiasing across graphics-library releases.
- `pixels.png`: Nona's 2×2 red/green/blue/white RGBA image, reproducible with
  `node tests/fixtures/gui/make-pixels.mjs`.
- `Abel-Regular.ttf`: Abel from the [Google Fonts repository](https://github.com/google/fonts/tree/3b99d83d2625944fc0b8bd328d793fa819b92381/ofl/abel),
  pinned to commit `3b99d83d2625944fc0b8bd328d793fa819b92381`.
  SHA-256: `8809dcad25318225052f88333e208c5aad4adcb7b2c934c135735ec19aa410b4`.
  Distributed under the adjacent [SIL Open Font License](OFL.txt).
- `retained.mjs`: bounded rendering, update, resize, scrolling, removal and
  close/reopen fixture. Copy the font and PNG beside the built executable.

`tests/gui-elements.test.ts` runs wrapper and executable native doubles on
Windows/Linux x64 in both compiler GC modes. With `NONA_GTK_GUI_TESTS=1` on
Linux x64 and a display, it additionally compares real Cairo replay with
`pixels.json`, checks local font/image loading and failed-load rollback, and
captures before/after removal and reopening. Capture helpers exist only in
test composition. The checked-in expected values are never regenerated by
the production layout or rendering implementation.
