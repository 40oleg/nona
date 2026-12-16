# GC profiling evidence — 2026-12-16

Status: **hosted measurements blocked; acceptance criterion 3 remains incomplete**
for [#722](https://github.com/40oleg/nona/issues/722).
This record specifies the reproducible comparison and its publication gate.
It contains no measured overhead, executable-size result or collector-design
recommendation. The implementation is published at
[`1aaa7ff3`](https://github.com/40oleg/nona/commit/1aaa7ff35268ae8b1bac4ad18962068814ff7935),
but there is no profile run or raw artifact link to cite yet.

## Hosted execution attempt

On 2026-12-16, the review follow-up verified that remote branch `nona/issue-722`
points to the source commit above and contains the profiling workflow. There is
no PR for that branch and no Actions run for it. The following attempt to start
the existing comparison without pushing or opening a PR failed:

```text
gh workflow run gc-profile.yml --repo 40oleg/nona --ref nona/issue-722
HTTP 404: workflow gc-profile.yml not found on the default branch
```

The workflow is not registered on the default branch, so its presence on the
implementation branch does not make manual dispatch available. No measurements
were started. The review task prohibits pushing or opening a PR, and long
measurements must remain hosted; local timings cannot replace this evidence.

The harness must publish the PR with `full-ci` and `gc-stress` before the
CI-triggering push, then retain the successful comparison and validation runs
at the exact measured source. The PR event can start this workflow; manual
dispatch requires the workflow to be available on the default branch. After a
successful run, complete the publication steps below. This execution blocker
does not satisfy the review finding or justify any performance conclusion.

### Blocking-review revalidation

At 18:06 UTC on 2026-12-16, the remote branch pointed to
[`ebd11c69`](https://github.com/40oleg/nona/commit/ebd11c69d820e78a114e891970cce2263382c832).
Read-only GitHub API checks returned zero Actions runs for `nona/issue-722`,
zero artifacts named `gc-profile-1aaa7ff35268ae8b1bac4ad18962068814ff7935` or
`gc-profile-ebd11c69d820e78a114e891970cce2263382c832`, and no PR referencing #722.
The registered workflow list did not contain `gc-profile.yml`; repeating the
dispatch command above returned the same HTTP 404. The existing release and HTTP
benchmark workflows do not invoke the three-arm GC profiling driver.

The preceding release is complete: [v0.38.0](https://github.com/40oleg/nona/releases/tag/v0.38.0)
is non-draft with eight nonempty native archives and `SHA256SUMS`, its
[release workflow](https://github.com/40oleg/nona/actions/runs/49733587336) succeeded
at tag commit `f7839e01ce0512689c2cb5dd7b576f01d5ac5e7c`, and
[milestone 33](https://github.com/40oleg/nona/milestone/33) is closed with zero
open issues. The release gate does not prevent this comparison.

The blocking review finding remains unresolved. A local documentation commit
cannot register or trigger the unpublished workflow. The next required action
belongs to the harness: publish the PR with the labels specified above, wait for
successful hosted validation and measurements, then publish and interpret their
raw evidence. Until those results exist, keep acceptance criterion 3 incomplete
and describe this branch as **Part of #722**, rather than `Closes #722`.

## Local review validation

On Windows x64 with Node.js 26.9.0, `node scripts/build.mjs` succeeded, followed
by this focused serial check:

```text
node --test --test-concurrency=1 dist/tests/gc-profile.test.js dist/tests/gc-profile-bench.test.js dist/tests/suites.test.js
```

Result: **37 passed, 0 failed, 1 skipped** (the POSIX-only descendant cleanup
test). Native Windows execution covered allocation/storage accounting,
collection correctness under GC stress, unchanged stdout and exit statuses,
output failures and disabled emission. All supported native targets linked;
targets other than Windows x64 were not executed locally. Both new test files
are registered in exactly one hosted suite. These correctness checks do not
measure overhead or supply collector-design evidence.

## Sources and execution

The prechange diagnostics-off compiler is pinned to
[`f7839e01`](https://github.com/40oleg/nona/commit/f7839e01ce0512689c2cb5dd7b576f01d5ac5e7c),
the source immediately before the two profiling implementation commits. The current compiler must
be a clean descendant. Each compiler is built with Node.js 26.9.0 and its locked
dependencies. All three arms compile the **same current workload source files**:
`bench/09_gc.js`, `bench/real/json-big.mjs` and `bench/http/soak-server.mjs`.
The baseline differs only in compiler source; diagnostics-off/on share the exact
current source commit. The baseline also receives the benchmark shutdown route.

The [GC profile workflow](../.github/workflows/gc-profile.yml) runs only on
GitHub-hosted machines. Before the PR-triggering push, the harness must add
**both `full-ci` and `gc-stress`** to the PR. The workflow requires those labels
on PR events; manual dispatch is also available after the workflow is published.
It first obtains hosted `npm run check` with test concurrency 1 and all GC stress,
and formatting/document-link checks. Manual dispatch then invokes the existing
native-platform workflow before measurements. PRs reuse the usual `full-ci`
native-platform checks instead of launching a competing reusable workflow with
the same concurrency group. Retain all validation and measurement run
links at the same tested source when publishing; a scheduled workflow is not
successful validation evidence.

The focused [driver](../scripts/gc-profile-bench.mjs) follows the
[benchmark protocol](../bench/README.md), reusing its statistics and workload
checks plus HTTP evidence/health helpers. It does not update release benchmark
figures. Defaults are three sequential rounds at SCALE 1. Arm order rotates
`baseline/off/on`, `off/on/baseline`, `on/baseline/off` on one Ubuntu 24.04 x64
runner. GC and json-big each receive one discarded process warm-up per arm.
Every measured process starts fresh. json-big's generated file and `check`/`bytes`
must agree across every measured arm and round; its files stay inside each run.

Every HTTP process uses the existing soak runner for 15 minutes including a
two-minute warm-up, 32 workers, no pacing, ten-second samples, and the existing
eight-route mix (35/28/5/12/10/4/3/3). Each worker owns the same deterministic
LCG32 route/body stream, seeded with 722. Closed-loop, duration-limited load
executes a different-length prefix when throughput differs; it cannot send an
identical number of requests while also measuring capacity over equal durations.
Input generation, route weights, body sizes/bytes, abort thresholds, timeouts,
settle time and comparison windows are identical. Recorded per-worker draw/request
counts and route counts preserve the executed input prefixes.
The existing response-content,
RSS/latency-stability, resource and route-coverage checks remain pass requirements.
This 15-minute comparison does **not** establish the separate three-hour HTTP
acceptance criterion. A failed soak produces failure evidence, never ratios.

## Evidence and accounting

`work/gc-profile/report.json` retains source/baseline commit links, run/attempt
identity, kernel/CPU/memory/governor, runner image, Node binary/version/hash,
TypeScript versions, compiler entry and lock hashes, exact compile commands,
workload/image hashes and executable sizes. Each process receipt records its
command, status/signal, deadline outcome, stdout/stderr and elapsed time.
Compiler runtime caches are disabled in all arms (`NONA_CACHE=0`).
Checksums of raw stdout and the generated JSON input supplement workload checks.
`SHA256SUMS` covers every artifact file except itself.

GC/json-big RSS is GNU time's process high-water RSS, converted from KiB to
bytes. HTTP RSS is the maximum reported server high-water/current RSS across soak
samples; the load generator's RSS is excluded. GC/json-big throughput is loop
iterations/records per total process second, including startup and output.
HTTP throughput uses successful requests in complete post-warm-up intervals;
histogram bins are merged for p50/p95/p99 latency, never averaged percentiles.
Deliberate statuses and slow aborts follow the original soak accounting. Full
sample boundaries and health criteria remain in each `http-soak.json`.
Intentional slow aborts count in throughput but are excluded from response-latency
histograms, as in the original soak runner; their counts remain separately visible.

Enabled executions retain the original binary and complete offline JSON, with
collection count/pauses, marking/weak/large-block/sweep-preparation/finish phases,
allocation latency and delayed sweep components, kinds/sites, survival by epoch,
live/reclaimed/occupied/reserved/external storage and every dropped-record counter.
Profile summaries label phase/sweep totals as **retained-event totals**. Zero
collections produce null pause percentiles. Truncation, missing output, an active
collection or invalid clocks rejects the comparison. Saturation is retained and
labelled as a prefix, not silently presented as full-run percentiles.

The [profiling contract](gc-profiling.md) defines the QPC ABI clock, actual
frequency, units, native buffer bounds and measured boundaries. The driver
preserves those settings, actual frequency, profiler metadata bytes and profile
output size. GC/json-big elapsed includes bookkeeping, storage walks and exit
output. HTTP capacity excludes exit output. After workers drain, the usual settle
and final statistics complete, an opt-in POST requests `process.exit(0)` outside
load intervals. Its receipt records the shutdown duration, including a fixed
50 ms response-flush delay and profiler drain. It is **not** isolated file-write
time; kernel/filesystem caching and profiler code size are not independently
estimated. Off/on image-size and RSS deltas expose additional overhead. The
runtime performs no profile output I/O in measured GC/allocation intervals.
The shutdown route is unavailable unless `NONA_SOAK_CONTROLLED_EXIT=1`.

Builds/finite workloads have ten-minute deadlines and HTTP has a 17-minute
deadline. A signal, deadline or output bound terminates the process group,
escalates and waits for close; the soak also cleans its server on ordinary
failures. Profiles from forced termination are rejected. The workflow uploads
partial failure evidence with `always()` and does not write a successful Markdown
report until all rows validate. Never reuse an output directory or old profile.

## Publication and interpretation

Download artifact `gc-profile-<exact source SHA>` from the hosted run, verify
`SHA256SUMS`, and require `report.json.complete === true`. Preserve the raw files
beyond the 90-day Actions retention (for example in a public evidence archive),
and record that durable link and its checksum here. Copy the generated dated
`report.md` tables here with actual source/run/artifact links. Include paired
enabled/off and off/prechange medians and quartiles, per-arm RSS and elapsed,
HTTP throughput/p99 changes, and disabled executable-byte deltas for all three
workloads. Inspect any regression rather than treating the baseline as cosmetic.
Link the successful hosted full check and applicable native-platform jobs.

A generational experiment would need evidence of short-lived managed allocation
churn **and** a substantial marking cost on survivors. An incremental-sweeping
study would need allocation-time sweep work correlated with allocation stalls
or HTTP tail latency. The 4,096 lifetime and 1,024 allocation-latency samples
are startup prefixes; sustained runs normally drop later samples. They are not
representative lifetime distributions. Marking includes enabled bookkeeping;
phase sums can also be prefixes once the shared event buffer fills. Reserved
mappings and external stores cannot be read as managed survivors or added to all
other storage categories. Correlations alone do not establish causation.

**Conclusion pending evidence:** neither a generational nor an incremental-sweeping
study is justified by measurements in this record yet. If hosted results remain
dominated by startup prefixes or dropped events, explicitly retain that uncertainty
and design representative sampling or a narrower follow-up before recommending a
collector experiment. Do not infer zero overhead or zero collections from missing
or failed evidence.
