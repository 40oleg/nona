"""Physical X11 input and AT-SPI checks on a caller-owned isolated desktop.

Use xvfb-run + dbus-run-session; never point this at a person's desktop.
The caller selects GDK_SCALE=1 or 2 and the compiler's GC mode independently.
"""
import os
from pathlib import Path
import signal
import subprocess
import sys
import time
from types import SimpleNamespace

import pyatspi
from desktop_accessibility import desktop, find, x11_point, x11_click, validate_input

assert os.environ.get("NONA_GUI_COMPOSITE_DESKTOP") == "1"
desktop_root = desktop(pyatspi)
binary = str(Path(sys.argv[1]).resolve())
output = Path(binary + ".stdout")
with output.open("w", encoding="utf-8") as log:
    app = subprocess.Popen([binary], stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
    try:
        def text():
            return output.read_text(encoding="utf-8")

        def wait(check, description, seconds=8):
            end = time.monotonic() + seconds
            while time.monotonic() < end:
                value = check()
                if value:
                    return value
                assert app.poll() is None, text()
                time.sleep(0.05)
            raise AssertionError(description + "\n" + text())

        wait(lambda: "ready\n" in text(), "startup", 60)
        wid = wait(lambda: subprocess.run(["xdotool", "search", "--onlyvisible", "--pid", str(app.pid), "--name", "Nona composite probe"], capture_output=True, text=True).stdout.strip(), "window")
        wid = wid.splitlines()[-1]
        subprocess.run(["xdotool", "windowfocus", "--sync", wid], check=True, timeout=3)

        def accessible(name):
            return wait(lambda: find(desktop_root, name, pid=app.pid), "accessible " + name)

        def click(name):
            node = accessible(name)
            assert node.getState().contains(pyatspi.STATE_SHOWING), name
            frame_node = accessible("Nona composite probe")
            bounds = node.queryComponent().getExtents(pyatspi.WINDOW_COORDS)
            frame = frame_node.queryComponent().getExtents(pyatspi.WINDOW_COORDS)
            geometry = dict(line.split("=", 1) for line in subprocess.check_output(
                ["xdotool", "getwindowgeometry", "--shell", wid], timeout=3).decode().splitlines())
            point = x11_point(bounds, frame, SimpleNamespace(width=int(geometry["WIDTH"]), height=int(geometry["HEIGHT"])))
            validate_input(frame_node, node)
            x11_click(wid, point, geometry, lambda args, **kwargs: subprocess.run(args, check=True, **kwargs),
                      pid=app.pid, title="Nona composite probe")

        def key(value):
            subprocess.run(["xdotool", "key", "--clearmodifiers", value], check=True, timeout=3)

        def activated(count):
            wait(lambda: f"activated {count}\n" in text(), "activation")
            # Include GTK's delayed clicked emission and catch duplicate default
            # activation after Return/KP_Enter's consumed capture handler.
            time.sleep(0.35)
            assert text().count("activated ") == count, text()
            assert "ancestor pointer" not in text(), text()

        click("Launch application"); activated(1)
        key("Return"); activated(2)
        assert accessible("Open application").getRoleName() == "push button"
        key("KP_Enter"); activated(3)
        key("space"); activated(4)
        assert "rollback Opened Open application\n" in text(), text()
        assert not accessible("Unavailable").getState().contains(pyatspi.STATE_ENABLED)
        click("Unavailable")
        time.sleep(0.35)
        assert "disabled activation" not in text(), text()
        assert text().count("activated ") == 4, text()
        assert "ancestor pointer" not in text(), text()
        before = text().count("focus ")
        click("Name")
        wait(lambda: text().count("focus ") > before and text().splitlines()[-1] == "focus edit",
             "pointer focus on entry before Tab traversal")
        for value, expected in [("Tab", "button"), ("shift+Tab", "edit"), ("Tab", "button"), ("Tab", "toggle"), ("shift+Tab", "button")]:
            before = text().count("focus ")
            key(value)
            wait(lambda: text().count("focus ") > before, "focus " + expected)
            assert [line for line in text().splitlines() if line.startswith("focus ")][-1] == "focus " + expected, text()
        assert "focus disabled" not in text(), text()
        click("Finish")
        assert app.wait(timeout=8) == 0, text()
        assert "finished 4\n" in text(), text()
        print("composite desktop ok, scale=" + os.environ.get("GDK_SCALE", "1"))
    finally:
        # Own exactly this process group, including failed/timeout runs.
        if app.poll() is None:
            os.killpg(app.pid, signal.SIGKILL)
        app.wait(timeout=3)
