"""A separate real GTK application used only by hosted activation acceptance."""
import gi
gi.require_version("Gtk", "4.0")
from gi.repository import Gtk, GLib

window = Gtk.Window(title="Nona metadata peer", default_width=320, default_height=200)
window.set_child(Gtk.Button(label="Other application"))
loop = GLib.MainLoop()
window.connect("close-request", lambda *_: loop.quit())
window.present()
loop.run()
