"""Display-free diagnostic isolation, deadline admission and lifecycle evidence."""
import json
from contextlib import contextmanager, nullcontext
from pathlib import Path
import re
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import desktop_lifecycle as diagnostic
import desktop
from test_desktop_receipts import receipt


def reaped_groups(backend="x11"):
    return dict(application=False, driver=False, display=False,
                **{"window-manager": False if backend == "x11" else "not-started"})


class Diagnostic(unittest.TestCase):
    def test_canonical_entrypoints_clear_leaked_token_before_launch_or_drive(self):
        for mode in ["launch", "drive"]:
            env = dict(NONA_GUI_LIFECYCLE_DIAGNOSTIC="x11-1-forced")
            with patch.dict(desktop.os.environ, env, clear=True), \
                 patch("sys.argv", ["desktop.py", mode, "--backend", "x11", "--scale", "1", "--binary", "desktop", "--output", "work/canonical"]), \
                 patch("ctypes.CDLL") as libc, patch.object(desktop.signal, "signal"), \
                 patch.object(desktop, mode) as entry, patch.object(desktop.os, "umask"):
                libc.return_value.prctl.return_value = 0
                def inspect(args):
                    self.assertFalse(args.lifecycle_diagnostic)
                    self.assertNotIn(diagnostic.TOKEN, desktop.os.environ)
                    self.assertEqual(desktop.os.environ["NONA_GUI_ACCEPTANCE"], "1")
                entry.side_effect = inspect
                desktop.main()
                entry.assert_called_once()

    def test_canonical_environment_discards_leaked_diagnostic_token(self):
        inherited = dict(NONA_GUI_LIFECYCLE_DIAGNOSTIC="x11-1-forced", NONA_GUI_ACCEPTANCE="0", NONA_GUI_CANONICAL_GC="linux-x64-forced")
        self.assertEqual(diagnostic.environment(False, inherited), dict(NONA_GUI_ACCEPTANCE="1"))
        self.assertEqual(diagnostic.environment(True, inherited)["NONA_GUI_LIFECYCLE_DIAGNOSTIC"], "x11-1-forced")
        self.assertNotIn("NONA_GUI_CANONICAL_GC", diagnostic.environment(True, inherited))
        self.assertEqual(inherited["NONA_GUI_ACCEPTANCE"], "0")

    def canonical(self, destination, *, error=None, status=None, ready=True, watchdog=False, native=True,
                  backend="x11", scale=1, live_scale=False, ordinary=False, foreign=False, surface_changes=None, build="production", fault=None, confirmed=True, budget=180000):
        binary = destination.parent / "desktop"
        binary.write_bytes(b"production forced ELF fixture")
        (binary.with_name("compiler.json")).write_text(json.dumps(dict(target="linux-x64", gcStress=not ordinary,
            images=dict(desktop=dict(sha256=diagnostic.sha256(binary), build="production", allocation_fault=None)))))
        (destination / "image.json").write_text(json.dumps(dict(sha256=diagnostic.sha256(binary), build=build, allocation_fault=fault,
            mode="forced-canonical", deadlines_seconds=dict(action=8, ready=60, application=180, outer=255))))
        events = [dict(type="ready", pid=42, time=0, lifecycleArmedAtMs=0, lifecycleBudgetMs=budget, lifecycleMode="forced-canonical")] if ready else []
        if native:
            events += [dict(type="surface", pid=42, mapped=True, width=760, height=650, scaleFactor=scale,
                           backend="GdkX11Display" if backend == "x11" else "GdkWaylandDisplay",
                           complete=True, presentationTime=100), dict(type="state", pid=42)]
            events[-2].update(surface_changes or {})
        if watchdog: events.append(dict(type="deadline", pid=42, time=180000))
        if foreign: events[-1]["pid"] = 99
        diagnostic.record_deadline(destination, binary, error or TimeoutError(
            "observation deadline awaiting chooser result 2; recent accessibility errors: []"),
            events, dict(waiting="chooser result 2"), SimpleNamespace(pid=42, poll=lambda: status),
            backend=backend, scale=scale, live_scale=live_scale)
        diagnostic.confirm_driver_cleanup(destination, error or TimeoutError("controlled application deadline"))
        if confirmed and (destination / "APPLICATION-DEADLINE.json").exists():
            result = json.loads((destination / "APPLICATION-DEADLINE.json").read_text())
            result["launcher_confirmed"] = True
            (destination / "APPLICATION-DEADLINE.json").write_text(json.dumps(result))
        return binary

    def test_launcher_needs_positive_driver_cleanup_and_cannot_confirm_failed_cleanup(self):
        for cleaned in [False, True]:
            with self.subTest(cleaned=cleaned), tempfile.TemporaryDirectory() as directory:
                destination = Path(directory) / "canonical"
                destination.mkdir()
                binary = self.canonical(destination, confirmed=False)
                path = destination / "APPLICATION-DEADLINE.json"
                result = json.loads(path.read_text())
                result.pop("driver_cleanup_confirmed", None)
                path.write_text(json.dumps(result))
                error = TimeoutError("application observation deadline")
                error.desktop_cleanup_failed = not cleaned
                diagnostic.confirm_driver_cleanup(destination, error)
                diagnostic.confirm_deadline(destination)
                self.assertEqual(diagnostic.eligible(destination, binary, "x11", 1, False), cleaned)

    def test_main_does_not_confirm_a_canonical_failure_whose_launcher_cleanup_failed(self):
        for failed in [False, True]:
            with self.subTest(failed=failed), tempfile.TemporaryDirectory() as directory:
                destination = Path(directory) / "canonical"
                destination.mkdir()
                binary = self.canonical(destination, confirmed=False)
                error = diagnostic.CanonicalApplicationDeadline("original desktop failure")
                error.desktop_cleanup_failed = failed
                with patch.object(sys, "argv", ["desktop.py", "launch", "--backend", "x11", "--scale", "1", "--binary", str(binary), "--output", str(destination)]), \
                     patch("ctypes.CDLL") as libc, patch.object(desktop.signal, "signal"), \
                     patch.object(desktop.os, "umask"), patch.object(desktop, "launch", side_effect=error):
                    libc.return_value.prctl.return_value = 0
                    with self.assertRaises(diagnostic.CanonicalApplicationDeadline) as raised: desktop.main()
                self.assertIs(raised.exception, error)
                self.assertEqual(diagnostic.eligible(destination, binary, "x11", 1, False), not failed)

    def test_only_owned_post_ready_application_deadline_admits_followup(self):
        cases = [(dict(), True), (dict(status=91, watchdog=True, error=AssertionError("owned process exited while awaiting chooser result 2: 91")), True),
                 (dict(watchdog=True, error=RuntimeError("control disposed during watchdog drain")), False),
                 (dict(watchdog=True, error=AssertionError("unrelated assertion")), False),
                 (dict(status=17, watchdog=True), False),
                 (dict(ready=False), False), (dict(status=17), False),
                 (dict(error=TimeoutError("desktop driver terminated")), False),
                 (dict(native=False), False), (dict(native=False, watchdog=True), False),
                 (dict(ordinary=True), False), (dict(foreign=True), False), (dict(budget=80000), False), (dict(budget=240000), False),
                 (dict(build="service-diagnostic"), False), (dict(fault="input-move"), False),
                 (dict(surface_changes=dict(backend="GdkWaylandDisplay")), False),
                 (dict(surface_changes=dict(scaleFactor=2)), False),
                 (dict(confirmed=False), False),
                 (dict(error=OSError("D-Bus setup failed")), False)]
        for options, expected in cases:
            with self.subTest(options=options), tempfile.TemporaryDirectory() as directory:
                destination = Path(directory) / "canonical"
                destination.mkdir()
                binary = self.canonical(destination, **options)
                self.assertEqual(diagnostic.eligible(destination, binary, "x11", 1, False), expected)
                if expected:
                    (destination / "PASS.json").write_text("{}")
                    self.assertFalse(diagnostic.eligible(destination, binary, "x11", 1, False))
                    (destination / "PASS.json").unlink()
                    binary.write_bytes(b"different ELF")
                    self.assertFalse(diagnostic.eligible(destination, binary, "x11", 1, False))

    def test_deadline_identity_must_match_backend_initial_scale_live_setting_and_binary(self):
        for backend, scale, live in [("x11", 1, False), ("x11", 2, False), ("wayland", 1, True), ("wayland", 2, False)]:
            with self.subTest(backend=backend, scale=scale), tempfile.TemporaryDirectory() as directory:
                canonical = Path(directory) / "canonical"
                canonical.mkdir()
                binary = self.canonical(canonical, backend=backend, scale=scale, live_scale=live)
                evidence = json.loads((canonical / "APPLICATION-DEADLINE.json").read_text())
                self.assertEqual((evidence["backend"], evidence["scale"], evidence["live_scale"]), (backend, scale, live))
                self.assertTrue(diagnostic.eligible(canonical, binary, backend, scale, live))
                for wanted in [("wayland" if backend == "x11" else "x11", scale, live),
                               (backend, 3-scale, live), (backend, scale, not live)]:
                    self.assertFalse(diagnostic.eligible(canonical, binary, *wanted))
                image = json.loads((canonical / "image.json").read_text())
                (canonical / "image.json").write_text(json.dumps(dict(image, sha256="f"*64)))
                self.assertFalse(diagnostic.eligible(canonical, binary, backend, scale, live))

    def test_all_four_matching_forced_rows_can_launch_the_same_production_image(self):
        for backend, scale, live in [("x11", 1, False), ("x11", 2, False), ("wayland", 1, True), ("wayland", 2, False)]:
            with self.subTest(backend=backend, scale=scale), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                canonical = root / "canonical"
                canonical.mkdir()
                binary = self.canonical(canonical, backend=backend, scale=scale, live_scale=live)
                args = SimpleNamespace(lifecycle_diagnostic=True, canonical_output=str(canonical),
                    output=str(root / "diagnostic"), binary=str(binary), backend=backend, scale=scale,
                    live_scale=live, allocation_negatives=False, expect_allocation_failure=None, service_diagnostic=False)
                diagnostic.check_invocation(args, dict(GITHUB_ACTIONS="true", RUNNER_ENVIRONMENT="github-hosted"))

    def test_workflow_admission_cli_requires_the_matching_matrix_identity(self):
        for backend, scale, live in [("x11", 1, False), ("x11", 2, False), ("wayland", 1, True), ("wayland", 2, False)]:
            with self.subTest(backend=backend, scale=scale), tempfile.TemporaryDirectory() as directory:
                canonical = Path(directory) / "canonical"
                canonical.mkdir()
                binary = self.canonical(canonical, backend=backend, scale=scale, live_scale=live)
                command = [sys.executable, "-B", diagnostic.__file__, str(canonical), str(binary), "--backend", backend, "--scale", str(scale)]
                if live: command.append("--live-scale")
                self.assertEqual(subprocess.run(command, capture_output=True, timeout=5).returncode, 0)
                command[command.index("--scale")+1] = str(3-scale)
                self.assertEqual(subprocess.run(command, capture_output=True, timeout=5).returncode, 1)

    def test_launcher_must_reap_failed_driver_with_live_display_and_manager_and_clean_teardown(self):
        desktop.ROOT.joinpath("work").mkdir(exist_ok=True)
        for status, display_status, manager_status, cleanup_fails, timed_out, deadline, expected in [
                (1, None, None, False, False, True, True), (2, None, None, False, False, True, False),
                (1, 17, None, False, False, True, False), (1, None, 17, False, False, True, False),
                (1, None, None, True, False, True, False), (1, None, None, False, True, True, False),
                (1, None, None, False, False, False, False)]:
            with self.subTest(status=status, display_status=display_status, manager_status=manager_status, cleanup_fails=cleanup_fails, timed_out=timed_out), \
                 tempfile.TemporaryDirectory(dir=desktop.ROOT / "work") as directory:
                root = Path(directory)
                canonical = root / "canonical"
                canonical.mkdir()
                binary = self.canonical(canonical)  # Stale earlier deadline must not admit this attempt.
                @contextmanager
                def owned(command, **kwargs):
                    if command[0] == "dbus-run-session":
                        def wait(timeout):
                            if timed_out: raise subprocess.TimeoutExpired(command, timeout)
                            if deadline: self.canonical(canonical, confirmed=False)
                            return status
                        yield SimpleNamespace(pid=42, wait=wait, returncode=status)
                    else:
                        try: yield SimpleNamespace(pid=41, poll=lambda: display_status)
                        finally:
                            if cleanup_fails: raise RuntimeError("launcher cleanup failed")
                original_read = Path.read_text
                def read(path, *args, **kwargs):
                    if path.as_posix().endswith("/etc/os-release"): return "display-free OS"
                    return original_read(path, *args, **kwargs)
                with patch.dict(desktop.os.environ, {}, clear=True), \
                     patch("sys.argv", ["desktop.py", "launch", "--backend", "x11", "--scale", "1", "--binary", str(binary), "--output", str(canonical)]), \
                     patch("ctypes.CDLL") as libc, patch.object(desktop.signal, "signal"), patch.object(desktop.os, "umask"), \
                     patch.object(desktop, "owned", owned), patch.object(desktop, "wait_display"), \
                     patch.object(desktop, "x11_window_manager", return_value=nullcontext(SimpleNamespace(poll=lambda: manager_status))), \
                     patch.object(desktop, "run", return_value=SimpleNamespace(stdout="fixture")), \
                     patch.object(desktop.os, "uname", return_value=SimpleNamespace(machine="x86_64"), create=True), \
                     patch.object(Path, "read_text", read):
                    libc.return_value.prctl.return_value = 0
                    with self.assertRaises(Exception): desktop.main()
                self.assertEqual(diagnostic.eligible(canonical, binary, "x11", 1, False), expected)

    def test_diagnostic_requires_hosted_forced_production_and_fresh_sibling_output(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            canonical = root / "canonical"
            canonical.mkdir()
            binary = self.canonical(canonical)
            args = SimpleNamespace(lifecycle_diagnostic=True, canonical_output=str(canonical),
                output=str(root / "diagnostic"), binary=str(binary), backend="x11", scale=1,
                live_scale=False, allocation_negatives=False, expect_allocation_failure=None, service_diagnostic=False)
            hosted = dict(GITHUB_ACTIONS="true", RUNNER_ENVIRONMENT="github-hosted")
            diagnostic.check_invocation(args, hosted)
            for changes, env in [({}, {}), ({"backend": "wayland"}, hosted),
                                  ({"service_diagnostic": True}, hosted), ({"scale": 2}, hosted),
                                  ({"output": str(canonical)}, hosted),
                                  ({"live_scale": True}, hosted), ({"expect_allocation_failure": "input-move"}, hosted),
                                  ({"allocation_negatives": True}, hosted)]:
                with self.subTest(changes=changes), self.assertRaises(AssertionError):
                    diagnostic.check_invocation(SimpleNamespace(**(vars(args) | changes)), env)
            (root / "diagnostic").mkdir()
            with self.assertRaisesRegex(AssertionError, "fresh"): diagnostic.check_invocation(args, hosted)
            (root / "compiler.json").write_text(json.dumps(dict(target="linux-x64", gcStress=False)))
            with self.assertRaises(AssertionError): diagnostic.check_invocation(args, hosted)

    def test_observations_keep_original_deadlines_and_bound_total_diagnostic_time(self):
        timing = diagnostic.Timing()
        with patch.object(diagnostic.time, "monotonic", return_value=100):
            with timing.observing("application ready", 60) as seconds: self.assertEqual(seconds, 60)
        with patch.object(diagnostic.time, "monotonic", side_effect=[170, 181]):
            with timing.observing("chooser result 2", 8) as seconds: self.assertEqual(seconds, 24)
        with patch.object(diagnostic.time, "monotonic", side_effect=[339, 340]):
            with timing.observing("chooser result 4", 8) as seconds: self.assertEqual(seconds, 1)
        self.assertEqual(timing.first_exceedance()["canonical_deadline_monotonic_ms"], 178000)
        self.assertEqual(timing.records[1]["actual_elapsed_ms"], 11000)
        self.assertEqual(timing.lifetime()["ready_observed_monotonic_ms"], 100000)
        with patch.object(diagnostic.time, "monotonic", side_effect=[341, 342]):
            with self.assertRaisesRegex(TimeoutError, "diagnostic cap"):
                with timing.observing("no remaining cumulative time", 8) as seconds:
                    self.assertEqual(seconds, 0)
                    raise TimeoutError("diagnostic cap")
        self.assertEqual(timing.records[-1]["status"], "failed")

    def test_on_time_observations_do_not_charge_slow_cleanup_to_app_watchdog(self):
        timing = diagnostic.Timing()
        for description, seconds, started, ended in [("application ready", 60, 1, 2),
                                                     ("chooser result 4", 8, 70, 78)]:
            with patch.object(diagnostic.time, "monotonic", side_effect=[started, ended]):
                with timing.observing(description, seconds): pass
        timing.ended = 250  # Cleanup is unrelated to the app's watchdog.
        self.assertIsNone(timing.first_exceedance())
        self.assertEqual(timing.lifetime()["cleanup_finished_monotonic_ms"], 250000)

    def test_observation_boundaries_use_wait_edges(self):
        for ended, exceeded in [(18, False), (18.000001, True), (18.001, True)]:
            with self.subTest(ended=ended):
                timing = diagnostic.Timing()
                with patch.object(diagnostic.time, "monotonic", side_effect=[10, ended]):
                    with timing.observing("native action", 8): pass
                self.assertEqual(timing.first_exceedance() is not None, exceeded)

    def test_observation_wait_edges_exclude_slow_trace_writes_on_return_and_raise(self):
        for description, seconds, elapsed, raises in [("application ready", 60, 60, False),
                                                      ("native action", 8, 8, False),
                                                      ("native action", 8, 8.000001, False),
                                                      ("native action", 8, 24, True)]:
            with self.subTest(description=description, elapsed=elapsed, raises=raises):
                timing = diagnostic.Timing()
                if description != "application ready": timing.ready = 0
                clock = [10]
                def emit(*args, **kwargs): clock[0] += 100
                def wait(*args, **kwargs):
                    self.assertEqual(kwargs["seconds"], 60 if description == "application ready" else 24)
                    clock[0] += elapsed
                    if raises: raise TimeoutError("controlled observation timeout")
                    return "observed"
                with patch.object(desktop, "wait", wait), \
                     patch.object(desktop.time, "monotonic", side_effect=lambda: clock[0]):
                    def observe():
                        return desktop.observe_desktop(lambda: True, description, seconds,
                            app=SimpleNamespace(pid=42, poll=lambda: None), trace=SimpleNamespace(emit=emit),
                            observation={}, errors=[], timing=timing)
                    if raises:
                        with self.assertRaisesRegex(TimeoutError, "controlled observation timeout"): observe()
                    else: self.assertEqual(observe(), "observed")
                self.assertEqual(timing.records[0]["started_monotonic_ms"], 110000)
                self.assertEqual(timing.records[0]["ended_monotonic_ms"], round((110+elapsed)*1000))
                self.assertEqual(timing.first_exceedance() is not None, elapsed > seconds)

    def test_app_watchdog_uses_arm_disarm_instead_of_ready_or_late_teardown(self):
        for elapsed, exceeded in [(179999, False), (180000, False), (180000.001, True), (180001, True)]:
            with self.subTest(elapsed=elapsed), tempfile.TemporaryDirectory() as directory:
                destination = Path(directory)
                events = [e for e in self.evidence(destination) if e["type"] != "watchdog-disarmed"]
                # Ready logging is later than arming; child reaping is much later
                # than disarming. Neither is a watchdog edge.
                events[0].update(time=20000, lifecycleArmedAtMs=10000)
                for i, event in enumerate(events[1:-1], 1):
                    event["time"] = 20000 + i * 1000
                disarmed = dict(events[-3], type="watchdog-disarmed", time=200000,
                                lifecycleDisarmedAtMs=10000+elapsed)
                events.insert(-2, disarmed)
                events[-2]["time"], events[-1]["time"] = 300000, 310000
                for i, event in enumerate(events, 1): event["seq"] = i
                (destination / "events.jsonl").write_text("".join(json.dumps(e)+"\n" for e in events))
                with patch.object(diagnostic, "cleanup", return_value=reaped_groups()):
                    result = diagnostic.write_receipt(destination)
                self.assertEqual(result["status"], "completed")
                self.assertEqual(result["canonical_lifetime_crossed_in_app_events"], exceeded)
                self.assertAlmostEqual(result["application_watchdog"]["actual_elapsed_ms"], elapsed)
                first = result["first_app_event_beyond_canonical_lifetime"]
                self.assertEqual(first["type"] if first else None, "watchdog-disarmed" if exceeded else None)
                self.assertIsNone(result["first_canonical_exceedance"])

    def test_outer_wait_records_return_or_raise_before_owned_cleanup(self):
        desktop.ROOT.joinpath("work").mkdir(exist_ok=True)
        for elapsed, raises in [(254.999, False), (255, False), (255.000001, False), (255.001, False), (360, True)]:
            with self.subTest(elapsed=elapsed, raises=raises), tempfile.TemporaryDirectory(dir=desktop.ROOT / "work") as directory:
                root = Path(directory)
                canonical, output = root / "canonical", root / "diagnostic"
                canonical.mkdir()
                binary = self.canonical(canonical)
                (root / "compiler.json").write_text("{}")
                clock = [100.0]
                @contextmanager
                def owned(command, **kwargs):
                    if command[0] == "dbus-run-session":
                        def wait(timeout):
                            self.assertEqual(timeout, 360)
                            clock[0] += elapsed
                            if raises: raise subprocess.TimeoutExpired(command, timeout)
                            return 0
                        try: yield SimpleNamespace(pid=42, wait=wait, returncode=1 if raises else 0)
                        finally: clock[0] += 200  # Process group teardown after wait.
                    else:
                        yield SimpleNamespace(pid=41)
                original_read = Path.read_text
                def read(path, *args, **kwargs):
                    if path.as_posix().endswith("/etc/os-release"): return "display-free OS"
                    return original_read(path, *args, **kwargs)
                args = SimpleNamespace(output=str(output), backend="x11", scale=1, binary=str(binary),
                    lifecycle_diagnostic=True, canonical_output=str(canonical), live_scale=False,
                    allocation_negatives=False, expect_allocation_failure=None)
                with patch.object(desktop, "owned", owned), \
                     patch.object(desktop, "x11_window_manager", return_value=nullcontext()), \
                     patch.object(desktop, "wait_display"), \
                     patch.object(desktop, "run", return_value=SimpleNamespace(stdout="fixture")), \
                     patch.object(desktop.os, "uname", return_value=SimpleNamespace(machine="x86_64"), create=True), \
                     patch.object(Path, "read_text", read), \
                     patch.object(desktop.time, "monotonic", side_effect=lambda: clock[0]):
                    if raises:
                        with self.assertRaises(subprocess.TimeoutExpired): desktop.launch(args)
                    else: desktop.launch(args)
                budget = json.loads((output / "driver-budget.json").read_text())
                self.assertEqual(budget["ended_monotonic_ms"], round((100+elapsed)*1000))
                self.assertEqual(budget["cleanup_finished_monotonic_ms"], round((300+elapsed)*1000))
                self.evidence(output)
                with patch.object(diagnostic, "cleanup", return_value=reaped_groups()):
                    result = diagnostic.write_receipt(output)
                self.assertEqual(result["first_canonical_exceedance"] is not None, elapsed > 255)

    def evidence(self, destination, backend="x11", scale=1, live=False):
        events = receipt(backend)
        if not live:
            events = [e for e in events if e["type"] != "scale"]
            for event in events:
                if event["type"] == "surface": event["scaleFactor"] = scale
        for i, event in enumerate(events): event["time"] = i * 4500
        events[0]["lifecycleArmedAtMs"] = 0
        events[0].update(lifecycleBudgetMs=240000, lifecycleMode="lifecycle-diagnostic")
        disarmed = dict(events[-3], type="watchdog-disarmed", lifecycleDisarmedAtMs=events[-3]["time"])
        events.insert(-2, disarmed)
        for i, event in enumerate(events, 1): event["seq"] = i
        captures = [dict(surface="1:2", slot=0, session=1, scaleFactor=scale,
                         sha256="a"*64, bytes=1024, width=760*scale, height=650*scale, colors=16),
                    dict(surface="1:3", slot=1, session=2, scaleFactor=scale,
                         sha256="b"*64, bytes=1024, width=760*scale, height=650*scale, colors=16)]
        identity = dict(backend=backend, scale=scale, live_scale=live, sha256="a"*64)
        for name, data in [("captures.json", captures), ("application-exit.json", 0),
                           ("driver-exit.json", 0), ("diagnostic-timing.json", dict(observations=[], lifetime={}, first_exceedance=None)),
                           ("image.json", dict(sha256="a"*64, build="production", allocation_fault=None,
                                mode="lifecycle-diagnostic", deadlines_seconds=dict(action=24, ready=60, application=240, outer=360))),
                           ("environment.json", dict(mode="lifecycle-diagnostic", deadlines_seconds=dict(action=24, ready=60, application=240, outer=360),
                                requested_backend=backend, requested_scale=scale, requested_live_scale=live,
                                canonical_deadline=identity, compiler=dict(target="linux-x64", gcStress=True)))]:
            (destination / name).write_text(json.dumps(data))
        (destination / "events.jsonl").write_text("".join(json.dumps(e)+"\n" for e in events))
        if not (destination / "driver-budget.json").exists():
            (destination / "driver-budget.json").write_text(json.dumps(dict(mode="lifecycle-diagnostic",
                deadlines_seconds=dict(action=24, ready=60, application=240, outer=360),
                started_monotonic_ms=100000, ended_monotonic_ms=200000,
                canonical_deadline_monotonic_ms=355000, diagnostic_deadline_monotonic_ms=460000,
                deadline_monotonic_ms=460000, canonical_exceeded=False)))
        return events

    def test_diagnostic_mode_and_budget_mismatches_cannot_produce_a_completed_receipt(self):
        for name, change in [("image.json", dict(mode="forced-canonical")),
                             ("environment.json", dict(mode="forced-canonical")),
                             ("driver-budget.json", dict(mode="forced-canonical")),
                             ("driver-budget.json", dict(deadlines_seconds=dict(action=8, ready=60, application=180, outer=255))),
                             ("driver-budget.json", dict(canonical_deadline_monotonic_ms=280000)),
                             ("image.json", dict(deadlines_seconds=dict(action=8, ready=60, application=180, outer=255))),
                             ("environment.json", dict(deadlines_seconds=dict(action=8, ready=60, application=80, outer=180)))]:
            with self.subTest(name=name, change=change), tempfile.TemporaryDirectory() as directory:
                destination = Path(directory)
                self.evidence(destination)
                path = destination / name
                path.write_text(json.dumps(json.loads(path.read_text()) | change))
                with patch.object(diagnostic, "cleanup", return_value=reaped_groups()):
                    result = diagnostic.write_receipt(destination)
                self.assertEqual(result["status"], "failed")
                self.assertFalse(result["release_acceptance"])
                self.assertFalse((destination / "PASS.json").exists())

    def test_completion_validates_each_matrix_row_and_observed_wayland_transition(self):
        for backend, scale, live in [("x11", 1, False), ("x11", 2, False), ("wayland", 1, True), ("wayland", 2, False)]:
            defects = [None, "backend", "scale", "binary", "ordinary"] + (["transition", "replacement", "presentation"] if live else [])
            for defect in defects:
                with self.subTest(backend=backend, scale=scale, defect=defect), tempfile.TemporaryDirectory() as directory:
                    destination = Path(directory)
                    events = self.evidence(destination, backend, scale, live)
                    if defect == "backend":
                        for e in events:
                            if e["type"] == "surface": e["backend"] = "GdkX11Display" if backend == "wayland" else "GdkWaylandDisplay"
                    if defect == "scale": next(e for e in events if e["type"] == "surface")["scaleFactor"] = 3-scale
                    if defect == "transition": events = [e for e in events if e["type"] != "scale"]
                    if defect in ["replacement", "presentation"]:
                        for e in events:
                            if e["type"] == "surface" and e["scaleFactor"] == 2:
                                if defect == "replacement": e["surface"] = "other"
                                else: e["presentationTime"] = 100
                    if defect == "binary":
                        (destination / "image.json").write_text(json.dumps(dict(sha256="b"*64, build="production", allocation_fault=None)))
                    if defect == "ordinary":
                        env = json.loads((destination / "environment.json").read_text())
                        env["compiler"]["gcStress"] = False
                        (destination / "environment.json").write_text(json.dumps(env))
                    for i, event in enumerate(events, 1): event["seq"] = i
                    (destination / "events.jsonl").write_text("".join(json.dumps(e)+"\n" for e in events))
                    with patch.object(diagnostic, "cleanup", return_value=reaped_groups(backend)):
                        result = diagnostic.write_receipt(destination)
                    self.assertEqual(result["status"], "completed" if defect is None else "failed")
                    self.assertFalse((destination / "PASS.json").exists())
                    if defect is None:
                        self.assertEqual((result["validation"]["initial_scale"], result["validation"]["live_scale"]), (scale, live))

    def test_cleanup_summary_requires_actual_groups_and_backend_specific_manager(self):
        # Exact state reported by Wayland 2x job 143035369170, artifact
        # 15546098635: all actual groups reaped, no manager PID ever created.
        wayland = dict(application=False, driver=False, display=False, **{"window-manager": "not-started"})
        x11 = dict(wayland, **{"window-manager": False})
        cases = [("wayland", wayland, True), ("x11", x11, True),
                 ("x11", wayland, False), ("wayland", x11, False),
                 ("wayland", dict(wayland, **{"window-manager": True}), False),
                 ("wayland", dict(wayland, **{"window-manager": None}), False)]
        for backend, original in [("wayland", wayland), ("x11", x11)]:
            for name in original:
                cases.append((backend, {k: v for k, v in original.items() if k != name}, False))
                for malformed in [True, None, 0, "false", "not-started"]:
                    if name == "window-manager" and malformed == "not-started" and backend == "wayland": continue
                    cases.append((backend, dict(original, **{name: malformed}), False))
        for backend, groups, accepted in cases:
            with self.subTest(backend=backend, groups=groups), tempfile.TemporaryDirectory() as directory:
                destination = Path(directory)
                self.evidence(destination, backend, 2)
                with patch.object(diagnostic, "cleanup", return_value=groups):
                    result = diagnostic.write_receipt(destination)
                self.assertEqual(result["status"], "completed" if accepted else "failed", result.get("failure"))
                self.assertIs(result["release_acceptance"], False)
                self.assertFalse((destination / "PASS.json").exists())
                if accepted:
                    self.assertEqual(result["validation"]["backend"], "GdkWaylandDisplay" if backend == "wayland" else "GdkX11Display")

    def test_wayland_cannot_hide_a_stale_manager_pid_or_skip_backend_validation(self):
        for defect in [None, "manager-pid", "backend"]:
            with self.subTest(defect=defect), tempfile.TemporaryDirectory() as directory:
                destination = Path(directory)
                events = self.evidence(destination, "wayland", 2)
                for i, name in enumerate(["application", "driver", "display"], 100):
                    (destination / (name + ".pid")).write_text(str(i))
                if defect == "manager-pid": (destination / "window-manager.pid").write_text("99999")
                if defect == "backend":
                    for e in events:
                        if e["type"] == "surface": e["backend"] = "GdkX11Display"
                    (destination / "events.jsonl").write_text("".join(json.dumps(e)+"\n" for e in events))
                with patch.object(diagnostic.os, "killpg", side_effect=ProcessLookupError, create=True):
                    result = diagnostic.write_receipt(destination)
                self.assertEqual(result["status"], "completed" if defect is None else "failed")
                if defect == "backend": self.assertIn("backend mismatch", result["failure"])

    def test_diagnostic_completion_requires_real_validator_exit_and_cleanup_and_never_writes_pass(self):
        for defect in [None, "reopen", "chooser-result", "watchdog-arm", "watchdog-disarmed", "deadline", "exit", "driver-exit", "cleanup", "pixels", "folder", "ownership", "launcher"]:
            with self.subTest(defect=defect), tempfile.TemporaryDirectory() as directory:
                destination = Path(directory)
                events = self.evidence(destination)
                if defect in ["reopen", "chooser-result", "watchdog-disarmed"]:
                    events = [e for e in events if e["type"] != defect]
                if defect == "watchdog-arm": events[0].pop("lifecycleArmedAtMs")
                if defect == "deadline": events.append(dict(type="deadline", pid=42, seq=len(events)+1, time=240000))
                if defect == "folder": next(e for e in events if e["type"] == "chooser-result")["folder"] = None
                if defect == "ownership": events[-1]["pid"] = 99
                for i, event in enumerate(events, 1): event["seq"] = i
                (destination / "events.jsonl").write_text("".join(json.dumps(e)+"\n" for e in events))
                if defect == "exit": (destination / "application-exit.json").write_text("91")
                if defect == "driver-exit": (destination / "driver-exit.json").write_text("1")
                if defect == "pixels": (destination / "captures.json").write_text("[]")
                with patch.object(diagnostic, "cleanup", return_value=dict(reaped_groups(), application=defect == "cleanup")):
                    diagnostic.write_receipt(destination, "launcher cleanup failed" if defect == "launcher" else None)
                result = json.loads((destination / "LIFECYCLE-DIAGNOSTIC.json").read_text())
                self.assertEqual(result["status"], "completed" if defect is None else "failed")
                self.assertIs(result["release_acceptance"], False)
                self.assertFalse((destination / "PASS.json").exists())
                if defect != "watchdog-arm": self.assertTrue(result["canonical_lifetime_crossed_in_app_events"])
                self.assertEqual(result["original_deadlines_seconds"], dict(action=8, ready=60, application=180, outer=255))

    def test_diagnostic_does_not_modify_original_failed_evidence(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            canonical = root / "canonical"
            canonical.mkdir()
            self.canonical(canonical)
            (canonical / "FAIL.txt").write_text("original application deadline")
            before = {p.name: p.read_bytes() for p in canonical.iterdir()}
            output = root / "diagnostic"
            output.mkdir()
            self.evidence(output)
            with patch.object(diagnostic, "cleanup", return_value=reaped_groups()):
                diagnostic.write_receipt(output)
            self.assertEqual({p.name: p.read_bytes() for p in canonical.iterdir()}, before)

    def test_failed_diagnostic_receipt_or_launcher_cannot_return_success(self):
        for launch_fails in [False, True]:
            with self.subTest(launch_fails=launch_fails), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                canonical, output = root / "canonical", root / "diagnostic"
                canonical.mkdir()
                binary = self.canonical(canonical)
                def launch(args):
                    output.mkdir()
                    self.evidence(output)
                    if launch_fails: raise RuntimeError("original launcher failure")
                    (output / "captures.json").write_text("[]")
                with patch.dict(desktop.os.environ, dict(GITHUB_ACTIONS="true", RUNNER_ENVIRONMENT="github-hosted"), clear=True), \
                     patch("sys.argv", ["desktop.py", "launch", "--backend", "x11", "--scale", "1", "--binary", str(binary),
                         "--output", str(output), "--lifecycle-diagnostic", "--canonical-output", str(canonical)]), \
                     patch("ctypes.CDLL") as libc, patch.object(desktop.signal, "signal"), \
                     patch.object(desktop, "launch", launch), patch.object(desktop.os, "umask"), \
                     patch.object(diagnostic, "cleanup", return_value=reaped_groups()):
                    libc.return_value.prctl.return_value = 0
                    with self.assertRaisesRegex(RuntimeError if launch_fails else AssertionError,
                                                "original launcher failure" if launch_fails else "failed lifecycle diagnostic"):
                        desktop.main()
                result = json.loads((output / "LIFECYCLE-DIAGNOSTIC.json").read_text())
                self.assertEqual(result["status"], "failed")
                self.assertFalse((output / "PASS.json").exists())


class Workflow(unittest.TestCase):
    def test_matrix_setup_and_regression_and_diagnostic_have_independent_bounded_allowances(self):
        source = (Path(__file__).resolve().parents[3] / ".github/workflows/gui-desktop.yml").read_text()
        job = source.split("    desktop:\n")[1].split("    xtest-input:")[0]
        job_minutes = int(re.search(r"^        timeout-minutes: (\d+)$", job, re.M)[1])
        steps = re.split(r"(?=^            - )", job, flags=re.M)[1:]
        def allowance(name):
            step = next(s for s in steps if name in s.splitlines()[0])
            return int(re.search(r"^              timeout-minutes: (\d+)$", step, re.M)[1])
        setup = allowance("Install native desktop and test-only automation")
        physical = allowance("Isolated native window, input, chooser, progress and lifecycle receipts")
        diagnostic_minutes = allowance("Separate full lifecycle diagnostic")
        self.assertEqual((setup, physical, diagnostic_minutes, job_minutes), (35, 20, 8, 80))
        # Setup may consume its entire cold-download allowance. Even a failed
        # full physical run still leaves the six-minute driver diagnostic plus
        # startup/cleanup and 17 minutes for checkout/build and both uploads.
        self.assertGreater(setup, 20)
        self.assertGreaterEqual(diagnostic_minutes * 60, diagnostic.DIAGNOSTIC["outer"] + 120)
        self.assertGreaterEqual(job_minutes - setup - physical - diagnostic_minutes, 17)
        self.assertEqual(diagnostic.ORIGINAL, dict(action=8, ready=60, application=80, outer=180))

    def test_diagnostic_artifact_cannot_supply_canonical_acceptance_or_hide_failure(self):
        source = (Path(__file__).resolve().parents[3] / ".github/workflows/gui-desktop.yml").read_text()
        job = source.split("    desktop:\n")[1].split("    xtest-input:")[0]
        self.assertNotIn("continue-on-error", job)
        self.assertIn("timeout-minutes: 20", job)
        self.assertIn("name: gui-desktop-${{ matrix.backend }}-${{ matrix.scale }}-on-lifecycle-diagnostic", job)
        self.assertIn("!work/gui-evidence/*-ld/**", job)
        self.assertIn("--allocation-negatives", job)
        self.assertIn("matrix.gc == 'on'", job)
        self.assertEqual(job.count("--lifecycle-diagnostic --canonical-output"), 1)

    def test_hosted_shell_paths_fit_compositor_and_seat_sockets(self):
        # Linux sockaddr_un.sun_path has 108 bytes including the terminating NUL.
        source = (Path(__file__).resolve().parents[3] / ".github/workflows/gui-desktop.yml").read_text()
        step = source.split("            - name: Separate full lifecycle diagnostic")[1].split("            - name: Archive separate")[0]
        canonical_template = re.search(r"canonical='([^']+)'", step)[1]
        diagnostic_template = re.search(r'--output "([^"]+)"', step)[1]
        prefix = "/home/runner/work/nona/nona/"
        for backend in ["x11", "wayland"]:
            for scale in [1, 2]:
                for gc in ["off", "on"]:
                    canonical = canonical_template.replace("${{ matrix.backend }}", backend).replace("${{ matrix.scale }}", str(scale))
                    diagnostic_path = diagnostic_template.replace("${canonical}", canonical)
                    row = f"work/gui-evidence/{backend}-{scale}-{gc}"
                    for directory in [row, diagnostic_path] + [row+"/"+fault for fault in ["input-move", "input-shrink", "run-move", "run-shrink"]]:
                        for socket in ["nona-wayland", "nona-wayland.lock", "input.sock", "input-2147483647"]:
                            self.assertLess(len((prefix+directory+"/runtime/"+socket).encode()), 108)

    def test_xtest_setup_has_separate_allowance_and_real_test_remains_five_minutes(self):
        source = (Path(__file__).resolve().parents[3] / ".github/workflows/gui-desktop.yml").read_text()
        job = source.split("    xtest-input:\n")[1].split("    desktop-service-diagnostic:")[0]
        self.assertIn("        timeout-minutes: 28", job)
        install, test = job.split("            - name: Stationary, moving, identity and focus delivery at both scales\n")
        self.assertIn("              timeout-minutes: 20", install)
        self.assertIn("              timeout-minutes: 5", test)
        self.assertIn("xtest_click.py work/gui-evidence/xtest-input/receipts.json", test)


if __name__ == "__main__": unittest.main()
