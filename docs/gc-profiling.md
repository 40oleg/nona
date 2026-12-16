# Opt-in collection profiling

Compile with `CompileOptions.gcProfile: path` or `--gc-profile <path>`:

```sh
node dist/cli.js build bench/09_gc.js -o work/gc.exe --gc-profile work/gc.bin
# Run the resulting native executable, then:
node scripts/gc-profile-report.mjs work/gc.bin > work/gc-report.json
```

The output parent directory must exist. The CLI embeds an absolute path; an API
caller may supply a path relative to the executable's working directory. Each
run replaces that file at exit. Use separate paths for concurrent processes.
Paths are stored as UTF-16, including non-ASCII names. Empty paths and embedded
NULs are rejected. This is a diagnostic build option, not a JavaScript API.

The compiler and runtime establish the contract below; the offline reporter and
profile consumers rely on it. [Native composition tests](../tests/gc-profile.test.ts)
check byte accounting, deterministic clocks, lazy/eager sweeping, overflow,
exit behavior, report parsing and cache isolation. Hosted `full-ci` and
`gc-stress` validation is required before merging, including all native platforms.
Local focused Windows checks cannot establish Linux, macOS, BSD or ARM64 timing
and file-output behavior.

## Scope and byte definition

Version 1 measures completed collections of the main agent's heap, including
all its realms. Test262 worker agents have separate heaps and are excluded.
It reports collection count, each collection's duration and phases, managed
bytes before/after collection and bytes reclaimed. It also records each chunk
sweep performed outside collection, associated with the current GC epoch.

For every allocated managed block, bytes mean `align16(requested payload + 40)`:
the requested payload plus its heap header, rounded up to 16 bytes. `beforeBytes`
includes the previous collection's survivors and subsequent allocations, even
if unreachable now. It excludes blocks already found dead in an earlier epoch
and awaiting delayed sweeping. `afterBytes` is the collector's `markedBytes`,
using the same aligned-request definition. `reclaimedBytes = beforeBytes -
afterBytes` describes logical reclamation, not an RSS reduction or bytes returned
to the OS. Unreachable chunk cells may remain physically unswept.

The profiler walks the carved chunk cells and active large blocks **before** the
first timestamp. This avoids mixing the allocator's size-class/mapping charges
in `rt.liveBytes` with marking's aligned-request accounting. The walk is outside
the measured pause and does not allocate, mark or free objects. Its cost and
cache effects still contribute to enabled program overhead.

