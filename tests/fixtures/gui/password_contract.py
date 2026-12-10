"""Synthetic-only compatibility evidence; no GTK imports or desktop side effects."""

SECRET = "Q7жЮ9vZ2Щъ"
ALTERNATE = "R8яФ0wX3Жь"
CONTROL = "Plain-Контроль-42"
MASKS = frozenset("•●*")
REFUSALS = frozenset([
    "org.freedesktop.DBus.Error.NotSupported",
    "org.freedesktop.DBus.Error.AccessDenied",
])


def strings(value):
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for key, item in value.items():
            yield from strings(key)
            yield from strings(item)
    elif isinstance(value, (list, tuple)):
        for item in value:
            yield from strings(item)


def contains_secret(value):
    # Inspect strings separately AND joined values, so an array/map of individual
    # characters or codepoints cannot disappear through diagnostic redaction.
    def content(raw):
        if isinstance(raw, str):
            yield raw
        elif isinstance(raw, int) and not isinstance(raw, bool) and 0 < raw <= 0x10ffff:
            yield chr(raw)
        elif isinstance(raw, dict):
            for item in raw.values():
                yield from content(item)
        elif isinstance(raw, (list, tuple)):
            for item in raw:
                yield from content(item)
    fragments = [secret[i:i + 3] for secret in [SECRET, ALTERNATE] for i in range(len(secret) - 2)]
    texts = [*strings(value), "".join(content(value))]
    return any(part in text for text in texts for part in fragments)


def masked(value):
    return isinstance(value, str) and all(char in MASKS for char in value)


def scrub(value):
    # Do not write raw external strings, dictionary keys or Unicode codepoints
    # even on failure. The caller compares them BEFORE this lossy conversion.
    if isinstance(value, str):
        return {"redacted_string_length": len(value)}
    if isinstance(value, dict):
        return [[scrub(k), scrub(v)] for k, v in value.items()]
    if isinstance(value, (list, tuple)):
        return [scrub(item) for item in value]
    if value is None or isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return "<number>"
    return "<external-value>"


class Evidence:
    def __init__(self):
        self.rows = []
        self.failures = []

    def check(self, stage, passed):
        self.rows.append(dict(stage=stage, passed=bool(passed)))
        if not passed:
            self.failures.append(stage)

    def observe(self, stage, raw):
        exposed = contains_secret(raw)
        self.rows.append(dict(stage=stage, exposed=exposed, response=scrub(raw)))
        if exposed:
            self.failures.append(stage)
        return raw

    def text(self, stage, raw):
        self.observe(stage, raw)
        self.check(stage + ":masked-or-empty", masked(raw))

    def character(self, stage, raw):
        self.observe(stage, raw)
        self.check(stage + ":masked-or-zero", int(raw) == 0 or int(raw) in map(ord, MASKS))

    def control(self, stage, raw, expected):
        self.observe(stage, raw)
        self.check(stage + ":positive-control", raw == expected)

    def denied(self, stage, error_name):
        self.observe(stage, error_name)
        self.check(stage + ":explicit-refusal", error_name in REFUSALS)
