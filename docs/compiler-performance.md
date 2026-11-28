# Compiler performance measurements

This protocol belongs to [#670](https://github.com/40oleg/nona/issues/670).
The [benchmark runner](../bench/compiler/run.mjs) establishes measurement identity
and cache isolation; the [Linux supervisor](../bench/compiler/measure.py) establishes
process cleanup and attempt receipts. The report and future performance conclusions
rely on these guarantees. These tools do not change compiler optimization or runtime
benchmark results.

## Evidence status: 2026-11-28

The VI Toolkit port reported that native v0.36.0 exceeded its 90-second probe
deadline for `pg`, `submodules` and main while the Node-hosted CLI completed.
This is a reported observation, with unknown cache state, machine configuration,
peak memory, actual exit statuses and dependency graph. It is not a reproduction,
a measured 90-second build time, or evidence attributing the delay to any phase.
The [dated intake receipt](../bench/compiler/baselines/2026-11-28-intake.json)
retains those unknowns explicitly.

The annotated v0.36.0 tag resolves to
`1eaeb279fdd7305f6dff21299be4e395a6a970ac`. The
[release workflow](https://github.com/40oleg/nona/actions/runs/45165306295)
succeeded at that commit; the
[published release](https://github.com/40oleg/nona/releases/tag/v0.36.0)
contains all eight nonempty native archives and `SHA256SUMS`, and milestone 31
is closed with no open issues. This cleared the release gate for this investigation.
The published Linux x64 archive checksum is
`f3c69612788e6ac1c7cd577d651aec6569845b1b3e700f0032195ae7c9d8d75d`.
The workflow independently verifies the downloaded bytes against both this pin
and the release's `SHA256SUMS` before running the compiler.

The exact release source was extracted into a separate local directory and built
with its own `npm ci` and `npm run build`. A separate instrumented copy compiled
and ran the four-package fixture on Windows x64, producing `graph 4 41` and a
balanced trace. These are functional checks, not Linux timing measurements.
The resumed local archive download completed during review repair. All 19,585,315
bytes match both the pinned checksum and the published `SHA256SUMS`. The extracted
Linux x64 executable is 90,107,904 bytes with SHA-256
`7805462e51661d3064a51772b31ea260305936cea45cb6f9c69f71294c23b867`;
it is retained in `work/compiler-release-tools/verified/nona` alongside the
distribution's license and third-party notices. Placement in VI Toolkit's
`proto/.tools/nona` remains pending because that checkout has not been supplied.

The VI Toolkit checkout and its probe sources were not available in the searched
workspace/project directories. Its revision, lockfile, dependency versions, entry
paths and full flags remain unverified. No hosted comparison or native diagnostic
bootstrap has run for this change. The remote branch already contains the tooling,
but GitHub does not list the new workflow, its run history is empty, and an actual
long-plan dispatch returned HTTP 404 (`Not Found`), as recorded in the intake
receipt. This session prohibits pushes and PR creation. A subsequent `full-ci`
pull-request event selects the complete long plan, including both graph sizes and
both budgets; it can provide evidence before manual dispatch becomes available.
There are consequently no new hosted run/artifact links,
phase attribution or overhead numbers to publish. The existing release benchmark
is not a substitute for compiler measurements. The issue's reproduction and dated
performance baseline remain open until that evidence exists.

## Acceptance evidence checklist

The blocking review finding is still open. The following evidence is required
to resolve it; passing the synthetic fixture or its hosted workflow alone does
not complete #670:

- Pin the VI Toolkit repository and commit, probe/build scripts, entry files,
  lockfile, dependency inventory and expanded compiler arguments. Verify the
  official binary at `proto/.tools/nona` in that checkout.
- Retain matching-release native/source cold and repeated measurements on the
  same hosted Linux x64 machine, including machine identity, elapsed times,
  peak RSS, timeout budgets, exit statuses and successful-output comparisons
  for every reported entry.
- Publish diagnostic traces with measured overhead and supported phase
  attribution. Keep unmeasured or incomplete phases explicitly unattributed.
- Establish the redistributable graph's representativeness from those inputs
  and publish a dated measured baseline with exact run and raw artifact links.

Review rechecking at branch commit
`0bf3810a01a3039b5f0b002f4cc7a1b67723839d` found no branch workflow runs and
no registered `compiler-benchmark` workflow. The VI Toolkit repository/commit
and raw port artifacts are still missing. The session prohibits pushes and PR
creation, so it cannot create the PR event needed by the new workflow. No
long local measurements were substituted. The
[intake receipt](../bench/compiler/baselines/2026-11-28-intake.json) records this
review disposition. Until this checklist is supported by retained evidence,
the harness handoff must describe this branch as `Part of #670`, keep the issue
open, and must not claim that the blocking review finding was fixed.

## Reproduce the historical inputs

From the pinned VI Toolkit checkout, inspect `proto/build-proto` and `proto/probe.py`
before running them. Record `git rev-parse HEAD`, dirty status, lockfile SHA-256,
package manager/runtime versions, the installed dependency inventory and hashes of
all inputs read by resolution, including package metadata and JSON. Record the
exact entry files for all three cases and their graph sizes (files, source bytes,
literal requests, packages and synthesized CommonJS records). Retain the scripts
and the probe's machine description alongside the raw results.

On a GitHub-hosted Linux x64 runner, download and verify the official archive,
extract it, and copy its `nona` binary into `proto/.tools/nona`. Keep its license and
third-party notices with the extracted distribution. Check out the exact Nona
release commit separately, run `npm ci` and `npm run build`, and use that checkout's
`dist/cli.js` for the source CLI. Do not use the current development compiler as
evidence about the historical release.

Run from the VI Toolkit root after `./proto/build-proto`:

```sh
python3 proto/probe.py pg submodules
python3 proto/probe.py --source-cli pg submodules
```

These are the commands supplied by the port report. The main-entry probe command
and any commands expanded internally by the probe still require inspection;
do not invent them. Preserve the original 90-second probe receipts, then add
separately labelled longer-budget runner cases using the same compiler argv,
inputs, working directory and controlled environment. For main, use a bounded
deterministic observable operation appropriate to its API rather than treating a
long-running service's timeout as compiler failure. Record any necessary harness
or input adaptation separately from the original probe.

## Hosted runner and manifests

[compiler-benchmark.yml](../.github/workflows/compiler-benchmark.yml) runs a small
release comparison on relevant pull requests. A `full-ci` PR label or manual
dispatch with `long: true` enables the larger graph, independent 90- and
300-second budgets, two cold/repeated
pairs per compiler/case/budget, and native diagnostic bootstrap. Commands run
serially on one GitHub-hosted Ubuntu 24.04 x64 machine with Node.js 26.9.0. The
maximum job duration is six hours; interruption retains partial receipts rather
than claiming a complete baseline. Capture the actual machine/runtime versions,
CPU affinity, governor, memory, measured release SHA and tooling SHA. Hosted
infrastructure contention is unknown.

After preparing the two release compilers, run:

```sh
npm ci
npm run build
node bench/compiler/prepare.mjs work/compiler
node bench/report.mjs --suite compiler --compiler-config work/compiler/config.json --out work/compiler/report
```

The preparation script expects the official executable in
`work/compiler/release-tools/nona` and the untouched release source build in
`work/compiler/release-source/dist/cli.js`. See the workflow for the pinned checkout,
archive and diagnostic setup. Each invocation needs a fresh inputs/output directory;
reusing an earlier directory is rejected. The compiler suite is opt-in and returns
no runtime comparison ratios; the seven default suites and their summary stay intact.

The JSON manifest records `compilers` (name, argv array, revision, kind, hash root,
optional profile enablement and overhead baseline), `cases` (name, root, cwd, entry,
flags, Node oracle argv, optional execution arguments/deadline/known stdout),
`budgets` and `repetitions`. Commands are argv arrays without a shell. The runner
uses the same entry, working directory and flags for each compiler. Only the
compiler argv, isolated cache path, diagnostic toggle and fresh `-o` destination
differ. Filesystem symlinks are rejected during identity capture; explicitly
materialize a pinned dependency snapshot when a package manager uses links.

The environment is restricted to PATH, isolated HOME/TMPDIR, C.UTF-8 locale, UTC
and NONA_CACHE_DIR. NODE_OPTIONS, NONA_CACHE and unrelated NONA settings cannot leak
into attempts. Profile enablement is explicit per diagnostic compiler. Runtime
oracles and compiled outputs run under the same controlled environment. Never
hash or publish an unrestricted inherited environment containing credentials.

Each cold attempt gets an empty, unique `NONA_CACHE_DIR`. Its immediately following
fresh-process repeated attempt retains only that directory. No cache is shared
between compilers, cases, budgets or cold/repeated pairs. Pre/post cache file
inventories show whether a timed-out seed actually populated it; retained-empty
is reported explicitly. A populated directory alone does not prove a cache hit.
Compiler order reverses between repetitions. OS filesystem caches are neither
flushed nor labelled cold: later runs can benefit from previous reads.

## Attempt and cleanup guarantees

Before launch, `started.json` records command, cwd, full controlled environment,
deadline and UTC start. The supervisor measures elapsed time with a monotonic
clock, redirects stdout/stderr directly to files, and records numeric exit status,
termination signal, timeout/interruption and peak RSS. Linux `wait4` RSS is KiB,
the largest individual process high-water mark observed while reaping; it is not
simultaneous aggregate process-tree RSS. Elapsed time includes supervision and
termination/reaping overhead. Python supervisor startup and input hashing are
outside the timed interval. Failed launches preserve an error receipt too.

Each compiler has a new session/process group. On timeout or termination the
supervisor sends TERM, waits up to 250 ms, then sends KILL. Linux subreaper
adoption plus `/proc` descendant enumeration covers ordinary descendants and
children that create a new session. It reaps the process tree even if the leader
exits first. Reaping after KILL is bounded to two seconds; an unkillable process
produces an explicit incomplete-cleanup receipt with unreaped PIDs, and prevents
further attempts. Interruption of build or executable validation also stops the
plan. SIGKILL of the entire runner or an unavailable machine cannot provide
a final receipt; the pre-launch receipt and flushed output remain partial evidence.
The [focused tests](../tests/compiler-benchmark.test.ts) exercise process cleanup,
including a detached child, on Linux.

Every attempt has a unique output directory; an output from a failed attempt is
retained as evidence and never executed. Only a successful build producing a fresh
file may run. Its exit status, signal, stdout and stderr must match a successful
Node oracle byte for byte. This makes completed builds from both compilers agree
through the same oracle; failures and observable mismatches stay visible. Timeouts
are censored observations, not timings to average with successes. Attempt records
link compiler/input hashes, cache inventories, executable hash, execution evidence
and optional trace summary. Incremental reports survive a later failed attempt.

## Diagnostic attribution

Production `inPhase` wrappers in `src/diagnostics.ts` classify errors, not time.
`module-graph` interleaves parsing, resolution, CommonJS analysis and reachability.
Diagnostic instrumentation is therefore a separate, opt-in emitted-source patch,
applied to a copy of the matching release build with
`node bench/compiler/instrument.mjs <diagnostic-checkout>`. It uses Nona's built
parser for source offsets and fails on missing or ambiguous hooks before writing
any file. Its receipt retains original/patched text and hashes, source-tree hashes
and profiling runtime hash. Keep the tooling revision, release source revision,
patch receipt and compiled diagnostic executable hash distinct.

The same patched `dist/src` is consumed by `scripts/bootstrap-selfhost.mjs --cli`.
That script replaces the native cache fingerprint function with an embedded
constant; the `cache-fingerprint` timing hook therefore applies to the source
compiler, while the native cache uses its historical constant behavior.
The profiling runtime uses only native-supported `node:fs` and `Date.now` APIs.
`NONA_PROFILE=<new-jsonl-path>` emits synchronous begin/end events with IDs and
parent IDs. Disabled hooks emit nothing. A `finally` records ends on ordinary
returns and exceptions; killed phases remain open. Millisecond wall-clock
timestamps are clamped against backward clock changes. They have limited
resolution and can still jump forward; do not interpret tiny phases as precise
CPU time. Emitting events itself costs time and I/O.

Boundaries cover CLI, compiler/frontend entry, lexer, parser, Node resolution and
package scope/metadata, CommonJS wrapper/analysis, graph loading/request discovery,
builtin reachability, runtime selection, binding, lowering, x64 code generation,
Linux/PE linking, cache fingerprint/read/write/encode/decode. Parsing and lexing
totals are separate; sum their exclusive times for a combined frontend cost.
Code generation includes runtime/prelude generation except where a nested hook
accounts for work separately. Filesystem reads outside hooked resolution and
cache operations, unhooked passes and initialization remain residual/unattributed.
Graph residual time must not be called parsing or resolution. This is a scoped
diagnostic model, not complete instruction attribution.

Trace reporting subtracts completed child intervals from each completed parent,
validates nesting/order, and retains open intervals and a truncated final record.
Only exclusive durations can be added without double counting. Incomplete parents
have no fabricated total, and startup before the CLI hook remains unmeasured.
Malformed interior records fail reporting, with the raw trace retained.

The long plan measures release, diagnostic-disabled and diagnostic-enabled variants
on both hosts. `overheads.json` compares enabled/disabled and disabled/release wall
times for the same case, budget, repetition and cache state. Ratios require verified
outputs on both sides; censored/failed pairs yield null. Report individual pairs,
order effects and variation before claiming overhead or dominant phases. A Windows
functional trace or current-development profile cannot establish historical Linux
behavior. Optimization proposals are follow-up work after matching-revision evidence.

## Publish a baseline

Artifacts are uploaded with `always()`, retained for 90 days, and named
`compiler-benchmark-<tooling-sha>-<run-attempt>`. They include original archive and
checksums, protocol/machine/tool versions, bootstrap logs, diagnostic patch,
input manifests/sources, every attempted command/output/status, execution checks,
trace files, incremental tables, overhead pairs and completeness receipt. Preserve
raw results durably before retention expires. Link the exact workflow run and
artifact IDs in a dated PERFORMANCE.md section; record measured compiler SHA,
fixture SHA and machine, plus all failures/timeouts and unresolved attribution.
Do not label an incomplete plan a measured baseline.

Before the harness's CI-triggering push, apply `full-ci` to its PR for hosted
diagnostic self-hosting validation in `compiler-benchmark`. The existing general
`self-hosting` workflow's path filters do not match this tooling-only change;
the dedicated workflow performs the matching historical diagnostic bootstrap.
No collector, GC roots or production native runtime code
changes are part of this deliverable, so it does not independently require
`gc-stress`. The commit-only worker cannot label a PR that has not been created.
Full validation and native bootstrap remain hosted. Local checks use concurrency 1.
