"""Live GTK selection acceptance using the existing physical seat and AT-SPI.

Called inside desktop.py's owned display, D-Bus and application lifetimes.
Snapshots retain live roles, references and Parent edges; separate option
receipts record the observed selected and focused states.
"""
import json
from desktop_accessibility import reference, write_snapshot, validate_input, component_receipt
from desktop_receipts import observed_surface, validate_control_allocations


def validate_geometry(surface, native, raw, frame, *, backend, scale, pid):
    """Require measured matrix identity and exact native selection allocations."""
    expected_backend = "GdkX11Display" if backend == "x11" else "GdkWaylandDisplay"
    assert surface["backend"] == expected_backend, "selection backend mismatch"
    assert surface["pid"] == pid and surface["session"] > 0, "foreign selection surface"
    assert surface["scaleFactor"] == scale, "selection measured scale mismatch"
    assert surface["surface"] != "0:0" and observed_surface(surface, backend), "selection surface not mapped/presented"
    logical = dict(repository=[12, 12, 300, 36], branch=[12, 60, 300, 180])
    fixture = dict(contentSize=[400, 390], logical=logical,
                   device={str(scale): {name: [value * scale for value in bounds]
                                        for name, bounds in logical.items()}})
    return validate_control_allocations(native, raw, frame, fixture, surface, identities=(
        ("repository", "Repository", "combo box"), ("branch", "Branch", "list box")))


def popup_row_visible(viewport, row):
    """Require the row border box inside the viewport in popup-local coordinates."""
    left, top, width, height = viewport["popup_bounds"]
    x, y, row_width, row_height = row["popup_bounds"]
    assert width > 0 and 16 < height <= 320, "unbounded or unallocated popup viewport"
    assert row_width > 0 and row_height > 0, "unallocated popup row"
    return left <= x and x + row_width <= left + width and top <= y and y + row_height <= top + height


