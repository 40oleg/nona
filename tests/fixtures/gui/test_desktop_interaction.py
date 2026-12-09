import unittest
from unittest.mock import Mock
from desktop import physical_keys
from interaction_receipts import captured_drag, cancelled


class InteractionReceipts(unittest.TestCase):
    def test_cancellation_shortcuts_use_real_evdev_press_and_release_codes(self):
        for key,code in [("1",2),("2",3),("3",4),("4",5)]:
            commands, inputs = [], []
            run = Mock()
            physical_keys("wayland",["ctrl",key],run,lambda c: commands.append(c) or "ok",inputs)
            self.assertEqual(commands,["key 29 1",f"key {code} 1",f"key {code} 0","key 29 0"])
            run.assert_not_called()
            self.assertEqual(inputs[0]["transport"],"weston-seat")

    def test_drag_requires_actual_motion_and_release_outside_original_bounds(self):
        events = [dict(type="pointerdown",seq=1,pid=42,x=220,y=80),
                  dict(type="pointermove",seq=2,pid=42,x=500,y=150),
                  dict(type="pointerup",seq=3,pid=42,x=500,y=150)]
        self.assertEqual(captured_drag(events,0,[500,150])["up"],3)
        self.assertIsNone(captured_drag(events[:2],0,[500,150]))
        self.assertIsNone(captured_drag([events[0],events[2]],0,[500,150]))
        with self.assertRaisesRegex(AssertionError,"outside"):
            captured_drag(events,0,[220,80])
        events[1]["pid"] = 43
        with self.assertRaisesRegex(AssertionError,"foreign"):
            captured_drag(events,0,[500,150])

    def test_hide_detach_and_close_must_cancel_before_subsequent_input(self):
        for marker in ["shown","detached","reopened"]:
            events = [dict(type="pointerdown",seq=1,pid=42),dict(type=marker,seq=2,pid=42)]
            self.assertEqual(cancelled(events,0,marker)["reason"],marker)
            for kind in ["pointermove","pointerup"]:
                with self.assertRaisesRegex(AssertionError,"survived"):
                    cancelled(events+[dict(type=kind,seq=3,pid=42)],0,marker)
            with self.assertRaisesRegex(AssertionError,"acquired"):
                cancelled(events[1:],0,marker)


if __name__ == "__main__": unittest.main()
