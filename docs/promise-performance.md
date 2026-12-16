# Promise diagnostics and guarded method calls (#721)

A 12,000-link Windows probe separates reaction construction from delivery.
The candidate routes a direct call to the evaluated original `then` through
the existing reaction intrinsic when async context tracking is inactive in
that realm. The intrinsic still checks receiver, prototype, constructor and
species before creating the derived promise. Ordinary invocation retains the
evaluated operands if any guard declines.

Sixteen counterbalanced process pairs produced the same checksum, 12000.
Median construction time was 11.756 ms before and 10.635 ms after. Median
total time was 13.217 ms before and 11.705 ms after. The locally bounded probe
measures phase costs. The unchanged locally scaled workload measured
1.593 to 1.992 ms over ten pairs at 5,000 links and 7.050 to 7.091 ms over
six pairs at 12,000 links. Both scales preserved the checksum.
The release evaluation uses the unchanged 100,000-link workload, peak RSS,
and hosted Windows/Linux GC-stress suites.

The native Promise runner and source fallback retain the diagnostic baseline
behavior at `770c677174723c28bfd04390463c7b1f4b1d30ff`.

## Comparator review repair

The comparator now measures internal allocation and dispatch differences instead
of requiring identical `event.promise.*` counts. Both paired blocks retain the
union of diagnostic counters with `before`, `after` and signed `difference`
values; absent entries represent zero executed calls. The Markdown report lists
changed counters. Malformed counts, wrong results and mismatched measurement
inputs still fail validation. Observable identity, ordering and exactly-once
settlement remain the responsibility of the Node-oracle semantic tests.

The review repair also tested direct four-argument native registration, first
with a specialized reaction helper and then with allocation emitted inside the
guarded caller's existing rooted frame. The latter bounded A B B A experiment
(5,000 links and 50 timers, 12 samples per revision) measured medians of
1.58615 ms before and 1.89900 ms after. It established no improvement, so both
variants were removed. No runtime optimization or completed hosted acceptance
is claimed by this repair. Full-size timings, RSS and successful Windows/Linux
GC-stress acceptance still require a future measured candidate and hosted runs.

## Retained scope

The branch retains the opt-in allocation and queue diagnostics, measurement
driver, report comparator, bounded Node-oracle scheduling regressions and hosted
validation workflow. It also repairs conditional-call instrumentation: x64
`callUnless` previously incremented a diagnostic counter before testing the
caller's flags. That increment changed the branch condition and forced extra
collections in counted builds. The repair branches around both the counter and
call, counts only executed calls, and preserves uninstrumented call bytes.
The [counter regression](../tests/call-stats-conditional.test.ts) exercises
taken and skipped paths with counters enabled and disabled.

Ordinary `then` already allocates one object shared by its observable derived
promise and reaction. Primitive await already uses its hidden reaction as an
internal fulfilled source; its continuation closures are reused. Context-enabled
reactions use the prelude, and foreign capabilities and thenable-assimilation
jobs remain distinct. The retained work removes no visible promises, jobs,
allocations, roots or context restoration.

The [architecture](architecture.md), [memory reference](runtime-memory.md) and
[host APIs](host-apis.md) describe those existing boundaries. Resolving functions,
capability construction, continuation bookkeeping, async-hooks and `async.ts`
are unchanged.

## Removed optimization experiments

The last candidate, committed in `e9916a40`, attempted to reuse the native
runner's invariant exception snapshot lazily across a drain and initialize
source-fallback handler slots without overwriting their initial values.
Its bounded original-chain observation used 5,000 links and 50 timers, with 16
normal samples per revision in A B B A order. The baseline median was
1.64295 ms and the candidate median 1.68330 ms, about **2.46% slower**.
Baseline samples ranged from 1.21440 to 2.12250 ms; candidate samples ranged from
1.19640 to 4.57340 ms. See the retained
[raw bounded samples](../bench/promise-evidence/2026-12-16-bounded-chain.json).
The spread limits attribution; these measurements establish no improvement.
The optimization was removed in response to review rather than left enabled
pending acceptance.

