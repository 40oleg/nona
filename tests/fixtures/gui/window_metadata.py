"""Separate hosted control-focus and other-application activation fixtures.

Only private Xvfb/Openbox or Weston displays receive input. No JS handlers are
called by the driver; every application receipt comes from the compiled ELF.
"""
import argparse
import contextlib
import hashlib
import json
import os
from pathlib import Path
import subprocess
import time

from desktop import ROOT, owned, run, wait_display, weston, x11_window_manager


def validate(receipt):
    assert receipt["backend"] in ["x11", "wayland"]
    assert receipt["compiler"]["commit"] == receipt["commit"] and receipt["compiler"]["images"][receipt["fixture"]] == receipt["binary_sha256"], "revision mismatch"
    assert type(receipt["compiler"]["gcStress"]) is bool
    events = receipt["events"]
    assert events and all(e["pid"] == receipt["pid"] for e in events), "unowned event"
    assert [e["seq"] for e in events] == sorted(set(e["seq"] for e in events)), "event order"
    assert not any(e["type"] == "deadline" for e in events), "application deadline"
    assert events[-1]["type"] == "done", "application did not close normally"
    ready = next(e for e in events if e["type"] == "ready")
    assert receipt["scale"] in [1,2] and ready["surface"]["scaleFactor"] == receipt["scale"], "actual GTK scale"
    assert ready["fixture"] == receipt["fixture"]
    assert ready["surface"]["backend"] == {"x11": "GdkX11Display", "wayland": "GdkWaylandDisplay"}[receipt["backend"]], "actual GDK backend"
    active = next(e for e in events if e["type"] == "activation" and e["active"])
    if receipt["fixture"] == "focus":
        first = next(e for e in events if e["type"] == "focus" and e["control"] == "First" and e["seq"] > active["seq"])
        second = next(e for e in events if e["type"] == "focus" and e["control"] == "Second" and e["seq"] > first["seq"])
        assert not any(e["type"] == "activation" and first["seq"] < e["seq"] <= receipt["focus_end"] for e in events), "control focus changed top-level activity"
        assert receipt["focus_end"] >= second["seq"]
    else:
        assert receipt["fixture"] == "activation"
        assert receipt["peer_pid"] > 0 and receipt["peer_pid"] != receipt["pid"], "same application"
        away = next(e for e in events if e["type"] == "activation" and not e["active"] and e["seq"] > receipt["departure_after"])
        next(e for e in events if e["type"] == "activation" and e["active"] and e["seq"] > away["seq"])
    metadata = next(e for e in events if e["type"] == "metadata")
    assert metadata["title"] == receipt["observed_title"] == "Nona metadata changed", "title not observed"
    assert metadata["iconName"] == "document-open"
    assert [metadata["minWidth"], metadata["minHeight"]] == [420, 280]
    sizes = [e for e in events if e["type"] == "resize" and e["seq"] > metadata["seq"]]
    assert sizes and all(e["width"] >= 420 and e["height"] >= 280 for e in sizes), "minimum logical dimensions"
    device_scale = receipt["scale"] if receipt["backend"] == "x11" else 1
    assert receipt["native_size"][0] >= 420*device_scale and receipt["native_size"][1] >= 280*device_scale, "native minimum dimensions"
    assert receipt["exit_code"] == 0


def await_value(check, description, seconds=15):
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        value = check()
        if value: return value
        time.sleep(0.05)
    raise AssertionError("timed out: " + description)


def named_weston(command):
    try:
        return weston(command)
    except AssertionError as error:
        if str(error) != "error missing named surface":
            raise
        return None  # A mapped view with this title has not reached Weston yet.


