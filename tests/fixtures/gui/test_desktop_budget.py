"""Display-free canonical budget selection, hard wait and artifact contracts."""
from contextlib import contextmanager, nullcontext
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import desktop
import desktop_lifecycle as lifecycle


class CanonicalBudget(unittest.TestCase):
    def image(self, root, *, gc=True, target="linux-x64", name="desktop", build="production"):
        binary = root / name
        binary.write_bytes(b"controlled production ELF")
        compiler = dict(target=target, gcStress=gc, images={name: dict(
            sha256=lifecycle.sha256(binary), build=build, allocation_fault=None)})
        (root / "compiler.json").write_text(json.dumps(compiler))
        return binary

    def args(self, root, binary, **changes):
        return SimpleNamespace(**(dict(mode="launch", output=str(root / "row"), binary=str(binary),
            backend="x11", scale=1, live_scale=False, module="unused.so", lifecycle_diagnostic=False,
            service_diagnostic=False, allocation_negatives=False, expect_allocation_failure=None) | changes))

    def launch(self, args, *, timeout=False, broken_report=False, elapsed=1):
        self.waits, self.environments, self.cleaned, self.commands = [], [], [], []
        clock = [100.0]
        @contextmanager
        def owned(command, **kwargs):
            if command[0] == "dbus-run-session":
                self.commands.append(command)
                self.environments.append(dict(kwargs["env"]))
                if "--expect-allocation-failure" in command:
                    Path(command[command.index("--output")+1], "REJECTED.json").write_text("{}")
                def wait(timeout):
                    self.waits.append(timeout)
                    clock[0] += elapsed
                    expected = self.expected_outer[len(self.waits)-1] if isinstance(self.expected_outer, list) else self.expected_outer
                    if timeout != expected: self.fail("wrong outer hard cap: " + str(timeout))
                    if self.expire: raise subprocess.TimeoutExpired(command, timeout)
                    return 0
                try: yield SimpleNamespace(pid=42, wait=wait, returncode=-15 if timeout else 0)
                finally:
                    self.cleaned.append("driver")
            else:
                try: yield SimpleNamespace(pid=41, poll=lambda: None)
                finally: self.cleaned.append("display")
        original_read, original_write = Path.read_text, Path.write_text
        def read(path, *a, **kw):
            if path.as_posix().endswith("/etc/os-release"): return "controlled OS"
            return original_read(path, *a, **kw)
        def write(path, *a, **kw):
            if broken_report and path.name == "driver-budget.json": raise OSError("report failed")
            return original_write(path, *a, **kw)
        self.expire = timeout
        inherited = dict(NONA_GUI_LIFECYCLE_DIAGNOSTIC="x11-1-forced",
                         NONA_GUI_CANONICAL_GC="linux-x64-forced",
                         NONA_GUI_SERVICE_LIFETIME="instrumented",
                         NONA_GUI_SELECTION_GC="1")
        with patch.dict(desktop.os.environ, inherited, clear=True), \
             patch.object(desktop, "owned", owned), patch.object(desktop, "wait_display"), \
             patch.object(desktop, "x11_window_manager", return_value=nullcontext()), \
             patch.object(desktop, "run", return_value=SimpleNamespace(stdout="fixture")), \
             patch.object(desktop.os, "uname", return_value=SimpleNamespace(machine="x86_64"), create=True), \
             patch.object(Path, "read_text", read), patch.object(Path, "write_text", write), \
             patch.object(desktop.time, "monotonic", side_effect=lambda: clock[0]):
            desktop.launch(args)

    def test_only_verified_actual_forced_production_gets_extended_cap_on_every_physical_row(self):
        (desktop.ROOT / "work").mkdir(exist_ok=True)
        for backend, scale, live in [("x11", 1, False), ("x11", 2, False), ("wayland", 1, True), ("wayland", 2, False)]:
            for gc in [False, True]:
                with self.subTest(backend=backend, scale=scale, gc=gc), tempfile.TemporaryDirectory(dir=desktop.ROOT / "work") as directory:
                    root = Path(directory)
                    binary = self.image(root, gc=gc)
                    args = self.args(root, binary, backend=backend, scale=scale, live_scale=live)
                    self.expected_outer = 255 if gc else 180
                    self.launch(args)
                    env = self.environments[0]
                    self.assertNotIn(lifecycle.TOKEN, env)
                    self.assertNotIn(lifecycle.SERVICE_TOKEN, env)
                    self.assertEqual(env.get("NONA_GUI_CANONICAL_GC"), "linux-x64-forced" if gc else None)
                    metadata = json.loads(Path(args.output, "environment.json").read_text())
                    self.assertEqual(metadata["mode"], "forced-canonical" if gc else "ordinary")
                    self.assertEqual(metadata["deadlines_seconds"], dict(action=8, ready=60, application=180 if gc else 80, outer=255 if gc else 180))
                    wait = json.loads(Path(args.output, "driver-budget.json").read_text())
                    self.assertEqual(wait["deadline_monotonic_ms"]-wait["started_monotonic_ms"], self.expected_outer*1000)
                    self.assertEqual(self.cleaned, ["driver", "display"])

    def test_multiline_budget_is_extended_only_for_verified_gc_stress(self):
        (desktop.ROOT / "work").mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=desktop.ROOT / "work") as directory:
            root = Path(directory)
            for gc, application, outer in [(False, 80, 180), (True, 300, 375)]:
                with self.subTest(gc=gc):
                    args = self.args(root, self.image(root, gc=gc), multiline=True)
                    self.expected_outer = outer
                    self.launch(args)
                    metadata = json.loads(Path(args.output, "environment.json").read_text())
                    self.assertEqual(metadata["deadlines_seconds"], dict(action=8, ready=60, application=application, outer=outer))
                    self.assertEqual(lifecycle.FORCED_TOKEN in self.environments[0], gc)

    def test_only_the_verified_forced_selection_image_gets_overflow_headroom(self):
        (desktop.ROOT / "work").mkdir(exist_ok=True)
        for gc, tampered in [(False, False), (True, False), (True, True)]:
            with self.subTest(gc=gc, tampered=tampered), tempfile.TemporaryDirectory(dir=desktop.ROOT / "work") as directory:
                root = Path(directory)
                binary = self.image(root, gc=gc, name="selection")
                if tampered: binary.write_bytes(b"replaced image")
                args = self.args(root, binary, backend="wayland", selection=True)
                forced = gc and not tampered
                self.expected_outer = 360 if forced else 180
                self.launch(args)
                metadata = json.loads(Path(args.output, "environment.json").read_text())
                self.assertEqual(metadata["mode"], "forced-selection" if forced else "selection")
                self.assertEqual(metadata["deadlines_seconds"], dict(action=8, ready=60, overflow=75 if forced else 45,
                                 overflow_snapshot=40 if forced else 8,
                                 application=300 if forced else 210, outer=self.expected_outer))
                self.assertEqual(self.environments[0].get("NONA_GUI_SELECTION_GC"), "1" if forced else None)
                self.assertNotIn(lifecycle.FORCED_TOKEN, self.environments[0])
                self.assertIn("--selection", self.commands[0])

    def test_service_diagnostic_owns_its_outer_cap_and_mode(self):
        (desktop.ROOT / "work").mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=desktop.ROOT / "work") as directory:
            root = Path(directory)
            binary = self.image(root, build="service-diagnostic")
            token = "NONA_GUI_SERVICE_LIFETIME"
            args = self.args(root, binary, service_diagnostic=True)
            for expires in [False, True]:
                self.expected_outer = 330
                if expires:
                    with self.assertRaises(subprocess.TimeoutExpired) as error:
                        self.launch(args, timeout=True)
                    self.assertEqual(error.exception.timeout, 330)
                else:
                    self.launch(args)
                self.assertEqual(self.waits, [330])
                self.assertEqual(self.cleaned, ["driver", "display"])
                mode = {"mode": "service-diagnostic", "deadlines_seconds":
                        dict(action=8, ready=60, application=240, outer=330)}
                metadata = json.loads(Path(args.output, "environment.json").read_text())
                self.assertEqual({key: metadata[key] for key in mode}, mode)
                self.assertEqual(self.environments[0].get(token), "instrumented")
                self.assertNotIn(lifecycle.TOKEN, self.environments[0])
                self.assertNotIn(lifecycle.FORCED_TOKEN, self.environments[0])
                ready = dict(type="ready", pid=42, lifecycleMode="service-diagnostic",
                             lifecycleBudgetMs=240_000)
                self.assertEqual(lifecycle.require_ready_contract([ready], 42, mode), ready)
                with self.assertRaisesRegex(AssertionError, "watchdog mismatch"):
                    lifecycle.require_ready_contract([dict(ready, lifecycleBudgetMs=80_000)], 42, mode)
                self.assertFalse(Path(args.output, "PASS.json").exists())

    def test_instrumented_negative_missing_malformed_or_unbound_metadata_stays_fail_safe(self):
        (desktop.ROOT / "work").mkdir(exist_ok=True)
        for defect in ["ordinary", "instrumented", "negative", "other-image", "target", "truthy", "missing", "malformed", "hash", "no-binding"]:
            with self.subTest(defect=defect), tempfile.TemporaryDirectory(dir=desktop.ROOT / "work") as directory:
                root = Path(directory)
                binary = self.image(root, gc=False if defect == "ordinary" else "true" if defect == "truthy" else True,
                    target="win32-x64" if defect == "target" else "linux-x64",
                    name="desktop-input-move" if defect in ["negative", "other-image"] else "desktop",
                    build="service-diagnostic" if defect == "instrumented" else "production")
                args = self.args(root, binary, expect_allocation_failure="input-move" if defect == "negative" else None)
                path = root / "compiler.json"
                if defect == "missing": path.unlink()
                if defect == "malformed": path.write_text("[]")
                if defect == "hash": binary.write_bytes(b"replaced image")
                if defect == "no-binding": path.write_text(json.dumps(dict(target="linux-x64", gcStress=True)))
                self.expected_outer = 180
                self.launch(args)
                self.assertNotIn("NONA_GUI_CANONICAL_GC", self.environments[0])
                self.assertNotIn(lifecycle.TOKEN, self.environments[0])

    def test_direct_drive_rederives_mode_and_clears_inherited_switches(self):
        for verified in [False, True]:
            with tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                binary = self.image(root, gc=verified)
                env = dict(NONA_GUI_LIFECYCLE_DIAGNOSTIC="x11-1-forced",
                           NONA_GUI_CANONICAL_GC="linux-x64-forced", NONA_GUI_SERVICE_LIFETIME="instrumented")
                with patch.dict(desktop.os.environ, env, clear=True), \
                     patch.object(sys, "argv", ["desktop.py", "drive", "--backend", "x11", "--scale", "1", "--binary", str(binary), "--output", str(root / "row")]), \
                     patch("ctypes.CDLL") as libc, patch.object(desktop.signal, "signal"), \
                     patch.object(desktop.os, "umask"), patch.object(desktop, "drive") as drive:
                    libc.return_value.prctl.return_value = 0
                    def inspect(args):
                        self.assertNotIn(lifecycle.TOKEN, desktop.os.environ)
                        self.assertNotIn(lifecycle.SERVICE_TOKEN, desktop.os.environ)
                        self.assertEqual(desktop.os.environ.get("NONA_GUI_CANONICAL_GC"), "linux-x64-forced" if verified else None)
                    drive.side_effect = inspect
                    desktop.main()

    def test_forced_production_cannot_pass_its_extended_mode_to_any_allocation_negative(self):
        (desktop.ROOT / "work").mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=desktop.ROOT / "work") as directory:
            root = Path(directory)
            args = self.args(root, self.image(root), allocation_negatives=True)
            self.expected_outer = [255, 180, 180, 180, 180]
            self.launch(args)
            self.assertEqual(self.waits, [255, 180, 180, 180, 180])
            self.assertEqual([e.get("NONA_GUI_CANONICAL_GC") for e in self.environments], ["linux-x64-forced", None, None, None, None])
            for fault in ["input-move", "input-shrink", "run-move", "run-shrink"]:
                metadata = json.loads(Path(args.output, fault, "environment.json").read_text())
                self.assertEqual(metadata["deadlines_seconds"], dict(action=8, ready=60, application=80, outer=180))

    def test_outer_expiry_still_cleans_groups_and_reporting_cannot_replace_timeout(self):
        (desktop.ROOT / "work").mkdir(exist_ok=True)
        for broken_report in [False, True]:
            with self.subTest(broken_report=broken_report), tempfile.TemporaryDirectory(dir=desktop.ROOT / "work") as directory:
                root = Path(directory)
                args = self.args(root, self.image(root))
                self.expected_outer = 255
                with self.assertRaises(subprocess.TimeoutExpired) as raised:
                    self.launch(args, timeout=True, broken_report=broken_report)
                self.assertEqual(raised.exception.timeout, 255)
                self.assertEqual(self.cleaned, ["driver", "display"])
                self.assertFalse(Path(args.output, "PASS.json").exists())

    def test_owned_cleanup_and_failure_callback_cannot_replace_primary_deadline(self):
        for sink in ["callback", "cleanup", "wait"]:
            with self.subTest(sink=sink):
                error = subprocess.TimeoutExpired(["driver"], 255)
                process = SimpleNamespace(pid=42, wait=lambda **_: None)
                def fail(*_, **__): raise OSError("secondary failure")
                if sink == "wait": process.wait = fail
                with patch.object(desktop.subprocess, "Popen", return_value=process), \
                     patch.object(desktop, "stop_group", side_effect=fail if sink == "cleanup" else None) as stop:
                    with self.assertRaises(subprocess.TimeoutExpired) as raised:
                        with desktop.owned(["driver"], on_failure=fail if sink == "callback" else None): raise error
                self.assertIs(raised.exception, error)
                stop.assert_called_once_with(42, process)
                self.assertEqual(getattr(error, "desktop_cleanup_failed", False), sink != "callback")

    def test_even_a_zero_exit_cannot_pass_after_the_selected_outer_hard_cap(self):
        (desktop.ROOT / "work").mkdir(exist_ok=True)
        for gc, elapsed, exceeded in [(True, 255, False), (True, 255.000001, True), (False, 180.000001, True)]:
            with self.subTest(gc=gc, elapsed=elapsed), tempfile.TemporaryDirectory(dir=desktop.ROOT / "work") as directory:
                root = Path(directory)
                args = self.args(root, self.image(root, gc=gc))
                self.expected_outer = 255 if gc else 180
                if exceeded:
                    with self.assertRaises(subprocess.TimeoutExpired): self.launch(args, elapsed=elapsed)
                else: self.launch(args, elapsed=elapsed)
                result = json.loads(Path(args.output, "driver-budget.json").read_text())
                self.assertEqual(result["canonical_exceeded"], exceeded)


    def test_scene_interaction_owns_driver_budget_and_production_image_evidence(self):
        (desktop.ROOT / "work").mkdir(exist_ok=True)
        for gc in [False,True]:
            with tempfile.TemporaryDirectory(dir=desktop.ROOT / "work") as directory:
                root = Path(directory)
                binary = self.image(root,gc=gc,name="interaction")
                args = self.args(root,binary,interaction=True)
                self.expected_outer = 435 if gc else 255
                self.launch(args)
                self.assertEqual(Path(self.commands[0][3]).name,"drive-interaction.py")
                metadata = json.loads(Path(args.output,"environment.json").read_text())
                self.assertEqual(metadata["mode"],"scene-interaction")
                self.assertEqual(metadata["deadlines_seconds"]["application"], 360 if gc else 180)
                self.assertEqual(self.environments[0]["NONA_GUI_SCENE_DEADLINE_MS"], "360000" if gc else "180000")
                self.assertEqual(metadata["compiler"]["gcStress"],gc)
                self.assertEqual(metadata["binary_sha256"],lifecycle.sha256(binary))
                self.assertEqual(len(metadata["interaction_sources"]),3)
                binary.write_bytes(b"different ELF")
                with self.assertRaisesRegex(AssertionError,"production image"):
                    self.launch(args)


if __name__ == "__main__": unittest.main()
