# Public electron-updater load-only probe

These three inputs were supplied by the coordinator from the
[public Windows comparison for #669](https://github.com/40oleg/nona/pull/676#issuecomment-7244003671).
They pin `electron-updater` **6.6.2**, override `graceful-fs` to **4.2.11** and
resolve `fs-extra` **10.1.0**. The complete dependency graph is recorded in
`package-lock.json`; packages are installed from npm, not replaced with stubs.

The input bytes are unchanged, including the CRLF in `package.json` and
`probe.cjs` and LF in the lock. Git attributes and Prettier exclusions preserve
them. The [npm tests](../../npm.test.ts) check these SHA-256 values:

| Input               | SHA-256                                                            |
| ------------------- | ------------------------------------------------------------------ |
| `package-lock.json` | `366fd616dc7b29d018c204fa21e2e485d82b9f3324438bc1eaa83830f8d6cf2f` |
| `package.json`      | `15b137fc4a0f3e284aa3c9f64cfcdfc3ede40087ad321ccd35c40576bbb976d7` |
| `probe.cjs`         | `8b1e1b35d187e589b1af871443adea3c99b06cded5398665dc562b30553273f3` |

## Hosted Linux check

The existing `linux-native` job in [check.yml](../../../.github/workflows/check.yml)
runs the opt-in comparison once on GitHub-hosted Ubuntu x64. It builds the
candidate source CLI and an untouched v0.36.0 source CLI at
`1eaeb279fdd7305f6dff21299be4e395a6a970ac` on the same runner and Node version.
The baseline checkout is pinned to that commit and must remain free of tracked
changes after its build. No prebuilt Nona executable is used.

The test copies only the three inputs into a fresh temporary project, runs
`npm ci --ignore-scripts --no-audit --no-fund` there, checks lock and installed
versions, and compiles the identical `probe.cjs` with each source CLI using
`--target linux-x64`. It executes both resulting x86-64 ELF files serially:

- v0.36.0 must compile successfully, then exit 1 with the specific
  `Error: Cannot find module 'constants'` diagnostic and a require stack starting
  at the real `graceful-fs/polyfills.js` and ending at `probe.cjs`. A signal,
  timeout, compilation error, different missing module or other diagnostic fails
  the check.
- The candidate must compile successfully, then exit 0 with exactly
  `AppUpdater function` on stdout and no stderr.

The test verifies the input hashes after installation and after each execution.
Its only package action is the supplied `require('electron-updater')` and
`typeof updater.AppUpdater` inspection. It never constructs an updater, invokes
an updater method or contacts an update service. Network access is needed only
to fetch compiler dependencies and the locked npm packages.

CI enables `NONA_UPDATER_LOAD_INTEGRATION=1`, sets
`NONA_UPDATER_BASELINE_CLI=work/updater-v0.36.0/dist/cli.js` and supplies
`RUNNER_ENVIRONMENT=github-hosted`, then runs:

```sh
node --test --test-concurrency=1 --test-name-pattern='^electron-updater public load-only probe' dist/tests/npm.test.js
```

Ordinary runs skip this integration test. Local targeted runs can check fixture
integrity without downloading or compiling the updater:

```sh
node --test --test-concurrency=1 --test-name-pattern='^electron-updater public fixture' dist/tests/npm.test.js
```

The hosted job's logs are the Linux execution evidence; adding this check does
not itself establish that the hosted run passed. The existing constants alias,
Linux value/presence and offline graceful-fs callback tests remain in place.

## Original VI Toolkit input remains unavailable

This is the pinned **public comparison probe**, not the original VI Toolkit
lockfile or proof of its resolved dependency versions. The original checkout,
revision and lock remain unavailable. Its `./proto/build-proto` and
`python3 proto/probe.py --source-cli constants updater` run still need separate
evidence, as described in the [graceful-fs fixture notes](../graceful-fs/README.md#external-port-verification).
Passing this load-only check addresses the independently reproducible public
Linux failure; it does not establish updater operation or full port compatibility.
