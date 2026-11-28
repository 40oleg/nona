"""Shared native desktop driver helpers; no application handlers are invoked."""


def walk(node, depth=0):
    if depth > 24:
        return
    yield node
    # A disappearing child must not abort traversal of the remaining siblings.
    # pyatspi's sequence iterator stops at the first invalid child index.
    try:
        count = node.childCount
    except (RuntimeError, LookupError):
        return
    for index in range(count):
        try:
            child = node.getChildAtIndex(index)
        except (RuntimeError, LookupError):
            continue
        if child is not None:
            yield from walk(child, depth + 1)


def desktop(pyatspi):
    root = pyatspi.Registry.getDesktop(0)
    # These synchronous polling drivers do not run Registry's GLib event loop.
    # Query the live hierarchy/state rather than a partially populated cache.
    root.setCacheMask(pyatspi.cache.NONE)
    return root


def find(root, name, role=None):
    for node in walk(root):
        try:
            if node.name == name and (role is None or node.getRoleName() == role):
                return node
        except (RuntimeError, LookupError):
            continue
    return None


def describe(node, coordinates):
    result = {"name": node.name, "role": node.getRoleName()}
    parent = node.parent
    if parent is not None:
        result["parent"] = {"name": parent.name, "role": parent.getRoleName()}
    try:
        bounds = node.queryComponent().getExtents(coordinates)
        result["window_bounds"] = [bounds.x, bounds.y, bounds.width, bounds.height]
    except NotImplementedError:
        pass
    return result


def x11_point(bounds, frame, geometry):
    # GTK 4.14's AT-SPI SCREEN coordinate conversion returns origin (0, 0).
    # WINDOW extents are logical; XTest needs device pixels relative to the XID.
    assert frame.width > 1 and frame.height > 1, "unallocated GTK frame"
    scale = geometry.width / frame.width
    assert scale in [1, 2] and geometry.height == frame.height * scale, "inconsistent X11/GTK allocation"
    assert bounds.width > 0 and bounds.height > 0, "unallocated GTK control"
    x = bounds.x - frame.x + bounds.width / 2
    y = bounds.y - frame.y + bounds.height / 2
    assert 0 <= x < frame.width and 0 <= y < frame.height, "control outside GTK frame"
    return [round(x * scale), round(y * scale)]
