"""Real GTK/XTest regressions, run explicitly under a two-screen Xvfb.

This is separate from the canonical Nona bridge/desktop workloads. No mocked
xdotool output, synthetic GTK action or application click handler is invoked.
"""
import contextlib
import json
import os
from pathlib import Path
import selectors
import subprocess
import sys
import time
import traceback
from types import SimpleNamespace

from desktop_accessibility import budget, x11_click, x11_point, wait
from desktop import x11_window_manager


def fixture():
    import gi
    gi.require_version("Gtk", "4.0")
    gi.require_version("GdkX11", "4.0")
    from gi.repository import Gtk, GdkX11, GLib

    Gtk.init()
    loop, windows, generations = GLib.MainLoop(), {}, {}

    def reply(value):
        print(json.dumps(value), flush=True)

    def snapshot(name):
        window, button, events = windows[name]
        valid, bounds = button.compute_bounds(window)
        assert valid
        surface = window.get_surface()
        return dict(name=name, title=window.get_title(), pid=os.getpid(),
                    wid=str(GdkX11.X11Surface.get_xid(surface)),
                    frame=[0, 0, window.get_width(), window.get_height()],
                    bounds=[bounds.origin.x, bounds.origin.y, bounds.size.width, bounds.size.height],
                    scale=window.get_scale_factor(), focused=button.has_focus(), active=window.is_active(),
                    remembered_focus=window.get_focus() == button,
                    events=list(events))

    def receive(channel, condition):
        line = sys.stdin.readline()
        if not line:
            loop.quit()
            return False
        request = json.loads(line)
        name = request.get("name")
        if request["op"] == "create":
            generations[name] = generations.get(name, 0) + 1
            window = Gtk.Window(title="Nona XTest " + name + " " + str(generations[name]))
            window.set_decorated(name == "decorated")
            window.set_default_size(400, 240)
            fixed, button, events = Gtk.Fixed(), Gtk.Button(label="Physical click"), []
            button.set_size_request(160, 64)
            fixed.put(button, 24, 32)
            window.set_child(fixed)
            gesture = Gtk.GestureClick.new()
            gesture.set_button(1)
            gesture.set_propagation_phase(Gtk.PropagationPhase.CAPTURE)
            for signal in ["pressed", "released"]:
                gesture.connect(signal, lambda g, n, x, y, signal=signal:
                                events.append(dict(type=signal, x=x, y=y)))
            button.add_controller(gesture)
            button.connect("clicked", lambda _: events.append(dict(type="clicked")))
            windows[name] = window, button, events
            started = time.monotonic()

            def mapped():
                if time.monotonic() - started > 5:
                    reply(dict(error="GTK mapping deadline", name=name,
                               realized=window.get_realized(), visible=window.get_visible()))
                    return False
                surface = window.get_surface()
                if surface and surface.get_mapped() and button.get_width() > 1:
                    reply(snapshot(name))
                    return False
                return True
            window.present()
            # A decorated surface is not scheduled for frame ticks until the
            # WM maps it. Observe mapping on the main context so the deadline
            # also applies if the first frame does not arrive.
            GLib.timeout_add(10, mapped)
        elif request["op"] == "snapshot":
            # Synchronize X, then run after already-delivered GDK events. No
            # arbitrary delay is used to infer physical delivery or its absence.
            windows[name][0].get_display().sync()
            def settled():
                reply(snapshot(name))
                return False
            GLib.idle_add(settled)
        elif request["op"] == "destroy":
            windows.pop(name)[0].destroy()
            reply(dict(destroyed=name))
        elif request["op"] == "quit":
            for window, _, _ in windows.values(): window.destroy()
            loop.quit()
            reply(dict(quit=True))
            return False
        else:
            raise AssertionError(request)
        return True

    GLib.io_add_watch(sys.stdin, GLib.IO_IN | GLib.IO_HUP, receive)
    loop.run()


