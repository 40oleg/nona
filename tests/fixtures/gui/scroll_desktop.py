"""Hosted scrolling acceptance. Uses XTest or the private Weston seat, never JS injection."""
import hashlib
import json
import os
from pathlib import Path
from types import SimpleNamespace

from desktop import owned, run, weston
from desktop_accessibility import desktop, find, wait, budget, x11_point


def drive(args):
    import pyatspi
    destination = Path(args.output).resolve()
    compiler = json.loads(Path(args.binary).with_name("compiler.json").read_text())
    binary_sha256 = hashlib.sha256(Path(args.binary).read_bytes()).hexdigest()
    assert compiler["target"] == "linux-x64" and compiler["images"]["scroll"]["sha256"] == binary_sha256
    event_path = destination / "scroll-events.jsonl"
    inputs = []
    root = desktop(pyatspi)
    with event_path.open("w") as output, (destination / "scroll.stderr.txt").open("w") as errors:
        with owned([Path(args.binary).resolve()], stdout=output, stderr=errors) as app:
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
                    inputs.append({"move": [x, y], "reply": weston("move %f %f" % (x, y))})
                else:
                    geometry = dict(line.split("=", 1) for line in run(["xdotool", "getwindowgeometry", "--shell", xid], capture_output=True, text=True).stdout.splitlines())
                    bounds = frame.queryComponent().getExtents(pyatspi.WINDOW_COORDS)
                    point = x11_point(SimpleNamespace(x=bounds.x+x, y=bounds.y+y, width=0.01, height=0.01), bounds,
                                      SimpleNamespace(width=int(geometry["WIDTH"]), height=int(geometry["HEIGHT"])))
                    run(["xdotool", "mousemove", "--window", xid, *point])
                    inputs.append({"move": [x, y], "device": point})

            def button(down):
                if args.backend == "wayland": weston("button 272 " + str(int(down)))
                else: run(["xdotool", "mousedown" if down else "mouseup", "1"])
                inputs.append({"button": int(down)})

            def key(name, code):
                if args.backend == "wayland":
                    weston("key %d 1" % code); weston("key %d 0" % code)
                else: run(["xdotool", "key", name])
                inputs.append({"key": name})

            def move_to_button(name):
                def button_bounds():
                    node = find(root, name, "push button", pid=app.pid)
                    if not node: return None
                    b = node.queryComponent().getExtents(pyatspi.WINDOW_COORDS)
                    if b.width <= 0 or b.height <= 0: return None
                    if name == "Append native text":
                        scroller, canvas = ready["nativeActions"], ready["canvas"]
                        top = canvas["y"] + scroller["y"]
                        if not top <= b.y + b.height / 2 < top + scroller["height"]:
                            return None
                    return b
                b = observe(button_bounds, name + " visible bounds")
                move(b.x + b.width / 2, b.y + b.height / 2)

            def action(name):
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
                observe(lambda: any(e["type"] == "reset" for e in events()[previous:]), "reset acknowledgement")

            with budget(60):
                move_to_button("Append native text")
                if args.backend == "wayland": weston("axis 0 12 0")
                else: run(["xdotool", "click", "5"])
                inputs.append({"wheel": "vertical over native button"})
                observe(lambda: current("nativeActions")["scrollY"] > 0, "wheel over native button")
                reset()
                action("Append native text")
                observe(lambda: any(e["type"] == "native-appended" for e in events()), "native append acknowledgement")
                canvas_point("table", 40, 40)
                if args.backend == "wayland": weston("axis 0 12 0")
                else: run(["xdotool", "click", "5"])
                inputs.append({"wheel": "vertical"})
                observe(lambda: current("table")["scrollY"] > 0, "vertical wheel after native append")
                # Weston 13 sends axis_discrete. GTK 4.14 maps a negative
                # horizontal detent to GDK_SCROLL_RIGHT for this protocol.
                if args.backend == "wayland": weston("axis 1 -12 0")
                else: run(["xdotool", "click", "7"])
                inputs.append({"wheel": "horizontal"})
                observe(lambda: current("table")["scrollX"] > 0, "horizontal wheel")
                if args.backend == "wayland":
                    before = current("table")["scrollY"]
                    weston("axis 0 2.5 1")
                    inputs.append({"finger_axis": 2.5})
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
                    inputs.append({"drag": axis})
                    reset()
                canvas_point("table", 40, 40); button(True); button(False)
                key("End", 107)
                observe(lambda: current("table")["scrollY"] == current("table")["maxScrollY"], "focused End")
                key("Home", 102)
                observe(lambda: current("table")["scrollY"] == 0, "focused Home")
                for expected_lines in [40, 48]:
                    action("Append to end")
                    appended = observe(lambda: next((e for e in events() if e["type"] == "appended" and e["lines"] == expected_lines), None), "append-to-end")
                    v = appended["viewport"]
                    assert v["scrollY"] == v["maxScrollY"] and v["scrollY"] > 0, appended
                action("Shrink log")
                shrunk = observe(lambda: next((e for e in events() if e["type"] == "shrunk"), None), "shrink clamp")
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