Size-class slack, unused chunk space, cached large mappings, allocator tables,
profiler memory and externally owned storage are outside these byte fields.
Managed backing blocks count once as blocks, regardless of the number of views.
Unmanaged side tables, generator stack mappings and externally owned backing
stores are not counted. `reservedBytes` and `externallyOwnedBytes` in the report
are `null` (unmeasured), never inferred from live bytes. Allocation-kind/site
attribution, allocation latency and survival/storage analysis belong to step 2
of [#722](https://github.com/40oleg/nona/issues/722). Reproducible hosted workload
profiles, disabled size/overhead measurements and any conclusion about generations
or incremental sweeping belong to step 3; this feature supplies no such conclusion.

## Clock and boundaries

The runtime reuses `QueryPerformanceCounter` and `QueryPerformanceFrequency`
through the existing native platform adapters. Windows uses QPC ticks; the
POSIX adapters expose their monotonic clock through this ABI. Frequency is
queried once at `rt.init` and cached as ticks per second. Events retain raw
integer ticks; the reporter converts differences to nanoseconds using that
frequency. These are elapsed wall-clock durations, so OS descheduling is included.
Clock failures are counted; durations and pause statistics become `null` rather
than plausible but invalid measurements. Non-monotonic boundaries are invalid too.

Collection timing has six timestamps and five non-overlapping intervals:

| Field                | Boundary                                                                                                                                                |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rootMarkNs`         | After the pre-scan, immediately before collection count/epoch setup, through precise root discovery, strong tracing and ephemeron-triggered marking.    |
| `weakProcessingNs`   | Pending ephemeron bookkeeping release and pruning dead weak entries after marking completes. Weak-reference tracing itself is in root/mark.             |
| `largeBlockNs`       | `rt.gcSweepLarge`, including freeing side tables and releasing/caching dead large mappings.                                                             |
| `sweepPreparationNs` | Installing the free-block hook and `rt.gcPrepareSweep`: rebuilding unswept lists, eagerly sweeping generator classes and, under GC stress, all classes. |
| `finishNs`           | Installing live counts, invalidating caches, updating the next threshold and clearing the safepoint request.                                            |

`durationNs` spans all five intervals, ending before event copying or output.
Their sum equals the total, subject only to floating-point conversion rounding.
Timestamp-call and boundary-instrumentation costs are included; no overhead
subtraction is attempted. Per-collection record setup, the heap pre-scan and
record copying are excluded. Frequency lookup is outside collection timing.

A delayed-sweep event brackets one `rt.sweepChunk`, including class lookup,
destructors, cell-list work and GC-stress poisoning if applicable. Sweeps inside
collection are included only in `sweepPreparationNs`; they do not produce delayed
events. Delayed events have their own count and duration distribution, never
enter pause percentiles. They measure sweep work, **not** complete allocation
latency. Allocation zeroing, page mapping and non-sweep allocation work remain
unmeasured in this step.

## Bounded capture and exit behavior

Profiling uses static unmanaged image storage: 4,096 shared event slots of
80 bytes (327,680 bytes), an 80-byte header, two 80-byte scratch records, small
state and read-only path/footer/warning metadata. There is no managed allocation
or buffer growth. The first 4,096 collection/delayed-sweep events are retained in
completion order; every later event increments `droppedSamples`. Counts continue
after overflow. No formatting, sorting, symbol resolution or file I/O runs in
the timed regions. Enabled costs include the pre-scan, clocks, boundary checks
and record copies; they have not yet been benchmarked.

With the option absent, the compiler emits none of this instrumentation, storage,
metadata, exit adapter or profiler-only imports. Both in-memory runtime images
and persistent image-cache fingerprints include the configuration and output
path, preventing enabled/disabled or different-path contamination.

The native writer composes with `rt.exitHook` (including coverage), and runs
once before disposal on normal completion, `process.exit`, `process.exitCode`,
reported uncaught errors and `rt.fail`. It saves explicit exit status, never
changes program stdout and never calls `rt.fail` on an I/O error. Open, failed
write, short write and close errors cause a best-effort stderr warning and retain
the program's original exit status. Call statistics can be enabled alongside
profiling and coverage. Raw FFI process termination, aborts, fatal OS signals and
forced termination do not guarantee any output.

The completion footer means every write was accepted in full; it is not an
fsync/durability guarantee. A missing file, truncated header, missing footer or
wrong length is incomplete evidence. Failed/short writes are not retried. An
exit during collection sets `interruptedCollection`; the partial collection
has no completed event and is excluded from `collectionCount`.

## Binary event format: version 1

All words are unsigned 64-bit little-endian; offsets are bytes. The header is
80 bytes followed by `recordedEvents` records and the eight ASCII bytes
`GCPEND01`. The version is part of the eight ASCII magic bytes `NONAGCP1`.

| Header offset | Meaning                                                |
| ------------- | ------------------------------------------------------ |
| 0             | Magic/version `NONAGCP1`.                              |
| 8             | Cached ticks per second.                               |
| 16            | Total completed collections, including dropped events. |
| 24            | Total delayed chunk sweeps, including dropped events.  |
| 32            | Recorded events, at most 4,096.                        |
| 40            | Dropped events (collections and sweeps combined).      |
| 48            | Failed clock calls, including frequency lookup.        |
| 56            | Capacity, 4,096.                                       |
| 64            | Record size, 80.                                       |
| 72            | Collection active at exit: 0 or 1.                     |

| Record offset  | Meaning                                                                                |
| -------------- | -------------------------------------------------------------------------------------- |
| 0              | Kind: 1 = collection, 2 = delayed chunk sweep.                                         |
| 8              | GC epoch (the collector's actual epoch; not a collection index).                       |
| 16, 24         | Before/after managed bytes (zero for delayed sweep).                                   |
| 32             | Start tick.                                                                            |
| 40, 48, 56, 64 | Root/mark, weak, large-block and sweep-preparation end ticks (zero for delayed sweep). |
| 72             | End tick.                                                                              |

Readers must check version/layout, counts, length, completion marker and clock
validity. Never treat a truncated file or overflowed prefix as a complete run.

## Reporter and percentile accuracy

`scripts/gc-profile-report.mjs` emits a JSON object with
`schema: "nona.gc-profile.report"`, `version: 1`, `timeUnit: "ns"`, counts,
completeness/overflow/clock flags, `collections`, `delayedSweeps`,
`pauseStatisticsNs` and `delayedSweepStatisticsNs`. Each collection includes
before/after/reclaimed byte fields, total duration and the five phase durations.
Raw ticks, epochs and frequency are decimal strings to preserve integer precision.
Byte fields/counts are exact JSON integers; values beyond the safe range are rejected.

Percentiles use nearest rank (`ceil(p * N)`, one-based), sorted offline; max is
the largest duration. With no collections: `collectionCount` is 0, `collections`
is empty, and p50/p95/p99/max are all `null`. There are no fabricated collection
events. With overflow, statistics describe only retained prefix events and may
be biased; they are not estimates with a known confidence bound.

`percentileAccuracy` is `exact-recorded-ticks`, `retained-prefix-only`,
`incomplete-output`, `interrupted-collection` or `invalid-clock`. “Exact” refers
to the nearest-rank calculation over all recorded clock ticks, not physical
nanosecond accuracy. Clock granularity, scheduling, instrumentation overhead and
floating-point conversion still limit timing accuracy. Invalid events have null
durations and are omitted from statistics; `invalidTimings` counts them.

On truncated output with an intact header, the reporter retains whole records
and sets `outputComplete: false`; its CLI exits 1. Invalid headers, versions,
layouts and inconsistent counts are rejected with a stderr error and status 1.
Overflow alone does not cause CLI failure: inspect the explicit accuracy fields.
