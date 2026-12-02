# Ordinary GTK content extent contract (#664)

The original X11 scale-2, ordinary-GC
[job 141608094996](https://github.com/40oleg/nona/actions/runs/46345417897/job/141608094996)
failed at literal window/content rectangle equality before physical input.
Its [public artifact](https://github.com/40oleg/nona/actions/runs/46345417897/artifacts/15347325710)
and [REST metadata](https://api.github.com/repos/40oleg/nona/actions/artifacts/15347325710)
remain evidence of a failed run. Metadata identifies source
`7a539ba775160b23517b06a8015e63aec12d3ecf`, archive size 12,627,205 bytes and
SHA-256 `ffe64e783f96324e426402151b520c3b3da546435e117787a6892f89661da2fd`.
The embedded environment instead records source
`e5cf24eb46731ce0f4b11af08e8c3736b473b909`; this discrepancy is preserved.

Unchanged inputs remain in `work/gtk-content-extent-7a539ba7`, including the
complete accessibility tree, raw native/AT-SPI observations, layout, environment
and failure. PID 4652's full tree took 177 reads in 431 ms. The small
[historical regression](content-extent-7a539ba7.json) pins the full native and
live AT-SPI control receipts plus the measured frame/surface and provenance.

| Measurement                                             | Service name      | Run service                       |
| ------------------------------------------------------- | ----------------- | --------------------------------- |
| Native border AND independent viewport in GtkWindow     | `[16,186,260,36]` | `[284,186,150,36]`                |
| Direct native border AND independent viewport in canvas | `[16,186,260,36]` | `[284,186,149.99996948242188,36]` |

Both queries measure the semantic root and canvas-in-window as `[0,0,760,650]`,
canvas-in-root/root-local as `[0,0,760,650]`, and canvas origin as `(0,0)`.
The [earlier ordinary Wayland evidence](wayland-geometry-ee4643e5.md) independently
established a decorated content offset `(0,37)`. Neither observed offset is a
constant in the validator.

[Production reconciliation](../../../src/runtime/gui-input.ts) installs a
`GtkOverlay` as the real window child, the existing `GtkDrawingArea` as its main
child and a `GtkFixed` control plane as the overlay sibling. Command 15 verifies
those committed identities, mapped ownership, actual widget/viewport and parent
relationships before returning measurements. This ordinary layout installs no
CSS/custom root or canvas transform.
[GTK 4.14.5 overlay allocation](https://github.com/GNOME/gtk/blob/4.14.5/gtk/gtkoverlaylayout.c#L408-L434)
allocates the main child at `(0,0,width,height)`;
[widget allocation](https://github.com/GNOME/gtk/blob/4.14.5/gtk/gtkwidget.c#L4029-L4069)
uses translation in the absence of a CSS transform.
The validator requires measured root-local/canvas axes at zero, identical local
sizes, identical root/canvas window bounds, and independently measured canvas
origin equal to those bounds' origin. Both axes must fill the window after its
actual decoration offset. Both controls must report the same root observations.
Together, this production layout and actual allocations establish a translation
with unit axes for this semantic root/canvas; arbitrary transformed layouts are
outside this contract.

[GTK's bounds query](https://github.com/GNOME/gtk/blob/4.14.5/gtk/gtkwidget.c#L10353-L10475)
transforms a CSS border rectangle. A window-ancestor query and a sibling-canvas
query take different matrix paths; the latter composes and inverts target
transforms before transforming bounds. The native float results need not be bit
identical. The exact oracle therefore subtracts the **measured** canvas origin
from each independently measured window border and viewport, preserves the full
size/position precision, and requires exact equality with `desktop-layout.json`.
No rounding or epsilon can hide a real displacement in that authoritative extent.

Direct canvas floats remain unchanged in `control-native.json` and are copied as
`border_canvas`/`viewport_canvas` in `control-allocations.json`. Their separate
corroboration uses this explicit raster contract: at the measured integer scale,
map each measured left, top, right (`x+width`) and bottom (`y+height`) edge to its
nearest device-pixel boundary via `floor(edge*scale + 0.5)`, with half ties toward
positive infinity. The resulting four edges must equal those from the translated
native rectangle, never a substitute expected rectangle. Both edge arrays are
retained as `*_canvas_device_edges` and `*_device_edges`. Width/height are not
rounded independently. This is pixel-boundary corroboration of two measurements,
not a claim that GTK renders every CSS edge with that rounding rule. Exact
fixture equality remains mandatory independently of this raster check.

Display-free tests reject moved/shrunk controls, shifted/clipped viewports,
different roots/allocations and wrong scales. Each authoritative coordinate and
size is tested with logical/device-pixel changes and adjacent float32 values for
both controls/viewports. Direct queries reject logical/device-pixel changes and
far-edge crossings under the stated raster contract. Original raw native/live
identity checks, input path, fixture, deadlines and four hosted allocation
negatives remain intact. This repair does not establish native acceptance:
the full X11/Wayland scale/GC matrix, physical input, IME and chooser/lifecycle
checks remain hosted and pending; the original public jobs remain failures.
