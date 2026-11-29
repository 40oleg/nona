"""Exact geometry acceptance, without a display or invented theme corrections."""
import copy
import json
from pathlib import Path
import unittest
from types import SimpleNamespace
from unittest.mock import patch
from contextlib import contextmanager
import tempfile
import desktop_receipts as receipts
import desktop as driver


HERE = Path(__file__).parent


class Allocations(unittest.TestCase):
    def setUp(self):
        self.fixture = json.loads((HERE / "desktop-layout.json").read_text())
        self.tree = json.loads((HERE / "allocation-tree.json").read_text())
        self.frame = self.tree[0]
        self.surface = dict(pid=4725, session=1, slot=0, surface="0:10ad7120", scaleFactor=1)
        # Explicit hypothetical GTK query returns; the old job did NOT collect
        # these. Only the raw AT-SPI tree below comes from job 141393030411.
        self.native = dict(self.surface, controls={
            "input": dict(id=2, epoch=1, border=dict(x=16, y=186, width=260, height=36),
                          viewport=dict(x=16, y=186, width=260, height=36), contentOrigin=dict(x=25, y=187)),
            "run": dict(id=3, epoch=1, border=dict(x=284, y=186, width=150, height=36),
                        viewport=dict(x=284, y=186, width=150, height=36), contentOrigin=dict(x=301, y=191)),
        })
        self.raw = {}
        by_ref = {tuple(row["reference"]): row for row in self.tree}
        for key, name in [("input", "Service name"), ("run", "Run service")]:
            row = next(row for row in self.tree if row["name"] == name and row["role"] != "label")
            current, ancestry = row, []
            while current is not self.frame:
                ancestry.append(dict(child=current["reference"], parent=current["parent"]["reference"]))
                current = by_ref[tuple(current["parent"]["reference"])]
            self.raw[key] = dict(owned_pid=4725, reference=row["reference"], live_name=row["name"],
                                 live_role=row["role"], validation="live", live_ancestry=ancestry,
                                 window_bounds=row["window_bounds"])

    def check(self):
        self.assertTrue(hasattr(receipts, "validate_control_allocations"), "native border acceptance is missing")
        return receipts.validate_control_allocations(self.native, self.raw, self.frame, self.fixture, self.surface)

    def test_content_origin_is_not_mistaken_for_border_origin_for_either_control(self):
        self.assertEqual(len(self.tree), 33)
        self.check()
        self.assertEqual(self.raw["input"]["window_bounds"], [25, 187, 260, 36])
        self.assertEqual(self.raw["run"]["window_bounds"], [301, 191, 150, 36])

    def test_correct_wrapper_cannot_hide_moved_or_shrunk_actual_widget(self):
        for key in ["input", "run"]:
            for field, delta in [("x", 1), ("y", -1), ("width", -1), ("height", -1)]:
                original = copy.deepcopy(self.native)
                self.native["controls"][key]["border"][field] += delta
                with self.subTest(key=key, field=field), self.assertRaisesRegex(AssertionError, "border"):
                    self.check()
                self.native = original

    def test_deliberate_native_fault_must_reject_original_fixture_and_leave_viewport_correct(self):
        for key in ["input", "run"]:
            for fault in ["move", "shrink"]:
                original = copy.deepcopy(self.native)
                self.native["controls"][key]["border"]["x" if fault == "move" else "width"] += 1 if fault == "move" else -1
                if fault == "move": self.native["controls"][key]["contentOrigin"]["x"] += 1
                self.raw[key]["window_bounds"][0 if fault == "move" else 2] += 1 if fault == "move" else -1
                self.assertTrue(hasattr(receipts, "validate_allocation_negative"), "native negative acceptance is missing")
                receipts.validate_allocation_negative(self.native, self.raw, self.frame, self.fixture, self.surface, key + "-" + fault)
                self.native["controls"][key]["viewport"]["x"] += 1
                with self.assertRaises(AssertionError):
                    receipts.validate_allocation_negative(self.native, self.raw, self.frame, self.fixture, self.surface, key + "-" + fault)
                self.raw[key]["window_bounds"][0 if fault == "move" else 2] -= 1 if fault == "move" else -1
                self.native = original

    def test_negative_run_cannot_accept_an_uncorrupted_or_wrongly_corrupted_widget(self):
        self.assertTrue(hasattr(receipts, "validate_allocation_negative"), "native negative acceptance is missing")
        with self.assertRaises(AssertionError):
            receipts.validate_allocation_negative(self.native, self.raw, self.frame, self.fixture, self.surface, "input-move")
        self.native["controls"]["input"]["border"]["width"] -= 1
        with self.assertRaises(AssertionError):
            receipts.validate_allocation_negative(self.native, self.raw, self.frame, self.fixture, self.surface, "input-move")

    def test_wrong_viewport_fails_even_when_actual_widget_is_correct(self):
        for key in ["input", "run"]:
            self.native["controls"][key]["viewport"]["width"] -= 1
            with self.subTest(key=key), self.assertRaisesRegex(AssertionError, "viewport"): self.check()
            self.native["controls"][key]["viewport"]["width"] += 1

    def test_live_wire_tuple_references_join_saved_json_frame_references(self):
        for row in self.raw.values():
            row["reference"] = tuple(row["reference"])
            for edge in row["live_ancestry"]:
                edge.update(child=tuple(edge["child"]), parent=tuple(edge["parent"]))
        self.check()

    def test_both_controls_and_same_surface_identity_are_required(self):
        for field, value in [("pid", 42), ("session", 2), ("slot", 1), ("surface", "other"), ("scaleFactor", 2)]:
            original = self.native[field]
            self.native[field] = value
            with self.subTest(field=field), self.assertRaises(AssertionError): self.check()
            self.native[field] = original
        del self.native["controls"]["run"]
        with self.assertRaises(AssertionError): self.check()

    def test_native_device_conversion_uses_measured_scale_in_every_matrix_row(self):
        for backend in ["x11", "wayland"]:
            for scale in [1, 2]:
                for gc in [False, True]:
                    self.surface["scaleFactor"] = self.native["scaleFactor"] = scale
                    with self.subTest(backend=backend, scale=scale, gc=gc):
                        result = self.check()
                        self.assertEqual(result["input"]["border_device"], self.fixture["device"][str(scale)]["input"])
                        self.assertEqual(result["run"]["viewport_device"], self.fixture["device"][str(scale)]["run"])

    def test_raw_identity_and_live_ancestry_cannot_be_replaced_by_a_matching_panel(self):
        for key in ["input", "run"]:
            for field, value in [("owned_pid", 42), ("live_role", "panel"), ("live_name", ""),
                                 ("validation", "stale"), ("live_ancestry", []),
                                 ("window_bounds", self.fixture["logical"][key])]:
                original = self.raw[key][field]
                self.raw[key][field] = value
                with self.subTest(key=key, field=field), self.assertRaises(AssertionError): self.check()
                self.raw[key][field] = original


