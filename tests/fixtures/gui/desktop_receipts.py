"""Pure acceptance assertions. Environment requests are never desktop evidence."""
import math


def _rect(value, description):
    assert isinstance(value, dict), "missing " + description
    result = [value.get(k) for k in ["x", "y", "width", "height"]]
    assert all(type(v) in [int, float] and math.isfinite(v) for v in result), "nonfinite " + description
    assert result[2] > 0 and result[3] > 0, "empty " + description
    return result


def _content_space(actual, frame, surface):
    content = actual.get("content")
    assert isinstance(content, dict), "missing semantic content queries"
    root = _rect(content.get("root"), "semantic root")
    local = _rect(content.get("rootLocal"), "semantic root allocation")
    canvas = _rect(content.get("canvas"), "render canvas")
    window = _rect(content.get("window"), "real window")
    canvas_window = _rect(content.get("canvasWindow"), "canvas window bounds")
    origin, native = content["origin"], content["surfaceToWindow"]
    assert all(type(p.get(k)) in [int, float] and math.isfinite(p[k])
               for p in [origin, native] for k in ["x", "y"]), "nonfinite native transform"
    assert content.get("scaleFactor") == surface["scaleFactor"], "native widget scale mismatch"
    assert window == frame["window_bounds"], "window/content confusion"
    assert all(type(surface[k]) is int and surface[k] >= window[i+2] + abs(native[axis])
               for i, (k, axis) in enumerate([("width", "x"), ("height", "y")])), "clipped native surface/transform"
    # Production uses ordinary GtkOverlay allocation of its GtkDrawingArea child
    # (no CSS/custom transform). With native identity/parent checks in command 15,
    # these measured local/window axes and allocations establish translation only.
    # A displaced/shrunk canvas must fail; the control cannot supply its own basis.
    # Decorations may consume either axis. No header size is assumed here.
    assert local == [0, 0, *root[2:]], "semantic root local allocation"
    assert canvas == local, "displaced or shrunk render canvas"
    assert canvas_window == root, "canvas/semantic root transform mismatch"
    assert [origin["x"], origin["y"]] == root[:2], "canvas origin mismatch"
    assert root[0] >= 0 and root[1] >= 0 and [root[0]+root[2], root[1]+root[3]] == window[2:], "semantic root/window allocation"
    return content


def _device_edges(rect, scale):
    # Corroboration only: nearest device-pixel boundaries, half ties toward +inf.
    # Use measured far edges, not separately rounded origins and sizes. Exact
    # fixture equality below uses the full translated native floats, never this.
    x, y, width, height = rect
    return [math.floor(edge * scale + 0.5) for edge in [x, y, x+width, y+height]]


