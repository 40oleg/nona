"""Evidence contract for the isolated host chooser, independent of GTK APIs."""
SCENARIOS = ["matching", "unicode", "switch", "mime", "cancel", "cancel-request", "detached", "owner-close", "owner-dispose", "reopen"]


def validate(receipt):
    assert receipt["scenario"] in SCENARIOS
    assert receipt["backend"] in ["x11", "wayland"] and receipt["scale"] in [1, 2]
    assert receipt["compiler"]["commit"] == receipt["commit"] and receipt["compiler"]["sha256"] == receipt["binary_sha256"], "revision mismatch"
    assert type(receipt["expected_gc"]) is bool and type(receipt["compiler"]["gcStress"]) is bool and receipt["compiler"]["gcStress"] == receipt["expected_gc"], "compiler GC row mismatch"
    events = receipt["events"]
    assert events and all(e["pid"] == receipt["pid"] for e in events), "unowned events"
    assert [e["seq"] for e in events] == sorted(set(e["seq"] for e in events)), "event order"
    assert not any(e["type"] in ["deadline", "error", "background", "repeated"] for e in events), "failed or repeated action"
    assert events[-1]["type"] == "done" and receipt["exit_code"] == 0, "normal exit"
    ready = next(e for e in events if e["type"] == "ready")
    assert ready["scenario"] == receipt["scenario"]
    assert ready["surface"]["backend"] == {"x11":"GdkX11Display", "wayland":"GdkWaylandDisplay"}[receipt["backend"]]
    assert ready["surface"]["scaleFactor"] == receipt["scale"], "actual GTK scale"
    results = [e for e in events if e["type"] == "result"]
    invoked = [e for e in events if e["type"] == "invoked"]
    expected_count = 2 if receipt["scenario"] == "reopen" else 1
    assert len(results) == len(invoked) == expected_count, "completion count"
    for index, result in enumerate(results):
        assert result["request"] == invoked[index]["request"] == index + 1
        progress = next(e for e in events if e["type"] == "progress" and e["request"] == index + 1)
        assert invoked[index]["seq"] < progress["seq"] < result["seq"] and all(progress[k] for k in ["timer","promise","io"]), "background progress"
    expected = receipt["expected_path"]
    assert results[-1]["path"] == expected, "selected path"
    if receipt["scenario"] == "reopen":
        reopened = next(e for e in events if e["type"] == "reopened")
        closing = next((e for e in events if e["type"] == "owner-reopening" and e["request"] == 1), None)
        assert closing and reopened["surface"]["mapped"], "missing close or remap"
        assert results[0]["path"] is None and reopened["surface"]["session"] > ready["surface"]["session"], "stale session"
        assert invoked[0]["seq"] < closing["seq"] < min(reopened["seq"], results[0]["seq"]), "stale session"
        assert max(reopened["seq"], results[0]["seq"]) < invoked[1]["seq"], "stale session"
    action = {"detached":"invoker-detached", "cancel-request":"cancel-request", "owner-close":"owner-close", "owner-dispose":"owner-dispose"}.get(receipt["scenario"])
    if action:
        assert any(e["type"] == action and invoked[0]["seq"] < e["seq"] < results[0]["seq"] for e in events), "missing lifecycle action"
    if receipt["scenario"] == "owner-close":
        assert any(e["type"] == "owner-close" and e.get("source") == "application" and progress["seq"] < e["seq"] < results[0]["seq"] for e in events), "missing application close after modal progress"
    if receipt["scenario"] in ["matching","unicode","switch","mime"]:
        assert receipt["visible"][0] == ["match.png", "猫 café.png"] and receipt["hidden"][0] == ["model.gguf", "note.txt"], "initial filter"
    if receipt["scenario"] in ["switch","mime"]:
        assert receipt["filter_switch"] == ("Models" if receipt["scenario"] == "switch" else "Text MIME")
        assert receipt["visible"][1] == (["model.gguf"] if receipt["scenario"] == "switch" else ["model.gguf", "note.txt"]), "switched filter"
        assert receipt["hidden"][1] == ["match.png", "猫 café.png"], "nonmatching files"
    absence = receipt["absence"]
    assert [o["name"] for o in absence] == [name for group in receipt["hidden"] for name in group], "absence observation coverage"
    assert all(o["status"] == "target-absent" and not o["errors"] and o["owned_pid"] == receipt["pid"] for o in absence), "incomplete absence observation"
    if receipt["scenario"] not in ["owner-close","owner-dispose"]:
        assert receipt["restored_focus"] == (None if receipt["scenario"] == "detached" else "Choose file"), "focus restoration"
    if receipt["scenario"] == "detached":
        assert receipt["fallback_focus"] == dict(name="Background",pid=receipt["pid"],focused=False), "fallback focus observation"
