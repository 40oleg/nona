"""Backend-specific desktop close delivery and original hosted failure evidence."""
import json
from pathlib import Path
from types import SimpleNamespace
import unittest
import desktop
from desktop_receipts import validate_chooser_lifecycle
from test_desktop_receipts import receipt


class Lifecycle(unittest.TestCase):
    def test_original_native_close_attempt_never_closed_the_parent(self):
        original = json.loads(Path(__file__).with_name("chooser-a80557f0.json").read_text())
        self.assertEqual(original["snapshot"], dict(complete=True, query_count=177, elapsed_ms=443))
        self.assertEqual(original["last_input"], [dict(accessibility_action="Cancel"),
            dict(keys=["alt", "F4"], transport="XTest", compositor_replies=[])])
        self.assertEqual([e["request"] for e in original["events"] if e["type"] == "chooser-result"], [1, 2, 3])
        self.assertEqual((original["events"][-1]["session"], original["events"][-1]["ticks"]), (1, 186))
        with self.assertRaisesRegex(AssertionError, "expected one close"):
            validate_chooser_lifecycle(original["events"], "x11")

    def close(self, backend="x11", *, completed=False, wrong_parent=False, protocol=True, failed=False,
              cancel_failed=False, unsettled=False, ordering=None):
        events = receipt(backend)
        boundary = next(i for i, e in enumerate(events) if e["type"] == "close")
        modal = next(i for i, e in enumerate(events) if e["type"] == "chooser-progress" and e["request"] == 3)
        pending = events[:modal+1]
        if completed:
            pending.append(next(e for e in events if e["type"] == "chooser-result" and e["request"] == 3))
        if ordering == "old-mapped-session":
            surface = next(e for e in events if e["type"] == "surface" and e["slot"] == 1)
            surface.update(slot=0, session=1)
        if ordering == "same-demo-session":
            next(e for e in events if e["type"] == "reopen")["session"] = 1
        if ordering == "selected":
            next(e for e in events if e["type"] == "chooser-result" and e["request"] == 3)["folder"] = "/workspace"
        if ordering == "stuck":
            events = events[:boundary]  # WM command succeeded, but original session never closed.
        if ordering == "no-background":
            events = [e for e in events if not (e["type"] == "stdout" and e["seq"] > events[boundary]["seq"])]
        calls, inputs = [], []
        cancelled = False
        wm_closed = False
        def run(command, **kwargs):
            nonlocal wm_closed
            calls.append(command)
            if command[:2] == ["xdotool", "search"]:
                return SimpleNamespace(stdout="999\n" if wrong_parent else ("4194400\n" if wm_closed else "4194308\n"))
            if command[:2] == ["xdotool", "getwindowpid"]: return SimpleNamespace(stdout="42\n")
            if command[:2] == ["xdotool", "getwindowname"]: return SimpleNamespace(stdout="Nona desktop acceptance\n")
            if command[0] == "xprop": return SimpleNamespace(stdout="WM_PROTOCOLS(ATOM): " + ("WM_DELETE_WINDOW" if protocol else "_NET_WM_PING"))
            if command[0] == "wmctrl":
                if failed: raise RuntimeError("WM close failed")
                self.assertTrue(any(e["type"] == "chooser-after" and e["request"] == 3 for e in pending), "X11 close preceded settled cancellation")
                wm_closed = True
                pending[:] = events
                return SimpleNamespace(returncode=0)
            self.fail("unexpected operation: " + str(command))
        def weston(command):
            calls.append(command)
            self.assertFalse(any(e["type"] == "chooser-result" and e["request"] == 3 for e in pending))
            pending[:] = events
            return "ok"
        def action(name):
            nonlocal cancelled
            calls.append(["action", name])
            if cancel_failed: raise RuntimeError("Cancel failed")
            inputs.append(dict(accessibility_action=name))
            cancelled = True
        def observe(check, description):
            value = check()
            if not value and cancelled and not unsettled and not wm_closed:
                pending[:] = events[:boundary]
                value = check()
            self.assertTrue(value, description)
            return value
        self.calls, self.inputs = calls, inputs
        return desktop.close_pending_parent(backend, "4194308", 42, lambda: pending, observe, run, weston, inputs, action)

    def test_x11_cancels_and_observes_settlement_before_original_parent_wm_close(self):
        self.close()
        self.assertEqual([c for c in self.calls if c[0] == "wmctrl"], [["wmctrl", "-i", "-c", "4194308"]])
        delivery = self.inputs[-1]
        self.assertEqual(delivery["window"], "4194308")
        self.assertLess(delivery["cancel_after_seq"], delivery["result_seq"])
        self.assertLess(delivery["result_seq"], delivery["settled_seq"])
        self.assertLessEqual(delivery["settled_seq"], delivery["after_seq"])
        self.assertLess(delivery["after_seq"], delivery["close_seq"])
        self.assertNotEqual(delivery["parent"], delivery["reopened"])
        self.assertEqual(self.inputs[0], dict(accessibility_action="Cancel"))
        self.assertEqual(delivery["ordering"], "cancel-before-close")

    def test_precompleted_chooser_wrong_parent_or_missing_delete_protocol_cannot_receive_close(self):
        for options in [dict(completed=True), dict(wrong_parent=True), dict(protocol=False)]:
            with self.subTest(options=options), self.assertRaises(AssertionError): self.close(**options)
            self.assertFalse(any(c[0] == "wmctrl" for c in self.calls))
            self.assertFalse(any(i.get("close_parent") for i in self.inputs))

    def test_failed_window_operation_cannot_write_a_close_receipt(self):
        with self.assertRaisesRegex(RuntimeError, "WM close failed"): self.close(failed=True)
        self.assertFalse(any(i.get("close_parent") for i in self.inputs))

    def test_failed_cancel_or_unsettled_chooser_cannot_request_wm_close(self):
        for options in [dict(cancel_failed=True), dict(unsettled=True), dict(ordering="selected")]:
            with self.subTest(options=options), self.assertRaises((RuntimeError, AssertionError)):
                self.close(**options)
            self.assertFalse(any(c[0] == "wmctrl" for c in self.calls))
            self.assertFalse(any(i.get("close_parent") for i in self.inputs))

    def test_adverse_ordering_cannot_produce_a_reopened_receipt(self):
        for ordering in ["old-mapped-session", "same-demo-session", "stuck", "no-background"]:
            with self.subTest(ordering=ordering), self.assertRaises(AssertionError): self.close(ordering=ordering)

    def test_wayland_keeps_its_compositor_close(self):
        self.close("wayland")
        self.assertEqual(self.calls, ["close"])
        self.assertEqual(self.inputs[-1]["transport"], "weston-desktop-close")
        self.assertLess(self.inputs[-1]["close_seq"], self.inputs[-1]["result_seq"])
        self.assertEqual(self.inputs[-1]["ordering"], "close-while-pending")


if __name__ == "__main__": unittest.main()
