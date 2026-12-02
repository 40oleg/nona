"""Physical append preconditions, independent of the display transport."""
import json
from pathlib import Path
import unittest
from unittest.mock import Mock
from types import SimpleNamespace
import desktop
import desktop_accessibility as access


class Editing(unittest.TestCase):
    def test_original_failure_is_an_invalid_append_precondition(self):
        original = json.loads(Path(__file__).with_name("preedit-fd822ec9.json").read_text(encoding="utf-8"))
        states = original["text_observations"]
        self.assertEqual([(s["actual"], s["character_count"]) for s in states], [("gateway", 7), ("", 0)])
        self.assertNotIn("selections", states[0])  # historical selection was not observed
        keys = original["keys"]
        self.assertEqual(keys[3:5], [["shift", "Tab"], ["ctrl", "shift", "u"]])
        self.assertNotIn(["End"], keys)
        self.assertEqual([e["text"] for e in original["input_events"]], [""])
        observed = []
        desktop.prepare_append("gateway", lambda *args, **kw: observed.append((args, kw)),
                               Mock(), Mock())
        self.assertEqual(observed[-1][1], dict(caret=7, selections=[]))

    def test_original_native_empty_text_still_fails_gateway_expectation(self):
        original = json.loads(Path(__file__).with_name("preedit-fd822ec9.json").read_text(encoding="utf-8"))
        observations = []
        for state in original["text_observations"]:
            node = SimpleNamespace(name=state["name"], getRoleName=lambda: "text",
                queryText=lambda: SimpleNamespace(characterCount=state["character_count"],
                                                  getText=lambda start, end: state["actual"]))
            if state["actual"] == "gateway":
                access.assert_text(node, "gateway", observations, state["stage"])
            else:
                with self.assertRaises(AssertionError):
                    access.assert_text(node, "gateway", observations, state["stage"])
        self.assertEqual(observations[-1]["actual"], "")
        self.assertEqual(observations[-1]["character_count"], 0)

    def test_append_uses_physical_end_even_if_text_was_already_unselected(self):
        for expected in ["gateway", "gateway🐈", ""]:
            calls = []
            desktop.prepare_append(expected,
                lambda *args, **kwargs: calls.append(("read", args, kwargs)),
                lambda *names: calls.append(("key", names)),
                lambda: calls.append(("delivered",)))
            self.assertEqual([c[0] for c in calls], ["read", "key", "delivered", "read"])
            self.assertEqual(calls[1], ("key", ("End",)))
            self.assertEqual(calls[-1][2], dict(caret=len(expected), selections=[]))

    def test_both_physical_backends_support_end_selection_and_replacement_keys(self):
        for names, codes in [(('End',), [107]), (('Left',), [105]),
                             (('shift', 'Right'), [42, 106]), (('shift', 'Left'), [42, 105]),
                             (('7',), [8]), (('8',), [9])]:
            for backend in ["x11", "wayland"]:
                with self.subTest(backend=backend, names=names):
                    run, weston, receipts = Mock(), Mock(return_value="ok"), []
                    desktop.physical_keys(backend, names, run, weston, receipts)
                    if backend == "x11":
                        run.assert_called_once_with(["xdotool", "key", "--clearmodifiers", "+".join(names)])
                        weston.assert_not_called()
                    else:
                        self.assertEqual([c.args[0] for c in weston.call_args_list],
                            [f"key {n} 1" for n in codes] + [f"key {n} 0" for n in reversed(codes)])
                        run.assert_not_called()
                    self.assertEqual(receipts[-1]["keys"], names)
                    self.assertEqual(receipts[-1]["transport"], "XTest" if backend == "x11" else "weston-seat")

    def test_failed_native_key_delivery_cannot_produce_a_receipt(self):
        for backend in ["x11", "wayland"]:
            receipts = []
            with self.assertRaises(RuntimeError):
                desktop.physical_keys(backend, ("End",), Mock(side_effect=RuntimeError("XTest")),
                                      Mock(side_effect=RuntimeError("Weston")), receipts)
            self.assertEqual(receipts, [])

    def test_native_rows_remain_independent_and_locally_serial(self):
        workflow = Path(__file__).resolve().parents[3] / ".github/workflows/gui-desktop.yml"
        source = workflow.read_text(encoding="utf-8")
        self.assertIn('max-parallel: 4', source)
        for setting in ['backend: [x11, wayland]', 'scale: [1, 2]', 'gc: ["off", "on"]',
                        'NONA_TEST_CONCURRENCY: "1"', 'fail-fast: false',
                        'name: gui-desktop-${{ matrix.backend }}-${{ matrix.scale }}-${{ matrix.gc }}']:
            self.assertIn(setting, source)


if __name__ == "__main__": unittest.main()
