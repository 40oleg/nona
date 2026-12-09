"""Fail-closed selection matrix receipts; no display or simulated input."""
import copy
import unittest
from selection import validate_geometry


def geometry(backend="x11", scale=1, session=1):
    surface = dict(type="surface", pid=42, session=session, slot=0, surface="0:1234",
                   backend="GdkX11Display" if backend == "x11" else "GdkWaylandDisplay",
                   mapped=True, width=400, height=390, scaleFactor=scale,
                   complete=True, presentationTime=10)
    frame = dict(name="Nona desktop acceptance", role="frame", window_bounds=[0, 0, 400, 390],
                 reference=[":1.42", "/window"])
    native, raw = dict(surface, controls={}), {}
    rect = lambda values: dict(zip(["x", "y", "width", "height"], values))
    for identity, (key, name, role, bounds) in enumerate([
            ("repository", "Repository", "combo box", [12, 12, 300, 36]),
            ("branch", "Branch", "list box", [12, 60, 300, 180])], 1):
        control = dict(id=identity, epoch=1, border=rect(bounds), viewport=rect(bounds),
                       contentOrigin=dict(x=bounds[0], y=bounds[1]))
        control["content"] = dict(root=rect([0, 0, 400, 390]), rootLocal=rect([0, 0, 400, 390]),
                                  canvas=rect([0, 0, 400, 390]), canvasWindow=rect([0, 0, 400, 390]),
                                  window=rect([0, 0, 400, 390]), origin=dict(x=0, y=0),
                                  surfaceToWindow=dict(x=0, y=0), scaleFactor=scale,
                                  border=rect(bounds), viewport=rect(bounds))
        native["controls"][key] = control
        ref = [":1.42", "/" + key]
        raw[key] = dict(reference=ref, owned_pid=42, live_name=name, live_role=role,
                        validation="live", live_ancestry=[dict(child=ref, parent=frame["reference"])],
                        window_bounds=bounds)
    return surface, native, raw, frame


class SelectionGeometry(unittest.TestCase):
    def test_native_allocations_and_measured_matrix_are_required_after_open_and_reopen(self):
        for backend in ["x11", "wayland"]:
            for scale in [1, 2]:
                for session in [1, 2]:
                    values = geometry(backend, scale, session)
                    before = copy.deepcopy(values)
                    result = validate_geometry(*values, backend=backend, scale=scale, pid=42)
                    self.assertEqual(result["branch"]["border_device"], [12*scale, 60*scale, 300*scale, 180*scale])
                    self.assertEqual(values, before)

    def test_requested_environment_cannot_replace_actual_surface_evidence(self):
        for patch in [dict(scaleFactor=2), dict(backend="GdkWaylandDisplay"), dict(mapped=False),
                      dict(surface="0:0"), dict(pid=99), dict(session=0), dict(width=0)]:
            with self.subTest(patch=patch), self.assertRaises(AssertionError):
                surface, native, raw, frame = geometry()
                surface.update(patch)
                validate_geometry(surface, native, raw, frame, backend="x11", scale=1, pid=42)
        values = geometry("wayland")
        values[0]["complete"] = False
        with self.assertRaises(AssertionError):
            validate_geometry(*values, backend="wayland", scale=1, pid=42)

    def test_wrong_roles_stale_sessions_and_displaced_controls_cannot_pass(self):
        for fault in ["role", "session", "move", "shrink", "alias", "ancestry"]:
            surface, native, raw, frame = geometry()
            if fault == "role": raw["repository"]["live_role"] = "push button"
            if fault == "session": native["session"] = 2
            if fault == "move": native["controls"]["branch"]["border"]["x"] += 1
            if fault == "shrink": native["controls"]["branch"]["viewport"]["width"] -= 1
            if fault == "alias": native["controls"]["branch"]["id"] = native["controls"]["repository"]["id"]
            if fault == "ancestry": raw["branch"]["live_ancestry"] = []
            with self.subTest(fault=fault), self.assertRaises(AssertionError):
                validate_geometry(surface, native, raw, frame, backend="x11", scale=1, pid=42)


if __name__ == "__main__":
    unittest.main()
