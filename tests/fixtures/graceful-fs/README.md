# graceful-fs constants regression fixture

The four JavaScript files and `package.json` are vendored from graceful-fs
**4.2.11**, upstream commit
[`514861c372899df14beb7aaecca4cdbb498d7d11`](https://github.com/isaacs/node-graceful-fs/tree/514861c372899df14beb7aaecca4cdbb498d7d11)
(tag `v4.2.11`). Only formatting is changed. The upstream ISC license is retained
in [LICENSE](LICENSE). No package installation or network access is needed by
the tests.

`polyfills.js` requires `constants` at module load. Its complete constant surface
is `O_WRONLY` and `O_SYMLINK`, including the
`constants.hasOwnProperty('O_SYMLINK')` checks in the lchmod/lutimes polyfills.
On Linux and Windows `O_SYMLINK` must be absent, rather than an own property whose
value is `undefined`.

The [npm tests](../../npm.test.ts) copy this package into a temporary project's
`node_modules`. They compare both constants aliases with Node (identity, built-in
inventory, values and property presence), then load the real graceful-fs entry,
read a UTF-8 file and receive `ENOENT` for a missing file through callbacks.
An exit-time count requires both callbacks to finish. The tests do not establish
stream support, descriptor-exhaustion retry behavior or electron-updater support.

## Review verification (2026-11-28)

Compiler source: `73c572f73d537c4af4c4dfd8dd37da9dcb574d23` (follow-up review of
the implementation for #669). Host: Windows x64, OS `10.0.26300`, Node.js `v26.9.0`.
All commands ran serially from the Nona checkout, with temporary files kept under
its ignored `work/` directory:

```powershell
$env:TEMP = Join-Path (Get-Location) 'work/tmp'
$env:TMP = $env:TEMP
$env:UV_THREADPOOL_SIZE = '1'
npm run build
node --test --test-concurrency=1 --test-name-pattern='constants|graceful-fs' dist/tests/npm.test.js
```

The build succeeded. The targeted test command exited with status 0:

```text
✔ constants aliases share an instance and match Node filesystem values and presence (2353.3065ms)
✔ constants supports default and named ES module imports with CommonJS identity (1426.732ms)
✔ constants cross-compilation selects target flags and omits absent exports (6.8507ms)
✔ graceful-fs loads its constants polyfills and reads files through callbacks (8699.4595ms)
ℹ tests 4
ℹ suites 0
ℹ pass 4
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 12958.44
```

The native Windows programs executed successfully, resolving the earlier local
execution-permission gap. The cross-compilation test checks generated module
values and exports for all eight targets; it does not execute a Linux program.

## External port verification

The issue reports VI Toolkit on Linux x64 with Nona v0.36.0, source commit
`1eaeb279fdd7305f6dff21299be4e395a6a970ac`. Its checkout and lockfile were not
available during implementation or the review verification above, so **4.2.11
is the offline regression baseline, not a verified VI Toolkit pin**. The
follow-up review confirmed that `Test-Path proto` returns `False` in this checkout
and `git ls-files -- proto/build-proto proto/probe.py` returns no paths.
`wsl --list --quiet` reports that Windows Subsystem for Linux is not installed;
`Get-Command docker,podman,qemu-system-x86_64 -ErrorAction SilentlyContinue`
finds no executable. No runtime was installed and no files outside this checkout
were modified.

**The original VI Toolkit verification remains outstanding.** Its
repository/revision and original lockfile with resolved dependencies are still
required. Neither
`./proto/build-proto` nor the external electron-updater probe has been run with
this compiler; no later updater failure is claimed.

From that checkout on Linux x64, select the changed compiler and run:

```sh
./proto/build-proto
python3 proto/probe.py --source-cli constants updater
```

Record the VI Toolkit revision, graceful-fs version, compiler revision, Node
version and full output. A subsequent failure must be reported separately from
the former `Cannot find module 'constants'` failure. Nona's hosted Linux check
job keeps this fixture and its Node oracle, and separately runs the
[pinned public electron-updater load-only comparison](../updater-load/README.md)
against v0.36.0. That public lock is not the original VI Toolkit lock and does
not replace the external port verification.
