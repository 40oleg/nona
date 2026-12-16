# Promise reaction delivery overhead (#721)

This is a candidate optimization and verification record dated 2026-12-16.
**A repeatable improvement on the original 100,000-link chain has not yet been
established.** Full-size timings, peak RSS, Linux execution, the pinned Promise
Test262 groups and full hosted checks remain pending. The worker was instructed
to keep local runs bounded and serial, and neither push nor open a PR.

## Change and rationale

The diagnostic baseline is
`770c677174723c28bfd04390463c7b1f4b1d30ff`. Ordinary `then` already allocates just
one object shared by its observable derived promise and its reaction. Primitive
await already uses its hidden reaction as an internal fulfilled source; its
continuation closures are reused. Context-enabled reactions use the prelude,
and foreign capabilities and thenable-assimilation jobs remain distinct.
Removing any of those jobs or visible promises would change semantics.

The selected candidate targets repeated exception-handler initialization in
`rt.promiseRunInternal.code`. Each native callback formerly saved eight
nonvolatile GP registers and ten nonvolatile XMM registers, plus the fixed
stack/catch/error-slot/kind fields. Those 22 stores (256 bytes) are invariant
within this fixed-frame runner. They are now initialized lazily once per drain.
The outer exception handler, precise root chain and cleanup boundary still
refresh per callback, and the runner installs/restores the handler each time.
Context and foreign-only queues skip snapshot initialization. This relies on
the existing ABI and the read-only restoration behavior of `rt.throw`; it
removes no jobs, allocations, roots or context restoration. Source-test fallback
slots initialize supplied handlers directly without an intermediate overwrite.

The [architecture](architecture.md) and [memory reference](runtime-memory.md)
record the invariant; [host APIs](host-apis.md) describe the unchanged context
boundary. Resolving functions, capability construction, continuation bookkeeping,
async-hooks and `async.ts` are unchanged.

An earlier candidate targeted allocation initialization in `rt.promiseReactCore`.
`rt.alloc` clears a recycled 224-byte payload, after which reaction creation
writes 104 bytes of supplied fields again. `rt.allocRaw` permits initializing
only the remaining 120 bytes to zero, followed by the same supplied fields.
It also offers the existing small-cell free-list fast path. This would reduce
redundant stores on reuse while preserving Promise/reaction counts,
object size, GC roots and queue deliveries. Freshly carved cells already come
from zeroed mappings; explicit stores and the raw slow path can instead add
cost there. A throughput or RSS improvement must therefore be measured.

That candidate was rejected after a bounded local original-chain observation
showed a worse median: 1.3399 ms before, 1.46335 ms after (16 samples each, 5,000
links, A B B A order). See the retained
[rejected raw candidate report](../bench/promise-evidence/2026-12-16-rejected-raw-smoke.json),
[source patch](../bench/promise-evidence/2026-12-16-rejected-raw.patch) and
[raw chain samples](../bench/promise-evidence/2026-12-16-rejected-raw-chain.json).
An eager snapshot variant also had a worse bounded median (1.43955 to 1.82095 ms);
its [samples](../bench/promise-evidence/2026-12-16-rejected-eager-chain.json) and
[patch](../bench/promise-evidence/2026-12-16-rejected-eager.patch) are retained.
These short measurements have substantial spread and are diagnostic observations,
not a full-size or cross-platform performance conclusion. The final candidate
uses lazy snapshot initialization, and keeps native allocation unchanged.

## Instrumentation correction

While repeating step 1, a conditional-call instrumentation bug was found:
x64 `callUnless` incremented a diagnostic counter before testing the caller's
flags. That increment changed the branch condition and forced extra collections
in counted builds. The candidate branches around both the counter and call,
counts only executed calls, and preserves the bytes of uninstrumented calls.
The [native counter regression](../tests/call-stats-conditional.test.ts) tests
both taken and skipped paths with counters enabled and disabled.

Earlier step-1 instrumented allocator/GC counts are not valid attribution
evidence. Both before and after reports retained below were regenerated with
the same counter repair. The hosted baseline receives only that repair; its
exact patch is retained and checked against both baseline `source.patch` files.
This prevents comparing different instrumentation while keeping the Promise
implementation at the preceding commit.

## Local evidence and limits

The before and after smoke reports retain machine/runtime identity, source and
binary hashes, all normal samples and diagnostic counter entries:

- [Before, with corrected counters](../bench/promise-evidence/2026-12-16-before-smoke.json).
- [Candidate, with corrected counters](../bench/promise-evidence/2026-12-16-after-smoke.json).
- [Measured candidate source patch](../bench/promise-evidence/2026-12-16-candidate.patch).

Both ran on the same Windows x64 machine, AMD Ryzen 9 9950X3D, Node.js 26.9.0,
Nona 0.38.0, with one process at a time. This checkout still names the preceding
commit; the candidate is identified by its retained source patch and binary
hashes. The source patch can also contain measurement documentation edits;
those do not enter generated executables. The smoke protocol uses **8** chain,
await and rejection iterations, **4** probes, one retained warmup and one normal
sample per runtime. It cannot establish timing trends or regressions. Peak RSS
is unavailable on Windows in this driver and is recorded as `null`.

