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
