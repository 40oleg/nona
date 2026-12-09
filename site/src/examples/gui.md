# Native Ubuntu desktop

The experimental `nona:gui` module provides GTK windows and retained elements on
Ubuntu 24.04 x86-64 with GTK 4.14. Its executable uses the system graphics libraries
without a browser, DOM, WebView, Electron or Node.js. Stock Ubuntu 20.04 and 22.04
do not meet the supported library floor. Native acceptance receipts are pending.

The sample has a service list and scrolling stdout log, a settings page with a
toggle and system folder chooser, local image/font assets, custom drawing, native
text entry, focus navigation, shortcuts and application-state updates. A real
child writes stdout while timers and Promise continuations run. Finish demo
disposes the controls and lets remaining work drain; closing the window reopens it.

```sh
sudo apt-get install libgtk-4-1 libpangoft2-1.0-0 python3
npm ci
npm run build
mkdir -p work/gui-demo/gui-assets
node dist/cli.js build site/samples/gui.linux.mjs --target linux-x64 -o work/gui-demo/gui
cp site/samples/gui-assets/* work/gui-demo/gui-assets/
./work/gui-demo/gui
```

The child uses Python only for this demonstration. Distribute `gui-assets/` with
the ELF. The log retains the latest 28 complete logical lines, preserving UTF-8,
CRLF and whitespace across partial or coalesced pipe deliveries; EOF publishes
the final unterminated line. A producer line over 4096 UTF-16 code units fails
explicitly instead of accumulating unlimited pending data. The real child still
writes every 100 ms. Font setup is shared only within each candidate recording;
the next recording rechecks its assets. Scroll log changes the retained scroll offset; automatic wheel scrolling
and scrollbars are not implemented. Ctrl+S switches pages, Ctrl+L scrolls and
Ctrl+R resizes. Tab/Shift+Tab and Enter/Space use GTK focus and activation.

See the shared [window, installation and lifecycle reference](/reference/gui),
[layout/control reference](/reference/gui-elements) and
[hosted native evidence requirements](/reference/gui#validation-and-acceptance-receipts).
Import/element construction does not initialize a display; `open()` throws when
libraries are installed but a usable display is absent. GUI library loading still
requires the system packages. Console ELF dependencies remain unchanged.

<<< ../../samples/gui.linux.mjs{js}

## Multiline input and selectable output

The separate sample uses one native `textview` buffer for editable JSON/questions
and another in read-only mode for selectable logs, SQL results, diffs and cell
values. Enter inserts a newline; the window's Ctrl+Enter shortcut submits once
while the textview owns focus, with GTK composition suppression. Batch append
and head trimming retain unaffected caret/selection/visible text; Follow end is
explicit. Copy URL writes a synthetic Unicode URL through GDK for another app.
Copy whole log copies all 1,500 filtered model lines (151,500 UTF-16 units) in
one call while showing only 40 lines. Clipboard capacity is independently
1,048,576 UTF-16 units / 3,145,728 UTF-8 bytes, excluding the terminator.

```sh
node dist/cli.js build site/samples/gui-multiline.linux.mjs --target linux-x64 -o work/gui-multiline
./work/gui-multiline
```

This sample needs no external assets or Python child. Ctrl+B appends a batch,
Ctrl+T trims ten old lines and appends, Ctrl+F follows the end and Ctrl+I reads
the current output selection. Capacity demonstrates the 65,535 UTF-16-unit
ceiling; it replaces both buffers. Copy empty, Copy boundary and Reject clipboard
exercise empty content, the independent clipboard limit and atomic preservation.
Close writer disposes a temporary writer while the main window services GTK.
External paste requires a running window/event loop
while the other application pastes. See the [API contract](/reference/gui-elements#multiline-textview)
and [eight-row hosted acceptance protocol](/reference/gui#multiline-desktop-acceptance-692).
Hosted acceptance for this revision remains pending.

<<< ../../samples/gui-multiline.linux.mjs{js}
