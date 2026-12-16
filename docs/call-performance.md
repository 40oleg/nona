# Call cost investigation and guarded methods (#716)

This records the baseline, measurement tools and guarded method inlining for
[#716](https://github.com/40oleg/nona/issues/716).
`bench/14_calls.js` and `bench/15_classes.js` remain unchanged.

## Evidence and remaining measurement gate

The existing hosted baseline below is measured. The new focused matrix and
per-source-site trace jobs are prepared, **but their hosted results are pending**.
The blocking performance review finding remains unresolved until both hosted x64
receipts exist and their results have been investigated. Windows local smoke
results establish correctness, not performance. WSL is not installed, so real QEMU
traces were not collected locally. Synthetic reader tests do not establish real
cache or guard miss counts.
Do not treat step 1's attribution gate or step 2's performance acceptance as
complete until those artifacts exist. Step 2 implements the selected candidate
for review and paired hosted evaluation; it does not claim a demonstrated speedup.

The release gate was checked on 2026-12-16 before implementation: v0.38.0 is a
published non-draft release, its eight native archives and `SHA256SUMS` are
nonempty, its milestone is closed with no open issues, and
[release run 49733587336](https://github.com/40oleg/nona/actions/runs/49733587336)
succeeded on its tag commit `f7839e01ce0512689c2cb5dd7b576f01d5ac5e7c`.
#716 is claimed by the existing harness for v0.39.0; no state labels were reset.

## Hosted correctness validation

[Run 49813518706](https://github.com/40oleg/nona/actions/runs/49813518706)
validated candidate `6bece93ce03f29e4c0acca21fbd83111c78fd04a` on 2026-12-16
with Node v26.9.0. Both hosts passed all 56 tests in `inlining`, `method-calls`,
`direct-calls`, `call-overhead` and `prologue-stub`, serially, in each mode:

| Host / job | GC stress enabled | GC stress disabled |
| --- | --- | --- |
| [Linux x64](https://github.com/40oleg/nona/actions/runs/49813518706/job/153476611217) | 56 passed, 0 failed | 56 passed, 0 failed |
| [Windows x64](https://github.com/40oleg/nona/actions/runs/49813518706/job/153476610490) | 56 passed, 0 failed | 56 passed, 0 failed |

The native Node-oracle cases include allocation across inline hits and fallback
calls, saved callee/receiver/argument rooting, catch/finally unwinding, recursive
stack overflow and subsequent recovery, method mutation and getters, arities
0/1/2/4/8 and the 15/16/17-argument wrapper boundary. Both jobs also passed the
documentation link check. These successful correctness runs do not establish a
performance improvement; the separate measurement receipts below supply that
evidence when complete.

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
| Target identity (`src/backend/x64/operations.ts`, `src/ir/inline.ts`) | `isFunctionCode` compares an already-read callee's kind and code against an IR target                                   | Step 1 supports bare direct-call inlining. Step 2 adds strict method candidates with at most four code guards. Count their failed guards separately from method eligibility fallback; a baseline method site with no identity guard means “not present”, not an observed zero-miss identity cache.                                                                                 |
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

## Step-2 implementation and limits

The candidate adds strict method inlining to `calls.ts` and `inline.ts` using
static property spellings from class/object lowering. These spellings select
candidates; they never prove function identity or immutable prototypes. Each site
tests at most four small strict bodies without captures or complex parameter
setup, under the existing operation, growth and depth limits. Recursion through
the same property spelling is excluded. The general method invoke remains as
one shared cold fallback. `currentThis` is copied from the evaluated receiver;
arguments and return Values use ordinary fresh caller slots. Both shared outer
`scaled` and its polymorphic inner `area` site can be optimized in their original
functions, but a cloned body's nested calls are not inlined again (depth 1).

This removes a frame on guard hits without changing method lookup, the native
dispatch code, argument staging, the ABI or the prologue's deliberate two-half
parameter copies. The large historical inherited-call gap motivates evaluation;
it does not prove frame entry dominates. If focused hosted lookup/miss results
or timing regressions contradict this choice, revise the candidate before merging.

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

- Before the harness's CI-triggering push, add and read back `gc-stress` and
  `full-ci` on the single #716 PR. This step creates no PR and does not push.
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

The workflow now explicitly runs all five affected regression files serially
on hosted Windows and Linux x64 with GC stress on and off, including allocation,
stack overflow and catch/finally cases. The wrapper regression crosses 15/16/17
arguments even though tail-call staging is unchanged. Documentation links run
hosted; the repository's required full validation, comparison and Lean workflows
remain necessary. The [proof scope review](formal-verification.md) records why
the existing Lean statements and assumptions are unchanged.

The same hosted measurement job builds the unmodified step-1 compiler at
`05872ef80771172f4718b19b01c900ec89f21d6f` in a separate directory, then this
candidate. Both run all focused cases and both acceptance programs with ten
retained uninstrumented process samples, five retained builds per cache condition,
one million focused iterations and `SCALE=0.1`. Both Linux builds also get bounded
per-site QEMU traces. `bench/calls/compare.mjs` rejects incomplete receipts,
different inputs/protocols/machines and smoke runs. It emits every Node/Nona phase,
compile medians and IQRs, executable/text sizes, and changes in a Markdown/JSON
report. Required inherited/polymorphic cases must improve with separated IQRs;
regressions over 10% with separated IQRs fail the job for investigation.

**Paired results and raw artifact links are pending.** The artifact's
`comparison.md` will contain
the six acceptance phases (`calls10M`, `closures1M`, `callApply4M`, `mono5M`,
`poly5M`, `new1M`) and every isolated method/direct-call row; the step summary
records its raw archive URL and SHA-256. Copy these measured tables, machine,
source commit, run URL, artifact ID/digest and source-site miss counts here after
the run, investigate regressions, and only then complete #716. Historical numbers
above and local semantic smoke runs cannot supply the missing after measurements.

## Review follow-up: hosted startup blocker (2026-12-16)

At the review check, the published branch `nona/issue-716` pointed to candidate
commit
`d8fbf2cc151692af114098521296a239f9c19111`, but has no PR or Actions runs.
GitHub does not yet list `call-benchmark.yml` as a registered workflow.
An attempt to run
`gh workflow run call-benchmark.yml --repo 40oleg/nona --ref nona/issue-716`
failed with `HTTP 404: workflow call-benchmark.yml not found on the default branch`.
Publishing a branch alone did not start this PR/manual-only workflow.

The review instructions prohibit pushing or opening a PR. This follow-up adds a
push trigger restricted to the existing harness branch and relevant paths, so the
harness's next push of this workflow can start hosted validation and measurement
without waiting for a PR or default-branch workflow registration. The measurement
matrix also keeps the second host running when the first reports a regression.
This is a startup fix, not performance evidence: after that push, collect both
artifacts, record the measured tables and per-site traces above, and investigate
every reported regression before completing #716. No hosted job was started by
this follow-up, and no after medians or real per-site counts are available yet.

Local follow-up validation used Windows x64 and Node v26.9.0, with every command
and test file run serially:

- `node node_modules/typescript/bin/tsc -p tsconfig.json --singleThreaded` passed.
- All seven `bench/calls/calls.test.mjs` tests passed with concurrency 1.
- All twelve tests selected by `--test-name-pattern='#716'` in the five affected
  native/IR files passed with concurrency 1. These include GC rooting, unwind,
  override/getter mutation, receiver/arity and 15/16/17-argument checks.
  `TMP` and `TEMP` pointed inside `work/review-716-tmp`, avoiding the previous
  sandbox failure creating temporary directories outside this checkout.
- Targeted Prettier, documentation links and `git diff --check` passed.

These local checks supply no Linux execution, QEMU counts or hosted timings.

## Step-1 local validation on 2026-12-16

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

## Step-2 local validation on 2026-12-16

- `npm run build` passed on Windows x64, Node v26.9.0.
- All 55 tests in the five affected files passed with concurrency 1. A subsequent
  ten-test #716 run passed after strengthening the allocation/inline-path and
  bound-known-callee/Proxy cases and adding an explicit object-method throw/handler
  IR assertion. Native oracle cases exercise GC stress, with ordinary allocation
  and stack-overflow cases as well. The generated-code assertion checks the
  emitted code-identity guard; the IR assertions check receiver remapping,
  bounded target selection, preserved lookup/fallback and conservative exclusions.
- All seven serial benchmark matrix/reader/paired-report tests passed. Synthetic
  report tests verify rejection of incomplete, smoke and mismatched input receipts;
  they provide no timing evidence.
- Nine serial native smoke workloads matched Node: `shared-1`, `shared-5`,
  `nested-1`, `nested-3`, `nested-5`, `getter-call`, `direct-args-2-params-2`,
  `14_calls` and `15_classes`. Local receipts are in `work/calls-step2-smoke`,
  with 30 focused iterations and `SCALE=0.00003`. Timings and one-sample compile
  observations from these short runs are not acceptance measurements.
- Targeted Prettier and `git diff --check` passed. Full validation, comparison,
  documentation links, proofs, native Linux execution and real traces stay hosted.

The unchanged acceptance source hashes match step 1's `work/calls-final-smoke`
receipts. The deterministic Windows images give the following size check:

| Workload     | Executable before/after, bytes | PE .text virtual before/after, bytes |
| ------------ | ------------------------------ | ------------------------------------ |
| `14_calls`   | 4,891,648 / 4,891,648          | 2,932,673 / 2,932,673                |
| `15_classes` | 4,903,424 / 4,907,008          | 2,940,209 / 2,942,209                |

`14_calls` is byte-identical (SHA-256
`a17d66175d55a54ffcd3cb26c785a53892d17bc1fb5bd40c0cf5198b29823fa5`).
`15_classes` adds 2,000 text bytes and 3,584 whole-file bytes. These local images
are separate from the historical release build above; compare their sizes only
with this local pair. Repeated compile medians and all after-optimization phase
medians/IQRs remain pending the paired hosted artifacts.
