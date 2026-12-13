# Virtual lists, logs and SQL tables

`nona:gui` exports `VirtualList`, `createVirtualLog` and `createVirtualTable`
on Linux x64 (#699). The managed component establishes bounded attachment,
stable row identity and scroll anchoring using the existing
[viewport](gui-elements.md#scroll-geometry-and-viewport-notifications) and
[selectable text](gui-elements.md#selection-and-incremental-output) contracts.
Applications supply immutable records and stable keys; GTK owns native focus,
accessible text/selection and clipboard transfer.

## Public interface

```js
import { Window, createVirtualTable } from "nona:gui";
const table = createVirtualTable({
    key: (row) => row.id,
    items: [
        { id: 1, value: null },
        { id: 2, value: "Wide 🐈 SQL value" },
    ],
    height: 240,
    rowHeight: 40,
    columns: [
        { key: "id", label: "ID", width: 100 },
        { key: "value", label: "Value", width: 900 },
    ],
});
const window = new Window({ width: 640, height: 240 });
window.setRoot(table.root).open();
table.bindNavigation(window);
table.focusItem(2, 1);
table.setItems([
    { id: 2, value: "Wide 🐈 SQL value" },
    { id: 1, value: null },
]);
```

`new VirtualList(options)` accepts:

| Option                                   | Contract                                                                                                                                                                       |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `key(item)`                              | Required; a unique string or finite number stable for that record. Duplicate keys reject the update.                                                                           |
| `items`                                  | Array of immutable records, default `[]`. The array is copied, records are retained.                                                                                           |
| `createRow(item)`                        | Required; return a fresh detached Element tree. Native controls are numbered from zero in tree order.                                                                          |
| `updateRow(element, item, previousItem)` | Required when a mounted record object changes. Update existing element properties, preserving tree and control identities. Skip unchanged native text to retain GTK selection. |
| `rowHeight`                              | Integer 16–16384 logical pixels, default 40; every row has this height.                                                                                                        |
| `height`, `width`                        | Integer viewport height 1–16384, default 240; width uses Element width rules, default `"fill"`.                                                                                |
| `contentWidth`                           | Explicit horizontal extent, integer 1–1048576, default 600.                                                                                                                    |
| `overscan`                               | Rows before/after the viewport, integer 0–8, default 1.                                                                                                                        |
| `maxRows`                                | Budget including retained focus/selection rows, integer 3–128, default 32. Exceeding it throws; choose dimensions that also fit the window's control budget.                   |

Callbacks are synchronous. They must only construct their returned detached tree
or update existing row properties, respectively. Do not reenter the view/window,
change row topology or perform external side effects. A candidate update commits
one scene. Validation, row-update or native-staging failures restore the prior
managed tree, offsets, records and ownership. Arbitrary callback side effects
cannot be rolled back. Do not manipulate the component's owned children/sizing.

Both adapters return a `VirtualList` with these public members:

| Member                         | Behavior                                                                                                                                           |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `root`                         | Scrollable Element to attach to a page/window. Its viewport, `scrollTo` and `viewportchange` APIs apply.                                           |
| `items`, `focus`, `selection`  | Fresh snapshots of the record array and logical focus/selection (or `null`). Records themselves are not cloned.                                    |
| `mountedCount`                 | Retained row count, including focus/selection pins.                                                                                                |
| `setItems(items)`              | Replace/reorder/refresh records; return the view.                                                                                                  |
| `refresh()`                    | Reconcile the current viewport synchronously; viewport notifications also do this in the I/O loop. Return the view.                                |
| `scrollToIndex(index)`         | Reveal an index at the top, clamped at the end. Empty views accept index zero. Return the view.                                                    |
| `focusItem(key, part = 0)`     | Reveal/focus a row control, including horizontal cell visibility. Requires an open attached window. Return the view.                               |
| `moveFocus(rows, parts = 0)`   | Move relative to logical focus, clamping rows/parts. Return the view.                                                                              |
| `bindNavigation(window)`       | Capture Ctrl+Alt+Up/Down for rows and Ctrl+Alt+Left/Right for controls/cells. Return an idempotent remover. Bind only the active view in a window. |
| `captureSelection()`           | Capture the focused textview's UTF-16 selection; return its logical snapshot. A nonempty selection retains the row.                                |
| `clearSelection()`             | Clear logical selection and its pin; the next reconciliation releases an unused row. GTK selection remains owned by GTK. Return the view.          |
| `copySelection(window)`        | Capture selection and write its text (or empty string) with `Window.writeClipboardText`. Return the view.                                          |
| `follow`, `setFollow(boolean)` | Explicit follow mode: enabling it reveals the last row; subsequent updates follow the end. Disabling preserves position. Return the view.          |
| `dispose()`                    | Idempotently detach/dispose rows and release data, callbacks and navigation shortcuts.                                                             |

Normal GTK keys remain available for text editing/selection and Tab traversal
of attached controls. Ctrl+Alt navigation uses native window capture and does
not also move the text caret; it reaches records never previously attached.
Accessible control labels should include record identity; the adapters supply
these labels. Cells have native textbox semantics, not a GTK TreeView/Grid role.

## Identity, selection and lifetime

Rows are cached by key. Viewport slots are recycled by disposing unused rows and
creating newly visible identities, never by overwriting another item's widget.
At most one focused row and one selected row stay attached outside the viewport.
Reordering/refreshing retains these widgets and their attachment generations.
Native blur of a visible control clears logical focus; a selected row remains
independently. GTK hides fully clipped controls and can drop their native focus;
their logical focus identity remains available to `moveFocus`/`focusItem`, which
reveal and focus the requested control. This does not steal focus back from
another application control during refresh.
If a focused record disappears, `focus` becomes `null`. Focus moves to the
scrollable viewport only if a row control still owns actual focus. Removing a
retained logical identity after clipping blur leaves focus on any external
control unchanged. Removing a selected record clears its selection.

While paused, the first visible row's key plus intra-row pixel offset anchors
the viewport through reorder/refresh. If that key disappears, the old pixel
position clamps to the new extent. Appending retains horizontal scroll too.
Call `setFollow(false)` before browsing old records; wheel movement does not
implicitly toggle follow mode.

Unchanged native text preserves actual selection through unrelated updates and
appends, including backward selection. Snapshots carry `key`, `part`, `start`,
`end`, `anchor`, `caret` and `text`. If the selected value itself changes,
logical UTF-16 endpoints clamp to the new value without splitting a surrogate
pair and copy uses that range. Replacing the native text buffer resets visual
GTK selection; there is no native selection setter here. The logical range
survives until explicitly cleared, its record disappears or a new native
selection is captured. Use `clearSelection()` to discard a retained logical range.

Dispose the view when replacing a page. `Window.dispose()` also releases every
owned virtual component's data, maps, row callbacks and shortcuts. `Window.close()`
releases native views and retains the managed page for reopen, following the
existing Window contract. Evicted rows are disposed immediately so they do not
accumulate in the window's ownership set.

## Log and SQL adapters and limits

`createVirtualLog(options)` adds `append(records)` for a batch. Defaults are
`key: record => record.id`, `text: record => record.text` and `follow: true`;
other list options apply. Rows are read-only, unwrapped textviews. Text must be
well-formed Unicode without NUL, within 65,535 UTF-16 units per cell. Append a
batch with one scene commit. Data/index storage remains O(record count) and
`append` rebuilds the key index; batch or page very large feeds.

`createVirtualTable(options)` requires `key` and 1–16 `columns`, each with a
unique string `key`, string `label` and integer `width` from 40 to 16384 pixels.
Widths stay fixed across refreshes and never sample or truncate values. The
horizontal extent is their sum. Cells are read-only unwrapped textviews; long
or multiline values retain their full text and native inner scrolling/selection.
The outer viewport scrolls between columns; focus/cell navigation reveals the
target column. `null` displays **`NULL`**, `undefined` an empty string and other
values use `String(value)`. Format database-specific types before passing records.

For viewport height `H`, row height `h` and overscan `o`, the row bound is
`ceil(H / h) + 1 + 2*o + 2`, including up to two pins, also limited by `maxRows`.
Controls per row multiply that bound. The whole window still permits 128 native
controls, 4096 elements, depth 64, 16384 scene records and an 8 MiB scene packet.
Reserve capacity for surrounding UI. Vertical content must fit 1048576 pixels:
at height 40, page after 26214 records. This bounds attached scenes, not source
data or a single cell's text storage.

## Runnable example and validation

```sh
npm run build
node dist/cli.js build site/samples/gui-virtual.linux.mjs --target linux-x64 -o work/gui-virtual
./work/gui-virtual
```

The [sample](../site/samples/gui-virtual.linux.mjs) needs no assets. Switch between
99 cards (Open/Stop/Delete each), burst logs and a wide SQL table. Pause/follow
and Copy selection affect the active view. Ctrl+B appends 5000 records, Ctrl+F
toggles follow mode, Ctrl+R
reverses/refreshed SQL records with stable keys, and Ctrl+Alt+arrows navigate.

[Focused tests](../tests/gui-virtual.test.ts) cover all 297 card actions, bounded
ownership, keyed focus through reorder/update/removal, one-commit bursts, paused
anchors, backward selection/copy, NULL/long Unicode cells, horizontal reveal,
navigation, transaction failure and disposal. Compiled native CPU probes run
with GC stress off/on and GTK calls replaced. On the Windows development host,
the managed 5000-record fixture (400×160 viewport, 40-pixel rows, overscan 1,
eight mounted rows including pins) committed in approximately 1.2 ms. This is
managed logic with a stubbed native bridge, not desktop latency.

The `virtual-views` job in [GUI desktop acceptance](../.github/workflows/gui-desktop.yml)
defines the five-second configuration: GitHub-hosted Ubuntu 24.04 x64, Node
26.9.0 compiler, GTK 4.14, X11/Xvfb 1280×800×24, scale 1, Cairo renderer, GC
stress off, 800×430 window, 320-pixel log viewport, 40-pixel rows, overscan 1,
5000 synthetic records plus one initial record. Construction precedes timing;
the timer starts immediately before `append` and stops when the event loop
observes the last row inside the viewport with a real GTK control allocation.
The sample fails above 5000 ms and checks old-page/window data release. This
measures layout/allocation visibility, not compositor presentation time.

The job's [AT-SPI/X11 driver](../tests/fixtures/gui/virtual_desktop.py) exercises
each card action, physical row/cell shortcuts, paused selection/focus/bounds,
external clipboard reading, tail visibility and SQL navigation after refresh.
`gui-virtual-views` artifacts retain source/image hashes, environment versions,
append/visible-tail timings in `latency.jsonl`, interaction receipts and process
cleanup. Hosted timings and interaction results for this revision are **pending**;
no hosted run was started from this checkout. Existing X11/Wayland text and
viewport acceptance remain complementary; there is no new Wayland virtualization
acceptance claim.
