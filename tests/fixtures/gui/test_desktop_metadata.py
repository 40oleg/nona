import copy
import unittest
from window_metadata import validate


def receipt(name="focus",scale=1):
    middle = ([dict(type="focus", control="First"), dict(type="focus", control="Second")]
              if name == "focus" else [dict(type="activation", active=False), dict(type="activation", active=True)])
    events = [dict(type="ready", fixture=name, surface=dict(backend="GdkWaylandDisplay",scaleFactor=scale)), dict(type="activation", active=True), *middle,
              dict(type="metadata", title="Nona metadata changed", iconName="document-open", minWidth=420, minHeight=280),
              dict(type="resize", width=420, height=280), dict(type="done")]
    return dict(backend="wayland", scale=scale, fixture=name, pid=42, peer_pid=43, departure_after=2,
                compiler=dict(commit="abc",images={name:"def"},gcStress=False),commit="abc",binary_sha256="def",
                focus_end=4, observed_title="Nona metadata changed", native_size=[420, 280], exit_code=0,
                events=[dict(e, seq=i+1, pid=42) for i, e in enumerate(events)])


class MetadataReceipts(unittest.TestCase):
    def test_requested_scale_cannot_replace_actual_scale_or_device_minimum(self):
        value=receipt();value["scale"]=2;value["events"][0]["surface"]["scaleFactor"]=1
        with self.assertRaisesRegex(AssertionError,"actual GTK scale"): validate(value)
        value=receipt();value["scale"]=2;value["backend"]="x11"
        value["events"][0]["surface"].update(backend="GdkX11Display",scaleFactor=2)
        with self.assertRaisesRegex(AssertionError,"native minimum"): validate(value)

    def test_separate_control_and_application_focus_receipts(self):
        for backend in ["x11", "wayland"]:
            for scale in [1,2]:
                for name in ["focus", "activation"]:
                    value = receipt(name,scale); value["backend"] = backend
                    value["events"][0]["surface"]["backend"] = {"x11": "GdkX11Display", "wayland": "GdkWaylandDisplay"}[backend]
                    value["native_size"] = [420*scale,280*scale] if backend=="x11" else [420,280]
                    validate(value)

    def test_control_focus_must_not_be_reported_as_activation(self):
        value = receipt()
        value["events"].insert(4, dict(type="activation", active=False, pid=42, seq=4.5))
        value["focus_end"] = 4.5
        with self.assertRaisesRegex(AssertionError, "control focus"):
            validate(value)

    def test_departure_and_return_require_separate_application_and_both_edges(self):
        for index in [2, 3]:
            value = receipt("activation"); del value["events"][index]
            with self.assertRaises((AssertionError, StopIteration)):
                validate(value)
        value = receipt("activation"); value["peer_pid"] = 42
        with self.assertRaisesRegex(AssertionError, "same application"):
            validate(value)

    def test_requested_metadata_is_insufficient_without_native_observations(self):
        for change in [dict(observed_title="old title"), dict(native_size=[419, 280]), dict(exit_code=1)]:
            value = receipt(); value.update(change)
            with self.assertRaises(AssertionError): validate(value)
        value = receipt(); value["events"][5]["width"] = 1
        with self.assertRaisesRegex(AssertionError, "minimum logical"):
            validate(value)

    def test_reject_unowned_events_and_missing_normal_close(self):
        for index in [0, 3, 6]:
            value = copy.deepcopy(receipt()); value["events"][index]["pid"] = 99
            with self.assertRaisesRegex(AssertionError, "unowned"):
                validate(value)
        value = receipt(); value["events"].pop()
        with self.assertRaisesRegex(AssertionError, "close normally"):
            validate(value)

    def test_environment_request_cannot_replace_actual_gdk_backend(self):
        value = receipt(); value["backend"] = "x11"
        with self.assertRaisesRegex(AssertionError, "actual GDK backend"):
            validate(value)

    def test_compiler_revision_and_binary_must_match(self):
        for field in ["commit","binary_sha256"]:
            value=receipt();value[field]="other"
            with self.assertRaisesRegex(AssertionError,"revision mismatch"): validate(value)
