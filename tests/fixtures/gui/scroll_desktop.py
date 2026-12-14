"""Hosted scrolling acceptance. Uses XTest or the private Weston seat, never JS injection."""
import hashlib
import json
import os
import time
from pathlib import Path
from types import SimpleNamespace

from desktop import owned, run, weston
from desktop_accessibility import desktop, find, wait, budget, x11_point


def visible_native_button(bounds, measurement):
    # The native GtkButton can be wider than its scene allocation. Use its
    # independently measured, visible GTK border rather than the centre of
    # the full AT-SPI extent, which can lie outside the clipped button.
    border, clip = measurement["border"], measurement["viewport"]
    left, top = max(bounds.x, border["x"], clip["x"]), max(bounds.y, border["y"], clip["y"])
    right = min(bounds.x+bounds.width, border["x"]+border["width"], clip["x"]+clip["width"])
    bottom = min(bounds.y+bounds.height, border["y"]+border["height"], clip["y"]+clip["height"])
    assert left < right and top < bottom, "native button has no visible border"
    return [(left+right)/2, (top+bottom)/2]


def drive(args):
    import pyatspi
    destination = Path(args.output).resolve()
    compiler = json.loads(Path(args.binary).with_name("compiler.json").read_text())
    binary_sha256 = hashlib.sha256(Path(args.binary).read_bytes()).hexdigest()
    image = compiler["images"]["scroll"]
    assert compiler["target"] == "linux-x64" and image["sha256"] == binary_sha256
    assert image["build"] == "production" and image["allocation_fault"] is None
    assert type(compiler["gcStress"]) is bool
    forced = compiler["gcStress"]
    sequence_seconds = 135 if forced else 60
    watchdog_ms = 160000 if forced else 80000
    event_path = destination / "scroll-events.jsonl"
    input_path = destination / "scroll-input-events.jsonl"
    input_path.write_text("")
    inputs = []
    root = desktop(pyatspi)

    def record(entry):
        inputs.append(entry)
        with input_path.open("a") as stream:
            stream.write(json.dumps(dict(entry, monotonic_ms=round(time.monotonic()*1000))) + "\n")

    with event_path.open("w") as output, (destination / "scroll.stderr.txt").open("w") as errors:
        environment = dict(os.environ, NONA_GUI_SCROLL_WATCHDOG_MS=str(watchdog_ms))
        with owned([Path(args.binary).resolve()], stdout=output, stderr=errors, env=environment) as app:
            (destination / "application.pid").write_text(str(app.pid))

            def events():
                records = []
                for line in event_path.read_text().splitlines():
                    try:
                        event = json.loads(line)
                        assert event["pid"] == app.pid, "foreign scroll receipt"
                        records.append(event)
                    except json.JSONDecodeError:
                        pass  # a partial last stdout write
                return records

            def observe(check, description, seconds=8):
                return wait(check, description=description, seconds=seconds, process=app)

            ready = observe(lambda: next((e for e in events() if e["type"] == "ready"), None), "mapped scroll sample", 60)
            assert args.backend in ready["surface"]["backend"].lower(), ready
            assert ready["surface"]["scaleFactor"] == args.scale, ready
            assert ready["watchdogMs"] == watchdog_ms, ready
            frame = observe(lambda: find(root, "Nona desktop acceptance", "frame", pid=app.pid), "owned scroll frame")
            xid = None
            if args.backend == "x11":
                xid = run(["xdotool", "search", "--all", "--pid", str(app.pid), "--name", "^Nona desktop acceptance$"], capture_output=True, text=True).stdout.splitlines()[-1]
                run(["xdotool", "windowfocus", "--sync", xid])
            else:
                weston("focus")

            def move(x, y):
                # Points are GtkWindow logical coordinates. For canvas points
                # callers add the independently queried canvas allocation.
                if args.backend == "wayland":
                    record({"move": [x, y], "reply": weston("move %f %f" % (x, y))})
                else:
                    geometry = dict(line.split("=", 1) for line in run(["xdotool", "getwindowgeometry", "--shell", xid], capture_output=True, text=True).stdout.splitlines())
                    bounds = frame.queryComponent().getExtents(pyatspi.WINDOW_COORDS)
                    point = x11_point(SimpleNamespace(x=bounds.x+x, y=bounds.y+y, width=0.01, height=0.01), bounds,
                                      SimpleNamespace(width=int(geometry["WIDTH"]), height=int(geometry["HEIGHT"])))
                    run(["xdotool", "mousemove", "--window", xid, *point])
                    record({"move": [x, y], "device": point})

            def button(down):
                if args.backend == "wayland": weston("button 272 " + str(int(down)))
                else: run(["xdotool", "mousedown" if down else "mouseup", "1"])
                record({"button": int(down)})

            def key(name, code):
                if args.backend == "wayland":
                    weston("key %d 1" % code); weston("key %d 0" % code)
                else: run(["xdotool", "key", name])
                record({"key": name})

            def move_to_button(name):
                def button_bounds():
                    node = find(root, name, "push button", pid=app.pid)
                    if not node: return None
                    b = node.queryComponent().getExtents(pyatspi.WINDOW_COORDS)
                    if b.width <= 0 or b.height <= 0: return None
                    if name == "Append native text" and args.backend == "x11":
                        scroller, canvas = ready["nativeActions"], ready["canvas"]
                        top = canvas["y"] + scroller["y"]
                        if not top <= b.y + b.height / 2 < top + scroller["height"]:
                            return None
                    return b
                b = observe(button_bounds, name + " visible bounds")
                if name == "Append native text" and args.backend == "wayland":
                    point = visible_native_button(b, ready["appendControl"])
                    record({"target": name, "atspi": [b.x, b.y, b.width, b.height],
                            "gtk": ready["appendControl"], "hit": point})
                    move(*point)
                else:
                    move(b.x + b.width / 2, b.y + b.height / 2)

            def action(name):
                record({"action": name})
                move_to_button(name)
                button(True); button(False)

            def canvas_point(name, x, y):
                b, c = ready[name], ready["canvas"]
                move(c["x"] + b["x"] + x, c["y"] + b["y"] + y)

            def current(name):
                for e in reversed(events()):
                    if e["type"] == "viewport" and e["name"] == name: return e["viewport"]
                    if e["type"] == "reset": return e[name]
                    if name == "log" and e["type"] in ["appended", "shrunk"]: return e["viewport"]
                return ready[name+"Viewport"]

            def reset():
                previous = len(events()); action("Reset scroll")
                delivery = observe(lambda: next((i for i, e in enumerate(events()[previous:], previous)
                                                 if e["type"] == "reset-start"), None),
                                   "reset handler delivery")
                reset_event = observe(lambda: next((e for e in events()[delivery+1:] if e["type"] == "reset"), None),
                                      "reset acknowledgement", 20 if forced else 8)
                for name in ("nativeActions", "table", "log"):
                    assert reset_event[name]["scrollX"] == reset_event[name]["scrollY"] == 0, reset_event

            with budget(sequence_seconds):
                move_to_button("Append native text")
                if args.backend == "wayland": weston("axis 0 12 0")
                else: run(["xdotool", "click", "5"])
                record({"wheel": "vertical over native button"})
                observe(lambda: current("nativeActions")["scrollY"] > 0, "wheel over native button")
                reset()
                action("Append native text")
                observe(lambda: any(e["type"] == "native-appended" for e in events()), "native append acknowledgement")
                canvas_point("table", 40, 40)
                if args.backend == "wayland":
                    record({"pointer": weston("pointer-state")})
                    weston("axis 0 12 0")
                else: run(["xdotool", "click", "5"])
                record({"wheel": "vertical"})
                observe(lambda: current("table")["scrollY"] > 0, "vertical wheel after native append",
                        16 if forced else 8)
                # Weston 13 sends axis_discrete. GTK 4.14 maps a negative
                # horizontal detent to GDK_SCROLL_RIGHT for this protocol.
                if args.backend == "wayland": weston("axis 1 -12 0")
                else: run(["xdotool", "click", "7"])
                record({"wheel": "horizontal"})
                observe(lambda: current("table")["scrollX"] > 0, "horizontal wheel")
                if args.backend == "wayland":
                    before = current("table")["scrollY"]
                    weston("axis 0 2.5 1")
                    record({"finger_axis": 2.5})
                    observe(lambda: current("table")["scrollY"] > before, "smooth finger axis")
                    weston("axis 0 0 1")  # finger scroll-stop
                reset()
                for axis in ["vertical", "horizontal"]:
                    b = ready["table"]
                    start = (b["width"]-5, 5) if axis == "vertical" else (5, b["height"]-5)
                    end = (start[0], b["height"]-15) if axis == "vertical" else (b["width"]-15, start[1])
                    field, maximum = ("scrollY", "maxScrollY") if axis == "vertical" else ("scrollX", "maxScrollX")
                    canvas_point("table", *start); button(True)
                    # Cross GTK's drag threshold while retaining the same seat
                    # button sequence; release outside the original thumb.
                    canvas_point("table", start[0] + (end[0]-start[0])/4,
                                 start[1] + (end[1]-start[1])/4)
                    observe(lambda: 0 < current("table")[field] < current("table")[maximum],
                            axis + " scrollbar midpoint")
                    canvas_point("table", *end); button(False)
                    observe(lambda: current("table")[field] == current("table")[maximum],
                            axis + " scrollbar release endpoint")
                    record({"drag": axis})
                    reset()
                canvas_point("table", 40, 40); button(True); button(False)
                key("End", 107)
                observe(lambda: current("table")["scrollY"] == current("table")["maxScrollY"], "focused End")
                key("Home", 102)
                observe(lambda: current("table")["scrollY"] == 0, "focused Home")
                for expected_lines in [40, 48]:
                    previous = len(events())
                    action("Append to end")
                    delivered = observe(lambda: next((i for i, e in enumerate(events()[previous:], previous)
                                                      if e["type"] == "append-start" and e["lines"] == expected_lines), None),
                                        "append-to-end handler delivery")
                    appended = observe(lambda: next((e for e in events()[delivered+1:]
                                                     if e["type"] == "appended" and e["lines"] == expected_lines), None),
                                       "append-to-end completion", 20 if forced else 8)
                    v = appended["viewport"]
                    assert v["scrollY"] == v["maxScrollY"] and v["scrollY"] > 0, appended
                previous = len(events())
                action("Shrink log")
                observe(lambda: any(e["type"] == "shrink-start" for e in events()[previous:]), "shrink handler delivery")
                shrunk = observe(lambda: next((e for e in events()[previous:] if e["type"] == "shrunk"), None),
                                 "shrink clamp", 20 if forced else 8)
                assert shrunk["viewport"]["scrollY"] == shrunk["viewport"]["maxScrollY"] == 0, shrunk
                picture = destination / "scroll.png"
                if args.backend == "x11": run(["import", "-window", xid, picture])
                else:
                    before = set(destination.glob("wayland-screenshot-*.png"))
                    run(["weston-screenshooter"], cwd=destination, env=dict(os.environ, XDG_PICTURES_DIR=str(destination)))
                    captures = set(destination.glob("wayland-screenshot-*.png")) - before
                    assert len(captures) == 1
                    captures.pop().rename(picture)
                assert picture.read_bytes()[:8] == b"\x89PNG\r\n\x1a\n"
                assert int(run(["identify", "-format", "%k", picture], capture_output=True, text=True).stdout) > 8
                action("Quit scroll"); assert app.wait(timeout=8) == 0
            (destination / "scroll-input.json").write_text(json.dumps(inputs, indent=2))
            (destination / "SCROLL-PASS.json").write_text(json.dumps({
                "backend": args.backend, "scale": args.scale, "pid": app.pid,
                "binary_sha256": binary_sha256, "compiler": compiler,
                "screenshot_sha256": hashlib.sha256(picture.read_bytes()).hexdigest(),
                "inputs": inputs, "ready": ready,
            }, indent=2))
