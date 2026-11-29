# Compiler performance measurements

This protocol belongs to [#670](https://github.com/40oleg/nona/issues/670).
The [benchmark runner](../bench/compiler/run.mjs) establishes measurement identity
and cache isolation; the [Linux supervisor](../bench/compiler/measure.py) establishes
process cleanup and attempt receipts. The report and future performance conclusions
rely on these guarantees. These tools do not change compiler optimization or runtime
benchmark results.

## Evidence status: 2026-11-29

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
distribution's license and third-party notices. The private VI Toolkit checkout
was not supplied or exercised; `proto/.tools/nona` is the binary location for
the separate reproduction recipe below.

The coordinator supplied the verified
[dated CommonJS baseline](../bench/compiler/baselines/2026-11-28-commonjs.md).
The [hosted run](https://github.com/40oleg/nona/actions/runs/46173399322)
completed **96/96** planned builds: 32 untouched-release and 64 diagnostic builds,
all with the expected executable outputs. Its
[raw artifact 15277220718](https://api.github.com/repos/40oleg/nona/actions/artifacts/15277220718)
contains machine identity, input/compiler hashes, cache inventories, timings,
RSS, executed outputs and exclusive phase traces. On the 256-package graph,
empty-cache native builds took 58.45–60.52 s versus 4.44–4.56 s for the Node-hosted
CLI; retained-cache ranges were 48.79–50.13 s and 3.37–3.54 s. Lowering and code
generation accounted for 80.45–82.92% of native traced wall time. Enabled/disabled
diagnostic-native elapsed ratios were 0.96–1.01. These are measured synthetic
results, not attribution of the VI Toolkit timeouts or a claimed optimization.

The historical failed dispatch and pre-run review state remain in the unchanged
intake receipt; the completed synthetic run supersedes their lack of hosted
evidence. The VI Toolkit checkout and probe sources are still unavailable.
Its revision, lockfile, dependency inventory, entry paths and full flags remain
unverified. The separate
[2026-11-29 public pg observation](../bench/compiler/baselines/2026-11-29-public-pg.md)
now records **48/48 attempts**: 12 native compiler timeouts at 90 s and 36
completed builds. All 36 fresh ELF programs exited 1 with identical missing-`dns`
stderr and empty stdout. All 12 completed native/source pairs agreed with each
other and diverged from Node's exit-0 PASS output. The
[hosted run](https://github.com/40oleg/nona/actions/runs/46204679101),
[compiler job](https://github.com/40oleg/nona/actions/runs/46204679101/job/141164788143)
and [public artifact metadata](https://api.github.com/repos/40oleg/nona/actions/artifacts/15291444705)
identify the retained evidence. The locked public pg graph reproduces the
release-native 90 s timeout and supplies the performance acceptance evidence
mapped below. The private VI Toolkit checkout was not exercised; these results
provide no private timing attribution or compatibility pass.

## Acceptance evidence checklist

The [2026-11-29 public pg baseline](../bench/compiler/baselines/2026-11-29-public-pg.md)
supplies #670's performance acceptance evidence, retained in the
[hosted compiler job](https://github.com/40oleg/nona/actions/runs/46204679101/job/141164788143)
and [raw artifact metadata](https://api.github.com/repos/40oleg/nona/actions/artifacts/15291444705):

- **Compiler, input and host identity:** the
  [provenance section](../bench/compiler/baselines/2026-11-29-public-pg.md#inputs-machine-and-compiler-provenance)
  pins revisions, hashes, locked dependencies, command flags and machine details.
- **Matched cold/repeated elapsed and RSS:** the
  [release measurements](../bench/compiler/baselines/2026-11-29-public-pg.md#untouched-release-compiler-measurements)
  compare both CLIs on identical inputs and record cache states, budgets and timeouts.
- **Measured phases and completed-output comparison:** the
  [diagnostic results](../bench/compiler/baselines/2026-11-29-public-pg.md#diagnostic-attribution-and-observed-overhead)
  retain exclusive phases, open spans and overhead; the
  [execution results](../bench/compiler/baselines/2026-11-29-public-pg.md#executed-output-and-compatibility)
  record exit statuses and exact native/source agreement, alongside Node divergence.
- **Representative reproducible graph and published baseline:** the
  [locked public pg fixture](../bench/compiler/fixtures/pg-load/README.md)
  reproduces the release-native 90 s timeout in the dated baseline. The
  [2026-11-28 synthetic baseline](../bench/compiler/baselines/2026-11-28-commonjs.md)
  supplies additional graph-scaling evidence with its own hosted receipts.

The private VI Toolkit reproduction below is a separate recipe, not an additional
acceptance requirement. Its unavailable inputs remain unobserved; the public
measurements imply neither private timing attribution nor a compatibility pass.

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

### Separate public pg load observation

The unchanged [load entry](../bench/compiler/fixtures/pg-load/load.cjs),
[package manifest](../bench/compiler/fixtures/pg-load/package.json) and
[exact lock](../bench/compiler/fixtures/pg-load/package-lock.json) are copied from
`tests/fixtures/postgres` in [#672](https://github.com/40oleg/nona/pull/672),
source revision `1565680f4c628ab54c974e06fe559683f721234f`. They load the real
public `pg@8.16.3` and `pg-copy-streams@7.0.0`, including the full transitive graph
pinned by that lock. This is a load probe with no connection, database service,
DNS lookup or credentials. Its explicit `require("dns")` is preserved.
See the [fixture provenance](../bench/compiler/fixtures/pg-load/README.md) for
source links and all three byte hashes.

The existing preparation script's `--pg-load` option writes a separate
`pg-config.json`; it never replaces the synthetic `config.json`. Hosted `npm ci
--include=optional --ignore-scripts --no-audit --no-fund` installs only into the
copied `work/compiler/inputs/pg-load` fixture. SHA checks before copying and after
installation reject source/lock rewrites. The runner hashes every installed
file, including metadata, into its input identity and rechecks the tree after
measurement. The artifact includes the entire installed snapshot and dependency
inventory, so a future install with changed registry availability is distinguishable.

Both unchanged release compilers build exactly that same entry with
`--target linux-x64`. The pg plan always includes independent 90 s and 300 s
observations, two empty/retained-cache pairs per compiler and budget (16 release
builds). Keeping the longer budget even if 90 s completes makes it an independent
observation, not a retry substituted for a timeout. `full-ci` or `long: true`
also reuses the existing enabled/disabled diagnostic compilers (48 pg builds).
The original long synthetic plan remains 96 attempts with its original strict
validation. All steps remain serial within the same six-hour hosted job;
exhausting that bound leaves partial evidence, not a completed pg baseline.

Node independently runs the full load entry and must exit zero with
`PASS load dns pg.Client pg-copy-streams.from` before compiler measurements.
Every successfully built fresh ELF is executed, including historically
incompatible outputs. `validated` retains strict successful Node equivalence;
`completion.ok` keeps the original acceptance of validated builds or clean
censored build timeouts. Nonzero ELF exits never become passing equivalence checks.
For this pinned historical pg plan only, `observation.json` and
`completion.evidenceOk` separately describe usable observation evidence:

- A clean compiler timeout is a censored measurement, with no successful elapsed
  ratio or output agreement claimed. Launch, interruption and cleanup failures
  remain invalid.
- A normally exited ELF with status 1, empty stdout and the specific missing-`dns`
  error can be classified as historical v0.36.0 incompatibility. This matches the
  historical runtime's missing-module behavior and was observed in every completed
  ELF in the dated public run. Full raw stderr, status and hashes are retained.
- If both compiler-produced outputs show that error, native/source agreement
  requires identical exit status and exact stdout/stderr bytes and hashes.
  No path rewriting or failure normalization is allowed. The report states both
  the observed agreement and the real Node divergence. A different result or
  discrepancy is unexpected and fails the observation evidence check.
- Node-equivalent output is reported if actually observed. No historical outcome
  is a verdict about current product compatibility or a successful VI Toolkit port.

Completed compiler elapsed times and peak RSS remain publishable separately from
ELF compatibility. The pg report labels paired native/source build elapsed ratios
as compiler measurements; they contribute no runtime ratios. Diagnostic overhead
pairs may use exact agreement on the documented old error, explicitly distinguished
from Node-equivalent pairs. Existing exclusive phase accounting, open-span handling
and diagnostic identity controls remain unchanged. Partial reports, Node oracle
output, every ELF execution result and unexpected outcomes appear in the artifact
and the workflow summary.

The [dated public pg report](../bench/compiler/baselines/2026-11-29-public-pg.md)
records the completed observation at tooling
`dc8258ebc13346aa343307eee53a664fd54bbcb8`, measured release revision
`1eaeb279fdd7305f6dff21299be4e395a6a970ac`. Its installed input digest is
`d1fee49cfa19a06a63d31d92b97134b42337ed0d8e69a8f4d5107d68dbb37233`.
The job ran on Ubuntu 24.04.5 x86-64, Intel Xeon 6975P-C, four logical CPUs and
15 GiB RAM, with Node 26.9.0. Archive 15291444705 is 399,787,789 bytes, SHA-256
`36ad390b513b21abc467cb8a7b6ead88667f6937fea9f6fc1c66faff8958b2bb`;
use its public metadata endpoint linked above, rather than an artifact download
UI URL that Pages cannot validate anonymously.

All four untouched native 90 s attempts timed out; their retained attempts still
had empty caches. The eight diagnostic native 90 s attempts also timed out.
All 24 source attempts and all 12 native 300 s attempts completed. At 300 s,
untouched native empty/retained times were 162.98–163.18 s / 55.90–58.95 s,
versus source 9.25–9.32 s / 4.96–5.04 s. The report groups peak RSS and actual
timeout counts by budget and state. Every completed ELF stopped at
`require("dns")`, exit 1, empty stdout, exact missing-module stderr; Node instead
printed `PASS load dns pg.Client pg-copy-streams.from`, exit 0, stderr empty.
`completion.complete=true` and `evidenceOk=true` coexist with `ok=false` and
`nodeEquivalent=false`; all 48 attempts remain unsuccessful under strict
equivalence, including censored timeouts.

The four complete public pg native traces (300 s) attribute 77.12–79.56% of elapsed
to lowering plus exclusive code generation, with empty-cache lexing taking
30.971–31.214 s. The eight source traces are also complete. The four interrupted
native traces (90 s) leave CLI, compile, codegen and the second lowering call
open; their completed spans cannot supply whole-build phase shares. Native
trace-enabled/disabled elapsed ratios were 1.004–1.039 at 300 s; source ratios
were 0.904–1.093 across both budgets. The dated report retains call counts,
exclusive phase ranges and individual overhead pairs. These observations are
specific to public pg on this runner; the older synthetic graph's attribution
and unavailable private VI Toolkit cause remain separate.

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
file may run. To validate, its exit status, signal, stdout and stderr must match a
successful Node oracle byte for byte. This makes validated builds from both compilers agree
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
times for the same case, budget, repetition and cache state. Synthetic ratios require
verified outputs on both sides; censored/failed pairs yield null. The separate pg
observation can additionally compare exact historical-error agreement as described
above, without changing synthetic acceptance. Report individual pairs,
order effects and variation before claiming overhead or dominant phases. A Windows
functional trace or current-development profile cannot establish historical Linux
behavior. Optimization proposals are follow-up work after matching-revision evidence.

## Publish a baseline

Artifacts are uploaded with `always()`, retained for 90 days, and named
`compiler-benchmark-<tooling-sha>-<run-attempt>`. They include original archive and
checksums, protocol/machine/tool versions, bootstrap logs, diagnostic patch,
input manifests/sources, every attempted command/output/status, execution checks,
trace files, incremental tables, overhead pairs and completeness receipt. Hidden
files within these explicit artifact paths are included so the installed input
snapshot retains npm metadata and hidden package files covered by its hash. Preserve
raw results durably before retention expires. Link the exact workflow run and
artifact IDs in a dated report under `bench/compiler/baselines/`, linked from
`PERFORMANCE.md` and this document; record measured compiler SHA,
fixture SHA and machine, plus all failures/timeouts and unresolved attribution.
Do not label an incomplete plan a measured baseline.

Before the harness's CI-triggering push, apply `full-ci` to its PR for hosted
diagnostic self-hosting validation in `compiler-benchmark`. For #670, the change
to `tests/suites.json` also matches the general `self-hosting` workflow's PR path
filters. With `full-ci`, both workflows are selected: `self-hosting` validates
the current source, while `compiler-benchmark` separately performs the matching
historical diagnostic bootstrap and enables the bounded long comparisons.
No collector, GC roots or production native runtime code changes are part of this
deliverable, so it does not independently require `gc-stress`. This implementation
stage makes no claims, commits, pushes, labels or other GitHub changes. Full
validation, native measurements and diagnostic bootstrap remain hosted.

## Targeted local validation: 2026-11-29

The prior implementation-only stage ran no installation, build, test, benchmark
or native program while another worker held the local slot. The subsequent
validation pass used the free slot with Node 26.9.0, inherited two-CPU affinity
(mask 3) and BelowNormal priority. All checks ran **sequentially**. No compiler
build, bootstrap, pg installation, native output or performance comparison ran
locally. No issue claim, commit, push, label or other GitHub change was made.

Review repaired artifact retention of hidden input files, formatted six changed
files with the existing cached Prettier 3.9.10, and clarified the unchanged
distinction between `validated` and clean censored timeouts in `completion.ok`.
The fixture's three source files remain excluded from formatting and Git newline
conversion at their exact paths.

Completed local checks:

- Syntax checks passed for all five changed JavaScript modules below.
- The selected source/unit tests passed **9/9**. They exercise fixture pins,
  separate plans, Markdown path filtering, historical-error agreement versus
  Node equivalence, deterministic synthetic inputs, cache isolation, failure
  handling and exclusive/open trace accounting. They do not import the compiler
  or run native outputs.
- Parsed workflow YAML and compared it with `HEAD`: push/dispatch settings,
  PR event types, job controls and every original synthetic step were unchanged.
  The final negative Markdown path filter and retention of hidden input files
  were checked separately.
- All three fixture files matched the Git blobs at
  `1565680f4c628ab54c974e06fe559683f721234f` byte for byte. Their SHA pins,
  formatter exclusions and Git `-text` attributes were verified.
- Prettier checked all 14 changed code, workflow and Markdown files after repairs.
- `npm run check:doc-links` initially failed because this fresh checkout lacked
  generated site includes. After the existing `site/scripts/sync-docs.mjs`
  generated 13 ignored reference files, it passed: **1,719 links in 314 documents**.
  A separate check resolved all **12 relative links** in the benchmark README,
  fixture README and dated baseline, which the main checker does not scan.
- `git diff --check` passed.

The P3 review follow-up corrected the workflow-selection description above.
Under the same local budget, a read-only check confirmed the `tests/suites.json`
path match, both `full-ci` routes and the existing final Markdown exclusion.
Prettier, `npm run check:doc-links` (1,719 links in 314 documents) and
`git diff --check` passed. This documentation correction ran no benchmark and
triggered no hosted run. The subsequent hosted receipt is recorded below;
these earlier local passes and the initial link-check failure remain historical
evidence for their recorded scope.

The source checks can be repeated without a compiler build:

```sh
node --check bench/compiler/fixture.mjs
node --check bench/compiler/prepare.mjs
node --check bench/compiler/report.mjs
node --check bench/compiler/run.mjs
node --check bench/report.mjs
node --test --test-concurrency=1 --test-name-pattern='pg fixture|pg plans|compiler workflow|historical pg|CommonJS graph is|cache plans|reports keep|censored final|trace accounting' tests/compiler-benchmark.test.ts
node site/scripts/sync-docs.mjs
npm run check:doc-links
git diff --check
```

## Hosted validation receipt: 2026-11-29

The [compiler job](https://github.com/40oleg/nona/actions/runs/46204679101/job/141164788143)
completed successfully at `dc8258ebc13346aa343307eee53a664fd54bbcb8`.
Its logs record **15/15** focused tests passed, including the Linux supervisor,
descendant cleanup, stale-output isolation and interrupted-validation checks.
The exact release archive verification, untouched source build, separate
diagnostic bootstrap and strict synthetic completeness/output check passed.
The supplied **96/96** original synthetic baseline remains unchanged evidence
for its own recorded revision and machine.

The 16 untouched native/source pg attempts and 32 diagnostic attempts are all
recorded in the [dated report](../bench/compiler/baselines/2026-11-29-public-pg.md)
and [raw artifact metadata](https://api.github.com/repos/40oleg/nona/actions/artifacts/15291444705).
The full-entry Node oracle, all 36 completed ELF execution results, native/source
comparisons, elapsed/RSS measurements, diagnostic overheads and complete/incomplete
phase traces now have hosted receipts. Observation completeness passed; Node
equivalence failed as described above. These measurements come from the hosted
job, not the local source/unit checks.

The public pg baseline supplies the performance acceptance evidence mapped above.
The private VI Toolkit checkout was not exercised; its inputs, binary placement
and original timings remain unverified, with no private timing attribution or
compatibility pass implied.
