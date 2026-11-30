"""Receipt rejection tests run without GTK, a display, or pyatspi."""
import copy
import unittest
from unittest.mock import Mock, patch
from desktop_receipts import validate
from desktop import owned


def receipt(backend="wayland"):
    events = []
    session = 1
    def add(kind, **data):
        step = len(events) + 1
        events.append(dict(seq=step, type=kind, pid=42, session=session,
                           ticks=step, jobs=step, lines=step, **data))
    add("ready", child=43)
    surface = dict(slot=0, surface="1:2", mapped=True, width=760, height=650,
                   complete=True, presentationTime=100, frame=10,
                   backend="GdkX11Display" if backend == "x11" else "GdkWaylandDisplay", scaleFactor=1)
    add("surface", **surface)
    for kind in ["timer", "promise", "stdout", "pointerdown", "pointerup", "focus", "keydown",
                 "input", "state", "toggle-state", "shortcut", "scroll", "resize"]:
        add(kind)
    for request in range(1, 5):
        add("chooser-open", request=request)
        add("chooser-progress", request=request, progress=True)
        if request == 3:
            add("scale", scaleFactor=2)
            add("surface", **dict(surface, scaleFactor=2))
            add("surface", **dict(surface, scaleFactor=2, frame=11, presentationTime=101))
            if backend == "wayland":
                add("close")
                session = 2
        if request == 4:
            add("dispose-pending")
        add("chooser-result", request=request, folder="/workspace" if request == 1 else None)
        if request == 3 and backend == "wayland":
            add("reopen")
            add("surface", **dict(surface, slot=1, surface="1:3"))
        add("chooser-after", request=request, progress=True)
        if request == 3:
            if backend == "x11":
                add("close")
                session = 2
                add("reopen")
                add("surface", **dict(surface, slot=1, surface="1:3"))
            for kind in ["timer", "promise", "stdout"]:
                add(kind)
    add("stdout", disposed=True)
    add("drain", progress=True, late=0, rootDisposed=True, inputDisposed=True)
    add("normal-exit")
    add("child-reaped")
    return events


