# Native password entry implementation plan

**Goal:** Complete #693 with a protected GTK control and compiled-application
desktop acceptance, addressing the blocking review.

**Architecture:** Add `Element("password")` using the existing application
`text` property and `input` event. A private `GtkPasswordEntryBuffer` owns the
value; the `GtkPasswordEntry` editable delegate contains only masks. Intercept
native insert/delete signals before GTK stores text. Keep the password role,
input purpose, focus, activation and input methods. Disable revealing.

**Constraints:** Ubuntu 24.04 / GTK 4.14; preserve ordinary entries; no helper
library or application interpreter. Work on this branch, serial commands,
targeted local tests only; hosted desktops only; commit without pushing.

## Tasks

- [x] Add failing managed API, layout, label and update regressions in
      `tests/gui-password.test.ts`; run the specific test file.
- [x] Add the password element to `gui-elements.js`, `gui-layout.js`,
      `gui-scene.js` and the private native packet opcode validation.
- [x] Implement private-buffer editing in `src/runtime/gui-secret.ts`, wire
      construction, updates, input delivery and cleanup in `gui-input.ts`.
      Test the emitted callbacks with synthetic Unicode, bounded insertion,
      deletion, recursive mask writes, clearing and disposal.
- [x] Replace the Python GTK subject with a compiled Nona executable, retain
      the independent observer and require input/API/confidentiality/lifecycle
      receipts in both compiler GC modes. Run Python evidence regressions if
      Python is available; desktop execution stays hosted.
- [x] Update GUI reference, host API, README translations and changelog.
      Run targeted tests, build, formatting and documentation link checks.
- [x] Review the full diff and prepare the owner-authored commit, without pushing.

## Validation

- TypeScript build passed.
- Nineteen selected JavaScript tests passed serially: eight password API,
  emitted callback and diagnostic tests; nine ordinary-entry/native regression
  tests; two linked diagnostic tests in both GC modes.
- Thirteen Python evidence tests passed with the existing Python interpreter.
- The production Linux password fixture compiled in both GC modes.
- Formatting and documentation link checks passed.
- Independent read-only review found no blocking correctness or confidentiality
  defect. Hosted coverage also includes middle insertion/deletion and paste over
  a selection.
- Ubuntu GTK/AT-SPI execution remains hosted and has not run in this Windows
  checkout. Passing local checks do not constitute a native desktop receipt.
- Commit is blocked by filesystem permissions: `git add` cannot create the
  shared worktree index lock outside this checkout. No files were staged and
  no commit or push was performed.

## Review focus

- Default accessible labels must never fall back to password text, including
  incremental scene updates.
- GTK must never store an inserted plaintext character, even transiently.
- Unicode positions use characters while signal input lengths use bytes.
- Mask synchronization must not overwrite the private buffer or enqueue stale
  intermediate states; updates must retain the existing revision checks.
- Disconnect delegate callbacks and clear/release the private buffer before
  widget destruction or control-slot reuse.

The user supplied the implementation requirements and authorized completing
the reviewer fix. Routine implementation choices are settled here without an
additional approval cycle. The existing harness claim is retained. The latest
published release v0.37.0, exact-tag successful release workflow, nine nonempty
assets and closed milestone were verified before implementation.
