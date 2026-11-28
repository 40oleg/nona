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

## External port verification

The issue reports VI Toolkit on Linux x64 with Nona v0.36.0, source commit
`1eaeb279fdd7305f6dff21299be4e395a6a970ac`. Its checkout and lockfile were not
available during this change, so **4.2.11 is the offline regression baseline,
not a verified VI Toolkit pin**. No Linux execution environment is available on
the Windows development machine. The exact pinned version and the external
electron-updater probe remain unverified; no later updater failure is claimed.

From that checkout on Linux x64, select the changed compiler and run:

```sh
./proto/build-proto
python3 proto/probe.py --source-cli constants updater
```

Record the VI Toolkit revision, graceful-fs version, compiler revision, Node
version and full output. A subsequent failure must be reported separately from
the former `Cannot find module 'constants'` failure. Nona's hosted Linux check
job runs `npm.test.ts`, including this fixture and its Node oracle.
