"""Live GTK selection acceptance using the existing physical seat and AT-SPI.

Called inside desktop.py's owned display, D-Bus and application lifetimes.
Snapshots retain live roles, references and Parent edges; separate option
receipts record the observed selected and focused states.
"""
import json
from desktop_accessibility import reference, write_snapshot, validate_input, budget, component_receipt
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


def popup_row_visible(scrollbar, row):
    """A row must fit in the bounded viewport, not merely have an AT-SPI node."""
    _, top, width, height = scrollbar["window_bounds"]
    _, y, row_width, row_height = row["window_bounds"]
    assert width > 0 and 16 < height <= 320, "unbounded or unallocated popup scrollbar"
    assert row_width > 0 and row_height > 0, "unallocated popup row"
    return top <= y and y + row_height <= top + height


def exercise(destination, app, events, observe, accessible, key, click, inputs, trace, *, drag_scrollbar, backend, scale):
    import pyatspi
    receipts, geometry_receipts = [], []

    def snapshot(stage):
        frame = accessible("Nona desktop acceptance", "frame")
        with budget(8):
            result = write_snapshot(destination / ("selection-" + stage + ".json"), frame,
                                    pyatspi.WINDOW_COORDS, pid=app.pid, trace=trace)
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

    def overflow_row(stage, visible):
        combo = control("Repository", "combo box")
        scrollbar = accessible("", "scroll bar", within=(combo, "Repository", "combo box"))
        row = popup_option("Ветка 255")
        def measure():
            bar_bounds = component_receipt(scrollbar, pyatspi.WINDOW_COORDS, pid=app.pid)
            row_bounds = component_receipt(row, pyatspi.WINDOW_COORDS, pid=app.pid)
            return (bar_bounds, row_bounds) if popup_row_visible(bar_bounds, row_bounds) == visible else None
        bar_bounds, row_bounds = observe(measure, "overflow row visibility " + stage)
        receipts.append(dict(stage=stage, scrollbar=bar_bounds, row=row_bounds, visible=visible))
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

    def observed_state(name, before):
        return observe(lambda: next((e for e in events() if e["seq"] > before and
                                    e["type"] == "state" and e["name"] == name), None), name)

    def shortcut(letter, state):
        before = max(e["seq"] for e in events())
        key("ctrl", letter)
        return observed_state(state, before)

    geometry("initial", 1)
    control("Repository", "combo box")
    control("Branch", "list box")
    click("Repository", "combo box")
    key("Home")
    key("Down")
    key("Return")
    acceptance = changed("Repository", "б", 0)
    # The change listener logs acceptance before replacing the Branch items.
    # Бета retains its native row through replacement, so lookup alone can race it.
    replacement = observed_state("repository-branches", acceptance["seq"])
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
    repository = control("Repository", "combo box")
    click("Repository", "combo box")
    observe(lambda: repository.getState().contains(pyatspi.STATE_EXPANDED), "Repository popup opened")
    before = max(e["seq"] for e in events())
    key("Home")
    key("Down")
    popup_row("Бета")
    key("Escape")
    observe(lambda: not repository.getState().contains(pyatspi.STATE_EXPANDED), "Repository popup dismissed")
    # Reopen through the physical click so the next key has a live popup
    # target after the keyboard grab changes hands.
    click("Repository", "combo box")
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
    click("Repository", "combo box")
    key("Home")
    key("Down")
    popup_row("Inserted")
    shortcut("d", "remove")
    popup_row("Alpha")
    snapshot("open-popup-removed")
    before = max(e["seq"] for e in events())
    key("Return")
    changed("Repository", "a", before)
    click("Repository", "combo box")
    shortcut("e", "empty")
    snapshot("open-popup-empty")
    key("Escape")
    repository = control("Repository", "combo box")
    observe(lambda: not repository.getState().contains(pyatspi.STATE_EXPANDED), "empty Repository popup dismissed")
    click("Other", "text")
    shortcut("p", "populate")
    if backend == "wayland":
        # The compositor seat can address a popup outside the toplevel's bounds.
        # X11 retains the existing strictly toplevel-owned XTest click contract.
        click("Repository", "combo box")
        box = popup()
        before = max(e["seq"] for e in events())
        click("Alpha", "option pane", within=(box, "", "list box"))
        changed("Repository", "a", before)
    # Exercise the maximum valid choice count, far taller than the screen.
    # End must reveal the last option before acceptance, in both GTK backends.
    shortcut("l", "overflow")
    click("Repository", "combo box")
    key("Home")
    overflow_row("overflow-initial", False)
    before = max(e["seq"] for e in events())
    key("End")
    popup_row("Ветка 255")
    overflow_row("overflow-keyboard", True)
    assert not [e for e in changes() if e["seq"] > before], "overflow navigation accepted a choice"
    snapshot("overflow-keyboard")
    key("Return")
    changed("Repository", "overflow-255", before)
    if backend == "wayland":
        # Independently start at the top and use physical pointer input only
        # to scroll to and accept the final option, at both compositor scales.
        shortcut("l", "overflow")
        click("Repository", "combo box")
        key("Home")
        scrollbar = overflow_row("overflow-pointer-initial", False)
        before = max(e["seq"] for e in events())
        drag_scrollbar(scrollbar)
        overflow_row("overflow-pointer", True)
        assert not [e for e in changes() if e["seq"] > before], "scrollbar drag accepted a choice"
        snapshot("overflow-pointer")
        click("Ветка 255", within=(popup(), "", "list box"))
        changed("Repository", "overflow-255", before)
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
