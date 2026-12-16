# JSON peak-memory acceptance record (#718)

## Status on 2026-12-16

**Hosted acceptance is incomplete. The at-most-400 MiB target has not been
demonstrated.** There is no comparable scale-1 before/after result, no measured
scale-1 live-storage limit and no hosted regression/full-CI receipt for this
branch. The historical 769 MiB observation motivates the issue; it is not a
paired baseline and cannot establish an improvement.

The [original status receipt](evidence/json-memory-step3-status.json) records
source/fixture identities and bounded local verification. The
[review follow-up receipt](evidence/json-memory-review-status.json) records the
new exact-head queries, dispatch attempt and local checks. Dispatch still returns:

```text
HTTP 404: workflow json-memory.yml not found on the default branch
```

At review follow-up, the published `nona/issue-718` head is
`53fbcc57ca7959a14a577ed626e2bf5af7b05ef4`. The workflow is absent from `main`,
the Actions query for that exact head returns zero runs, and the branch has no
open or closed PR. No hosted job started, so there is no benchmark/regression
artifact link to cite. This task prohibits pushing or opening a PR.

The follow-up adds a push trigger scoped to `nona/issue-718`, so the harness's
next publication can start the paired workflow before opening a PR and without
installing the workflow on `main`. The job condition accepts that push, and
push/PR runs for the same branch share a concurrency group. This is a startup
repair, not a measurement receipt. The blocking review finding remains unresolved
until the hosted results below exist; #718 must remain open. No successful
dispatch, pending job or local smoke is counted as hosted evidence.

