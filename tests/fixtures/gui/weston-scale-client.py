"""Test-only public GTK client for the private Weston module; no Nona API."""
import json
import sys
import traceback
import gi
gi.require_version("Gtk", "4.0")
from gi.repository import Gtk, GLib
from desktop import weston


assert (Gtk.get_major_version(), Gtk.get_minor_version()) == (4, 14), "probe is pinned to GTK 4.14"
live = sys.argv[1] == "live"
initial = 1 if live else int(sys.argv[1])
targets = [1, 2, 1, 2] if live else [initial]
loop = GLib.MainLoop()
window = Gtk.Window(title="Nona desktop acceptance")
window.set_decorated(False)
window.set_default_size(820, 700)
label = Gtk.Label(label="Real GTK frames")
window.set_child(label)
window.realize()
surface = window.get_surface()
identity = hash(surface)
rows, monitors, callbacks, replies = [], [], [], []
stage, anchor, frame_tick, status, closing = 0, None, 0, 1, False


def emit(kind, **data):
    print(json.dumps(dict(type=kind, **data)), flush=True)


def monitor(_surface, monitor, entered):
    monitors.append(dict(entered=entered, output=monitor.get_connector()))
    emit("monitor", **monitors[-1])


surface.connect("enter-monitor", monitor, True)
surface.connect("leave-monitor", monitor, False)
def scale_changed(*_):
    callbacks.append(window.get_scale_factor())
    emit("scale-callback", scale=callbacks[-1], surface=hash(window.get_surface()))


window.connect("notify::scale-factor", scale_changed)


def close(_window):
    global status
    try:
        assert closing and hash(window.get_surface()) == identity, "unexpected close or replacement surface"
        assert window.get_scale_factor() == surface.get_scale_factor() == targets[-1]
        status = 0
        emit("closed", surface=identity, scale=surface.get_scale_factor())
    except BaseException:
        traceback.print_exc()
    loop.quit()
    return False


window.connect("close-request", close)


def sample():
    global stage, anchor, frame_tick, closing
    try:
        assert hash(window.get_surface()) == identity, "GdkSurface was replaced"
        frame_tick += 1
        label.set_label("Real GTK frame %d" % frame_tick)  # ordinary damage, no synthesized scale events
        clock = surface.get_frame_clock()
        timing = None
        for number in range(clock.get_frame_counter(), max(-1, clock.get_frame_counter() - 8), -1):
            candidate = clock.get_timings(number)
            if candidate and candidate.get_complete() and candidate.get_presentation_time() > 0:
                timing = candidate
                break
        if not surface.get_mapped() or timing is None: return True
        row = dict(surface=identity, scale=surface.get_scale_factor(), widget_scale=window.get_scale_factor(),
                   width=surface.get_width(), height=surface.get_height(), frame=timing.get_frame_counter(),
                   complete=timing.get_complete(), presentationTime=timing.get_presentation_time())
        rows.append(row)
        emit("surface", **row)
        assert (row["width"], row["height"]) == (820, 700), row
        if closing: return True
        if row["scale"] != targets[stage] or row["widget_scale"] != targets[stage]: return True
        if anchor is None:
            anchor = row
            return True
        if row["frame"] <= anchor["frame"] or row["presentationTime"] <= anchor["presentationTime"]: return True
        emit("presented", stage=stage, **row)
        stage += 1
        anchor = None
        if stage < len(targets):
            if stage == 1: callbacks.clear()  # exclude initial realize/map notifications
            reply = weston("scale %d" % targets[stage])
            replies.append(reply)
            emit("move", reply=reply)
        else:
            if live:
                # Interpret acknowledgements only AFTER the independent live
                # GTK evidence. The old fixture reaches the missing-scale
                # deadline, rather than failing on its different reply text.
                membership = [json.loads(reply.removeprefix("ok ")) for reply in replies]
                for reply, target in zip(membership, targets[1:]):
                    assert reply["scale"] == target and reply["mask"] == 1 << reply["output_id"], reply
                    assert all(reply[k] == membership[0][k] for k in ["surface", "view"]), membership
                assert [r["output"] for r in membership] == ["nona-scale-2", "headless", "nona-scale-2"], membership
                assert membership[0]["output_id"] == membership[2]["output_id"] != membership[1]["output_id"], membership
                assert callbacks == [2, 1, 2], callbacks
                assert any(m == dict(entered=True, output="nona-scale-2") for m in monitors), monitors
                assert any(m == dict(entered=False, output="headless") for m in monitors), monitors
            else:
                try:
                    weston("scale %d" % (3 - initial))
                except AssertionError as error:
                    assert "output membership" in str(error), error
                    emit("rejected", command="scale %d" % (3 - initial), error=str(error))
                else:
                    raise AssertionError("single-output fixture acknowledged an impossible live transition")
            closing = True
            emit("close-request", reply=weston("close"))
        return True
    except BaseException:
        traceback.print_exc()
        loop.quit()
        return False


def timeout():
    emit("deadline")
    loop.quit()
    return False


window.present()
GLib.timeout_add(30, sample)
GLib.timeout_add_seconds(8, timeout)
loop.run()
window.destroy()
sys.exit(status)
