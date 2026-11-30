# Growing desktop log service checkpoints (#664)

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

`tests/gui-render-service.test.ts` instruments executed statements in the real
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

Reproduction uses `node --test --test-concurrency=1
tests/gui-render-service.test.ts`. For the fail-first historical check, extract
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