Earlier rejected experiments also had worse bounded medians:

- Raw reaction allocation: 1.3399 ms before and 1.46335 ms after. Retained
  [report](../bench/promise-evidence/2026-12-16-rejected-raw-smoke.json),
  [patch](../bench/promise-evidence/2026-12-16-rejected-raw.patch) and
  [samples](../bench/promise-evidence/2026-12-16-rejected-raw-chain.json).
- Eager exception snapshot: 1.43955 ms before and 1.82095 ms after. Retained
  [samples](../bench/promise-evidence/2026-12-16-rejected-eager-chain.json) and
  [patch](../bench/promise-evidence/2026-12-16-rejected-eager.patch).

All experiments remain historical evidence. Production reaction allocation uses
`rt.alloc`, exception records initialize before each native callback, and source
slots use the original initialization path. No throughput or memory reduction
is claimed.

## Historical smoke evidence

The reports below identify the removed lazy-snapshot candidate by source patch
and binary hashes. **They do not measure the current branch.**

- [Before, with corrected counters](../bench/promise-evidence/2026-12-16-before-smoke.json).
- [Removed candidate, with corrected counters](../bench/promise-evidence/2026-12-16-after-smoke.json).
- [Removed candidate source patch](../bench/promise-evidence/2026-12-16-candidate.patch).

Both ran on the same Windows x64 machine, AMD Ryzen 9 9950X3D, Node.js 26.9.0,
Nona 0.38.0, one process at a time. The patch can include documentation edits
that do not enter generated executables. The smoke protocol uses **8** chain,
await and rejection iterations, **4** probes, one retained warmup and one normal
sample per runtime. It cannot establish timing trends or regressions. Peak RSS
is unavailable on Windows in this driver and is recorded as `null`.

All 15 historical before/after workloads produced their expected result and
matching `event.promise.*` counters. Normal builds are separate from
`--call-stats`; instrumented elapsed time is never pooled with normal timing.
The original smoke includes a separate timer phase.

| Workload                                                  | Derived reactions, before / after | Hidden reactions, before / after | Delivery            |
| --------------------------------------------------------- | --------------------------------: | -------------------------------: | ------------------- |
| Original chain (8 links plus terminal `then`)             |                             9 / 9 |                            0 / 0 | 9 native            |
| Primitive await loop (8 awaits)                           |                             1 / 1 |                            8 / 8 | 9 native            |
| Rejection chain (8 links plus terminal `catch`)           |                             9 / 9 |                            0 / 0 | 9 native            |
| Settled or pending source (4 probes plus terminal `then`) |                             5 / 5 |                            0 / 0 | 5 native            |
| Throwing `then` getter (4 probes)                         |                             5 / 5 |                            0 / 0 | 5 native            |
| Throwing `then` body (4 probes)                           |                             5 / 5 |                            4 / 4 | 5 native, 4 prelude |
| Foreign capabilities (4 probes)                           |                             0 / 0 |                            4 / 4 | 4 prelude           |

Context-enabled variants retain these allocation counts and deliver all
reactions through the prelude. Four foreign capability records remain separate
from their four hidden reactions. Continuation and resolving function/cell
counts remain unchanged.

Earlier step-1 instrumented allocator/GC counts are invalid attribution evidence
because they predate the conditional-counter repair. The historical reports
above use the same repair on both revisions. The future hosted baseline must
also receive only that repair, with its exact patch checked against both
baseline `source.patch` files.

## Validation and remaining acceptance

