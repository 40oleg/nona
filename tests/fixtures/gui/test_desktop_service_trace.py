"""Display-free service checks, included by the existing hosted desktop glob."""
import json
from pathlib import Path
import runpy
import struct
import subprocess
import sys
import tempfile
from itertools import product
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from service_trace import SIZE, capture, decode


PHASES = {str(i): name for i, name in enumerate([
    "native.gui.enter", "native.gui.exit", "native.iteration.enter",
    "native.iteration.exit", "native.sleep.enter", "native.sleep.exit",
    "fixture.background.enter", "fixture.background.exit",
])}


def records(destination):
    # ms: GUI work 100..104; sleep 104..110; managed gap 110..950;
    # second poll killed in a GLib dispatch. Numeric values only.
    events = [(100, 0, 3, 10), (100, 2, 0, 0), (104, 3, 1, 0),
              (104, 4, 6000, 1), (110, 5, 0, 0), (110, 1, 0, 0),
              (120, 6, 0, 0), (940, 7, 0, 0), (950, 0, 3, 0), (950, 2, 0, 0)]
    with (destination / "controls.service.bin").open("r+b") as output:
        output.write(struct.pack("<QQ", len(events), 0))
        output.seek(64)
        for ms, phase, arg, detail in events:
            output.write(struct.pack("<QQqq", int(ms * 1e6), phase, arg, detail))