def exercise(destination, app, events, observe, accessible, key, click, inputs, trace, *,
             popup_mapped, click_popup, drag_scrollbar, backend, scale, overflow_seconds, overflow_snapshot_seconds):
    import pyatspi
    receipts, geometry_receipts = [], []

    def snapshot(stage, *, seconds=8):
        frame = accessible("Nona desktop acceptance", "frame")
        result = write_snapshot(destination / ("selection-" + stage + ".json"), frame,
                                pyatspi.WINDOW_COORDS, pid=app.pid, trace=trace, deadline_seconds=seconds)
        return result["tree"][0]

    def control(name, role):
        node = accessible(name, role)
        validate_input(node)
        return node

    def geometry(stage, session):
        surface = observe(lambda: next((e for e in events() if e["type"] == "surface" and
                                        e["session"] == session and observed_surface(e, backend)), None),
                          "selection mapped surface " + stage)
        native = observe(lambda: next((e for e in events() if e["type"] == "control-allocation" and
                                       e["session"] == session and e["surface"] == surface["surface"]), None),
                         "selection native allocations " + stage)
        raw = {key: component_receipt(control(name, role), pyatspi.WINDOW_COORDS, pid=app.pid)
               for key, name, role in [("repository", "Repository", "combo box"), ("branch", "Branch", "list box")]}
        frame = snapshot(stage)
        observed = validate_geometry(surface, native, raw, frame, backend=backend, scale=scale, pid=app.pid)
        geometry_receipts.append(dict(stage=stage, surface=surface, native=native, raw=raw, observed=observed))

    def option(parent, name, label):
        # GTK's accessible OPTION role maps to AT-SPI option pane. The GtkLabel
        # inside the row has the same name, so lookup must match the native role.
        row = accessible(label, "option pane", within=(parent, name, "list box"))
        validate_input(parent, row)
        assert reference(row.parent) == reference(parent), "option is not a direct child of its list box"
        return row

    def selected(name, label):
        row = option(control(name, "list box"), name, label)
        assert row.getState().contains(pyatspi.STATE_SELECTED), (name, label, "unselected")
        receipts.append(dict(stage="selected", name=name, label=label,
                             reference=reference(row), role=row.getRoleName(),
                             selected=True, focused=row.getState().contains(pyatspi.STATE_FOCUSED)))
        return reference(row)

    def focused_option(label):
        row = option(control("Branch", "list box"), "Branch", label)
        assert row.getState().contains(pyatspi.STATE_FOCUSED), "removed focus did not clamp"
        assert not row.getState().contains(pyatspi.STATE_SELECTED), "focus selected a choice"
        receipts.append(dict(stage="focused-unselected", label=label, reference=reference(row),
                             focused=True, selected=False))

    active_popup = None

    def newest_popup():
        return next((event for event in reversed(events()) if event["type"] == "popup-seat"
                     and event["pid"] == app.pid), None)

    def wait_popup_closed():
        repository = control("Repository", "combo box")
        observe(lambda: not repository.getState().contains(pyatspi.STATE_EXPANDED),
                "Repository popup dismissed")
        if active_popup:
            def unmapped():
                state = newest_popup()
                return (state and not state["surfaceId"] and state["seq"] > active_popup["seq"]
                        and not popup_mapped(active_popup["surfaceId"]))
            observe(unmapped, "Wayland popup unmapped in GTK and Weston")

    def open_popup():
        nonlocal active_popup
        wait_popup_closed()
        before = events()[-1]["seq"]
        # Keep the live input seat after the first open. An explicit toplevel
        # activation during a previous grab's teardown can dismiss the popup.
        click("Repository", "combo box", activate=active_popup is None)
        repository = control("Repository", "combo box")
        observe(lambda: repository.getState().contains(pyatspi.STATE_EXPANDED), "Repository popup opened")
        if backend == "wayland":
            def mapped_popup():
                state = newest_popup()
                if state and state["seq"] > before and state["surfaceId"] and popup_mapped(state["surfaceId"]):
                    return state
                return None
            active_popup = observe(mapped_popup, "Wayland popup mapped in GTK and Weston")

    def popup_target(kind, name):
        def target():
            state = newest_popup()
            if (state and state["surfaceId"] == active_popup["surfaceId"] and state["seq"] >= active_popup["seq"]
                    and state["name"] == name and state[kind] and popup_mapped(state["surfaceId"])):
                return state
            return None
        return observe(target, "Wayland popup " + kind + " allocation for " + name)

    def popup():
        combo = control("Repository", "combo box")
        return accessible("", "list box", within=(combo, "Repository", "combo box"))

    def popup_option(label):
        return option(popup(), "", label)

    def popup_row(label):
        row = popup_option(label)
        observe(lambda: row.getState().contains(pyatspi.STATE_FOCUSED), "popup focused " + label)
        receipts.append(dict(stage="popup-focus", label=label, reference=reference(row),
                             focused=True, selected=row.getState().contains(pyatspi.STATE_SELECTED)))
        return reference(row)

    def overflow_row(stage, visible, after):
        combo = control("Repository", "combo box")
        scrollbar = accessible("", "scroll bar", within=(combo, "Repository", "combo box"))
        row = popup_option("Ветка 255")
        def measure():
            native = next((e for e in reversed(events()) if e["type"] == "overflow-geometry" and
                           e["pid"] == app.pid and e["session"] == after["session"] and
                           e["seq"] > after["seq"]), None)
            return native if native and popup_row_visible(native["viewport"], native["row"]) == visible else None
        native = observe(measure, "overflow row visibility " + stage)
        bar_bounds = component_receipt(scrollbar, pyatspi.WINDOW_COORDS, pid=app.pid)
        row_bounds = component_receipt(row, pyatspi.WINDOW_COORDS, pid=app.pid)
        _, _, bar_width, bar_height = bar_bounds["window_bounds"]
        assert bar_width > 0 and 16 < bar_height <= 320, "unbounded or unallocated popup scrollbar"
        receipts.append(dict(stage=stage, scrollbar=bar_bounds, row=row_bounds, native=native, visible=visible))
        return scrollbar

    def changes():
        return [e for e in events() if e["type"] == "change"]

    def changed(name, identity, before):
        result = observe(lambda: next((e for e in changes() if e["seq"] > before and
                                      e["name"] == name and e["selectedId"] == identity), None),
                         "native selection " + name + " " + identity)
        assert result["property"] == identity
        receipts.append(result)
        return result

    def observed_state(name, before, seconds=8):
        return observe(lambda: next((e for e in events() if e["seq"] > before and
                                    e["type"] == "state" and e["name"] == name), None), name, seconds=seconds)

    def repository_branches_after(acceptance):
        # The change receipt precedes the listener's sibling-list transaction.
        replacement = observed_state("repository-branches", acceptance["seq"])
        assert replacement["repository"] == acceptance["selectedId"], "unrelated branch transaction"
        return replacement

    def shortcut(letter, state):
        before = max(e["seq"] for e in events())
        key("ctrl", letter)
        return observed_state(state, before)

    def populate_overflow():
        started = shortcut("l", "overflow-start")
        # Only the maximum-size transaction receives a longer observation.
        # The real shortcut must still begin within the normal input budget.
        return observed_state("overflow", started["seq"], seconds=overflow_seconds)

    geometry("initial", 1)
    control("Branch", "list box")
    open_popup()
    key("Home")
    key("Down")
    key("Return")
    acceptance = changed("Repository", "б", 0)
    # The change listener logs acceptance before replacing the Branch items.
    # Бета retains its native row through replacement, so lookup alone can race it.
    replacement = repository_branches_after(acceptance)
    branch = control("Branch", "list box")
    observe(lambda: branch.childCount == 2, "Branch native replacement rows")
    receipts.append(replacement)
    before = max(e["seq"] for e in events())
    click("Бета", "option pane", within=(branch, "Branch", "list box"))
    changed("Branch", "б", before)
    row = selected("Branch", "Бета")
    snapshot("selected")
    before = max(e["seq"] for e in events())
    shortcut("r", "reorder")
    assert selected("Branch", "Бета renamed") == row, "surviving native row identity changed"
    assert receipts[-1]["focused"], "surviving row lost keyboard focus"
    snapshot("focused-reorder")
    assert not [e for e in changes() if e["seq"] > before], "programmatic replacement emitted change"
    # Arrow navigation must still originate from the retained focused row.
    key("Down")
    changed("Branch", "new", before)
    shortcut("d", "remove")
    focused_option("Alpha")
    snapshot("focused-removed")
    assert control("Branch", "list box").get_property("Selection", "NSelectedChildren") == 0
    key("Return")  # must not invoke a button/toggle activation policy
    shortcut("e", "empty")
    assert control("Branch", "list box").getState().contains(pyatspi.STATE_FOCUSED), "empty control lost focus"
    snapshot("empty-focus")
    populated = shortcut("p", "populate")
    focused_option("Alpha")
    snapshot("populated")
    # Popup navigation is provisional: Escape preserves the accepted ID.
    open_popup()
    before = max(e["seq"] for e in events())
    key("Home")
    key("Down")
    popup_row("Бета")
    key("Escape")
    # Reopen only after the prior surface is gone from the compositor.
    open_popup()
    key("Home")
    key("Down")
    popup_identity = popup_row("Бета")
    checkpoint = shortcut("i", "popup-cancelled")
    assert checkpoint["repository"] == populated["repository"], "popup cancellation changed Repository selectedId"
    assert not [e for e in changes() if e["seq"] > before and e["name"] == "Repository"], \
        "popup cancellation emitted a Repository change"
    receipts.append(checkpoint)
    before = max(e["seq"] for e in events())
    reorder = shortcut("r", "reorder")
    assert popup_row("Бета renamed") == popup_identity, "open dropdown replaced a surviving row"
    snapshot("open-popup-reorder")
    key("Return")
    accepted = changed("Repository", "б", before)
    assert [e for e in events() if before < e["seq"] < accepted["seq"] and
            e["type"] == "state" and e["name"] == "reorder"] == [reorder], "duplicate popup shortcut dispatch"
    snapshot("popup-accepted")
    open_popup()
    key("Home")
    key("Down")
    popup_row("Inserted")
    shortcut("d", "remove")
    popup_row("Alpha")
    snapshot("open-popup-removed")
    before = max(e["seq"] for e in events())
    key("Return")
    changed("Repository", "a", before)
    open_popup()
    shortcut("e", "empty")
    snapshot("open-popup-empty")
    key("Escape")
    wait_popup_closed()
    click("Other", "text")
    shortcut("p", "populate")
    if backend == "wayland":
        # The compositor seat can address a popup outside the toplevel's bounds.
        # X11 retains the existing strictly toplevel-owned XTest click contract.
        open_popup()
        before = max(e["seq"] for e in events())
        click_popup(popup_option("Alpha"), popup_target("row", "Alpha"))
        changed("Repository", "a", before)
    # Exercise the maximum valid choice count, far taller than the screen.
    # End must reveal the last option before acceptance, in both GTK backends.
    overflowing = populate_overflow()
    open_popup()
    key("Home")
    overflow_row("overflow-initial", False, overflowing)
    before = events()[-1]
    key("End")
    popup_row("Ветка 255")
    overflow_row("overflow-keyboard", True, before)
    assert not [e for e in changes() if e["seq"] > before["seq"]], "overflow navigation accepted a choice"
    snapshot("overflow-keyboard", seconds=overflow_snapshot_seconds)
    key("Return")
    repository_branches_after(changed("Repository", "overflow-255", before["seq"]))
    if backend == "wayland":
        # Independently start at the top and use physical pointer input only
        # to scroll to and accept the final option, at both compositor scales.
        overflowing = populate_overflow()
        open_popup()
        key("Home")
        scrollbar = overflow_row("overflow-pointer-initial", False, overflowing)
        before = events()[-1]
        drag_scrollbar(scrollbar, popup_target("scrollbar", "Ветка 255"))
        overflow_row("overflow-pointer", True, before)
        assert not [e for e in changes() if e["seq"] > before["seq"]], "scrollbar drag accepted a choice"
        snapshot("overflow-pointer", seconds=overflow_snapshot_seconds)
        click_popup(popup_option("Ветка 255"), popup_target("row", "Ветка 255"))
        repository_branches_after(changed("Repository", "overflow-255", before["seq"]))
    shortcut("p", "populate")
    # Tab reaches another control. Replacement must not steal its live focus.
    click("Other", "text")
    other = control("Other", "text")
    shortcut("r", "reorder")
    observe(lambda: other.getState().contains(pyatspi.STATE_FOCUSED), "other control retained focus")
    snapshot("other-focus")
    key("Tab")
    observe(lambda: control("Finish selection", "push button").getState().contains(pyatspi.STATE_FOCUSED), "Tab traversal")
    key("ctrl", "o")
    reopened = observe(lambda: next((e for e in events() if e["type"] == "reopen"), None), "close/reopen")
    geometry("reopened", reopened["session"])
    click("Finish selection", "push button")
    observe(lambda: any(e["type"] == "done" for e in events()), "selection disposal")
    assert app.wait(timeout=8) == 0
    destination.joinpath("selection-input.json").write_text(json.dumps(inputs, indent=2))
    destination.joinpath("SELECTION-PASS.json").write_text(json.dumps(dict(
        pid=app.pid, changes=changes(), receipts=receipts, geometry=geometry_receipts,
        native_input=True, live_atspi=True), indent=2))
