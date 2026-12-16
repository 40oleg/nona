# Surviving object allocations (#717, step 1)

This investigation adds opt-in diagnostics and completed-allocation tools. It
does not extend scalar replacement. The candidate is a small record-returning
helper whose inlined allocation is read locally, but shares its result slot with
the guarded call fallback. A focused fixture measures one allocation per record.
Application benefit and new hosted allocation counts remain unverified.

## Ownership and release gate

Checked on 2026-12-16 before implementation:

- [#717](https://github.com/40oleg/nona/issues/717) was open in v0.39.0 with
  `enhancement`, `complex`, `nona-agent`, `nona-agent:wip` and the existing harness
  claim `blocked`. Its status comment identified this host and harness PID 15124.
  This continues explicitly authorized ownership; no worker labels were reset.
- The Development timeline contained no linked PR. Unrelated PR search matches
  were not treated as implementations of this issue.
- [v0.38.0](https://github.com/40oleg/nona/releases/tag/v0.38.0) was published,
  non-draft, at tag commit `f7839e01ce0512689c2cb5dd7b576f01d5ac5e7c`.
  [Release run 49733587336](https://github.com/40oleg/nona/actions/runs/49733587336)
  succeeded on that exact SHA. All eight native archives and `SHA256SUMS` were
  present and nonempty. Milestone 33 was closed with zero open issues. Thus
  the v0.39.0 investigation was permitted.

## Reproducing the inventory

```sh
npm ci
npm run build
node scripts/object-allocation-investigation.mjs ir bench/09_gc.js work/gc-ir-new
node scripts/object-allocation-investigation.mjs ir bench/real/log-scan.js work/log-ir-new
node --test --test-concurrency=1 dist/tests/scalar-replacement-diagnostics.test.js dist/tests/object-allocation-counter.test.js
```

The output directory must be new. `ir.json` contains complete optimized functions
and site inventories from `compileToIR` with `{inline:false}` and `{inline:true}`.
Locations identify function, block and zero-based operation **in that snapshot**;
`operations.length` denotes a terminator. They are not stable source IDs.
Environment, commands, source commit, dirty status and input hashes accompany runs.

`diagnoseScalarReplacement` is read-only and shares the production pass's literal
eligibility, alias closure, definition/use checks and forward analysis. Normal
compilation does not request diagnostics. Every surviving `newObject`, including
ineligible literals, appears. An empty rejection list means the site qualifies
on this snapshot; it does not claim a new optimization. Runtime allocations and
native constructors without `newObject` are outside this inventory.

`copies.ts` supplies definitions and block-local forwarding; `liveness.ts`
supplies uses. These describe slot reads/writes, not JavaScript purity. Slots
are not SSA. `model.ts` records literal metadata and exceptional successors.
`lower/expressions.ts` evaluates eligible initializer values in source order
before combined allocation, retaining each duplicate key's last value.
`optimize.ts` runs scalar replacement up to three times; `inline.ts` optimizes
the caller again after guarded inlining.

| Cause                             | Meaning                                                                                                                                                                   |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `unsupported-literal-metadata`    | No static data-key table, holes/spread/empty array without an element table, or array over 32 elements. Accessors and prototypes retain effects.                          |
| `unknown-call`                    | A tracked value reaches `invoke`, `invokeArray` or an opaque IR `call`; no effect/escape summary is assumed.                                                              |
| `conflicting-definition`          | An alias also receives another allocation, a constant or call result, including a guarded fallback's joined result.                                                       |
| `stale-loop-alias`                | A possible prior execution of the same allocation site reaches a read. Diagnostic mode distinguishes this from other definitions.                                         |
| `non-current-alias`               | Undefined or another definition, including fallback returns, may reach a read. This alone is not evidence of a stale loop instance.                                       |
| `capture`                         | A value enters a cell or closure. Cell storage conservatively indicates indirect reachability; it does not prove a closure runs.                                          |
| `identity-observation`            | A terminator or unsupported binary/unary/identity use observes the value. Returning the object is included; not every use is literally equality.                          |
| `missing-own-key` / `dynamic-key` | A constant key is absent or cannot be resolved in the block. Prototype getters and key coercions prevent substituting undefined.                                          |
| `mutation-or-escape`              | Stores, nesting in another object, alias mutation, enumeration or other unsupported uses. Only tagged literal initialization writes qualify today.                        |
| `exceptional-path`                | Throw/handler-slot observation, or failed flow proof in a function with exceptional edges. The latter is conservative context, not proof a particular instruction throws. |
| `mapped-arguments`                | `newArguments` disables the whole production pass. Diagnostics follow the existing check, including its handling of unmapped argument operations.                         |

Diagnostic mode accumulates structural causes and continues conservative flow
analysis after conflicts. Ordinary compilation keeps its early exits. These
are failed proofs, not concrete execution traces. A try block by itself does
not prevent optimization.

## Site inventory

The base is `f7839e01`, with unchanged benchmark inputs and optimization rules.
[GC sites](investigations/717/09_gc-sites.json) and
[log-scan sites](investigations/717/log-scan-sites.json) retain the raw inventories.

| Input / `js.main` site      | Inlining off               | Inlining on                 | Cause                                           |
| --------------------------- | -------------------------- | --------------------------- | ----------------------------------------------- |
| `09_gc`, `[i,i+1]`          | b4/op5, s40                | b4/op5, s40                 | Stored into outer literal, b4/op8               |
| `09_gc`, `{d:i}`            | b4/op7, s43                | b4/op7, s43                 | Stored into outer literal, b4/op8               |
| `09_gc`, `{a,b,c}`          | b4/op8, s44                | b4/op8, s44                 | Alias s1 stored to global `keep`, b7/op1        |
| `09_gc`, JSON result        | b6/op21, s90               | b6/op21, s90                | JSON.stringify call, b6/op22                    |
| `log-scan`, levels/services | b2/op11, s48; b2/op16, s52 | b53/op5, s48; b53/op10, s52 | Stored globally and used by scan                |
| `log-scan`, rows            | b2/op18, s53               | b53/op12, s53               | Empty array lacks dense metadata; later mutated |
| `log-scan`, JSON result     | b40/op34, s406             | b40/op34, s406              | JSON.stringify call, b40/op35                   |

`bench/09_gc.js` keeps every thousandth **outer** object. Its nested array and
object are reachable through that object too. At SCALE=1, five million iterations
create three literal instances each; 5,000 outer instances are assigned to
`keep` over time. Only the last remains retained at the end, but eliminating
earlier materializations still needs a proof. Conditional materialization must
construct the nested graph on retaining paths and preserve observable uses.
The first class proposed below does not solve this benchmark.

The existing application baseline is the dependency-free log scanner, exercising
retained collections, strings, regex captures and sorting. Its four user-IR
literal sites contain no instance of the proposed class. Runtime allocations
must not be attributed to those four sites or presented as evidence of benefit.

## Candidate: inlined records returned to local reads

```js
function pair(x) {
    return { x, y: x + 1 };
}
function work(n) {
    let sum = 0;
    for (let i = 0; i < n; i++) {
        const p = pair(i);
        sum += p.x + p.y;
    }
    return sum;
}
console.log(work(20)); // 400
```

[Raw caller IR and controls](investigations/717/record-ir.json) show that:

- Without inlining, `pair` has b0/op4 `newObject s7`, observed by its return.
  `work` has no allocation site of its own, but calls `pair` each iteration.
- After inlining, `work` (`js.fn.1`) contains b6/op4 `newObject s37`, copied into
  call-result alias s14. Block 7/op0 retains the fallback `invoke`, defining
  **the same s14**. Both paths join block 8; property reads still read s14 there.
  The function-code guard remains. No allocation was removed.
- Ignoring only the callee return is insufficient, as is inspecting only the
  pre-inlining caller. Ignoring the fallback definition would be incorrect.

Nearly identical negative controls in
[`object-allocation-cases.ts`](../tests/helpers/object-allocation-cases.ts)
retain materialization: alias `q` writes `q.x=100` before `p.x` is read (output
2210); a handler reads `previous.x/previous.y` after assigning the helper result
and throwing (output 400). A separate stale-loop fixture reads an earlier
iteration's object. Getter, missing-key, capture and identity controls also apply.

Proposed step-2 design and exact initial preconditions:

1. Start with flat records having static own data keys, created on one successful
   guarded inline path. Retain the fallback. Exclude accessors, spreads, custom
   prototypes, mapped arguments, capture/eval/with and nested materialization.
2. Track provenance and fields across **all** reaching definitions and copies.
   Require fresh field definitions each iteration. Allow the specific fallback
   definition only with a separate provenance state; arbitrary conflicts remain
   barriers. Never merge two live instances into one mutable field set.
3. Require fast-path uses to be constant own-key reads or literal initialization.
   Identity observation, stores, alias mutation, return/capture or a handler
   observing the record keeps its allocation. Preserve callee reassignment guards.
4. Substitute scalar reads only on proven allocation paths. Fallback paths keep
   their object and original property reads **at their original execution points**.
   Eager field projection at a join changes getters, proxies, mutations, repeated
   reads and exceptions. A provenance branch at each read, or splitting a dominated
   continuation while preserving effects, is a possible implementation.
5. Preserve argument/initializer order and thrown values. Exceptional successors
   see pre-operation state; failed initialization must not publish fresh fields.
   Exclude handler-visible records initially and add explicit negative tests.

Before accepting the extension, find an application instance with material
dynamic frequency and pair its removed IR site with reduced allocations.
Neither unchanged application baseline currently establishes that link.

## Completed allocations and local calibration

[`reportObjectAllocations`](../tests/helpers/object-allocation-counter.ts) reuses
the completed-call wrappers from
[`gui-allocation-counter.ts`](../tests/helpers/gui-allocation-counter.ts).
Returns from `rt.alloc` and `rt.allocRaw` increment the counter. The internal
`rt.allocRawSlow` call to `rt.alloc` remains unwrapped, counting slow raw
allocation once. RAX retains its allocated pointer. Counts survive collection;
`rt.blocks` does not. A block is not necessarily one JavaScript object.

A dedicated nonallocating exit reporter writes
`NONA_COMPLETED_ALLOCATIONS=<decimal>` to stderr, including startup and shutdown
before the hook. It uses neither live heap counts nor call-statistics mode;
inlining remains enabled. Separate ordinary CLI builds provide timing and RSS.

The focused native calibration invokes normal allocation, a guaranteed large raw
fallback and repeated small raw allocations. It reports delta 4 in ordinary and
GC-stress modes, writes through returned pointers, checks the unwrapped internal
fallback call and checks the exit receipt. All semantic fixtures match Node.

| Windows x64 fixture            | Output | Ordinary count | GC-stress count |
| ------------------------------ | ------ | -------------- | --------------- |
| Record, 20 iterations          | 400    | 1090           | 1090            |
| Handwritten scalar control, 20 | 400    | 1064           | 1064            |
| Record, 0                      | 0      | 1070           | 1070            |
| Scalar control, 0              | 0      | 1064           | 1064            |
| Alias mutation                 | 2210   | 1090           | 1090            |
| Handler observation            | 400    | 1090           | 1090            |

Subtracting setup gives `(1090-1070)-(1064-1064)=20`, one completed allocation
per record. The process-total difference of 26 also includes helper setup; it is
not 26 removed records. The handwritten control has no `newObject` in `work`:
this is a measurement witness, not an implemented optimizer result.
[Local raw receipts](investigations/717/local-fixtures.json) retain hashes and
commands. These tiny fixtures were local; full workloads were not run on the PC.

## Hosted unchanged baseline and outstanding evidence

Retrieved the existing
[hosted release benchmark](https://github.com/40oleg/nona/actions/runs/49651390669),
artifact `16936137731`, measured source
`3e7e241763ff2467c4f87fc3302d918ff642fc21`, dated 2026-12-15. Compiler sources
and both inputs match the investigation base except the generated version literal.
[Selected raw samples and provenance](investigations/717/hosted-baseline.json)
retain all ten Node/Nona samples, build metadata, commands, runtime versions,
checks, machine details and the upstream archive digest. The original archive
retains remaining suites and raw exports. It contains no allocation counts.

Linux 7.0.0-1018-aws x64, Xeon 6975P-C, 4 vCPUs, 15.3 GiB RAM; Node v26.9.0,
Deno 2.9.9, Bun 1.4.5. Runner contention was unknown. These are medians of
uninstrumented fresh-process runs using `bench/lib/measure.mjs` and GNU time.

| Unchanged workload                      | Node wall ms | Nona wall ms | Node peak RSS MiB | Nona peak RSS MiB | Matching check |
| --------------------------------------- | ------------ | ------------ | ----------------- | ----------------- | -------------- |
| `09_gc`, SCALE=0.1, 500,000 iterations  | 32.85        | 40.75        | 56.49             | 12.43             | 999000         |
| `real/log-scan`, SCALE=1, 200,000 lines | 253.1        | 992.1        | 232.94            | 245.29            | 124766569      |

GC's internal allocation-loop time was 11.607 ms on Node and 36.620 ms on Nona;
wall time includes startup. The archive's shared `info.scale=0.1` describes the
micro suite: `report.mjs` separately defaults `real-scale` to 1. All selected
samples exited zero and matched checks. These are not the original five-million-
iteration measurement and establish no before/after improvement.

The [hosted workflow](../.github/workflows/object-allocation-investigation.yml)
runs serially on Linux and Windows, pins Node 26.9.0, validates focused fixtures,
and measures the **unchanged** two scripts at SCALE=1. It retains full IR, hashes,
outputs, builds, ten uninstrumented samples, Linux GNU-time peak RSS and separate
allocation receipts. Windows RSS is null under the existing measurement convention.
Fixtures run ordinary/stressed; full unchanged workloads run ordinary GC only.

```sh
# Hosted only, after the harness publishes this tooling commit:
node scripts/object-allocation-investigation.mjs measure 1 work/object-allocation-new
```

New hosted counts, full-size timings, Linux native fixture results and a measured
application instance remain **pending**. This step's instruction forbids pushing
or opening a PR, so GitHub cannot execute the new tooling yet. Existing hosted
results cannot supply counts retroactively. Preserve this limitation for step 2;
do not substitute static sites, live heap counts or instrumented timings.

## Proof scope

[Formal verification](formal-verification.md) models move/copy/liveness rules
with opaque effects and identities, explicitly excluding concrete allocation/GC
and operational exceptions. No covered Lean scalar-replacement theorem changes
in this diagnostic-only step. Step 2 must review the copy and handler-boundary
assumptions in [ProductionMoves.lean](../verification/Nona/ProductionMoves.lean)
and matching production tests if it changes those rules. A heap/provenance proof
must state its model and production correspondence; existing move theorems do
not prove the proposed allocation transformation.
