import unittest
from confirmation_receipts import SCENARIOS, validate


def receipt(scenario="enter", backend="x11"):
    accept = scenario == "accept"
    events = [dict(type="ready", scenario=scenario, surface=dict(backend={"x11": "GdkX11Display", "wayland": "GdkWaylandDisplay"}[backend])),
              dict(type="invoked", attempts=1), dict(type="progress", timer=True, promise=True, io=True)]
    if scenario in ["detached", "disposed", "disabled", "reattached"]: events.append(dict(type="invoker-changed", scenario=scenario))
    if scenario in ["owner-close", "owner-dispose"]: events.append(dict(type=scenario))
    if accept: events.append(dict(type="destructive", actions=1))
    events.extend([dict(type="result", result="accept" if accept else "cancel", actions=int(accept), attempts=1, background=0), dict(type="done")])
    return dict(scenario=scenario, backend=backend, pid=42, exit_code=0, trapped_focus=["Cancel", "Accept"] * 2,
                restored_focus="Confirm" if scenario in ["enter", "escape", "accept"] else None, pointer_repeats=4, hotkey_repeats=4,
                events=[dict(e, seq=i+1, pid=42) for i, e in enumerate(events)])


class ConfirmationReceipts(unittest.TestCase):
    def test_all_scenarios_on_each_actual_backend(self):
        for backend in ["x11", "wayland"]:
            for scenario in SCENARIOS: validate(receipt(scenario, backend))

    def test_safe_default_requires_cancel_and_accept_requires_one_action(self):
        for scenario in ["enter", "escape", "accept"]:
            value = receipt(scenario); result = next(e for e in value["events"] if e["type"] == "result")
            result["result"] = "cancel" if scenario == "accept" else "accept"
            with self.assertRaises(AssertionError): validate(value)
        value = receipt("accept"); next(e for e in value["events"] if e["type"] == "result")["actions"] = 2
        with self.assertRaisesRegex(AssertionError, "action count"): validate(value)

    def test_input_modality_and_focus_must_be_observed(self):
        for change in [dict(trapped_focus=["Confirm"] * 4), dict(trapped_focus=[]), dict(pointer_repeats=0), dict(hotkey_repeats=0), dict(restored_focus="Background")]:
            value = receipt(); value.update(change)
            with self.assertRaises(AssertionError): validate(value)
        value = receipt("reattached"); value["restored_focus"] = "Confirm"
        with self.assertRaisesRegex(AssertionError, "focus restoration"): validate(value)
        value = receipt(); next(e for e in value["events"] if e["type"] == "result")["background"] = 1
        with self.assertRaisesRegex(AssertionError, "background action"): validate(value)

    def test_no_repeat_delivery_or_false_event_loop_progress(self):
        for event in [dict(type="invoked", attempts=2), dict(type="result", result="cancel", actions=0, attempts=1, background=0)]:
            value = receipt(); value["events"].insert(-1, dict(event, pid=42, seq=4.5))
            with self.assertRaises(AssertionError): validate(value)
        for field in ["timer", "promise", "io"]:
            value = receipt(); next(e for e in value["events"] if e["type"] == "progress")[field] = False
            with self.assertRaisesRegex(AssertionError, "stalled"): validate(value)

    def test_reject_wrong_backend_owner_or_exit(self):
        for change in [dict(backend="wayland"), dict(pid=99), dict(exit_code=1)]:
            value = receipt(); value.update(change)
            with self.assertRaises(AssertionError): validate(value)
        value = receipt(); value["events"].pop()
        with self.assertRaises(AssertionError): validate(value)
