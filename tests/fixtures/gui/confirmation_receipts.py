"""Display-free acceptance contract; requested modality is not observed proof."""
SCENARIOS = ["enter", "escape", "accept", "detached", "disposed", "disabled", "reattached", "owner-close", "owner-dispose"]


def validate(receipt):
    assert receipt["scenario"] in SCENARIOS
    assert receipt["backend"] in ["x11", "wayland"]
    assert receipt["compiler"]["commit"] == receipt["commit"] and receipt["compiler"]["images"]["confirmation"] == receipt["binary_sha256"], "revision mismatch"
    assert type(receipt["compiler"]["gcStress"]) is bool
    events = receipt["events"]
    assert events and all(e["pid"] == receipt["pid"] for e in events), "unowned events"
    assert [e["seq"] for e in events] == sorted(set(e["seq"] for e in events)), "event order"
    assert not any(e["type"] == "deadline" for e in events), "deadline"
    assert events[-1]["type"] == "done" and receipt["exit_code"] == 0, "normal exit"
    ready = next(e for e in events if e["type"] == "ready")
    assert receipt["scale"] in [1,2] and ready["surface"]["scaleFactor"] == receipt["scale"], "actual GTK scale"
    assert ready["scenario"] == receipt["scenario"]
    assert ready["surface"]["backend"] == {"x11": "GdkX11Display", "wayland": "GdkWaylandDisplay"}[receipt["backend"]], "actual backend"
    invoked = [e for e in events if e["type"] == "invoked"]
    results = [e for e in events if e["type"] == "result"]
    destructive = [e for e in events if e["type"] == "destructive"]
    assert len(invoked) == len(results) == 1, "repeat owner action or completion"
    expected = "accept" if receipt["scenario"] == "accept" else "cancel"
    result = results[0]
    assert result["result"] == expected and result["attempts"] == 1
    assert len(destructive) == result["actions"] == (1 if expected == "accept" else 0), "destructive action count"
    assert not any(e["type"] == "background" for e in events) and result["background"] == 0, "background action"
    progress = next(e for e in events if e["type"] == "progress")
    assert invoked[0]["seq"] < progress["seq"] < result["seq"] and all(progress[k] for k in ["timer", "promise", "io"]), "event loop stalled"
    if receipt["scenario"] != "owner-dispose":
        assert len(receipt["trapped_focus"]) >= 4 and all(n in ["Cancel", "Accept"] for n in receipt["trapped_focus"]), "focus escaped modal"
        assert receipt["pointer_repeats"] >= 4 and receipt["hotkey_repeats"] >= 4, "missing repeated input"
    if receipt["scenario"] not in ["owner-close", "owner-dispose"]:
        expected_focus = "Confirm" if receipt["scenario"] in ["enter", "escape", "accept"] else None
        assert receipt["restored_focus"] == expected_focus, "focus restoration"
    if receipt["scenario"] in ["detached", "disposed", "disabled", "reattached"]:
        next(e for e in events if e["type"] == "invoker-changed" and e["scenario"] == receipt["scenario"])
    if receipt["scenario"] in ["owner-close", "owner-dispose"]:
        next(e for e in events if e["type"] == receipt["scenario"] and e["seq"] < result["seq"])
    if receipt["scenario"] == "owner-close":
        assert any(e["type"] == "owner-close" and e.get("source") == "application" and progress["seq"] < e["seq"] < result["seq"] for e in events), "missing application close after modal progress"
