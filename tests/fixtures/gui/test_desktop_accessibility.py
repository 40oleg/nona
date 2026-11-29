"""Driver regressions run without GTK or a display."""
from types import SimpleNamespace
import unittest
import tempfile
import json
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
