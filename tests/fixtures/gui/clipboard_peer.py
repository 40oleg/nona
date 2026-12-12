"""Separately owned GTK clipboard source/sink on the fixture's private display.

Only this peer accepts stdin commands. The production Nona sample has no test
input endpoint. Paste into either application always uses physical Ctrl+V.
"""
import json
import os
import sys
import gi
gi.require_version("Gtk", "4.0")
from gi.repository import Gtk, GLib, Gdk, Gio


sequence = 0


def emit(kind, **values):
    global sequence
    sequence += 1
    print(json.dumps(dict(type=kind, pid=os.getpid(), seq=sequence, **values), ensure_ascii=False), flush=True)


app = Gtk.Application(application_id="org.nona.AcceptanceClipboardPeer")


def activate(application):
    window = Gtk.ApplicationWindow(application=application, title="Nona clipboard peer")
    window.set_default_size(700, 240)
    view = Gtk.TextView()
    keys = Gtk.EventControllerKey()
    keys.set_propagation_phase(Gtk.PropagationPhase.CAPTURE)
    def pressed(controller, keyval, keycode, modifiers):
        emit("key", keyval=keyval, modifiers=int(modifiers))
        return False
    keys.connect("key-pressed", pressed)
    view.add_controller(keys)
    view.update_property([Gtk.AccessibleProperty.LABEL], ["Clipboard peer"])
    view.set_wrap_mode(Gtk.WrapMode.WORD_CHAR)
    buffer = view.get_buffer()
    buffer.connect("changed", lambda b: emit("text", text=b.get_text(b.get_start_iter(), b.get_end_iter(), True)))
    scroller = Gtk.ScrolledWindow()
    scroller.set_child(view)
    window.set_child(scroller)
    window.present()
    clipboard = Gdk.Display.get_default().get_clipboard()

    def read_offer(request, timeout_ms):
        cancellable = Gio.Cancellable()
        timer = 0

        def expire():
            nonlocal timer
            timer = 0
            cancellable.cancel()
            return GLib.SOURCE_REMOVE

        def finished(source, result, _):
            if timer:
                GLib.source_remove(timer)
            try:
                text = source.read_text_finish(result)
                emit("offer", request=request, local=source.is_local(), present=text is not None, text=text)
            except GLib.Error as error:
                emit("offer", request=request, local=source.is_local(), present=False, error=error.message)

        timer = GLib.timeout_add(timeout_ms, expire)
        clipboard.read_text_async(cancellable, finished, None)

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
        elif message.get("readOffer") is True:
            request = message["request"]
            timeout_ms = message["timeout_ms"]
            assert type(request) is int and request > 0 and timeout_ms in (3000, 15000)
            local = clipboard.is_local()
            emit("offer-start", request=request, local=local, timeout_ms=timeout_ms)
            if local:
                emit("offer", request=request, local=True, present=False)
            else:
                read_offer(request, timeout_ms)
        elif "sink" in message:
            # Seed a nonempty witness before the physical paste, including when
            # the expected clipboard text is empty. Never touches Nona's input.
            buffer.set_text(message["sink"])
            emit("sink", text=message["sink"])
        else:
            raise ValueError("unknown peer command")
        return True

    GLib.io_add_watch(sys.stdin, GLib.IO_IN | GLib.IO_HUP, command)
    emit("ready", gtk=[Gtk.get_major_version(), Gtk.get_minor_version(), Gtk.get_micro_version()])


app.connect("activate", activate)
app.run([])
