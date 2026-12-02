"""Live scale evidence must survive unrelated presentation clock origins."""
import copy
import json
from pathlib import Path
import unittest
import desktop_receipts as receipts
from test_desktop_receipts import receipt


class LiveScale(unittest.TestCase):
    def test_original_measured_failure_keeps_presenting_without_a_scale_transition(self):
        raw = json.loads(Path(__file__).with_name("live-scale-8b5d.json").read_text())
        surfaces = raw["surfaces"]
        self.assertEqual(len(surfaces), 109)
        self.assertEqual({(e["surface"], e["session"], e["scaleFactor"]) for e in surfaces}, {("0:30398520", 1, 1)})
        self.assertEqual(max(e["frame"] for e in surfaces), 337)
        self.assertEqual([e["scaleFactor"] for e in raw["scale_events"]], [1])
        self.assertEqual(raw["request"]["monotonic_us"], 88961417)
        events = sorted(surfaces + raw["scale_events"], key=lambda e: e["seq"])
        self.assertIsNone(receipts.live_scale_transition(events, surfaces[0], surfaces[0]["seq"]))

    def test_a_scale_sample_with_an_old_presented_frame_is_not_a_transition(self):
        events = receipt()
        for event in events:
            if event["type"] == "surface": event["frame"] = 7
        with self.assertRaisesRegex(AssertionError, "newly presented"):
            receipts.validate(events, "wayland", 1, True)

    def test_live_transition_requires_owned_callback_and_a_new_frame_after_measured_scale_two(self):
        transition = getattr(receipts, "live_scale_transition", None)
        self.assertTrue(callable(transition), "missing live scale frame evidence")
        baseline = dict(type="surface", seq=1, pid=42, session=1, slot=0, surface="0:abc",
                        backend="GdkWaylandDisplay", mapped=True, width=820, height=700,
                        scaleFactor=1, frame=90, presentationTime=100, complete=True)
        callback = dict(type="scale", seq=3, pid=42, session=1, scaleFactor=2)
        scaled = dict(baseline, seq=4, scaleFactor=2)
        # RAW time is deliberately far below the driver's CLOCK_MONOTONIC.
        presented = dict(scaled, seq=5, frame=91, presentationTime=101)
        events = [baseline, callback, scaled, presented]
        self.assertIsNone(transition(events[:3], baseline, 2))
        proof = transition(events, baseline, 2)
        self.assertEqual(proof["frame_before"], 90)
        self.assertEqual(proof["frame_after"], 91)
        self.assertEqual(proof["presented_seq"], 5)
        for field, value in [("surface", "0:other"), ("pid", 43), ("session", 2), ("slot", 1),
                             ("scaleFactor", 1), ("frame", 90), ("complete", False),
                             ("presentationTime", 0), ("presentationTime", 100), ("width", 821), ("height", 701)]:
            broken = copy.deepcopy(events)
            broken[-1][field] = value
            with self.subTest(field=field):
                self.assertIsNone(transition(broken, baseline, 2))
        for field, value in [("pid", 43), ("session", 2), ("scaleFactor", 1), ("seq", 2)]:
            broken = copy.deepcopy(events)
            broken[1][field] = value
            with self.subTest(callback=field):
                self.assertIsNone(transition(broken, baseline, 2))
        self.assertIsNone(transition(events, baseline, 5), "old samples cannot satisfy a new request")

    def test_receipt_uses_pre_move_geometry_after_the_existing_real_resize(self):
        events = receipt()
        first = next(e for e in events if e["type"] == "surface")
        callback = next(e for e in events if e["type"] == "scale")
        events.insert(events.index(callback), dict(first, width=820, height=700))
        for event in events:
            if event["type"] == "surface" and event["scaleFactor"] == 2:
                event.update(width=820, height=700)
        for seq, event in enumerate(events, 1): event["seq"] = seq
        receipts.validate(events, "wayland", 1, True)


if __name__ == "__main__": unittest.main()
