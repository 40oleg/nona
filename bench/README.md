# Benchmarks

[`regexp-capture/`](regexp-capture/README.md) provides the opt-in hosted Linux x64
capture-cost profile for #713: pinned baseline/candidate/Node comparisons, the
unchanged log-scan loop, isolated diagnostic phases and native allocation counts.

Micro-benchmarks (`05_*` ... `18_*`), the real-world corpus (`real/`), the Are-We-Fast-Yet suite (`awfy/`), the Benchmarks Game programs (`game/`), the start-up cases (`01_hello.js`, `startup/`) and the HTTP server cases (`http/`) behind [`PERFORMANCE.md`](../PERFORMANCE.md).

[`cpp/`](cpp/README.md) holds the separate comparison of Nona with optimized C++ (#401): matched arithmetic, call and UTF-16 string kernels, its own build, assembly check and runner. The current results are in [docs/perf-cpp.md](../docs/perf-cpp.md) (2026-10-20).

[`compiler/`](compiler/) holds the opt-in CommonJS compiler comparison (#670).
It measures untouched native and Node-hosted release CLIs, isolated cold/repeated
compiler caches, bounded attempts and separately labelled diagnostic builds.
See [compiler performance](../docs/compiler-performance.md) for guarantees,
historical input provenance, hosted execution, raw artifacts and evidence gaps.
The [2026-11-28 measured baseline](compiler/baselines/2026-11-28-commonjs.md)
records 96/96 completed synthetic builds with run and raw artifact links.
The separate [2026-11-29 public pg observation](compiler/baselines/2026-11-29-public-pg.md)
records 48/48 attempts using the unchanged #672 fixture and lock:
12 native 90 s timeouts and 36 completed builds. Every fresh ELF exited 1 with
the same missing-`dns` error; completed native/source pairs agreed with each other
and diverged from the successful Node oracle. The report links the
[hosted run](https://github.com/40oleg/nona/actions/runs/46204679101) with archive `15291444705`,
and separates compiler elapsed/RSS, cache states, complete/incomplete phase traces
and diagnostic overhead from compatibility. The locked public graph reproduces
the release-native 90 s timeout and supplies the
[performance acceptance evidence](../docs/compiler-performance.md#acceptance-evidence-checklist).
The private VI Toolkit checkout was not exercised; its separate reproduction
recipe is not an acceptance requirement, and no private timing attribution or
compatibility pass is implied.
The original synthetic graph has an eight-package smoke size (29 files, 3,830
bytes) and a provisional 256-package scaling size (773 files, 116,700 bytes).
It exercises package exports/self-reference, shared JSON, subpath imports,
optional resolution misses and a CommonJS cycle; it has no third-party dependency.
The larger size is not yet calibrated against VI Toolkit's unavailable graph.

## Focused call-cost matrix (#716)

[`calls/`](calls/) generates independent, checksum-checked programs to separate
inherited lookup, nested method dispatch, caller argument staging, receiver setup
and frame costs. The [investigation record](../docs/call-performance.md) explains
the matrix, baseline and attribution limits. The acceptance workloads
`14_calls.js` and `15_classes.js` are reused without modification.

```sh
npm ci
npm run build
node --test --test-concurrency=1 bench/calls/calls.test.mjs bench/calls/measurement-plan.test.mjs bench/calls/trace-report.test.mjs
# Small local correctness check; no performance claim:
node bench/calls/run.mjs --smoke --only shared-1,nested-3,getter-call --out work/calls-smoke
# Substantial measurements belong on a GitHub-hosted runner:
node bench/calls/run.mjs --out work/calls-baseline --runs 10 --builds 5 --iterations 1000000 --scale 0.1
# Separate Linux-only diagnostic pass; requires qemu-x86_64:
node bench/calls/trace.mjs --out work/calls-trace --iterations 30
```

Use a new output directory each time. The timing runner accepts `--only` with
comma-separated matrix IDs (or `14_calls,15_classes`) and `--node-only` for an
oracle-only run. `--iterations` controls focused cases; `--scale` controls only
the unchanged acceptance workloads. `--smoke` uses 30 focused iterations,
`SCALE=0.00003`, one retained run and one retained build per cache condition.
It still compiles ordinary executables; select only a few cases on the owner's PC.
Every process and build runs sequentially, with no harness worker pool.

The hosted comparison uses one runner per OS. Running an entire revision first
left about 18 minutes between the starts of the two Linux measurements in run 50374658261. Even unchanged Node controls crossed the regression threshold.
To reduce sensitivity to drift, the candidate driver now accepts
`--before <built-checkout> --before-out <baseline-directory>` alongside
`--out <candidate-directory>`. It runs each build or runtime sample on both
revisions consecutively. Within each case the first pair runs baseline then
candidate, the next runs candidate then baseline, and the order keeps alternating
through both cache conditions, warm-ups and timed runs. Each runtime goes first
on each revision for five of its ten retained pairs. No measurements are retried
or selected by timing. Frequency, thermal state and OS caches remain uncontrolled.

Each checkout supplies its own CLI, compiler, working directory and acceptance
scripts. The driver generates identical focused inputs and checks input hashes
before running either side. Build outputs and disk caches stay separate.
Each receipt identifies its own revision, package and compiler, plus the shared
driver commit and file hashes. In paired runs each raw sample records a zero-based
`pair` within its case and `position` within that pair.

The default protocol takes ten samples per runtime after a discarded pair,
alternating the Node/Nona order between pairs. It checks every exit status,
numeric checksum and observable getter count against Node and an independent
expected value. It retains all loop metrics plus whole-process wall time and RSS
where supported by `bench/lib/measure.mjs`, using `bench/lib/stats.mjs` for
medians and interpolated quartiles. Each new process has a fresh JIT; this is a
fresh-process loop measurement, not a warmed long-lived Node server.

Compile measurements use five fresh Node processes per cache condition after an
excluded build. `disabled` sets `NONA_CACHE=0` (runtime generation included);
`warm` uses a fresh per-case `NONA_CACHE_DIR`, seeded by its excluded build.
Every build includes Node startup, compilation, linking and writing the binary.
There is no source/optimized-module cache here. OS page caches are uncontrolled;
“disabled” does not mean a cold disk or reboot. Compiler options are only
`--target <host-x64>`; the runner clears `NONA_NO_INLINE`, diagnostic map variables
and `NODE_OPTIONS`, and never enables call statistics, coverage or GC stress for
timings. Runtime `CALL_TARGET` is fixed to the primary indirect body; the unit
oracle also checks the alternate selection.

`environment.json`, `samples.jsonl` and `summary.json` retain the full source
commit, dirty status/diff, machine/runtime versions, compiler/source checksums,
effective protocol, each raw run/build sample including discarded warm-ups,
per-input SHA-256 and repeated compile summaries. Each case retains its generated
input (or a copy of the acceptance input) and executable with size and SHA-256.
Text size means executable `PT_LOAD` file bytes on ELF; on PE the report gives
`.text` virtual bytes and padded file bytes separately. Compare like definitions
within each host. A failed or interrupted run must not be reported as complete.

`trace.mjs` uses separate, cache-disabled builds with zero-byte map labels and
ordinary inlining, never `--call-stats`. It records lookup misses and bypasses, method
eligibility fallbacks and existing code-identity guard misses **per source site**,
with raw QEMU logs, executable/input/map hashes, source-function offsets,
assembly, commands, versions and results. The default selection includes nested
dispatch at one/two/three/five targets, a shared-body control, getter controls and
a bound-method fallback. `--only` selects other matrix cases. Both QEMU runs use
only `PATH=/usr/bin:/bin`, `LC_ALL=C` and the empty `CALL_TARGET`. This bounds
unrelated work when the arity fixtures initialize `process.env`. The trace
summary and each run record the environment. Ordinary timed runs retain their
existing protocol.

For arity diagnostics on QEMU 8.2, importing the process API alone can exhaust
the log budget before the first user call. The runner uses `-dfilter` on both
builds. It includes every mapped event and every possible translation block
start up to 7,680 bytes before it. QEMU filters [disassembly](https://github.com/qemu/qemu/blob/v8.2.2/accel/tcg/translator.c)
and [execution](https://github.com/qemu/qemu/blob/v8.2.2/accel/tcg/cpu-exec.c)
by block start. The [512-instruction bound](https://github.com/qemu/qemu/blob/v8.2.2/include/tcg/tcg.h)
and 15-byte x86 instruction limit cover events inside a block. The recorded
command retains the merged ranges. Execution counts describe logged blocks
only. Per-site counts retain all lookup, method and guard events. Other QEMU
versions and non-arity fixtures use the full trace.

Each run is limited
to 30 seconds and approximately 64 MiB of trace (checked every 100 ms); iteration
count is restricted to 1..300. QEMU wall time is never a baseline metric. This
reader accepts instruction disassembly and QEMU's `OBJD-T` byte fallback. The
fallback supplies the consecutive bytes of each translation block; the reader
counts mapped instruction-boundary labels within its half-open address range in
execution order. Missing blocks, empty/malformed byte payloads and mixed formats
fail explicitly. Trace summaries record the reader's SHA-256. A replay can recover
counts from an already retained byte trace without running the program again.
It is a bounded fixture diagnostic, independent of profiler #743.

To report a retained before/after trace pair without rerunning programs:

```sh
node bench/calls/report-traces.mjs work/calls-trace-before work/calls-trace-after work/calls-comparison
```

This requires complete matrices with matching inputs, iterations, machine, Node,
QEMU and reader digest. `traces.json` and `traces.md` preserve each build's user
sites separately, including setup and zero-entry sites. Lookup cache-fill misses,
bypasses, slow lookups, method eligibility fallbacks and code-identity misses have
separate columns. Site IDs are local to a build; numeric suffixes must not be used
to join sites across compilers. Partial receipts fail instead of producing a report.

The [`call-benchmark` workflow](../.github/workflows/call-benchmark.yml) runs the
matrix on GitHub-hosted Ubuntu x64 and Windows x64, with `max-parallel: 1` and
Node 26.9.0. Linux additionally collects traces using the current reader and trace
runner for both compilers, leaving baseline compiler sources unchanged. Timing
comparison runs before tracing, and both diagnostic passes run independently even
when the comparison or the other pass fails. It uploads raw evidence for
90 days even on failure. The harness's next relevant push to `nona/issue-716`
starts this workflow, including before a PR exists. PR triggers remain enabled;
manual dispatch requires the workflow to be registered on the default branch.
Retain the run URL and artifact digest in the investigation record. Preparing
the workflow locally does not supply a hosted receipt; see the recorded
[startup blocker](../docs/call-performance.md#review-follow-up-hosted-startup-blocker-2026-12-16).

## The report (`report.mjs`)

```
npm run build
node bench/real/fetch.mjs      # acorn, marked, lodash, prettier (pinned versions)
node bench/awfy/fetch.mjs      # Are-We-Fast-Yet JavaScript benchmarks (pinned commit)
node bench/report.mjs [--suite startup,corpus,micro,real,awfy,game,profile] [--runs 10] [--scale 0.1] [--runtimes node,deno,bun,nona] [--only 05,06] [--out bench/results]
```

`report.mjs` regenerates every table of the current `PERFORMANCE.md` section: it builds each program with `dist/cli.js`, runs it `--runs` times per runtime after one untimed warm-up run, and prints Markdown tables with the median and the interquartile range, the Nona/Node ratio (≈ marks ratios within ×1.5, the noise of a shared machine) and a summary with the geometric mean per category. Raw runs go to `bench/results/<suite>.json` (git-ignored), the tables to `bench/results/<suite>.md`.

- `startup`: hello world and `startup/lodash-hello.mjs` with [hyperfine](https://github.com/sharkdp/hyperfine) when installed (30 runs after 5 warm-ups, `--startup-runs`), executable size, build time (median of 3 builds) and peak RSS; `bun build --compile` when Bun is installed.
- `corpus`: ten programs of [`programs/`](../programs/), whole-process time.
- `micro`: the `05_*`–`18_*` scripts (per-phase timings from the scripts' JSON lines; labels and categories in `lib/metrics.mjs`).
- `real`: `real/*.mjs|js` (acorn, marked, lodash, Prettier, the `log-scan` case of #387–#389 and a 20 MB JSON file); `--real-scale` sets their SCALE (default 1).
- `awfy`: the 14 Are-We-Fast-Yet benchmarks through `awfy/awfy.js`, `--iterations` (default 10) timed iterations per process with the suite's standard inner-iteration counts; first iteration and steady state (median of iterations 4–n) are reported, with the per-iteration warm-up curve.
- `game`: the nine programs of `game/` with their sizes in `report.mjs`, whole-process time and md5 of stdout compared between runtimes; `fasta` output (N = 250 000) is generated once into `build/`.
- `profile`: instruction counts and routine profiles of selected cases, Nona under QEMU (`scripts/profile-runtime.mjs`) and Node.js under callgrind (Linux x64; needs `qemu-x86_64`, `objdump` and `valgrind`).
- `compiler` (opt-in): `node bench/report.mjs --suite compiler --compiler-config work/compiler/config.json --out work/compiler/report`. Prepare matching compilers and inputs with [the dedicated hosted workflow](../.github/workflows/compiler-benchmark.yml); the runner rejects reused result directories. This suite reports every build attempt and execution check separately, contributes no runtime ratios, and is excluded from the seven default suites.

Every program prints or produces something that is compared between runtimes (the `check` value of the scripts' JSON line, the verified result of the Are-We-Fast-Yet harness, the md5 of stdout for whole programs); a mismatch or a program Nona cannot build is listed under the table, never dropped.

Third-party code is not kept in the repository: `real/fetch.mjs` unpacks pinned npm packages into `real/vendor/`, `awfy/fetch.mjs` makes a sparse, shallow clone of [smarr/are-we-fast-yet](https://github.com/smarr/are-we-fast-yet) at a pinned commit into `awfy/vendor/` together with its `LICENSE.md` (MIT for the SOM-derived benchmarks, Sun's terms for Richards and DeltaBlue, Apache 2.0 for Havlak). The `game/` programs were written for this repository after the problem descriptions of the [Computer Language Benchmarks Game](https://benchmarksgame-team.pages.debian.net/benchmarksgame/) and are MIT like the rest of Nona; their outputs match the game's expected outputs for the sizes it publishes (n-body 1000, fannkuch-redux 7, spectral-norm 100, binary-trees 10, k-nucleotide and regex-redux on fasta 1000). N and INPUT come from the environment because Nona's `process.argv` has no script path.

## Running the older scripts (`run.mjs`)

```
npm run build
node bench/run.mjs [--scale 0.1] [--runs 3] [--timeout 600] [--only 05,06] [--runtimes node,nona] [--real]
```

- Every script reads `SCALE` from the environment: the problem size is `SCALE` times the size named in the script (1M elements, 10M calls, ...). `--scale 0.1` gives the N = 100 000 used in the tables for arrays, objects, Map/Set, calls and classes.
- `run.mjs` builds each script with `dist/cli.js`, runs it `--runs` times per runtime and prints one JSON line per run (wall time, the script's own per-phase timings in `metrics`, peak RSS on Linux). Every script prints a `check` value; it must be identical on every runtime.
- `--runtimes` defaults to `node,deno,bun,nona`; runtimes that are not installed are skipped.
- `--real` runs `real/` instead (run `node bench/real/fetch.mjs` first). HTTP cases are described in `http/`.

## Protocol for a release update

1. Build the release commit (`npm ci && npm run build`) and note the commit hash, the OS, the CPU and the Node.js version (`report.mjs` prints them as its first line).
2. Close other programs. If the machine is shared, say so next to the table: differences of about x1.5 or less are noise (the tables mark them ≈).
3. Run `node bench/report.mjs` (all suites, 10 runs; the real programs and the Benchmarks Game with `--runs 5` keep a Nona run under a minute) with Deno and Bun installed when possible; `bench/http/run.sh` for the HTTP table. One full pass takes about 40 minutes on the reference VM.
4. Compare the `check` values and output hashes of the runtimes (the report lists mismatches under each table); a mismatch is a correctness bug, not a performance result.
5. Update `PERFORMANCE.md`: a new dated section at the top with the version, commit, machine and runtime versions, the summary table (`bench/results/summary.md`) and the per-suite tables (`bench/results/<suite>.md`); mark the section it replaces _superseded_. Update the figures in `README.md`, `README.ru.md` and the site's translated performance pages.

## HTTP server (`http/run.sh`)

```
npm run build
bench/http/run.sh                                  # load.c, 1/32/256 connections, 5 runs of 3 s
GEN=wrk WRK=/path/to/wrk RUNS=5 SECS=3 bench/http/run.sh
CONNS="32" SERVER_CPU=4 CLIENT_CPU=5 GEN=load bench/http/run.sh
```

One command reproduces every row of the HTTP tables of `PERFORMANCE.md`: it
builds `http/server.mjs` for `linux-x64`, runs it and the same file under
Node.js pinned to `SERVER_CPU`, drives each of the six cases (hello, json,
headers, close, upload16k, big64k) from `CLIENT_CPU` after a `WARM`-second
warm-up, `RUNS` times for `SECS` seconds, and prints the machine (kernel,
CPU model, governor), the Node.js and Nona versions and one table per
connection count with the median and min–max of the requests per second, the
median p99 latency, the Nona / Node ratio and the servers' RSS. `GEN` selects
the load generator: `load` (`http/load.c`, compiled with `gcc`; the
dependency-free default), `wrk` or `autocannon`. `oha` and `bombardier`
are not wired in. `http/profile.sh CASE` counts instructions per request under
QEMU, which does not depend on the machine's noise.

Windows: the script needs a POSIX shell, `taskset`, `gcc` and the Linux
target, so on Windows run it inside WSL2 (that is how the tables were made: a
Linux Node.js 22 binary and `wrk` built inside the same WSL2 instance). The
native PE server can be driven by `http/client.mjs` (Node.js), which is slower
than the servers, so it is a correctness check, not a throughput
measurement; no Windows load generator is part of the repository.

## HTTP soak test (`scripts/http-soak.mjs`)

Load commands below belong on GitHub-hosted runners under the current owner
constraints. On the owner's PC use only
`node --test --test-concurrency=1 scripts/http-soak.test.mjs` at inherited
below-normal priority. The separate `http-soak-control.yml` workflow runs short
Node integration/failure fixtures on hosted Windows/Linux, with no native build.
Those fixtures skip on local/self-hosted machines and retain failure evidence.
A Node control or short smoke cannot establish native three-hour acceptance;
the full native baseline still waits for #601, #602 and #615.

```
npm run build
npm run soak:http -- --smoke              # 5 minutes
npm run soak:http                          # 3 hours (180 minutes)
NONA_SOAK_MINUTES=60 npm run soak:http    # custom duration
```

Long-duration health test: runs for 3 hours (or less with `NONA_SOAK_MINUTES`)
under steady load with 32 concurrent connections (customizable with
`NONA_SOAK_CONNECTIONS`), sampling memory, handles and latency every minute.
Checks that RSS growth is within 10%, p99 latency is stable, handles return to
baseline, and no crashes or failed requests occur. See `docs/network.md` for
details and the GitHub Actions workflow in `.github/workflows/http-soak.yml`.

## Profiling

`node scripts/profile-runtime.mjs <script> [--scale s] [--group]` runs a script compiled for Linux x64 under QEMU's execution trace and prints how many instructions each runtime routine and compiled function executed (Linux x64 host; needs `qemu-user` and `binutils`). The trace takes about 20 bytes per instruction, so keep profiled runs to a few hundred million instructions. [docs/simd.md](../docs/simd.md) describes the method and shows results.

## Known limitations

- `12_fs.mjs` writes to `/tmp` and fails on Windows.
- `01_hello.js` is measured by the startup table (`report.mjs --suite startup`, hyperfine), not by `run.mjs`.
- Peak RSS is only available on Linux, where it is read from `/usr/bin/time` (GNU time).
- Nona executables cannot run under valgrind (the frame prologue probes the pages of a large frame before moving RSP); `profile` uses QEMU for Nona and callgrind for Node.js.
- Deno cannot import lodash's CommonJS `lodash.js` (no default export without a `"type"` in its package.json): the lodash rows have no Deno column.
