"""Hosted compatibility subject. The private pipe stands in for an app input API.

No Nona production code is changed by this subject. Never use real credentials.
"""
import json
import os
import sys


def main():
    import gi
    gi.require_version("Gtk", "4.0")
    gi.require_version("GdkX11", "4.0")
    from gi.repository import Gtk, GdkX11, GLib

    Gtk.init()
    loop = GLib.MainLoop()
    window = Gtk.Window(title="Nona synthetic password compatibility")
    window.set_decorated(False)
    window.set_default_size(520, 220)
    box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=16)
    window.set_child(box)
    entries = dict(regular=Gtk.Entry(), secret=Gtk.PasswordEntry(), sink=Gtk.Entry())
    entries["secret"].set_show_peek_icon(False)
    counters = {name: dict(changed=0, activated=0, preedit=0) for name in entries}

    def count(name, field):
        counters[name][field] += 1

    def delegate(widget):
        return widget.get_delegate()

    for name, entry in entries.items():
        entry.update_property([Gtk.AccessibleProperty.LABEL], [name])
        box.append(entry)
        entry.connect("changed", lambda _, name=name: count(name, "changed"))
        entry.connect("activate", lambda _, name=name: count(name, "activated"))
        delegate(entry).connect("preedit-changed", lambda _, text, name=name: count(name, "preedit"))

    def reply(value):
        print(json.dumps(value, ensure_ascii=True), flush=True)

    def state(name):
        entry = entries[name]
        text = delegate(entry)
        ok, bounds = entry.compute_bounds(window)
        assert ok
        return dict(value=entry.get_text(), selected=list(entry.get_selection_bounds()),
                    focused=entry.has_focus() or text.has_focus(), counters=dict(counters[name]),
                    visible=text.get_visibility(), purpose=int(text.get_input_purpose()),
                    peek=entry.get_show_peek_icon() if name == "secret" else None,
                    bounds=[bounds.origin.x, bounds.origin.y, bounds.size.width, bounds.size.height])

    def receive(channel, condition):
        line = sys.stdin.readline()
        if not line:
            loop.quit()
            return False
        request = json.loads(line)
        op, name = request["op"], request.get("name", "secret")
        if op == "set":
            entries[name].set_text(request["value"])
        elif op == "dispose":
            entries[name].set_text("")
            box.remove(entries.pop(name))
            reply(dict(disposed=True))
            return True
        elif op == "quit":
            window.destroy()
            loop.quit()
            reply(dict(stopped=True))
            return False
        else:
            assert op == "state"
        # Let already-delivered GDK input settle before sampling the app API.
        window.get_display().sync()
        GLib.idle_add(lambda: (reply(state(name)), False)[1])
        return True

    GLib.io_add_watch(sys.stdin, GLib.IO_IN | GLib.IO_HUP, receive)

    def mapped(widget, clock):
        if not window.get_surface().get_mapped() or entries["secret"].get_width() < 1:
            return True
        reply(dict(pid=os.getpid(), wid=GdkX11.X11Surface.get_xid(window.get_surface()),
                   gtk=[Gtk.get_major_version(), Gtk.get_minor_version(), Gtk.get_micro_version()]))
        return False

    window.add_tick_callback(mapped)
    window.present()
    loop.run()


if __name__ == "__main__":
    main()