def command(args, **kwargs):
    return subprocess.run(list(map(str, args)), check=True, timeout=kwargs.pop("timeout", 3), **kwargs)


class Application:
    def __init__(self, scale, directory):
        self.errors = (directory / ("gtk-scale-" + str(scale) + ".stderr.txt")).open("w+t", encoding="utf-8")
        self.process = subprocess.Popen([sys.executable, "-B", __file__, "--fixture"],
                                        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=self.errors,
                                        text=True, env=dict(os.environ, GDK_BACKEND="x11", GDK_SCALE=str(scale),
                                                           GTK_A11Y="none", GSK_RENDERER="cairo"))
        self.selector = selectors.DefaultSelector()
        self.selector.register(self.process.stdout, selectors.EVENT_READ)

    def ask(self, op, name=None):
        self.process.stdin.write(json.dumps(dict(op=op, name=name)) + "\n")
        self.process.stdin.flush()
        assert self.selector.select(6), "GTK fixture reply deadline"
        line = self.process.stdout.readline()
        if not line:
            self.errors.seek(0)
            raise AssertionError("GTK fixture exited: " + self.errors.read())
        response = json.loads(line)
        assert "error" not in response, response
        return response

    def close(self):
        unwinding, failure = sys.exc_info()[0] is not None, None
        try:
            if self.process.poll() is None: self.ask("quit")
        except Exception as error:
            failure = error
        finally:
            try: self.process.wait(timeout=2)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait(timeout=2)
            self.selector.close()
            self.process.stdin.close()
            self.process.stdout.close()
            self.errors.close()
        if failure is not None:
            if not unwinding: raise failure
            print("GTK fixture cleanup: " + str(failure), file=sys.stderr)


def geometry(wid):
    return dict(line.split("=", 1) for line in command(
        ["xdotool", "getwindowgeometry", "--shell", wid], capture_output=True, text=True).stdout.splitlines())


def target(row):
    geom = geometry(row["wid"])
    rect = lambda values: SimpleNamespace(**dict(zip(["x", "y", "width", "height"], values)))
    point = x11_point(rect(row["bounds"]), rect(row["frame"]),
                      SimpleNamespace(width=int(geom["WIDTH"]), height=int(geom["HEIGHT"])))
    assert int(geom["WIDTH"]) == row["frame"][2] * row["scale"]
    assert int(geom["HEIGHT"]) == row["frame"][3] * row["scale"]
    return geom, point