def _control_observations(native, raw, frame, fixture, surface):
    """Compare independently queried GTK borders and clipping viewports.

    AT-SPI WINDOW extents remain raw: GTK 4.14 uses a content origin and a
    border size. They establish live input identity, not the border position.
    No retained application geometry participates in either measurement.
    """
    for field in ["pid", "session", "slot", "surface", "scaleFactor"]:
        assert native.get(field) == surface[field], "foreign native allocation " + field
    assert observed_surface(surface, "wayland" if surface.get("backend") == "GdkWaylandDisplay" else "x11"), "allocation surface is not mapped/presented"
    scale = native["scaleFactor"]
    assert scale in [1, 2], "unmeasured native scale"
    assert frame["role"] == "frame" and frame["name"] == "Nona desktop acceptance", "wrong native window"
    assert frame["window_bounds"] == [0, 0, *fixture["contentSize"]], "window allocation"
    result = {}
    content_identity = None
    for key, name, role in [("input", "Service name", "text"), ("run", "Run service", "push button")]:
        assert key in native["controls"] and key in raw, "missing actual control " + key
        actual, accessible = native["controls"][key], raw[key]
        assert actual["id"] > 0 and actual["epoch"] > 0, "missing native control identity"
        assert accessible["owned_pid"] == surface["pid"], "foreign accessible PID"
        assert (accessible["live_name"], accessible["live_role"], accessible["validation"]) == (name, role, "live"), "wrong live control"
        current, visited = tuple(accessible["reference"]), set()
        frame_ref = tuple(frame["reference"])
        for edge in accessible["live_ancestry"]:
            assert tuple(edge["child"]) == current and current not in visited, "broken live ancestry"
            visited.add(current)
            current = tuple(edge["parent"])
            assert current[0] == frame_ref[0], "foreign live ancestry"
            if current == frame_ref: break
        assert current == frame_ref, "control outside native window ancestry"
        content = _content_space(actual, frame, surface)
        identity = {k: v for k, v in content.items() if k not in ["border", "viewport"]}
        assert content_identity is None or identity == content_identity, "controls have different content roots"
        content_identity = identity
        observed = {}
        for field in ["border", "viewport"]:
            window_rect = _rect(actual.get(field), field + " window")
            direct = _rect(content.get(field), field + " content")
            # Window bounds are the exact native oracle in this verified ordinary
            # layout. GTK's sibling-canvas query additionally inverts/composes
            # float matrices; its bits need not equal a measured translation.
            rect = [window_rect[0]-content["origin"]["x"], window_rect[1]-content["origin"]["y"], *window_rect[2:]]
            edges, direct_edges = _device_edges(rect, scale), _device_edges(direct, scale)
            assert direct_edges == edges, field + " canvas device edges"
            assert rect[0] >= 0 and rect[1] >= 0 and rect[0]+rect[2] <= content["canvas"]["width"] and rect[1]+rect[3] <= content["canvas"]["height"], field + " outside canvas"
            device = [v * scale for v in rect]
            observed[field], observed[field + "_device"] = rect, device
            observed[field + "_canvas"] = direct
            observed[field + "_device_edges"] = edges
            observed[field + "_canvas_device_edges"] = direct_edges
            observed[field + "_window"] = window_rect
            observed[field + "_window_device"] = [v * scale for v in window_rect]
        result[key] = observed
    assert native["controls"]["input"]["id"] != native["controls"]["run"]["id"], "aliased controls"
    assert raw["input"]["reference"] != raw["run"]["reference"], "aliased accessibles"
    return result


def _assert_control_fixture(observed, fixture, scale):
    for key, actual in observed.items():
        for field in ["border", "viewport"]:
            assert actual[field] == fixture["logical"][key], (key, field, actual[field], fixture["logical"][key])
            assert actual[field + "_device"] == fixture["device"][str(scale)][key], (key, field, "native scale conversion")


def _assert_raw_origins(native, raw):
    for key, actual in native["controls"].items():
        # A second native query checks GTK's specific convention, without
        # subtracting a guessed theme inset or altering any raw measurement.
        origin = actual["contentOrigin"]
        assert raw[key]["window_bounds"] == [math.floor(origin["x"]), math.floor(origin["y"]),
                                            math.ceil(actual["border"]["width"]), math.ceil(actual["border"]["height"])], "AT-SPI/content origin mismatch"


def validate_control_allocations(native, raw, frame, fixture, surface):
    observed = _control_observations(native, raw, frame, fixture, surface)
    _assert_control_fixture(observed, fixture, native["scaleFactor"])
    _assert_raw_origins(native, raw)
    return observed


def validate_allocation_negative(native, raw, frame, fixture, surface, fault):
    """An injected native widget fault must fail the ORIGINAL fixture exactly.

    This supplements the full production run. It can never authorize normal
    acceptance, even if the deliberately corrupted widget has useful input.
    """
    assert fault in ["input-move", "input-shrink", "run-move", "run-shrink"], "unknown native fault"
    key, kind = fault.split("-")
    observed = _control_observations(native, raw, frame, fixture, surface)
    try:
        _assert_control_fixture(observed, fixture, native["scaleFactor"])
    except AssertionError as error:
        assert error.args[0][:2] == (key, "border"), "wrong native rejection: " + str(error)
        rejection = str(error)
    else:
        raise AssertionError("native fault escaped the original fixture")
    for control, actual in observed.items():
        # Check the deliberate native defect without changing the fixture or
        # substituting expected geometry into any measurement.
        for index, (measured, expected) in enumerate(zip(actual["border"], fixture["logical"][control])):
            delta = (1 if kind == "move" else -1) if control == key and index == (0 if kind == "move" else 2) else 0
            assert measured - expected == delta, "wrong actual widget fault"
        assert actual["viewport"] == fixture["logical"][control], "fault moved/shrank viewport"
    _assert_raw_origins(native, raw)
    return {"fault": fault, "original_fixture_rejection": rejection, "observed": observed}