class ServiceTrace(unittest.TestCase):
    def test_service_only_opportunities_count_towards_wire_service_gaps(self):
        with tempfile.TemporaryDirectory() as directory:
            destination = Path(directory)
            (destination / "controls.service-schema.json").write_text(json.dumps(dict(phases=PHASES)))
            (destination / "controls.discovery.jsonl").write_text(json.dumps(dict(queries=[dict(
                operation="GetAll", started_monotonic_ms=120, elapsed_ms=801, status="error")])) + "\n")
            with capture(destination):
                with (destination / "controls.service.bin").open("r+b") as output:
                    output.write(struct.pack("<QQ", 4, 0))
                    output.seek(64)
                    for ms, phase, arg in [(100, 0, 12), (100, 2, 0), (104, 3, 1), (104, 1, 0)]:
                        output.write(struct.pack("<QQqq", int(ms * 1e6), phase, arg, 0))
            result = json.loads((destination / "controls.service.json").read_text())
            self.assertEqual(result["polls"][0]["operation"], 12)
            self.assertEqual(result["polls"][0]["dispatched"], 1)
            self.assertFalse(result["gaps"], "service-only GTK calls are real service opportunities")

    def test_decodes_gaps_dispatch_sleep_and_interrupted_poll_against_wire_deadline(self):
        with tempfile.TemporaryDirectory() as directory:
            destination = Path(directory)
            (destination / "controls.service-schema.json").write_text(json.dumps(dict(phases=PHASES)))
            (destination / "controls.discovery.jsonl").write_text(json.dumps(dict(queries=[dict(
                operation="GetAll", started_monotonic_ms=120, elapsed_ms=801, status="error")])) + "\n")
            with capture(destination):
                records(destination)
            result = json.loads((destination / "controls.service.json").read_text())
            self.assertEqual(result["polls"][0]["dispatched"], 1)
            self.assertEqual(result["polls"][0]["iteration_ms"], 4)
            self.assertEqual(result["polls"][0]["sleep_ms"], 6)
            self.assertEqual(result["polls"][0]["requested_sleep_us"], 6000)
            self.assertTrue(result["sleeps"][0]["pending_before"])
            self.assertEqual(result["queries"][0]["outside_poll_ms"], 801)
            self.assertEqual(result["queries"][0]["dispatched"], 0)
            self.assertEqual(result["incomplete_iteration_ms"], 950)
            self.assertNotIn("end_ms", result["incomplete_native"])

    def test_interrupted_dispatch_is_correlated_as_unfinished_not_idle(self):
        with tempfile.TemporaryDirectory() as directory:
            destination = Path(directory)
            (destination / "controls.service-schema.json").write_text(json.dumps(dict(phases=PHASES)))
            (destination / "controls.discovery.jsonl").write_text("\n".join(map(json.dumps, [
                dict(queries=[dict(operation="GetAll", started_monotonic_ms=950, elapsed_ms=801, status="error")]),
                dict(stage="cleanup", monotonic_ms=1751, process_status=None),
            ])))
            with capture(destination):
                records(destination)
            result = json.loads((destination / "controls.service.json").read_text())
            query = result["queries"][0]
            self.assertEqual(query["unfinished_iteration_ms"], 801)
            self.assertEqual(query["outside_poll_ms"], 0)
            self.assertEqual(query["zero_budget_polls"], 1)
            # A full capture may end at an arbitrary phase. Later time is unknown.
            with (destination / "controls.service.bin").open("r+b") as output:
                output.seek(8)
                output.write(struct.pack("<Q", 1))
            truncated = decode(destination)
            self.assertEqual(truncated["capture_status"], "truncated")
            self.assertEqual(truncated["queries"][0]["unfinished_iteration_ms"], 0)
            self.assertEqual(truncated["observed_end_ms"], 950)

    def test_no_gui_poll_failure_counts_observed_gap_and_stops_at_overflow(self):
        for dropped in [0, 1]:
            with self.subTest(dropped=dropped), tempfile.TemporaryDirectory() as directory:
                destination = Path(directory)
                (destination / "controls.service-schema.json").write_text(json.dumps(dict(phases=PHASES)))
                (destination / "controls.discovery.jsonl").write_text("\n".join(map(json.dumps, [
                    dict(queries=[dict(operation="GetAll", started_monotonic_ms=120, elapsed_ms=801, status="error")]),
                    dict(stage="cleanup", monotonic_ms=921, process_status=None),
                ])))
                with self.assertRaisesRegex(TimeoutError, "no GUI poll"), capture(destination):
                    with (destination / "controls.service.bin").open("r+b") as output:
                        output.write(struct.pack("<QQ", 2, dropped))
                        output.seek(64)
                        for ms, phase in [(100, 6), (500, 7)]:
                            output.write(struct.pack("<QQqq", int(ms * 1e6), phase, 0, 0))
                    raise TimeoutError("no GUI poll")
                result = json.loads((destination / "controls.service.json").read_text())
                end = 500 if dropped else 921
                self.assertEqual(result["capture_status"], "truncated" if dropped else "captured")
                self.assertEqual(result["observed_end_ms"], end)
                self.assertEqual(result["gaps"], [dict(start_ms=100, end_ms=end,
                                                     elapsed_ms=end-100, initial=True, final=True)])
                self.assertEqual(result["queries"][0]["outside_poll_ms"], end-120)
                self.assertEqual(result["queries"][0]["polls"], 0)

    def test_actual_driver_decodes_after_normal_cleanup_and_forced_kill(self):
        for diagnostic, failing in product([False, True], repeat=2):
            with self.subTest(diagnostic=diagnostic, failing=failing), tempfile.TemporaryDirectory() as directory:
                destination = Path(directory)
                (destination / "controls.service-schema.json").write_text(json.dumps(dict(phases=PHASES)))
                node = Mock()
                node.queryEditableText.return_value.setTextContents.return_value = True
                node.queryComponent.return_value.getExtents.return_value = SimpleNamespace(x=0,y=0,width=400,height=340)
                node.queryAction.return_value.doAction.return_value = True
                access = Mock()
                access.assert_text = Mock()
                access.wait.side_effect = TimeoutError("forced lookup failure") if failing else lambda *a, **k: node
                access.walk.return_value = []
                access.x11_point.return_value = (1, 1)
                app = Mock(pid=42)
                status = [None if failing else 0]
                app.poll.side_effect = lambda: status[0]
                def killed():
                    status[0] = -9
                app.kill.side_effect = killed
                if failing:
                    app.wait.side_effect = [subprocess.TimeoutExpired("probe", 2), -9]
                else:
                    app.wait.return_value = 0
                def launch(*args, **kwargs):
                    if diagnostic: records(destination)
                    # The real driver still evaluates its final lifecycle checks.
                    kwargs["stdout"].write("progress true true true\nnormal exit\nparent-disposed\ndisposed-events 0\n")
                    kwargs["stdout"].flush()
                    return app
                def command(args, **kwargs):
                    return b"WIDTH=400\nHEIGHT=340\n" if "getwindowgeometry" in args else b"1\n"
                def decode_after_cleanup(path):
                    self.assertTrue(app.wait.called)
                    if failing:
                        self.assertEqual(status[0], -9)
                        self.assertEqual(app.wait.call_count, 2)
                    return decode(path)
                with patch.dict(sys.modules, {"pyatspi": Mock(), "desktop_accessibility": access}), \
                     patch.object(sys, "argv", ["drive-controls.py", "probe", str(destination)] + (["--service-diagnostic"] if diagnostic else [])), \
                     patch.dict("os.environ", {"GDK_BACKEND": "wayland"}), \
                     patch("subprocess.Popen", side_effect=launch), \
                     patch("subprocess.check_output", side_effect=command), \
                     patch("subprocess.run"), patch("signal.signal"), patch("os.killpg", create=True), \
                     patch("service_trace.decode", side_effect=decode_after_cleanup):
                    if failing:
                        with self.assertRaisesRegex(AssertionError, "forced lookup failure"):
                            runpy.run_path(str(Path(__file__).with_name("drive-controls.py")))
                        app.kill.assert_called_once()
                    else:
                        runpy.run_path(str(Path(__file__).with_name("drive-controls.py")))
                        app.kill.assert_not_called()
                if diagnostic:
                    result = json.loads((destination / "controls.service.json").read_text())
                    self.assertEqual(result["count"], 10)
                    self.assertEqual(result["incomplete_native"]["budget_ms"], 0)
                    self.assertEqual((destination / "controls.service.bin").stat().st_size, SIZE)
                else:
                    self.assertFalse((destination / "controls.service.bin").exists())
                    self.assertFalse((destination / "controls.service.json").exists())


if __name__ == "__main__":
    unittest.main()
