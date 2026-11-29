"""Driver regressions run without GTK or a display."""
from types import SimpleNamespace
import unittest
import tempfile
import json
import threading
import time
from pathlib import Path
from unittest.mock import patch
import desktop_accessibility as access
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

    def clear_cache_single(self):
        pass

    def getState(self):
        return SimpleNamespace(contains=lambda state: False)


class Driver(unittest.TestCase):
    def setUp(self):
        api = SimpleNamespace(cache=SimpleNamespace(NONE=0, NAME=8, ROLE=16),
                              STATE_DEFUNCT=6, setTimeout=lambda *args: None)
        self.api_patch = patch.object(access, "_atspi", api)
        self.api_patch.start()
        self.addCleanup(self.api_patch.stop)
        for number, role in enumerate(["application", "panel", "frame", "dialog", "push button", "text", "label", "table row", "tree table"]):
            setattr(api, "ROLE_" + role.upper().replace(" ", "_"), number + 100)

    def bulk_tree(self):
        """A real reference/index graph, independent of the snapshot contents."""
        app = Accessible(role="application")
        app.path = "/application"
        app.app = SimpleNamespace(bus_name=":1.42")
        app.get_process_id = lambda: 42
        app.setCacheMask = lambda mask: None
        nodes = [app]
        def add(parent, name="", role="panel"):
            node = Accessible(name=name, role=role)
            node.path = "/object_" + str(len(nodes))
            node.app = app.app
            node.get_process_id = app.get_process_id
            parent.children += (node,)
            parent.childCount += 1
            nodes.append(node)
            return node
        def items():
            parents = {id(c): (p, i) for p in nodes for i, c in enumerate(p.children)}
            return [(access.reference(n), access.reference(app),
                     access.reference(parents[id(n)][0]) if n is not app else ("", "/null"),
                     parents[id(n)][1] if n is not app else -1,
                     n.childCount if n is not app else 0, [], n.name, access.role_number(n.role), "", [0, 0]) for n in nodes]
        return app, add, items

    def test_bulk_snapshot_bypasses_large_tree_but_activates_the_native_candidate(self):
        app, add, items = self.bulk_tree()
        listing = add(app)
        for i in range(300): add(listing, "file " + str(i), "table row")
        button = add(app, "Select", "push button")
        activated = []
        button.queryAction = lambda: SimpleNamespace(doAction=lambda i: activated.append(button) or True)
        listing.getChildAtIndex = lambda i: self.fail("lookup entered the filesystem")
        receipt = []
        with patch.object(access, "cache_items", return_value=items()):
            node = find(Accessible(app), "Select", "push button", pid=42,
                        trace=SimpleNamespace(tree=receipt.append))
        self.assertIs(node, button)
        self.assertTrue(node.queryAction().doAction(0))
        self.assertEqual(activated, [button])
        self.assertEqual(receipt[-1]["bulk"][0]["resolved_edges"], 1)

    def test_partial_bulk_snapshot_uses_live_children_instead_of_cached_zero(self):
        app, add, items = self.bulk_tree()
        entry = add(add(app), "Service name", "text")
        partial = items()[:1]  # GTK's root row always reports zero children.
        calls = []
        def live(node):
            calls.append(node)
            return [access.reference(c) for c in node.children]
        with patch.object(access, "cache_items", return_value=partial), \
             patch.object(access, "child_references", side_effect=live):
            self.assertIs(find(Accessible(app), "Service name", "text", pid=42), entry)
        self.assertIn(app, calls)

    def test_partial_snapshot_wide_tree_validates_first_child_before_fetching_siblings(self):
        for scope in ["application", "dialog", "deferred"]:
            for supported in [True, False]:
                with self.subTest(scope=scope, get_children=supported):
                    app, add, items = self.bulk_tree()
                    tree = app if scope == "application" else add(app, "Owned chooser", "dialog")
                    parent = add(tree, role="list") if scope == "deferred" else tree
                    button = add(parent, "Select", "push button")
                    for i in range(300): add(parent, "file " + str(i), "table row")
                    partial = items()[:1]  # No target or sibling hints, root count zero.
                    access._atspi.STATE_MODAL = 99
                    tree.getState = lambda: SimpleNamespace(contains=lambda state: state == 99)
                    within = None if tree is app else (tree, "Owned chooser", "dialog")
                    now, indexed, snapshots = 0, [], []
                    def rpc():
                        nonlocal now
                        now += min(0.05, max(0, access.remaining_ms()) / 1000)
                    def child_refs(node):
                        rpc()
                        if not supported: raise RuntimeError("UnknownMethod")
                        return [access.reference(c) for c in node.children]
                    for node in list(walk(app)):
                        def child(index, node=node):
                            rpc()
                            indexed.append((node, index))
                            return node.children[index]
                        node.getChildAtIndex = child
                    with patch.object(access.time, "monotonic", side_effect=lambda: now), \
                         patch.object(access, "cache_items", return_value=partial), \
                         patch.object(access, "child_references", side_effect=child_refs), access.budget(0.6):
                        found = find(Accessible(app), "Select", "push button", pid=42, within=within,
                                     trace=SimpleNamespace(tree=snapshots.append))
                    self.assertIs(found, button)
                    self.assertEqual([i for node, i in indexed if node is parent], [0])
                    self.assertLess(now, 0.6)
                    self.assertEqual(snapshots[-1]["status"], "found")

    def test_bulk_lookup_spends_gc_service_turns_on_the_target_path_only(self):
        app, add, items = self.bulk_tree()
        parent = app
        for _ in range(7): parent = add(parent)
        entry = add(parent, "Service name", "text")
        snapshot = items()
        now, turns = 0, []
        def rpc(operation, result):
            nonlocal now
            turns.append(operation)
            now += 0.4  # JS/redraw/GC between main-thread D-Bus dispatches
            return result
        for node in list(walk(app)):
            children = node.children
            node.getChildAtIndex = lambda i, children=children: rpc("child", children[i])
            if node is not entry:
                node.getRoleName = lambda: self.fail("read unrelated live metadata")
        entry.getRoleName = lambda: rpc("role", "text")
        entry.getState = lambda: rpc("state", SimpleNamespace(contains=lambda state: False))
        with patch.object(access.time, "monotonic", side_effect=lambda: now), \
             patch.object(access, "cache_items", side_effect=lambda app: rpc("GetItems", snapshot)):
            self.assertIs(find(Accessible(app), "Service name", "text", pid=42), entry)
        self.assertLess(now, 8)
        self.assertEqual(turns.count("GetItems"), 1)
        self.assertEqual(turns.count("child"), 8)

    def test_unsupported_bulk_format_keeps_a_concise_live_fallback_receipt(self):
        app, add, items = self.bulk_tree()
        entry = add(app, "Service name", "text")
        snapshots = []
        with patch.object(access, "cache_items", return_value=[("old wire format",)]), \
             patch.object(access, "child_references", side_effect=RuntimeError("UnknownMethod")):
            self.assertIs(find(Accessible(app), "Service name", "text", pid=42,
                               trace=SimpleNamespace(tree=snapshots.append)), entry)
        receipt = snapshots[-1]["bulk"][0]
        self.assertEqual(receipt["status"], "live-fallback")
        self.assertIn("row format", receipt["error"])
        self.assertIn("UnknownMethod", receipt["children_error"])

    def test_owned_modal_scope_ignores_main_window_and_large_deep_listing(self):
        app, add, items = self.bulk_tree()
        add(add(app, "Main", "frame"), "Select", "push button")
        dialog = add(app, "Nona folder selection", "dialog")
        listing = add(dialog, role="tree table")
        for i in range(300): add(add(listing), "file " + str(i), "table row")
        button = add(add(dialog), "Select", "push button")
        dialog.getState = lambda: SimpleNamespace(contains=lambda state: state == 99)
        access._atspi.STATE_MODAL = 99
        # Even with unavailable Cache, breadth first lookup must reach the real
        # action bar before descending into a large file list.
        listing.children[0].getChildAtIndex = lambda i: self.fail("walked file rows before action bar")
        with patch.object(access, "cache_items", side_effect=RuntimeError("UnknownMethod")), \
             patch.object(access, "child_references", side_effect=RuntimeError("UnknownMethod")):
            self.assertIs(find(Accessible(app), "Select", "push button", pid=42,
                               within=(dialog, "Nona folder selection", "dialog")), button)
        with patch.object(access, "cache_items", return_value=items()):
            self.assertIs(find(Accessible(app), "Select", "push button", pid=42,
                               within=(dialog, "Nona folder selection", "dialog")), button)
        dialog.getState = lambda: SimpleNamespace(contains=lambda state: False)
        self.assertIsNone(find(Accessible(app), "Select", "push button", pid=42,
                               within=(dialog, "Nona folder selection", "dialog")))

    def test_reused_modal_scope_must_still_be_owned_live_and_match_its_name_and_role(self):
        app, add, items = self.bulk_tree()
        dialog = add(app, "Nona folder selection", "dialog")
        add(dialog, "Select", "push button")
        access._atspi.STATE_MODAL = 99
        scope = (dialog, "Nona folder selection", "dialog")
        for name, role, pid, service, states in [
            ("Old dialog", "dialog", 42, ":1.42", [99]),
            ("Nona folder selection", "frame", 42, ":1.42", [99]),
            ("Nona folder selection", "dialog", 41, ":1.42", [99]),
            ("Nona folder selection", "dialog", 42, ":1.41", [99]),
            ("Nona folder selection", "dialog", 42, ":1.42", [6, 99]),
        ]:
            dialog.name, dialog.role = name, role
            dialog.app = SimpleNamespace(bus_name=service)
            dialog.get_process_id = lambda: pid
            dialog.getState = lambda: SimpleNamespace(contains=lambda state: state in states)
            self.assertIsNone(find(Accessible(app), "Select", "push button", pid=42, within=scope))
        dialog.name, dialog.role = "Nona folder selection", "dialog"
        dialog.app = app.app
        dialog.get_process_id = lambda: 42
        dialog.getState = lambda: SimpleNamespace(contains=lambda state: state == 99)
        app.children, app.childCount = (), 0
        with patch.object(access, "child_references", return_value=[]):
            self.assertIsNone(find(Accessible(app), "Select", "push button", pid=42, within=scope))

    def test_gio_bulk_calls_use_flattened_signature_and_remaining_deadline(self):
        calls = []
        connection = SimpleNamespace(is_closed=lambda: False,
                                     call_sync=lambda *args: calls.append(args) or SimpleNamespace(unpack=lambda: ([],)))
        gio = SimpleNamespace(DBusCallFlags=SimpleNamespace(NONE=0))
        glib = SimpleNamespace(VariantType=SimpleNamespace(new=lambda signature: signature))
        app, add, items = self.bulk_tree()
        with patch.object(access, "_connection", connection), patch.object(access, "Gio", gio), \
             patch.object(access, "GLib", glib), access.budget(0.3):
            access.cache_items(app)
            access.child_references(app)
        self.assertEqual(calls[0][5], "(a((so)(so)(so)iiassusau))")
        self.assertEqual(calls[1][5], "(a(so))")
        for call in calls:
            self.assertGreater(call[7], 0)
            self.assertLessEqual(call[7], 300)

    def gio_setup(self, connection):
        cancelled = threading.Event()
        cancellable = SimpleNamespace(cancel=cancelled.set)
        calls = []
        def address(*args):
            calls.append(("GetAddress", args))
            return SimpleNamespace(unpack=lambda: ("unix:path=/test",))
        session = SimpleNamespace(call_sync=address)
        def session_bus(*args):
            calls.append(("session", args))
            return session
        def accessibility_bus(*args):
            calls.append(("connect", args))
            return connection
        gio = SimpleNamespace(bus_get_sync=session_bus, BusType=SimpleNamespace(SESSION=1),
                              Cancellable=SimpleNamespace(new=lambda: cancellable),
                              DBusCallFlags=SimpleNamespace(NONE=0),
                              DBusConnectionFlags=SimpleNamespace(AUTHENTICATION_CLIENT=1, MESSAGE_BUS_CONNECTION=2),
                              DBusConnection=SimpleNamespace(new_for_address_sync=accessibility_bus))
        glib = SimpleNamespace(VariantType=SimpleNamespace(new=lambda signature: signature))
        return gio, glib, session, calls, cancelled

    def test_first_gio_connection_and_reconnection_bound_uncancellable_setup(self):
        app, add, items = self.bulk_tree()
        for reconnect in [False, True]:
            for stage in ["session", "address", "connect"]:
                with self.subTest(reconnect=reconnect, stage=stage):
                    closed, entered, release = [], threading.Event(), threading.Event()
                    connection = SimpleNamespace(close=lambda *args: closed.append(connection))
                    gio, glib, session, calls, cancelled = self.gio_setup(connection)
                    owner, method = {"session": (gio, "bus_get_sync"), "address": (session, "call_sync"),
                                     "connect": (gio.DBusConnection, "new_for_address_sync")}[stage]
                    original = getattr(owner, method)
                    def stalled(*args):
                        entered.set()
                        release.wait(1)  # Hello can ignore cancellation; bound test cleanup too.
                        return original(*args)
                    previous = SimpleNamespace(is_closed=lambda: True) if reconnect else None
                    with patch.object(access, "Gio", gio), patch.object(access, "GLib", glib), \
                         patch.object(access, "_connection", previous), patch.object(access, "_connection_setup", None):
                        with patch.object(owner, method, side_effect=stalled):
                            try:
                                started = time.monotonic()
                                with access.budget(0.05), self.assertRaises((RuntimeError, access._Deadline)) as failure:
                                    access.cache_items(app)
                                self.assertLess(time.monotonic() - started, 0.5)
                                self.assertIn("GIO connection setup", str(failure.exception))
                                self.assertTrue(entered.is_set())
                                self.assertTrue(cancelled.is_set())
                                self.assertIsNone(access._connection)
                                worker = access._connection_setup
                                with access.budget(0.05), self.assertRaisesRegex(RuntimeError, "still pending"):
                                    access.cache_items(app)
                                self.assertIs(access._connection_setup, worker, "retries must not multiply stuck constructors")
                            finally:
                                release.set()
                                if access._connection_setup is not None:
                                    access._connection_setup.join(0.5)
                        self.assertFalse(access._connection_setup.is_alive())
                        self.assertEqual(closed, [connection] if stage == "connect" else [])
                        self.assertIsNone(access._connection, "a late constructor must never publish its result")
                        # After the old constructor finishes, a fresh setup can recover.
                        fresh = SimpleNamespace(is_closed=lambda: False,
                                                call_sync=lambda *args: SimpleNamespace(unpack=lambda: ([],)))
                        gio.DBusConnection.new_for_address_sync = lambda *args: fresh
                        with access.budget(0.2):
                            self.assertEqual(access.cache_items(app), [])
                        self.assertIs(access._connection, fresh)

    def test_successful_first_gio_connection_and_reconnection_reuse_bounded_calls(self):
        app, add, items = self.bulk_tree()
        for reconnect in [False, True]:
            with self.subTest(reconnect=reconnect):
                remote = []
                connection = SimpleNamespace(is_closed=lambda: False,
                                             call_sync=lambda *args: remote.append(args) or SimpleNamespace(unpack=lambda: ([],)))
                gio, glib, session, calls, cancelled = self.gio_setup(connection)
                previous = SimpleNamespace(is_closed=lambda: True) if reconnect else None
                with patch.object(access, "Gio", gio), patch.object(access, "GLib", glib), \
                     patch.object(access, "_connection", previous), patch.object(access, "_connection_setup", None):
                    try:
                        with access.budget(0.2):
                            self.assertEqual(access.cache_items(app), [])
                            self.assertEqual(access.child_references(app), [])
                        self.assertIs(access._connection, connection)
                    finally:
                        if access._connection_setup is not None: access._connection_setup.join(0.5)
                self.assertEqual([operation for operation, args in calls], ["session", "GetAddress", "connect"])
                self.assertIs(calls[0][1][-1], calls[2][1][-1])
                self.assertIsNotNone(calls[0][1][-1], "constructors must receive a cancellable")
                self.assertFalse(cancelled.is_set())
                for args in [calls[1][1], *remote]:
                    self.assertGreater(args[-2], 0)
                    self.assertLessEqual(args[-2], 200)

    def test_connection_setup_error_keeps_the_live_fallback_receipt(self):
        app, add, items = self.bulk_tree()
        entry = add(app, "Service name", "text")
        gio, glib, session, calls, cancelled = self.gio_setup(None)
        snapshots = []
        with patch.object(access, "Gio", gio), patch.object(access, "GLib", glib), \
             patch.object(access, "_connection", None), patch.object(access, "_connection_setup", None), \
             patch.object(gio, "bus_get_sync", side_effect=RuntimeError("session bus unavailable")), \
             patch.object(access, "child_references", side_effect=RuntimeError("UnknownMethod")):
            try:
                with access.budget(0.2):
                    self.assertIs(find(Accessible(app), "Service name", "text", pid=42,
                                       trace=SimpleNamespace(tree=snapshots.append)), entry)
            finally:
                if access._connection_setup is not None: access._connection_setup.join(0.5)
        receipt = snapshots[-1]["bulk"][0]
        self.assertEqual(receipt["status"], "live-fallback")
        self.assertIn("session bus unavailable", receipt["error"])
        self.assertEqual(receipt["fallback"], "live-tree")
        self.assertIn("UnknownMethod", receipt["children_error"])

    def test_bulk_indexes_and_metadata_cannot_redirect_to_stale_or_foreign_objects(self):
        app, add, items = self.bulk_tree()
        button = add(app, "Select", "push button")
        snapshot = items()
        # A same-name replacement at the recorded index is not the snapshot's
        # object. Reacquisition must compare the unique bus name AND path.
        foreign = Accessible(name="Select", role="push button")
        foreign.path, foreign.app = button.path, SimpleNamespace(bus_name=":1.41")
        app.children = (foreign,)
        errors = []
        with patch.object(access, "cache_items", return_value=snapshot), \
             patch.object(access, "child_references", return_value=[access.reference(button)]):
            self.assertIsNone(find(Accessible(app), "Select", "push button", pid=42, errors=errors))
        self.assertIn("reference mismatch", str(errors))
        app.children = (button,)
        for mutation in [lambda: setattr(button, "name", "Old caption"),
                         lambda: setattr(button, "role", "label"),
                         lambda: setattr(button, "getState", lambda: SimpleNamespace(contains=lambda s: s == 6))]:
            button.name, button.role = "Select", "push button"
            mutation()
            with patch.object(access, "cache_items", return_value=snapshot):
                self.assertIsNone(find(Accessible(app), "Select", "push button", pid=42))

    def test_cached_metadata_keeps_live_children_and_returns_the_exact_native_control(self):
        # GTK's GetItems can know names/roles but report no root children.
        # With all caching disabled each metadata read instead waits for GTK.
        now = 0
        mask = 0
        timeout = 800
        calls = []
        def rpc(operation):
            nonlocal now
            calls.append(operation)
            now += min(0.8, timeout / 1000)
        class Native(Accessible):
            def __init__(self, *children, **kwargs):
                super().__init__(*children, **kwargs)
                self.cached = True
            @property
            def name(self):
                if not (mask & 8 and self.cached): rpc("name")
                return self._name
            @name.setter
            def name(self, value): self._name = value
            @property
            def childCount(self):
                # CHILDREN is deliberately excluded, at every depth.
                return 0 if mask & 2 else len(self.children)
            @childCount.setter
            def childCount(self, value): pass
            def getRoleName(self):
                if not (mask & 16 and self.cached): rpc("numeric role")
                return self.role
            def clear_cache_single(self): self.cached = False
            def getState(self):
                rpc("live state")
                return super().getState()
            def setCacheMask(self, value):
                nonlocal mask
                mask = value
        entry = Native(name="Service name", role="text")
        entry.queryAction = lambda: SimpleNamespace(doAction=lambda index: calls.append((entry, index)) or True)
        app = Native(Native(*(Native(name="panel " + str(i)) for i in range(6)), entry), role="application")
        app.get_process_id = lambda: 42
        root = Native(app)
        def set_timeout(value, startup):
            nonlocal timeout
            self.assertEqual(value, startup)
            timeout = value
        def sleep(seconds):
            nonlocal now
            now += seconds
        api = SimpleNamespace(Registry=SimpleNamespace(getDesktop=lambda index: root),
                              cache=SimpleNamespace(NONE=0, NAME=8, ROLE=16), STATE_DEFUNCT=6,
                              setTimeout=set_timeout)
        with patch.object(access.time, "monotonic", side_effect=lambda: now), \
             patch.object(access.time, "sleep", side_effect=sleep):
            node = access.wait(lambda: find(desktop(api), "Service name", "text", pid=42),
                               description="entry under forced GC")
        self.assertIs(node, entry)
        self.assertLess(now, 8)
        self.assertEqual(calls, ["name", "numeric role", "live state"])
        self.assertTrue(node.queryAction().doAction(0))
        self.assertEqual(calls[-1], (entry, 0))

    def test_discovery_retries_negative_and_partial_native_trees(self):
        entry = Accessible(name="Service name", role="text")
        counts = iter([-1, 1, 2])
        pids = iter([41, 42, 42, 42])
        class Starting(Accessible):
            @property
            def childCount(self): return next(counts)
            @childCount.setter
            def childCount(self, value): pass
        app = Starting(LookupError("child not exported yet"), entry, role="application")
        app.setCacheMask = lambda mask: None
        app.get_process_id = lambda: next(pids)
        snapshots, errors = [], []
        with patch.object(access.time, "sleep"):
            node = access.wait(lambda: find(Accessible(app), "Service name", "text", pid=42,
                                           errors=errors, trace=SimpleNamespace(tree=snapshots.append)),
                               description="entry after root startup", errors=errors)
        self.assertIs(node, entry)
        self.assertEqual([s["applications"][0].get("child_count") for s in snapshots], [None, -1, 1, 2])
        self.assertIn("child not exported yet", str(errors))

    def test_one_stalled_traversal_uses_the_remaining_observation_budget(self):
        now, timeout = 0, 800
        starts, snapshots, errors = [], [], []
        class Stalled(Accessible):
            @property
            def name(self):
                nonlocal now
                starts.append((now, timeout))
                now += timeout / 1000
                raise RuntimeError("native Name timed out")
            @name.setter
            def name(self, value): pass
        def set_timeout(value, startup):
            nonlocal timeout
            self.assertEqual(value, startup)
            timeout = value
        def sleep(seconds):
            nonlocal now
            now += seconds
        root = Accessible(Accessible(name="first panel"), *(Stalled() for _ in range(20)))
        with patch.object(access.time, "monotonic", side_effect=lambda: now), \
             patch.object(access.time, "sleep", side_effect=sleep), \
             patch.object(access._atspi, "setTimeout", side_effect=set_timeout), \
             self.assertRaisesRegex(TimeoutError, "entry under stalled GTK"):
            access.wait(lambda: find(root, "Service name", "text", errors=errors,
                                     trace=SimpleNamespace(tree=snapshots.append)),
                        description="entry under stalled GTK", seconds=1.1, errors=errors)
        self.assertLessEqual(now, 1.1)
        self.assertEqual(len(starts), 2)
        self.assertLessEqual(starts[-1][1], 300)
        self.assertEqual(snapshots[-1]["status"], "deadline-exhausted")
        self.assertEqual(snapshots[-1]["nodes"][2]["error"], "native Name timed out")
        self.assertLessEqual(snapshots[-1]["elapsed_ms"], 1100)
        self.assertIn("native Name timed out", str(errors))

    def test_stale_or_disposed_matching_interfaces_cannot_satisfy_discovery(self):
        class Renamed(Accessible):
            def clear_cache_single(self): self.name = "old caption"
        stale = Renamed(name="Service name", role="text")
        disposed = Accessible(name="Service name", role="text")
        disposed.getState = lambda: SimpleNamespace(contains=lambda state: state == 6)
        entry = Accessible(name="Service name", role="text")
        app = Accessible(stale, disposed, entry, role="application")
        app.setCacheMask = lambda mask: None
        app.get_process_id = lambda: 42
        snapshots = []
        self.assertIs(find(Accessible(app), "Service name", "text", pid=42,
                           trace=SimpleNamespace(tree=snapshots.append)), entry)
        self.assertEqual(snapshots[-1]["nodes"][1]["validation"], "stale")
        self.assertEqual(snapshots[-1]["nodes"][2]["validation"], "defunct-or-unavailable")
        replacement = Accessible(name="Service name", role="text")
        app.children = (replacement,)
        app.childCount = 1
        self.assertIs(find(Accessible(app), "Service name", "text", pid=42), replacement)

    def test_late_native_reply_cannot_satisfy_an_observation(self):
        now = 0
        def check():
            nonlocal now
            now = 0.2
            return True
        with patch.object(access.time, "monotonic", side_effect=lambda: now), \
             self.assertRaisesRegex(TimeoutError, "late native reply"):
            access.wait(check, description="late native reply", seconds=0.1)

    def test_missed_name_change_refreshes_metadata_on_the_next_attempt(self):
        entry = Accessible(name="Previous page", role="text")
        app = Accessible(entry, role="application")
        app.setCacheMask = lambda mask: None
        app.get_process_id = lambda: 42
        # The live child is absent from the root's cached child array: clearing
        # the cached subtree would never reach its stale NAME property.
        entry.clear_cache_single = lambda: setattr(entry, "name", "Service name")
        now = 0
        def sleep(seconds):
            nonlocal now
            now += seconds
        with patch.object(access.time, "monotonic", side_effect=lambda: now), \
             patch.object(access.time, "sleep", side_effect=sleep):
            self.assertIs(access.wait(lambda: find(Accessible(app), "Service name", "text", pid=42),
                                      description="entry after page change", seconds=0.2), entry)

    def test_discovery_diagnostics_distinguish_missing_pid_empty_tree_and_role_filter(self):
        app = Accessible(role="application")
        app.setCacheMask = lambda mask: None
        app.get_process_id = lambda: 41
        snapshots = []
        trace = SimpleNamespace(tree=snapshots.append)
        root = Accessible(app)
        self.assertIsNone(find(root, "Service name", "text", pid=42, trace=trace))
        self.assertEqual(snapshots[-1]["status"], "owned-pid-missing")
        self.assertEqual(snapshots[-1]["applications"], [{"pid": 41}])
        app.get_process_id = lambda: 42
        self.assertIsNone(find(root, "Service name", "text", pid=42, trace=trace))
        self.assertEqual(snapshots[-1]["status"], "owned-tree-empty")
        app.children = (Accessible(name="Service name", role="label"),)
        app.childCount = 1
        self.assertIsNone(find(root, "Service name", "text", pid=42, trace=trace))
        self.assertEqual(snapshots[-1]["status"], "name-found-role-filtered")
        app.children[0].role = "text"
        self.assertIs(find(root, "Service name", "text", pid=42, trace=trace), app.children[0])
        self.assertEqual(snapshots[-1]["status"], "found")
        app.children = (LookupError("child disappeared"),)
        self.assertIsNone(find(root, "Service name", "text", pid=42, trace=trace))
        self.assertEqual(snapshots[-1]["status"], "accessibility-query-error")
        self.assertIn("child disappeared", str(snapshots[-1]["errors"]))

    def test_first_discovery_timeout_keeps_timestamped_tree_on_disk(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "discovery.jsonl"
            trace = access.Trace(path)
            # Drive the actual wait/traversal with a controlled clock. Failure
            # precedes any successful application/control snapshot or receipt.
            now = 0
            def sleep(seconds):
                nonlocal now
                now += seconds
            with patch.object(access.time, "monotonic", side_effect=lambda: now), \
                 patch.object(access.time, "sleep", side_effect=sleep), self.assertRaises(TimeoutError):
                trace.emit("launched", owned_pid=42)
                access.wait(lambda: find(Accessible(), "Service name", "text", pid=42, trace=trace),
                            description="first entry", seconds=0.1)
            records = [json.loads(line) for line in path.read_text().splitlines()]
            self.assertEqual(records[-1]["status"], "owned-pid-missing")
            self.assertEqual(records[-1]["nodes"], [])
            self.assertGreaterEqual(records[-1]["monotonic_ms"], records[0]["monotonic_ms"])
            self.assertGreater(records[-1]["unix_ms"], 0)

    def test_bus_probe_uses_daemon_pid_before_querying_only_owned_root_and_cache(self):
        records = []
        trace = SimpleNamespace(emit=lambda stage, **values: records.append({"stage": stage, **values}))
        replies = iter(["('unix:path=/test',)", "([':1.1', ':1.2'],)", "(uint32 41,)", "(uint32 42,)",
                        '<node><interface name="org.a11y.atspi.Accessible"/></node>', ""])
        commands = []
        def run(args, **kwargs):
            commands.append(args)
            return SimpleNamespace(returncode=0, stdout=next(replies), stderr="")
        with patch.object(access.subprocess, "run", side_effect=run):
            access.bus_diagnostics(trace, 42)
        self.assertEqual(records[-3]["services"], [":1.2"])
        for args in commands[-2:]:
            self.assertEqual(args[args.index("--dest") + 1], ":1.2")
        self.assertIn("/org/a11y/atspi/accessible/root", commands[-2])
        self.assertIn("/org/a11y/atspi/cache", commands[-1])

    def test_text_reads_use_observed_unicode_character_offsets_and_retain_actual_values(self):
        # GtkEntry's editable GetText clamps a negative end to zero in GTK 4.14.
        # Python len counts characters: these literals need neither UTF-8 byte
        # lengths nor UTF-16 code units (the combining mark is its own offset).
        for text, count in [("", 0), ("🐈x", 2), ("日本語 e\u0301 🐈", 8)]:
            node = Accessible(name="Service name", role="text")
            def get_text(start, end):
                self.assertEqual((start, end), (0, count))
                return text[:max(0, end)]
            node.queryText = lambda: SimpleNamespace(characterCount=count, getText=get_text)
            observations = []
            access.assert_text(node, text, observations, "committed edit")
            self.assertEqual(observations[-1]["actual"], text)
            self.assertEqual(observations[-1]["character_count"], count)
        node.queryText = lambda: SimpleNamespace(characterCount=2, getText=lambda *args: "")
        with self.assertRaisesRegex(AssertionError, "committed edit.*character_count.*actual"):
            access.assert_text(node, "🐈x", observations, "committed edit")
        self.assertEqual(observations[-1]["actual"], "")
        self.assertEqual(observations[-1]["expected"], "🐈x")

    def test_bus_probe_deadline_marks_incomplete_pid_enumeration(self):
        now = 0
        records = []
        trace = SimpleNamespace(emit=lambda stage, **values: records.append({"stage": stage, **values}))
        replies = iter(["('unix:path=/test',)", "([':1.1', ':1.2'],)"])
        def run(args, **kwargs):
            nonlocal now
            self.assertLessEqual(kwargs["timeout"], 0.8)
            now += 1
            if now == 3:
                raise access.subprocess.TimeoutExpired(args, kwargs["timeout"], output=b"partial reply", stderr=b"still waiting")
            return SimpleNamespace(returncode=0, stdout=next(replies), stderr="")
        with patch.object(access.time, "monotonic", side_effect=lambda: now), \
             patch.object(access.subprocess, "run", side_effect=run):
            access.bus_diagnostics(trace, 42)
        self.assertEqual(records[-1]["stage"], "owned-a11y-services")
        self.assertFalse(records[-1]["complete"], "an incomplete probe cannot establish absence of an owned bus connection")
        self.assertEqual(records[-1]["checked"], 0)
        self.assertEqual(records[-2]["stdout"], "partial reply")
        self.assertEqual(records[-2]["stderr"], "still waiting")

    def test_application_child_cache_is_disabled_before_traversing_the_owned_process(self):
        old = Accessible(Accessible(name="Service name", role="text"), role="application")
        entry = Accessible(name="Service name", role="text")
        current = Accessible(entry, role="application")
        current.childCount = 0  # incomplete GetItems cache before Parent is known
        current.setCacheMask = lambda mask: setattr(current, "childCount", 0 if mask & 2 else 1)
        old.setCacheMask = lambda mask: None
        old.get_process_id = lambda: 41
        current.get_process_id = lambda: 42
        self.assertIs(find(Accessible(old, current), "Service name", "text", pid=42), entry)

    def test_glib_error_during_traversal_does_not_hide_the_owned_entry(self):
        class AtspiError(Exception): pass  # GLib.Error is not a RuntimeError
        entry = Accessible(name="Service name", role="text")
        errors = []
        with patch.object(access, "ACCESS_ERRORS", (RuntimeError, LookupError, AtspiError), create=True):
            self.assertIs(find(Accessible(AtspiError("object disappeared"), entry),
                               "Service name", "text", errors=errors), entry)
        self.assertIn("object disappeared", str(errors))

    def test_focus_is_observed_on_a_fresh_accessible_before_keyboard_input(self):
        entry = Accessible(name="Service name", role="text")
        focused = False
        entry.getState = lambda: SimpleNamespace(contains=lambda state: focused and state == 12)
        root = Accessible(entry)
        self.assertIsNone(access.focused(root, "Service name", "text", 12))
        focused = True
        self.assertIs(access.focused(root, "Service name", "text", 12), entry)
        replacement = Accessible(name="Service name", role="text")
        replacement.getState = entry.getState
        self.assertIs(access.focused(Accessible(replacement), "Service name", "text", 12), replacement)

    def test_wait_reports_exact_observation_and_last_accessibility_error(self):
        with self.assertRaisesRegex(TimeoutError, "entry focus before Tab.*object disappeared"):
            access.wait(lambda: False, description="entry focus before Tab", seconds=0,
                        errors=["object disappeared"])

    def test_wait_dispatches_registration_signals_before_querying_accessibility(self):
        registered = False
        def dispatch(_blocking):
            nonlocal registered
            registered = True
        context = SimpleNamespace(pending=lambda: not registered, iteration=dispatch)
        with patch.object(access, "GLib", SimpleNamespace(MainContext=SimpleNamespace(default=lambda: context))):
            self.assertTrue(access.wait(lambda: registered, description="owned app registration"))

    def test_wait_bounds_client_dispatch_even_with_a_continuously_ready_source(self):
        turns = 0
        def dispatch(_blocking):
            nonlocal turns
            turns += 1
        context = SimpleNamespace(pending=lambda: True, iteration=dispatch)
        with patch.object(access, "GLib", SimpleNamespace(MainContext=SimpleNamespace(default=lambda: context))):
            self.assertTrue(access.wait(lambda: turns > 0, description="entry despite busy client context"))
        self.assertLess(turns, 100, "client dispatch must return to the bounded observation")

    def test_wait_retries_transient_state_query_errors_and_retains_diagnostics(self):
        checks = iter([LookupError("state proxy disappeared"), True])
        def check():
            value = next(checks)
            if isinstance(value, Exception): raise value
            return value
        errors = []
        with patch.object(access.time, "sleep"):
            self.assertTrue(access.wait(check, description="entry focus before Tab", errors=errors))
        self.assertIn("state proxy disappeared", str(errors))

    def test_live_desktop_lookup_finds_controls_beyond_a_partial_cached_tree(self):
        entry = Accessible(name="Service name", role="text")
        button = Accessible(name="Run service", role="push button")
        root = Accessible(entry, button)
        root.childCount = 1
        def set_cache_mask(mask):
            if not mask & 2:
                root.childCount = 2
        root.setCacheMask = set_cache_mask
        api = SimpleNamespace(Registry=SimpleNamespace(getDesktop=lambda index: root),
                              cache=SimpleNamespace(NONE=0, NAME=8, ROLE=16), STATE_DEFUNCT=6,
                              setTimeout=lambda *args: None)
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
