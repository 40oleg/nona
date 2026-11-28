"""Driver regressions run without GTK or a display."""
from types import SimpleNamespace
import unittest
from desktop_accessibility import desktop, find, walk, x11_point


def rect(x, y, width, height):
    return SimpleNamespace(x=x, y=y, width=width, height=height)


class Accessible:
    """AT-SPI can lose one child while a page/chooser is being replaced."""
    def __init__(self, *children, name="", role="panel"):
        self.children = children
        self.childCount = len(children)
        self.name = name
        self.role = role

    def getRoleName(self):
        return self.role

    def __getitem__(self, index):
        child = self.children[index]
        if isinstance(child, Exception):
            raise child
        return child

    getChildAtIndex = __getitem__


class Driver(unittest.TestCase):
    def test_live_desktop_lookup_finds_controls_beyond_a_partial_cached_tree(self):
        entry = Accessible(name="Service name", role="text")
        button = Accessible(name="Run service", role="push button")
        root = Accessible(entry, button)
        root.childCount = 1
        def set_cache_mask(mask):
            if mask == 0:
                root.childCount = 2
        root.setCacheMask = set_cache_mask
        api = SimpleNamespace(Registry=SimpleNamespace(getDesktop=lambda index: root),
                              cache=SimpleNamespace(NONE=0))
        self.assertIs(find(desktop(api), "Run service", "push button"), button)

    def test_named_label_cannot_satisfy_a_required_button_role(self):
        label = Accessible(name="Run service", role="label")
        button = Accessible(name="Run service", role="push button")
        self.assertIs(find(Accessible(label, button), "Run service", "push button"), button)

    def test_defunct_child_does_not_hide_later_controls(self):
        button = Accessible()
        frame = Accessible(Accessible(), LookupError("defunct"), button)
        self.assertEqual(list(walk(frame)), [frame, frame.children[0], button])

    def test_x11_pointer_uses_window_coordinates_and_observed_device_scale(self):
        # GTK 4.14 screen extents have origin (0, 0), even for the toggle.
        # The correct window-local toggle is (12, 100), at scales one and two.
        for device, expected in [(rect(80, 60, 400, 340), [102, 118]),
                                 (rect(80, 60, 800, 680), [204, 236])]:
            with self.subTest(width=device.width):
                self.assertEqual(x11_point(rect(12, 100, 180, 36),
                                           rect(0, 0, 400, 340), device), expected)

    def test_invalid_or_unallocated_native_geometry_cannot_be_clicked(self):
        for bounds, frame, geometry in [
            (rect(0, 0, 0, 36), rect(0, 0, 400, 340), rect(0, 0, 400, 340)),
            (rect(12, 100, 180, 36), rect(0, 0, 0, 0), rect(0, 0, 400, 340)),
            (rect(12, 100, 180, 36), rect(0, 0, 400, 340), rect(0, 0, 800, 340)),
        ]:
            with self.subTest(bounds=bounds), self.assertRaises(AssertionError):
                x11_point(bounds, frame, geometry)


if __name__ == "__main__":
    unittest.main()
