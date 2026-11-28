"""Shared native desktop driver helpers; no application handlers are invoked."""
import sys
import time
import json
import ast
import re
import subprocess

try:
    from gi.repository import GLib
except ImportError:  # display-free driver regressions also run on Windows
    GLib = None

ACCESS_ERRORS = (RuntimeError, LookupError) + ((GLib.Error,) if GLib else ())


def remember(errors, operation, error):
    if errors is not None:
        errors.append(operation + ": " + str(error))
        del errors[:-16]


def timestamp():
    return {"unix_ms": round(time.time() * 1000), "monotonic_ms": round(time.monotonic() * 1000)}


def assert_text(node, expected, observations, stage):
    # AT-SPI exposes GtkEntry (GtkEditable), not its internal GtkText. GTK 4.14's
    # editable GetText clamps -1 to zero. CharacterCount supplies Unicode
    # character offsets, independent of UTF-8 bytes and UTF-16 code units.
    text = node.queryText()
    count = text.characterCount
    result = {**timestamp(), "stage": stage, "name": node.name, "role": node.getRoleName(),
              "character_count": count, "range": [0, count], "expected": expected,
              "actual": text.getText(0, count)}
    observations.append(result)  # keep the actual value even when the assertion fails
    assert count == len(expected) and result["actual"] == expected, stage + ": " + repr(result)


class Trace:
    """Write-through diagnostics survive a failed first lookup or driver timeout."""
    def __init__(self, path):
        self.path = path
        self.last_tree = None

    def emit(self, stage, **values):
        record = {**timestamp(), "stage": stage, **values}
        with self.path.open("a", encoding="utf-8") as output:
            output.write(json.dumps(record, ensure_ascii=False) + "\n")

    def tree(self, observation):
        # Write transitions, not 20 identical full snapshots per second.
        if observation != self.last_tree:
            self.last_tree = observation
            self.emit("accessibility-tree", **observation)


def bus_diagnostics(trace, pid):
    # Failure-only independent bus observation, before terminating the app.
    # The bus daemon can report an owned connection even if GTK cannot service
    # its root/cache objects. This never retries or satisfies an acceptance wait.
    until = time.monotonic() + 3
    def command(stage, *args):
        remaining = until - time.monotonic()
        if remaining <= 0:
            trace.emit("bus-probe-budget-exhausted", owned_pid=pid)
            return None
        try:
            result = subprocess.run(["gdbus", *args], capture_output=True, text=True,
                                    timeout=min(0.8, remaining))
            trace.emit(stage, owned_pid=pid, arguments=list(args), status=result.returncode,
                       stdout=result.stdout, stderr=result.stderr)
            return result.stdout if result.returncode == 0 else None
        except subprocess.TimeoutExpired as error:
            partial = {key: value.decode("utf-8", "replace") if isinstance(value, bytes) else value
                       for key, value in {"stdout": error.stdout, "stderr": error.stderr}.items()}
            trace.emit(stage, owned_pid=pid, arguments=list(args), error=str(error), **partial)
            return None
        except OSError as error:
            trace.emit(stage, owned_pid=pid, arguments=list(args), error=str(error))
            return None
    def call(stage, address, destination, path, method, *args):
        return command(stage, "call", *address, "--dest", destination,
                       "--object-path", path, "--method", method, *args)
    raw = call("a11y-bus-address", ["--session"], "org.a11y.Bus", "/org/a11y/bus", "org.a11y.Bus.GetAddress")
    if raw is None: return
    try:
        address = ["--address", ast.literal_eval(raw)[0]]
        raw = call("a11y-bus-names", address, "org.freedesktop.DBus", "/org/freedesktop/DBus",
                   "org.freedesktop.DBus.ListNames")
        if raw is None: return
        names = ast.literal_eval(raw)[0]
    except (ValueError, SyntaxError, IndexError) as error:
        trace.emit("a11y-bus-parse-error", error=str(error))
        return
    owned = []
    checked = 0
    candidates = [name for name in names if name.startswith(":")]
    for name in candidates:
        if time.monotonic() >= until: break
        raw = call("a11y-service-pid", address, "org.freedesktop.DBus", "/org/freedesktop/DBus",
                   "org.freedesktop.DBus.GetConnectionUnixProcessID", name)
        if raw is None: continue
        match = re.fullmatch(r"\(uint32 (\d+),\)\s*", raw)
        if match is None:
            trace.emit("a11y-service-pid-parse-error", service=name, stdout=raw)
            continue
        checked += 1
        if int(match[1]) == pid: owned.append(name)
    trace.emit("owned-a11y-services", owned_pid=pid, services=owned, checked=checked,
               candidates=len(candidates), complete=checked == len(candidates))
    for name in owned:
        for path in ["/org/a11y/atspi/accessible/root", "/org/a11y/atspi/cache"]:
            command("a11y-service-objects", "introspect", *address, "--dest", name, "--object-path", path, "--xml")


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


def find(root, name, role=None, *, pid=None, errors=None, trace=None):
    roots = [root]
    query_errors = []
    observation = {"owned_pid": pid, "target": name, "required_role": role, "applications": [], "nodes": []}
    if pid is not None:
        roots = []
        for application in children(root, query_errors):
            identity = {}
            observation["applications"].append(identity)
            try:
                application.setCacheMask(0)  # ATSPI_CACHE_NONE, before reading children
                identity["pid"] = application.get_process_id()
                if identity["pid"] == pid:
                    roots.append(application)
                    identity["child_count"] = application.childCount
            except ACCESS_ERRORS as error:
                identity["error"] = str(error)
                remember(query_errors, "application process identity/tree", error)
    found = None
    for tree in roots:
        for node in walk(tree, errors=query_errors):
            try:
                actual_name, actual_role = node.name, node.getRoleName()
                observation["nodes"].append({"name": actual_name, "role": actual_role})
                if actual_name == name and (role is None or actual_role == role):
                    found = node
                    break
            except ACCESS_ERRORS as error:
                remember(query_errors, "accessible name/role", error)
        if found is not None: break
    observation["errors"] = query_errors
    if errors is not None:
        errors.extend(query_errors)
        del errors[:-16]
    observation["status"] = ("found" if found is not None else
                             "accessibility-query-error" if query_errors else
                             "owned-pid-missing" if not roots else
                             "owned-tree-empty" if pid is not None and len(observation["nodes"]) <= len(roots) else
                             "name-found-role-filtered" if any(n["name"] == name for n in observation["nodes"]) else
                             "target-absent")
    if trace is not None:
        trace.tree(observation)
    return found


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
