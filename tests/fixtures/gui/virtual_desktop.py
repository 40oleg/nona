"""Hosted X11 interaction acceptance for the uninstrumented public sample (#699)."""
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
from types import SimpleNamespace

import pyatspi
import gi
gi.require_version("Gtk", "4.0")
from gi.repository import Gtk, Gdk, GLib, GObject
import desktop_accessibility as a11y


def main(binary, destination):
    if os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted":
        raise RuntimeError("Virtual desktop acceptance runs only on a GitHub-hosted runner")
    output = Path(destination)
    output.mkdir(parents=True, exist_ok=True)
    receipt = {"cards": [], "focus_inputs": [], "pid": None, "passed": False}
    errors = []
    with (output / "application.jsonl").open("w") as log:
        app = subprocess.Popen([str(Path(binary).resolve())], stdout=log, stderr=subprocess.STDOUT,
                               start_new_session=True)
        receipt["pid"] = app.pid
        root = a11y.desktop(pyatspi)
        def wait(call, description, seconds=8):
            return a11y.wait(call, description=description, seconds=seconds, process=app, errors=errors)
        def node(name, role):
            return wait(lambda: a11y.find(root, name, role, pid=app.pid, errors=errors), name)
        def action(name):
            assert node(name, "push button").doAction(0)
        def key(value):
            subprocess.run(["xdotool", "key", "--clearmodifiers", value], check=True, timeout=5)
        def focus(control):
            if control.getState().contains(pyatspi.STATE_FOCUSED):
                return
            # GTK 4.14 rejects AT-SPI GrabFocus. Use the same verified XTest
            # path as the other hosted X11 controls, including clipped cells.
            bounds = control.getExtents(pyatspi.WINDOW_COORDS)
            frame_bounds = frame.getExtents(pyatspi.WINDOW_COORDS)
            left = max(bounds.x, frame_bounds.x)
            top = max(bounds.y, frame_bounds.y)
            right = min(bounds.x + bounds.width, frame_bounds.x + frame_bounds.width)
            bottom = min(bounds.y + bounds.height, frame_bounds.y + frame_bounds.height)
            visible = SimpleNamespace(x=left, y=top, width=right - left, height=bottom - top)
            geometry = dict(line.split("=", 1) for line in subprocess.check_output(
                ["xdotool", "getwindowgeometry", "--shell", wid], text=True, timeout=3
            ).splitlines())
            size = SimpleNamespace(width=int(geometry["WIDTH"]), height=int(geometry["HEIGHT"]))
            point = a11y.x11_point(visible, frame_bounds, size)
            a11y.validate_input(frame, control)
            pointer = a11y.x11_click(
                wid, point, geometry, lambda args, **kwargs: subprocess.run(args, check=True, **kwargs),
                pid=app.pid, title="Nona virtual views",
            )
            receipt["focus_inputs"].append({"target": a11y.reference(control), "pointer": pointer})
            wait(lambda: control.getState().contains(pyatspi.STATE_FOCUSED), "native focus")
        def text(control):
            return control.getText(0, control.characterCount)
        try:
            frame = node("Nona virtual views", "frame")
            # GTK may publish the accessibility frame before its X11 window is mapped.
            wid = subprocess.check_output(
                ["xdotool", "search", "--onlyvisible", "--all", "--sync",
                 "--pid", str(app.pid), "--name", "^Nona virtual views$"],
                text=True, timeout=10,
            ).splitlines()[0]
            subprocess.run(["xdotool", "windowfocus", "--sync", wid], check=True, timeout=5)
            status = node("Last action", "text")
            focus(node("Open card 0", "push button"))
            for index in range(99):
                for verb in ["Open", "Stop", "Delete"]:
                    expected = f"{verb} card {index}"
                    action(expected)
                    wait(lambda: text(status) == expected, expected + " activation")
                    receipt["cards"].append(expected)
                if index < 98:
                    focus(node(f"Open card {index}", "push button"))
                    key("ctrl+alt+Down")
                    wait(lambda: node(f"Open card {index + 1}", "push button").getState().contains(pyatspi.STATE_FOCUSED),
                         "next virtual row focus")
            action("Logs")
            first = node("Log 0", "text")
            first_ref = a11y.reference(first)
            focus(first)
            key("ctrl+a")
            expected = text(first)
            wait(lambda: first.getNSelections() == 1, "native log selection")
            selection = list(first.getSelection(0))
            bounds = first.getExtents(pyatspi.DESKTOP_COORDS)
            key("ctrl+f")
            key("ctrl+b")
            wait(lambda: text(status).startswith("5000 records committed"), "paused log burst", seconds=15)
            assert a11y.reference(node("Log 0", "text")) == first_ref
            assert list(first.getSelection(0)) == selection
            assert first.getState().contains(pyatspi.STATE_FOCUSED)
            after = first.getExtents(pyatspi.DESKTOP_COORDS)
            assert (bounds.x, bounds.y, bounds.width, bounds.height) == (after.x, after.y, after.width, after.height)
            receipt["paused"] = {"selection": selection, "reference": first_ref,
                                 "bounds": [after.x, after.y, after.width, after.height], "focus": True}
            Gtk.init()
            context = GLib.MainContext.default()
            clipboard = Gdk.Display.get_default().get_clipboard()
            action("Copy selection")
            wait(lambda: text(status) == "Selection copied", "application clipboard write")

            def remote_text_offered():
                context.iteration(False)
                formats = clipboard.get_formats()
                return not clipboard.is_local() and (
                    formats.contain_gtype(GObject.TYPE_STRING)
                    or formats.contain_mime_type("text/plain;charset=utf-8")
                    or formats.contain_mime_type("text/plain")
                )

            wait(remote_text_offered, "remote text clipboard offer")
            result = []

            def read_clipboard(source, pending):
                try:
                    result.append((source.read_text_finish(pending), None))
                except GLib.Error as error:
                    result.append((None, error.message))

            clipboard.read_text_async(None, read_clipboard)
            wait(lambda: (context.iteration(False), result)[1], "external clipboard read")
            copied, error = result[0]
            assert error is None, error
            assert copied == expected and not clipboard.is_local()
            receipt["copied"] = copied
            focus(status)
            key("ctrl+f")
            tail = node("Log 5000", "text")
            tail_bounds = tail.getExtents(pyatspi.DESKTOP_COORDS)
            frame_bounds = frame.getExtents(pyatspi.DESKTOP_COORDS)
            assert frame_bounds.y <= tail_bounds.y < frame_bounds.y + frame_bounds.height
            assert status.getState().contains(pyatspi.STATE_FOCUSED)
            receipt["follow"] = {"tail": text(tail), "focus": "Last action"}
            action("SQL table")
            null = node("Name, row 0", "text")
            assert text(null) == "NULL"
            cell = node("SQL value, row 0", "text")
            cell_ref, cell_value = a11y.reference(cell), text(cell)
            assert len(cell_value) > 1000 and "🐈" in cell_value and "\n" in cell_value
            focus(cell)
            key("ctrl+a")
            key("ctrl+r")
            wait(lambda: a11y.reference(node("SQL value, row 0", "text")) == cell_ref, "retained refreshed SQL cell")
            assert text(cell) == cell_value and cell.getNSelections() == 1
            assert cell.getState().contains(pyatspi.STATE_FOCUSED)
            key("ctrl+alt+Left")
            wait(lambda: node("Name, row 0", "text").getState().contains(pyatspi.STATE_FOCUSED), "refreshed cell navigation")
            receipt["sql"] = {"NULL": text(null), "length": len(cell_value), "reference": cell_ref, "refresh": True}
            action("Quit")
            assert app.wait(timeout=10) == 0
            receipt["passed"] = True
        finally:
            if app.poll() is None:
                os.killpg(app.pid, signal.SIGKILL)
                app.wait(timeout=5)
            receipt.update(errors=errors, returncode=app.returncode, reaped=app.poll() is not None)
            (output / "receipt.json").write_text(json.dumps(receipt, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main(*sys.argv[1:])
