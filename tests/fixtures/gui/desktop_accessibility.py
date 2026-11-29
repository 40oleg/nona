"""Shared native desktop driver helpers; no application handlers are invoked."""
import sys
import time
import json
import ast
import re
import subprocess
import threading
from contextlib import contextmanager
from contextvars import ContextVar
from collections import deque
from types import SimpleNamespace

try:
    from gi.repository import GLib, Gio
except ImportError:  # display-free driver regressions also run on Windows
    GLib = Gio = None

ACCESS_ERRORS = (RuntimeError, LookupError) + ((GLib.Error,) if GLib else ())
_atspi = None
_deadline = ContextVar("desktop_observation_deadline", default=None)
_cache_retries = ContextVar("desktop_cache_retries", default=None)
_query_trace = ContextVar("desktop_query_trace", default=None)
_CHECKPOINT = object()
_connection = None
_connection_setup = None


class _Deadline(Exception):
    pass


def remaining_ms(requests=1):
    until = _deadline.get()
    return 800 if until is None else min(800, int((until - time.monotonic()) * 1000) // requests)


def check_deadline():
    if remaining_ms() <= 0:
        raise _Deadline()


def native_timeout(milliseconds=None):
    milliseconds = max(1, remaining_ms() if milliseconds is None else milliseconds)
    if _atspi is not None:
        _atspi.setTimeout(milliseconds, milliseconds)


@contextmanager
def budget(seconds):
    until = time.monotonic() + seconds
    outer = _deadline.get()
    token = _deadline.set(min(until, outer) if outer is not None else until)
    # Share cooldowns across quick/empty find() attempts in one wait, but never
    # reuse snapshot data or suppress the first query of the next observation.
    retries_token = _cache_retries.set({}) if outer is None else None
    try:
        yield _deadline.get()
    finally:
        _deadline.reset(token)
        if retries_token is not None: _cache_retries.reset(retries_token)
        native_timeout()  # restore the enclosing wait, or the normal RPC limit


@contextmanager
def recording_queries(observation):
    observation.update(query_count=0, queries=[])
    token = _query_trace.set(observation)
    try:
        yield
    finally:
        _query_trace.reset(token)


def query(call, *args, operation=None, requests=1, endpoint=None):
    check_deadline()
    observation = _query_trace.get()
    started = time.monotonic()
    # libatspi 2.52's cache test may refresh an uncached state object even
    # after clear_cache_single(). Name/ChildCount/GetState can make two RPCs;
    # extended GetRoleName and GetChildAtIndex (two cache tests) can make three.
    # Reserve for the whole accessor, retaining the normal per-RPC cap while
    # time permits. A final late-reply check alone cannot bound that sequence.
    milliseconds = remaining_ms(requests)
    record = {"operation": operation or getattr(call, "__name__", type(call).__name__),
              "started_monotonic_ms": round(started * 1000), "timeout_ms": milliseconds,
              "request_limit": requests, "status": "ok"}
    if endpoint is not None: record["endpoint"] = endpoint
    try:
        if milliseconds <= 0:
            raise _Deadline("insufficient budget for native request sequence")
        native_timeout(milliseconds)
        value = call(*args)
        check_deadline()  # a late reply cannot satisfy an acceptance observation
        return value
    except _Deadline:
        record["status"] = "deadline-exhausted"
        raise
    except Exception as error:
        record.update(status="error", error=str(error)[:400])
        if remaining_ms() <= 0:
            record["status"] = "deadline-exhausted"
            raise _Deadline(str(error)) from error
        raise
    finally:
        if observation is not None:
            record["elapsed_ms"] = round((time.monotonic() - started) * 1000)
            observation["query_count"] += 1
            observation["queries"].append(record)
            del observation["queries"][:-32]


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
    with budget(8):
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
        # Discovery includes per-attempt timings, even for an unchanged tree.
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
            check_deadline()
            if not context.pending(): break
            context.iteration(False)


def wait(check, *, description, seconds=8, process=None, errors=None):
    print("awaiting " + description, file=sys.stderr, flush=True)
    with budget(seconds) as until:
        try:
            while time.monotonic() < until:
                pump()
                try:
                    value = check()
                    check_deadline()
                    if value: return value
                except ACCESS_ERRORS as error:
                    remember(errors, description, error)
                if process is not None and process.poll() is not None:
                    raise AssertionError("owned process exited while awaiting " + description + ": " + str(process.returncode))
                time.sleep(min(0.05, max(0, until - time.monotonic())))
        except _Deadline:
            pass
    raise TimeoutError("observation deadline awaiting " + description + "; recent accessibility errors: " + str(errors or []))


def children(node, errors=None, count=None, *, checkpoints=False, references=True):
    if references and isinstance(node, WireNode):
        if checkpoints: yield _CHECKPOINT
        try:
            refs = query(child_references, node, operation="GetChildren")
            for ref in refs:
                if checkpoints: yield _CHECKPOINT
                try:
                    yield wire_node(ref, node.application, node.scope)
                except ACCESS_ERRORS as error:
                    remember(errors, "GetChildren child reference", error)
        except ACCESS_ERRORS as error:
            remember(errors, "GetChildren", error)
        return
    # A disappearing child must not abort traversal of the remaining siblings.
    # pyatspi's sequence iterator stops at the first invalid child index.
    try:
        if count is None:
            if checkpoints: yield _CHECKPOINT
            count = query(lambda: node.childCount, operation="ChildCount", requests=1 if isinstance(node, WireNode) else 2)
    except ACCESS_ERRORS as error:
        remember(errors, "ChildCount", error)
        return
    if count < 0:
        remember(errors, "ChildCount", RuntimeError("transient negative child count: " + str(count)))
        return
    for index in range(count):
        if checkpoints: yield _CHECKPOINT
        try:
            child = query(node.getChildAtIndex, index, operation="GetChildAtIndex " + str(index), requests=1 if isinstance(node, WireNode) else 3)
        except ACCESS_ERRORS as error:
            remember(errors, "GetChildAtIndex " + str(index), error)
            continue
        if child is not None:
            yield child


def walk(node, depth=0, errors=None, child_count=None):
    if depth > 24:
        return
    check_deadline()
    yield node
    for child in children(node, errors, child_count):
        yield from walk(child, depth + 1, errors)


def desktop(pyatspi):
    # libatspi normally grants new applications a 15 s synchronous RPC grace
    # period. Keep individual queries inside the driver's observation deadline.
    global _atspi
    _atspi = pyatspi
    native_timeout()
    root = pyatspi.Registry.getDesktop(0)
    # Also set each application's mask in find(): inheritance from the desktop
    # requires a known accessible Parent, absent from a failed GetItems cache.
    root.setCacheMask(pyatspi.cache.NAME | pyatspi.cache.ROLE)
    return root


def reference(node):
    # Public Atspi.Object fields, not a widget ID or an inferred object path.
    application = getattr(node, "app", None)
    service, path = getattr(application, "bus_name", None), getattr(node, "path", None)
    return (service, path) if service and path else None


def connect_bus():
    # GLib 2.80's synchronous constructors perform an internal Hello with the
    # default timeout and NO cancellable. Bound the caller's wait, including
    # first session connection and reconnection, independently of GIO. Only GIO
    # runs in this daemon; libatspi and acceptance checks stay on the driver.
    global _connection_setup
    check_deadline()
    if _connection_setup is not None and _connection_setup.is_alive():
        raise RuntimeError("previous GIO connection setup still pending; using live tree")
    until = time.monotonic() + remaining_ms() / 1000
    ready, lock = threading.Event(), threading.Lock()
    cancellable = Gio.Cancellable.new()
    result = {"abandoned": False, "value": None, "error": None, "stage": "session bus connection"}

    def begin(stage):
        # Serialize stage admission with caller abandonment. A returning GIO
        # call can outlive cancellation, and a timed wait can finish while the
        # clock still reports budget. Neither permits starting another stage.
        # Release the lock before GIO so an uncancellable call cannot hold up
        # the caller; an admitted constructor owns any late-result cleanup.
        with lock:
            if result["abandoned"]:
                raise RuntimeError("GIO connection setup abandoned before " + stage)
            value = int((until - time.monotonic()) * 1000)
            if value <= 0:
                raise RuntimeError("GIO connection setup deadline exhausted before " + stage)
            result["stage"] = stage
            return value

    def close_late(connection):
        if connection is not None:
            connection.close(None, None, None)  # asynchronous; never close the shared session bus

    def connect():
        connection, error = None, None
        try:
            begin("session bus connection")
            session = Gio.bus_get_sync(Gio.BusType.SESSION, cancellable)
            address_timeout = begin("accessibility bus address")
            address = session.call_sync("org.a11y.Bus", "/org/a11y/bus", "org.a11y.Bus", "GetAddress",
                                        None, GLib.VariantType.new("(s)"), Gio.DBusCallFlags.NONE,
                                        address_timeout, cancellable).unpack()[0]
            begin("accessibility bus connection")
            connection = Gio.DBusConnection.new_for_address_sync(address,
                Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION,
                None, cancellable)
        except Exception as failure:  # propagate worker failures to the polling driver
            error = failure
        with lock:
            if result["abandoned"]:
                late = connection
            else:
                result.update(value=connection, error=error)
                late = None
            ready.set()
        close_late(late)

    _connection_setup = threading.Thread(target=connect, daemon=True, name="gui-a11y-bus-setup")
    _connection_setup.start()
    ready.wait(max(0, until - time.monotonic()))
    with lock:
        result["abandoned"] = True
        connection = result.pop("value")
        expired = not ready.is_set() or time.monotonic() >= until
    if expired:
        cancellable.cancel()
        close_late(connection)
        message = "GIO connection setup timed out during " + result["stage"] + "; using live tree"
        if remaining_ms() <= 0:
            raise _Deadline(message)
        raise RuntimeError(message)
    if result["error"] is not None:
        raise result["error"]
    return connection


def bus_call(service, path, interface, method, parameters, signature):
    global _connection
    if Gio is None:
        raise RuntimeError("GIO D-Bus unavailable")
    if _connection is None or _connection.is_closed():
        _connection = None
        _connection = connect_bus()
    return query(_connection.call_sync, service, path, interface, method, parameters,
                 GLib.VariantType.new(signature), Gio.DBusCallFlags.NONE, max(1, remaining_ms()), None,
                 operation=interface + "." + method, endpoint={"service": service, "path": path}).unpack()[0]


def cache_items(application):
    # This protocol endpoint is specified by AT-SPI; widget paths come from the
    # reply. GTK 4.14 registers it only after the asynchronous Embed reply.
    return bus_call(reference(application)[0], "/org/a11y/atspi/cache", "org.a11y.atspi.Cache",
                    "GetItems", None, "(a((so)(so)(so)iiassusau))")


def child_references(node):
    service, path = reference(node)
    return bus_call(service, path, "org.a11y.atspi.Accessible", "GetChildren", None, "(a(so))")


def process_id(node):
    # libatspi 2.52's get_process_id() uses libdbus timeout -1, ignoring
    # setTimeout. Ask the same accessibility bus daemon with an explicit bound;
    # never fall back to that unbounded call, including for retained modals.
    service = getattr(getattr(node, "app", None), "bus_name", None)
    if not service:
        raise RuntimeError("accessible application has no bus name for ownership lookup")
    if GLib is None:
        raise RuntimeError("GIO D-Bus unavailable")
    return bus_call("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus",
                    "GetConnectionUnixProcessID", GLib.Variant("(s)", (service,)), "(u)")


def wire_node(ref, application, scope):
    # No private libatspi constructors or fabricated GTK paths. Older clients
    # without GIO retain indexed traversal, including its error diagnostics.
    if GLib is None: return None
    owner = reference(application)
    if (not isinstance(ref, (tuple, list)) or len(ref) != 2 or owner is None or
            not isinstance(ref[0], str) or
            ref[0] != owner[0] or not ref[0].startswith(":") or
            not isinstance(ref[1], str) or not ref[1].startswith("/") or
            ref[1] in ["/null", "/org/a11y/atspi/null"]):
        raise RuntimeError("foreign or invalid application reference mismatch")
    return WireNode(tuple(ref), application, scope)


class WireState:
    def __init__(self, words):
        if len(words) != 2 or any(not isinstance(w, int) or not 0 <= w <= 0xffffffff for w in words):
            raise RuntimeError("invalid GetState reply")
        self.bits = words[0] | (words[1] << 32)

    def contains(self, state):
        return bool(self.bits & (1 << int(state)))


class WireNode:
    """Only the public AT-SPI operations used by these acceptance fixtures.

    Every call is one bounded wire request. No object cache, event emulation,
    private libatspi ABI or application callback is involved.
    """
    def __init__(self, ref, application, scope):
        self.app, self.path = application.app, ref[1]
        self.application, self.scope = application, scope
        self.identity = None

    def rpc(self, interface, method, signature, parameters=None):
        return bus_call(reference(self)[0], self.path, interface, method, parameters, signature)

    def properties(self):
        return self.rpc("org.freedesktop.DBus.Properties", "GetAll", "(a{sv})",
                        GLib.Variant("(s)", ("org.a11y.atspi.Accessible",)))

    def get_property(self, interface, name):
        return self.rpc("org.freedesktop.DBus.Properties", "Get", "(v)",
                        GLib.Variant("(ss)", ("org.a11y.atspi." + interface, name)))

    @property
    def name(self): return self.properties()["Name"]

    @property
    def parent(self):
        ref = self.get_property("Accessible", "Parent")
        if tuple(ref) == ("", "/org/a11y/atspi/null"): return None
        return wire_node(ref, self.application, self.scope)

    @property
    def childCount(self): return self.get_property("Accessible", "ChildCount")

    def getChildAtIndex(self, index):
        ref = self.rpc("org.a11y.atspi.Accessible", "GetChildAtIndex", "((so))", GLib.Variant("(i)", (index,)))
        return wire_node(ref, self.application, self.scope)

    def getRoleName(self):
        number = self.rpc("org.a11y.atspi.Accessible", "GetRole", "(u)")
        return wire_role(number)

    def getState(self):
        return WireState(self.rpc("org.a11y.atspi.Accessible", "GetState", "(au)"))

    def clear_cache_single(self): pass  # this adapter never retains remote data

    def validate(self, name, role, record):
        props = self.properties()
        record.update(live_name=props["Name"], live_role=self.getRoleName())
        if (name is not None and record["live_name"] != name) or (role is not None and record["live_role"] != role):
            record["validation"] = "stale"
            return False
        state = self.getState()
        if state.contains(_atspi.STATE_DEFUNCT):
            record["validation"] = "defunct-or-unavailable"
            return False
        # Validate only Parent links, never names/roles or indexed children of
        # unrelated ancestors. All links must reach this lookup's owned root
        # through its exact window scope; then confirm current top-level visibility.
        owner, scope = reference(self.application), reference(self.scope)
        current, seen, scoped, top = reference(self), set(), False, None
        record["live_ancestry"] = []
        for _ in range(25):
            scoped = scoped or current == scope
            if current == owner: break
            if current in seen: raise RuntimeError("cyclic accessible ancestry")
            seen.add(current)
            ancestor = wire_node(current, self.application, self.scope)
            parent = tuple(props["Parent"]) if current == reference(self) else tuple(ancestor.get_property("Accessible", "Parent"))
            wire_node(parent, self.application, self.scope)  # reject null/foreign links
            record["live_ancestry"].append({"child": current, "parent": parent})
            top, current = current, parent
        if current != owner or not scoped:
            raise RuntimeError("detached or foreign accessible scope")
        if top is not None and top not in [tuple(r) for r in child_references(self.application)]:
            raise RuntimeError("detached accessible window")
        self.identity = (record["live_name"], record["live_role"])
        record["validation"] = "live"
        return state

    def checked_call(self, interface, method, signature, parameters):
        with budget(8):
            name, role = self.identity or (None, None)
            if not self.validate(name, role, {}): raise RuntimeError("stale or defunct native control")
            return self.rpc(interface, method, signature, parameters)

    # Keep the existing driver actions and outcome assertions on the real GTK
    # endpoint. Unsupported operations fail at the wire; nothing is simulated.
    def queryAction(self): return self
    def queryComponent(self): return self
    def queryText(self): return self
    def queryEditableText(self): return self

    def doAction(self, index):
        return self.checked_call("org.a11y.atspi.Action", "DoAction", "(b)", GLib.Variant("(i)", (index,)))

    def getExtents(self, coordinates):
        x, y, width, height = self.checked_call("org.a11y.atspi.Component", "GetExtents", "((iiii))",
                                               GLib.Variant("(u)", (int(coordinates),)))
        return SimpleNamespace(x=x, y=y, width=width, height=height)

    @property
    def characterCount(self): return self.get_property("Text", "CharacterCount")

    def getText(self, start, end):
        return self.rpc("org.a11y.atspi.Text", "GetText", "(s)", GLib.Variant("(ii)", (start, end)))

    def setTextContents(self, text):
        return self.checked_call("org.a11y.atspi.EditableText", "SetTextContents", "(b)", GLib.Variant("(s)", (text,)))


class BulkLookup:
    """One attempt's metadata hints; never an authority for absence or actions."""
    def __init__(self, application, tree, errors, receipt):
        self.application = reference(application)
        self.source = application
        self.tree = tree
        self.errors = errors
        self.items = {}
        self.receipt = receipt
        retries = _cache_retries.get()
        schedule = {"at": 0, "delay": 0.25}
        self.retry = retries.setdefault(self.application, schedule) if retries is not None else schedule
        self.attempted = set()
        receipt.update(status="unavailable", items=0, resolved_edges=0, get_children=0, indexed_children=0, metadata_reads=0,
                       cache_attempts=0, cache_queries=[])
        self.enabled = self.application is not None
        self.get_children = self.enabled
        self.refresh()
        # An unexported cache still leaves a usable GIO connection. A failed
        # connection setup must retain the original libatspi compatibility path.
        if self.enabled and _connection is not None and not _connection.is_closed():
            self.tree = wire_node(reference(tree), application, tree) or tree
        receipt["resolution"] = "owned-wire-references" if isinstance(self.tree, WireNode) else "indexed-interfaces"

    def refresh(self):
        # GTK can export/populate its cache while the live walk is in progress.
        # Do not restart that walk, or let fast errors/partial snapshots turn it
        # into a cache-only poll. Cool down after each completed request.
        if not self.enabled: return False
        if time.monotonic() < self.retry["at"]:
            if not self.receipt["cache_attempts"]: self.receipt["status"] = "cache-cooldown"
            return False
        check_deadline()
        receipt = self.receipt
        started = time.monotonic()
        attempt = {**timestamp(), "status": "querying-cache"}
        receipt["cache_queries"].append(attempt)
        del receipt["cache_queries"][:-16]
        receipt["cache_attempts"] += 1
        try:
            receipt.update(status="querying-cache", phase="Cache.GetItems")
            rows = query(cache_items, self.source, operation="Cache.GetItems")
            items = {}
            for row in rows:
                check_deadline()
                if (not isinstance(row, (tuple, list)) or len(row) != 10 or
                        any(not isinstance(row[i], (tuple, list)) or len(row[i]) != 2 for i in [0, 1, 2]) or
                        not isinstance(row[3], int) or not isinstance(row[4], int) or
                        not isinstance(row[6], str) or not isinstance(row[7], int)):
                    raise RuntimeError("unsupported Cache.GetItems row format")
                # Flattened fields: ref, app, parent, index, count, interfaces,
                # name, numeric role, description, states. Children can be lazy.
                ref, owner = tuple(row[0]), tuple(row[1])
                if owner == self.application and ref[0] == self.application[0]:
                    items[ref] = row
            self.items = items
            receipt.update(status="snapshot", items=len(self.items))
            attempt.update(status="snapshot", items=len(self.items))
        except _Deadline as error:
            receipt.update(status="deadline-exhausted", error=str(error)[:400] or "deadline during Cache.GetItems")
            attempt.update(status="deadline-exhausted", error=receipt["error"])
            raise
        except ACCESS_ERRORS as error:
            self.items.clear()
            receipt.update(status="live-fallback", items=0, error=str(error)[:400])
            attempt.update(status="live-fallback", error=receipt["error"])
            remember(self.errors, "Cache.GetItems; using live tree", error)
        finally:
            attempt["elapsed_ms"] = round((time.monotonic() - started) * 1000)
            self.retry["at"] = time.monotonic() + self.retry["delay"]
            self.retry["delay"] = min(1, self.retry["delay"] * 2)
            receipt["cache_retry_monotonic_ms"] = round(self.retry["at"] * 1000)
        return True

    def metadata(self, node):
        row = self.items.get(reference(node))
        if row is None: return None
        return {"name": row[6], "role": row[7], "source": "Cache.GetItems"}

    def candidates(self, name, role):
        expected_role = role_number(role)
        scope = reference(self.tree)
        for ref, row in self.items.items():
            check_deadline()
            if row[6] != name or (role is not None and row[7] != expected_role): continue
            chain, seen, current = [], set(), ref
            while current != scope and current in self.items and current not in seen and len(chain) < 24:
                seen.add(current)
                item = self.items[current]
                chain.append((current, item[3]))
                current = tuple(item[2])
            if current != scope: continue  # foreign window, missing ancestry or cycle
            hint = (tuple(chain), row[6], row[7])
            if hint in self.attempted: continue
            self.attempted.add(hint)  # unchanged stale hints must not starve the live walk
            node = self.tree
            try:
                self.receipt["phase"] = "resolve-candidate"
                if isinstance(self.tree, WireNode):
                    yield wire_node(ref, self.source, self.tree.scope)
                    continue
                for expected, index in reversed(chain):
                    if index < 0: raise RuntimeError("transient cached index")
                    node = query(node.getChildAtIndex, index, operation="candidate GetChildAtIndex " + str(index), requests=3)
                    self.receipt["resolved_edges"] += 1
                    if node is None or reference(node) != expected:
                        raise RuntimeError("cached index reference mismatch")
                yield node
            except ACCESS_ERRORS as error:
                remember(self.errors, "bulk candidate; using live tree", error)
                self.receipt["candidate_error"] = str(error)[:400]

    def children(self, node, count=None):
        refs = None
        if self.get_children and reference(node) is not None:
            yield _CHECKPOINT
            try:
                self.receipt["phase"] = "GetChildren"
                self.receipt["get_children"] += 1
                refs = query(child_references, node, operation="GetChildren")
                if not isinstance(self.tree, WireNode): refs = [tuple(ref) for ref in refs]
                count = len(refs)
            except ACCESS_ERRORS as error:
                # UnknownMethod/UnknownObject and timeouts are observable and
                # fall back to bounded live ChildCount/GetChildAtIndex calls.
                self.get_children = False
                self.receipt["children_error"] = str(error)[:400]
                remember(self.errors, "GetChildren; using indexed live tree", error)
        if refs is not None and isinstance(self.tree, WireNode):
            for ref in refs:
                yield _CHECKPOINT
                try:
                    child = wire_node(ref, self.source, self.tree.scope)
                    self.receipt["resolved_edges"] += 1
                    yield child
                except ACCESS_ERRORS as error:
                    remember(self.errors, "GetChildren child reference", error)
            return
        for child in children(node, self.errors, count, checkpoints=True, references=False):
            if child is _CHECKPOINT:
                yield child
                continue
            self.receipt["indexed_children"] += 1
            if self.enabled and (reference(child) is None or reference(child)[0] != self.application[0]):
                remember(self.errors, "live child", RuntimeError("foreign application reference mismatch"))
                continue
            # Do not compare by enumerate position: children() tolerates holes.
            if refs is not None and reference(child) not in refs:
                remember(self.errors, "live child", RuntimeError("GetChildren reference mismatch"))
                continue
            yield child


def role_number(role):
    return getattr(_atspi, "ROLE_" + role.upper().replace(" ", "_"), None) if role else None


def live(node, name, role, record):
    if isinstance(node, WireNode): return node.validate(name, role, record)
    node.clear_cache_single()
    record["live_name"] = query(lambda: node.name, operation="live Name", requests=2)
    record["live_role"] = query(node.getRoleName, requests=3)
    if record["live_name"] != name or (role is not None and record["live_role"] != role):
        record["validation"] = "stale"
        return False
    state = query(node.getState, operation="GetState", requests=2)
    # STATES is deliberately uncached. contains() may do another GetState;
    # reset its timeout and record it independently of the preceding call.
    if _atspi is not None and query(state.contains, _atspi.STATE_DEFUNCT, operation="State.contains DEFUNCT"):
        record["validation"] = "defunct-or-unavailable"
        return False
    record["validation"] = "live"
    return state


def modal_scope(application, within, pid, errors, record):
    tree, name, role = within
    try:
        if pid is None or query(process_id, tree, operation="modal process identity") != pid:
            record["validation"] = "unowned"
            return False
        state = live(tree, name, role, record)
        if not state: return False
        owner, ref = reference(application), reference(tree)
        if owner is not None and (ref is None or ref[0] != owner[0]):
            record["validation"] = "foreign-application"
            return False
        if not query(state.contains, _atspi.STATE_MODAL, operation="State.contains MODAL"):
            record["validation"] = "not-modal"
            return False
        if isinstance(tree, WireNode):
            record["parent_query"] = "validated wire ancestry"
            return True  # validate() already checked current top-level membership
        # A retained proxy may still answer while its window is being removed.
        # Require membership in the application's CURRENT visible top levels.
        try:
            refs = query(child_references, application)
            attached = ref is not None and ref in [tuple(r) for r in refs]
            record["parent_query"] = "GetChildren"
        except ACCESS_ERRORS as error:
            remember(errors, "modal parent GetChildren; using indexed live tree", error)
            record["parent_query"] = "indexed-live-fallback"
            attached = any((ref is not None and reference(c) == ref) or (ref is None and c is tree)
                           for c in children(application, errors))
        if not attached:
            record["validation"] = "detached-window"
        return attached
    except ACCESS_ERRORS as error:
        record["error"] = str(error)
        remember(errors, "modal scope validation", error)
        return False


def search(tree, bulk, count, modal_action, name=None, role=None):
    # Visit siblings before descendants. Defer filesystem containers until the
    # rest of a modal dialog (including its action bar) has been examined.
    # Queue child iterators, not materialized siblings: validate child zero
    # before spending any serialized RPCs on the rest of a wide partial tree.
    queue, deferred = deque([(iter((tree,)), 0)]), deque()
    seen = set()
    file_roles = ["tree table", "table", "list", "list box", "directory pane"]
    file_roles += [role_number(r) for r in file_roles if role_number(r) is not None]
    while queue or deferred:
        check_deadline()
        if not queue:
            node, depth = deferred.popleft()
            queue.append((bulk.children(node), depth + 1))
            continue
        siblings, depth = queue[0]
        try:
            node = next(siblings)
        except StopIteration:
            queue.popleft()
            continue
        if node is _CHECKPOINT:
            yield _CHECKPOINT, None
            continue
        key = reference(node) or id(node)
        if key in seen: continue
        seen.add(key)
        record = {}
        try:
            if isinstance(node, WireNode):
                # Candidates use snapshot hints above. Fallback must also find
                # renamed controls hidden by stale hints: one GetAll, without
                # libatspi's implicit state refresh or unrelated role reads.
                if reference(node) == bulk.application and role not in [None, "application"]:
                    record = {"role": role_number("application"), "source": "owned application"}
                else:
                    yield _CHECKPOINT, None
                    bulk.receipt["metadata_reads"] += 1
                    record = {"name": node.properties()["Name"], "source": "wire GetAll"}
                if "role" not in record and modal_action:
                    yield _CHECKPOINT, None
                    bulk.receipt["metadata_reads"] += 1
                    record["role"] = node.getRoleName()
                yield node, record
                if depth < 24:
                    if modal_action and record.get("role") in file_roles:
                        deferred.append((node, depth))
                    else:
                        queue.append((bulk.children(node), depth + 1))
                continue
            # Snapshot absence/old metadata cannot hide a live control. Legacy
            # clients without references retain their libatspi metadata cache.
            if bulk.enabled: node.clear_cache_single()
            yield _CHECKPOINT, None
            bulk.receipt["phase"] = "live-metadata"
            bulk.receipt["metadata_reads"] += 1
            record["name"] = query(lambda: node.name, operation="Name", requests=2)
            yield _CHECKPOINT, None
            bulk.receipt["phase"] = "live-metadata"
            bulk.receipt["metadata_reads"] += 1
            record["role"] = query(node.getRoleName, requests=3)
        except ACCESS_ERRORS as error:
            record["error"] = str(error)
            remember(bulk.errors, "accessible metadata/validation", error)
        yield node, record
        if depth >= 24: continue
        if modal_action and record.get("role") in file_roles:
            deferred.append((node, depth))
        else:
            queue.append((bulk.children(node, count if node is tree else None), depth + 1))


def find(root, name, role=None, *, pid=None, errors=None, trace=None, within=None, required_state=None):
    started = time.monotonic()
    roots = [(root, None)]
    query_errors = []
    observation = {"owned_pid": pid, "target": name, "required_role": role, "applications": [], "nodes": [], "bulk": []}
    if required_state is not None: observation["required_state"] = int(required_state)
    found = None
    visited = []
    exhausted = False
    with budget(8) as until, recording_queries(observation):
        observation.update(started_unix_ms=round(time.time() * 1000), started_monotonic_ms=round(started * 1000),
                           deadline_monotonic_ms=round(until * 1000))
        try:
            if pid is not None:
                roots = []
                for application in children(root, query_errors):
                    identity = {}
                    observation["applications"].append(identity)
                    try:
                        # Cache metadata only. GTK 4.14.5's root cache can say
                        # zero children while its live tree already has a frame.
                        application.setCacheMask(_atspi.cache.NAME | _atspi.cache.ROLE if _atspi else 0)
                        identity["pid"] = query(process_id, application, operation="application process identity")
                        if identity["pid"] == pid:
                            roots.append((application, identity))
                    except ACCESS_ERRORS as error:
                        identity["error"] = str(error)
                        remember(query_errors, "application process identity/tree", error)
            for application, identity in roots:
                tree, count = application, None
                if within is not None:
                    tree, scope_name, scope_role = within
                    scope_record = {"name": scope_name, "role": scope_role}
                    observation["scope"] = scope_record
                    if not modal_scope(application, within, pid, query_errors, scope_record): continue
                receipt = {}
                observation["bulk"].append(receipt)
                bulk = BulkLookup(application if pid is not None else None, tree, query_errors, receipt)
                # Test doubles / older clients without public object references
                # retain the original libatspi-only live fallback.
                if not bulk.enabled and identity is not None and within is None:
                    count = identity["child_count"] = query(lambda: application.childCount, operation="ChildCount", requests=2)
                def nodes():
                    for node in bulk.candidates(name, role):
                        yield node, bulk.metadata(node)
                    receipt["fallback"] = "live-tree"  # snapshots never prove absence
                    for node, record in search(bulk.tree, bulk, count, within is not None and role == "push button", name, role):
                        if bulk.refresh():
                            for candidate in bulk.candidates(name, role):
                                yield candidate, bulk.metadata(candidate)
                        if node is not _CHECKPOINT: yield node, record
                for node, record in nodes():
                    visited.append(node)
                    if isinstance(node, WireNode): record["reference"] = reference(node)
                    observation["nodes"].append(record)
                    try:
                        expected_role = role_number(role)
                        if record.get("name") == name and (role is None or record.get("role") in [role, expected_role] or
                                                            (isinstance(node, WireNode) and "role" not in record)):
                            # Metadata selects a candidate, never an action proxy.
                            # Re-read on this exact interface before returning it.
                            receipt["phase"] = "live-validation"
                            state = live(node, name, role, record)
                            if state:
                                if required_state is not None and not query(state.contains, required_state, operation="State.contains FOCUSED"):
                                    record["validation"] = "not-focused"
                                    continue
                                found = node
                                break
                    except ACCESS_ERRORS as error:
                        record["error"] = str(error)
                        remember(query_errors, "accessible metadata/validation", error)
                if found is not None: break
        except _Deadline as error:
            exhausted = True
            if str(error): remember(query_errors, "discovery deadline", error)
        if found is None:
            # Live children need not exist in libatspi's cached child arrays.
            # Invalidate the interfaces actually visited, not a cached subtree.
            # These are local operations, including after budget exhaustion.
            for node in visited:
                node.clear_cache_single()
        observation["elapsed_ms"] = round((time.monotonic() - started) * 1000)
    observation["errors"] = query_errors
    if errors is not None:
        errors.extend(query_errors)
        del errors[:-16]
    observation["status"] = ("deadline-exhausted" if exhausted else
                             "found" if found is not None else
                             "accessibility-query-error" if query_errors else
                             "owned-pid-missing" if not roots else
                             "scope-unavailable" if within is not None and observation.get("scope", {}).get("validation") != "live" else
                             "owned-tree-empty" if pid is not None and len(observation["nodes"]) <= len(roots) else
                             "candidate-unavailable" if any(n.get("validation") in ["stale", "defunct-or-unavailable", "not-focused"] for n in observation["nodes"]) else
                             "name-found-role-filtered" if any(n.get("name") == name for n in observation["nodes"]) else
                             "target-absent")
    if trace is not None:
        trace.tree(observation)
    return found


def focused(root, name, role, state, **kwargs):
    # Keep focus membership in the same lookup budget and timing receipt.
    return find(root, name, role, required_state=state, **kwargs)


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


def wire_role(number):
    # GTK's GetRoleName can name a different role (notably editable entries).
    for name, value in vars(_atspi).items():
        if name.startswith("ROLE_") and value == number:
            return name[5:].lower().replace("_", " ")
    raise RuntimeError("unknown AT-SPI numeric role: " + str(number))


def snapshot_calls(calls):
    """Pipeline at most 32 independent GIO requests on the owned connection.

    Only this call owns the replies. Callbacks always consume call_finish(),
    including after cancellation, but cannot change a finished receipt. Drain
    cancellation callbacks here: neither driver's failure teardown pumps GLib.
    Keep the default context for exceptionally late replies; never close the
    shared connection or leave a private context undriven.
    """
    connection = _connection
    if connection is None or connection.is_closed():
        raise RuntimeError("snapshot accessibility connection closed")
    context = GLib.MainContext.default()
    cancel = Gio.Cancellable.new()
    pending, replies, failures = {}, {}, []
    outstanding = set()
    collecting, exhausted, completed = True, False, False
    calls = iter(calls)
    observation = _query_trace.get()
    queries = observation["queries"] if observation is not None else None

    def retain(record):
        # Finish order keeps an early stalled request in the bounded receipt
        # even when hundreds of later requests completed before its timeout.
        if queries is not None:
            queries.append(record)
            del queries[:-32]

    def finished(source, result, key):
        try:
            value, error = source.call_finish(result).unpack()[0], None
        except Exception as failure:
            value, error = None, failure
        outstanding.discard(key)
        if not collecting: return  # no late reply can mutate snapshot evidence
        started, until, record = pending.pop(key)
        record["elapsed_ms"] = round((time.monotonic() - started) * 1000)
        if remaining_ms() <= 0:
            error = _Deadline("late snapshot reply")
        elif time.monotonic() >= until:
            error = RuntimeError("snapshot RPC timed out: " + record["operation"])
        if error is not None:
            record.update(status="deadline-exhausted" if isinstance(error, _Deadline) else "error", error=str(error)[:400])
            failures.append(error)
        else:
            record["status"] = "ok"
            replies[key] = value
        retain(record)

    context.push_thread_default()
    try:
        while True:
            check_deadline()
            if failures: raise failures[0]
            for started, until, record in pending.values():
                if time.monotonic() >= until:
                    record.update(status="error", error="snapshot RPC timed out: " + record["operation"])
                    raise RuntimeError(record["error"])
            while not exhausted and len(pending) < 32:
                check_deadline()
                call = next(calls, None)
                if call is None:
                    exhausted = True
                    break
                key, node, interface, method, parameters, signature = call
                service, path = reference(node)
                started, milliseconds = time.monotonic(), remaining_ms()
                if milliseconds <= 0: raise _Deadline("snapshot admission deadline exhausted")
                record = {"operation": interface + "." + method, "endpoint": {"service": service, "path": path},
                          "started_monotonic_ms": round(started * 1000), "timeout_ms": milliseconds,
                          "request_limit": 1, "status": "pending"}
                pending[key] = (started, started + milliseconds / 1000, record)
                outstanding.add(key)
                if observation is not None:
                    observation["query_count"] += 1
                try:
                    connection.call(service, path, interface, method, parameters, GLib.VariantType.new(signature),
                                    Gio.DBusCallFlags.NONE, milliseconds, cancel, finished, key)
                except Exception as error:
                    outstanding.discard(key)  # a rejected call has no async result
                    record.update(status="error", error=str(error)[:400])
                    raise
            if not pending:
                completed = True
                return replies
            # A missing callback must not leave iteration(True) waiting forever.
            milliseconds = max(1, int((min(v[1] for v in pending.values()) - time.monotonic()) * 1000))
            wake = GLib.timeout_source_new(milliseconds)
            wake.set_callback(lambda *args: False)
            wake.attach(context)
            try:
                context.iteration(True)
            finally:
                wake.destroy()
    finally:
        collecting = False
        for started, _, record in pending.values():
            if record["status"] == "pending":
                record["status"] = "deadline-exhausted" if remaining_ms() <= 0 else "cancelled"
            record["elapsed_ms"] = round((time.monotonic() - started) * 1000)
            retain(record)
        # Drop snapshot rows even if GIO delivers a cancellation callback later.
        pending.clear()
        if not completed: replies.clear()
        try:
            cancel.cancel()
            if outstanding:
                # Collection and its evidence are already frozen. This separate
                # teardown allowance admits no RPCs or acceptance results, even
                # after the observation deadline. Bound both a missing callback
                # and unrelated continuously ready sources on the shared context.
                until = time.monotonic() + 0.1
                wake = GLib.timeout_source_new(100)
                wake.set_callback(lambda *args: False)
                wake.attach(context)
                try:
                    for _ in range(256):
                        if not outstanding or time.monotonic() >= until: break
                        context.iteration(True)
                finally:
                    wake.destroy()
        finally:
            context.pop_thread_default()


def write_snapshot(path, root, coordinates, *, pid, errors=None, trace=None, metadata=None):
    """Complete live evidence in one budget; never an action cache.

    Establish the owned window once, then check each current child/Parent edge,
    state and metadata as we traverse it. Bounds here are passive evidence only:
    public getExtents() and actions still do their full current-identity check.
    No cached GetItems rows or best-effort walk() may certify completeness.
    """
    observation = {**(metadata or {}), **timestamp(), "owned_pid": pid, "complete": False,
                   "tree": [], "errors": []}
    started = time.monotonic()
    records = []
    try:
        with budget(8), recording_queries(observation):
            if not isinstance(root, WireNode):
                raise RuntimeError("complete snapshot requires owned live wire references")
            if process_id(root) != pid:
                raise RuntimeError("unowned snapshot window")
            name, role = root.identity or (None, None)
            if not root.validate(name, role, {}):
                raise RuntimeError("stale or defunct snapshot window")
            parent = wire_node(reference(root.application), root.application, root.scope)
            parent_record = {"name": parent.properties()["Name"], "role": parent.getRoleName()}
            seen = {reference(root)}
            level = [(root, reference(parent), parent_record, ())]
            operations = [
                ("properties", "org.freedesktop.DBus.Properties", "GetAll", GLib.Variant("(s)", ("org.a11y.atspi.Accessible",)), "(a{sv})"),
                ("state", "org.a11y.atspi.Accessible", "GetState", None, "(au)"),
                ("role", "org.a11y.atspi.Accessible", "GetRole", None, "(u)"),
                ("bounds", "org.a11y.atspi.Component", "GetExtents", GLib.Variant("(u)", (int(coordinates),)), "((iiii))"),
                ("children", "org.a11y.atspi.Accessible", "GetChildren", None, "(a(so))"),
            ]
            while level:
                values = snapshot_calls(((reference(node), field), node, interface, method, parameters, signature)
                                        for node, _, _, _ in level for field, interface, method, parameters, signature in operations)
                following = []
                for node, parent_ref, parent_record, order in level:
                    check_deadline()
                    ref = reference(node)
                    props, state, number, bounds, refs = (values[(ref, field)] for field, *_ in operations)
                    if tuple(props["Parent"]) != parent_ref:
                        raise RuntimeError("detached snapshot child/Parent edge")
                    if WireState(state).contains(_atspi.STATE_DEFUNCT):
                        raise RuntimeError("defunct snapshot node")
                    record = {"reference": ref, "name": props["Name"], "role": wire_role(number),
                              "parent": {"reference": parent_ref, **parent_record}, "window_bounds": list(bounds)}
                    if len(refs) != props["ChildCount"]:
                        raise RuntimeError("snapshot children changed during observation")
                    records.append((order, record))
                    if len(seen) + len(refs) > 4096:
                        raise RuntimeError("snapshot node limit exceeded")
                    for index, child_ref in enumerate(refs):
                        child = wire_node(child_ref, root.application, root.scope)
                        child_ref = reference(child)
                        if len(order) >= 24 or child_ref in seen:
                            raise RuntimeError("cyclic or over-depth snapshot tree")
                        seen.add(child_ref)
                        following.append((child, ref, {"name": record["name"], "role": record["role"]}, (*order, index)))
                level = following
            # A window removed during the observation cannot certify a full tree.
            if not root.validate(name, role, {}) or process_id(root) != pid:
                raise RuntimeError("snapshot window changed during observation")
            check_deadline()
            observation["complete"] = True
    except Exception as error:
        message = "snapshot deadline exhausted" if isinstance(error, _Deadline) else str(error)
        observation["errors"].append(message)
        remember(errors, "complete accessibility snapshot", message)
        raise RuntimeError(message) from error
    finally:
        # Reply and breadth-first query order never change the published DFS order.
        observation["tree"] = [record for _, record in sorted(records, key=lambda item: item[0])]
        observation["elapsed_ms"] = round((time.monotonic() - started) * 1000)
        path.write_text(json.dumps(observation, ensure_ascii=False, indent=2), encoding="utf-8")
        if trace is not None:
            trace.emit("accessibility-snapshot", **observation)
    return observation


def validate_input(*nodes):
    """Recheck retained coordinate subjects immediately before physical input."""
    with budget(8):
        for node in nodes:
            if not isinstance(node, WireNode) or node.identity is None or not node.validate(*node.identity, {}):
                raise RuntimeError("stale or defunct input coordinate subject")


def component_receipt(node, coordinates, *, pid):
    """Fresh raw input bounds plus live identity/ancestry, never normalized."""
    with budget(8):
        record = {"owned_pid": pid, "reference": reference(node)}
        if not isinstance(node, WireNode) or node.identity is None or not node.validate(*node.identity, record):
            raise RuntimeError("stale or defunct component receipt subject")
        if process_id(node) != pid:
            raise RuntimeError("unowned component receipt subject")
        # Identity, ancestry and PID were just checked in this same budget.
        # Read the wire once instead of repeating the whole validation walk.
        bounds = node.rpc("org.a11y.atspi.Component", "GetExtents", "((iiii))",
                          GLib.Variant("(u)", (int(coordinates),)))
        record["window_bounds"] = list(bounds)
        return record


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