After removing the optimizations, `npm run build` and **25** focused checks
passed on Windows x64 with Node.js 26.9.0, serially with
`--test-concurrency=1`: all 11 source-context tests, all three comparator tests,
the conditional-counter regression and 10 selected native tests. The native
selection uses `--test-name-pattern='721:|then, queueMicrotask and await interleave|promises of two realms'`
on `promise-reactions`, `promise`, `async`, `finalization-registry` and
`call-stats`. Scheduling oracle probes explicitly enable GC stress, also
checking normal builds where applicable; allocation diagnostics use separate
normal and counted builds. A source comparison confirms both Promise runtime
files exactly match the diagnostic baseline. These checks do not establish
performance improvement or replace hosted validation.

Retained regressions cover deferred delivery, nested
thenables, repeated settlement, rejection/finally/species, patched methods,
Promise.any input ordering, asynchronous context, nextTick/microtasks/timers,
cross-realm ordering and finalization that cannot interrupt synchronous
JavaScript. No assertion requires finalization to occur by a deadline. Bounded
carrier-state and nested-throw probes remain useful independently of the removed
optimization.

Long-chain tests and full Test262 groups must stay hosted. The
[hosted workflow](../.github/workflows/promise-validation.yml) defines focused
Windows/Linux Promise/async/context/process/timer/finalization suites and the
pinned Test262 revision `7ab7fafa0003f73fc85c1b95d88094d33f7eb8bd`, with GC stress
enabled for script and module compilation. Promise.any runs separately. The main
group retains existing exclusions for any, keyed combinators, try, withResolvers,
`ctx-non-ctor.js` and `proto-from-ctor-realm.js`; the any group retains the two
constructor/realm exclusions. Reports must retain actual harness skips. Hosted
behavior comparison uses `npm run compare` and `npm run compare:linux`.

Pull requests run the hosted correctness checks on both platforms. A manual
dispatch with `compare_candidate=true` runs the performance comparison
independently. Acceptance requires both successful correctness runs and a
passing comparison at the exact candidate commit. The performance job builds
the baseline plus counter repair and the candidate on **one** hosted Linux
runner. Every workload runs A B B A, with five
normal samples per runtime/workload/block plus warmups and separate diagnostics.
The unchanged `bench/10_async.js` runs at `SCALE=0.1` (100,000 links and 1,000
timers). Await and rejection chains also have 100,000 iterations, with context
tracking on and off. GNU time measures peak process RSS; the original's RSS
includes startup and timers.

The [comparator](../bench/promise-compare.mjs) rejects mismatched drivers,
workloads, lockfiles, runtime versions, patches, missing RSS and
incomplete samples. It retains median/min/max times, RSS, timer phases, Node
controls, allocation/dispatch counter differences and regressions in
`comparison.json`/`comparison.md`. It fails unless
the original chain improves in **both** blocks. Keep that acceptance threshold
for future optimization candidates. The `promise-comparison-linux` artifact
retains every raw result and diagnostic output.

Before claiming #721 is resolved, retain successful workflow and artifact URLs
for the exact optimized candidate and complete all of these gates:

- [ ] Measure allocations, peak RSS and elapsed time for the original chain,
      await loop and rejection chain on the same hosted machine; demonstrate a
      repeatable improvement on the original 100,000-link chain.
- [ ] Complete Node trace comparison for all requested scheduling and context
      cases on Windows and Linux, preserving identity and exactly-once settlement.
- [ ] Pass the pinned Promise and separate Promise.any Test262 groups and focused
      async tests on both platforms under GC stress; retain all skips and logs.

The issue remains open with `enhancement`, `complex` and milestone v0.39.0.
The v0.38.0 release gate was verified: its non-draft release is published, all
eight native archives and `SHA256SUMS` are nonempty, the release workflow
succeeded at tag commit `f7839e01ce0512689c2cb5dd7b576f01d5ac5e7c`, and its
milestone is closed with no open issues. Before any later CI-triggering push,
the coordinator must apply and verify `enhancement`, `complex`, `full-ci`,
`gc-stress` and milestone v0.39.0 on the partial-work PR. This worker neither
pushes nor opens a PR and does not close #721.
