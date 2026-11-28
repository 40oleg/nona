"""Shared native desktop driver helpers; no application handlers are invoked."""
import sys
import time

try:
    from gi.repository import GLib
except ImportError:  # display-free driver regressions also run on Windows
    GLib = None

ACCESS_ERRORS = (RuntimeError, LookupError) + ((GLib.Error,) if GLib else ())


def remember(errors, operation, error):
    if errors is not None:
        errors.append(operation + ": " + str(error))
        del errors[:-16]


def pump():
    # Dispatch client-side registration/cache/removal signals as well as doing
    # live RPCs. A synchronous polling client must still service its GLib context.
    if GLib is not None:
        context = GLib.MainContext.default()
        for _ in range(32):
            if not context.pending(): break
            context.iteration(False)


def wait(check, *, description, seconds=8, process=None, errors=None):
    print("awaiting " + description, file=sys.stderr, flush=True)
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        pump()
        try:
            value = check()
            if value: return value
        except ACCESS_ERRORS as error:
            remember(errors, description, error)
        if process is not None and process.poll() is not None:
            raise AssertionError("owned process exited while awaiting " + description + ": " + str(process.returncode))
        time.sleep(0.05)
    raise TimeoutError("observation deadline awaiting " + description + "; recent accessibility errors: " + str(errors or []))


def children(node, errors=None):
    # A disappearing child must not abort traversal of the remaining siblings.
    # pyatspi's sequence iterator stops at the first invalid child index.
    try:
        count = node.childCount
    except ACCESS_ERRORS as error:
        remember(errors, "ChildCount", error)
        return
    for index in range(count):
        try:
            child = node.getChildAtIndex(index)
        except ACCESS_ERRORS as error:
            remember(errors, "GetChildAtIndex " + str(index), error)
            continue
        if child is not None:
            yield child


def walk(node, depth=0, errors=None):
    if depth > 24:
        return
    yield node
    for child in children(node, errors):
        yield from walk(child, depth + 1, errors)


def desktop(pyatspi):
    # libatspi normally grants new applications a 15 s synchronous RPC grace
    # period. Keep individual queries inside the driver's observation deadline.
    pyatspi.setTimeout(800, 800)
    root = pyatspi.Registry.getDesktop(0)
    # Also set each application's mask in find(): inheritance from the desktop
    # requires a known accessible Parent, absent from a failed GetItems cache.
    root.setCacheMask(pyatspi.cache.NONE)
    return root


def find(root, name, role=None, *, pid=None, errors=None):
    roots = [root]
    if pid is not None:
        roots = []
        for application in children(root, errors):
            try:
                application.setCacheMask(0)  # ATSPI_CACHE_NONE, before reading children
                if application.get_process_id() == pid:
                    roots.append(application)
            except ACCESS_ERRORS as error:
                remember(errors, "application process identity", error)
    for tree in roots:
        for node in walk(tree, errors=errors):
            try:
                if node.name == name and (role is None or node.getRoleName() == role):
                    return node
            except ACCESS_ERRORS as error:
                remember(errors, "accessible name/role", error)
    return None


def focused(root, name, role, state, **kwargs):
    node = find(root, name, role, **kwargs)
    return node if node is not None and node.getState().contains(state) else None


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
