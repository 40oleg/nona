# Call cost investigation (#716, step 1)

This records the baseline and measurement tools for
[#716](https://github.com/40oleg/nona/issues/716). No call optimization is
implemented here. `bench/14_calls.js` and `bench/15_classes.js` remain unchanged.

## Evidence and remaining measurement gate

The existing hosted baseline below is measured. The new focused matrix and
per-source-site trace jobs are prepared, **but their hosted results are pending**.
This checkout must be committed without pushing, so GitHub cannot execute its new
workflow during this step. Windows local smoke results establish correctness,
not performance. WSL is not installed, so real QEMU traces were not collected
locally. Synthetic reader tests do not establish real cache or guard miss counts.
Do not treat step 1's attribution gate as complete until those artifacts exist.

The release gate was checked on 2026-12-16 before implementation: v0.38.0 is a
published non-draft release, its eight native archives and `SHA256SUMS` are
nonempty, its milestone is closed with no open issues, and
[release run 49733587336](https://github.com/40oleg/nona/actions/runs/49733587336)
succeeded on its tag commit `f7839e01ce0512689c2cb5dd7b576f01d5ac5e7c`.
#716 is claimed by the existing harness for v0.39.0; no state labels were reset.

## Published acceptance baseline

[Hosted run 49651390669](https://github.com/40oleg/nona/actions/runs/49651390669)
measured source `3e7e241763ff2467c4f87fc3302d918ff642fc21` on 2026-12-15:
GitHub-hosted Ubuntu, Linux `7.0.0-1018-aws`, Intel Xeon 6975P-C, four vCPUs,
15.3 GiB RAM, Node v26.9.0, Deno 2.9.9, Bun 1.4.5. The compiler's package version
was still 0.37.0 before the release bump. Between this source and the v0.38.0 tag,
the only `src/` change is the version literal; both acceptance inputs are identical.

These are internal loop times in milliseconds, median (Q1–Q3), ten fresh-process
samples after one discarded process, `SCALE=0.1`, ordinary optimized builds with
no call statistics or coverage. A discarded process does not warm Node's JIT in
the next process. Inputs are one million direct calls, 100,000 closure
allocations/calls, 400,000 call/apply calls, and 500,000 calls per method loop.

| Workload / metric          | Nona, ms               | Node, ms               |
| -------------------------- | ---------------------- | ---------------------- |
| `14_calls` / `calls10M`    | 19.144 (18.940–19.361) | 5.465 (5.381–5.529)    |
| `14_calls` / `closures1M`  | 34.985 (34.275–35.740) | 15.470 (15.278–15.639) |
| `14_calls` / `callApply4M` | 31.023 (30.750–31.579) | 6.169 (5.606–7.027)    |
| `15_classes` / `mono5M`    | 18.730 (18.601–18.811) | 1.433 (1.356–1.462)    |
| `15_classes` / `poly5M`    | 28.039 (27.941–28.203) | 3.031 (2.951–3.376)    |
| `15_classes` / `new1M`     | 20.029 (18.644–21.474) | 10.281 (9.907–10.732)  |

Every retained Node and Nona checksum agrees: `544999950000` for calls and
`14833341` for classes. Executable sizes were 4,820,992 and 4,833,280 bytes;
the report's single compile observations were 0.57 and 0.58 seconds. These are
**not repeated compile medians**; text size and precise disk-cache conditions are
unavailable in that historical micro report. The new runner supplies those fields.
There are no after-optimization numbers in this change.

Raw records, including Deno and Bun, are retained in
[`release-v0.38.0.json`](../bench/calls/baselines/release-v0.38.0.json), selected
without changing records from the hosted `micro.json`. The original report artifact
is ID `16934833451`, SHA-256
`43d1316c305b80cb39c767c0cc26ae14fe6150fca69990f14aabb22bfe19a93b`.
The complete archive is ID `16936137731`, SHA-256
`c488a18c9271f48a89c12a21f6fc14627bde26cfeb063c9d6f27ff1b7341c2ea`.
Both are downloadable from that run's Artifacts list; see also
[`PERFORMANCE.md`](../PERFORMANCE.md).

## Focused comparisons

See the [execution protocol](../bench/README.md#focused-call-cost-matrix-716).
Each matrix entry is a separate generated program and timed loop. The method
families vary receiver prototypes independently of the shared outer body:

| Family                              | What is measured / control                                                                                                                                             |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `shared-{1,2,3,5}`                  | One inherited strict body using `this.w`, no nested call, over the named number of receiver classes                                                                    |
| `nested-{1,2,3,5}`                  | One inherited `scaled` body; its `this.area(x)` site sees one, two, three or five distinct bodies                                                                      |
| `lookup-{1,2,3,5}`                  | Read `receiver.scaled` and consume its identity in the checksum; never invoke it                                                                                       |
| `preread-{1,2,3,5}`                 | Read `scaled` before timing, invoke the saved function using `.call(receiver, x)`; nested `area` dispatch remains                                                      |
| `getter-{lookup,call}`              | Observable getter returns one body and counts reads; exactly one read per iteration                                                                                    |
| `{direct,indirect}-args-N-params-P` | Supplied arity 0/1/2/4/8, exact, one missing and (where possible) one extra; all declared parameters are consumed                                                      |
| `receiver-*`                        | Unused versus used `this`, object `.call`, strict/sloppy primitive `.call`, bound functions, a bound method fallback, bare strict calls and an arithmetic loop control |

Indirect functions are selected from two bodies using `CALL_TARGET` before the
loop. Both selections have the same result and are checked under Node. Direct
calls retain ordinary optimization, including inlining. The eight-argument row
also crosses the descriptor stub's four-argument unrolling threshold. No
tail-call staging changes are made; 15/16/17-argument tail-boundary validation
belongs to step 2 if it changes that path.

## Attribution from the implementation

| Layer                                                                 | Establishes / consumes                                                                                                  | Cost and limit of inference                                                                                                                                                                                                                                                                                                                                                        |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lookup (`src/runtime/property-cache.ts`)                              | `rt.icMethod` consumes each property's method cache, filled through `rt.icGet`; four shape/prototype/node/epoch entries | Outer `scaled` has one body even with five receiver prototypes. Inner `area` has distinct bodies. A method-cache miss can still hit `rt.icGet`; only its slow path goes to `rt.getPropertyCached`. Epoch changes, accessors and receiver representation affect hits. Receiver count alone is not a miss measurement.                                                               |
| Method dispatch (`src/backend/x64/method-sites.ts`)                   | Consumes the already-read callee and evaluated argument slots                                                           | Checks object/function kind and bound/generator/arrow/class flags. Ordinary object receivers pass directly; primitive receivers require raw strict `this`. Calls the loaded code pointer; this is a plain-function eligibility guard, **not** a monomorphic code-identity cache. Varying `area` targets need not cause eligibility misses.                                         |
| Target identity (`src/backend/x64/operations.ts`, `src/ir/inline.ts`) | `isFunctionCode` compares an already-read callee's kind and code against an IR target                                   | Enables existing direct-call inlining. The inliner excludes calls with receivers. Count its failed guards separately from method eligibility fallback; no identity guard at a method site means “not present”, not an observed zero-miss identity cache.                                                                                                                           |
| Argument staging (`src/runtime/call-sites.ts`)                        | Descriptors resolve caller operands into a contiguous argument area consumed by `rt.invoke`                             | Copies each supplied 16-byte Value, unrolled for 0..4 arguments, loop otherwise. Method fast paths copy their supplied operands inline. This is distinct from the callee's parameter copy.                                                                                                                                                                                         |
| Frame entry (`src/runtime/prologue.ts`)                               | Caller supplies argc/argv/callee/receiver; prologue establishes parameter slots and precise GC roots                    | General entry copies `min(argc, parameters)` Values in two eight-byte halves, clears remaining live-entry slots and links roots. Fixed stubs cover eligible 0..4-parameter frames; exact direct entries cover eligible frames with up to eight parameters. Missing arguments can select a different path. Lean frames clear receiver slots instead of copying `this`/`new.target`. |
| Return (`src/backend/x64/operations.ts`)                              | Caller consumes the result; callee restores the enclosing root/frame                                                    | Copies result, unlinks roots, restores RBP/RSP and returns. Removing a call also removes entry/return work, so wall-time differences are not pure dispatch costs.                                                                                                                                                                                                                  |

The diagnostic adds only zero-byte assembler labels. Exporting `NONA_ELF_MAP`
and `NONA_FN_NAMES` lets a bounded external QEMU trace join events to one
build's function/source offset and property name. It changes neither call ABI
nor machine instructions, inserts no counters, and does not use `callStats`.
Local before/after compilation of the same three-class probe produced identical
whole Linux x64 and Windows x64 images. This does not replace native Linux tests.
Calling convention, rooting and Lean proof assumptions are unchanged; the
[calling convention reference](architecture.md#code-generation-and-calling-convention)
continues to apply.

For each lookup source site, the trace reports entries, method-cache entries,
cache-fill misses, bypasses and slow `icGet` lookups. Bypasses include unshaped or
primitive receivers and own-property paths delegated to `icGet`; they are not
cache-fill misses. A method-cache hit count is `methodEntries - methodMisses -
methodBypasses`. Ordinary lookup-only sites have zero `methodEntries`. For each method invocation it reports entries,
fast-path entries and eligibility fallbacks. For each existing code-identity
guard it reports entries, hits and misses. An event inside a nested lookup is
assigned to that nested source site. The reader rejects unknown translation
blocks and incomplete method guard accounting. It is deliberately restricted to
these synchronous fixtures; it is not a general stack-aware profiler or #743's
persistent source/inline-chain profile. Keep the raw trace, symbol map, function
names, generated source and assembly together. IDs are meaningful only within
that build. Startup/setup sites remain separate rows; trace runs include cold
cache fills, and their iteration count is not comparable with baseline timings.

## Selected step-2 candidate and limits

The selected candidate is guarded inlining of a small strict inherited method
without captures, initially the shared body without nested dispatch. It would
remove a frame where the existing inliner currently rejects a receiver. The
large measured inherited-call gap and this source restriction justify measuring
this candidate; they do not prove frame entry is the dominant cost. Require the
focused hosted matrix and per-site miss counts before implementing it. If lookup
dominates even at one to three targets, reconsider that selection.

Keep the property read before argument evaluation. A failed target guard must
invoke that saved callee with the original receiver and evaluated arguments,
even when an argument mutates the method. Preserve getter read counts. Step 2
must exercise overrides, accessors, missing/extra arguments, `this`, `arguments`,
rest, exceptions, recursion, GC roots and unwinding on both x64 hosts; update the
calling convention reference and covered proofs if assumptions change.

Differences between paired loops are evidence of combined costs, not additive
nanosecond estimates: Node may inline/devirtualize or eliminate computations;
`.call` has builtin guards; receiver selection includes indexing/modulo; caches
warm within each process; GC may advance epochs; frame layouts differ with live
slots and arity. Repeated compile times include process startup, frontend,
optimization, runtime generation/linking and output writes. OS file caches are
uncontrolled. Report these limits alongside wins and losses, code size and
compile time. Do not subtract unrelated aggregate `--call-stats` totals: that
option disables inlining in `src/compiler.ts`.

## Hosted receipt checklist

- Run `call-benchmark` on the pushed commit; retain both hosted x64 artifacts.
- Confirm every `summary.json` and `trace-summary.json` says `complete: true`.
- Record run URLs, artifact IDs and SHA-256 digests, source commit, input hashes,
  machine/runtime versions and effective options.
- Add medians/IQR for the focused pairs and list lookup/guard counts per site,
  separating outer `scaled`, inner `area` and setup sites.
- Compare the unchanged acceptance workloads at the same scale on the same
  machine before/after step 2, with executable/text sizes and repeated compile
  medians for both cache conditions. A historical run on another runner is
  context, not a paired improvement measurement.

## Local validation on 2026-12-16

- `npm run build` passed on Windows x64, Node v26.9.0.
- Six serial `bench/calls/calls.test.mjs` tests passed, including all 55 focused
  programs against independent checks in Node with both indirect target selections,
  separate nested/bypass/identity trace accounting, malformed trace rejection and
  PE/ELF text-size definitions.
- Sixteen selected serial native smoke cases agreed with Node, including one- and
  five-class shared methods, three- and five-target nested methods, lookup and
  pre-read controls, both getter controls, direct and indirect arity paths through
  eight supplied/nine declared parameters, bound-method fallback and both unchanged
  acceptance programs. Local raw receipts are under `work/calls-smoke` and
  `work/calls-final-smoke`; these short runs are not timing evidence.
- All five existing `method-calls.test.js` tests passed serially. Native semantic
  cases use the existing helper's GC-stress mode; the IR-only case checks method
  annotations. Linux execution and real QEMU traces remain hosted work.
- The pre-label and final-label three-class probe images were byte-identical:
  Linux x64 SHA-256 `0e27bb83355249b2918e4039adf14be5155ab4e9942be766eb081089767dc118`,
  Windows x64 SHA-256 `62474cebce9f3b498f511cd6ecebf63af0e2cffe75bcf20a39570fe0367ece7c`.
- Targeted Prettier and `npm run check:doc-links` passed. No full suite or long
  local measurements were run.