def observed_surface(event, backend):
    return (event["type"] == "surface" and event["mapped"] and event["width"] > 1 and event["height"] > 1
            and (backend == "x11" or (event["complete"] and event["presentationTime"] > 0)))


def validate(events, backend, scale, live_scale=False, captures=()):
    assert events and [e["seq"] for e in events] == list(range(1, len(events) + 1)), "unordered or incomplete trace"
    assert len({e["pid"] for e in events}) == 1, "mixed application processes"
    kinds = {e["type"] for e in events}
    required = {"ready", "timer", "promise", "stdout", "input", "state", "toggle-state", "pointerdown",
                "pointerup", "focus", "keydown", "shortcut", "scroll", "resize", "close", "reopen",
                "dispose-pending", "drain", "normal-exit", "child-reaped"}
    assert required <= kinds, "missing events: " + str(required - kinds)
    assert not kinds & {"deadline", "late-control", "child-error", "overflow"}, "failure event"
    surfaces = [e for e in events if observed_surface(e, backend)]
    expected = "GdkWaylandDisplay" if backend == "wayland" else "GdkX11Display"
    assert surfaces and all(e["backend"] == expected for e in surfaces), "mapped backend mismatch"
    assert surfaces[0]["scaleFactor"] == scale, "initial measured scale mismatch"
    reopened = next(e for e in events if e["type"] == "reopen")
    first = surfaces[0]
    assert any(e["seq"] > reopened["seq"] and (e["slot"], e["session"]) != (first["slot"], first["session"])
               for e in surfaces), "reopened surface missing"
    if backend == "x11":
        # Xvfb has no compositor to report actual GDK presentation timestamps.
        # Require server-read window pixels for both sessions instead of making
        # up presentation feedback or accepting a mapped surface alone.
        reopened_surface = next(e for e in surfaces if e["seq"] > reopened["seq"])
        for surface in [first, reopened_surface]:
            assert any(all(c.get(k) == surface[k] for k in ["surface", "slot", "session", "scaleFactor"])
                       and c.get("bytes", 0) > 24 and len(c.get("sha256", "")) == 64
                       and c.get("colors", 0) > 8
                       and c.get("width", 0) >= surface["width"] * surface["scaleFactor"]
                       and c.get("height", 0) >= surface["height"] * surface["scaleFactor"]
                       for c in captures), "missing X11 window capture"
    if live_scale:
        changes = [e for e in surfaces if e["surface"] == first["surface"]
                   and (e["slot"], e["session"]) == (first["slot"], first["session"])
                   and e["scaleFactor"] == 2 and e["seq"] > first["seq"]]
        assert changes, "no same-surface scale transition"
        assert any(e["type"] == "scale" and e["scaleFactor"] == 2
                   and first["seq"] < e["seq"] <= changes[-1]["seq"] for e in events), "no scale callback"
    for request in range(1, 5):
        selected = next(e for e in events if e["type"] == "chooser-result" and e["request"] == request)
        assert (isinstance(selected["folder"], str) and selected["folder"].startswith("/")) if request == 1 else selected["folder"] is None
        for kind in ["chooser-progress", "chooser-after"]:
            assert any(e["type"] == kind and e["request"] == request and e["progress"] for e in events), kind
    disposed = next(e for e in events if e["type"] == "dispose-pending")
    assert any(e["type"] == "stdout" and e.get("disposed") and e["seq"] > disposed["seq"] for e in events)
    drain = next(e for e in events if e["type"] == "drain")
    assert drain["progress"] and drain["late"] == 0 and drain["rootDisposed"] and drain["inputDisposed"]
    return {"backend": expected, "initial_scale": scale, "live_scale": live_scale,
            "surfaces": surfaces, "events": len(events)}
