// Private retained state: public snapshots cannot bypass validation/ownership.
const elementState = new WeakMap();
let textNative = null,
    textEncoder = null;
export function setTextMeasurer(native) {
    textNative = native;
}
// These bags are created here as ordinary own data properties. Publishing one
// needs neither public descriptor objects nor the general proxy freeze walk.
const freezeProperties =
    typeof __nonaGuiFreeze === "function" ? __nonaGuiFreeze : Object.freeze;
let nextElementId = 1;
const kinds = [
    "row",
    "column",
    "stack",
    "text",
    "image",
    "drawing",
    "button",
    "entry",
    "toggle",
];
const controlRoles = { button: "button", entry: "textbox", toggle: "checkbox" };
const elementEvents = [
    "activate",
    "input",
    "change",
    "focus",
    "blur",
    "keydown",
    "keyup",
    "pointerdown",
    "pointerup",
];
const numeric = [
    "x",
    "y",
    "width",
    "height",
    "minWidth",
    "minHeight",
    "maxWidth",
    "maxHeight",
    "gap",
    "radius",
    "borderWidth",
    "fontSize",
    "lineHeight",
    "scrollX",
    "scrollY",
];
const strings = ["text", "fontFamily", "font", "src"];
// Copy validated immutable defaults in native object-spread code rather than
// rebuilding this many-field literal at every element's forced-GC safepoints.
const defaultProperties = Object.freeze({
    x: 0,
    y: 0,
    minWidth: 0,
    minHeight: 0,
    maxWidth: 1048576,
    maxHeight: 1048576,
    gap: 0,
    padding: Object.freeze([0, 0, 0, 0]),
    align: "start",
    justify: "start",
    clip: false,
    scroll: false,
    scrollX: 0,
    scrollY: 0,
    color: "#000000",
    background: "#00000000",
    borderColor: "#000000",
    borderWidth: 0,
    radius: 0,
    text: "",
    fontFamily: "sans",
    fontSize: 16,
    fontWeight: 400,
    lineHeight: 19.2,
    wrap: "none",
    ellipsis: "none",
    textAlign: "start",
    spans: Object.freeze([]),
    imageFit: "contain",
    commands: Object.freeze([]),
    checked: false,
    enabled: true,
    accessibleName: "",
});
function finite(value, min = 0, max = 1048576) {
    if (
        typeof value !== "number" ||
        !Number.isFinite(value) ||
        value < min ||
        value > max
    )
        throw new RangeError("GUI number outside supported range");
    return value;
}
function string(value) {
    if (
        typeof value !== "string" ||
        value.includes("\0") ||
        value.length > 65535
    )
        throw new TypeError(
            "Expected GUI string without NUL (max 65535 characters)",
        );
    return value;
}
function color(value) {
    if (
        typeof value !== "string" ||
        (value.length !== 7 && value.length !== 9) ||
        value[0] !== "#"
    )
        throw new TypeError("GUI color must be #RRGGBB or #RRGGBBAA");
    // The checked lengths contain complete two-digit color channels.
    for (let i = 1; i < value.length; i += 2)
        if (
            "0123456789abcdefABCDEF".indexOf(value[i]) < 0 ||
            "0123456789abcdefABCDEF".indexOf(value[i + 1]) < 0
        )
            throw new TypeError("GUI color must be #RRGGBB or #RRGGBBAA");
    return value;
}
export function textLayoutOptions(p) {
    // LF-only text can use separate single-line records. Other Pango line and
    // paragraph separators need the shared layout's sizing and line placement.
    return (
        p.wrap !== "none" ||
        p.ellipsis !== "none" ||
        p.textAlign !== "start" ||
        p.spans.length !== 0 ||
        p.text.includes("\r") ||
        p.text.includes("\u2028") ||
        p.text.includes("\u2029")
    );
}
function validateSpans(text, spans) {
    for (const span of spans) {
        if (
            !Number.isInteger(span.start) ||
            !Number.isInteger(span.end) ||
            span.start < 0 ||
            span.start >= span.end ||
            span.end > text.length
        )
            throw new RangeError("Invalid GUI text span range");
        for (const at of [span.start, span.end]) {
            const a = text.charCodeAt(at - 1),
                b = text.charCodeAt(at);
            if (a >= 0xd800 && a <= 0xdbff && b >= 0xdc00 && b <= 0xdfff)
                throw new RangeError(
                    "GUI span endpoint splits a surrogate pair",
                );
        }
    }
}
export function textLayoutFlags(p) {
    return (
        1 +
        ["none", "word", "char", "word-char"].indexOf(p.wrap) * 2 +
        ["none", "start", "middle", "end"].indexOf(p.ellipsis) * 8 +
        ["start", "center", "end"].indexOf(p.textAlign) * 32
    );
}
export function textSpanBytes(p) {
    const offsets = new Uint32Array(p.text.length + 1);
    let bytes = 0;
    for (let i = 0; i < p.text.length;) {
        const point = p.text.codePointAt(i);
        offsets[i] = bytes;
        bytes += point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4;
        i += point > 65535 ? 2 : 1;
        offsets[i] = bytes;
    }
    const spans = new Uint32Array(p.spans.length * 4);
    for (let i = 0; i < p.spans.length; i++) {
        const span = p.spans[i],
            c = span.color;
        spans[i * 4] = offsets[span.start];
        spans[i * 4 + 1] = offsets[span.end];
        spans[i * 4 + 2] = parseInt(
            c.slice(1, 7) + (c.length === 9 ? c.slice(7) : "ff"),
            16,
        );
    }
    return new Uint8Array(spans.buffer);
}
export function measureTextProperties(p, width) {
    if (textEncoder === null) textEncoder = new TextEncoder();
    const text = textEncoder.encode(p.text),
        family = textEncoder.encode(p.fontFamily);
    let font = p.font || "";
    if (font && font[0] !== "/") {
        const executable = process.execPath;
        font = executable.slice(0, executable.lastIndexOf("/") + 1) + font;
    }
    const path = textEncoder.encode(font),
        spans = textSpanBytes(p);
    const spanAt =
        (768 + text.length + 1 + family.length + 1 + path.length + 1 + 3) & ~3;
    const packet = new Uint32Array((spanAt + spans.length) / 4);
    if (packet.byteLength > 1048576)
        throw new RangeError("GUI measurement exceeds 1 MiB");
    packet[0] = 16;
    packet[11] = packet.byteLength;
    packet[160] = 6;
    packet[161] = 768;
    packet[190] = 769 + text.length;
    packet[191] = font ? 770 + text.length + family.length : 0;
    const raw = new Uint8Array(packet.buffer);
    raw.set(text, 768);
    raw.set(family, packet[190]);
    if (font) raw.set(path, packet[191]);
    raw.set(spans, spanAt);
    new Float64Array(packet.buffer, 648, 14).set([
        0,
        0,
        width === undefined ? -1 : width,
        0,
        p.fontSize,
        p.lineHeight,
        p.fontWeight,
        0,
        0,
        0,
        1,
        textLayoutFlags(p),
        spans.length ? spanAt : 0,
        p.spans.length,
    ]);
    if (textNative(packet) < 0) throw new Error("GUI text measurement failed");
    const out = new Float64Array(packet.buffer, 64, 10);
    return {
        logical: { x: out[0], y: out[1], width: out[2], height: out[3] },
        ink: { x: out[4], y: out[5], width: out[6], height: out[7] },
        baseline: out[8],
        lineCount: out[9],
    };
}
export function measureGuiText(text, options = {}) {
    if (!options || typeof options !== "object" || Array.isArray(options))
        throw new TypeError("Expected GUI text options");
    for (const key of Object.keys(options))
        if (
            ![
                "fontFamily",
                "font",
                "fontSize",
                "fontWeight",
                "lineHeight",
                "width",
                "wrap",
                "ellipsis",
                "textAlign",
                "spans",
                "color",
            ].includes(key)
        )
            throw new TypeError("Unknown GUI text option: " + key);
    const width = options.width;
    if (width !== undefined) finite(width);
    const p = properties("text", { ...options, text });
    if (
        width === undefined &&
        (p.wrap !== "none" || p.ellipsis !== "none" || p.textAlign !== "start")
    )
        throw new RangeError("GUI text layout requires a width");
    return measureTextProperties(p, width);
}
function drawing(value) {
    if (!Array.isArray(value) || value.length > 4096)
        throw new TypeError("Expected at most 4096 GUI drawing commands");
    const result = [];
    for (const command of value) {
        if (!command || typeof command !== "object")
            throw new TypeError("Expected GUI drawing command");
        const fields =
            command.op === "line"
                ? ["x1", "y1", "x2", "y2", "lineWidth", "color"]
                : command.op === "circle"
                  ? ["x", "y", "radius", "color"]
                  : command.op === "fillRect" || command.op === "strokeRect"
                    ? [
                          "x",
                          "y",
                          "width",
                          "height",
                          "radius",
                          "color",
                          "lineWidth",
                      ]
                    : null;
        if (!fields) throw new TypeError("Unknown GUI drawing operation");
        const copy = { op: command.op };
        for (const key of Object.keys(command)) {
            if (key === "op") continue;
            if (!fields.includes(key))
                throw new TypeError("Unknown GUI drawing field: " + key);
            copy[key] =
                key === "color"
                    ? color(command[key])
                    : finite(
                          command[key],
                          key.startsWith("x") || key.startsWith("y")
                              ? -1048576
                              : 0,
                      );
        }
        for (const key of fields) {
            if (copy[key] === undefined) {
                if (key === "radius" && command.op !== "circle") copy[key] = 0;
                else if (key === "lineWidth") copy[key] = 1;
                else throw new TypeError("Missing GUI drawing field: " + key);
            }
        }
        if (copy.lineWidth === 0)
            throw new RangeError("GUI drawing lineWidth must be positive");
        result.push(Object.freeze(copy));
    }
    return Object.freeze(result);
}
function properties(kind, input, previous, keys) {
    if (!input || typeof input !== "object" || Array.isArray(input))
        throw new TypeError("Expected GUI properties");
    const out = previous
        ? { ...previous }
        : { ...defaultProperties, role: controlRoles[kind] || "" };
    // A text-only patch cannot change the already validated sizing fields.
    // Copy before reading text: its getter can publish the old snapshot or
    // reenter rendering. Never mutate that object, even on native failure.
    if (
        previous &&
        kind === "text" &&
        keys.length === 1 &&
        keys[0] === "text"
    ) {
        out.text = string(input.text);
        if (out.spans.length) validateSpans(out.text, out.spans);
        return out;
    }
    for (const key of keys || Object.keys(input)) {
        const value = input[key];
        if (numeric.includes(key)) {
            if ((key === "fontSize" || key === "lineHeight") && kind !== "text")
                throw new TypeError("Font properties require a text element");
            if (
                (key === "width" || key === "height") &&
                (value === "auto" || value === "fill")
            )
                out[key] = value;
            else
                out[key] = finite(
                    value,
                    key === "x" || key === "y" ? -1048576 : 0,
                );
        } else if (strings.includes(key)) {
            if (
                (key === "text" && kind !== "text" && !controlRoles[kind]) ||
                (key.startsWith("font") && kind !== "text")
            )
                throw new TypeError("Text properties require a text element");
            if (key === "src" && kind !== "image")
                throw new TypeError("src requires an image element");
            out[key] = string(value);
            if ((key === "font" || key === "src") && !value)
                throw new TypeError("Empty GUI asset path");
        } else if (key === "accessibleName" || key === "role") {
            if (
                !controlRoles[kind] ||
                (key === "role" && value !== controlRoles[kind])
            )
                throw new TypeError("GUI role must match the native control");
            out[key] = string(value);
        } else if (key === "checked" || key === "enabled") {
            if (
                !controlRoles[kind] ||
                (key === "checked" && kind !== "toggle") ||
                typeof value !== "boolean"
            )
                throw new TypeError("Invalid GUI control state");
            out[key] = value;
        } else if (["color", "background", "borderColor"].includes(key))
            out[key] = color(value);
        else if (key === "padding") {
            const pad =
                typeof value === "number"
                    ? [value, value, value, value]
                    : value;
            if (!Array.isArray(pad) || pad.length !== 4)
                throw new TypeError(
                    "GUI padding is a number or [top,right,bottom,left]",
                );
            out.padding = Object.freeze([
                finite(pad[0]),
                finite(pad[1]),
                finite(pad[2]),
                finite(pad[3]),
            ]);
        } else if (key === "align" || key === "justify") {
            if (
                !["start", "center", "end", "stretch"].includes(value) ||
                (key === "justify" && value === "stretch")
            )
                throw new TypeError("Invalid GUI alignment");
            out[key] = value;
        } else if (key === "clip" || key === "scroll") {
            if (typeof value !== "boolean")
                throw new TypeError("Expected GUI boolean");
            out[key] = value;
        } else if (key === "fontWeight") {
            if (
                kind !== "text" ||
                !Number.isInteger(value) ||
                value < 100 ||
                value > 1000
            )
                throw new RangeError("GUI fontWeight must be 100..1000");
            out[key] = value;
        } else if (
            key === "wrap" ||
            key === "ellipsis" ||
            key === "textAlign"
        ) {
            const modes =
                key === "wrap"
                    ? ["none", "word", "char", "word-char"]
                    : key === "ellipsis"
                      ? ["none", "start", "middle", "end"]
                      : ["start", "center", "end"];
            if (kind !== "text" || !modes.includes(value))
                throw new TypeError("Invalid GUI text layout mode: " + key);
            out[key] = value;
        } else if (key === "spans") {
            if (kind !== "text" || !Array.isArray(value) || value.length > 4096)
                throw new TypeError("Expected at most 4096 GUI text spans");
            out.spans = Object.freeze(
                value.map((span) => {
                    if (
                        !span ||
                        typeof span !== "object" ||
                        Object.keys(span).some(
                            (key) => !["start", "end", "color"].includes(key),
                        )
                    )
                        throw new TypeError("Invalid GUI text span");
                    return Object.freeze({
                        start: span.start,
                        end: span.end,
                        color: color(span.color),
                    });
                }),
            );
        } else if (key === "imageFit") {
            if (
                kind !== "image" ||
                !["contain", "cover", "stretch"].includes(value)
            )
                throw new TypeError("Invalid GUI imageFit");
            out[key] = value;
        } else if (key === "commands") {
            if (kind !== "drawing")
                throw new TypeError("commands requires a drawing element");
            out[key] = drawing(value);
        } else throw new TypeError("Unknown GUI property: " + key);
    }
    if (
        out.minWidth > out.maxWidth ||
        out.minHeight > out.maxHeight ||
        out.fontSize <= 0 ||
        out.lineHeight <= 0
    )
        throw new RangeError("Inconsistent GUI sizing constraints");
    if (kind === "entry" && Array.from(out.text).length > 1024)
        throw new RangeError("GUI entry text exceeds 1024 Unicode characters");
    if (kind === "text") {
        if (out.wrap !== "none" && out.ellipsis !== "none")
            throw new TypeError("GUI wrap and ellipsis cannot be combined");
        if (out.spans.length) validateSpans(out.text, out.spans);
    }
    // Constructor state and updated text stay private until the properties
    // getter publishes them. Avoid walking every field of unobserved snapshots.
    // Padding and copied drawing commands are already frozen independently.
    return !previous || kind === "text" ? out : Object.freeze(out);
}
export function acceptControlState(element, event, s = state(element)) {
    if (event.code === 5) s.props = { ...s.props, text: event.text };
    if (event.code === 6) s.props = { ...s.props, checked: !!event.value };
    // Native state is private until properties publishes an immutable snapshot,
    // just like constructor/text-update state. Always copy: published older
    // snapshots must retain their original committed text/checked value.
    s.propsFrozen = false;
}
export function deliverElementEvent(element, type, event, s = state(element)) {
    // Resolve listeners at delivery, after earlier callbacks may register them.
    // Unobserved records still own their fields and update native control state,
    // but need neither a public detail object nor a listener snapshot.
    const listeners = s.listeners.get(type);
    if (!listeners || listeners.size === 0) return;
    const detail =
        type === "pointerup"
            ? {
                  type,
                  target: element,
                  button: event.value,
                  modifiers: event.modifiers,
                  x: event.x,
                  y: event.y,
              }
            : {
                  type,
                  target: element,
                  text: event.text,
                  checked: !!event.value,
                  keyval: event.value,
                  button: event.value,
                  modifiers: event.modifiers,
                  x: event.x,
                  y: event.y,
              };
    if (listeners.size === 1) {
        // Returning after the captured listener excludes additions made by it.
        // No user code runs between selecting it and the call.
        for (const listener of listeners) {
            listener.call(element, detail);
            return;
        }
    }
    // Snapshot additions, but honor removal/disposal during delivery.
    for (const listener of Array.from(listeners)) {
        if (s.disposed) break;
        if (!listeners.has(listener)) continue;
        listener.call(element, detail);
    }
}
export function state(element) {
    const s = elementState.get(element);
    if (!s) throw new TypeError("Expected GUI Element");
    if (s.disposed) throw new Error("GUI Element is disposed");
    return s;
}
// Invalidate the edited subtree and its private ancestor certificates. The
// immutable sizing rules stay usable when their exact inputs still match.
export function invalidateLayout(s) {
    for (;;) {
        s.advancedText =
            (s.kind === "text" && textLayoutOptions(s.props)) ||
            s.children.some((child) => state(child).advancedText);
        s.version = s.version === Number.MAX_SAFE_INTEGER ? NaN : s.version + 1;
        if (!s.parent) break;
        s = state(s.parent);
    }
}
function inspect(element, owner, seen, depth) {
    const s = state(element);
    if (seen.has(element) || depth > 64 || seen.size >= 4096)
        throw new Error("GUI tree cycle, duplicate, depth or capacity limit");
    seen.add(element);
    if (s.owner && s.owner !== owner)
        throw new Error("GUI Element belongs to another window");
    for (const child of s.children) inspect(child, owner, seen, depth + 1);
}
function own(element, owner) {
    const s = state(element);
    s.owner = owner;
    owner._elements.add(element);
    for (const child of s.children) own(child, owner);
}
export function setWindowRoot(window, element) {
    if (element !== null) {
        const s = state(element);
        if (s.parent || (s.root && s.root !== window))
            throw new Error("GUI root is already attached");
        inspect(element, window, new Set(), 0);
    }
    const old = window._root;
    window._root = element;
    try {
        window._render();
    } catch (error) {
        window._root = old;
        throw error;
    }
    if (old) state(old).root = null;
    if (element) {
        state(element).root = window;
        own(element, window);
    }
}
export function disposeWindowElements(window) {
    for (const element of window._elements) {
        const s = elementState.get(element);
        s.disposed = true;
        s.children = [];
        s.props = null;
        s.layout = null;
        s.bounds = null;
        s.parent = null;
        s.owner = null;
        s.root = null;
        s.listeners.clear();
    }
    window._elements.clear();
    window._root = null;
}
export class Element {
    constructor(kind, props = {}, children = []) {
        if (!kinds.includes(kind))
            throw new TypeError("Unknown GUI element kind");
        if (nextElementId > Number.MAX_SAFE_INTEGER)
            throw new RangeError("GUI element IDs exhausted");
        elementState.set(this, {
            id: nextElementId++,
            kind,
            props: properties(kind, props),
            propsFrozen: false,
            children: [],
            parent: null,
            owner: null,
            root: null,
            disposed: false,
            bounds: null,
            layout: null,
            version: 0,
            listeners: new Map(),
            epoch: 0,
            revision: 1,
        });
        const current = elementState.get(this);
        current.advancedText =
            kind === "text" && textLayoutOptions(current.props);
        // The fresh empty tree is already valid. Avoid a redundant tree walk
        // for every leaf, while still rejecting malformed children arguments.
        if (!Array.isArray(children) || children.length)
            this.setChildren(children);
    }
    get id() {
        const s = elementState.get(this);
        if (!s) throw new TypeError("Expected GUI Element");
        return s.id;
    }
    get kind() {
        return state(this).kind;
    }
    get disposed() {
        return elementState.get(this).disposed;
    }
    get properties() {
        const s = state(this);
        if (!s.propsFrozen) {
            freezeProperties(s.props);
            s.propsFrozen = true;
        }
        return s.props;
    }
    get children() {
        return state(this).children.slice();
    }
    get bounds() {
        const b = state(this).bounds;
        return b ? { x: b.x, y: b.y, width: b.width, height: b.height } : null;
    }
    update(patch) {
        const s = state(this),
            old = s.props,
            revision = s.revision,
            frozen = s.propsFrozen,
            owner = s.owner,
            packet = owner && owner._scenePacket,
            keys = Object.keys(patch);
        s.props = properties(s.kind, patch, old, keys);
        s.propsFrozen = s.kind !== "text";
        if (
            (s.kind === "entry" && patch.text !== undefined) ||
            (s.kind === "toggle" && patch.checked !== undefined)
        )
            s.revision++;
        try {
            if (s.owner) {
                if (
                    s.kind === "text" &&
                    keys.length === 1 &&
                    keys[0] === "text" &&
                    // Property access can reenter rendering. The copied old
                    // properties only match the scene from before validation.
                    s.owner === owner &&
                    owner._scenePacket === packet
                )
                    s.owner._renderText(this);
                else if (
                    keys.length > 0 &&
                    keys.every(
                        (key) => key === "scrollX" || key === "scrollY",
                    ) &&
                    s.owner === owner &&
                    owner._scenePacket === packet
                )
                    s.owner._renderScroll(this);
                else {
                    invalidateLayout(s);
                    s.owner._render();
                }
            } else invalidateLayout(s);
        } catch (error) {
            s.props = old;
            s.propsFrozen = frozen;
            s.revision = revision;
            invalidateLayout(s);
            throw error;
        }
        return this;
    }
    on(type, listener) {
        const s = state(this);
        if (
            !controlRoles[s.kind] ||
            !elementEvents.includes(type) ||
            typeof listener !== "function"
        )
            throw new TypeError("Expected a native control event and listener");
        let listeners = s.listeners.get(type);
        if (!listeners) {
            listeners = new Set();
            s.listeners.set(type, listeners);
        }
        listeners.add(listener);
        return () => listeners.delete(listener);
    }
    focus() {
        const s = state(this);
        if (!s.owner || !controlRoles[s.kind])
            throw new Error("GUI control is not attached");
        s.owner._focus(this);
        return this;
    }
    setChildren(children) {
        const s = state(this);
        if (!Array.isArray(children))
            throw new TypeError("Expected GUI children array");
        if (!["row", "column", "stack"].includes(s.kind) && children.length)
            throw new TypeError("GUI leaf cannot have children");
        for (const child of children) {
            const c = state(child);
            if ((c.parent && c.parent !== this) || c.root)
                throw new Error("GUI child is already attached");
        }
        const old = s.children;
        s.children = children.slice();
        invalidateLayout(s);
        try {
            // Validate the candidate once, including ancestors: this catches
            // duplicate/cyclic children, ownership, whole-tree depth/capacity.
            let top = this;
            while (state(top).parent) top = state(top).parent;
            inspect(top, s.owner, new Set(), 0);
            if (s.owner) s.owner._render();
        } catch (error) {
            s.children = old;
            invalidateLayout(s);
            throw error;
        }
        for (const child of old) state(child).parent = null;
        for (const child of children) {
            state(child).parent = this;
            if (s.owner) own(child, s.owner);
        }
        return this;
    }
    dispose() {
        const s = elementState.get(this);
        if (!s || s.disposed) return;
        if (s.parent)
            s.parent.setChildren(
                state(s.parent).children.filter((c) => c !== this),
            );
        else if (s.root) setWindowRoot(s.root, null);
        const release = (element) => {
            const c = elementState.get(element);
            for (const child of c.children) release(child);
            if (c.owner) c.owner._elements.delete(element);
            c.disposed = true;
            c.props = null;
            c.layout = null;
            c.children = [];
            c.parent = null;
            c.root = null;
            c.owner = null;
            c.bounds = null;
            c.listeners.clear();
        };
        release(this);
    }
}
