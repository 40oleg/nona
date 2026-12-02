# Ordinary live-scale failure (#664)

[Run 46363136211, job 141662740826](https://github.com/40oleg/nona/actions/runs/46363136211/job/141662740826)
at `8b5d630d90f3ada747333f6d5214eebac6989a75` failed only when waiting for live
scale 2. [Artifact 15353469379](https://api.github.com/repos/40oleg/nona/actions/artifacts/15353469379)
is 12,911,699 bytes, SHA-256
`9075f8599a3cf2a9337b82a378b83057ddd53f5f8906232934269b6e6561c7bc`.
The verified extraction remains in `work/wayland-live-scale-8b5d`.
[`live-scale-8b5d.json`](live-scale-8b5d.json) preserves all 109 raw surface
observations, scale events, command receipt and original-file hashes. Its
embedded environment source `ee5788b4` differs from the job head; it is retained
as recorded, not used as the head identity.

The real 217-query snapshot took 426 ms. Seat input, Unicode replacement,
scrolling, resize, both pages, Select/Cancel and background progress succeeded.
Weston acknowledged scale 2 at driver monotonic `88961417` µs; all samples kept
surface `0:30398520`, session 1, scale 1, with presented frames reaching 337.
Only the initial scale-1 event exists. This is an actual missing scale transition.

The pinned public sources explain the boundary failure:

- [Weston 13 compositor](https://github.com/wayland-mirror/weston/blob/13.0/libweston/compositor.c):
  output removal sends leave and orphans the head's old protocol resources.
  Enabling the replacement advertises a new global; the old fixture immediately
  updates the existing view before GTK can bind it. Output-mask changes send
  enter only to already-bound resources; `bind_output` sends scale/geometry/done
  without replaying surface enter. Subsequent repaints keep that mask, so the
  newly bound scale-2 output does not become this GTK surface's entered output.
- [Weston 13 frontend](https://github.com/wayland-mirror/weston/blob/13.0/compositor/main.c):
  “not bothering” is `simple_heads_changed` noticing changed monitor metadata on
  an enabled head; it does not repair client output membership.
- [GTK 4.14 surface](https://github.com/GNOME/gtk/blob/4.14.0/gdk/wayland/gdksurface-wayland.c)
  computes integer scale from entered outputs, returning unchanged when none
  exist. Its enter/leave listeners and
  [output-scale handling](https://github.com/GNOME/gtk/blob/4.14.0/gdk/wayland/gdkdisplay-wayland.c)
  are the relevant path. Weston advertises core version 5 and GTK binds at most
  5; [`preferred_buffer_scale`](https://github.com/wayland-mirror/wayland/blob/1.22.0/protocol/wayland.xml)
  requires version 6. The original artifact has no wire trace; this delivery
  mechanism is established by source analysis, not an invented original trace.

The private fixture now uses the supported
[head creation API](https://github.com/wayland-mirror/weston/blob/13.0/include/libweston/windowed-output-api.h)
and [headless initial sizing](https://github.com/wayland-mirror/weston/blob/13.0/libweston/backend-headless/headless.c)
for two stable outputs. Moving the same view changes its real intersection and
ordinary enter/leave delivery. Nona already samples live `gdk_surface_get_scale_factor`
in `gui.inspect` and `gtk_widget_get_scale_factor` in `gui.sample`; no backend or
product API change is needed. Static rows and independent allocation negatives
keep one fresh output at their requested scale.

The log also reports `CLOCK_MONOTONIC_RAW`, distinct from the driver's monotonic
domain. Acceptance now orders completed frames and positive presentation times
within the same GDK frame clock after measuring scale 2. This removes a separate
invalid clock comparison without explaining away the original scale-1 failure.
The focused native probe retains actual protocol events, live GTK observations
and same-surface close; full Nona acceptance remains hosted and pending.