def check_scale(scale, receipts, directory):
    app = Application(scale, directory)
    with contextlib.closing(app):
        a, b = app.ask("create", "a"), app.ask("create", "b")
        assert a["wid"] != b["wid"] and a["scale"] == b["scale"] == scale
        command(["xdotool", "windowmove", a["wid"], 80, 60])
        command(["xdotool", "windowmove", b["wid"], 950, 600])
        geom, point = target(a)
        assert [int(geom[k]) for k in ["X", "Y"]] == [80, 60]

        def focus(row):
            command(["xdotool", "windowraise", row["wid"], "windowfocus", row["wid"]])

        def click(row, case, run=command, expected=None):
            g, p = target(row)
            before = app.ask("snapshot", row["name"])
            focus_theft = "focus theft" in case or case == "reject focus"
            if focus_theft: assert before["focused"] and before["active"], before
            started = time.monotonic()
            result, error = None, None
            receipt = dict(case=case, scale=scale, before_application=before)
            receipts.append(receipt)
            try:
                result = receipt["result"] = x11_click(row["wid"], p, g, run, pid=row["pid"], title=row["title"])
            except (AssertionError, subprocess.CalledProcessError) as failure:
                error = receipt["error"] = "".join(traceback.format_exception_only(failure))
                if expected is None: raise
                assert expected in error, error
            assert (error is not None) == (expected is not None), "unexpected physical click authorization"
            elapsed = time.monotonic() - started
            receipt.update(error=error, elapsed_ms=round(elapsed * 1000))
            assert elapsed < 3, elapsed
            after = receipt["application"] = app.ask("snapshot", row["name"])
            added = after["events"][len(before["events"]):]
            if expected is None:
                assert [event["type"] for event in added] == ["pressed", "released", "clicked"], added
                assert after["focused"] and after["active"], after
            else:
                assert added == [], added
                if focus_theft:
                    assert not after["focused"] and not after["active"], after
            return result

        focus(a)
        command(["xdotool", "mousemove", "--screen", 1, 10, 10])
        result = click(a, "moving from another screen")
        assert result["moved"] and result["before"]["SCREEN"] == "1"
        result = click(a, "stationary repeat")
        assert not result["moved"]

        # A stationary pointer is not permission to click after focus changes.
        stolen = []
        def stationary_theft(args, **kwargs):
            result = command(args, **kwargs)
            if args[1] == "getmouselocation" and not stolen:
                command(["xdotool", "windowfocus", b["wid"]])
                stolen.append(True)
            return result
        click(a, "reject stationary focus theft", stationary_theft, "focus")
        assert stolen == [True]

        for fault, expected in [("position", "X11 pointer"), ("screen", "X11 pointer"),
                                ("focus", "focus"), ("foreign", "another window")]:
            focus(a)
            command(["xdotool", "mousemove", "--screen", 0, 1, 1])
            injected = []

            def disrupt(args, **kwargs):
                result = command(args, **kwargs)
                if args[1] == "mousemove":
                    injected.append(fault)
                    if fault == "position": command(["xdotool", "mousemove", "--screen", 0, 2, 2])
                    elif fault == "screen": command(["xdotool", "mousemove", "--screen", 1, 10, 10])
                    elif fault == "focus": command(["xdotool", "windowfocus", b["wid"]])
                    else: command(["xdotool", "windowmove", b["wid"], 80, 60, "windowraise", b["wid"]])
                return result

            other_before = app.ask("snapshot", "b")["events"]
            click(a, "reject " + fault, disrupt, expected)
            assert injected == [fault]
            assert app.ask("snapshot", "b")["events"] == other_before
            command(["xdotool", "windowmove", b["wid"], 950, 600])

        focus(b)
        click(b, "distinct window")
        focus(a)
        old = dict(a)
        app.ask("destroy", "a")
        a = app.ask("create", "a")
        assert a["wid"] != old["wid"] and a["title"] != old["title"]
        command(["xdotool", "windowmove", a["wid"], 80, 60])
        focus(a)
        before = app.ask("snapshot", "a")["events"]
        try:
            x11_click(old["wid"], point, geom, command, pid=old["pid"], title=old["title"])
        except subprocess.CalledProcessError:
            pass
        else:
            raise AssertionError("destroyed XID accepted")
        assert app.ask("snapshot", "a")["events"] == before
        receipts.append(dict(case="reject destroyed XID after reopen", scale=scale, old=old, replacement=a))
        click(a, "reopened window")


