// Private retained state: public snapshots cannot bypass validation/ownership.
const elementState = new WeakMap();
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
    "dropdown",
    "list",
    "textview",
];
const controlRoles = {
    button: "button",
    entry: "textbox",
    toggle: "checkbox",
    dropdown: "combobox",
    list: "listbox",
    textview: "textbox",
};
export function selectionKind(kind) {
    return kind === "dropdown" || kind === "list";
}
// The private UTF-8 wire format reserves these two separators. IDs and labels
// are Unicode scalar strings, so distinct IDs cannot collapse during encoding.
function selectionString(value, limit) {
    string(value);
    let bytes = 0;
    for (let i = 0; i < value.length; i++) {
        const c = value.charCodeAt(i);
        if (c === 30 || c === 31)
            throw new TypeError("Invalid GUI selection separator");
        if (c >= 0xd800 && c <= 0xdbff) {
            const low = value.charCodeAt(++i);
            if (!(low >= 0xdc00 && low <= 0xdfff))
                throw new TypeError("Invalid GUI selection Unicode");
            bytes += 4;
        } else {
            if (c >= 0xdc00 && c <= 0xdfff)
                throw new TypeError("Invalid GUI selection Unicode");
            bytes += c < 128 ? 1 : c < 2048 ? 2 : 3;
        }
    }
    if (bytes > limit)
        throw new RangeError("GUI selection string exceeds UTF-8 limit");
    return value;
}
function selectionItems(items) {
    if (!Array.isArray(items))
        throw new TypeError("Expected GUI choices array");
    const length = items.length;
    if (!Number.isInteger(length) || length < 0 || length > 256)
        throw new RangeError("Expected at most 256 GUI choices");
    const copy = [],
        ids = new Set();
    // Capture the indexed array extent before getters can grow it. Custom
    // iterators cannot bypass the bound or run an unbounded copy loop.
    for (let i = 0; i < length; i++) {
        const item = items[i];
        if (!item || typeof item !== "object")
            throw new TypeError("Expected GUI choice");
        const id = selectionString(item.id, 255),
            label = selectionString(item.label, 1024);
        if (!id || ids.has(id))
            throw new TypeError("GUI choice IDs must be unique and nonempty");
        ids.add(id);
        copy.push(Object.freeze({ id, label }));
    }
    return Object.freeze(copy);
}
export function selectionPayload(props) {
    let result = "";
    for (const item of props.items)
        result += item.id + "\x1f" + item.label + "\x1e";
    return result;
}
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
// The private own-data bag uses the same native freeze leaf as publication.
const defaultProperties = freezeProperties({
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
    imageFit: "contain",
    commands: Object.freeze([]),
    checked: false,
    enabled: true,
    accessibleName: "",
    items: Object.freeze([]),
    selectedId: null,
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
export function unicodeText(value) {
    string(value);
    // Large UTF-16 inputs use the native UTF-8 encoder and decoder. A round
    // trip changes a lone surrogate but preserves literal U+FFFD and U+FEFF.
    if (value.length > 4096) {
        const bytes = new TextEncoder().encode(value);
        if (
            new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes) !==
            value
        )
            throw new TypeError("GUI text must be well-formed Unicode");
        return value;
    }
    for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff) {
            const low = value.charCodeAt(++i);
            if (!(low >= 0xdc00 && low <= 0xdfff))
                throw new TypeError("GUI text must be well-formed Unicode");
        } else if (code >= 0xdc00 && code <= 0xdfff)
            throw new TypeError("GUI text must be well-formed Unicode");
    }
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
        : kind === "textview"
          ? {
                ...defaultProperties,
                role: "textbox",
                editable: true,
                wrap: true,
            }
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
        return out;
    }
    for (const key of keys || Object.keys(input)) {
        const value = input[key];
        if (key === "items") {
            if (!selectionKind(kind))
                throw new TypeError("items requires a selection control");
            out.items = selectionItems(value);
        } else if (key === "selectedId") {
            if (
                !selectionKind(kind) ||
                (value !== null && typeof value !== "string")
            )
                throw new TypeError("Invalid GUI selectedId");
            out.selectedId = value;
        } else if (numeric.includes(key)) {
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
            out[key] =
                kind === "textview" && key === "text"
                    ? unicodeText(value)
                    : string(value);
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
        } else if (key === "editable" || key === "wrap") {
            if (kind !== "textview" || typeof value !== "boolean")
                throw new TypeError(
                    "editable and wrap require a textview boolean",
                );
            out[key] = value;
        } else throw new TypeError("Unknown GUI property: " + key);
    }
    if (
        selectionKind(kind) &&
        out.selectedId !== null &&
        !out.items.some((item) => item.id === out.selectedId)
    ) {
        if ((keys || Object.keys(input)).includes("selectedId"))
            throw new RangeError("Unknown GUI selectedId");
        out.selectedId = null;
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
    // Constructor state and updated text stay private until the properties
    // getter publishes them. Avoid walking every field of unobserved snapshots.
    // Padding and copied drawing commands are already frozen independently.
    return !previous || kind === "text" ? out : Object.freeze(out);
}
export function acceptControlState(element, event, s = state(element)) {
    if (event.code === 5) s.props = { ...s.props, text: event.text };
    if (event.code === 6) s.props = { ...s.props, checked: !!event.value };
    if (event.code === 15)
        s.props = { ...s.props, selectedId: event.selectedId };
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
        event.code === 15
            ? freezeProperties({
                  type,
                  target: element,
                  selectedId: event.selectedId,
              })
            : type === "pointerup"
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
            ((s.kind === "entry" || s.kind === "textview") &&
                patch.text !== undefined) ||
            (s.kind === "toggle" && patch.checked !== undefined) ||
            (selectionKind(s.kind) &&
                (keys.includes("items") || keys.includes("selectedId")))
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
    getSelection() {
        const s = state(this);
        if (s.kind !== "textview" || !s.owner)
            throw new Error("Expected an attached GUI textview");
        const snapshot = s.owner._textSnapshot(this),
            anchor = snapshot.anchor,
            caret = snapshot.caret,
            start = Math.min(anchor, caret),
            end = Math.max(anchor, caret);
        return {
            start,
            end,
            anchor,
            caret,
            text: snapshot.text.slice(start, end),
        };
    }
    appendText(text, options = {}) {
        const s = state(this);
        if (s.kind !== "textview" || !s.owner)
            throw new Error("Expected an attached GUI textview");
        unicodeText(text);
        if (!options || typeof options !== "object")
            throw new TypeError("Expected GUI append options");
        const trimStart =
                options.trimStart === undefined ? 0 : options.trimStart,
            followEnd =
                options.followEnd === undefined ? false : options.followEnd;
        if (!Number.isInteger(trimStart) || trimStart < 0 || trimStart > 65535)
            throw new RangeError("Invalid GUI trimStart");
        if (typeof followEnd !== "boolean")
            throw new TypeError("Expected GUI followEnd boolean");
        s.owner._appendText(this, text, trimStart, followEnd);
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