The final lazy-snapshot candidate's additional bounded original-chain run
(5,000 links and 50 timers, 16 normal samples per revision in A B B A order)
had a 1.64295 ms baseline median and 1.68330 ms candidate median, about **2.46%
slower**. Baseline samples ranged from 1.21440 to 2.12250 ms; candidate samples
from 1.19640 to 4.57340 ms. See the [raw bounded chain samples](../bench/promise-evidence/2026-12-16-bounded-chain.json).
The large spread limits attribution, and these results do not establish an
improvement. The candidate remains unaccepted pending the full-size hosted gate.

All 15 before/after workloads produce their expected result, and all
`event.promise.*` counters must match between revisions. The normal builds are
separate from `--call-stats`; instrumented elapsed time is never pooled with
normal timing. The original smoke includes a separate timer phase.

| Workload                                                  | Derived reactions, before / after | Hidden reactions, before / after | Delivery            |
| --------------------------------------------------------- | --------------------------------: | -------------------------------: | ------------------- |
| Original chain (8 links plus terminal `then`)             |                             9 / 9 |                            0 / 0 | 9 native            |
| Primitive await loop (8 awaits)                           |                             1 / 1 |                            8 / 8 | 9 native            |
| Rejection chain (8 links plus terminal `catch`)           |                             9 / 9 |                            0 / 0 | 9 native            |
| Settled or pending source (4 probes plus terminal `then`) |                             5 / 5 |                            0 / 0 | 5 native            |
| Throwing `then` getter (4 probes)                         |                             5 / 5 |                            0 / 0 | 5 native            |
| Throwing `then` body (4 probes)                           |                             5 / 5 |                            4 / 4 | 5 native, 4 prelude |
| Foreign capabilities (4 probes)                           |                             0 / 0 |                            4 / 4 | 4 prelude           |

The generated context-enabled variants retain these allocation counts and
deliver all reactions through the prelude. Four foreign capability records
remain separate from their four hidden reactions. Continuation and resolving
function/cell counts remain unchanged. No reduction in dispatch count or
memory use is claimed.

## Validation and hosted acceptance

Local targeted checks use `--test-concurrency=1`, `NONA_GC_STRESS=on` (or an
unset opt-out) and `NONA_GC_STRESS_SCOPE=all`. Native oracle probes explicitly
request `gcStress: true`; reaction tests also compare a normal build. Selected
checks cover deferred delivery, nested thenables, repeated settlement,
rejection/finally/species, patched methods, Promise.any input ordering, context
success/failure/lazy activation, nextTick/microtasks/timers, cross-realm ordering
and finalization that cannot interrupt synchronous JavaScript. No assertion
requires finalization to occur by a deadline. The additional carrier reuse
probe mixes pending/settled, primitive await, thenables, rejection and ordinary
object mutations across bounded timer batches.

Completed locally on the final native candidate: `npm run build`; 34 selected
diagnostic/oracle/source/context/process/timer/finalization checks in
`work/promise-step2-final-tests.log`; the complete focused call-statistics and
comparison-tool unit tests; and all 15 before/after smoke scenarios. The
alternating-throw regression is also checked separately after strengthening it.
All checks use concurrency 1. Formatting and documentation-link verification
accompany the final candidate review. These are bounded local checks, not a
claim that either hosted platform suite or the full Promise Test262 group ran.

Long-chain tests and the full Test262 groups were deliberately not run locally.
The [hosted workflow](../.github/workflows/promise-validation.yml) runs focused
Promise/async/context/process/timer/finalization suites on Windows and Linux,
and the pinned Test262 revision
`7ab7fafa0003f73fc85c1b95d88094d33f7eb8bd` with GC stress explicitly enabled
for script and module compilation. Promise.any runs separately. The main group
retains existing exclusions for any, keyed combinators, try, withResolvers,
`ctx-non-ctor.js` and `proto-from-ctor-realm.js`; the any group retains the two
constructor/realm exclusions. Reports must retain all actual harness skips.
Hosted behavior comparison uses `npm run compare` and `npm run compare:linux`.

After both platforms pass, the same workflow builds the baseline plus counter
repair and the exact candidate head on **one** hosted Linux runner. It runs
every workload A B B A, five normal samples per runtime/workload/block plus
warmups and separate diagnostics. The original unchanged `bench/10_async.js`
runs at `SCALE=0.1` (100,000 links and 1,000 timers). Await and rejection chains
also have 100,000 iterations, with and without context tracking. GNU time
measures peak process RSS; the original's RSS includes startup and timers.

The [comparison tool](../bench/promise-compare.mjs) rejects mismatched drivers,
workloads, lockfiles, runtime versions, event counts, patches, missing RSS or
incomplete samples. It retains median/min/max times, RSS, separate timer phases,
Node controls and regressions in `comparison.json`/`comparison.md`. It fails
unless Nona's original chain improves in **both** measurement blocks. The
`promise-comparison-linux` artifact retains every raw result and diagnostic
output. A successful workflow and artifact URL must be added here before
claiming the issue's performance acceptance criteria are met.

The issue's `enhancement`/`complex` type and v0.39.0 milestone were read back;
v0.38.0 release completion was verified. No implementation PR existed during
this local step. The coordinator must apply and verify `enhancement`, `complex`,
`full-ci`, `gc-stress` and milestone v0.39.0 before the final CI-triggering push,
then obtain the required full hosted checks. The local sandbox denies writes
to the shared worktree Git metadata outside this checkout, so the attempted
commit could not create `index.lock`; the harness must commit the reviewed work.
