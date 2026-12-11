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
              cancel_failed=False, unsettled=False, ordering=None, reopen_seconds=8):
        events = receipt(backend)
        boundary = next(i for i, e in enumerate(events) if e["type"] == "close")
        modal = next(i for i, e in enumerate(events) if e["type"] == "chooser-progress" and e["request"] == 3)
        pending = events[:modal+1]
        if completed:
            pending.append(next(e for e in events if e["type"] == "chooser-result" and e["request"] == 3))
        if ordering in ["old-mapped-session", "wrong-mapped-session", "foreign-mapped-process"]:
            surface = next(e for e in events if e["type"] == "surface" and e["slot"] == 1)
            surface.update({"old-mapped-session": dict(slot=0, session=1),
                            "wrong-mapped-session": dict(session=3), "foreign-mapped-process": dict(pid=99)}[ordering])
        if ordering in ["changed-parent", "stale-parent", "unmapped-parent"]:
            surface = next(e for e in reversed(events[:boundary]) if e["type"] == "surface")
            surface.update({"changed-parent": dict(surface="other"), "stale-parent": dict(seq=1),
                            "unmapped-parent": dict(mapped=False)}[ordering])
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
        native_closed = False
        def close_native():
            nonlocal native_closed
            if failed: raise RuntimeError("native close failed")
            self.assertTrue(any(e["type"] == "chooser-after" and e["request"] == 3 for e in pending), "close preceded settled cancellation")
            native_closed = True
            pending[:] = events
        def run(command, **kwargs):
            calls.append(command)
            if command[:2] == ["xdotool", "search"]:
                return SimpleNamespace(stdout="999\n" if wrong_parent else ("4194400\n" if native_closed else "4194308\n"))
            if command[:2] == ["xdotool", "getwindowpid"]: return SimpleNamespace(stdout="42\n")
            if command[:2] == ["xdotool", "getwindowname"]: return SimpleNamespace(stdout="Nona desktop acceptance\n")
            if command[0] == "xprop": return SimpleNamespace(stdout="WM_PROTOCOLS(ATOM): " + ("WM_DELETE_WINDOW" if protocol else "_NET_WM_PING"))
            if command[0] == "wmctrl":
                close_native()
                return SimpleNamespace(returncode=0)
            self.fail("unexpected operation: " + str(command))
        def weston(command):
            calls.append(command)
            close_native()
            return "ok"
        def action(name):
            nonlocal cancelled
            calls.append(["action", name])
            if cancel_failed: raise RuntimeError("Cancel failed")
            inputs.append(dict(accessibility_action=name))
            cancelled = True
        def observe(check, description, seconds=8):
            self.observation_limits[description] = seconds
            value = check()
            if not value and cancelled and not unsettled and not native_closed:
                pending[:] = events[:boundary]
                value = check()
            self.assertTrue(value, description)
            return value
        self.calls, self.inputs = calls, inputs
        self.observation_limits = {}
        return desktop.close_pending_parent(backend, "4194308" if backend == "x11" else None,
                                            42, lambda: pending, observe, run, weston, inputs, action, reopen_seconds=reopen_seconds)

    def check_delivery(self):
        delivery = self.inputs[-1]
        self.assertLess(delivery["cancel_after_seq"], delivery["result_seq"])
        self.assertLess(delivery["result_seq"], delivery["settled_seq"])
        self.assertLess(delivery["settled_seq"], delivery["parent_seq"])
        self.assertLessEqual(delivery["parent_seq"], delivery["after_seq"])
        self.assertLess(delivery["after_seq"], delivery["close_seq"])
        self.assertNotEqual(delivery["parent"], delivery["reopened"])
        self.assertEqual(self.inputs[0], dict(accessibility_action="Cancel"))
        self.assertEqual(delivery["ordering"], "cancel-before-close")

    def test_x11_cancels_and_observes_settlement_before_original_parent_wm_close(self):
        self.close()
        self.check_delivery()
        self.assertEqual([c for c in self.calls if c[0] == "wmctrl"], [["wmctrl", "-i", "-c", "4194308"]])
        self.assertEqual(self.inputs[-1]["window"], "4194308")

    def test_forced_gc_reopen_uses_its_own_observation_limit(self):
        self.close(reopen_seconds=16)
        self.check_delivery()
        self.assertEqual(self.observation_limits.pop("window reopen after chooser close"), 16)
        self.assertTrue(self.observation_limits)
        self.assertEqual(set(self.observation_limits.values()), {8})

    def test_precompleted_chooser_wrong_parent_or_missing_delete_protocol_cannot_receive_close(self):
        for options in [dict(completed=True), dict(wrong_parent=True), dict(protocol=False)]:
            with self.subTest(options=options), self.assertRaises(AssertionError): self.close(**options)
            self.assertFalse(any(c[0] == "wmctrl" for c in self.calls))
            self.assertFalse(any(i.get("close_parent") for i in self.inputs))

    def test_failed_window_operation_cannot_write_a_close_receipt(self):
        for backend in ["x11", "wayland"]:
            with self.subTest(backend=backend), self.assertRaisesRegex(RuntimeError, "native close failed"):
                self.close(backend, failed=True)
            self.assertFalse(any(i.get("close_parent") for i in self.inputs))

    def test_failed_cancel_or_unsettled_chooser_cannot_request_native_close(self):
        for backend in ["x11", "wayland"]:
            for options in [dict(cancel_failed=True), dict(unsettled=True), dict(completed=True), dict(ordering="selected")]:
                with self.subTest(backend=backend, options=options), self.assertRaises((RuntimeError, AssertionError)):
                    self.close(backend, **options)
                self.assertFalse(any(i.get("close_parent") for i in self.inputs))

    def test_original_surface_must_still_be_mapped_after_cancellation_before_native_close(self):
        for backend in ["x11", "wayland"]:
            for ordering in ["changed-parent", "stale-parent", "unmapped-parent"]:
                with self.subTest(backend=backend, ordering=ordering), self.assertRaises(AssertionError):
                    self.close(backend, ordering=ordering)
                self.assertFalse(any(i.get("close_parent") for i in self.inputs))

    def test_adverse_ordering_cannot_produce_a_reopened_receipt(self):
        for backend in ["x11", "wayland"]:
            for ordering in ["old-mapped-session", "wrong-mapped-session", "foreign-mapped-process", "same-demo-session", "stuck", "no-background"]:
                with self.subTest(backend=backend, ordering=ordering), self.assertRaises(AssertionError):
                    self.close(backend, ordering=ordering)

    def test_wayland_keeps_its_compositor_close(self):
        self.close("wayland")
        self.check_delivery()
        self.assertEqual(self.calls, [["action", "Cancel"], "close"])
        self.assertEqual(self.inputs[-1]["transport"], "weston-desktop-close")
        self.assertEqual(self.inputs[-1]["compositor_reply"], "ok")


if __name__ == "__main__": unittest.main()
