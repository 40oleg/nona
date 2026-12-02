"""Display-free service checks, included by the existing hosted desktop glob."""
import contextlib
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
import desktop as desktop_driver
from desktop_accessibility import Trace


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
    def test_cost_counters_round_trip_without_a_completed_phase(self):
        with tempfile.TemporaryDirectory() as directory:
            destination = Path(directory)
            phases = dict(PHASES, **{"2000": "timers.pollNetwork.cost.enter.allocations",
                                     "2001": "timers.pollNetwork.cost.enter.collections"})
            (destination / "controls.service-schema.json").write_text(
                json.dumps(dict(phases=phases)), encoding="utf-8")
            with capture(destination):
                with (destination / "controls.service.bin").open("r+b") as output:
                    output.write(struct.pack("<QQ", 2, 0))
                    output.seek(64)
                    output.write(struct.pack("<QQqq", 100000000, 2000, 501, 123456))
                    output.write(struct.pack("<QQqq", 100000001, 2001, 437, 98123456789))
            result = json.loads((destination / "controls.service.json").read_text(encoding="utf-8"))
            self.assertEqual(result["capture_status"], "captured")
            self.assertEqual([(e["phase"], e["arg"], e["detail"]) for e in result["events"]],
                             [(phases["2000"], 501, 123456), (phases["2001"], 437, 98123456789)])
            self.assertEqual(result["polls"], [])

    def failed_desktop_event(self, destination, *, description="resize to 820x700",
                             diagnostic=True, scheduled=(), exited_at=None,
                             collection_error=None, receipt_error=False, outer_seconds=None,
                             initial_error=None, after_seq=10, teardown_failure=None,
                             log_contents="", read_seconds=0, parse_seconds=0):
        # Real wait/trace/JSONL and a synthetic clock; no display, app or input.
        # The initial predicate would cause a side effect if retried after failure.
        import desktop_accessibility as access
        now = [100.0]
        path = destination / "events.jsonl"
        path.write_text(log_contents, encoding="utf-8")
        pending = list(scheduled)
        checks = []
        error = initial_error if initial_error is not None else TimeoutError(
            "observation deadline awaiting " + description + "; recent accessibility errors: []")
        process = Mock(pid=42)
        status = [None]
        process.poll.side_effect = lambda: status[0] if status[0] is not None else (
            17 if exited_at is not None and now[0] >= exited_at else None)
        process.wait.side_effect = lambda **kwargs: status[0]
        observation = {}
        trace = Trace(destination / "discovery.jsonl")
        original_emit = trace.emit
        sink_failed = False
        def emit(stage, **values):
            nonlocal sink_failed
            if teardown_failure == "discovery" and stage in ["post-failure-event", "driver-failed"]: sink_failed = True
            if sink_failed: raise OSError("persistent discovery sink failure")
            if receipt_error and stage == "post-failure-event":
                raise OSError("receipt write failed")
            original_emit(stage, **values)
        trace.emit = emit
        def sleep(seconds):
            now[0] = round(now[0] + seconds, 6)
            with path.open("a", encoding="utf-8") as output:
                while pending and pending[0][0] <= now[0]:
                    _, event = pending.pop(0)
                    output.write(event if isinstance(event, str) else json.dumps(event, ensure_ascii=False) + "\n")
        def check():
            self.assertLess(now[0], 108, "post-failure predicate retry")
            checks.append(now[0])
            return False
        def pump():
            self.assertLess(now[0], 108, "post-failure GUI pumping")
        real_wait = access.wait
        def wait(*args, **kwargs):
            try: return real_wait(*args, **kwargs)
            except TimeoutError: raise error
        original_open = Path.open
        class SlowLog:
            def __init__(self, stream): self.stream = stream
            def __enter__(self): return self
            def __exit__(self, *args): self.stream.close()
            def read(self, size=-1):
                chunk = self.stream.read(size)
                # Time scales with bytes, so a whole-log read exceeds the cap.
                now[0] += read_seconds * max(1, (len(chunk) + 4095) // 4096)
                return chunk
        def open_log(file, mode="r", *args, **kwargs):
            if file == path and "r" in mode and now[0] >= 108:
                if collection_error is not None: raise collection_error
                return SlowLog(original_open(file, mode, *args, **kwargs))
            return original_open(file, mode, *args, **kwargs)
        original_loads = json.loads
        def loads(line, *args, **kwargs):
            value = original_loads(line, *args, **kwargs)
            if isinstance(value, dict) and "seq" in value: now[0] += parse_seconds
            return value
        original_write = Path.write_text
        def write(file, *args, **kwargs):
            if file.name == teardown_failure:
                raise OSError("artifact write failed: " + file.name)
            return original_write(file, *args, **kwargs)
        def stop(pid, app):
            self.assertIs(app, process)
            self.assertEqual(pid, 42)
            status[0] = -9
        real_observe = desktop_driver.observe_desktop
        def drive_observation(*args, **kwargs):
            # Reach the real failure path without any preceding GUI assertions.
            self.assertEqual(args[1], "application ready")
            return real_observe(check, description, app=process, trace=trace,
                observation=observation, errors=[], service_diagnostic=diagnostic,
                event_path=path, after_seq=after_seq)
        with patch("time.monotonic", side_effect=lambda: now[0]), \
             patch("time.sleep", side_effect=sleep), patch.object(access, "pump", side_effect=pump), \
             patch.object(desktop_driver, "wait", side_effect=wait), \
             patch.object(Path, "open", open_log), patch.object(json, "loads", side_effect=loads):
            with access.budget(outer_seconds) if outer_seconds is not None else contextlib.nullcontext():
                with self.assertRaises(type(error)) as raised:
                    if teardown_failure is None:
                        desktop_driver.observe_desktop(check, description, app=process, trace=trace,
                            observation=observation, errors=[], service_diagnostic=diagnostic,
                            event_path=path, after_seq=after_seq)
                    else:
                        import ctypes
                        libc = Mock()
                        libc.prctl.return_value = 0
                        argv = ["desktop.py", "drive", "--output", str(destination), "--binary", __file__,
                            "--backend", "x11", "--scale", "1"] + (["--service-diagnostic"] if diagnostic else [])
                        with patch.dict(sys.modules, {"pyatspi": Mock()}), \
                             patch.object(desktop_driver, "desktop"), patch.object(desktop_driver, "Trace", return_value=trace), \
                             patch.object(desktop_driver, "observe_desktop", side_effect=drive_observation), \
                             patch.object(desktop_driver.subprocess, "Popen", return_value=process), \
                             patch.object(desktop_driver, "stop_group", side_effect=stop), \
                             patch.object(desktop_driver, "bus_diagnostics"), patch.object(Path, "write_text", write), \
                             patch.object(sys, "argv", argv), patch.object(ctypes, "CDLL", return_value=libc), \
                             patch("signal.signal"), patch("os.umask"):
                            desktop_driver.main()
        self.assertIs(raised.exception, error)
        if teardown_failure is not None:
            self.assertEqual(status[0], -9)
            process.wait.assert_called_once_with(timeout=2)
            self.assertFalse((destination / "DIAGNOSTIC.json").exists())
            if teardown_failure != "FAIL.txt":
                report = (destination / "FAIL.txt").read_text(encoding="utf-8")
                self.assertIn(type(error).__name__ + ": " + str(error), report)
                self.assertNotIn("OSError", report)
        self.assertTrue(checks)
        receipts = [json.loads(line) for line in trace.path.read_text(encoding="utf-8").splitlines()]
        failed = next(r for r in receipts if r["stage"] == "failed")
        self.assertEqual(failed["monotonic_ms"], 108000)
        self.assertIsNone(failed["process_status"])
        self.assertEqual(failed["error"], str(error))
        self.assertEqual(observation["waiting"], description)
        self.assertNotIn("last_observed", observation)
        self.assertFalse((destination / "PASS.json").exists())
        observations = [r["stage"] for r in receipts if r["stage"] in ["awaiting", "failed", "observed"]]
        self.assertEqual(observations, ["awaiting", "failed"])
        return now[0], receipts

    def test_failed_desktop_event_retains_exact_late_event_and_original_phase_end(self):
        for description, detail in [
                ("resize to 820x700", dict(type="resize", width=820, height=700)),
                ("U+1F408 composition commit", dict(type="input", name="Service name", text="gateway🐈"))]:
            with self.subTest(description=description), tempfile.TemporaryDirectory() as directory:
                destination = Path(directory)
                event = dict(seq=13, pid=42, session=1, time=5033, ticks=17, jobs=17, lines=589, **detail)
                # Stale matching event, wrong owner, and wrong event values never satisfy it.
                stale = dict(event, seq=10)
                wrong_owner = dict(event, seq=11, pid=99)
                wrong_value = dict(event, seq=12, **({"width": 821} if detail["type"] == "resize" else {"text": "gateway"}))
                ended, receipts = self.failed_desktop_event(destination, description=description,
                    scheduled=[(108.5, stale), (109, wrong_owner), (109.5, wrong_value), (110, event)])
                self.assertEqual(ended, 110)
                receipt = receipts[-1]
                self.assertEqual(receipt["stage"], "post-failure-event")
                self.assertEqual(receipt["status"], "event")
                self.assertEqual(receipt["event"], event)
                self.assertEqual(receipt["after_seq"], 10)
                self.assertEqual(receipt["failed_monotonic_ms"], 108000)
                self.assertEqual(receipt["monotonic_ms"], 110000)
                self.assertEqual(receipt["elapsed_ms"], 2000)
                self.assertEqual(receipt["deadline_monotonic_ms"], 120000)
                (destination / "desktop.service-schema.json").write_text(json.dumps(dict(phases=PHASES)), encoding="utf-8")
                with capture(destination, stem="desktop", discovery="discovery.jsonl"): records(destination, "desktop")
                result = json.loads((destination / "desktop.service.json").read_text(encoding="utf-8"))
                self.assertEqual([(r["start_ms"], r["end_ms"], r["status"]) for r in result["observations"]],
                                 [(100000, 108000, "failed")])

    def test_failed_desktop_event_missing_is_bounded_and_exit_stops_early(self):
        for exited_at, status, end, code in [(None, "still-missing", 120, None), (109, "app-exit", 109, 17)]:
            with self.subTest(status=status), tempfile.TemporaryDirectory() as directory:
                ended, receipts = self.failed_desktop_event(Path(directory), exited_at=exited_at)
                self.assertEqual(ended, end)
                self.assertEqual(receipts[-1]["status"], status)
                self.assertEqual(receipts[-1]["process_status"], code)
                self.assertEqual(receipts[-1]["elapsed_ms"], (end-108)*1000)
                self.assertIsNone(receipts[-1]["event"])

    def test_failed_desktop_event_respects_outer_budget(self):
        for seconds in [9, 9.013]:
            with self.subTest(seconds=seconds), tempfile.TemporaryDirectory() as directory:
                ended, receipts = self.failed_desktop_event(Path(directory), outer_seconds=seconds)
                self.assertLessEqual(ended, 100+seconds)
                self.assertEqual(receipts[-1]["status"], "collection-error")

    def test_failed_event_reads_large_backlog_incrementally_within_cap(self):
        with tempfile.TemporaryDirectory() as directory:
            # The desired event is beyond 12 chunks of old events. Whole-log
            # reads take over 13 seconds; bounded reads stop before reaching it.
            stale = json.dumps(dict(seq=1, pid=42, type="stdout", text="x" * 100)) + "\n"
            event = dict(seq=11, pid=42, type="resize", width=820, height=700)
            ended, receipts = self.failed_desktop_event(Path(directory), read_seconds=1,
                log_contents=stale * 400 + json.dumps(event) + "\n")
            self.assertEqual(ended, 120)
            self.assertEqual(receipts[-1]["elapsed_ms"], 12000)
            self.assertEqual(receipts[-1]["status"], "still-missing")
            self.assertIsNone(receipts[-1]["event"])

    def test_failed_event_rechecks_local_and_outer_deadlines_after_read_and_parse(self):
        event = json.dumps(dict(seq=11, pid=42, type="resize", width=820, height=700)) + "\n"
        for operation, seconds, outer, status in [
                ("read", 12, None, "still-missing"), ("parse", 12, None, "still-missing"),
                ("read", 1, 9, "collection-error"), ("parse", 1, 9, "collection-error")]:
            with self.subTest(operation=operation, outer=outer), tempfile.TemporaryDirectory() as directory:
                ended, receipts = self.failed_desktop_event(Path(directory), log_contents=event,
                    read_seconds=seconds if operation == "read" else 0,
                    parse_seconds=seconds if operation == "parse" else 0, outer_seconds=outer)
                self.assertEqual(ended, 120 if outer is None else 109)
                self.assertEqual(receipts[-1]["status"], status)
                self.assertIsNone(receipts[-1]["event"])

    def test_failed_event_preserves_partial_writes_and_utf8_across_chunks(self):
        event = dict(seq=11, pid=42, type="input", name="Service name", text="gateway🐈")
        line = json.dumps(event, ensure_ascii=False)
        # Put the four-byte cat across the 4096-byte read boundary.
        prefix = " " * (4094 - line.encode("utf-8").index("🐈".encode("utf-8")))
        for contents, scheduled, expected_end in [
                (prefix + line + "\n", [], 108),
                ("{malformed}\n", [(108.5, line[:-1]), (109, line[-1:] + "\n")], 109)]:
            with self.subTest(partial=bool(scheduled)), tempfile.TemporaryDirectory() as directory:
                ended, receipts = self.failed_desktop_event(Path(directory),
                    description="U+1F408 composition commit", log_contents=contents, scheduled=scheduled)
                self.assertEqual(ended, expected_end)
                self.assertEqual(receipts[-1]["event"], event)

    def test_failed_event_oversize_line_stops_collection_without_replacing_timeout(self):
        with tempfile.TemporaryDirectory() as directory:
            ended, receipts = self.failed_desktop_event(Path(directory), log_contents="x" * 65537)
            self.assertEqual(ended, 108)
            self.assertEqual(receipts[-1]["status"], "collection-error")
            self.assertIsNone(receipts[-1]["event"])

    def test_failed_event_stops_if_app_exits_during_parsing(self):
        with tempfile.TemporaryDirectory() as directory:
            event = dict(seq=11, pid=42, type="resize", width=820, height=700)
            ended, receipts = self.failed_desktop_event(Path(directory), exited_at=109,
                log_contents=json.dumps(event) + "\n", parse_seconds=1)
            self.assertEqual(ended, 109)
            self.assertEqual(receipts[-1]["status"], "app-exit")
            self.assertEqual(receipts[-1]["process_status"], 17)
            self.assertIsNone(receipts[-1]["event"])

    def test_canonical_and_unrelated_wait_failures_do_not_collect(self):
        for diagnostic, description in [(False, "resize to 820x700"), (False, "U+1F408 composition commit"),
                                         (True, "scroll offset 104"), (True, "accessible Service name")]:
            with self.subTest(diagnostic=diagnostic, description=description), tempfile.TemporaryDirectory() as directory:
                ended, receipts = self.failed_desktop_event(Path(directory), diagnostic=diagnostic, description=description)
                self.assertEqual(ended, 108)
                self.assertEqual([r["stage"] for r in receipts], ["awaiting", "failed"])

    def test_ordinary_error_or_absent_sequence_boundary_does_not_collect(self):
        for options in [dict(initial_error=ValueError("predicate failed")),
                        dict(initial_error=TimeoutError("desktop driver terminated")),
                        dict(initial_error=TimeoutError("predicate I/O timed out")),
                        dict(initial_error=AssertionError("owned process exited while awaiting resize to 820x700: 17")),
                        dict(after_seq=None)]:
            with self.subTest(options=options), tempfile.TemporaryDirectory() as directory:
                ended, receipts = self.failed_desktop_event(Path(directory), **options)
                self.assertEqual(ended, 108)
                self.assertEqual([r["stage"] for r in receipts], ["awaiting", "failed"])

    def test_successful_desktop_observation_is_unchanged_in_diagnostic_mode(self):
        for diagnostic in [False, True]:
            with self.subTest(diagnostic=diagnostic), tempfile.TemporaryDirectory() as directory:
                destination = Path(directory)
                trace = Trace(destination / "discovery.jsonl")
                observation = {}
                event = dict(seq=11, type="resize", width=820, height=700)
                result = desktop_driver.observe_desktop(lambda: event, "resize to 820x700",
                    app=SimpleNamespace(pid=42, poll=lambda: None), trace=trace,
                    observation=observation, errors=[], service_diagnostic=diagnostic,
                    event_path=destination / "must-not-read.jsonl", after_seq=10)
                self.assertIs(result, event)
                self.assertIsNone(observation["waiting"])
                self.assertEqual(observation["last_observed"], "resize to 820x700")
                receipts = [json.loads(line) for line in trace.path.read_text(encoding="utf-8").splitlines()]
                self.assertEqual([r["stage"] for r in receipts], ["awaiting", "observed"])

    def test_failed_desktop_event_collection_errors_preserve_original_exception(self):
        for error, receipt_error in [(OSError("JSONL read failed"), False), (KeyboardInterrupt(), False), (None, True)]:
            with self.subTest(error=error, receipt_error=receipt_error), tempfile.TemporaryDirectory() as directory:
                ended, receipts = self.failed_desktop_event(Path(directory), collection_error=error, receipt_error=receipt_error)
                if not receipt_error:
                    self.assertEqual(ended, 108)
                    self.assertEqual(receipts[-1]["status"], "collection-error")
                else:
                    self.assertEqual(ended, 120)
                    self.assertEqual([r["stage"] for r in receipts], ["awaiting", "failed"])

    def test_desktop_teardown_preserves_timeout_when_diagnostic_sinks_fail(self):
        for failure, description in product(
                ["discovery", "desktop.service.json", "observations.json", "input.json", "captures.json", "FAIL.txt"],
                ["resize to 820x700", "U+1F408 composition commit"]):
            with self.subTest(failure=failure, description=description), tempfile.TemporaryDirectory() as directory:
                ended, receipts = self.failed_desktop_event(Path(directory), teardown_failure=failure,
                    description=description, exited_at=109)
                self.assertEqual(ended, 109)
                if failure != "discovery":
                    self.assertEqual(next(r for r in receipts if r["stage"] == "driver-failed")["error"],
                        repr(TimeoutError("observation deadline awaiting " + description + "; recent accessibility errors: []")))

    def test_desktop_teardown_preserves_ordinary_and_canonical_failures(self):
        for diagnostic in [False, True]:
            for failure in ["discovery", "observations.json", "FAIL.txt"]:
                with self.subTest(diagnostic=diagnostic, failure=failure), tempfile.TemporaryDirectory() as directory:
                    ended, receipts = self.failed_desktop_event(Path(directory), diagnostic=diagnostic,
                        initial_error=ValueError("ordinary predicate failure"), teardown_failure=failure)
                    self.assertEqual(ended, 108)
                    self.assertFalse(any(r["stage"] == "post-failure-event" for r in receipts))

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