class Receipts(unittest.TestCase):
    def test_xvfb_requires_captured_pixels_when_presentation_feedback_is_unavailable(self):
        events = receipt("x11")
        for e in events:
            if e["type"] == "surface":
                e.update(backend="GdkX11Display", complete=False, presentationTime=0)
        captures = [dict(surface="1:2", slot=0, session=1, scaleFactor=1,
                         sha256="a" * 64, bytes=1024, width=760, height=650, colors=16),
                    dict(surface="1:3", slot=1, session=2, scaleFactor=1,
                         sha256="b" * 64, bytes=1024, width=760, height=650, colors=16)]
        validate(events, "x11", 1, captures=captures)
        for bad in [[], captures[:1], [dict(c, bytes=0) for c in captures],
                    [dict(c, width=0) for c in captures], [dict(c, surface="other") for c in captures],
                    [dict(c, colors=1) for c in captures], [dict(c, sha256="") for c in captures]]:
            with self.subTest(captures=bad), self.assertRaises(AssertionError):
                validate(events, "x11", 1, captures=bad)

    def test_cleanup_waits_for_driver_group_even_after_its_leader_exits(self):
        process = Mock(pid=42)
        process.wait.return_value = 0
        process.poll.return_value = 0
        process.returncode = 0
        signals = []
        def killpg(pid, sig):
            signals.append(sig)
            if signals.count(0) >= 2: raise ProcessLookupError()
        with patch("desktop.subprocess.Popen", return_value=process), \
             patch("desktop.os.killpg", side_effect=killpg, create=True), \
             patch("desktop.signal.SIGKILL", 9, create=True), \
             patch("desktop.os.waitpid", side_effect=ChildProcessError), \
             patch("desktop.os.WNOHANG", 1, create=True), \
             patch("desktop.time.sleep"), \
             patch("desktop.time.monotonic", side_effect=range(20)):
            with owned(["fake"]): pass
        self.assertNotIn(9, signals)
        self.assertGreaterEqual(signals.count(0), 2)

    def test_failure_observes_the_live_owned_process_before_group_cleanup(self):
        process = Mock(pid=42)
        order = []
        def diagnose(owned_process, error):
            self.assertIs(owned_process, process)
            self.assertIsInstance(error, TimeoutError)
            order.append("diagnostics")
        with patch("desktop.subprocess.Popen", return_value=process), \
             patch("desktop.stop_group", side_effect=lambda *args: order.append("cleanup")):
            with self.assertRaisesRegex(TimeoutError, "entry deadline"):
                with owned(["fake"], on_failure=diagnose):
                    raise TimeoutError("entry deadline")
        self.assertEqual(order, ["diagnostics", "cleanup"])

    def check(self, events):
        return validate(events, "wayland", 1, True)

    def test_complete(self):
        self.check(receipt())

    def test_missing_boundary(self):
        for kind in ["input", "pointerdown", "shortcut", "child-reaped", "normal-exit", "toggle-state", "drain", "close", "reopen"]:
            events = [e for e in receipt() if e["type"] != kind]
            for i, event in enumerate(events): event["seq"] = i + 1
            with self.subTest(kind=kind), self.assertRaises(AssertionError):
                self.check(events)

    def test_missing_trace_line_is_not_a_complete_receipt(self):
        events = receipt()
        events[1]["seq"] = 100
        with self.assertRaises(AssertionError): self.check(events)

    def test_requested_backend_or_scale_is_not_observed(self):
        for field, value in [("backend", "GdkX11Display"), ("scaleFactor", 3), ("mapped", False),
                             ("presentationTime", 0), ("complete", False), ("width", 0)]:
            events = receipt()
            for e in events:
                if e["type"] == "surface": e[field] = value
            with self.subTest(field=field), self.assertRaises(AssertionError): self.check(events)

    def test_new_surface_is_not_live_scale_change(self):
        events = receipt()
        for e in events:
            if e["type"] == "surface" and e["scaleFactor"] == 2: e["surface"] = "other"
        with self.assertRaises(AssertionError): self.check(events)

    def test_no_forgiven_chooser_or_disposal_failure(self):
        for kind, field, value in [("chooser-after", "progress", False), ("drain", "late", 1),
                                   ("chooser-result", "folder", None)]:
            events = copy.deepcopy(receipt())
            next(e for e in events if e["type"] == kind)[field] = value
            with self.subTest(kind=kind), self.assertRaises(AssertionError): self.check(events)

    def test_x11_cancel_settles_before_real_parent_close_and_wayland_closes_pending(self):
        from desktop_receipts import validate_chooser_lifecycle
        for backend in ["x11", "wayland"]:
            with self.subTest(backend=backend):
                validate_chooser_lifecycle(receipt(backend), backend)

    def test_wayland_does_not_accept_x11_cancellation_order(self):
        from desktop_receipts import validate_chooser_lifecycle
        with self.assertRaisesRegex(AssertionError, "pending parent close"):
            validate_chooser_lifecycle(receipt("x11"), "wayland")

    def test_x11_does_not_claim_pending_parent_close_or_unsettled_cancellation(self):
        from desktop_receipts import validate_chooser_lifecycle
        with self.assertRaisesRegex(AssertionError, "settled cancellation"):
            validate_chooser_lifecycle(receipt(), "x11")
        events = receipt("x11")
        after = next(e for e in events if e["type"] == "chooser-after" and e["request"] == 3)
        after["seq"] = next(e["seq"] for e in events if e["type"] == "close") + 1
        with self.assertRaisesRegex(AssertionError, "settled cancellation"):
            validate_chooser_lifecycle(events, "x11")

    def test_cancel_then_close_is_not_a_wayland_pending_parent_close(self):
        events = receipt()
        result = next(e for e in events if e["type"] == "chooser-result" and e["request"] == 3)
        events.remove(result)
        events.insert(next(i for i, e in enumerate(events) if e["type"] == "close"), result)
        for i, event in enumerate(events): event["seq"] = i + 1
        with self.assertRaisesRegex(AssertionError, "pending parent close"):
            self.check(events)

    def test_disposal_must_happen_during_request_four_after_modal_progress(self):
        from desktop_receipts import validate_chooser_lifecycle
        for backend in ["x11", "wayland"]:
            for boundary in ["chooser-open", "chooser-progress", "chooser-result", "chooser-after"]:
                events = receipt(backend)
                disposed = next(e for e in events if e["type"] == "dispose-pending")
                events.remove(disposed)
                index = next(i for i, e in enumerate(events) if e["type"] == boundary and e.get("request") == 4)
                events.insert(index + (boundary in ["chooser-result", "chooser-after"]), disposed)
                for i, event in enumerate(events): event["seq"] = i + 1
                with self.subTest(backend=backend, boundary=boundary), self.assertRaisesRegex(AssertionError, "pending parent disposal"):
                    validate_chooser_lifecycle(events, backend)

    def test_request_four_cannot_start_before_reopened_surface_or_request_three_progress(self):
        for kind in ["surface", "chooser-after"]:
            events = receipt()
            opened = next(e for e in events if e["type"] == "chooser-open" and e["request"] == 4)
            events.remove(opened)
            index = next(i for i, e in enumerate(events) if e["type"] == kind
                         and (e.get("slot") == 1 if kind == "surface" else e.get("request") == 3))
            events.insert(index, opened)
            for i, event in enumerate(events): event["seq"] = i + 1
            with self.subTest(kind=kind), self.assertRaises(AssertionError): self.check(events)

    def test_progress_flag_alone_does_not_prove_timer_promise_and_stdout_progress(self):
        for kind in ["chooser-progress", "chooser-after"]:
            for counter in ["ticks", "jobs", "lines"]:
                events = receipt()
                progress = next(e for e in events if e["type"] == kind and e["request"] == 3)
                previous = next(e for e in events if e["type"] == ("chooser-open" if kind == "chooser-progress" else "chooser-result")
                                and e["request"] == 3)
                progress[counter] = previous[counter]
                with self.subTest(kind=kind, counter=counter), self.assertRaises(AssertionError): self.check(events)

    def test_close_and_reopen_cannot_belong_to_another_session(self):
        for kind, session in [("close", 9), ("reopen", 1), ("chooser-open", 1)]:
            events = receipt()
            target = next(e for e in events if e["type"] == kind and (kind != "chooser-open" or e["request"] == 4))
            target["session"] = session
            with self.subTest(kind=kind), self.assertRaises(AssertionError): self.check(events)

    def test_reused_gdk_address_requires_a_new_native_lifetime(self):
        events = receipt()
        mapped = next(e for e in events if e["type"] == "surface" and e["slot"] == 1)
        mapped["surface"] = "1:2"
        self.check(events)  # An address alone is not a lifetime identity.
        mapped.update(slot=0, session=1)
        with self.assertRaisesRegex(AssertionError, "reopened surface missing"):
            self.check(events)

    def test_each_backend_requires_background_delivery_after_reopen_before_request_four(self):
        from desktop_receipts import validate_chooser_lifecycle
        for backend in ["x11", "wayland"]:
            for kind, counter in [("timer", "ticks"), ("promise", "jobs"), ("stdout", "lines")]:
                for defect in ["missing", "stalled", "old-session"]:
                    events = receipt(backend)
                    closed = next(e for e in events if e["type"] == "close")
                    event = next(e for e in events if e["type"] == kind and e["seq"] > closed["seq"])
                    if defect == "missing": events.remove(event)
                    elif defect == "stalled": event[counter] = closed[counter]
                    else: event["session"] = closed["session"]
                    with self.subTest(backend=backend, kind=kind, defect=defect), self.assertRaisesRegex(AssertionError, "reopened background"):
                        validate_chooser_lifecycle(events, backend)


if __name__ == "__main__": unittest.main()
