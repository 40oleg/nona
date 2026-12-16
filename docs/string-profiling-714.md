# String workload profiling for #714

This is the step 1 experiment for [#714](https://github.com/40oleg/nona/issues/714).
It adds measurement infrastructure without optimizing production strings or
RegExp. The baseline is current `main` at
`f7839e01ce0512689c2cb5dd7b576f01d5ac5e7c`, independently of the unmerged
[#713 / PR #755](https://github.com/40oleg/nona/pull/755).

## Evidence status

**Hosted measurements and measured optimization priorities are pending.** This
task allows a local commit but forbids pushing or opening a PR. The new workflow
therefore cannot run during implementation. The harness must publish the branch,
run the scoped PR workflow and record its run URL, raw artifact URL/ID and digest
here before selecting step 2's optimization. No local timing substitutes for
hosted evidence; no new speedup or acceptance claim is made.

The preceding release gate was checked on 2026-12-16: the non-draft
[v0.38.0 release](https://github.com/40oleg/nona/releases/tag/v0.38.0) is published,
[release run 49733587336](https://github.com/40oleg/nona/actions/runs/49733587336)
succeeded at its exact tag commit `f7839e01`, all eight archives and `SHA256SUMS`
are uploaded and nonempty, and milestone 33 is closed with zero open issues.
v0.39.0 (milestone 34) is the current open release and contains #714. The issue
timeline contains no resolving PR. Its current harness plan and recent
`issue-714.log`/`nona.log` activity identify this as its active implementation;
existing worker labels are preserved.

## Reproduction and pins

The [hosted workflow](../.github/workflows/string-profile.yml) admits only the
owner's same-repository `nona/issue-714` PR, or manual dispatch on that branch.
Its `pull_request` trigger permits the initial experiment before merge. One
Ubuntu 24.04 Linux x64 runner uses Node **26.9.0**, sequential child processes,
the pinned baseline and a separate checkout of the exact PR head. Permissions
are read-only; partial evidence uploads even on failure.

```sh
cd baseline
npm ci --no-audit --no-fund
npm run build
cd ../candidate
npm ci --no-audit --no-fund
npm run build
node --test --test-concurrency=1 dist/tests/string-profile.test.js dist/tests/suites.test.js
node bench/real/fetch.mjs
node scripts/string-profile.mjs --baseline-root ../baseline --out work/string-profile --runs 10
```

The runner rejects local/self-hosted full experiments, reused output directories,
dirty baseline compiler sources, source-SHA mismatches, floating references and
fewer than ten measured runs. `--baseline-sha` accepts an explicit full SHA for
the later integrated comparison; retain this initial independent baseline.

Lodash **4.17.21** and Marked **12.0.2** are pinned by
[`fetch.mjs`](../bench/real/fetch.mjs). The manifest records entry-file SHA-256
hashes, both commits, workload hashes, runtime/OS/CPU, memory and run settings.
Node and Nona consume identical library/workload files. Original workloads are
checked against their pinned Git source before running.

## Timing and correctness protocol

| Case                | Work at `SCALE=1`                               | Timed boundary                                               |
| ------------------- | ----------------------------------------------- | ------------------------------------------------------------ |
| `camelCase`         | 50,000 calls on `u.name + " " + u.city`         | Original argument concatenation, helper and `.length` sum    |
| `kebabCase`         | 50,000 calls on `u.city + "_" + u.id`           | Original argument concatenation, helper and `.length` sum    |
| `capitalize`        | 50,000 calls on `u.name`                        | Helper and `.length` sum                                     |
| `marked-lex`        | Five lexes of the original 200-section document | `marked.lexer(doc)` only                                     |
| `marked-parse`      | Five renders of prebuilt tokens                 | `marked.parser(tokens)` only                                 |
| `replaceAll`        | Original 200,000-line generated log             | One plain `replaceAll("request ", "req#")`                   |
| `lodash-original`   | Unchanged original script                       | Process and all original JSON phases                         |
| `marked-original`   | Unchanged original script                       | Process, first parse and five parses                         |
| `log-scan-original` | Unchanged original script                       | Process and all original JSON phases, including `replaceAll` |

The Lodash generator preserves all six advances of the original floating-point
LCG per record, including scores. `Math.imul` would change inputs. User objects
are built outside the helper interval. Markdown section count does not shrink
with SCALE, matching the original. Token preparation is outside both isolated
intervals. Lexing renders once afterward to retain the HTML-length checksum.

Each runtime/case gets one process warm-up and at least ten measured fresh
processes at `SCALE=1`, alternating Node/baseline order. These are process
warm-ups, consistent with the release protocol; original call counts are not
extended with in-process warm-up loops. `performance.now()` provides phase
milliseconds; GNU time provides whole-process elapsed time and peak RSS in KiB.
The latter includes setup; its elapsed clock has centisecond precision, so use
phase measurements for short helper comparisons. Reports retain median,
interpolated Q1/Q3, min/max and every sample. All warm-up/sample checksums must
match Node. Instrumented timings never enter these tables.

Separate `VERIFY=1` processes compare **complete values**: all 150,000 original
helper strings, Marked tokens/direct HTML/HTML from prebuilt tokens and the
complete plain-string replacement output. Lengths also validate isolated timing
checksums. Cases cover mixed case, punctuation, Cyrillic, non-BMP letters,
combining marks, empty strings, final sigma, İ, ß, emoji and a lone surrogate.
Replacement receipts cover dollar patterns, callbacks, reentrant callbacks,
zero-length Unicode/ordinary matches, receiver/replacement coercion and custom
`exec`/getters. Observable event order must match Node. The diagnostic compiler
must pass the same full receipts. Existing generic semantics tests remain the
broader production contract.

## Attribution and its limits

[`string-profile-instrument.mjs`](../scripts/string-profile-instrument.mjs)
copies a built compiler to its checkout's ignored `work/` directory and patches
only that copy. Unique exact anchors reject drift. No instrumentation is added
to production runtime sources. Timing executables are built and measured before
creating the diagnostic compiler. Its separate native snapshot helper leaves
the ordinary fixed-size heap snapshot API intact.

| Counters                                                                                                                            | Meaning                                                                                                                                                                                                            |
| ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `source.searchCalls`, `candidates`, `engineRuns`                                                                                    | RegExp searches, candidate-loop visits and backtracking VM entries. Prefix/first-unit skipping, literal collection and Pike fallback have different paths; these are distinct attempt measures.                    |
| `captureArrays`, `captureSlots`, `resultArrays`, `matchRecords`, `matchStringArrays`                                                | Executions of capture/register, public-result, internal-record and collected-string construction sites. Source operations, not heap allocation totals.                                                             |
| `captureUnits`                                                                                                                      | UTF-16 units of participating public capture substrings, including repeated copies.                                                                                                                                |
| `replacementCollections`, `replacementPieceArrays`, `replacementMatches`, `replacementCaptureArrays`, `callbackArrays`, `callbacks` | Replacement construction sites and actual functional replacement calls. Two-phase matching/replacement order is retained.                                                                                          |
| `caseInputUnits`, `caseCodePoints`                                                                                                  | Input UTF-16 units and Unicode code points in native upper/lower mapping. Expansions and sigma context scans cost additional instructions.                                                                         |
| `copyUnits`, `concatCopyUnits`, `flattenCopyUnits`, `builderCopyUnits`, `builderUnitStores`                                         | Disjoint UTF-16 copy sites: native unit copier, flat concatenation, rope leaves, builder bulk append/finalization and builder inline unit stores. Their sum excludes backing-buffer growth and other inline loops. |
| `copyBytes`                                                                                                                         | Generic copier bytes, including non-string data. Overlaps UTF-16 counters; do not add it to them or blindly divide by two.                                                                                         |
| `concat`, `concatLazy`, `flatten`                                                                                                   | Native routine entries, including returns without copying.                                                                                                                                                         |
| `allocCalls`, `allocPayloadBytes`                                                                                                   | Cumulative native managed allocator requests/requested payload bytes. Raw fast successes count once; raw slow paths count through `rt.alloc` once. Excludes headers, class rounding and OS buffers.                |
| `heapAllocCalls/Bytes`, `heapReAllocCalls/Bytes`, `virtualAllocCalls/Bytes`                                                         | Separate raw OS allocation requests/sizes from runtime routines. Reallocation sizes are not net growth. Virtual pages overlap managed payloads; these totals cannot be summed as unique memory.                    |
| `after.native.survivingBlocks`, `survivingCellBytes`                                                                                | Current allocator block/cell-byte snapshot, not cumulative allocation. Lazy sweep can retain unreachable cells; this is not a post-GC reachable-object count. Deltas can be negative.                              |

Native snapshots use preallocated word arrays without collection or callbacks.
The start source-counter copy precedes the final start snapshot; the end
snapshot precedes formatting. Counter objects initialize outside the interval.
Instrumentation can change GC scheduling, heap shape and time. Allocation counts
are diagnostic observations; RSS acceptance uses production timing processes.

[`profile-runtime.mjs`](../scripts/profile-runtime.mjs) independently counts
executed **production** instructions by routine/family under QEMU, default
`SCALE=0.00002`. Marked's QEMU-only input uses **one original section**, since
SCALE does not reduce its document and a full parse could exceed the trace cap.
Full timing, allocation counters and receipts still use all 200 sections.
The manifest records this reduced profile shape. Matched zero-operation controls retain library initialization,
input generation and prebuilt tokens. Signed work-minus-control deltas separate
startup; checksum formatting and data-dependent hash paths can leave residuals.
Do not extrapolate one-call counts into full-workload time. Each trace has a
180-second execution deadline and 1 GiB file limit. Incomplete profiles retain
logs/status and fail the experiment after other evidence is saved.

## Artifacts and optimization decision

The workflow uploads `string-profile-<run_id>-<attempt>` and links the actual
artifact URL in its job summary. Contents:

- `manifest.json`, `samples.json`, `summary.json`, `report.md`: pins, raw samples,
  process/phase/RSS distributions and original checksums.
- `raw/`: build logs, every sample/warm-up stdout/stderr/GNU time record and
  complete Node/Nona receipts.
- `diagnostic/`: hooks/entries, full receipts and `SCALE=1` per-helper/stage
  native/source counters, both interval deltas and cumulative snapshots.
- `counters.json`, `counters.md`: production phase medians beside separate
  diagnostic operation/allocation counts for correlation, with full copy and
  concatenation counters in JSON.
- `instructions/`, `priorities.md`: production/control counts, signed deltas,
  profile status and ranked measured attribution. Inspect routine ranks beside
  construction counters; a family rank alone cannot identify materialization.
- `complete.json`: separate timing/receipt, diagnostic and instruction completion
  flags. Absence or a false flag means incomplete evidence.

Record these after the first successful exact-source run:

| Evidence                                                     | Current state                                                |
| ------------------------------------------------------------ | ------------------------------------------------------------ |
| Run / raw artifact URL, ID and SHA-256                       | Pending branch publication                                   |
| Helper medians, spread, checksums and peak RSS               | Pending hosted measurement                                   |
| Unchanged Lodash, replaceAll, Markdown and log-scan controls | Pending hosted measurement                                   |
| Allocation totals and operation/instruction correlation      | Pending hosted measurement                                   |
| Measured optimization priorities                             | Not selected; inspect generated `priorities.md` and counters |

Static inspection suggests examining match/result/callback construction and
per-code-point case lookup. Replacement already joins pieces once. These are
hypotheses, **not measured priorities**. Coordinate any capture-path overlap with
#713 before editing it. Repeat the complete comparison on integrated source.

## Implementation and local checks

The supplied step defines the plan: preserve originals; add exact generators,
helper/stage entries and full receipts; add independent diagnostics and bounded
instruction profiles; add scoped hosted execution; verify targeted checks and
commit without publishing. Production optimization belongs to step 2.

Local validation uses the build, focused profile tests, suite registry,
formatting and document links. The native smoke is a tiny replacement/Unicode
program that verifies outputs and counter wiring. New
`tests/string-profile.test.ts` belongs to exactly one suite. Full workloads and
profiles remain hosted; the implementation handoff records final check results.

Local results on 2026-12-16: `npm run build` passed; the two focused test files
passed all six tests with `--test-concurrency=1`; changed-file Prettier and
`git diff --check` passed; `npm run check:doc-links` checked 2,271 links.
The commit attempt failed before staging because the sandbox denied creating
the worktree's external Git `index.lock`. Changes remain in this checkout for
the harness to commit and publish; no push or PR was attempted.
