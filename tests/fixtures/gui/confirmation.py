"""Real GTK alert acceptance on private hosted X11/Wayland desktops.

Confirmation actions use physical XTest/libweston seat input. No JS handler or accessibility
DoAction invokes a destructive action. Failures retain partial event/input logs.
Pending-owner close uses stdin EOF to request application-owned Window.close().
"""
import hashlib
import json
import os
import subprocess
import time

from desktop import owned, run, weston
from window_metadata import await_value, main, named_weston
from confirmation_receipts import SCENARIOS, validate
from desktop_accessibility import desktop, find, focused, budget


def drive(binary, destination, backend, scenario):
    import pyatspi
    binary = binary.with_name("confirmation")
    title = "Nona confirmation"
    event_path = destination / (scenario + ".jsonl")
    receipt = dict(scenario=scenario, backend=backend, scale=int(os.environ["GDK_SCALE"]), binary_sha256=hashlib.sha256(binary.read_bytes()).hexdigest(),
                   compiler=json.loads((binary.parent / "compiler.json").read_text()),
                   commit=run(["git", "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip(),
                   trapped_focus=[], restored_focus=None, pointer_repeats=0, hotkey_repeats=0, inputs=[])
    root = desktop(pyatspi)
    def events():
        data = event_path.read_text()
        assert len(data) < 65536, "event flood"
        result = []
        for line in data.splitlines():
            try: result.append(json.loads(line))
            except json.JSONDecodeError: pass
        return result
    def seen(kind): return next((e for e in events() if e["type"] == kind), None)
    def key(name):
        receipt["inputs"].append(dict(key=name, transport="XTest" if backend == "x11" else "weston-seat"))
        if backend == "x11": run(["xdotool", "key", "--clearmodifiers", name])
        else:
            if name == "ctrl+d":
                weston("key 29 1"); weston("key 32 1"); weston("key 32 0"); weston("key 29 0")
            else:
                code = {"Tab": 15, "space": 57, "Return": 28, "Escape": 1}[name]
                weston("key %d 1" % code); weston("key %d 0" % code)
    def focus_name():
        # Every lookup revalidates native identity, PID, ancestry and live state.
        for name in ["Cancel", "Accept", "Confirm", "Background"]:
            with budget(1):
                if focused(root, name, "push button", pyatspi.STATE_FOCUSED, pid=app.pid): return name
        return None
    def owner_xid():
        result = subprocess.run(["xdotool", "search", "--onlyvisible", "--all", "--pid", str(app.pid), "--name", "^" + title + "$"], capture_output=True, text=True, timeout=3)
        return result.stdout.splitlines()[0] if result.returncode == 0 else None
    with event_path.open("w") as stdout, (destination / (scenario + ".stderr.txt")).open("w") as stderr, \
         owned([binary, scenario], stdin=subprocess.PIPE if scenario == "owner-close" else subprocess.DEVNULL, stdout=stdout, stderr=stderr) as app:
        receipt["pid"] = app.pid
        try:
            await_value(lambda: seen("ready"), "ready production ELF", 35)
            if backend == "x11":
                wid = await_value(owner_xid, "owner mapped")
                run(["xdotool", "windowactivate", "--sync", wid])
            else: await_value(lambda: named_weston("focus-title " + title), "owner mapped")
            # Find Confirm by real traversal, not programmatic focus.
            for _ in range(4):
                if focus_name() == "Confirm": break
                key("Tab")
            assert focus_name() == "Confirm", "invoking focus"
            key("space")
            await_value(lambda: seen("invoked"), "confirmation request")
            if scenario != "owner-dispose":
                await_value(lambda: find(root, "Cancel", "push button", pid=app.pid), "native alert")
                for _ in range(4):
                    key("Tab")
                    receipt["trapped_focus"].append(await_value(focus_name, "dialog focus"))
                # Try the owner's shortcut and pointer target repeatedly while
                # the alert is up. The dialog remains the only focus scope.
                for _ in range(4):
                    key("ctrl+d"); receipt["hotkey_repeats"] += 1
                    if backend == "x11": run(["xdotool", "mousemove", "--window", wid, "100", "100", "click", "1"])
                    else:
                        weston("move-title 100 100 " + title); weston("button 272 1"); weston("button 272 0")
                    receipt["pointer_repeats"] += 1
            await_value(lambda: seen("progress"), "timer Promise and I/O during modality")
            if scenario in ["detached", "disposed", "disabled", "reattached"]:
                await_value(lambda: seen("invoker-changed"), "changed invoker")
            if scenario == "owner-close":
                # GTK's modal grab filters owner compositor delete events.
                # Signal the application only after native modality and progress.
                receipt["inputs"].append(dict(lifecycle="Window.close", transport="stdin-eof"))
                app.stdin.close()
            elif scenario != "owner-dispose":
                if scenario == "accept":
                    for _ in range(3):
                        if focus_name() == "Accept": break
                        key("Tab")
                    assert focus_name() == "Accept", "explicit accept focus"
                    key("space")
                elif scenario == "enter":
                    # Return must use Cancel even when Accept has been traversed.
                    for _ in range(3):
                        if focus_name() == "Cancel": break
                        key("Tab")
                    assert focus_name() == "Cancel"
                    key("Return")
                else: key("Escape")
            await_value(lambda: seen("result"), "exact confirmation result")
            if scenario not in ["owner-close", "owner-dispose"]:
                # Allow async AT-SPI focus notifications to catch up with GTK.
                if scenario in ["enter", "escape", "accept"]:
                    await_value(lambda: focus_name() == "Confirm", "live invoker focus")
                time.sleep(0.1)
                receipt["restored_focus"] = focus_name()
                if backend == "x11": run(["wmctrl", "-ic", hex(int(wid))])
                else: weston("close-title " + title)
            receipt["exit_code"] = app.wait(timeout=15)
        finally:
            if app.stdin and not app.stdin.closed: app.stdin.close()
            receipt["events"] = events()
            (destination / (scenario + "-receipt.json")).write_text(json.dumps(receipt, indent=2))
    validate(receipt)


if __name__ == "__main__": main(driver=drive, fixtures=SCENARIOS)
