# Numeric loop proof diagnosis (#720, step 1)

Base: `f7839e01ce0512689c2cb5dd7b576f01d5ac5e7c` (v0.38.0).
This step adds characterization and an inspection command; it changes no
optimizer, runtime, benchmark algorithm or Lean rule. Step 2 must demonstrate
an eliminated operation and measure its effects against this base.

The release gate was checked before investigation: the non-draft v0.38.0
release has eight nonempty native archives and `SHA256SUMS`, its
[release workflow](https://github.com/40oleg/nona/actions/runs/49733587336)
succeeded at the base/tag commit, and its milestone is closed with no open
issues. #720 remains in the existing harness claim for v0.39.0.

## Reproduce without running benchmarks locally

From the repository root, with Node 26 and dependencies installed here:

```powershell
npm ci
npm run build
node scripts/inspect-numeric-loops.mjs work/issue-720/inspection
node --test --test-concurrency=1 dist/tests/representations.test.js dist/tests/register-loops.test.js dist/tests/typed-array-bce.test.js
```

The [inspection script](../scripts/inspect-numeric-loops.mjs) reads the four
unaltered workloads below and the three focused helper fixtures, calls `compileToIR`, writes their IR and Linux/Windows
x64 assembly, and records image bytes, single-sample compilation time and static
instruction counts in `summary.json`. Its counts cover each two-block loop from
the header through the back edge, including conditional GC polling code but
excluding cold stubs. These are emitted instructions, not executed instruction
counts or measurements of which cost dominates. Run commands sequentially.

The `fixtures_*` output names identify the exported strings in
`tests/helpers/numeric-loop-fixtures.ts`, not additional benchmark files.

## Where the proofs stop

| Workload / inner loop                                 | IR producer and rejected fact                                                                                                                                                                                                                                                                                        | Backend consequence                                                                                                                                                                                                                                           |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bench/08_numeric.js`, `k < N`                        | `N` is reloaded with `loadGlobal` in the header. `representations.inductionShape` accepts an invariant bound slot or a header constant, not this header load. Four `property` results in `A[i][k] * B[k][j]` have no Number fact.                                                                                    | No inner register copy. Four inline typed-array probes fail on these ordinary arrays, then four `rt.elementGet` stubs handle the reads. Multiply/add remain generic and the accumulator remains a boxed frame Value.                                          |
| `programs/008-matrix-multiply.js`, `k < right.length` | The bound is a fresh `property` result in the header, rejected by the same bound-definition rule. Inputs are ordinary arrays of ordinary rows; only output rows are `Int32Array`.                                                                                                                                    | A `rt.getLengthCached` call on every header visit, including the final test. Four checked element sites and generic multiply/add remain. Typed output rows do not establish a proof about input rows.                                                         |
| `bench/13_typed.js`, `s += a[i] * a[i]`               | Typed versioning accepts stable script bindings and emits `unchecked` sites. It does not establish Number results. `optimizeFunction` runs `markNumericOperations` before `versionTypedLoops`; `stepNumbers` drops every property result even if rerun on an unchecked site. `loadGlobal` also loses the sum's type. | Unchecked Float64 loads omit receiver/attachment/bounds checks, but each key still converts from double to integer. Loaded Values and arithmetic results are stored and their tags retested. There is no int32 counter proof for the header's `loadGlobal N`. |
| `bench/17_typed_arrays.js`, `y[i] = y[i] * .5 + x[i]` | The literal `4096` is defined in the header. Representation analysis proves an int32 counter, but typed versioning's `source(boundSlot)` accepts only an unwritten slot or stable `loadGlobal`, rejecting that constant definition.                                                                                  | Counter in `r12`, integer compare/update and no index conversion; all three typed element sites still test bounds and attachment. Arithmetic remains generic.                                                                                                 |
| Same script, `sum += ints[i] & 15`                    | The bound has the same versioning rejection. Unlike a raw property result, bitwise `&` with a Number operand produces a Number (`producesNumber`), so the sum qualifies for XMM allocation.                                                                                                                          | `r12` counter, `r13` bit result, `xmm2` sum. One checked typed access remains; generic bitwise admission still converts/checks the loaded value.                                                                                                              |

`bench/17_typed_arrays.js` also measures runtime block operations (`fill`,
`copyWithin`, `set`, `slice`, searches). Their timings are not evidence that
the source-level nested loops have bounds-check elimination.

The [focused matrix fixture](../tests/helpers/numeric-loop-fixtures.ts) passes
`n` as an invariant parameter instead of reloading a script binding or length.
All three nested loops receive guarded induction facts; the inner one gets a
register copy. Thus nested control flow alone does **not** lose every counter
proof. The x64 planner sorts by region size and marks blocks `taken`, so once
it plans the inner region it skips overlapping outer regions. That exclusion
is a separate consumer restriction, not why the actual matrix has no inner
induction fact.

For matrix BCE, `typed-loops.analyzeLoop` also rejects the first `A[i]` /
`left[row]` access: its key is not the inner induction slot. Hoisting just that
row does not fix `B[k][j]`: its second receiver is produced by a property read
inside the loop, which `source()` cannot establish as stable. Moreover,
`rt.typedLoopGuard` accepts typed arrays, not ordinary dense arrays. Applying
the existing typed guard to the benchmark's ordinary rows would fail at entry.

### Producer / consumer boundary

1. [Lowering](../src/ir/lower/base.ts) chooses `loadGlobal`, slot copies or
   `readCell`/`writeCell`. A mutable captured binding is a heap cell; the
   comparison's temporary is not the counter's storage.
2. [numbers.ts](../src/ir/numbers.ts) intersects slot Number facts, emits
   `numeric` and `numericKey`, and forgets property/global/cell/call results.
   A numeric key proves neither an integer index nor an in-range access.
3. [typed-loops.ts](../src/ir/typed-loops.ts) creates guarded copies only for
   the narrow stable-receiver, same-index, primitive-operation whitelist.
   Calls, allocations, other properties, handlers and cell operations reject it.
4. [representations.ts](../src/ir/representations.ts), run last by
   [optimize.ts](../src/ir/optimize.ts), records int32 induction, unboxed slots
   and escapes for both versions. It does not infer row contents or heap effects.
5. [register-loops.ts](../src/backend/x64/register-loops.ts) selects disjoint
   regions and eligible registers. [operations.ts](../src/backend/x64/operations.ts)
   consumes those plans and `numeric` annotations;
   [element-sites.ts](../src/backend/x64/element-sites.ts) consumes
   `numericKey`/`unchecked`/`typedLength`.

## Baseline IR and assembly

At the pinned base, the matrix inner body contains the equivalent of:

```text
property A, i -> rowA                 numericKey
property rowA, k -> left              numericKey
property B, k -> rowB                 numericKey
property rowB, j -> right             numericKey
binary * left, right -> product       numeric absent
binary + acc, product -> next         numeric absent
copy next -> acc
unary increment k                     numeric
```

Both x64 targets have the same following instruction counts in these selected
loops (headers are identifiers in the saved frontend IR):

| Loop                    |         Header | Register copy | Typed receiver tests | Inline bounds tests | `cvttsd2si` | `cvtsi2sd` | `cmp rax, 3` | Frame stores |
| ----------------------- | -------------: | ------------- | -------------------: | ------------------: | ----------: | ---------: | -----------: | -----------: |
| Numeric matrix          |             19 | no            |                    4 |                   4 |           4 |          5 |            7 |           24 |
| Corpus matrix           | 9 (`multiply`) | no            |                    4 |                   4 |           4 |          5 |            7 |           18 |
| Typed sum, guarded copy |             34 | no            |                    0 |                   0 |           2 |          1 |            7 |           20 |
| Typed update            |             33 | yes           |                    3 |                   3 |           0 |          1 |            5 |           16 |
| Typed masked sum        |             37 | yes           |                    1 |                   1 |           1 |          3 |            1 |            8 |

The matrix's four inline length checks belong to speculative **typed** paths.
On the actual ordinary-array path they fail earlier at object kind, before
these conversions/checks execute. In [array-elements.ts](../src/runtime/array-elements.ts),
`rt.elementGet` repeats the Number-key integer round trip, receiver kind,
dense table capacity and hole checks, then copies tag and payload. Dense reads
check table capacity and absence of a hole, not a separate logical array-length
comparison; shrinking truncates entries. Hole/missing/exotic reads retain generic
property lookup and its possible getters. Do not report four dynamically executed
typed length checks for ordinary arrays.

Representative x64 sequences, with addresses/bytes omitted:

```text
; checked inline typed site
cmp rax, 0xd                 ; TypedArrayKind
jne elementSlow              ; actual matrix arrays take this branch
cvttsd2si rax, xmm0
cvtsi2sd xmm1, rax
ucomisd xmm0, xmm1            ; exact integer admission, including NaN rejection
cmp rax, r9                  ; view.length, unsigned jae rejects negatives too
jae elementSlow

; bench/17 masked-sum register loop
cmp r12, 0x1000
...
cvtsi2sd xmm5, r12            ; boxed live-counter write-back before collection
movsd qword [rbp-0x58], xmm5
movsd qword [rbp-0x68], xmm2  ; volatile accumulator saved before call
call rt.collect
movsd xmm2, [rbp-0x68]
...
addsd xmm2, xmm1
add r12, 1
```

Frame-store counts include tag/payload materialization and conditional call
write-backs; they are not all register-allocation spills. `writeBack` and
`callUnderMap` in `operations.ts` must publish every live held Number before
runtime calls, slow paths, GC polls, stress collections and exception escapes.
Volatile XMM values reload after calls; callee-saved GPR counters survive them.
The counter conversion in this poll is necessary, not an index-conversion
regression. A stale pointer tag in a live frame slot would violate stack maps.

## Captured counter and invalidation

The fixture `let i=0; const change=()=>{i=3}; ... if(i===1)change()` returns
`5`, visiting counters 0, 1 and 4. Lowering creates a cell, captures that cell
in `change`, reads it for the header and update, and writes the update back.
The closure writes through its capture. `inductionShape` cannot treat the
header's freshly defined `readCell` destination as a loop-carried slot.
Caching either its Number type or payload across the call would be unsound.
The native regression compares this exact same-cell mutation with Node.

The added [BCE tests](../tests/typed-array-bce.test.ts) also exercise overlapping
views, a getter shrinking another matrix row, an alias shortening an ordinary
array, transfer inside a loop, and resize invalidating tracking/fixed views.
Small arithmetic fixtures cross 2³¹ and 2³² in index, byte offset, scaled length
and last-element offset separately. Length 2³² is not representable in uint32
even though its last byte index may be 2³²−1. No multi-GiB allocation is used.
NaN, infinity, fractional/out-of-range keys, negative zero and short counter
loops crossing int32/uint32 limits retain their Node results.

## Bounded design for step 2

Start with invariant bound materialization (including header constants) and
Number facts for **guarded numeric typed loads**, rather than allocating nested
register regions indiscriminately. A typed-array object proof alone is not a
Number-result proof: BigInt typed loads return BigInt, and slow paths can call
user code. Establish numeric element kind and successful guarded load before
marking arithmetic; retain the original loop for failed guards. Preserve IEEE
NaN, infinity and signed zero, with no reassociation or fast-math.

To improve the actual ordinary-array matrix, a separate bounded row/dense-element
proof is needed. It must establish stable row identity and lengths, own dense
data entries without holes/accessors/proxies, and numeric element tags. Prove
`i`, `j`, `k` independently; `k < N` alone proves neither row length nor that
`B[k][j]` is valid. A row selected by `k` needs its own guard or an established
matrix-wide invariant. Test rectangular/ragged rows and receiver replacement.
Keep code growth bounded, avoid altering benchmark algorithms, and measure each
extension independently before combining it with nested register allocation.

For either approach, any possible callback/coercion, cell write, receiver or
length mutation, detachment/resize, prototype mutation, allocation/exception or
suspension must either reject the region or end it with boxed state and fresh
guards afterward. Do not cache backing addresses across those calls. The
existing [typed guard](../src/runtime/typed-loop-guard.ts) requires fixed,
attached, non-shared ArrayBuffers and the intrinsic length getter;
[view-bounds.ts](../src/runtime/view-bounds.ts) refreshes lengths for resizable
and growable buffers on fallback. Keep these paths. Address math must use
checked wide arithmetic for `byteOffset + index * elementSize` and full lengths;
an int32 counter or uint32 mask is not an address-range proof.

### Lean statement, production guard and regression map

| Statement / scope                                                                                                                                                       | Production obligation                                                                                                                                                                 | Regression / remaining work                                                                                                                                                              |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Existing `Numeric.admission_exact` / `admission_finite_integral_range`                                                                                                  | Exact finite integral signed-int32 admission, preserving separate zero-sign semantics; do not use it as an unsigned length/address theorem.                                           | Existing numeric/remainder tests; new small 2³¹/2³² arithmetic fixtures. Hardware/address correspondence still requires target execution.                                                |
| Existing `ProductionMoves.coalesce_producer_continuation` and `eliminate_correct` (see the [formal reference](formal-verification.md#theorem-guard-and-regression-map)) | A new `numeric` annotation makes operations eligible for pure move/DCE rules. Establish no callback/throw and complete definitions/uses before widening annotations.                  | New unchecked-load characterization plus existing move regressions; numeric-annotation soundness is outside the checked model.                                                           |
| Proposed loop-step and bounded-index statements, **not implemented**                                                                                                    | Include initial nonnegative integer, final update range, invariant bound/receiver, dominance of test over access, wide byte scaling/addition, attachment and no invalidating effects. | Matrix/local-bound and constant-bound characterization, captured-cell, alias/length/transfer/resize regressions. Step 2 must add matching Lean statements and production tests together. |

There is no existing Lean theorem proving typed BCE, loop invariant inference,
heap-cell invalidation or nested register allocation. No Lean statement changed
in this step; claiming these optimizations formally verified would exceed the
[checked scope](formal-verification.md#checked-boundaries-and-remaining-correspondence-gaps).

## Hosted measurements and target scope

The retained [hosted v0.38.0 benchmark](https://github.com/40oleg/nona/actions/runs/49651390669)
measured `3e7e241763ff2467c4f87fc3302d918ff642fc21`. Its full raw artifact is
`release-benchmark-3e7e241763ff2467c4f87fc3302d918ff642fc21-1`, ID `16936137731`,
SHA-256 `c488a18c9271f48a89c12a21f6fc14627bde26cfeb063c9d6f27ff1b7341c2ea`.
It was downloaded and inspected, not inferred from the historical 7.3× ratio.
Compared with this step's base, `src/`, `bench/`, the corpus matrix and build
script differ only in generated `src/version.ts`; the lockfile changes only
package version metadata. Verify that relationship with:

```powershell
git diff 3e7e241763ff2467c4f87fc3302d918ff642fc21 f7839e01ce0512689c2cb5dd7b576f01d5ac5e7c -- src bench programs/008-matrix-multiply.js scripts/build.mjs package-lock.json
gh run download 49651390669 --repo 40oleg/nona --name release-benchmark-3e7e241763ff2467c4f87fc3302d918ff642fc21-1 --dir work/issue-720/hosted-baseline
```

The artifact's `work/release-benchmark/micro.json` records ten fresh processes
after warm-up, `SCALE=0.1`, Node 26.9.0, Deno 2.9.9, Bun 1.4.5, Ubuntu x64,
Xeon 6975P-C, four vCPUs, 15.3 GiB RAM. All 40 samples per selected script
exit successfully and agree on `check`; corpus stdout also agrees.

| Metric (ms, median)         |      Node |       Nona |               Check | Nona build (s) | ELF bytes |
| --------------------------- | --------: | ---------: | ------------------: | -------------: | --------: |
| `08_numeric` / `matmul200`  | 22.668449 | 121.167108 |             4805624 |           0.58 |   4820992 |
| `13_typed` / `f64_10M`      | 11.226319 |  17.805873 |   83333208333781890 |           0.56 |   4820992 |
| `17_typed_arrays` / `loops` |  5.697282 |   1.459267 | -1251283784.1610308 |           0.58 |   4853760 |

An additional exact-base run was dispatched using
`gh workflow run release-benchmark.yml --repo 40oleg/nona --ref v0.38.0`:
[run 49849783814](https://github.com/40oleg/nona/actions/runs/49849783814).
Its evidence must be checked before substituting new numbers for the retained
measurements above. At this step's handoff it was still running; no exact-base
timings from that run are claimed. The retained measurements above have the
same optimization/runtime/benchmark sources, with the metadata differences
explicitly identified. This step does not claim a performance improvement.

Local inspection successfully emitted Linux/Windows x64 images. Windows native
regressions use `runOnHost` with GC stress and the Node oracle; full/long suites
stay hosted. The two x64 targets' selected loop counts match. Native Linux,
arm64, macOS and BSD execution, full GC stress, compile-time distributions and
size **deltas** for a functional change remain step-2 acceptance work. Baseline
single compile samples are retained by the inspection command, not promoted to
performance results. No production sources change here, so this step introduces
no compiler-code or emitted-code-size change.

Validation on Windows (Node 26.9.0): build passed; the three focused test files
passed all 28 then-present tests with concurrency 1, followed by the added
matrix value/shape test passing separately (29 targeted tests total). The
inspection command completed for all four workloads and three fixtures on both
x64 targets. Prettier checked every changed file, and `npm run check:doc-links`
passed. No local benchmarks, full suites or Lean build were run.
