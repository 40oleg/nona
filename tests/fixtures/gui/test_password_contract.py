"""Display-free checks of the password probe's fail-closed evidence handling."""
import hashlib
from io import BytesIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from password_contract import Evidence, SECRET, masked, scrub
import password_entry_probe as probe


class Contract(unittest.TestCase):
    def test_password_probe_uses_larger_budget_only_for_verified_stress(self):
        with TemporaryDirectory() as directory:
            binary = Path(directory) / "password-entry"
            image = b"fixture"
            binary.write_bytes(image)
            compiler = binary.with_name("compiler.json")
            for forced in (False, True):
                compiler.write_text(json.dumps(dict(build="production", target="linux-x64",
                                                    gcStress=forced, sha256=hashlib.sha256(image).hexdigest())))
                self.assertEqual(probe.password_watchdog(binary), (420 if forced else 300, forced))
            binary.write_bytes(b"replaced")
            with self.assertRaisesRegex(RuntimeError, "verified"):
                probe.password_watchdog(binary)

    def test_slow_fixture_readiness_shares_one_deadline_across_diagnostics(self):
        app = probe.Application.__new__(probe.Application)
        app.evidence = Evidence()
        app.selector = SimpleNamespace(select=lambda _: True)
        app.process = SimpleNamespace(stdout=BytesIO(b'diagnostic\n{"type":"ready"}\n'))
        with patch.object(probe, "wait") as wait, patch.object(
            probe.time, "monotonic", side_effect=[100, 100, 106]
        ):
            self.assertEqual(app.receive(30, "password fixture readiness"), {"type": "ready"})
        self.assertEqual([call.kwargs for call in wait.call_args_list], [
            {"seconds": 30, "observation": "password fixture readiness"},
            {"seconds": 24, "observation": "password fixture readiness"},
        ])

    def test_raw_text_and_character_exports_fail_before_redaction(self):
        evidence = Evidence()
        evidence.text("range", SECRET)
        evidence.text("one-character-range", SECRET[2])
        evidence.character("character-codepoint", ord(SECRET[3]))
        for stage in ["range:masked-or-empty", "one-character-range:masked-or-empty",
                      "character-codepoint:masked-or-zero"]:
            self.assertIn(stage, evidence.failures)
        emitted = json.dumps(evidence.rows, ensure_ascii=False)
        self.assertNotIn(SECRET, emitted)
        self.assertNotIn(SECRET[2], emitted)

    def test_masked_or_empty_text_is_allowed_but_arbitrary_text_is_not(self):
        self.assertTrue(masked(""))
        self.assertTrue(masked("••●*"))
        self.assertFalse(masked(SECRET[:1]))
        evidence = Evidence()
        evidence.text("masked", "••••")
        evidence.text("empty", "")
        evidence.character("masked-character", ord("•"))
        self.assertFalse(evidence.failures)

    def test_metadata_events_and_diagnostics_detect_partial_plaintext(self):
        for raw in [{"description": SECRET}, ["insert", 0, 3, SECRET[:3]],
                    "warning: " + SECRET[1:5]]:
            evidence = Evidence()
            evidence.observe("untrusted", raw)
            self.assertTrue(evidence.failures)
            self.assertNotIn(SECRET[:3], json.dumps(evidence.rows, ensure_ascii=False))

    def test_split_metadata_and_codepoints_are_checked_before_redaction(self):
        for raw in [list(SECRET), [ord(char) for char in SECRET],
                    {str(i): char for i, char in enumerate(SECRET)}]:
            evidence = Evidence()
            evidence.observe("split-metadata", raw)
            self.assertTrue(evidence.failures)

    def test_redaction_covers_dictionary_keys_and_numeric_characters(self):
        result = json.dumps(scrub({SECRET: [SECRET[:1], ord(SECRET[0])]}), ensure_ascii=False)
        self.assertNotIn(SECRET, result)
        self.assertNotIn(str(ord(SECRET[0])), result)

    def test_positive_control_compares_raw_response(self):
        evidence = Evidence()
        evidence.control("plaintext", "control", "control")
        evidence.control("redacted-is-not-proof", "<redacted>", "control")
        self.assertEqual(len(evidence.failures), 1)

    def test_unexpected_errors_cannot_certify_a_denied_export(self):
        evidence = Evidence()
        evidence.denied("supported-refusal", "org.freedesktop.DBus.Error.NotSupported")
        evidence.denied("broken-observer", "org.freedesktop.DBus.Error.NoReply")
        evidence.denied("wrong-signature", "org.freedesktop.DBus.Error.InvalidArgs")
        self.assertEqual(len(evidence.failures), 2)

    def test_primary_cut_accepts_only_a_confirmed_unowned_selection(self):
        class ClipboardError(Exception):
            def __init__(self, code):
                super().__init__("synthetic clipboard error")
                self.code = code

            def matches(self, domain, code):
                return domain == "gio-io-error" and self.code == code

        gio = SimpleNamespace(io_error_quark=lambda: "gio-io-error",
                              IOErrorEnum=SimpleNamespace(NOT_FOUND=1, NOT_SUPPORTED=2))
        cases = [
            ("unowned X11 PRIMARY", 1, [], [], True, True, True),
            ("no supported formats", 2, [], [], True, True, True),
            ("selection still owned", 1, [], [], False, True, False),
            ("advertised GType", 1, ["string"], [], True, True, False),
            ("advertised MIME", 2, [], ["text/plain"], True, True, False),
            ("unexpected transfer failure", 3, [], [], True, True, False),
            ("required clipboard read", 1, [], [], True, False, False),
        ]
        for name, code, gtypes, mime_types, unowned, allow_empty, accepted in cases:
            with self.subTest(name=name):
                evidence = Evidence()
                formats = SimpleNamespace(get_gtypes=lambda: gtypes, get_mime_types=lambda: mime_types)

                def finish(_):
                    raise ClipboardError(code)

                clipboard = SimpleNamespace(read_text_async=lambda _, callback: callback(clipboard, None),
                                            read_text_finish=finish, get_formats=lambda: formats)
                with patch.object(probe, "GLib", SimpleNamespace(Error=ClipboardError), create=True), \
                     patch.object(probe, "Gio", gio, create=True), \
                     patch.object(probe, "wait", lambda check: check()), \
                     patch.object(probe, "primary_unowned", return_value=unowned, create=True):
                    if accepted:
                        self.assertEqual(probe.read_clipboard(clipboard, evidence, "cut:primary",
                                                              allow_unowned_primary=allow_empty), "")
                        self.assertTrue(any(row["stage"] == "cut:primary:unowned" for row in evidence.rows))
                    else:
                        with self.assertRaisesRegex(RuntimeError, "clipboard read failed"):
                            probe.read_clipboard(clipboard, evidence, "cut:primary",
                                                 allow_unowned_primary=allow_empty)

    def observer(self):
        observer = probe.Observer.__new__(probe.Observer)
        observer.evidence = Evidence()
        observer.owner = ":1.2"
        observer.secret_refs = {"/secret"}
        observer.events = []
        return observer

    def test_actual_event_handler_checks_single_character_payloads(self):
        observer = self.observer()
        observer.event("insert", 0, 1, SECRET[2], {}, path="/secret",
                       sender=observer.owner, member="TextChanged")
        self.assertIn("secret-event-payload:masked-or-empty", observer.evidence.failures)
        self.assertNotIn(SECRET[2], json.dumps(observer.evidence.rows, ensure_ascii=False))

    def test_character_leak_is_detected_even_when_ranges_are_masked(self):
        observer = self.observer()
        ref = (observer.owner, "/secret")
        queried = []
        def call(ref, interface, method, *args, **handlers):
            queried.append((method, args))
            if handlers:
                handlers["reply_handler"]("••", 0, 2)
                return None
            if method == "GetAll": return dict(CharacterCount=2)
            if method == "GetCharacterAtOffset": return ord(SECRET[args[0]])
            if method == "GetNSelections": return 1
            if method == "GetSelection": return (0, 2)
            if method == "GetText": return "••"
            return ("••", 0, 2)
        observer.call = call
        with patch.object(probe, "dbus", SimpleNamespace(DBusException=RuntimeError, UInt32=int), create=True), \
             patch.object(probe, "wait", lambda predicate, **_: predicate()):
            observer.text({ref: dict(name="secret", protected=True,
                                    interfaces=[probe.PREFIX + "Text"])}, "")
        self.assertIn("/secret:GetCharacterAtOffset:masked-or-zero", observer.evidence.failures)
        self.assertEqual([args for method, args in queried if method == "GetCharacterAtOffset"], [(0,), (1,)])
        self.assertIn(("GetSelection", (0,)), queried)
        self.assertIn(("GetText", (0, -1)), queried)

    def test_boundary_batch_checks_all_raw_results_even_when_replies_arrive_out_of_order(self):
        observer = self.observer()
        pending = []

        class NoReply(Exception):
            def get_dbus_name(self):
                return "org.freedesktop.DBus.Error.NoReply"

        def call(_, interface, method, *args, **handlers):
            if method == "GetAll":
                return {"CharacterCount": 1}
            if method == "GetText":
                return "•"
            if method == "GetCharacterAtOffset":
                return ord("•")
            if method == "GetNSelections":
                return 0
            self.assertEqual(interface, probe.PREFIX + "Text")
            self.assertEqual(args[0], 0)
            pending.append((method, args[1], handlers))

        def wait(predicate, **_):
            self.assertEqual(len(pending), 26)
            for method, boundary, handlers in reversed(pending):
                if method == "GetTextAfterOffset" and boundary == 6:
                    handlers["error_handler"](NoReply())
                else:
                    text = SECRET[0] if method == "GetStringAtOffset" and boundary == 0 else "•"
                    handlers["reply_handler"](text, 0, 1)
            self.assertTrue(predicate())

        observer.call = call
        ref = (observer.owner, "/secret")
        interfaces = [probe.PREFIX + "Text"]
        with patch.object(probe, "dbus", SimpleNamespace(DBusException=NoReply, UInt32=int), create=True), \
             patch.object(probe, "wait", wait):
            observer.text({ref: dict(name="secret", protected=True, interfaces=interfaces)}, "")
        self.assertIn("/secret:GetStringAtOffset:masked-or-empty", observer.evidence.failures)
        self.assertIn("/secret:GetTextAfterOffset:explicit-refusal", observer.evidence.failures)

    def test_preedit_reads_committed_boundary_for_empty_secret_and_observes_regular_preview(self):
        observer = self.observer()
        ref = (observer.owner, "/entry")
        boundary_offsets = []
        expected = ""
        visible_preview = True

        def call(_, interface, method, *args, **handlers):
            if method == "GetAll":
                return {"CharacterCount": len(expected)}
            if method == "GetText":
                return expected
            if method == "GetCharacterAtOffset":
                return ord(expected[args[0]])
            if method == "GetNSelections":
                return 0
            offset, boundary = args
            boundary_offsets.append(offset)
            if method == "GetStringAtOffset" and boundary == 3:
                preview = expected + ("u416" if visible_preview else "")
                handlers["reply_handler"](preview, 0, len(preview))
            else:
                handlers["reply_handler"]("", 0, 0)

        observer.call = call
        interfaces = [probe.PREFIX + "Text"]
        with patch.object(probe, "dbus", SimpleNamespace(DBusException=RuntimeError, UInt32=int), create=True), \
             patch.object(probe, "wait", lambda check, **_: check()):
            observer.text({ref: dict(name="secret", protected=True, interfaces=interfaces)}, "", composing="secret")
            self.assertEqual(boundary_offsets, [0] * 26)
            self.assertIn("/entry:GetStringAtOffset:masked-or-empty", observer.evidence.failures)

            expected = "control"
            tree = {ref: dict(name="regular", protected=False, interfaces=interfaces)}
            observer.evidence = Evidence()
            observer.text(tree, expected, composing="regular")
            self.assertFalse(observer.evidence.failures)
            self.assertEqual(boundary_offsets[-26:], [len(expected)] * 26)

            visible_preview = False
            observer.text(tree, expected, composing="regular")
            self.assertIn("regular-visible-preedit:positive-control", observer.evidence.failures)

    def test_all_boundary_refusals_do_not_certify_an_observation(self):
        observer = self.observer()

        class Unsupported(Exception):
            def get_dbus_name(self):
                return "org.freedesktop.DBus.Error.NotSupported"

        def call(*_args, **handlers):
            handlers["error_handler"](Unsupported())

        observer.call = call
        with patch.object(probe, "dbus", SimpleNamespace(DBusException=Unsupported, UInt32=int), create=True), \
             patch.object(probe, "wait", lambda check, **_: check()):
            observer.boundaries((observer.owner, "/entry"), 0, True)
        self.assertEqual(observer.evidence.failures, ["/entry:boundary-observed"])

    def test_focused_primary_read_rejects_stale_marker_and_changing_x11_owner(self):
        for owners, local, raw, failed in [
                ([20, 20, 20], [True, False, False], "••", None),
                ([20, 20, 20], [True, False, False], "peer-marker", "marker-from-peer-owner"),
                ([20, 10], [False, True], "••", "stable-x11-owner"),
        ]:
            with self.subTest(failed=failed):
                evidence = Evidence()
                clipboard = SimpleNamespace(is_local=lambda: next(locality))
                locality = iter(local)
                with patch.object(probe, "primary_owner", side_effect=owners), \
                     patch.object(probe, "read_clipboard", return_value=raw), \
                     patch.object(probe, "wait", lambda poll, **_: poll() or poll()):
                    probe.read_stable_primary(clipboard, evidence, "focused-primary", 10)
                self.assertEqual(evidence.failures, [] if failed is None else ["focused-primary:" + failed])

    def test_empty_primary_paste_needs_stable_owner_and_same_sink_positive_control(self):
        for owners, positive_value, good in [
                ([0, 0], "peer-marker", True),
                ([123, 123], "peer-marker", True),
                ([0, 123], "peer-marker", False),
                ([0, 0], "", False),
        ]:
            with self.subTest(owners=owners, good=good):
                evidence = Evidence()
                state = {"value": "", "counters": {"changed": 0}}
                app = SimpleNamespace(ask=lambda **_: state.copy())
                clipboard_values = iter(["", "", "peer-marker"])
                click_count = 0

                def click(*args):
                    nonlocal click_count
                    self.assertEqual(args[2:], ("sink", 2))
                    click_count += 1
                    if click_count > 1:
                        state["value"] = positive_value

                def wait(predicate, **_):
                    result = predicate()
                    if not result:
                        raise TimeoutError("test wait")
                    return result

                with patch.object(probe, "primary_owner", side_effect=owners, create=True), \
                     patch.object(probe, "read_clipboard", side_effect=lambda *_, **__: next(clipboard_values)), \
                     patch.object(probe, "click_entry", click), patch.object(probe, "focus"), \
                     patch.object(probe, "set_clipboard"), patch.object(probe, "wait", wait):
                    if not positive_value:
                        with self.assertRaises(TimeoutError):
                            probe.middle_paste(app, 99, object(), evidence, "", protected=True)
                    else:
                        probe.middle_paste(app, 99, object(), evidence, "", protected=True)
                        self.assertEqual(not evidence.failures, good)
                        self.assertEqual(click_count, 2)

    def test_native_query_timeout_fails_instead_of_becoming_a_refusal(self):
        class BusError(Exception):
            def get_dbus_name(self): return "org.freedesktop.DBus.Error.NoReply"
        observer = self.observer()
        def timeout(*args): raise BusError(SECRET)
        observer.call = timeout
        with patch.object(probe, "dbus", SimpleNamespace(DBusException=BusError), create=True):
            observer.query((observer.owner, "/secret"), "Text", "GetText", 0, 1, text=True)
        self.assertTrue(observer.evidence.failures)
        self.assertNotIn(SECRET, json.dumps(observer.evidence.rows))

    def test_tree_queues_all_node_reads_before_waiting_and_checks_child_count(self):
        observer = self.observer()
        ref = (observer.owner, "/root")
        responses = {"GetAll": dict(Name="secret", ChildCount=1), "GetInterfaces": [],
                     "GetRole": 0, "GetAttributes": {}, "GetRelationSet": [], "GetChildren": []}
        queued = []

        def call_async(bus_name, object_path, interface, method, signature, args,
                       reply_handler, error_handler, *, timeout):
            self.assertEqual((bus_name, object_path), ref)
            self.assertEqual(timeout, 1)
            accessible = probe.PREFIX + "Accessible"
            expected = (probe.PROPERTIES, "s", (accessible,)) if method == "GetAll" else (accessible, "", ())
            self.assertEqual((interface, signature, args), expected)
            queued.append(method)

            def block():
                self.assertEqual(queued, list(responses))
                reply_handler(responses[method])

            return SimpleNamespace(block=block)

        observer.bus = SimpleNamespace(call_async=call_async)
        observer.tree(ref)
        self.assertIn("complete-child-count", observer.evidence.failures)

    def test_regular_cut_waits_for_committed_managed_state(self):
        rows = iter([{"value": "ordinary"}, {"value": "ordinary"}, {"value": ""}])
        app = SimpleNamespace(ask=lambda *, name: next(rows))

        def wait(predicate, *, observation):
            self.assertEqual(observation, "regular-keyboard:cut:value")
            self.assertIsNone(predicate())
            self.assertIsNone(predicate())
            return predicate()

        with patch.object(probe, "wait", wait):
            self.assertEqual(probe.wait_for_regular_cut(app, "regular-keyboard:cut:value"), {"value": ""})

    def test_native_menu_uses_sensitive_state_and_checks_activation(self):
        observer = self.observer()
        calls = []
        def call(ref, interface, method, *args):
            calls.append(method)
            return {"GetInterfaces": [probe.PREFIX + "Action"], "GetState": [1 << 24, 0],
                    "GetName": "click", "DoAction": True}[method]
        observer.call = call
        with patch.object(probe, "Atspi", SimpleNamespace(StateType=SimpleNamespace(SENSITIVE=24)), create=True):
            self.assertTrue(probe.activate_menu(observer, (observer.owner, "/menu")))
        self.assertIn("DoAction", calls)
        self.assertFalse(observer.evidence.failures)

    def test_sensitive_menu_that_does_not_activate_cannot_pass(self):
        observer = self.observer()
        def call(ref, interface, method, *args):
            return {"GetInterfaces": [probe.PREFIX + "Action"], "GetState": [1 << 24, 0],
                    "GetName": "click", "DoAction": False}[method]
        observer.call = call
        with patch.object(probe, "Atspi", SimpleNamespace(StateType=SimpleNamespace(SENSITIVE=24)), create=True):
            self.assertFalse(probe.activate_menu(observer, (observer.owner, "/menu")))
        self.assertIn("sensitive-native-menu-action-activated", observer.evidence.failures)



    def test_mapped_menu_is_observed_even_when_not_in_accessible_children(self):
        observer = self.observer()
        observer.tree = lambda root: {}
        app = SimpleNamespace(ask=lambda operation, name: {
            "menu": [{"label": "Copy", "sensitive": False},
                     {"label": SECRET, "sensitive": True}]
        })
        with patch.object(probe, "click_entry") as click, patch.object(
                probe, "wait", lambda predicate, **kwargs: predicate()), patch.object(
                probe, "Atspi", SimpleNamespace(), create=True):
            native, accessible = probe.context_menu(app, observer, "/root", 123, "secret")
        click.assert_called_once_with(app, 123, "secret", 3)
        self.assertEqual(native[0], {"label": "Copy", "sensitive": False})
        self.assertFalse(accessible)
        self.assertIn("secret:native-context-menu", observer.evidence.failures)
        self.assertNotIn(SECRET, json.dumps(observer.evidence.rows))

    def test_native_menu_activation_reads_the_boolean_reply(self):
        observer = self.observer()
        app = SimpleNamespace(ask=lambda *args, **kwargs: {"activated": False})
        item = {"label": "Copy", "sensitive": False}
        self.assertIs(probe.activate_context_item(app, observer, "secret", item, []), False)
        self.assertFalse(observer.evidence.failures)

if __name__ == "__main__":
    unittest.main()
