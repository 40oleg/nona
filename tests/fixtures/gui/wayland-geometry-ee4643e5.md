# Original decorated desktop geometry evidence (#664)

The [desktop run at `ee4643e5`](https://github.com/40oleg/nona/actions/runs/46334866625)
has two distinct failures. The original extracted receipts remain unchanged in
`work/gtk-content-origin-ee4643e5`. The focused regression preserves the complete
native/control/tree/layout JSON in
[`content-origin-ee4643e5.json`](content-origin-ee4643e5.json).

| Backend, scale, GC | Public job                                                                               | REST artifact metadata                                                                | Archive bytes | SHA-256 from REST metadata                                         |
| ------------------ | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------- | ------------------------------------------------------------------ |
| Wayland, 1, off    | [141587553325](https://github.com/40oleg/nona/actions/runs/46334866625/job/141587553325) | [15341768553](https://api.github.com/repos/40oleg/nona/actions/artifacts/15341768553) | 12673567      | `49ad5c90343e1d720cd0e89508fbbd9160997a332f0d1d7d387f6d145d6a049b` |
| X11, 1, off        | [141587553392](https://github.com/40oleg/nona/actions/runs/46334866625/job/141587553392) | [15342327246](https://api.github.com/repos/40oleg/nona/actions/artifacts/15342327246) | 12641529      | `4c15b740b8347e84c783253368fd82e2a485150740762d9ac6e4a293a94cb153` |

Both metadata records identify source
`ee4643e5c3947180b1fe620c918d6a667d4096fd`. The extracted `environment.json`
instead records `30c39abaac3ff6e4b0cd6290a82e07169e7fc792`; that discrepancy is
retained, rather than treating the embedded environment field as the job head.
The recorded machine uses Ubuntu 24.04.5, GTK 4.14.5 and Weston 13.

Wayland's complete 41-node tree has a genuine application frame
`[0,0,760,650]`. Its first content branch contains the canvas/control panels at
`[0,37,760,613]`. The titlebar and Close button occupy a separate frame branch.
The initial mapped GDK surface is **788 × 679**, scale 1, with frame 1,
`complete=true` and positive presentation time `108029595`.

| Control      | Native border in GtkWindow | Independent native viewport in GtkWindow | Raw live AT-SPI WINDOW origin/size | Retained content fixture |
| ------------ | -------------------------- | ---------------------------------------- | ---------------------------------- | ------------------------ |
| Service name | `[16,223,260,36]`          | `[16,223,260,36]`                        | `[25,224,260,36]`                  | `[16,186,260,36]`        |
| Run service  | `[284,223,150,36]`         | `[284,223,150,36]`                       | `[301,228,150,36]`                 | `[284,186,150,36]`       |

The job stops at the strict entry-border comparison. Its input receipt is empty;
it supplies no subsequent Wayland pointer, keyboard, IME or chooser acceptance.
The tree establishes the decorated coordinate-space distinction, but the original
native query did **not** measure the semantic content root, render canvas or
GtkNative surface transform. The tests label additional root-query values as
hypothetical, separately from these original observations.

X11's complete 33-node tree has coincident window and content origins. Both real
borders and independent viewports match the original fixture exactly, and raw
AT-SPI origins are `[25,187]` and `[301,191]`. It progresses through the recorded
text/selection operations, then fails an `xdotool mousemove --sync ... click`
transaction with a five-second timeout. The later pointer repair remains subject
to native CI; a geometry match does not make this original job pass.

## Coordinate contract and repair

The [production sample](../../../site/samples/gui.linux.mjs) draws a Cairo recording in
the render canvas and reconciles real controls into the overlay's fixed plane.
Retained layout uses that content plane. GTK allocates its actual window child
below client decorations; the requested window size need not equal the available
canvas size. The visible sample controls fit in the observed content allocation.
These receipts do not establish a production rendering defect or justify moving
controls, removing decorations or changing the fixture.

`inspectControl` preserves its documented window-relative `border`, `viewport`
and CSS `contentOrigin`. Its additional `content` measurements come from the real
`GtkWindow.child`, verified against the committed overlay, and the overlay's
actual child, verified against the committed render canvas. Mapped ownership,
session, element epoch and real parent relationships are checked before success.
Separate GTK queries measure each actual control and its actual clipping viewport
against both the window and canvas. Canvas allocation and origin are measured
against the window and semantic child, independently of either tested control.

The desktop validator translates window-relative native rectangles by the
measured canvas origin and compares them exactly with the unchanged fixture,
after checking the ordinary layout's dimensions, canvas fill,
root allocation, measured scale, and raw live AT-SPI identity and ancestry.
The direct canvas floats are preserved and separately corroborate measured device
edges under the [later native extent contract](x11-extent-7a539ba7.md); GTK's sibling
matrix computations need not produce the translation's exact bits.
The window widget scale is queried independently of GDK's surface scale; the
surface must contain the measured window extent and native translation.
It never selects a geometrically matching unnamed ancestor or derives the root
from a control. Border bounds are not intersected with clipping bounds. Genuine
one-pixel moved/shrunk control negatives still require the correct viewport and
other control. Additional tests cover both nonzero axes, decorated/undecorated
allocations, scales 1/2, wrong roots/canvases, stale ownership, transforms and
clipped dimensions.

[GTK's bounds implementation](https://github.com/GNOME/gtk/blob/4.14.5/gtk/gtkwidget.c)
transforms the widget's CSS border rectangle. Its separate point query transforms
the CSS content origin. The
[GtkNative surface transform](https://docs.gtk.org/gtk4/method.Native.get_surface_transform.html)
is recorded as two native doubles without assuming decoration offsets or scale.
Native command 13 remains unchanged for older callers; command 15 adds the new
measurements within the existing 640-byte minimum view. The field map is in the
[bridge reference](../../../docs/gui.md#private-bridge-protocol-version-4).

Wayland screenshots remain full compositor-output captures. GDK surface size,
application frame size and output-capture size are distinct. Seat input keeps raw
AT-SPI WINDOW extents and logical target points; the Weston module retains its
existing addition of the actual xdg window geometry and view-to-global transform.
New replies record that geometry, surface dimensions and injected surface/global
points. They describe injection, not an independently observed pointer position.
There is no evidence here for subtracting the canvas origin, applying device
scale to compositor logical input, cropping screenshots or changing that mapping.
X11 retains its separate device-coordinate conversion and observed pointer readback.

**Native acceptance remains pending.** The local focused tests establish receipt
validation and emitter/managed data flow, not real GTK allocations or presentation.
The new native measurements, Weston module build, both backends, scales 1/2, all
four genuine allocation negatives, remaining physical input/IME/chooser/lifecycle
acceptance and GC service behavior still require the hosted native matrix and
production bridge in both GC modes. The original failed jobs remain failures.
