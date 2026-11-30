# Private X11 fixture failures at faa2ae93 (#664)

Originals remain unchanged under `work/x11-openbox-faa2`. In
[run 46370560582](https://github.com/40oleg/nona/actions/runs/46370560582),
ordinary scale-1 job `141693995213`, artifact `15355698911`, reached Openbox and
completed 177 native accessibility queries in 402 ms. PID 4818's client was
6291460; the raw pointer path was `[543,4194678,6291460]`. A physical click at
root `[957,711]` produced no Run service pointerdown, activation or action in 8 s.

[xdotool's implementation](https://github.com/jordansissel/xdotool/blob/v3.20160805.1/xdo.c#L173-L213)
passes parent-relative `attr.x/y` as client-local coordinates to
`XTranslateCoordinates` when reparented. Its reported `[581,502]` therefore adds
the frame offset twice. The Openbox 3.6.1
[source archive](https://archive.ubuntu.com/ubuntu/pool/universe/o/openbox/openbox_3.6.1.orig.tar.gz)
confirms client placement at `size.left/top` (`openbox/frame.c`), centered Smart
placement (`openbox/place_overlap.c`, `data/rc.xml`), and Clearlooks borders of
1 px with a 3 px handle (`themes/Clearlooks/openbox-3/themerc`). For this otherwise
empty 1920×1600 desktop and 760×650 client, the source reconstruction is:

- Bottom frame extent: `1+3+1 = 5`; left/right: `1`.
- Top extent `t` satisfies `502 = floor((1600-650-t-5)/2)+2*t`, giving `t=20`.
- Frame origin `[579,462]`; actual client origin `[580,482]`.
- Failed root pointer `[957,711]` was client-local `[377,229]`.

The original 760×650 `initial.png` visibly agrees with native Run border
`[284,186,150,36]`: `[377,229]` is below it, in the log area. The requested
client point `[376,209]` is inside the button; its corrected root point is
`[956,691]`. Image SHA-256:
`568858be80d6ee37623de3f923f367d9e7d04bbd4444723d425b8b022e21e96c`.
These coordinates are a source reconstruction of the original, not a new native
measurement. The fix measures each actual client with
`root.translate_coords(client, 0, 0)` and records native geometry plus
`QueryPointer(client).win_x/win_y` before the real XTest click. It hardcodes no
frame dimensions. The ensuing application event remains required.

Separately, job `141693994957`, artifact `15356491592`, failed initial display
readiness before Openbox/application startup. Its genuine 26028-byte
`xdpyinfo` result arrived after the eight-second budget; no
`desktop.service.json` exists. Source inspection of
[libX11 1.8.7](https://www.x.org/archive/individual/lib/libX11-1.8.7.tar.xz)
(`src/OpenDis.c`, `src/xcb_disp.c`) finds one XCB connection attempt, while
[libxcb 1.15](https://github.com/gitlab-freedesktop-mirrors/libxcb/blob/libxcb-1.15/src/xcb_util.c#L206-L285)
can fall from absent local sockets to TCP. This does not prove which connection
stage delayed that original probe. The fixture now waits for this owned Xvfb's
standard `-displayfd` notification, then requires genuine `xdpyinfo` success
within the same deadline. Process ownership and cleanup remain in force.

Focused regressions cover translated decorated geometry, delayed server
notification, failed/late protocol checks and server exit. The hosted XTest job
adds decorated moving/stationary delivery at both scales and retains every
existing bare-window/multi-screen/lifecycle case. Native/full hosted acceptance
is pending; neither failure is a new successful desktop or service receipt.
