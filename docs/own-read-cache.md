# Bounded polymorphic own-read caches (#715)

The production strategy keeps the first two shape probes and promotes a
populated read site to eight-entry capacity after three further shape
misses. The extension adds six entries outside the managed heap. Every
32 extension hits, the hot entry swaps with the first inline slot.
Fixed two, four and eight entries are available as measurement controls.
The [object-model reference](object-model.md#read-cache-invalidation-guarantees)
defines producer/consumer and invalidation guarantees.

## Reproduce

Build with `npm run build`, then run commands **serially**:

```sh
node bench/own-read-cache.mjs --paired
node bench/own-read-cache.mjs --diagnostics
node bench/awfy/fetch.mjs
node bench/own-read-cache.mjs --richards
node --test --test-concurrency=1 dist/tests/polymorphic-read-cache.test.js
```

The benchmark compiles four controls with `compile(source, {fileName,
target, propertyCache: {strategy: 2 | 4 | 8 | "adaptive", diagnostics}})`.
Diagnostics are opt-in to this compiler API; production images have no
diagnostic instructions or arrays. Each timed process visits
`1, 2, 3, 4, 5, 8, 2, 1` shapes at the **same** read site. Each phase uses
120 receivers, each read 10,000 times; all return **8,400,000**. There are
also fresh isolated processes for each of 1/2/3/4/5/8 shapes. Timing builds
take seven samples per phase; diagnostic builds take one and are never
used to infer production timings. `--paired` alternates baseline/adaptive
process order for six pairs of 1-then-3-shape phases.

The API's diagnostic stderr report uses the existing exit statistics
printer, also when combined with `callStats`. Each nonzero counter names
its cache record (including realm prefix), source script and UTF-16 member-expression offset, emitted function,
block, operation and property key. Source script metadata travels with the
operation through cross-module inlining. Compiler-generated reads fall
back to the enclosing function offset; runtime prelude reads are marked
separately. The image's `.read-site` metadata retains the full source name;
long report names keep their final 190 UTF-8 bytes to preserve event names.

- `reads` and `misses` count entry to and fallback from `rt.icGet`.
  `shapeLookup` counts actual `rt.shapeLookup` calls; these distinguish
  capacity churn from a failed inherited-node guard.
- `hit0` through `hit7` count matching shape positions, including the
  negative-slot case that still needs inherited guards. They are **shape
  matches**, not proof that an inherited read was answered without fallback.
- `evictions` counts occupied shape entries dropped from total capacity,
  including the two pre-promotion drops; `extensionAllocations` counts
  promotion. Neither counter grows storage.
- `epochChanges` counts observed epoch changes between visits to a site;
  `prototypeEpoch` counts failed epoch guards in `rt.icGet`.
  `prototypeMiss`, `unshaped`, `primitive`, `accessor`, `cell` and `generic`
  attribute cold paths/fallback reasons. Reasons can overlap and are not
  intended to sum to the number of reads. Specialized method/length paths
  may answer without entering `rt.icGet`.
- `distinct` counts at most 32 distinct shape IDs per site.
  `distinctOverflow` counts subsequent observations outside that bounded
  set, not an exact number of additional distinct shapes. Zero counters
  are omitted. The counter build adds 448 bytes/site plus report metadata;
  do not compare its file size to production.

## Windows x64 measurements, 2026-12-16

Raw samples, source identity (including a compiler-source SHA-256 fingerprint), host/Node details, checksums and per-site
counters are retained in [the measurement archive](measurements/issue-715-windows.json).
These are short local samples on the shared owner machine, not release
benchmarks. No GC stress is used for timings. The fixed-two control uses
the original 144-byte layout within this implementation.

| Shapes | Fixed 2 lookups, isolated |   Fixed 4 | Fixed 8 | Adaptive | Adaptive tail allocations |
| ------ | ------------------------: | --------: | ------: | -------: | ------------------------: |
| 1      |                         1 |         1 |       1 |        1 |                         0 |
| 2      |                         2 |         2 |       2 |        2 |                         0 |
| 3      |                 1,200,000 |         3 |       3 |        5 |                         1 |
| 4      |                 1,200,000 |         4 |       4 |        6 |                         1 |
| 5      |                 1,200,000 | 1,200,000 |       5 |        7 |                         1 |
| 8      |                 1,200,000 | 1,200,000 |       8 |       10 |                         1 |

Across the complete history sequence, fixed two performs 4,800,002 shape
lookups, fixed four 2,400,002, fixed eight 8 and adaptive 10. Adaptive
allocates once and drops two entries before promotion. The site observes
eight distinct shapes and **zero epoch changes, prototype misses and
generic fallbacks**. This establishes capacity misses as the cause of the
three-shape churn in this workload, rather than mutation invalidation.

| Production timing summary                          |   Fixed 2 |  Adaptive |
| -------------------------------------------------- | --------: | --------: |
| One shape, median of six process medians           |  7.851 ms |  4.419 ms |
| Three shapes, median of six process medians        | 15.155 ms |  4.415 ms |
| Richards, seven standard inner iterations (median) | 19.631 ms | 21.046 ms |

The paired result reduces three-shape median time by about 71%, with no
observed material monomorphic regression. Individual samples vary widely
with shared-machine load; the archive preserves them instead of claiming
release-quality precision. Richards checks pass for all strategies; fixed
four and eight medians were 23.172 and 20.425 ms. Adaptive is about 7% slower
than fixed two in this small Richards sample. This is a regression signal
to revisit in hosted measurements, not evidence of an application-wide speedup
or a statistically established slowdown on this noisy host.
All shape and return-to-two/one phases and isolated runs verified the sum.

## Storage and strategy selection

| Strategy | Read record | Method record |        Extra payload/site | Microbenchmark executable |
| -------- | ----------: | ------------: | ------------------------: | ------------------------: |
| Fixed 2  |       144 B |         272 B |                         0 |               4,882,432 B |
| Fixed 4  |       176 B |         304 B |                         0 |               4,996,096 B |
| Fixed 8  |       240 B |         368 B |                         0 |               5,222,912 B |
| Adaptive |       152 B |         280 B | 96 B only after promotion |               4,912,128 B |

Adaptive increases this executable by 29,696 bytes (0.61%), versus 113,664
bytes for fixed four and 340,480 for fixed eight. At 10,000 read sites,
fixed two needs 1,440,000 bytes, fixed four 1,760,000 and fixed eight
2,400,000. The measured adaptive build in the table used 96 extra bytes
per promoted site. The current layout uses 1,520,000 plus 104 per promoted
site, at most 2,560,000 bytes before host allocator bookkeeping. Records
and tail entries are aligned to eight bytes.

Adaptive is selected because mono/bimorphic sites allocate nothing, a hot
three-shape site stops churn after five lookups, and five/eight-shape sites
avoid fixed-four churn without charging every read site for eight entries.
It uses less payload than fixed four when fewer than 23.1% of sites
allocate an extension, and less than fixed eight below about 84.6%.
At full capacity, each adaptive site uses 16 more bytes than fixed eight
before allocator overhead. Storage persists for the lifetime of the process,
with capacity capped at eight shapes.

## Validation boundary

Windows native oracle tests cover mutations, prototype changes, accessors,
deleted/non-writable properties, typed-array prototype chains,
`Reflect.get` with another receiver, mutations during getters and `super`
getters, method calls, out-of-line storage and both GC modes. Tests also
exercise nine-shape eviction, diagnostic-set overflow and composition with
call statistics. Every 2/4/8/adaptive diagnostic layout links as PE and ELF.

**Linux native execution and Linux timing remain unverified; #715 is not
complete.** WSL is not installed on this machine. Cross-linking ELF is not
Linux runtime evidence. No Linux measurements are inferred from the Windows
archive.

The [Own-read cache validation workflow](../.github/workflows/own-read-cache.yml)
runs on relevant pull request changes and supports manual dispatch once
available on the default branch. It checks out the exact candidate SHA on
GitHub-hosted Ubuntu 24.04 and Windows, with matrix parallelism and test
concurrency both **1**. It runs the focused polymorphic and function/typed-array
native regressions, including explicit GC-stress and non-stress cases, then
the four-strategy production history/isolated/paired matrix, a separate
diagnostic matrix and the pinned Richards workload. Timing builds do not
enable GC stress or diagnostics.

Each platform uploads `own-read-cache-<os>-<source SHA>-<run>-<attempt>` for
90 days, even on failure. The artifact retains host/source identity, native
regression TAP and execution evidence, raw timing samples and checksums,
source-attributed counters, workload/image SHA-256 hashes, native images and
stdout/stderr plus exit/signal records for every benchmark process. The
Richards vendor revision is retained with the report. The
[report validator](../scripts/verify-own-read-cache.mjs) rejects incomplete
strategy/history/isolated/paired matrices, mismatched source or platform,
dirty source, invalid samples or checksums, and missing capacity diagnostics.
It also requires image/workload hashes, a pinned Richards source revision and
consistent GitHub-hosted run identity across the three reports.
Its summary compares adaptive/fixed-two times for one/three shapes and Richards.
For each workload it alternates process order over six fresh pairs and uses
the median of each process's seven timings. The hosted artifacts retain each
pair's samples.
`completeMatrix` confirms measurement coverage only. Performance acceptance
still requires review of the raw samples, the monomorphic result and any
Richards regression.

The review follow-up adds this execution path but contains **no hosted run
receipt**: the session permits a local commit and forbids pushing or opening
a PR. After the harness pushes, inspect the successful Linux and Windows
jobs and their exact source SHA, retain the reports under `docs/measurements/`
with their run/artifact links, and add Linux timing, cache-counter and Richards
tables here before approving the cross-platform criterion. A missing, failed
or partial run leaves acceptance open. Future CI pushes need `gc-stress` and
`full-ci` labels because the underlying change affects native runtime code
shared by target backends. No long/full local suites were run.
