# Public pg full-load compiler fixture

`package.json`, `package-lock.json` and `load.cjs` are unchanged coordinator-supplied
copies from [#672](https://github.com/40oleg/nona/pull/672), source revision
`1565680f4c628ab54c974e06fe559683f721234f`:

- [Original package.json](https://github.com/40oleg/nona/blob/1565680f4c628ab54c974e06fe559683f721234f/tests/fixtures/postgres/package.json)
- [Original package-lock.json](https://github.com/40oleg/nona/blob/1565680f4c628ab54c974e06fe559683f721234f/tests/fixtures/postgres/package-lock.json)
- [Original load.cjs](https://github.com/40oleg/nona/blob/1565680f4c628ab54c974e06fe559683f721234f/tests/fixtures/postgres/load.cjs)

These MIT fixture sources load actual public `pg@8.16.3` and
`pg-copy-streams@7.0.0`. The original lock pins transitive versions and npm registry
integrities. Preserve its bytes, including whitespace. The package description
still refers to its original #665 compatibility work. Git newline and formatter
exceptions cover only these three paths.

| File                | Bytes | SHA-256                                                            |
| ------------------- | ----: | ------------------------------------------------------------------ |
| `package.json`      |   285 | `6a6fbe309763dec7b1ae43f72e306619fa16a2bfa36c74a16003fd97c05614d0` |
| `package-lock.json` |  6989 | `7bc22fc0db8ad18a793eb9a2e2216dbf0f01215a0888f557ce7270c74b34694f` |
| `load.cjs`          |   405 | `86085a8b5d295dc783f4996f207c92d0a0af0ba14283d128d3859be89ab3a0c2` |

The [hosted workflow](../../../../.github/workflows/compiler-benchmark.yml) copies
these files to a fresh, isolated work directory, verifies the pins, runs `npm ci
--include=optional --ignore-scripts --no-audit --no-fund` there, and checks the bytes
again. Installation, compiler bootstrap and performance measurements run only on
GitHub-hosted Ubuntu x64. The input identity covers every installed package file;
the evidence artifact retains the complete snapshot and dependency inventory.
Nothing is installed into this repository fixture or the compiler package.

The independent Node oracle runs the full unchanged `load.cjs`, including
`require("dns")`, and checks `dns.lookup`, `pg.Client` and `pg-copy-streams.from`.
No database connection or DNS lookup is made. Both historical compilers compile
that same entry; successfully built fresh ELF outputs are always executed. A
missing-`dns` error from v0.36.0 is a historical compatibility result,
not a passing Node equivalence check. Exact status/stdout/stderr agreement between
the two outputs is reported separately from Node divergence and compiler timings.
Different errors or bytes remain unexpected; failures are never normalized.

This fixture is not the unavailable original VI Toolkit checkout or its lockfile.
The [2026-11-29 observation](../../baselines/2026-11-29-public-pg.md) records all
48 attempts in the [hosted run](https://github.com/40oleg/nona/actions/runs/46204679101),
with [public artifact metadata](https://api.github.com/repos/40oleg/nona/actions/artifacts/15291444705).
There were 12 native compiler timeouts at 90 s and 36 completed builds. All 36
fresh ELF programs exited 1, stdout empty, with `Error: Cannot find module 'dns'`
and the unchanged entry's require stack. Node exited 0 with the expected PASS
line and empty stderr. Completed native/source pairs agreed exactly with each
other and diverged from Node; timed-out builds have no output comparison.
The report separates compiler elapsed/RSS, cache provenance, exclusive phases and
actual diagnostic overhead from compatibility. This locked public graph supplies
the [performance acceptance evidence](../../../../docs/compiler-performance.md#acceptance-evidence-checklist).
The private VI Toolkit checkout was not exercised; no private timing attribution
or compatibility pass is implied. The completed synthetic baseline and all older
receipts retain their own scope.
See the
[compiler protocol](../../../../docs/compiler-performance.md#separate-public-pg-load-observation)
for the bounded plan, acceptance distinctions and historical local validation record.
