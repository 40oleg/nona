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


def records(destination, stem="controls"):
    # ms: GUI work 100..104; sleep 104..110; managed gap 110..950;
    # second poll killed in a GLib dispatch. Numeric values only.
    events = [(100, 0, 3, 10), (100, 2, 0, 0), (104, 3, 1, 0),
              (104, 4, 6000, 1), (110, 5, 0, 0), (110, 1, 0, 0),
              (120, 6, 0, 0), (940, 7, 0, 0), (950, 0, 3, 0), (950, 2, 0, 0)]
    with (destination / (stem + ".service.bin")).open("r+b") as output:
        output.write(struct.pack("<QQ", len(events), 0))
        output.seek(64)
        for ms, phase, arg, detail in events:
            output.write(struct.pack("<QQqq", int(ms * 1e6), phase, arg, detail))


class ServiceTrace(unittest.TestCase):
    def mock_initial_snapshot(self, access, node):
        # Substitute a complete startup result at the external AT-SPI boundary;
        # the wire-driver tests exercise real snapshot traversal and stale hints.
        import desktop_accessibility as real_access
        node.path, node.app = "/entry", SimpleNamespace(bus_name=":1.42")
        node.application = SimpleNamespace(path="/root", app=node.app)
        node.scope = node.application
        access.reference = real_access.reference
        access.wire_node.side_effect = lambda *args: node
        access.write_snapshot.return_value = dict(complete=True, tree=[
            dict(reference=[":1.42", path], name=name, role=role,
                 parent=dict(reference=[":1.42", "/root"]))
            for path, name, role in [("/entry", "Service name", "text"),
                                     ("/run", "Run service", "push button"),
                                     ("/enabled", "Enabled", "check box"),
                                     ("/choose", "Choose folder", "push button")]])

    def test_actual_desktop_trace_uses_its_discovery_and_retains_first_query_failure(self):
        with tempfile.TemporaryDirectory() as directory:
            destination = Path(directory)
            (destination / "desktop.service-schema.json").write_text(json.dumps(dict(phases=PHASES)))
            (destination / "discovery.jsonl").write_text(json.dumps(dict(queries=[dict(
                operation="GetAll", started_monotonic_ms=110, elapsed_ms=802, status="error")])) + "\n")
            with capture(destination, stem="desktop", discovery="discovery.jsonl"):
                records(destination, "desktop")
            result = json.loads((destination / "desktop.service.json").read_text())
            self.assertEqual(result["queries"][0]["outside_poll_ms"], 802)
            self.assertEqual(result["queries"][0]["status"], "error")
            self.assertFalse((destination / "controls.service.json").exists())

    def test_decodes_utf8_discovery_without_the_os_codepage(self):
        with tempfile.TemporaryDirectory() as directory:
            destination = Path(directory)
            (destination / "controls.service-schema.json").write_text(json.dumps(dict(phases=PHASES)), encoding="utf-8")
            description = "committed 日本語 e\u0301 🐈"
            (destination / "controls.discovery.jsonl").write_text("\n".join(
                json.dumps(dict(stage=stage, description=description, monotonic_ms=at), ensure_ascii=False)
                for stage, at in [("awaiting", 110), ("failed", 8110)]
            ), encoding="utf-8")
            with capture(destination): records(destination)
            result = json.loads((destination / "controls.service.json").read_text(encoding="utf-8"))
            self.assertNotIn("decode_error", result)
            self.assertEqual(result["observations"][0]["description"], description)

    def test_empty_input_wait_correlates_its_own_eight_seconds_not_post_failure_cleanup(self):
        with tempfile.TemporaryDirectory() as directory:
            destination = Path(directory)
            (destination / "controls.service-schema.json").write_text(json.dumps(dict(phases=PHASES)), encoding="utf-8")
            (destination / "controls.discovery.jsonl").write_text("\n".join(map(json.dumps, [
                dict(stage="awaiting", description="empty committed entry before IM composition", monotonic_ms=110),
                dict(stage="failed", description="empty committed entry before IM composition", monotonic_ms=8110),
                dict(stage="cleanup", monotonic_ms=9110, process_status=None),
            ])), encoding="utf-8")
            with capture(destination): records(destination)
            result = json.loads((destination / "controls.service.json").read_text(encoding="utf-8"))
            self.assertEqual(len(result.get("observations", [])), 1)
            wait = result["observations"][0]
            self.assertEqual((wait["start_ms"], wait["end_ms"], wait["status"]), (110, 8110, "failed"))
            self.assertEqual(wait["outside_poll_ms"], 840)
            self.assertEqual(wait["unfinished_iteration_ms"], 7160)

    def test_diagnostic_clear_retains_live_text_and_failure_progress_without_retry(self):
        # Execute the real X11 driver up to the observed clear failure. Only
        # external processes/AT-SPI are substituted; no native pass is claimed.
        for diagnostic, (prior, broken_probe) in product([False, True], [("", False), ("日本語 e\u0301 🐈", False), ("日本語 e\u0301 🐈", True)]):
            with self.subTest(diagnostic=diagnostic, prior=prior, broken_probe=broken_probe), tempfile.TemporaryDirectory() as directory:
                destination = Path(directory)
                (destination / "controls.service-schema.json").write_text(json.dumps(dict(phases=PHASES)), encoding="utf-8")
                current = ["initial"]
                node = Mock(path="/entry", app=SimpleNamespace(bus_name=":1.42"))
                node.queryComponent.return_value.getExtents.return_value = SimpleNamespace(x=0, y=0, width=400, height=340)
                node.queryText.side_effect = lambda: SimpleNamespace(characterCount=len(current[0]), getText=lambda a, b: current[0][a:b])
                if broken_probe: node.queryText.side_effect = RuntimeError("text probe failed")
                def edit(value):
                    current[0] = value
                    return True
                node.queryEditableText.return_value.setTextContents.side_effect = edit
                import desktop_accessibility as real_access
                access = Mock()
                self.mock_initial_snapshot(access, node)
                access.assert_text = Mock(side_effect=lambda node, expected, observations, stage: observations.append(dict(actual=expected)))
                for name in ["budget", "query", "recording_queries", "timestamp", "reference", "Trace"]:
                    setattr(access, name, getattr(real_access, name))
                def observe(check, *, description, **kwargs):
                    self.assertEqual(kwargs["seconds"], 60 if description == "application ready" else 8)
                    if description == "consumed Control+s application shortcut": current[0] = prior
                    if description == "empty committed entry before IM composition":
                        raise TimeoutError("observation deadline awaiting " + description)
                    return node
                access.wait.side_effect = observe
                access.x11_point.return_value = (1, 1)
                access.x11_click = real_access.x11_click
                app = Mock(pid=42)
                app.poll.return_value = None
                app.wait.return_value = -15
                def launch(*args, **kwargs):
                    kwargs["stdout"].write("input 日本語 e\u0301 🐈\nshortcut\nredraw-end 67 181\n")
                    kwargs["stdout"].flush()
                    return app
                def command(args, **kwargs):
                    if Path(args[2]).name == "x11_pointer.py":
                        geometry = dict(WINDOW=1, X=0, Y=0, SCREEN=0, WIDTH=400, HEIGHT=340)
                        value = json.dumps(geometry if args[3] == "geometry" else dict(
                            screen=0, point=[1, 1], root=100, child=1, path=[100, 1], same_screen=True,
                            client_geometry=geometry, window_point=[1, 1]))
                    elif "getwindowgeometry" in args: value = "WINDOW=1\nX=0\nY=0\nSCREEN=0\nWIDTH=400\nHEIGHT=340\n"
                    elif "getwindowpid" in args: value = "42\n"
                    elif "getwindowname" in args: value = "Nona controls probe\n"
                    elif "getmouselocation" in args: value = "X=1\nY=1\nSCREEN=0\nWINDOW=1\n"
                    else: value = "1\n"
                    return value.encode()
                with patch.dict(sys.modules, {"pyatspi": Mock(), "desktop_accessibility": access}), \
                     patch.object(sys, "argv", ["drive-controls.py", "probe", str(destination)] + (["--service-diagnostic"] if diagnostic else [])), \
                     patch.dict("os.environ", {"GDK_BACKEND": "x11"}), \
                     patch("subprocess.Popen", side_effect=launch), patch("subprocess.check_output", side_effect=command), \
                     patch("subprocess.run", side_effect=lambda args, **kwargs: SimpleNamespace(stdout=command(args).decode())), patch("signal.signal"), patch("os.killpg", create=True):
                    with self.assertRaisesRegex(AssertionError, "empty committed entry"):
                        runpy.run_path(str(Path(__file__).with_name("drive-controls.py")))
                receipts = [json.loads(line) for line in (destination / "controls.discovery.jsonl").read_text(encoding="utf-8").splitlines()]
                edits = [r for r in receipts if r["stage"] == "edit-text"]
                clear = [r for r in edits if r["edit"] == "before IM composition"]
                if diagnostic:
                    self.assertEqual([r["edge"] for r in clear], ["before", "returned", "after", "failure"])
                    if broken_probe:
                        self.assertEqual(clear[0]["error"], "text probe failed")
                        self.assertEqual(clear[2]["error"], "text probe failed")
                        self.assertNotIn("actual", clear[2])
                    else:
                        self.assertEqual(clear[0]["actual"], prior)
                        self.assertEqual(clear[2]["actual"], "")
                    self.assertEqual(clear[1]["accepted"], True)
                    self.assertEqual(clear[0]["reference"], [":1.42", "/entry"])
                else:
                    self.assertEqual(edits, [])
                    node.queryText.assert_not_called()
                    self.assertFalse((destination / "controls.service.bin").exists())
                stdout = (destination / "controls.stdout.txt").read_text(encoding="utf-8")
                self.assertIn("input 日本語 e\u0301 🐈", stdout)
                inputs = json.loads((destination / "controls.input.json").read_text(encoding="utf-8"))
                self.assertEqual(inputs["text_observations"][1]["actual"], "日本語 e\u0301 🐈")
                self.assertEqual(node.queryEditableText.return_value.setTextContents.call_count, 2)
                failure = next(r for r in receipts if r["stage"] == "driver-failed")
                self.assertIn("redraw-end 67", failure["stdout_tail"])
                self.assertIn("input 日本語", failure["stdout_tail"])
                self.assertEqual(receipts[-1]["stage"], "reaped")
                self.assertEqual(receipts[-1]["process_status"], -15)

    def test_service_only_opportunities_count_towards_wire_service_gaps(self):
        with tempfile.TemporaryDirectory() as directory:
            destination = Path(directory)
            (destination / "controls.service-schema.json").write_text(json.dumps(dict(phases=PHASES)), encoding="utf-8")
            (destination / "controls.discovery.jsonl").write_text(json.dumps(dict(queries=[dict(
                operation="GetAll", started_monotonic_ms=120, elapsed_ms=801, status="error")])) + "\n", encoding="utf-8")
            with capture(destination):
                with (destination / "controls.service.bin").open("r+b") as output:
                    output.write(struct.pack("<QQ", 4, 0))
                    output.seek(64)
                    for ms, phase, arg in [(100, 0, 12), (100, 2, 0), (104, 3, 1), (104, 1, 0)]:
                        output.write(struct.pack("<QQqq", int(ms * 1e6), phase, arg, 0))
            result = json.loads((destination / "controls.service.json").read_text(encoding="utf-8"))
            self.assertEqual(result["polls"][0]["operation"], 12)
            self.assertEqual(result["polls"][0]["dispatched"], 1)
            self.assertFalse(result["gaps"], "service-only GTK calls are real service opportunities")

    def test_decodes_gaps_dispatch_sleep_and_interrupted_poll_against_wire_deadline(self):
        with tempfile.TemporaryDirectory() as directory:
            destination = Path(directory)
            (destination / "controls.service-schema.json").write_text(json.dumps(dict(phases=PHASES)), encoding="utf-8")
            (destination / "controls.discovery.jsonl").write_text(json.dumps(dict(queries=[dict(
                operation="GetAll", started_monotonic_ms=120, elapsed_ms=801, status="error")])) + "\n", encoding="utf-8")
            with capture(destination):
                records(destination)
            result = json.loads((destination / "controls.service.json").read_text(encoding="utf-8"))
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
            (destination / "controls.service-schema.json").write_text(json.dumps(dict(phases=PHASES)), encoding="utf-8")
            (destination / "controls.discovery.jsonl").write_text("\n".join(map(json.dumps, [
                dict(queries=[dict(operation="GetAll", started_monotonic_ms=950, elapsed_ms=801, status="error")]),
                dict(stage="cleanup", monotonic_ms=1751, process_status=None),
            ])), encoding="utf-8")
            with capture(destination):
                records(destination)
            result = json.loads((destination / "controls.service.json").read_text(encoding="utf-8"))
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
                (destination / "controls.service-schema.json").write_text(json.dumps(dict(phases=PHASES)), encoding="utf-8")
                (destination / "controls.discovery.jsonl").write_text("\n".join(map(json.dumps, [
                    dict(queries=[dict(operation="GetAll", started_monotonic_ms=120, elapsed_ms=801, status="error")]),
                    dict(stage="cleanup", monotonic_ms=921, process_status=None),
                ])), encoding="utf-8")
                with self.assertRaisesRegex(TimeoutError, "no GUI poll"), capture(destination):
                    with (destination / "controls.service.bin").open("r+b") as output:
                        output.write(struct.pack("<QQ", 2, dropped))
                        output.seek(64)
                        for ms, phase in [(100, 6), (500, 7)]:
                            output.write(struct.pack("<QQqq", int(ms * 1e6), phase, 0, 0))
                    raise TimeoutError("no GUI poll")
                result = json.loads((destination / "controls.service.json").read_text(encoding="utf-8"))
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
                (destination / "controls.service-schema.json").write_text(json.dumps(dict(phases=PHASES)), encoding="utf-8")
                node = Mock()
                node.queryEditableText.return_value.setTextContents.return_value = True
                node.queryComponent.return_value.getExtents.return_value = SimpleNamespace(x=0,y=0,width=400,height=340)
                node.queryAction.return_value.doAction.return_value = True
                access = Mock()
                self.mock_initial_snapshot(access, node)
                access.assert_text = Mock()
                access.wait.side_effect = TimeoutError("forced lookup failure") if failing else lambda *a, **k: node
                access.walk.return_value = []
                access.x11_point.return_value = (1, 1)
                import desktop_accessibility as real_access
                access.x11_click = real_access.x11_click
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
                    if Path(args[2]).name == "x11_pointer.py":
                        geometry = dict(WINDOW=1, X=0, Y=0, SCREEN=0, WIDTH=400, HEIGHT=340)
                        value = json.dumps(geometry if args[3] == "geometry" else dict(
                            screen=0, point=[1, 1], root=100, child=1, path=[100, 1], same_screen=True,
                            client_geometry=geometry, window_point=[1, 1]))
                    elif "getwindowgeometry" in args: value = "WINDOW=1\nX=0\nY=0\nSCREEN=0\nWIDTH=400\nHEIGHT=340\n"
                    elif "getwindowpid" in args: value = "42\n"
                    elif "getwindowname" in args: value = "Nona controls probe\n"
                    elif "getmouselocation" in args: value = "X=1\nY=1\nSCREEN=0\nWINDOW=1\n"
                    else: value = "1\n"
                    return value.encode()
                def decode_after_cleanup(path, *args):
                    self.assertTrue(app.wait.called)
                    if failing:
                        self.assertEqual(status[0], -9)
                        self.assertEqual(app.wait.call_count, 2)
                    return decode(path, *args)
                with patch.dict(sys.modules, {"pyatspi": Mock(), "desktop_accessibility": access}), \
                     patch.object(sys, "argv", ["drive-controls.py", "probe", str(destination)] + (["--service-diagnostic"] if diagnostic else [])), \
                     patch.dict("os.environ", {"GDK_BACKEND": "wayland"}), \
                     patch("subprocess.Popen", side_effect=launch), \
                     patch("subprocess.check_output", side_effect=command), \
                     patch("subprocess.run", side_effect=lambda args, **kwargs: SimpleNamespace(stdout=command(args).decode())), patch("signal.signal"), patch("os.killpg", create=True), \
                     patch("service_trace.decode", side_effect=decode_after_cleanup):
                    if failing:
                        with self.assertRaisesRegex(AssertionError, "forced lookup failure"):
                            runpy.run_path(str(Path(__file__).with_name("drive-controls.py")))
                        app.kill.assert_called_once()
                    else:
                        runpy.run_path(str(Path(__file__).with_name("drive-controls.py")))
                        app.kill.assert_not_called()
                if diagnostic:
                    result = json.loads((destination / "controls.service.json").read_text(encoding="utf-8"))
                    self.assertNotIn("decode_error", result, result)
                    self.assertEqual(result["count"], 10)
                    self.assertEqual(result["incomplete_native"]["budget_ms"], 0)
                    self.assertEqual((destination / "controls.service.bin").stat().st_size, SIZE)
                else:
                    node.queryText.assert_not_called()
                    self.assertFalse((destination / "controls.service.bin").exists())
                    self.assertFalse((destination / "controls.service.json").exists())


if __name__ == "__main__":
    unittest.main()
