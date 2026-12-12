"""Fail-closed evidence admission for the physical #692 desktop matrix."""
import re

CASES = ("paste-8000", "navigation", "keyboard-selection", "pointer-selection", "copy-paste",
         "wrap-scroll", "newline", "submit", "composition-commit", "composition-cancel",
         "composition-submit", "focus-preedit", "read-only", "copy-logs", "copy-sql", "copy-diff",
         "copy-cells", "append", "trim", "trim-selected", "follow-end", "capacity", "clipboard",
         "whole-log", "clipboard-replacement", "clipboard-empty", "clipboard-boundary",
         "clipboard-rejection", "clipboard-closed-writer")


def utf16_length(value):
    return len(value.encode("utf-16-le")) // 2


def whole_log():
    # Independent expected data, not extracted from the Nona sample's events.
    return "".join("log %04d: Привет 🐈 %s\n" % (i, "Ж" * 80) for i in range(1500))


def payload():
    prefix = '{\n  "question": "Привет 🐈",\n  "lines": [\n'
    lines = ',\n'.join('    "строка %03d: 東京 🐈"' % i for i in range(180))
    value = prefix + lines + '\n  ],\n  "padding": "'
    suffix = '🐈"\n}'
    return value + "Ж" * (8000 - utf16_length(value + suffix)) + suffix


def live(state, pid, *, require_focus=True):
    assert state.get("pid") == pid and state.get("validation") == "live", "foreign or cached accessibility"
    assert type(state.get("focused")) is bool, "missing native focus observation"
    if require_focus: assert state["focused"], "unfocused native text"
    ref = state.get("reference")
    assert isinstance(ref, (tuple, list)) and len(ref) == 2 and all(isinstance(v, str) and v for v in ref), "missing native reference"
    assert isinstance(state.get("actual"), str), "missing actual accessible text"
    assert state["actual"] == state.get("expected"), "incorrect accessible text"
    assert type(state.get("caret")) is int and 0 <= state["caret"] <= len(state["actual"]), "incorrect accessible caret"
    assert isinstance(state.get("selections"), list), "missing accessible selection"
    for selection in state["selections"]:
        assert len(selection) == 2 and all(type(v) is int for v in selection), "invalid native selection"
        assert 0 <= selection[0] < selection[1] <= len(state["actual"]), "incorrect native selection range"


def probe(value, receipt, text):
    state = value.get("state", {})
    live(state, receipt["owned_pid"])
    offset = value.get("offset")
    assert type(offset) is int and offset == state["caret"] and state["actual"] == text, "unbound native hit test"
    assert state["selections"] == [] and value.get("text") == text[offset:offset+16], "incorrect visible probe text"
    point, bounds = value.get("point", []), value.get("bounds", [])
    assert len(point) == 2 and len(bounds) == 4 and 0 < point[0] < bounds[2] and 0 < point[1] < bounds[3], "probe outside native viewport"
    index = value.get("input_index")
    assert type(index) is int and 0 <= index < len(receipt["inputs"]), "missing physical viewport probe"
    physical = receipt["inputs"][index]
    assert physical.get("pointer") == state.get("name") and physical.get("pid") == state["pid"], "foreign viewport input"
    assert physical.get("control_point") == point, "unbound physical hit-test point"
    assert physical.get("atspi", {}).get("window_bounds") == bounds, "unbound viewport bounds"


