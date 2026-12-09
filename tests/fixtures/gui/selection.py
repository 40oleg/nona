"""Live GTK selection acceptance using the existing physical seat and AT-SPI.

Called inside desktop.py's owned display, D-Bus and application lifetimes.
Snapshots retain live roles, references and Parent edges; separate option
receipts record the observed selected and focused states.
"""
import json
from desktop_accessibility import reference, write_snapshot, validate_input, budget


def exercise(destination, app, events, observe, accessible, key, click, inputs, trace, *, backend):
    import pyatspi
    receipts = []

    def snapshot(stage):
        frame = accessible("Nona desktop acceptance", "frame")
        with budget(8):
            write_snapshot(destination / ("selection-" + stage + ".json"), frame,
                           pyatspi.WINDOW_COORDS, pid=app.pid, trace=trace)

    def control(name, role):
        node = accessible(name, role)
        validate_input(node)
        return node

    def selected(name, label):
        parent = control(name, "list box")
        row = accessible(label, within=(parent, name, "list box"))
        # GtkListBoxRow exposes list-item/selected, its label exposes static text.
        if not row.getState().contains(pyatspi.STATE_SELECTED):
            row = row.parent
        row.identity = (row.name, row.getRoleName())
        assert row.getRoleName() == "list item"
        validate_input(parent, row)
        assert row.getState().contains(pyatspi.STATE_SELECTED), (name, label, "unselected")
        receipts.append(dict(stage="selected", name=name, label=label,
                             reference=reference(row), role=row.getRoleName(),
                             selected=True, focused=row.getState().contains(pyatspi.STATE_FOCUSED)))
        return reference(row)

    def focused_option(label):
        parent = control("Branch", "list box")
        row = accessible(label, within=(parent, "Branch", "list box"))
        if row.getRoleName() != "list item":
            row = row.parent
        row.identity = (row.name, row.getRoleName())
        validate_input(parent, row)
        assert row.getRoleName() == "list item"
        assert row.getState().contains(pyatspi.STATE_FOCUSED), "removed focus did not clamp"
        assert not row.getState().contains(pyatspi.STATE_SELECTED), "focus selected a choice"
        receipts.append(dict(stage="focused-unselected", label=label, reference=reference(row),
                             focused=True, selected=False))

    def popup():
        combo = control("Repository", "combo box")
        return accessible("", "list box", within=(combo, "Repository", "combo box"))

    def popup_row(label):
        box = popup()
        row = accessible(label, within=(box, "", "list box"))
        if row.getRoleName() != "list item":
            row = row.parent
        row.identity = (row.name, row.getRoleName())
        validate_input(box, row)
        assert row.getRoleName() == "list item"
        observe(lambda: row.getState().contains(pyatspi.STATE_FOCUSED), "popup focused " + label)
        receipts.append(dict(stage="popup-focus", label=label, reference=reference(row),
                             focused=True, selected=row.getState().contains(pyatspi.STATE_SELECTED)))
        return reference(row)

    def changes():
        return [e for e in events() if e["type"] == "change"]

    def changed(name, identity, before):
        result = observe(lambda: next((e for e in changes() if e["seq"] > before and
                                      e["name"] == name and e["selectedId"] == identity), None),
                         "native selection " + name + " " + identity)
        assert result["property"] == identity
        receipts.append(result)

    def shortcut(letter, state):
        before = max(e["seq"] for e in events())
        key("ctrl", letter)
        observe(lambda: any(e["seq"] > before and e["type"] == "state" and e["name"] == state for e in events()), state)

    snapshot("initial")
    control("Repository", "combo box")
    control("Branch", "list box")
    click("Repository", "combo box")
    key("Home")
    key("Down")
    key("Return")
    changed("Repository", "б", 0)
    click("Бета", within=(control("Branch", "list box"), "Branch", "list box"))
    changed("Branch", "б", 0)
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
    shortcut("p", "populate")
    focused_option("Alpha")
    snapshot("populated")
    # Popup navigation is provisional: Escape preserves the accepted ID.
    click("Repository", "combo box")
    before = max(e["seq"] for e in events())
    key("Home")
    key("Down")
    key("Escape")
    # Drain through a real key receipt before checking absence of semantic events.
    key("Tab")
    observe(lambda: any(e["seq"] > before and e["type"] == "keyup" for e in events()), "popup cancellation checkpoint")
    assert not [e for e in changes() if e["seq"] > before], "popup cancellation changed selection"
    click("Repository", "combo box")
    key("Home")
    key("Down")
    popup_identity = popup_row("Бета")
    before = max(e["seq"] for e in events())
    shortcut("r", "reorder")
    assert popup_row("Бета renamed") == popup_identity, "open dropdown replaced a surviving row"
    snapshot("open-popup-reorder")
    key("Return")
    changed("Repository", "б", before)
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
    shortcut("p", "populate")
    if backend == "wayland":
        # The compositor seat can address a popup outside the toplevel's bounds.
        # X11 retains the existing strictly toplevel-owned XTest click contract.
        click("Repository", "combo box")
        box = popup()
        before = max(e["seq"] for e in events())
        click("Alpha", within=(box, "", "list box"))
        changed("Repository", "a", before)
    # Tab reaches another control. Replacement must not steal its live focus.
    click("Other", "text")
    other = control("Other", "text")
    shortcut("r", "reorder")
    observe(lambda: other.getState().contains(pyatspi.STATE_FOCUSED), "other control retained focus")
    snapshot("other-focus")
    key("Tab")
    observe(lambda: control("Finish selection", "push button").getState().contains(pyatspi.STATE_FOCUSED), "Tab traversal")
    key("ctrl", "o")
    observe(lambda: any(e["type"] == "reopen" for e in events()), "close/reopen")
    snapshot("reopened")
    click("Finish selection", "push button")
    observe(lambda: any(e["type"] == "done" for e in events()), "selection disposal")
    assert app.wait(timeout=8) == 0
    destination.joinpath("selection-input.json").write_text(json.dumps(inputs, indent=2))
    destination.joinpath("SELECTION-PASS.json").write_text(json.dumps(dict(
        pid=app.pid, changes=changes(), receipts=receipts,
        native_input=True, live_atspi=True), indent=2))
