# Fixed-height retained log repair (#664)

## Measured native failure after the checkpoint change

Raw `eacef931` evidence remains in `work/eace-log-render`. In
[job 141744771330](https://github.com/40oleg/nona/actions/runs/46388318802/job/141744771330),
the real AT-SPI snapshot **passed**: 177 requests in 2,810 ms. The instrumented
capture contains 2,446 events, zero drops. Ready was observed after 42.412 s.
X11 client translation verified the physical click at client-local `[752,418]`.
The following eight-second activation observation failed despite 160 GTK polls.
Its entire window was inside a synchronous stdout callback: full render began
at monotonic 301756.548 ms, 3.873 s before observation start (305630 ms), and had
not returned by capture end (313657 ms). `scene()` occupied 301772.976 through
308061.293 ms (6.288 s); `scenePacket()` began at 308748.078 ms and remained
unfinished. Native polling could service AT-SPI but could not dispatch queued JS
until that callback returned. Further service checkpoints alone cannot fix this.

The separate uninstrumented scale-2 job `141744771549` had a ready private Xvfb
and Openbox but missed its 60-second application-ready deadline. Its canonical
events file is empty, with no snapshot. It is a startup failure, not the
diagnostic row's passed-snapshot/failed-activation result. Neither row is native
acceptance of the repair below.

## Current paint-only repair and deterministic comparison

The sample's text height is explicitly 780, with fixed line height 26. Its line
count and UTF-8 storage can change without affecting layout. Full serialization
now retains immutable text packet spans instead of a second command tree. A
text-only update replaces that element's command/string spans, copies unrelated
bytes, relocates pointers and commits the new metadata only after native success.
The same separate per-line Pango commands retain draw order, exact pen positions,
requested line heights, font identity and surrounding clips/scroll transforms.
One UTF-8 encoding replaces LF separators with NUL; empty/trailing lines still
have their own commands. The short single-label path still needs no line arrays.
No native renderer, sample/driver pacing, deadlines or acceptance assertions change.

The replay includes GTK's initial scale-2 notification before stdout. That first
notification establishes the open session's logical-scene baseline; later scale
changes invalidate it. Reopen establishes a fresh baseline.
Variable intrinsic heights with changed line counts, stale viewport/observed
scale, tree/property reentry and missing metadata use normal full recomputation.
Packet candidates and metadata remain independent; failed native service,
recording, command-capacity or memory checks leave the committed transaction
intact. Limits remain 16,384 commands and 8 MiB. Recording-only transactions keep
all GTK controls, their order and pending ready/event ownership. Construction
retains elapsed native-service checkpoints; synchronous native recording remains
unpreemptible.

The existing `gui-render-service` replay still delivers the same 35 stdout chunks
and retains the last 28 lines. It now compares every decoded effective command
(all scalars and text/family/font strings, in order) with a fresh full render on
**every delivery**, alongside independent text, Y-position and bounds assertions.
Packet offsets/padding and the transaction flag are intentionally not compared;
the historical raw-byte digest below does not describe the new storage layout.

| Same sample, 0.05 simulated ms/statement    |     `eacef931` | Paint repair |
| ------------------------------------------- | -------------: | -----------: |
| Executed statements, including checkpoints  |        190,263 |       32,525 |
| Full layouts / full control transactions    |        34 / 34 |        0 / 0 |
| Full / text-only recordings                 |         34 / 1 |       0 / 35 |
| UTF-8 encodes / encoded bytes               | 2,748 / 45,899 |  35 / 10,524 |
| Native services inside deliveries           |            894 |          155 |
| Largest renderer / whole-delivery work span |      246 / 322 |    210 / 210 |
| Initial setup statements / encodes          |     7,623 / 26 |   7,131 / 15 |

All 35 encodes are exactly the changed log strings; there are no unrelated
encodes. Full construction skips string setup for stringless commands and reuses
encodings of repeated values without sharing mutable text slots. Small companion
cases cover sibling spans, numeric/fill/intrinsic height, fractional geometry,
fonts, UTF-8/unpaired surrogates, blank/trailing lines, limits and rollback. The
existing ready-order and single-label tests remain in use.

Reproduce with `node --test --test-concurrency=1 tests/gui-render-service.test.ts`.
For fail-first comparison, extract the four managed `gui*.js` modules from
`eacef931` and set `NONA_GUI_RENDER_SOURCE` to that directory. The growing-log
test fails with 34 full layouts. Local receipts: `work/fixed-log-{eace-red,green}.txt`.
These counts measure managed work, not latency or native progress. The existing
hosted desktop startup **and physical activation/lifecycle checks**, both GC
modes and their independent diagnostic replay remain required with unchanged
workloads and deadlines. No new hosted native pass is claimed.

## Earlier service checkpoints (historical)

Original receipts remain unchanged in `work/desktop-native-render-8b5d`.
[Run 46363136211](https://github.com/40oleg/nona/actions/runs/46363136211),
head `8b5d630d` (receipt merge source `ee5788b4`), has two distinct failures:
canonical job `141662740722` and independent instrumented job `141662740585`
each completed five snapshot operations, then timed out on root `GetAll` at
801 ms, before input. The diagnostic captured 172 events with zero drops.
Relative to its failed request, last GUI service was +0.82 ms; child dispatch
+9 ms, stdout +180 ms, decoder +182/+271 ms, appendLog +374 ms,
textScenePacket +698/+704 ms (rejected), full render +705 ms and managed scene
+711 ms. Scene construction was still active at capture end, +828 ms. This
right-censored span does not measure its total duration. Earlier retention work
was reduced; the actual sample now reaches the full fallback in the same expired
window. The single-label optimization addresses a separate case.

On newer `faa2ae93`, uninstrumented X11 scale-2 forced-GC job `141693995111`
again reached the live snapshot and timed out on `GetChildren` at 801 ms.
Its separate diagnostic job `141693994957` stopped at Xvfb startup, with no
service trace; it supplies no application starvation measurement. The ordinary
X11 scale-2 full application passed. Independent forced-controls instrumented
job `141686138169`, artifact `15354274322`, retained 9,523 events with zero
drops: largest service gap 3,412 ms, next 827 ms, and repeated 320–337 ms gaps.
Both forced-controls workloads passed chooser three; the original deadline
stopped chooser-four lookup. Canonical real redraw median improved from 188 to
152 ms. These are prior hosted results, not results of this checkpoint change;
they establish neither a new cause nor a new native pass.

The correction retains full rendering and introduces only private renderer
checkpoints calling existing native opcode 12. The clock is captured at module
initialization so replacing public `performance.now` cannot reenter construction.
A dedicated 160-word packet
cannot overwrite scratch borrowed for event capture. Recursive extent evaluation,
command construction, control preparation, string encoding, scalar writing and
string copying offer service after 10 elapsed ms. Native buffer borrowing and
publication remain uninterrupted. No arbitrary callback, JS drain, event take,
public API, deferred work or nested application event loop is added. GTK keeps
the committed scene/controls until normal synchronous native commit.

The `eacef931` version of `tests/gui-render-service.test.ts` instruments executed statements in the real
sample, elements, recursive layout and packet bodies. Only native OS edges and
scheduling are substituted; real TextEncoder/decoder and all scene work run.
Each statement costs 0.05 simulated ms, including checkpoint overhead. The
existing scheduler service between deliveries is retained. There are 35 real
numbered-log deliveries, with exact last-28 retention, 34 full fallbacks and one
text-only recording. Independent expected text, every line's Y position and
unchanged measured bounds are required. This deliberately does not eliminate
the full-scene fallback.

| Same growing log                                         | `8b5d630d` source | With checkpoints |
| -------------------------------------------------------- | ----------------: | ---------------: |
| Counted statements, including checkpoints                |           150,560 |          190,263 |
| Service calls inside delivery construction               |                 0 |              894 |
| Largest renderer work span between service opportunities |             4,657 |              246 |
| Largest whole-delivery work span                         |             4,859 |              322 |
| UTF-8 encodes / bytes                                    |    2,748 / 45,899 |   2,748 / 45,899 |
| Full / text-only native recordings                       |            34 / 1 |           34 / 1 |

Concatenated candidate packet SHA-256 is identical for old and new sources:
`8be358a3f954704ec89f084a8a8901ba2b4ae4a305f88ec31bed1a15bcebab05`.
The scene ABI, all text/font paths, control records and scalar geometry agree
byte for byte. The regression requires at most 260 renderer statements and 400
whole-delivery statements without service in this model. At 0.025 ms/statement
it records 451 services and a 450-statement renderer span; at zero elapsed time
it records no services with the same packets. Native failure retains the exact
old properties, scene, packet, attached controls and bounds, including when the
new service operation itself fails. A taken input/action
batch survives service, and newly queued focus follows it through ordinary
poll/run, including after rollback and UTF-8 retry.

Historical reproduction uses the test file as committed in `eacef931`, with
`node --test --test-concurrency=1 tests/gui-render-service.test.ts`.
For its fail-first historical check, extract
the four `src/lib/modules/gui*.js` managed modules from `8b5d630d` into a local
directory and set `NONA_GUI_RENDER_SOURCE` to it. The same tests fail the service
bounds while retaining the packet digest. Local transcripts are
`work/desktop-render-service-{8b5d,green,managed,compile,trace-link}.txt`.
Targeted serial checks cover the existing retention/UTF-8/cap/EOF tests,
single-label counters, event bookkeeping, geometry and transactional elements;
desktop compiler and diagnostic cross-link checks cover both GC modes. No full
repository build, local target executable or GTK run is part of this verification.

These statement counts are deterministic work evidence, with added checkpoint
cost shown explicitly; simulated ms are not native latency. Individual GC,
encoding/copy, native Cairo recording and GLib dispatch remain unpreemptible.
Hosted production bridge, full desktop matrix and independent diagnostic replay
must still verify real GTK/AT-SPI progress with the original workloads, stress,
full native queries and unchanged deadlines.
