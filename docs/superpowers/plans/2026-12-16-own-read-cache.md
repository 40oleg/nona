# Own-read cache implementation plan

**Goal:** Address #715 with attributed diagnostics, bounded capacity, reproducible measurements and invalidation checks.

**Architecture:** Compare fixed 2/4/8 entries with two inline entries plus a lazily allocated six-entry extension. Select from measured misses, time and storage. Diagnostic counters and bounded distinct-shape tracking exist only in diagnostic images; the existing exit statistics printer reports them by source/site.

**Constraints:** Stay on this branch, single command/test concurrency, targeted tests only, no push or PR. Preserve the harness claim. v0.38.0 completion verified; #715 belongs to current v0.39.0. Native extension storage contains immutable shape IDs and slot metadata only, never managed receiver/value/node pointers.

## Steps

- [x] Add native regression tests; observe missing diagnostics fail.
- [x] Add diagnostic configuration, source attribution and fixed-capacity controls; measure baseline.
- [x] Implement adaptive bounded extension and validate capacity/eviction plus mutation, prototype, accessor, receiver, out-of-line and GC cases.
- [x] Run serial shape/history/isolated benchmarks and a small Richards sample; retain raw results and report executable/static/dynamic costs.
- [ ] Document invalidation guarantees in object-model reference; add changelog; format touched files, build, run targeted checks, review and commit.

## Review focus

Extension pointers must never be confused with miss counters. Layouts must agree between runtime and code generation, including method/length/super sites and cached base images. Allocation must not collect. Getter reentrancy must not publish stale receiver/node pointers. Own hits must survive GC while inherited hits continue to check epoch and prototype.

## Verification record

The initial diagnostic test failed on the unchanged branch (empty stderr). Native capacity/eviction, source attribution, mutation/GC, layout and overflow tests now pass. Twelve relevant existing cache regressions pass on Windows. The independent read-only review found no critical/important issues; its additional-realm metadata finding was reproduced by a failing generated-program test, fixed, and verified green. No review findings were deferred.

Linux execution and non-x64 execution remain hosted validation, and local short Richards timing is not statistically conclusive. All commands ran with test concurrency 1; one briefly overlapping measurement was discarded and replaced by the final serial archive. No push or PR is authorized.

Commit blocker: `git add` failed before staging with permission denied creating the linked worktree index lock under the shared clone `.git/worktrees/issue-715`. That path is outside the permitted writable checkout. No Git metadata was relocated or permissions changed. The implementation, review, 23 targeted tests, formatting, doc links, and final serial measurement fingerprints/checksums passed; the harness must create the requested commit. Suggested subject: `Improve own-property reads with bounded adaptive caches (#715)`.