def check_decorated_scale(scale, receipts, directory):
    # The existing bare-window cases above remain unchanged. This case uses
    # the same private display and a normal Openbox-reparented GTK client.
    from contextlib import closing
    from Xlib import X, display
    app = Application(scale, directory)
    with contextlib.closing(app), closing(display.Display()) as connection:
        row = app.ask("create", "decorated")
        client = connection.create_resource_object("window", int(row["wid"]))
        wait(lambda: client.query_tree().parent.id != client.query_tree().root.id
             and client.get_attributes().map_state == X.IsViewable,
             description="private decorated client mapped under Openbox", process=app.process)
        tree = client.query_tree()
        assert tree.parent.id != tree.root.id, "decorated client was not reparented"
        offset = client.get_geometry()
        assert offset.x > 0 and offset.y > 0, "missing WM frame offset"
        command(["xdotool", "mousemove", "--screen", 1, 10, 10])
        for case in ["decorated moving from another screen", "decorated stationary repeat"]:
            geom, point = target(row)
            origin = tree.root.translate_coords(client, 0, 0)
            assert origin.x > 0 and origin.y > 0, "expected a nonzero private window origin"
            before = app.ask("snapshot", row["name"])
            receipt = dict(case=case, scale=scale, parent=tree.parent.id,
                           parent_offset=[offset.x, offset.y], client_origin=[origin.x, origin.y],
                           legacy_geometry=geom, window_point=point, before_application=before)
            receipts.append(receipt)

            def focus_state(stage):
                application = app.ask("snapshot", row["name"])
                raw = connection.get_input_focus().focus
                def property_window(window, name):
                    value = window.get_full_property(connection.intern_atom(name), X.AnyPropertyType)
                    return int(value.value[0]) if value is not None and len(value.value) else None
                state = receipt[stage] = dict(raw_focus=getattr(raw, "id", raw),
                    wm_active=property_window(tree.root, "_NET_ACTIVE_WINDOW"),
                    gtk_focus_proxy=property_window(client, "_NET_WM_USER_TIME_WINDOW"),
                    application=application)
                return state

            # Set up each positive click on our private desktop. WM activation
            # may send WM_TAKE_FOCUS, which GTK 4.14 handles with its focus proxy:
            # https://github.com/GNOME/gtk/blob/4.14.5/gdk/x11/gdkdisplay-x11.c#L1263-L1282
            # Let that settle before requesting the exact client focus required
            # by x11_click; never redirect the helper to the proxy or retry input.
            with budget(8) as until:
                command(["xdotool", "windowactivate", row["wid"]], timeout=min(3, until-time.monotonic()))
                def activated():
                    state = focus_state("activation")
                    return state["wm_active"] == int(row["wid"]) and state["application"]["active"]
                wait(activated, description="private decorated WM activation", process=app.process)
                command(["xdotool", "windowfocus", row["wid"]], timeout=min(3, until-time.monotonic()))
                def focused_client():
                    state = focus_state("client_focus")
                    return (state["raw_focus"] == state["wm_active"] == int(row["wid"])
                            and state["application"]["focused"] and state["application"]["active"])
                wait(focused_client, description="private decorated exact client focus", process=app.process)
            try:
                result = receipt["result"] = x11_click(row["wid"], point, geom, command,
                                                      pid=row["pid"], title=row["title"])
            except Exception:
                try: focus_state("input_failure_focus")
                except Exception as error: receipt["input_failure_focus_error"] = str(error)
                raise
            assert result["expected"]["point"] == [origin.x+point[0], origin.y+point[1]]
            assert result["pointer"]["window_point"] == point
            assert result["moved"] == (case == "decorated moving from another screen")
            after = receipt["application"] = app.ask("snapshot", row["name"])
            assert [e["type"] for e in after["events"][len(before["events"]):]] == ["pressed", "released", "clicked"]
            assert after["focused"] and after["active"], after


def main():
    destination = Path(sys.argv[1])
    destination.parent.mkdir(parents=True, exist_ok=True)
    receipts, complete, failure = [], False, None
    try:
        for scale in [1, 2]: check_scale(scale, receipts, destination.parent)
        with x11_window_manager(dict(os.environ), destination.parent):
            for scale in [1, 2]: check_decorated_scale(scale, receipts, destination.parent)
        complete = True
    except BaseException:
        failure = traceback.format_exc()
        raise
    finally:
        destination.write_text(json.dumps(dict(complete=complete, cases=receipts, failure=failure), indent=2), encoding="utf-8")
    print("Real GTK/XTest: " + str(len(receipts)) + " cases passed; scales 1 and 2", flush=True)


if __name__ == "__main__":
    if sys.argv[1:] == ["--fixture"]: fixture()
    else: main()