def drive(binary, destination, backend, name):
    title = "Nona metadata " + name
    events_path = destination / (name + ".jsonl")
    receipt = dict(backend=backend, scale=int(os.environ["GDK_SCALE"]), fixture=name, binary_sha256=hashlib.sha256(binary.read_bytes()).hexdigest(),
                   compiler=json.loads((binary.parent / "compiler.json").read_text()),
                   commit=run(["git", "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip())
    def events():
        data = events_path.read_text()
        assert len(data) < 65536, "unexpected event flood"
        return [json.loads(line) for line in data.splitlines() if line.endswith("}")]
    def seen(kind, after=0, **detail):
        assert app.poll() is None, "application exited before observation"
        return next((e for e in events() if e["seq"] > after and e["type"] == kind and all(e.get(k) == v for k, v in detail.items())), None)
    def sequence(): return events()[-1]["seq"]
    def key(name):
        if backend == "x11": run(["xdotool", "key", "--clearmodifiers", name])
        else:
            code = {"Tab": 15, "space": 57}[name]
            weston("key %d 1" % code); weston("key %d 0" % code)
    def xid(caption, pid):
        result = subprocess.run(["xdotool", "search", "--onlyvisible", "--all", "--pid", str(pid), "--name", "^" + caption + "$"], capture_output=True, text=True, timeout=3)
        return result.stdout.splitlines()[0] if result.returncode == 0 else None
    def focus(caption, pid):
        if backend == "wayland":
            await_value(lambda: named_weston("focus-title " + caption), "mapped " + caption)
        else:
            wid = await_value(lambda: xid(caption, pid), "mapped " + caption)
            run(["xdotool", "windowactivate", "--sync", wid])
    def tab_to(control):
        for _ in range(4):
            after = sequence(); key("Tab")
            event = await_value(lambda: seen("focus", after), "control focus")
            if event["control"] == control: return event
        raise AssertionError("Tab never reached " + control)
    with events_path.open("w") as stdout, (destination / (name + ".stderr.txt")).open("w") as stderr, \
         owned([binary], stdout=stdout, stderr=stderr) as app:
        receipt["pid"] = app.pid
        await_value(lambda: seen("ready"), "compiled window ready", 35)
        focus(title, app.pid)
        await_value(lambda: seen("activation", active=True), "top-level active")
        if name == "focus":
            tab_to("First"); tab_to("Second")
            # Allow deferred dispatch after the second focus before inspecting
            # the span. The active property must stay independent of both.
            time.sleep(0.3)
            receipt["focus_end"] = sequence()
        else:
            receipt["departure_after"] = sequence()
            with (destination / "peer.stdout.txt").open("w") as peer_out, (destination / "peer.stderr.txt").open("w") as peer_err, \
                 owned(["/usr/bin/python3", ROOT / "tests/fixtures/gui/metadata_peer.py"], stdout=peer_out, stderr=peer_err) as peer:
                receipt["peer_pid"] = peer.pid
                focus("Nona metadata peer", peer.pid)
                away = await_value(lambda: seen("activation", receipt["departure_after"], active=False), "departure to another application")
                focus(title, app.pid)
                await_value(lambda: seen("activation", away["seq"], active=True), "return from another application")
            tab_to("Second")
        after = sequence(); key("space")
        metadata = await_value(lambda: seen("metadata", after), "runtime metadata update")
        await_value(lambda: seen("resize", metadata["seq"]), "minimum allocation")
        if backend == "x11":
            wid = await_value(lambda: xid("Nona metadata changed", app.pid), "changed native title")
            receipt["observed_title"] = run(["xdotool", "getwindowname", wid], capture_output=True, text=True).stdout.strip()
            geometry = dict(line.split("=", 1) for line in run(["xdotool", "getwindowgeometry", "--shell", wid], capture_output=True, text=True).stdout.splitlines())
            receipt["native_size"] = [int(geometry["WIDTH"]), int(geometry["HEIGHT"])]
            run(["wmctrl", "-ic", hex(int(wid))])
        else:
            geometry = await_value(lambda: named_weston("geometry-title Nona metadata changed"), "changed compositor title")
            receipt["observed_title"] = "Nona metadata changed"
            receipt["native_size"] = json.loads(geometry[3:])["geometry"][2:]
            weston("close-title Nona metadata changed")
        receipt["exit_code"] = app.wait(timeout=15)
    receipt["events"] = events()
    (destination / (name + "-receipt.json")).write_text(json.dumps(receipt, indent=2))
    validate(receipt)


def main(driver=drive, fixtures=("focus", "activation")):
    parser = argparse.ArgumentParser()
    parser.add_argument("--backend", choices=["x11", "wayland"], required=True)
    parser.add_argument("--binaries", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--scale", type=int, choices=[1, 2], default=1)
    args = parser.parse_args()
    destination = args.output.resolve()
    assert destination.is_relative_to(ROOT / "work")
    destination.mkdir(parents=True, exist_ok=True)
    runtime = destination / "runtime"; runtime.mkdir(mode=0o700, exist_ok=True); runtime.chmod(0o700)
    env = dict(os.environ, XDG_RUNTIME_DIR=str(runtime), GDK_BACKEND=args.backend, GDK_SCALE=str(args.scale), GTK_A11Y="atspi", GSK_RENDERER="cairo", LC_ALL="C.UTF-8")
    for name in ["DISPLAY", "WAYLAND_DISPLAY", "GDK_DPI_SCALE"]: env.pop(name, None)
    with contextlib.ExitStack() as stack:
        output = stack.enter_context((destination / "display.stdout.txt").open("w"))
        errors = stack.enter_context((destination / "display.stderr.txt").open("w"))
        if args.backend == "x11":
            env["DISPLAY"] = ":94"
            number = destination / "display-number.txt"
            notification = stack.enter_context(number.open("wb"))
            display = stack.enter_context(owned(["Xvfb", ":94", "-screen", "0", "%dx%dx24" % (1280*args.scale,960*args.scale), "-nolisten", "tcp", "-displayfd", str(notification.fileno())], env=env, stdout=output, stderr=errors, pass_fds=(notification.fileno(),)))
            wait_display(["xdpyinfo"], env, destination, display, display_number=number)
            stack.enter_context(x11_window_manager(env, destination))
        else:
            env["WAYLAND_DISPLAY"] = "nona-metadata"
            env["NONA_WESTON_INPUT"] = str(runtime / "input.sock")
            command = ["weston", "--backend=headless-backend.so", "--use-pixman", "--no-config",
                       "--socket=nona-metadata", "--width=1280", "--height=960", "--scale=" + str(args.scale),
                       "--idle-time=0", "--modules=" + str(ROOT / "work/gui-evidence/weston-input.so"),
                       "--log=" + str(destination / "weston.log")]
            display = stack.enter_context(owned(command, env=env, stdout=output, stderr=errors))
            wait_display(["wayland-info"], env, destination, display)
        os.environ.clear(); os.environ.update(env)
        for name in fixtures: driver((args.binaries / name).resolve(), destination, args.backend, name)
    (destination / "PASS.json").write_text(json.dumps(dict(backend=args.backend, fixtures=fixtures)))


if __name__ == "__main__": main()
