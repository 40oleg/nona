"""Separately owned GTK clipboard source/sink on the fixture's private display.

Only this peer accepts stdin commands. The production Nona sample has no test
input endpoint. Paste into either application always uses physical Ctrl+V.
"""
import json
import os
import sys
import gi
gi.require_version("Gtk", "4.0")
from gi.repository import Gtk, GLib, Gdk


def emit(kind, **values):
    print(json.dumps(dict(type=kind, pid=os.getpid(), **values), ensure_ascii=False), flush=True)


app = Gtk.Application(application_id="org.nona.AcceptanceClipboardPeer")


def activate(application):
    window = Gtk.ApplicationWindow(application=application, title="Nona clipboard peer")
    window.set_default_size(700, 240)
    view = Gtk.TextView()
    view.update_property([Gtk.AccessibleProperty.LABEL], ["Clipboard peer"])
    view.set_wrap_mode(Gtk.WrapMode.WORD_CHAR)
    buffer = view.get_buffer()
    buffer.connect("changed", lambda b: emit("text", text=b.get_text(b.get_start_iter(), b.get_end_iter(), True)))
    scroller = Gtk.ScrolledWindow()
    scroller.set_child(view)
    window.set_child(scroller)
    window.present()
    clipboard = Gdk.Display.get_default().get_clipboard()

    def offer_read(source, result):
        try:
            emit("offer", local=source.is_local(), text=source.read_text_finish(result))
        except GLib.Error as error:
            emit("offer", local=source.is_local(), error=error.message)

    def command(source, condition):
        if condition & GLib.IO_HUP:
            application.quit()
            return False
        line = sys.stdin.readline()
        if not line:
            application.quit()
            return False
        message = json.loads(line)
        if "clipboard" in message:
            clipboard.set(message["clipboard"])
            emit("clipboard", text=message["clipboard"])
        elif message == {"readOffer": True}:
            if clipboard.is_local():
                emit("offer", local=True)
            else:
                clipboard.read_text_async(None, offer_read)
        else:
            raise ValueError("unknown peer command")
        return True

    GLib.io_add_watch(sys.stdin, GLib.IO_IN | GLib.IO_HUP, command)
    emit("ready", gtk=[Gtk.get_major_version(), Gtk.get_minor_version(), Gtk.get_micro_version()])


app.connect("activate", activate)
app.run([])