def validate(receipt):
    assert receipt.get("backend") in ["x11", "wayland"] and receipt.get("scale") in [1, 2], "invalid matrix row"
    assert type(receipt.get("gc")) is bool, "missing GC mode"
    assert re.fullmatch(r"[0-9a-f]{40}", receipt.get("source", "")), "missing source revision"
    image = receipt.get("image", {})
    assert image.get("source") == receipt["source"] and image.get("build") == "production", "unbound image revision"
    assert image.get("clean") is True, "uncommitted source cannot certify a revision"
    assert image.get("gcStress") is receipt["gc"] and re.fullmatch(r"[0-9a-f]{64}", image.get("sha256", "")), "unbound compiler mode/image"
    surface = receipt.get("surface", {})
    assert surface.get("backend") == ("GdkX11Display" if receipt["backend"] == "x11" else "GdkWaylandDisplay"), "wrong observed backend"
    assert surface.get("scaleFactor") == receipt["scale"] and surface.get("mapped") is True and surface.get("presented") is True, "unpresented or wrong-scale surface"
    pid = receipt.get("owned_pid")
    assert type(pid) is int and pid > 0, "missing application ownership"
    assert type(receipt.get("peer_pid")) is int and receipt["peer_pid"] > 0 and receipt["peer_pid"] != pid, "missing independent clipboard process"
    inputs = receipt.get("inputs", [])
    transport = "XTest" if receipt["backend"] == "x11" else "weston-seat"
    assert inputs and all(i.get("transport") == transport and i.get("pid") in [pid, receipt.get("peer_pid")] for i in inputs), "missing physical input"
    for name in CASES:
        case = receipt.get("cases", {}).get(name)
        assert case, "missing case " + name
        live(case["before"], pid)
        live(case["after"], pid)
        assert case["before"]["reference"] == case["after"]["reference"], "native control identity changed"
        assert 0 <= case["input_start"] < case["input_end"] <= len(inputs), "missing case input " + name
    cases = receipt["cases"]
    requests, sequences, paste_sequences = [], [], []
    for name, action, expected in [
        ("whole-log", "whole-log", whole_log()), ("clipboard-replacement", None, "https://example.invalid/Ж/🐈?q=東京%20тест"),
        ("clipboard-empty", "empty", ""), ("clipboard-boundary", "boundary", "界" * 1048576),
        ("clipboard-rejection", "rejection", "界" * 1048576), ("clipboard-closed-writer", "closed-writer", whole_log()),
    ]:
        case = cases[name]
        write = case.get("write", {})
        assert write.get("pid") == pid and type(write.get("seq")) is int and write["seq"] > 0, "foreign or missing clipboard action"
        sequences.append(write["seq"])
        assert write.get("type") == ("clipboard-case" if action else "clipboard") and write.get("action") == action, "incorrect clipboard action"
        if action:
            assert write.get("rejected") == (5 if action == "rejection" else 0), "missing atomic clipboard rejection"
            assert write.get("lines") == 1500 and write.get("units") == utf16_length(whole_log()), "missing whole data model"
        else: assert write.get("text") == expected, "incorrect replacement write"
        offer = case.get("offer", {})
        assert offer.get("pid") == receipt["peer_pid"] and offer.get("type") == "offer" and offer.get("local") is False, "foreign or local clipboard offer"
        assert type(offer.get("request")) is int and offer["request"] > 0, "missing fresh clipboard request"
        requests.append(offer["request"])
        assert offer.get("present") is True and offer.get("text") == expected and "error" not in offer, "missing or incorrect remote clipboard text"
        key = case.get("paste_key", {})
        assert key.get("type") == "key" and key.get("pid") == receipt["peer_pid"] and key.get("keyval") == 118 and type(key.get("modifiers")) is int and key["modifiers"] & 4, "missing native peer Ctrl+V"
        assert type(offer.get("seq")) is int and type(key.get("seq")) is int and key["seq"] > offer["seq"] > 0, "stale native paste key"
        paste_sequences.append(key["seq"])
        external, sink = case.get("external", {}), case.get("sink", {})
        live(external, receipt["peer_pid"]); live(sink, receipt["peer_pid"])
        assert sink["actual"] == "clipboard witness " + name and sink["reference"] == external["reference"], "missing nonempty paste witness"
        assert external["actual"] == expected, "truncated or incorrect physical whole clipboard paste"
        index = case.get("paste_input")
        assert type(index) is int and case["input_start"] <= index < case["input_end"], "unbound clipboard paste"
        assert inputs[index].get("pid") == receipt["peer_pid"] and inputs[index].get("keys") == ["ctrl", "v"], "missing physical peer paste"
        if name == "clipboard-empty":
            prepared = case.get("prepared", {})
            live(prepared, receipt["peer_pid"])
            assert prepared["actual"] == "" and prepared["caret"] == 0 and prepared["selections"] == [] and prepared["reference"] == sink["reference"], "missing empty paste preparation"
            clear = case.get("clear_input")
            assert type(clear) is int and case["input_start"] < clear < index, "unbound empty paste preparation"
            assert inputs[clear].get("pid") == receipt["peer_pid"] and inputs[clear].get("keys") == ["BackSpace"], "missing physical empty preparation"
            assert inputs[clear-1].get("pid") == receipt["peer_pid"] and inputs[clear-1].get("keys") == ["ctrl", "a"], "missing physical witness selection"
    assert requests == sorted(set(requests)) and sequences == sorted(set(sequences)) and paste_sequences == sorted(set(paste_sequences)), "stale clipboard evidence"
    excerpt = cases["whole-log"].get("excerpt", {})
    live(excerpt, pid, require_focus=False)
    assert excerpt["actual"] == "".join(whole_log().splitlines(keepends=True)[:40]), "incorrect bounded rendering"
    assert cases["whole-log"]["write"].get("renderedUnits") == utf16_length(excerpt["actual"]) < 65535, "unbounded log rendering"
    capabilities = receipt.get("capabilities", {})
    gtk = capabilities.get("gtk", [])
    assert len(gtk) == 3 and all(type(v) is int for v in gtk) and gtk[:2] >= [4, 14], "missing GTK baseline capability regression"
    assert capabilities.get("geometry") == "physical-caret" and capabilities.get("pid") == pid, "incorrect geometry capability evidence"
    bounds = capabilities.get("bounds", {})
    assert bounds.get("validation") == "live" and bounds.get("owned_pid") == pid, "missing live component capability"
    assert bounds.get("reference") == capabilities.get("reference") == cases["paste-8000"]["after"]["reference"], "foreign capability control"
    if gtk[:2] == [4, 14]:
        assert capabilities.get("character_extents") == "NotSupported", "missing real GTK 4.14 negative capability check"
    assert cases["paste-8000"]["after"]["actual"] == payload(), "incorrect large Unicode paste"
    steps = cases["navigation"].get("steps", [])
    assert len(steps) == 3, "missing native navigation observations"
    for step in steps: live(step, pid)
    assert [step["caret"] for step in steps] == [0, 2, payload().index("\n", 2)], "incorrect native navigation"
    assert all(step["actual"] == payload() and step["selections"] == [] for step in steps), "navigation changed text/selection"
    scrolling = cases["wrap-scroll"]
    for name in ["top", "bottom", "wrap_before", "wrap_after"]:
        probe(scrolling.get(name, {}), receipt, scrolling["after"]["actual"])
    assert scrolling["bottom"]["offset"] > scrolling["top"]["offset"], "scroll did not move visible content"
    a, b = scrolling["wrap_before"], scrolling["wrap_after"]
    assert a["bounds"] == b["bounds"] and a["point"][0] == b["point"][0] and a["point"][1] < b["point"][1] and a["offset"] < b["offset"], "long word did not wrap"
    assert "\n" not in scrolling["after"]["actual"][scrolling["wrap_before"]["offset"]:scrolling["wrap_after"]["offset"]], "line break mistaken for word wrapping"
    for name in ["keyboard-selection", "pointer-selection"]:
        state = cases[name]["after"]
        assert state["selections"] and "\n" in state["actual"][slice(*state["selections"][0])], "missing cross-line selection"
    for name, suffix in [("composition-commit", "🐈"), ("composition-cancel", "x"), ("composition-submit", "A")]:
        assert cases[name]["after"]["actual"] == cases[name]["before"]["actual"] + suffix, "incorrect composition result"
    assert cases["focus-preedit"]["before"]["actual"] == cases["focus-preedit"]["after"]["actual"], "focus transition leaked preedit"
    assert cases["newline"]["after"]["actual"].endswith("\n"), "Enter did not insert newline"
    assert cases["read-only"]["after"].get("editable") is False, "output is editable"
    assert cases["read-only"]["after"]["actual"] == cases["read-only"]["before"]["actual"], "read-only insertion succeeded"
    for name in ["copy-paste", "copy-logs", "copy-sql", "copy-diff", "copy-cells", "clipboard"]:
        external = cases[name].get("external", {})
        live(external, receipt.get("peer_pid"))
        expected = receipt.get("clipboard") if name == "clipboard" else cases[name]["after"]["actual"]
        assert external["actual"] == expected, "incorrect physical copy/paste " + name
    for name in ["append", "trim", "follow-end"]:
        case = cases[name]
        retained = case.get("retained", {})
        live(retained, pid)
        trim = case.get("trim")
        assert type(trim) is int and trim >= 0, "missing trim count"
        assert retained["actual"] == case["after"]["actual"] and retained["reference"] == case["before"]["reference"], "foreign retention observation"
        assert retained["caret"] == max(0, case["before"]["caret"] - trim), "caret moved during update"
        assert retained["selections"] == [[max(0, a-trim), max(0, b-trim)] for a, b in case["before"]["selections"]], "selection moved during update"
    for name in ["append", "trim"]:
        case = cases[name]
        before, after = case.get("visible_before", {}), case.get("visible_after", {})
        probe(before, receipt, case["before"]["actual"])
        probe(after, receipt, case["after"]["actual"])
        assert before.get("text") and before.get("text") == after.get("text"), "missing retained visible content"
        assert before["point"] == after["point"] and before["bounds"] == after["bounds"] and after["offset"] == before["offset"] - case["trim"], "viewport moved"
    follow = cases["follow-end"]
    probe(follow.get("visible_end", {}), receipt, follow["after"]["actual"])
    assert follow["after"]["actual"].endswith("END 🐈\n") and follow["visible_end"]["offset"] >= len(follow["after"]["actual"]) - len("END 🐈\n"), "missing visible followEnd marker"
    assert cases["trim-selected"]["after"]["caret"] == 0 and cases["trim-selected"]["after"]["selections"] == [], "removed selection did not clamp"
    boundary = cases["capacity"].get("boundary", {})
    assert boundary.get("length") == 65535 and boundary.get("rejected") == 4 and boundary.get("unchanged") is True, "missing atomic boundary rejection"
    native_output = cases["capacity"].get("native_output", {})
    live(native_output, pid, require_focus=False)
    assert native_output["actual"] == "界" * 65535 and native_output["caret"] == 0 and native_output["selections"] == [], "capacity rejection changed native output"
    assert cases["capacity"]["after"]["actual"] == "界" * 65535, "native paste exceeded capacity"
    peer = receipt.get("external", {})
    assert receipt.get("peer_pid") != pid, "clipboard peer shares application"
    live(peer, receipt.get("peer_pid"))
    assert peer["actual"] == receipt.get("clipboard") and peer["actual"].startswith("https://example.invalid/"), "wrong external paste"
    submits = receipt.get("submissions", [])
    assert len(submits) == 1 and submits[0].get("pid") == pid, "missing or repeated Ctrl+Enter submission"
    captures = receipt.get("captures", [])
    assert captures and all(c.get("bytes", 0) > 0 and c.get("colors", 0) > 8 and c.get("width", 0) > 0 and c.get("height", 0) > 0 and re.fullmatch(r"[0-9a-f]{64}", c.get("sha256", "")) for c in captures), "missing native screenshot"
    assert all(receipt.get("cleanup", {}).get(k) is True for k in ["application", "peer", "driver", "display", "manager"]), "unconfirmed cleanup"
    return receipt
