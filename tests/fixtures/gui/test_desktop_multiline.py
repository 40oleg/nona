"""Display-free rejection tests for #692; these are not native acceptance."""
import copy
import unittest

from multiline_receipts import CASES, validate, utf16_length, payload


def complete():
    identity = dict(pid=101, reference=[":1.23", "/text"], focused=True,
                    validation="live", actual="a🐈\nЖ", expected="a🐈\nЖ", caret=4, selections=[[1, 4]], editable=False)
    result = dict(
        backend="wayland", scale=2, gc=True, source="a" * 40,
        image=dict(sha256="b" * 64, source="a" * 40, build="production", gcStress=True, clean=True),
        surface=dict(backend="GdkWaylandDisplay", scaleFactor=2, mapped=True, presented=True),
        owned_pid=101, peer_pid=102,
        cases={name: dict(before=copy.deepcopy(identity), after=copy.deepcopy(identity),
                          input_start=0, input_end=1) for name in CASES},
        inputs=[dict(transport="weston-seat", keys=["Return"], pid=101)],
        external=dict(pid=102, reference=[":1.24", "/text"], validation="live", caret=0, selections=[],
                      actual="https://example.invalid/Ж/🐈?q=東京%20тест", expected="https://example.invalid/Ж/🐈?q=東京%20тест", focused=True),
        clipboard="https://example.invalid/Ж/🐈?q=東京%20тест",
        submissions=[dict(pid=101, text="a🐈\nЖ")],
        captures=[dict(sha256="c" * 64, bytes=1000, colors=100, width=800, height=600)],
        cleanup=dict(application=True, peer=True, driver=True, display=True, manager=True),
    )
    def text(name, value):
        result["cases"][name]["after"].update(actual=value, expected=value, caret=0, selections=[])
    text("paste-8000", payload())
    text("navigation", payload())
    result["cases"]["navigation"]["steps"] = []
    for position in [0, 2, payload().index("\n", 2)]:
        step = copy.deepcopy(result["cases"]["navigation"]["after"])
        step["caret"] = position
        result["cases"]["navigation"]["steps"].append(step)
    text("wrap-scroll", payload())
    for name, offset, y in [("top", 0, 0), ("bottom", len(payload())-110, 0),
                            ("wrap_before", len(payload())-110, 0), ("wrap_after", len(payload())-10, 20)]:
        result["cases"]["wrap-scroll"][name] = dict(offset=offset, text=payload()[offset:offset+16], extent=[0, y, 10, 20])
    text("newline", "text\n")
    for name, suffix in [("composition-commit", "🐈"), ("composition-cancel", "x"), ("composition-submit", "A")]:
        text(name, identity["actual"] + suffix)
    text("trim-selected", "remaining")
    text("capacity", "界" * 65535)
    result["cases"]["capacity"]["boundary"] = dict(length=65535, rejected=4, unchanged=True)
    result["cases"]["capacity"]["native_output"] = copy.deepcopy(result["cases"]["capacity"]["after"])
    for name in ["copy-paste", "copy-logs", "copy-sql", "copy-diff", "copy-cells", "clipboard"]:
        external = copy.deepcopy(result["external"])
        value = result["clipboard"] if name == "clipboard" else identity["actual"]
        external.update(actual=value, expected=value)
        result["cases"][name]["external"] = external
    for name in ["append", "trim"]:
        result["cases"][name].update(visible_before=dict(text="retained", extent=[2, 3, 10, 20]),
                                    visible_after=dict(text="retained", extent=[2, 3, 10, 20]))
    result["cases"]["follow-end"]["visible_end"] = dict(text="END 🐈\n")
    return result


class MultilineReceipts(unittest.TestCase):
    def test_complete_and_each_missing_case(self):
        validate(complete())
        for name in CASES:
            with self.subTest(name=name):
                receipt = complete()
                del receipt["cases"][name]
                with self.assertRaises(AssertionError): validate(receipt)

    def test_reject_missing_or_incorrect_independent_evidence(self):
        mutations = [
            lambda r: r.pop("surface"),
            lambda r: r["surface"].update(backend="GdkX11Display"),
            lambda r: r["surface"].update(scaleFactor=1),
            lambda r: r["surface"].update(presented=False),
            lambda r: r["image"].update(source="d" * 40),
            lambda r: r["image"].update(build="diagnostic"),
            lambda r: r["image"].update(clean=False),
            lambda r: r["image"].update(gcStress=False),
            lambda r: r["inputs"].clear(),
            lambda r: r["inputs"][0].update(transport="atspi-action"),
            lambda r: r["inputs"][0].update(pid=999),
            lambda r: r["external"].update(pid=101),
            lambda r: r["external"].update(actual="wrong"),
            lambda r: r["external"].update(validation="cached"),
            lambda r: r["submissions"].append(dict(pid=101)),
            lambda r: r["captures"].clear(),
            lambda r: r["captures"][0].update(bytes=0),
            lambda r: r["cleanup"].update(peer=False),
            lambda r: r["cases"][CASES[0]]["after"].update(pid=999),
            lambda r: r["cases"][CASES[0]]["after"].update(reference=None),
            lambda r: r["cases"][CASES[0]]["after"].update(validation="cached"),
            lambda r: r["cases"][CASES[0]]["after"].update(focused=False),
            lambda r: r["cases"][CASES[0]]["after"].update(actual="wrong paste"),
            lambda r: r["cases"]["append"]["visible_after"].update(extent=[2, 4, 10, 20]),
            lambda r: r["cases"]["follow-end"].pop("visible_end"),
            lambda r: r["cases"]["capacity"]["boundary"].update(rejected=3),
            lambda r: r["cases"]["capacity"]["native_output"].update(caret=1),
            lambda r: r["cases"]["read-only"]["after"].update(editable=True),
            lambda r: r["cases"]["navigation"].pop("steps"),
            lambda r: r["cases"]["navigation"]["steps"][1].update(caret=1),
            lambda r: r["cases"]["wrap-scroll"].pop("bottom"),
            lambda r: r["cases"]["wrap-scroll"]["wrap_after"].update(extent=[0, 0, 10, 20]),
            lambda r: r["cases"]["wrap-scroll"]["bottom"].update(text="wrong visible content"),
            lambda r: r["cases"][CASES[0]].update(input_end=0),
        ]
        for mutation in mutations:
            with self.subTest(mutation=mutations.index(mutation)):
                receipt = complete()
                mutation(receipt)
                with self.assertRaises(AssertionError): validate(receipt)

    def test_payload_has_exact_utf16_boundary_and_real_lines(self):
        value = payload()
        self.assertEqual(utf16_length(value), 8000)
        self.assertIn("Привет", value)
        self.assertIn("🐈", value)
        self.assertGreater(value.count("\n"), 20)
        import json
        self.assertEqual(json.loads(value)["question"], "Привет 🐈")


if __name__ == "__main__": unittest.main()
