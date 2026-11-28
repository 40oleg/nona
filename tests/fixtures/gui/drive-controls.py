"""Ubuntu AT-SPI + X11 input receipt; owns/reaps its sole application process.

AT-SPI actions and Unicode edits also work on Wayland, but only the X11 path
below injects physical pointer/key events. Do not report those as Wayland input.
"""
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
from types import SimpleNamespace

import pyatspi
from desktop_accessibility import desktop, walk, find as find_accessible, focused, describe, x11_point, wait as observe

desktop_root = desktop(pyatspi)

binary, destination = sys.argv[1:]
destination = Path(destination)
destination.mkdir(parents=True, exist_ok=True)
log_path = destination / "controls.stdout.txt"
tree_path = destination / "controls.accessibility.json"
environment = dict(os.environ, NONA_GUI_FOLDER=str(destination.resolve()), GTK_A11Y="atspi", GTK_IM_MODULE="gtk-im-context-simple")
input_receipt = {"requested_backend": environment.get("GDK_BACKEND"), "requested_scale": environment.get("GDK_SCALE"), "ime_module": environment["GTK_IM_MODULE"], "steps": []}
accessibility_errors = []


def wait(check, description, seconds=8):
    input_receipt["waiting"] = description
    try:
        value = observe(check, description=description, seconds=seconds, process=app, errors=accessibility_errors)
        input_receipt["last_observed"] = description
        input_receipt["waiting"] = None
        return value
    except Exception as error:
        raise AssertionError(str(error) + "; application stdout: " + log_path.read_text()) from error


def find(name, role=None):
    return find_accessible(desktop_root, name, role, pid=app.pid, errors=accessibility_errors)


def accessible(name, role=None):
    return wait(lambda: find(name, role), "accessible " + repr(name) + " role=" + str(role) + " in pid=" + str(app.pid))


def focus(name, role, kind):
    wait(lambda: focused(desktop_root, name, role, pyatspi.STATE_FOCUSED, pid=app.pid, errors=accessibility_errors)
         and logged("focus " + kind), "observed input focus on " + name)
    input_receipt["steps"].append({"focus": name, "role": role, "atspi_focused": True, "application_focus": kind})


def action(name):
    node = accessible(name)
    assert node.queryAction().doAction(0), name


def click(name, role):
    node = accessible(name, role)
    wid = subprocess.check_output(["xdotool", "search", "--name", "^Nona controls probe$"], timeout=3).decode().splitlines()[-1]
    subprocess.run(["xdotool", "windowfocus", "--sync", wid], check=True, timeout=3)
    bounds = node.queryComponent().getExtents(pyatspi.WINDOW_COORDS)
    frame = accessible("Nona controls probe", "frame").queryComponent().getExtents(pyatspi.WINDOW_COORDS)
    geometry = dict(line.split("=", 1) for line in subprocess.check_output(
        ["xdotool", "getwindowgeometry", "--shell", wid], timeout=3).decode().splitlines())
    point = x11_point(bounds, frame, SimpleNamespace(width=int(geometry["WIDTH"]), height=int(geometry["HEIGHT"])))
    subprocess.run(["xdotool", "mousemove", "--sync", "--window", wid, *map(str, point), "click", "1"], check=True, timeout=3)
    input_receipt["steps"].append({"pointer": name, "button": 1, "window_device_point": point,
                                   "window_bounds": [bounds.x, bounds.y, bounds.width, bounds.height], "x11_geometry": geometry})


def logged(text):
    return text in log_path.read_text()


def input_lines():
    return [line for line in log_path.read_text().splitlines() if line.startswith("input ")]


def redraws():
    return log_path.read_text().count("redraw-end ")


def key(value):
    subprocess.run(["xdotool", "key", "--clearmodifiers", value], check=True, timeout=3)
    input_receipt["steps"].append({"key": value})


def terminate(signum, frame):
    # The Node runner's timeout must unwind the owned process-group cleanup.
    raise TimeoutError("input driver terminated while awaiting " + str(input_receipt.get("waiting")))


signal.signal(signal.SIGTERM, terminate)