The preceding release gate was verified: [v0.38.0 is published](https://github.com/40oleg/nona/releases/tag/v0.38.0),
the [release workflow succeeded](https://github.com/40oleg/nona/actions/runs/49733587336)
at tag commit `f7839e01ce0512689c2cb5dd7b576f01d5ac5e7c`, all eight native
archives and `SHA256SUMS` are uploaded and nonempty, and milestone 33 is closed
with zero open issues. #718 belongs to the current v0.39.0 milestone; this work
does not advance a later release.

## Revisions and measurement protocol

The [acceptance workflow](../.github/workflows/json-memory.yml) checks out:

- **Before:** `ef9583026ca2e8d3a7711ebc92959e4f84ad934b`, after diagnostic tooling
  was added and before either optimization commit. Instrumentation is disabled
  for the production binaries.
- **After:** the exact PR head SHA, with production contiguous/adaptive defaults
  and serializer exception cleanup. Its identity is saved, rather than inferred
  from a moving branch name or the PR merge ref.

Both compilers build in separate directories. The same current measurement
script drives them, using `--compiler-root` for the before checkout. No branch
switch is needed. Their production, diagnostic and oracle processes run
sequentially in one Ubuntu 24.04 x64 job, with Node 26.9.0. Native regressions
then run sequentially on hosted Linux and Windows, even if the measurement job
fails. Test-file concurrency and matrix parallelism are both 1.

For each revision, ten fresh `SCALE=1` production executions of the unchanged
[`json-big.mjs`](../bench/real/json-big.mjs) have no warm-up. `/usr/bin/time -f %M`
wraps only the executable: compilation, Node oracles and diagnostic processes
are outside its RSS scope. The report computes the arithmetic mean of sorted
samples 5 and 6 as the median. All ten stdout/stderr/status/RSS samples remain
available, including earlier successes if a later sample fails.

The fixture's SHA-256 is
`ad12f8aa20a0494ee92b67074c7342c4038dce02cc453f12e2cb98c4965679be`.
The runner checks both revisions' fixture bytes and checks again after the run.
It records source tree/commit, relevant source and lockfile hashes, tooling
hashes, binary hashes, compiler logs, runner name/image/kernel/CPU/RAM, runtime
versions, workflow event and attempt. Paired reduction rejects different
machines, changed tooling/fixtures, dirty production checkouts, missing samples,
missing RSS and changed outputs. CPU usage counters and instantaneous MHz are
recorded but excluded from machine-identity comparison.

Four separate passes serve different purposes:

| Pass             | Evidence and limits                                                                                                                                                                                                                         |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Production       | Ten untouched fresh-process RSS samples and the fixture's stringify/read/parse/pretty timings.                                                                                                                                              |
| Events           | Ten separate instrumented passes, including median generation (records/s) and write throughput. External 5 ms RSS sampling and native allocation-event peaks measure inside synchronous phases. The report labels these timings diagnostic. |
| Census / collect | One pass each: per-root rounded managed and exclusively owned native storage; separate forced-collection evidence. Neither supplies production timing/RSS.                                                                                  |
| Verification     | Node and Nona separately serialize every generated and parsed value, write complete compact/read/pretty outputs and compare every byte. SHA-256 and lengths are retained. Verification work cannot contaminate timing.                      |

`bench/11_json.mjs` runs unchanged at scale 0.1, with ten fresh processes per
revision/runtime. A separate fixed, 104-code-unit document repeatedly
serializes and parses 50,000 times per fresh process, reporting ms and
operations/s. Node checks its complete output outside native timing. These
workloads answer different questions: a smaller bulk array and repeated tiny
documents. Smoke reduces their sizes and is never an acceptance measurement.

## Buffer comparison and the production choice

The after revision repeats all four contiguous/segmented × current/adaptive
combinations at 16 KiB segments. Each combination runs ten fresh production
processes for one long ASCII field, equal content split into 64-byte fields,
the original fixture and `11_json.mjs`. Separate diagnostic passes record
native old/new capacity, copied prefix bytes, final managed copies, overlap and
same-process phase RSS. Node checks values, checksums and output hashes.

Compare reservation with growth held fixed, then growth with reservation held
fixed. An individual large append remains contiguous within a segment:
segmentation alone cannot remove its worst-case quote reservation. Adaptive
reservation addresses that case. Segments avoid prefix copies for many fields
but can retain slack. The existing [step-2 smoke receipt](evidence/json-buffers-step2-smoke.json)
shows these mechanisms at small sizes; it does not show which dominates at
scale 1. A matrix row with `current` reservation also retains the after revision's
exception cleanup, so it cannot replace the actual before revision.

Production remains contiguous/adaptive. The shared string-builder policy is
unchanged. No hosted result yet justifies enabling segmentation or claiming that
the fixture's largest contributor has been reduced.

## Live storage and outstanding results

At each census marker, `graphManaged + graphNative` is a lower bound for that
single root's storage. `graphStrings` is already a subset. The initial
ten-record smoke measured 15,504 rounded managed plus 2,040 owned native bytes
for the parsed graph: **17,544 bytes**, including the 4,992-byte string subset.
This cannot be extrapolated to 100,000 records: sharing, shapes, allocation
rounding, collector scheduling and allocator residency differ.

The hosted report will subtract that same-marker scale-1 root lower bound from
the 400 MiB budget, and separately state measured production RSS, the remaining
gap and percentage reduction. A negative remaining root budget would identify a
live-storage obstacle even with no builder capacity. A positive budget is not
proof that the target can be met. Native builder capacity is a subset of native
storage; the final copy is already managed storage. The report never sums
different-root censuses or subtracts different-process RSS peaks to assign
phase ownership. Event-accounted peaks and sampled RSS have different units
and overhead; the latter may miss peaks shorter than 5 ms.

| Required evidence                                                     | Before                    | After                |
| --------------------------------------------------------------------- | ------------------------- | -------------------- |
| Ten fresh scale-1 production RSS samples / median                     | Pending                   | Pending              |
| Production phase throughput; diagnostic generation/write throughput   | Pending                   | Pending              |
| Complete values, compact/pretty SHA-256 and original checksum         | Pending                   | Smoke only           |
| Scale-1 parsed-root storage and intra-phase peaks                     | Pending                   | Pending              |
| `11_json.mjs` and small-document throughput                           | Pending                   | Smoke only           |
| Four-way growth/reservation comparison                                | Not a baseline substitute | Smoke only           |
| Hosted Linux and Windows JSON/direct UTF-8/shared-builder regressions | Not run                   | Pending              |
| Required hosted full checks at final head                             | Not run                   | Pending              |
| At most 400 MiB                                                       | Not demonstrated          | **Not demonstrated** |

## Receipts to attach after the harness publishes

Commit and publish the follow-up to the existing branch to activate the push
trigger. Verify that `json-memory-diagnostics` starts with that exact head SHA;
do not retry manual dispatch while the workflow is absent from `main`. If the
harness opens or updates the PR too, the concurrency group serializes its run
with the push run. A Markdown-only publication does not trigger this workflow.

The workflow uploads `json-acceptance-linux-<head-sha>-<attempt>` even on
failure. Its `report.md` and `report.json` reduce the complete raw before/after
samples, verification outputs and four-way comparison; logs and raw failures
remain beside them. Regression artifacts are named
`json-regressions-<os>-<head-sha>-<attempt>` and retain the test log plus native
execution evidence. Artifacts are retained for 90 days; preserve a durable copy
and SHA-256 before expiry.

Before the relevant CI-triggering push, the harness must apply `full-ci` and
`gc-stress` to the PR and read back its labels/milestone. The runtime/ABI and
exception changes from step 2 require this coverage. This task has no PR to
label, and does not alter the existing issue claim. Standard PR validation
supplies the required full checks; the focused JSON workflow does not replace
them. Link the exact-head check runs and their conclusions as well as the JSON
artifacts here, then replace the pending rows with measured results. A failed,
cancelled or missing result remains an explicit acceptance gap.

The original local validation covers tooling unit tests, the smoke diagnostic
runner, the four-way smoke controls and two focused native diagnostic checks.
The review follow-up reruns the tooling and native diagnostic test files with
concurrency 1; exact results are in its receipt. Local checks cannot supply hosted
Linux/Windows acceptance. No full/long suite or scale-1 benchmark runs on the
owner's PC.
