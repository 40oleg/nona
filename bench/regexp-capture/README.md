# Capturing RegExp cost profile (#713)

This is profiling infrastructure. The experimental digit matcher is diagnostic
only; it does not optimize ordinary executables. The preserved diagnostic baseline
is **`97c7af75fc80585e3d1574fbbeb2fe886ce172bf`**. The initial hosted comparison must
finish before step 2 changes successful captures.

## Initial baseline status

On 2026-12-16 the v0.38.0 release gate was complete: published non-draft release,
successful [release run](https://github.com/40oleg/nona/actions/runs/49733587336)
at tag commit `f7839e01ce0512689c2cb5dd7b576f01d5ac5e7c`, eight nonempty native
archives plus `SHA256SUMS`, and a closed milestone with no open issues. Issue #713
remains the harness-owned v0.39.0 claim; this step preserves its earlier commit.

There is **no initial hosted result yet**. The workflow was absent from the default
branch (the workflow API returned 404), and this continuation is restricted to a
local commit, without pushing or opening a PR. Consequently there is no hosted
run/artifact, median, spread, allocation count or measured bottleneck to report.
The earlier 23× observation is motivation only. Tiny local smoke checks verify
counter/helper receipts and result agreement; they cannot identify the full-scale
bottleneck. Do not begin the runtime optimization on the strength of these checks.
After the harness publishes the PR, retain the initial report and record its run
URL, artifact name/ID/digest, all three SHAs, `execLoop` distributions and ratios,
allocation distributions, phase medians, candidate-position counts, non-capturing
control, image sizes and build costs here before step 2.

### Step 2 prerequisite audit

The 2026-12-16 continuation verified that the branch still has **zero Actions
runs and no PR**, and the workflow API still returns 404. Commit `d201bf72` enables
the pre-merge trigger but contains no hosted baseline. No production optimization
has been selected: successful local oracles cannot substitute for the requested
profiling evidence. The continuation is explicitly prohibited from pushing or
opening a PR, so the harness must publish the branch to obtain that evidence.

The independent preparation adds public native `exec` oracles with explicit
`gcStress: true` in
[`regexp-exec-captures.test.ts`](../../tests/regexp-exec-captures.test.ts).
They cover digit matches, near misses, overlapping prefixes, unsupported shapes
and flags, optional/named/unmatched groups, empty matches, Unicode, sticky starts,
`lastIndex` coercion/reset/read-only failures, retained public results, reentrant
coercion and prototype hooks. A private `execute` witness retains capture bounds
across subsequent success and failure; see the
[ownership reference](../../docs/runtime-memory.md#regexp-capture-result-ownership).
The six new native cases passed locally on Windows x64 with Node.js 26.9.0 and
requested GC stress. This is semantic evidence only, with no Linux receipt or
full-scale timing claim. Named index-pair identity and cache churn remain outside
this change (#742 and #744).

The hosted regression jobs now select **all `dist/tests/regexp*.test.js` files**
on both hosts and retain `suite.log` alongside smoke artifacts. New native semantic
cases explicitly request stress; existing tests retain their documented non-stress
controls (including large Unicode/property workloads and timing controls).
`NONA_GC_STRESS=on` prevents inheriting the ordinary PR shard's `off` override; it
does **not** force an explicit `gcStress: false` test into stress mode. A successful
mixed-mode suite therefore is not evidence that every legacy case ran stressed.

Still required before completing step 2: initial hosted bottleneck evidence,
measurement-selected production implementation, any further stress coverage needed
by that implementation, exact-final-candidate hosted comparison and Linux/Windows
validation, required full checks/comparison, and a report with run/artifact/source
links and all original acceptance metrics. Add `full-ci` and `gc-stress` to the PR
before its functional candidate push. There is currently no PR to label. Neither
the 5× target nor the allocation/size/build-time effects have been demonstrated.

## Reproduce and retain evidence

The **RegExp capture cost profile**
([workflow source](../../.github/workflows/regexp-capture-profile.yml)) runs before
merge on a same-repository PR from **`nona/issue-713` to `main`**. Opening, reopening,
marking ready or synchronizing that PR triggers profiling only when the workflow,
probe/measurement sources, log scan, compiler/runtime, RegExp tests or package files
change. Forks and other branches do not run this experiment. The workflow keeps
`contents: read` and `persist-credentials: false` on every checkout.

The PR run defaults to **10 measured samples at SCALE=1** with the preserved
`97c7af75` diagnostic baseline. Both candidate and driver are the **exact PR head
SHA**, never the synthetic merge commit in `github.sha`. One resolution job
validates all three full commit IDs and the 10–100 sample limit; both profile and
Linux/Windows regression jobs consume those outputs and verify their checkouts
before building. The driver's smoke programs are built with the selected
candidate, including when a manual run pins an older candidate. Both measured
compilers must contain the diagnostic export; historical revisions without it
fail explicitly.

After the harness pushes/opens the PR (no merge or label toggle is required), find
and download its evidence with:

```sh
gh run list --repo 40oleg/nona --branch nona/issue-713 --event pull_request \
  --workflow regexp-capture-profile.yml
gh run view <run-id> --repo 40oleg/nona
gh run download <run-id> --repo 40oleg/nona \
  --name regexp-capture-<run-id>-<attempt> --dir bench/results/regexp-capture-hosted
```

Manual dispatch remains available **after the workflow exists on the default
branch**, even when `--ref` selects another branch; see
[GitHub's dispatch requirement](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow).
Baseline defaults to `97c7af75`; an omitted candidate uses the selected workflow
commit, which also supplies the driver. To repeat the initial baseline against
itself with the current driver, explicitly pin `candidate` to the baseline:

```sh
gh workflow run regexp-capture-profile.yml --repo 40oleg/nona \
  --ref <profiling-workflow-ref> \
  -f candidate=97c7af75fc80585e3d1574fbbeb2fe886ce172bf -f runs=10
```

The workflow builds both pinned compilers sequentially, then runs all variants
on **one GitHub-hosted Ubuntu 24.04 x64 runner**, Node.js **26.9.0**, `SCALE=1`.
The scoped PR trigger supplies the first pre-merge comparison; an ordinary push
without that PR does not dispatch it. The hosted equivalent
after checking out/building both revisions is:

```sh
SCALE=1 node bench/regexp-capture/run.mjs baseline candidate \
  bench/results/regexp-capture 10
```

The driver requires `GITHUB_ACTIONS=true` and `RUNNER_ENVIRONMENT=github-hosted`.
It refuses long local runs, dirty tracked sources (including the driver), fewer than ten runs,
different log-scan sources, checksum mismatches, missing native allocator counts
and a Pike corpus without a witnessed switch. It uses
[`measure.mjs`](../lib/measure.mjs) and [`stats.mjs`](../lib/stats.mjs).
Each variant gets an excluded process warm-up. End-to-end and focused programs
also execute an untimed warm-up **inside each measured process**. Processes run
serially with their order rotated on every pass. Wall/RSS include warm-up and
startup; compare the second invocation's `execLoop`, not process wall time.

The original [`log-scan.js`](../real/log-scan.js) is unchanged. Its exact body is
wrapped in a function called twice; the first JSON line is excluded and the last
must have **check=124766569** on every run. Subject generation for focused probes
is extracted from the same source, before `let check = log.length`. Every focused
mode must find 200,000 matches, sum **99480900** and reset `lastIndex` to zero.
The non-capturing control uses `/took \d+ms/g` on the identical subject, summing
the digits sliced from the full match.

Download the `regexp-capture-<run>-<attempt>` artifact. It contains:

- `metadata.json`: full source and driver commits, package/runtime versions,
  machine/kernel/CPU/governor, event, hosted runner receipt, run URL/attempt, scale
  and original-source SHA256.
- `raw.json`: stdout and the measurement helper's stderr tails, statuses, wall/RSS, excluded warm-ups and measured
  samples, including complete Pike evidence. Written after every process, before
  validation; partial runs retain their failure evidence.
- Generated probe sources, native executables, per-build receipts and
  `builds.json` with serial compiler process wall time, peak RSS and image bytes.
  Build time includes compiler startup. Sizes are the corresponding probe image,
  not an application-wide or stripped-text estimate.
- `summary.json` and `report.md`: n, median, Q1/Q3, IQR and min/max for every
  measured metric; candidate/Node and baseline/Node `execLoop` ratios against the
  issue's 5× target, non-capturing controls, native allocations, diagnostic phases
  and the largest measured diagnostic phase. No percentile is inferred from a
  single sample. Link the hosted run and artifact in the follow-up result report.

## Counting and attribution boundaries

There are three separate builds per focused native experiment:

1. **Uninstrumented**: public `RegExp.exec` timings, including the failed terminal
   call, numeric accumulation and checksum validation outside the timed loop.
2. **Allocation-only**: the same public loop, with post-return wrappers for
   `rt.alloc` and `rt.allocRaw`, following
   [`gui-allocation-counter.ts`](../../tests/helpers/gui-allocation-counter.ts).
   Calls from `rt.allocRawSlow` to `rt.alloc` are excluded: the outer wrapper
   counts that completed allocation once. Wrappers preserve RAX and introduce no
   safepoint or allocation. This is cumulative completed calls, independent of GC
   resetting `rt.blocks`, not live objects, bytes or malloc calls.
3. **VM diagnostics**: a separate source export with nested exclusive phase timers
   and counters. Its timings and allocations never enter performance ratios.

The allocation snapshot begins immediately before the timer/scan call and ends
immediately after the end timer. It excludes subject generation, runtime startup,
warm-up and reporting/JSON serialization; includes RegExp construction inside
`scan`, every successful and terminal failed exec, accumulation, timer calls and
the returned checksum record. The getter itself is an allocation-free native leaf.
Instrumentation is applied after code generation only to the allocation image.
Node runs have **null allocations**: V8's internal allocations are not exposed by
this probe. Heap deltas, GC events and semantic result counts are not substitutes
for completed allocator calls, so no Nona/Node allocation ratio is reported.

The diagnostic VM wraps `compile`, `prepare`, `search`, `run`, `exec`, `indices`,
`pikeCompile` and `pikeSearch`. Nested elapsed time is subtracted from the parent;
separate timers cover prefix/first-unit search, capture-bound copying and string
slicing. `exec`'s residual is public materialization plus lastIndex/property work;
`search`'s residual includes register reset, candidate filtering and match-record
allocation. `run` is matching, including backtracking. `prepare` includes assembly
and pool growth when cold; the measured warm loop normally reuses them. Compile
cache hits are included. `substring` counts every VM slice, including parsing or
matching slices if any occur, not only captured strings. Named groups can request
an additional slice. `substringUnits` counts requested UTF-16 units, not copied
bytes: engines may share storage. Phase timer dispatch and diagnostic record
allocations bias these numbers; the report calls the largest phase an instrumented
estimate, not an uninstrumented percentage.

Direct diagnostic cores run outside the prelude's private scope. Their image
builder installs diagnostic-only aliases that tail-jump to the existing
`rt.regexpScan.code` and `rt.arrayAppendInternal.fn.code` helpers. Thus search and
result appending use the production native operations. The driver requires both
native-helper receipts; it rejects a scalar/generic substitute. Other captured
intrinsics are the pristine built-ins at probe startup. The native public exec
dispatcher/coercion path is covered by uninstrumented timings, outside the direct
core's phase attribution. Snapshots copy counters/timings so later warm-ups cannot
mutate earlier records.

`candidatePositions` counts positions actually presented to the literal filter
or matcher after prefix/first-unit scanning, including rejected positions. It
does not count SIMD lanes or skipped input units. `captureCopies` counts successful
match-bound buffers, and `captureBounds` the assigned capture slots (two per
group, including unmatched sentinels; unused slots 0/1 excluded). Pike per-thread
array copies and copied slots have separate counters. `publicResults` counts
successful public match arrays, not internal match records or auxiliary objects;
`indexPairs` counts actual allocated pairs, including the existing separate named
pairs. Pair identity (#742) and cache churn (#744) remain separate work.

Every diagnostic statement in the runtime template has `@@DIAGNOSTICS` markers.
`vmCore` strips these regions for ordinary compiler validation and native
preludes; no environment variable or runtime branch enables them. Only the
explicit `regexpVmDiagnosticSource` export retains them. Tests assert this
exclusion and compare ordinary, diagnostic and Node results, including native
GC-stress execution. This is a bench/test contract, not a public RegExp API.

## Search and fallback experiments

All three diagnostic capture modes run the identical subject and public result
materialization:

- `production`: existing literal-prefix search and general matcher.
- `first-unit`: scan for the literal prefix's first unit, then use the same
  matcher/filter. Native runs use the actual allocation-free first-unit scanner
  in [`regexp-scan.ts`](../../src/runtime/regexp-scan.ts); a scalar host substitute
  exists for direct test cores without diagnostic aliases. The benchmark requires
  `nativeFirstUnit` and `nativeAppend` to be true.
- `digits`: benchmark-only literal-prefix search plus a mandatory captured greedy
  `\d+` and a literal suffix beginning with a non-digit. Eligibility requires
  exactly one capture, nonempty literal prefix/suffix, and no `i/m/s/u/v` flags,
  lookarounds, alternatives, optional groups or backreferences. Unsupported shapes
  throw, never silently take an experimental path. Sticky starts are respected.

The Pike corpus separately includes ordinary success, pathological failure,
ambiguous success and ineligible backreferences/lookaround/nullable repeats/Unicode.
It records ordinary-budget and zero-budget results, eligibility, actual `pikeEntries`, actual `pikeSwitches`, backtracks at
the last switch, active-state samples/total/peak, register-copy counts and result
bounds. Every eligible case is also run through **explicit `forcePike`**, after
prepare and eligibility compilation, independently of any backtrack budget. Its
full bounds must equal both results and the generated Node `d`-indices oracle. Setting the budget to zero alone does
not establish fallback entry; an ordinary successful digit match can have zero
entries. Active states are consuming/MATCH threads at each input position, not
epsilon visits. This separates pathological fallback cost from capture success.

Hosted regression jobs run all RegExp test files on Linux and Windows with
concurrency 1; diagnostic and new public capture cases explicitly enable GC stress.
See the prerequisite audit above for remaining mixed-mode coverage limits and
pending optimization acceptance.

For a small local correctness check after `npm run build` (three matches, no
performance conclusion), run:

```sh
node --test --test-concurrency=1 bench/regexp-capture/smoke.test.mjs
node --test --test-concurrency=1 bench/regexp-capture/revisions.test.mjs
```

This checks generated public/diagnostic/Pike programs against Node, allocator
snapshots, capture/substrings/result counts and both native helper aliases.
Distractor prefixes verify the candidate-position difference between first-unit
and prefix search. The Pike failure subject is reduced **before** constructing
the Node oracle; replacing only the generated source still evaluated the full
28-character pathological expression during a supposedly tiny local check.
The diagnostic native probe uses GC stress.
It writes only ignored files under `bench/results/regexp-capture-smoke`.