with log_path.open("w") as output, (destination / "controls.stderr.txt").open("w") as errors:
    app = subprocess.Popen([binary], stdout=output, stderr=errors, env=environment, start_new_session=True)
    try:
        # Startup under forced GC includes module and retained-scene allocation;
        # it is separate from each observation's bounded progress deadline.
        wait(lambda: logged("ready"), "application ready", seconds=60)
        accessible("Service name", "text")
        for name, role in [("Run service", "push button"), ("Enabled", "check box"), ("Choose folder", "push button")]:
            accessible(name, role)
        window = accessible("Nona controls probe", "frame")
        snapshot = [describe(node, pyatspi.WINDOW_COORDS) for node in walk(window)]
        tree_path.write_text(json.dumps({"backend": environment.get("GDK_BACKEND"), "scale": environment.get("GDK_SCALE"), "tree": snapshot}, ensure_ascii=False, indent=2))
        assert accessible("Service name", "text").queryEditableText().setTextContents("日本語 e\u0301 🐈")
        wait(lambda: logged("input 日本語 e\u0301 🐈"), "committed AT-SPI Japanese/combining/emoji edit")
        # GTK 4.14's GtkCheckButton has no indexed AT-SPI action. Exercise its
        # native pointer activation, then verify the accessible checked state.
        click("Enabled", "check box")
        wait(lambda: logged("checked true"), description="checked true after the Enabled pointer click")
        wait(lambda: (node := find("Enabled", "check box")) is not None and node.getState().contains(pyatspi.STATE_CHECKED), "Enabled accessible checked state")
        if environment.get("GDK_BACKEND") == "x11":
            click("Run service", "push button")
            wait(lambda: logged("pointer button 1"), "Run service physical pointer delivery")
            wait(lambda: logged("activated"), "Run service physical activation")
            focus("Run service", "push button", "button")
            # Focus the entry, exercise native focus traversal and both native
            # activation keys, then a synchronously consumed application key.
            # GTK 4.14 rejects AT-SPI Component.GrabFocus. The accessible entry
            # delegates keyboard ownership to its internal GtkText. Use the real
            # pointer path, then observe BOTH native state and application focus.
            click("Service name", "text")
            wait(lambda: logged("pointer entry 1"), "Service name physical pointer delivery")
            focus("Service name", "text", "entry")
            activations = log_path.read_text().count("activated\n")
            key("Tab")
            focus("Run service", "push button", "button")
            key("Return")
            wait(lambda: log_path.read_text().count("activated\n") == activations + 1, "Return activation")
            key("space")
            wait(lambda: log_path.read_text().count("activated\n") == activations + 2, "Space activation")
            key("shift+Tab")
            focus("Service name", "text", "entry")
            key("ctrl+s")
            wait(lambda: logged("keydown 65289"), "application Tab keydown")
            wait(lambda: logged("shortcut"), "consumed Control+s application shortcut")
            # A real GtkIMContextSimple composition, distinct from the AT-SPI
            # Unicode edit above. Retained scene updates must preserve preedit.
            assert accessible("Service name", "text").queryEditableText().setTextContents("")
            wait(lambda: input_lines()[-1:] == ["input "], "empty committed entry before IM composition")
            before = len(input_lines())
            key("ctrl+shift+u")
            for digit in ["1", "f", "4", "0", "8"]:
                key(digit)
            redraw = redraws()
            wait(lambda: redraws() > redraw, "completed background redraw during U+1F408 preedit")
            assert accessible("Service name", "text").queryText().getText(0, -1) == ""
            assert len(input_lines()) == before, "preedit leaked into committed input"
            key("Return")
            wait(lambda: input_lines()[-1:] == ["input 🐈"], "U+1F408 composition commit")
            input_receipt["steps"].append({"composition": "U+1F408", "committed": "🐈", "redraw_during_preedit": True})
            before = len(input_lines())
            key("ctrl+shift+u")
            key("6")
            key("5")
            redraw = redraws()
            wait(lambda: redraws() > redraw, "completed background redraw during cancelled U+0065 preedit")
            key("Escape")
            # If Escape were ignored, 'x' would encounter the still-active hex
            # preedit instead of performing this ordinary committed insertion.
            key("x")
            wait(lambda: input_lines()[-1:] == ["input 🐈x"], "ordinary insertion after composition cancellation")
            assert accessible("Service name", "text").queryText().getText(0, -1) == "🐈x"
            assert len(input_lines()) == before + 1, "cancelled preedit affected later editing"
            input_receipt["steps"].append({"composition": "U+0065", "cancelled": True, "followup_text": "🐈x"})
        for index in [1, 2, 3, 4]:
            action("Choose folder")
            wait(lambda: logged("choosing " + str(index)), "chooser request " + str(index))
            if index < 3:
                accessible("Nona folder selection")
                wait(lambda: logged("modal-progress " + str(index) + " true true true"), "modal timer/Promise/stdout progress " + str(index))
                action("Select" if index == 1 else "Cancel")
            wait(lambda: logged("folder " + str(index) + " " + (str(destination.resolve()) if index == 1 else "null")), "chooser result " + str(index))
            wait(lambda: logged("after-folder " + str(index) + " true true true"), "progress after chooser " + str(index))
        assert app.wait(timeout=4) == 0
        assert logged("progress true true true") and logged("normal exit")
        assert logged("parent-disposed") and logged("disposed-events 0")
    finally:
        # Include the fixture's shell/stdout child in cleanup on driver failure.
        try:
            os.killpg(app.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        if app.poll() is None:
            try:
                app.wait(timeout=2)
            except subprocess.TimeoutExpired:
                app.kill()
                app.wait(timeout=2)
        input_receipt["accessibility_errors"] = accessibility_errors
        (destination / "controls.input.json").write_text(json.dumps(input_receipt, ensure_ascii=False, indent=2))