class NativeLaunch(unittest.TestCase):
    def test_each_negative_starts_a_fresh_compositor_after_full_production_live_scale(self):
        (driver.ROOT / "work").mkdir(exist_ok=True)
        for fail_production in [False, True]:
            displays, commands, active, scale = [], [], [], [1]
            @contextmanager
            def owned(command, **kwargs):
                if command[0] == "weston":
                    self.assertFalse(active, "the previous display must finish before another starts")
                    token = object()
                    active.append(token)
                    displays.append(token)
                    scale[0] = 1  # Fresh --scale=1 compositor
                    try: yield SimpleNamespace()
                    finally: active.remove(token)
                else:
                    commands.append(command)
                    self.assertEqual(scale[0], 1, "negative cannot inherit scale 2")
                    evidence = Path(command[command.index("--output") + 1])
                    fault = command[command.index("--expect-allocation-failure") + 1] if "--expect-allocation-failure" in command else None
                    if not fault:
                        self.assertIn("--live-scale", command)
                        scale[0] = 2  # Real production row's live output change
                    else:
                        self.assertNotIn("--live-scale", command)
                        (evidence / "REJECTED.json").write_text("{}")
                    def wait(timeout):
                        self.assertEqual(timeout, 180)
                        return 1 if fail_production and fault is None else 0
                    yield SimpleNamespace(wait=wait)
            original_read = Path.read_text
            def read(path, *args, **kwargs):
                if path.as_posix().endswith("/etc/os-release"): return "controlled display-free OS"
                return original_read(path, *args, **kwargs)
            def run(command, **kwargs):
                return SimpleNamespace(stdout="ready" if kwargs.get("text") else b"ready")
            with tempfile.TemporaryDirectory(dir=driver.ROOT / "work") as directory, \
                 patch.object(driver, "owned", owned), \
                 patch.object(driver, "run", run), \
                 patch.object(driver.os, "uname", return_value=SimpleNamespace(machine="x86_64"), create=True), \
                 patch.object(Path, "read_text", read):
                args = SimpleNamespace(output=directory, backend="wayland", scale=1, binary="work/app/desktop",
                                       module="work/weston-input.so", live_scale=True, allocation_negatives=True,
                                       expect_allocation_failure=None)
                if fail_production:
                    with self.assertRaisesRegex(AssertionError, "desktop driver failed"): driver.launch(args)
                else: driver.launch(args)
            self.assertEqual(len(displays), 1 if fail_production else 5)
            self.assertEqual(len(commands), 1 if fail_production else 5)
            self.assertFalse(active)


if __name__ == "__main__": unittest.main()
