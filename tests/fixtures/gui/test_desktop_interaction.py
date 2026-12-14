import json
import unittest
import runpy
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch
import desktop_accessibility as access
import test_desktop_accessibility as access_tests
from desktop import physical_keys
from interaction_receipts import assert_released_drag, captured_drag, cancelled


class InteractionReceipts(unittest.TestCase):
    def test_scene_extents_require_exact_logical_clip_at_both_scales(self):
        with patch.dict(sys.modules, {"pyatspi": SimpleNamespace(WINDOW_COORDS=1)}):
            driver = runpy.run_path(str(Path(__file__).with_name("drive-interaction.py")))
        origin = dict(x=7, y=31)
        for scale in [1, 2]:
            for expected in [[300, 20, 1, 1], [300, 100, 64, 10], [300, 110, 64, 10]]:
                with self.subTest(scale=scale, clip=expected):
                    x, y, width, height = expected
                    bounds = SimpleNamespace(x=x+origin["x"], y=y+origin["y"], width=width, height=height)
                    component = SimpleNamespace(getExtents=Mock(return_value=bounds))
                    node = SimpleNamespace(name="Clipped text", queryComponent=lambda: component)
                    observations = []
                    check = lambda: driver["scene_extents"](node, expected, origin, scale, observations, "clip")
                    self.assertTrue(check())
                    component.getExtents.assert_called_once_with(1)
                    self.assertEqual(observations[-1]["actual"], expected)
                    self.assertEqual(observations[-1]["scale"], scale)
                    for field in ["x", "y", "width", "height"]:
                        before = getattr(bounds, field)
                        setattr(bounds, field, before + 1)
                        self.assertFalse(check(), field + " drift accepted")
                        setattr(bounds, field, before)
                    # Reproduce GtkLabel's intrinsic multiline height winning
                    # over a tiny minimum request, retaining the failing receipt.
                    bounds.height = 48
                    self.assertFalse(check())
                    self.assertEqual(observations[-1]["actual"][3], 48)

    def test_x11_held_drag_converts_point_and_skips_stationary_motion_at_both_scales(self):
        with patch.dict(sys.modules, {"pyatspi": Mock()}):
            driver = runpy.run_path(str(Path(__file__).with_name("drive-interaction.py")))
        pointer = driver["pointer_x11"]
        for scale in [1, 2]:
            fixture = access_tests.X11ClickDriver()
            fixture.setUp()
            fixture.title = "Nona scene interaction"
            fixture.geometry.update(WIDTH=str(400*scale),HEIGHT=str(340*scale))
            fixture.client_geometry = {k:int(v) for k,v in fixture.geometry.items()}
            fixture.position.update(X=str(80+171*scale),Y=str(60+31*scale))
            def run(command, **kwargs):
                kwargs.setdefault("timeout",3)
                return fixture.command(command, **kwargs)
            inputs = []
            with patch.dict(pointer.__globals__,run=run), patch.object(access.time,"monotonic",lambda:fixture.now):
                frame = SimpleNamespace(x=0,y=0,width=400,height=340)
                for point,action in [([171,31],"down"),([200,80],"move"),([200,80],"up")]:
                    pointer("42",point,frame,action,inputs,pid=1234)
            self.assertEqual([c for c in fixture.commands if c[1] in ["mousedown","mouseup","click"]],
                             [["xdotool","mousedown","1"],["xdotool","mouseup","1"]])
            self.assertEqual([c for c in fixture.commands if c[1] == "mousemove"],
                             [["xdotool","mousemove","--screen","0",str(80+200*scale),str(60+80*scale)]])
            self.assertEqual([r["device"] for r in inputs],[[171*scale,31*scale],[200*scale,80*scale],[200*scale,80*scale]])

    def test_interaction_wait_dispatches_accessibility_registration_and_removal(self):
        with patch.dict(sys.modules, {"pyatspi": Mock()}):
            driver = runpy.run_path(str(Path(__file__).with_name("drive-interaction.py")))
        # Like AT-SPI registration/removal, completion arrives only when the
        # GLib context dispatches it. A polling-only driver times out forever.
        pending = [True]
        context = SimpleNamespace(pending=lambda: pending[0],
                                  iteration=lambda _: pending.__setitem__(0, False))
        glib = SimpleNamespace(MainContext=SimpleNamespace(default=lambda: context))
        app = SimpleNamespace(poll=lambda: None)
        with patch.object(access, "GLib", glib):
            self.assertTrue(driver["observe"](app, lambda: not pending[0], "AT-SPI removal", .01))

    def test_reopen_slower_than_input_requires_a_fresh_shortcut(self):
        with patch.dict(sys.modules, {"pyatspi": Mock()}):
            driver = runpy.run_path(str(Path(__file__).with_name("drive-interaction.py")))
        for forced, delivered, failure in [(True, 1, None), (False, 1, "reopened"),
                                           (True, 13, "reopen shortcut delivery")]:
            with self.subTest(forced=forced, delivered=delivered):
                now = 0
                events = [("reopen-start", 8, 0), ("reopened", 9, 0),
                          ("reopen-start", 11, delivered), ("reopened", 12, delivered+15)]

                def seen(kind, *, after):
                    return next((dict(seq=seq) for event, seq, arrival in events
                                 if event == kind and seq > after and arrival <= now), None)

                def wait(check, description, seconds=12):
                    nonlocal now
                    deadline = now + seconds
                    while now <= deadline:
                        receipt = check()
                        if receipt:
                            return receipt
                        now += 1
                    raise TimeoutError(description)

                reopen = driver["wait_for_reopen"]
                if failure:
                    with self.assertRaisesRegex(TimeoutError, failure):
                        reopen(wait, seen, 10, forced_gc=forced)
                else:
                    self.assertEqual(reopen(wait, seen, 10, forced_gc=forced), dict(seq=12))

    def test_remapped_splitter_needs_fresh_hover_at_its_canvas_point(self):
        with patch.dict(sys.modules, {"pyatspi": Mock()}):
            driver = runpy.run_path(str(Path(__file__).with_name("drive-interaction.py")))
        match = driver["matching_scene_hover"]
        events = [
            dict(type="pointerenter", seq=85, x=228, y=135),
            dict(type="pointermove", seq=98, x=530, y=267),
            dict(type="pointerup", seq=99, x=228, y=135),
        ]
        point, origin = [228, 172], {"x": 0, "y": 37}
        self.assertIsNone(match(events, 97, point, origin))
        fresh = dict(type="pointerenter", seq=100, x=228, y=135)
        self.assertEqual(match(events + [fresh], 97, point, origin), fresh)

    def test_misrouted_remapped_splitter_moves_again_after_placement(self):
        with patch.dict(sys.modules, {"pyatspi": Mock()}):
            driver = runpy.run_path(str(Path(__file__).with_name("drive-interaction.py")))
        commands = []
        pointer_states = iter([dict(target=False, focus_resource=True, buttons=0),
                               dict(target=False, focus_resource=True, buttons=0),
                               dict(target=True, focus_resource=True, buttons=0)])

        def weston(command):
            commands.append(command)
            if command == "pointer-state":
                return "ok " + json.dumps(next(pointer_states))
            return "ok"

        sequence = iter([100, 130, 140])
        replies = []

        def wait(retry, description, seconds):
            self.assertEqual(description, "compositor routes the physical pointer to Nona")
            self.assertEqual(seconds, 6)
            self.assertIsNone(retry())  # compositor has not had time to repaint
            self.assertIsNone(retry())  # another client still owns the point
            return retry()

        with patch.object(driver["time"], "monotonic", side_effect=[0, 0.1, 0.3, 0.6]):
            before = driver["aim_wayland_splitter"](
                weston, [228, 172], 1, lambda: next(sequence), wait, replies)
        movement = ["move 204.000000 172.000000", "move 228.000000 172.000000", "pointer-state"]
        self.assertEqual(commands, ["move 228.000000 172.000000", "pointer-state",
                                    "scale 1", "focus", *movement, *movement])
        self.assertEqual(before, 140)
        self.assertTrue(json.loads(replies[-1].removeprefix("ok "))["target"])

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

    def test_release_allows_stationary_reentry_but_not_the_new_outside_motion(self):
        receipt = dict(up=153, destination=[500, 185])
        events = [
            dict(type="pointermove", seq=151, x=500, y=185),
            dict(type="pointerenter", seq=155, x=500, y=185),
            dict(type="pointermove", seq=156, x=500, y=185),
            dict(type="pointerleave", seq=158, x=50, y=173),
        ]
        assert_released_drag(events, receipt)
        events[3] = dict(type="pointermove", seq=158, x=50, y=173)
        with self.assertRaisesRegex(AssertionError, "capture survived mouse-up"):
            assert_released_drag(events, receipt)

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
