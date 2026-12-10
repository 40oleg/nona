import {
    Element,
    setWindowRoot,
    disposeWindowElements,
    state,
    acceptControlState,
    invalidateLayout,
    deliverElementEvent,
} from "nona:internal/gui-elements";
import { scene, publishBounds } from "nona:internal/gui-layout";
import {
    scenePacket,
    createSceneWriter,
    sceneWriterOverflow,
    reflowScenePacket,
    textScenePacket,
    scrollScenePacket,
    serviceScene,
} from "nona:internal/gui-scene";
export { Element };
// Private, synchronous buffer borrowing. No managed pointers escape to GTK.
const native = __nonaGui;
delete globalThis.__nonaGui;
const scratch = new Uint32Array(2048);
const filePacket = new Uint32Array(4096);
const servicePacket = new Uint32Array(160);
servicePacket[0] = 12;
const scratchView = new DataView(scratch.buffer);
const titleBytes = new Uint8Array(scratch.buffer, 64, 512);
const iconBytes = new Uint8Array(scratch.buffer, 640, 512);
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const inputTypes = [
    "activate",
    "input",
    "change",
    "focus",
    "blur",
    "keydown",
    "keyup",
    "pointerdown",
];
const choosers = new Map();
let nextChooser = 1;
const sessions = [];
for (let i = 0; i < 32; i++) sessions[i] = null;
let registered = false,
    ready = null,
    readyIndex = 0,
    count = 0;
function size(value) {
    if (!Number.isInteger(value) || value < 1 || value > 16384)
        throw new RangeError("GUI size must be an integer from 1 to 16384");
    return value;
}
function title(value) {
    if (typeof value !== "string" || value.includes("\0"))
        throw new TypeError("GUI title must be a string without NUL");
    const bytes = encoder.encode(value);
    if (bytes.length > 511)
        throw new RangeError("GUI title exceeds 511 UTF-8 bytes");
    return bytes;
}
function iconName(value) {
    if (value === null) return new Uint8Array(0);
    if (
        typeof value !== "string" ||
        !value ||
        value.includes("\0") ||
        value.includes("/") ||
        value.includes("\\")
    )
        throw new TypeError(
            "GUI icon name must be a themed name without NUL or path separators, or null",
        );
    const bytes = encoder.encode(value);
    if (bytes.length > 511)
        throw new RangeError("GUI icon name exceeds 511 UTF-8 bytes");
    return bytes;
}
// Fixed native slots: 128-byte name, counts, then eight 128-byte rules.
function fileFilters(value) {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > 8)
        throw new TypeError("Expected at most eight file filters");
    const string = (value, mime) => {
        if (
            typeof value !== "string" ||
            !value ||
            /[\x00-\x1f\x7f]/.test(value)
        )
            throw new TypeError(
                "Expected nonempty file filter string without control characters",
            );
        if (
            mime &&
            !/^[A-Za-z0-9!#$&^_.+-]+\/(?:[A-Za-z0-9!#$&^_.+-]+|\*)$/.test(value)
        )
            throw new TypeError("Invalid file filter MIME type");
        const bytes = encoder.encode(value);
        if (bytes.length > 127)
            throw new RangeError("File filter exceeds 127 UTF-8 bytes");
        return bytes;
    };
    return Array.from(value, (filter) => {
        if (!filter || typeof filter !== "object")
            throw new TypeError("Expected named file filter");
        const name = string(filter.name, false);
        const patterns = filter.patterns === undefined ? [] : filter.patterns;
        const mimeTypes =
            filter.mimeTypes === undefined ? [] : filter.mimeTypes;
        if (
            !Array.isArray(patterns) ||
            !Array.isArray(mimeTypes) ||
            patterns.length + mimeTypes.length < 1 ||
            patterns.length + mimeTypes.length > 8
        )
            throw new TypeError(
                "Expected one to eight pattern/MIME rules per filter",
            );
        return {
            name,
            patterns: Array.from(patterns, (pattern) => {
                const bytes = string(pattern, false);
                if (pattern.includes("/") || pattern.includes("\\"))
                    throw new TypeError("File patterns must match basenames");
                return bytes;
            }),
            mimeTypes: Array.from(mimeTypes, (mime) => string(mime, true)),
        };
    });
}
function retireInput(session) {
    if (ready !== null)
        for (let i = readyIndex; i < ready.length; i++) {
            const event = ready[i];
            if (
                event &&
                event.session === session &&
                event.code >= 4 &&
                event.code <= 13
            )
                ready[i] = null;
        }
}
function command(op, session) {
    scratch[0] = op;
    scratch[1] = session ? session.slot : 0;
    scratch[2] = session ? session.generation : 0;
    return scratch;
}
function call(packet = scratch) {
    const result = native(packet);
    if (result < 0) {
        if (result === -1)
            throw new Error("GTK initialization failed: no usable display");
        throw new Error("GUI operation failed (" + result + ")");
    }
    return result;
}
const poller = {
    active() {
        return count + choosers.size;
    },
    total() {
        return count + choosers.size;
    },
    service() {
        if (count === 0 && choosers.size === 0) return;
        // Unlike poll(), this never takes a native event or replaces the ready list.
        // GTK queues input/close/chooser events for the normal dispatch phase.
        const result = native(servicePacket);
        if (result < 0) {
            if (result === -1)
                throw new Error("GTK initialization failed: no usable display");
            throw new Error("GUI operation failed (" + result + ")");
        }
    },
    poll(timeout, deadline) {
        // An outer runReady owns this enumeration until its last entry. A
        // callback/job may reenter polling; it must not steal or replace it.
        if (ready !== null) return 0;
        if (count === 0 && choosers.size === 0) return 0;
        // Poll/take select their own native slot and ignore the input session
        // header. Keep the scratch's output fields until the next native take.
        scratch[0] = 3;
        // Earlier nonblocking pollers may have consumed the original timeout.
        // The outer loop also supplies its earliest absolute timer deadline,
        // in performance.now() units. Recompute what remains before native
        // dispatch; native dispatch time is then subtracted before sleeping.
        let budget = timeout < 0 ? 10 : Math.min(10, Math.max(0, timeout));
        if (deadline !== undefined)
            budget = Math.min(
                budget,
                Math.max(0, Math.ceil(deadline - performance.now())),
            );
        scratch[5] = budget;
        if (call() === 0) return 0;
        const batch = [];
        // Only the first operation services GTK/samples allocations/waits.
        // Buffered takes cannot create work: copy at most eight owned records
        // before any callback, including text borrowed from native storage.
        for (let i = 0; i < 8; i++) {
            const event = captureEvent();
            // A completion may precede owner input in this native batch. Drop
            // input captured while modal before delivery can clear ownership.
            if (
                event &&
                !(
                    event.code >= 4 &&
                    event.code <= 13 &&
                    event.session.confirmation
                )
            )
                batch.push(event);
            // Ordinary poll alone may release a terminal slot. Dispatch it
            // exclusively, so no earlier callback can reuse that ownership.
            if (i === 7 || (event && event.code === 1)) break;
            scratch[0] = 14;
            if (call() === 0) break;
        }
        if (batch.length === 0) return 0;
        ready = batch;
        readyIndex = 0;
        return batch.length;
    },
    run(i = 0) {
        if (ready === null || i !== readyIndex) return;
        const event = ready[i];
        ready[i] = null;
        readyIndex++;
        if (readyIndex === ready.length) {
            ready = null;
            readyIndex = 0;
        }
        deliverEvent(event);
    },
};
function captureEvent() {
    const code = scratch[6];
    if (code === 20 || code === 21 || code === 22) {
        return {
            code,
            request: scratch[15],
            value: scratch[12],
            text: decoder.decode(
                new Uint8Array(scratch.buffer, 64, scratch[14]),
            ),
        };
    }
    const session = sessions[scratch[1]];
    if (!session || session.generation !== scratch[2]) return null;
    // Own only the fields consumed by this event kind. Native text is copied
    // before the next take; every record still gets a fresh owned object.
    if (code === 1) return { session, code };
    if (code === 2)
        return { session, code, width: scratch[7], height: scratch[8] };
    if (code === 3) return { session, code, scaleFactor: scratch[9] };
    if (code === 12 || code === 14 || code === 15)
        return { session, code, value: scratch[12] };
    return {
        session,
        code,
        id: scratch[10],
        epoch: scratch[11],
        value: scratch[12],
        modifiers: scratch[13],
        revision: scratch[9],
        text:
            code === 5
                ? decoder.decode(
                      new Uint8Array(scratch.buffer, 64, scratch[14]),
                  )
                : "",
        // reserve() zeros coordinates; only pointer callbacks write them.
        x: code === 11 || code === 13 ? scratchView.getFloat32(28, true) : 0,
        y: code === 11 || code === 13 ? scratchView.getFloat32(32, true) : 0,
    };
}
function deliverEvent(event) {
    if (!event) return;
    const code = event.code;
    if (code === 20 || code === 21 || code === 22) {
        const work = choosers.get(event.request);
        if (
            !work ||
            work.confirmation !== (code === 21) ||
            !!work.file !== (code === 22)
        )
            return;
        choosers.delete(event.request);
        const valid = work.window._session === work.session && !work.cancelled;
        if (work.session.confirmation === work)
            work.session.confirmation = null;
        if (work.confirmation) {
            work.resolve(valid && event.value === 1 ? "accept" : "cancel");
            return;
        }
        if (valid && event.value)
            work.reject(
                new Error(
                    "GUI " +
                        (work.file ? "file" : "folder") +
                        " selection failed (" +
                        event.value +
                        ")",
                ),
            );
        else work.resolve(valid && event.text ? event.text : null);
        return;
    }
    const session = event.session,
        window = session.window;
    if (sessions[session.slot] !== session || window._session !== session)
        return;
    if (code >= 4 && code <= 13 && session.confirmation) return;
    if (code === 1) {
        sessions[session.slot] = null;
        window._session = null;
        window._active = false;
        window._hasScene = false;
        window._scene = null;
        window._scenePacket = null;
        window._spareScene = null;
        window._sceneProps = null;
        window._syncedShortcuts = false;
        count--;
        window._attached.clear();
    }
    if (code >= 4 && code <= 12) {
        if (code === 12) {
            const shortcut = window._shortcuts.get(event.value);
            if (shortcut)
                shortcut.listener.call(window, {
                    type: "shortcut",
                    keyval: shortcut.keyval,
                    modifiers: shortcut.modifiers,
                });
            return;
        }
        const target = window._attached.get(event.id);
        if (!target || target.epoch !== event.epoch || target.element.disposed)
            return;
        const element = target.element,
            s = state(element),
            stateEvent = code === 5 || code === 6;
        if (stateEvent && event.revision && event.revision !== s.revision)
            return;
        if (stateEvent) acceptControlState(element, event, s);
        deliverElementEvent(element, inputTypes[code - 4], event, s);
        return;
    }
    if (code === 13) {
        const target = window._attached.get(event.id);
        if (target && target.epoch === event.epoch && !target.element.disposed)
            deliverElementEvent(target.element, "pointerup", event);
        return;
    }
    if (code === 14) {
        window._onEvent({ type: "overflow", dropped: event.value });
        return;
    }
    if (code === 15) {
        window._active = !!event.value;
        window._onEvent({ type: "activation", active: window._active });
        return;
    }
    const detail =
        code === 1
            ? { type: "close" }
            : code === 2
              ? { type: "resize", width: event.width, height: event.height }
              : { type: "scale", scaleFactor: event.scaleFactor };
    if (code === 2) {
        const changed =
            window._width !== event.width || window._height !== event.height;
        window._width = event.width;
        window._height = event.height;
        // GTK reports its first allocation after open() already committed
        // the requested-size scene. Leave that identical scene intact so
        // mapping/AT-SPI initialization need not wait for another layout
        // and packet build (especially under collect-before-every-op GC).
        if (changed) window._render(true);
    }
    if (code === 3) {
        // The initial notification establishes the scale of the logical scene;
        // Cairo applies device scaling during replay. Only later changes can
        // make a previously observed scale stale for a text-only transaction.
        if (window._scaleFactor === undefined)
            window._sceneScaleFactor = event.scaleFactor;
        window._scaleFactor = event.scaleFactor;
    }
    // runReady owns exception handling and the microtask checkpoint.
    window._onEvent(detail);
}
export class Window {
    constructor(options = {}) {
        if (!options || typeof options !== "object")
            throw new TypeError("Expected GUI window options");
        this._title = title(
            options.title === undefined ? "Nona" : options.title,
        );
        this._width = size(options.width === undefined ? 640 : options.width);
        this._height = size(
            options.height === undefined ? 480 : options.height,
        );
        this._requestedWidth = this._width;
        this._requestedHeight = this._height;
        this._minWidth = size(
            options.minWidth === undefined ? 1 : options.minWidth,
        );
        this._minHeight = size(
            options.minHeight === undefined ? 1 : options.minHeight,
        );
        this._iconName = iconName(
            options.iconName === undefined ? null : options.iconName,
        );
        if (
            options.onEvent !== undefined &&
            typeof options.onEvent !== "function"
        )
            throw new TypeError("Expected GUI onEvent function");
        this._onEvent = options.onEvent || function () {};
        this._session = null;
        this._active = false;
        this._disposed = false;
        this._scene = null;
        this._scenePacket = null;
        this._spareScene = null;
        this._sceneProps = null;
        this._root = null;
        this._elements = new Set();
        this._attached = new Map();
        this._shortcuts = new Map();
        this._nextShortcut = 1;
    }
    get isOpen() {
        return this._session !== null;
    }
    get isActive() {
        return this._active;
    }
    get title() {
        return decoder.decode(this._title);
    }
    get iconName() {
        return this._iconName.length ? decoder.decode(this._iconName) : null;
    }
    get minWidth() {
        return this._minWidth;
    }
    get minHeight() {
        return this._minHeight;
    }
    setTitle(value) {
        if (this._disposed) throw new Error("GUI Window is disposed");
        const bytes = title(value);
        if (this._session) {
            command(16, this._session);
            titleBytes.fill(0);
            titleBytes.set(bytes);
            call();
        }
        this._title = bytes;
        return this;
    }
    setIconName(value) {
        if (this._disposed) throw new Error("GUI Window is disposed");
        const bytes = iconName(value);
        if (this._session) {
            command(18, this._session);
            titleBytes.fill(0);
            titleBytes.set(bytes);
            call();
        }
        this._iconName = bytes;
        return this;
    }
    setMinimumSize(width, height) {
        if (this._disposed) throw new Error("GUI Window is disposed");
        size(width);
        size(height);
        if (this._session) {
            command(17, this._session);
            scratch[3] = width;
            scratch[4] = height;
            call();
        }
        this._minWidth = width;
        this._minHeight = height;
        return this;
    }
    open() {
        if (this._disposed) throw new Error("GUI Window is disposed");
        if (this.isOpen) throw new Error("GUI Window is already open");
        // Install the managed ownership path before creating native resources.
        if (!registered) {
            globalThis.__nonaIoLoop(poller);
            registered = true;
        }
        const session = {
            window: this,
            slot: 0,
            generation: 0,
            confirmation: null,
        };
        command(1);
        scratch[3] = this._requestedWidth;
        scratch[4] = this._requestedHeight;
        scratch[10] = this._minWidth;
        scratch[11] = this._minHeight;
        titleBytes.fill(0);
        titleBytes.set(this._title);
        iconBytes.fill(0);
        iconBytes.set(this._iconName);
        call();
        session.slot = scratch[1];
        session.generation = scratch[2];
        sessions[session.slot] = session;
        this._session = session;
        this._active = false;
        this._width = this._requestedWidth;
        this._height = this._requestedHeight;
        this._scaleFactor = undefined;
        count++;
        try {
            this._render();
            this._syncShortcuts();
        } catch (error) {
            this.close();
            throw error;
        }
        return this;
    }
    get root() {
        return this._root;
    }
    inspectSurface() {
        this._requireOpen();
        command(11, this._session);
        scratch.fill(0, 3);
        call();
        return {
            slot: this._session.slot,
            session: this._session.generation,
            mapped: !!scratch[3],
            width: scratch[4],
            height: scratch[5],
            scaleFactor: scratch[6],
            surface: scratch[8].toString(16) + ":" + scratch[7].toString(16),
            frame: scratch[10] * 4294967296 + scratch[9],
            presentationTime: scratch[12] * 4294967296 + scratch[11],
            complete: !!scratch[13],
            backend: decoder.decode(
                new Uint8Array(scratch.buffer, 64, scratch[15]),
            ),
        };
    }
    inspectControl(element) {
        this._requireOpen();
        const s = state(element),
            target = this._attached.get(s.id);
        if (!target || target.element !== element)
            throw new Error("GUI control is not attached");
        command(15, this._session);
        scratch[10] = s.id;
        scratch[11] = target.epoch;
        scratch.fill(0, 16, 62);
        call();
        // Graphene writes float32 border bounds, including signed/fractional
        // origins. These are actual GTK queries, never retained scene bounds.
        const rect = (offset) => ({
            x: scratchView.getFloat32(offset, true),
            y: scratchView.getFloat32(offset + 4, true),
            width: scratchView.getFloat32(offset + 8, true),
            height: scratchView.getFloat32(offset + 12, true),
        });
        const result = {
            id: s.id,
            epoch: target.epoch,
            border: rect(64),
            viewport: rect(80),
            contentOrigin: {
                x: scratchView.getFloat32(96, true),
                y: scratchView.getFloat32(100, true),
            },
        };
        if (scratch[60] === 1)
            result.content = {
                root: rect(104),
                canvas: rect(120),
                border: rect(136),
                viewport: rect(152),
                canvasWindow: rect(168),
                origin: {
                    x: scratchView.getFloat32(184, true),
                    y: scratchView.getFloat32(188, true),
                },
                surfaceToWindow: {
                    x: scratchView.getFloat64(192, true),
                    y: scratchView.getFloat64(200, true),
                },
                window: rect(208),
                rootLocal: rect(224),
                scaleFactor: scratch[61],
            };
        return result;
    }
    setRoot(element) {
        if (this._disposed) throw new Error("GUI Window is disposed");
        setWindowRoot(this, element);
        return this;
    }
    _render(geometryOnly = false, fresh = false) {
        try {
            return this._renderCandidate(geometryOnly, fresh);
        } catch (error) {
            if (!fresh && sceneWriterOverflow(error))
                return this._renderCandidate(false, true);
            throw error;
        }
    }
    _renderCandidate(geometryOnly, fresh) {
        if (!this._session) return;
        // Empty windows need no drawing widget until their first root.
        if (!this._root && !this._hasScene) return;
        serviceScene();
        let result =
            !fresh &&
            geometryOnly &&
            this._scene &&
            scene(
                this._root,
                this._width,
                this._height,
                this._scene,
                this._scenePacket,
            );
        if (!result)
            result = scene(
                this._root,
                this._width,
                this._height,
                null,
                null,
                fresh
                    ? null
                    : createSceneWriter(
                          this._scene,
                          this._scenePacket,
                          this._sceneWidth,
                          this._sceneHeight,
                          this._spareScene,
                          this._sceneProps,
                      ),
            );
        const prepared =
            result.attachments && result.attachmentsSource === this._attached;
        const attached = prepared ? result.attachments : new Map();
        result.controls =
            result.packet || result.writer ? result.controlBounds : [];
        if (!prepared)
            for (let i = 0; i < result.controlBounds.length; i++) {
                serviceScene();
                const bounds = result.controlBounds[i],
                    element = bounds.element,
                    s = bounds.control,
                    p = s.props;
                const kind =
                    s.kind === "button" ? 0 : s.kind === "entry" ? 1 : 2;
                if (
                    attached.size >= 128 ||
                    s.id > 2147483647 ||
                    s.revision > 2147483647
                )
                    throw new RangeError("GUI control capacity exceeded");
                const old = this._attached.get(s.id),
                    epoch = old ? old.epoch : s.epoch + 1;
                if (epoch > 2147483647)
                    throw new RangeError("GUI control generations exhausted");
                // Props are immutable snapshots of what this attachment committed,
                // unlike current state which native input can already have changed.
                attached.set(
                    s.id,
                    old &&
                        old.element === element &&
                        old.epoch === epoch &&
                        old.props === p
                        ? old
                        : { element, epoch, props: p },
                );
                if (result.packet) {
                    bounds.epoch = epoch;
                    bounds.previousProps =
                        old && old.element === element && old.epoch === epoch
                            ? old.props
                            : null;
                    continue;
                }
                const clip = bounds.clip,
                    x = Math.max(bounds.x, clip.x),
                    y = Math.max(bounds.y, clip.y);
                const width = Math.max(
                        0,
                        Math.min(bounds.x + bounds.width, clip.x + clip.width) -
                            x,
                    ),
                    height = Math.max(
                        0,
                        Math.min(
                            bounds.y + bounds.height,
                            clip.y + clip.height,
                        ) - y,
                    );
                const args = [
                    s.id,
                    epoch,
                    bounds.x,
                    bounds.y,
                    bounds.width,
                    bounds.height,
                    p.checked ? 1 : 0,
                    p.enabled ? 1 : 0,
                    s.revision,
                    x,
                    y,
                    width,
                    height,
                ];
                if (result.writer)
                    result.writer.push(
                        10 + kind,
                        args,
                        p.text,
                        p.accessibleName || p.text,
                        "",
                    );
                else
                    result.controls.push({
                        op: 10 + kind,
                        args,
                        text: p.text,
                        family: p.accessibleName || p.text,
                        font: "",
                    });
            }
        let candidate =
            result.packet &&
            reflowScenePacket(
                result,
                this._scene,
                this._scenePacket,
                this._session,
            );
        if (result.packet && !candidate) {
            this._render();
            return;
        }
        if (!candidate) candidate = scenePacket(result, this._session);
        const packet = candidate.packet;
        serviceScene();
        const status = native(packet);
        if (status < 0)
            throw new Error("GUI scene update failed (" + status + ")");
        publishBounds(result);
        if (!prepared)
            for (let i = 0; i < result.controlBounds.length; i++) {
                const s = result.controlBounds[i].control;
                s.epoch = attached.get(s.id).epoch;
            }
        this._attached = attached;
        this._hasScene = true;
        // A bounded second snapshot permits returning to a detached subtree.
        // It contains only previously committed work, never hidden pre-rendering.
        // Rotate the override map on full success: retained edits may mutate
        // only the new current map, never a source archived for future reuse.
        if (!geometryOnly && this._scene)
            this._spareScene = {
                retained: this._scene,
                previous: this._scenePacket,
                width: this._sceneWidth,
                height: this._sceneHeight,
                props: this._sceneProps,
            };
        if (!geometryOnly)
            this._sceneProps = result.committedProps || new Map();
        candidate.scene.attachments = attached;
        this._scene = candidate.scene;
        this._scenePacket = packet;
        this._sceneWidth = this._width;
        this._sceneHeight = this._height;
        this._sceneScaleFactor = this._scaleFactor;
    }
    _renderText(element) {
        if (!this._session) return;
        // A resize observation updates dimensions before recording can fail.
        // Retry layout rather than reusing geometry from the older viewport.
        if (
            this._sceneWidth !== this._width ||
            this._sceneHeight !== this._height ||
            this._sceneScaleFactor !== this._scaleFactor
        ) {
            invalidateLayout(state(element));
            this._render();
            return;
        }
        const props = state(element).props,
            candidate =
                this._scene &&
                textScenePacket(this._scene, this._scenePacket, element, props);
        if (!candidate) {
            invalidateLayout(state(element));
            // Detached elements retain their owner for disposal, but they do
            // not affect the current recording. Invalidate the detached layout
            // so reattaching cannot reuse stale sizing or paint.
            if (!this._scene || this._scene.structure.has(element))
                this._render();
            return;
        }
        serviceScene();
        const status = native(candidate.packet);
        if (status < 0)
            throw new Error("GUI scene update failed (" + status + ")");
        this._scene = candidate.scene;
        this._scenePacket = candidate.packet;
        // Record this successful input snapshot without rewriting published
        // text metadata on every small paint. Full transactions archive/rotate
        // this map; failed recording never changes it.
        this._sceneProps.set(element, props);
    }
    _renderScroll(element) {
        if (!this._session) return;
        const props = state(element).props,
            candidate =
                this._scene &&
                this._sceneWidth === this._width &&
                this._sceneHeight === this._height &&
                this._sceneScaleFactor === this._scaleFactor &&
                scrollScenePacket(
                    this._scene,
                    this._scenePacket,
                    element,
                    props,
                );
        if (!candidate) {
            invalidateLayout(state(element));
            this._render();
            return;
        }
        serviceScene();
        const status = native(candidate.packet);
        if (status < 0)
            throw new Error("GUI scene update failed (" + status + ")");
        publishBounds(candidate);
        this._scene = candidate.scene;
        this._scenePacket = candidate.packet;
        this._sceneProps.set(element, props);
    }
    _focus(element) {
        this._requireOpen();
        if (this._session.confirmation)
            throw new Error("GUI confirmation owns focus");
        const target = this._attached.get(element.id);
        if (!target) throw new Error("GUI control is not attached");
        command(7, this._session);
        scratch[10] = element.id;
        scratch[11] = target.epoch;
        call();
    }
    chooseFolder(options = {}) {
        return this._choose(options, false);
    }
    chooseFile(options = {}) {
        return this._choose(options, true);
    }
    _choose(options, file) {
        this._requireOpen();
        const session = this._session;
        if (session.confirmation)
            return Promise.reject(new Error("GUI confirmation is pending"));
        if (!options || typeof options !== "object")
            throw new TypeError("Expected folder chooser options");
        const filters = file ? fileFilters(options.filters) : [];
        const caption = title(
            options.title === undefined
                ? file
                    ? "Select file"
                    : "Select folder"
                : options.title,
        );
        const folder =
            options.initialFolder === undefined ? "" : options.initialFolder;
        if (
            typeof folder !== "string" ||
            folder.includes("\0") ||
            (folder && folder[0] !== "/")
        )
            throw new TypeError("Expected an absolute local initialFolder");
        const path = encoder.encode(folder);
        if (path.length > 4095 || nextChooser > 2147483647)
            throw new RangeError("GUI chooser limit exceeded");
        // Option getters can close/reopen the owner or start another dialog.
        this._requireOpen();
        if (this._session !== session)
            throw new Error(
                "GUI Window session changed while reading dialog options",
            );
        if (session.confirmation)
            return Promise.reject(new Error("GUI confirmation is pending"));
        if (file)
            for (const work of choosers.values())
                if (work.session === session)
                    return Promise.reject(
                        new Error("GUI owner already has a pending dialog"),
                    );
        const request = nextChooser++;
        return new Promise((resolve, reject) => {
            const work = {
                window: this,
                session,
                resolve,
                reject,
                cancelled: false,
                confirmation: false,
                file,
            };
            try {
                choosers.set(request, work);
                if (file) {
                    session.confirmation = work;
                    retireInput(session);
                }
                command(file ? 21 : 8, session);
                scratch[15] = request;
                titleBytes.fill(0);
                titleBytes.set(caption);
                const bytes = new Uint8Array(scratch.buffer, 640, 4096);
                bytes.fill(0);
                bytes.set(path);
                const packet = file ? filePacket : scratch;
                if (file) {
                    filePacket.fill(0);
                    filePacket.set(scratch.subarray(0, 1184));
                    filePacket[10] = filters.length;
                    for (let i = 0; i < filters.length; i++) {
                        const filter = filters[i],
                            offset = 4800 + i * 1168;
                        new Uint8Array(packet.buffer, offset, 128).set(
                            filter.name,
                        );
                        packet[(offset + 128) / 4] = filter.patterns.length;
                        packet[(offset + 132) / 4] = filter.mimeTypes.length;
                        const rules = filter.patterns.concat(filter.mimeTypes);
                        for (let j = 0; j < rules.length; j++)
                            new Uint8Array(
                                packet.buffer,
                                offset + 144 + j * 128,
                                128,
                            ).set(rules[j]);
                    }
                }
                call(packet);
            } catch (error) {
                choosers.delete(request);
                if (session.confirmation === work) session.confirmation = null;
                reject(error);
            }
        });
    }
    cancelFolder() {
        for (const [request, work] of choosers)
            if (
                work.window === this &&
                !work.confirmation &&
                !work.file &&
                !work.cancelled
            ) {
                command(9);
                scratch[15] = request;
                call();
                work.cancelled = true;
            }
        return this;
    }
    cancelFile() {
        for (const [request, work] of choosers)
            if (work.window === this && work.file && !work.cancelled) {
                command(22);
                scratch[15] = request;
                call();
                work.cancelled = true;
            }
        return this;
    }
    confirm(options = {}) {
        this._requireOpen();
        const session = this._session;
        if (!options || typeof options !== "object")
            throw new TypeError("Expected confirmation options");
        const message = title(
            options.message === undefined ? "Confirm action?" : options.message,
        );
        const detail = title(
            options.detail === undefined ? "" : options.detail,
        );
        // Do not transfer a request to a session created by an option getter.
        this._requireOpen();
        if (this._session !== session)
            throw new Error(
                "GUI Window session changed while reading dialog options",
            );
        // Reject rather than cancelling/replacing a native dialog. Even a
        // cancelled chooser retains ownership until its completion is consumed.
        for (const work of choosers.values())
            if (work.session === session)
                return Promise.reject(
                    new Error("GUI owner already has a pending dialog"),
                );
        if (nextChooser > 2147483647)
            throw new RangeError("GUI dialog limit exceeded");
        const request = nextChooser++;
        return new Promise((resolve, reject) => {
            const work = {
                window: this,
                session,
                resolve,
                reject,
                cancelled: false,
                confirmation: true,
            };
            try {
                choosers.set(request, work);
                session.confirmation = work;
                // Completion cannot revive copied input, even when delivered
                // before the outer batch finishes.
                retireInput(session);
                command(19, session);
                scratch[15] = request;
                titleBytes.fill(0);
                titleBytes.set(message);
                iconBytes.fill(0);
                iconBytes.set(detail);
                call();
            } catch (error) {
                choosers.delete(request);
                if (session.confirmation === work) session.confirmation = null;
                reject(error);
            }
        });
    }
    cancelConfirmation() {
        for (const [request, work] of choosers)
            if (work.window === this && work.confirmation && !work.cancelled) {
                command(20);
                scratch[15] = request;
                call();
                work.cancelled = true;
            }
        return this;
    }
    addShortcut(keyval, modifiers, listener) {
        if (
            !Number.isInteger(keyval) ||
            keyval < 1 ||
            keyval > 0x10ffffff ||
            !Number.isInteger(modifiers) ||
            modifiers < 0 ||
            modifiers & ~0x1c00000d ||
            typeof listener !== "function" ||
            this._shortcuts.size >= 32 ||
            this._nextShortcut > 2147483647 ||
            this._disposed
        )
            throw new TypeError("Invalid GUI shortcut");
        const id = this._nextShortcut++;
        this._shortcuts.set(id, { keyval, modifiers, listener });
        try {
            this._syncShortcuts();
        } catch (error) {
            this._shortcuts.delete(id);
            throw error;
        }
        return () => {
            if (this._shortcuts.delete(id)) this._syncShortcuts();
        };
    }
    _syncShortcuts() {
        if (!this.isOpen) return;
        if (this._shortcuts.size === 0 && !this._syncedShortcuts) return;
        command(10, this._session);
        scratch[10] = this._shortcuts.size;
        let index = 16;
        for (const [id, shortcut] of this._shortcuts) {
            scratch[index++] = id;
            scratch[index++] = shortcut.keyval;
            scratch[index++] = shortcut.modifiers;
        }
        call();
        this._syncedShortcuts = true;
    }
    _requireOpen() {
        if (this._disposed) throw new Error("GUI Window is disposed");
        if (!this.isOpen) throw new Error("GUI Window is not open");
    }
    show() {
        this._requireOpen();
        command(4, this._session);
        call();
        return this;
    }
    resize(width, height) {
        this._requireOpen();
        size(width);
        size(height);
        command(5, this._session);
        scratch[3] = width;
        scratch[4] = height;
        call();
        // GTK may ignore this request. Only resize observations change the
        // dimensions used by retained layout and subsequent element updates.
        this._requestedWidth = width;
        this._requestedHeight = height;
        return this;
    }
    close() {
        const session = this._session;
        if (session === null) return;
        this.cancelFolder();
        this.cancelFile();
        this.cancelConfirmation();
        // The exclusive terminal from ordinary poll already released its slot.
        const takenClose =
            ready !== null &&
            ready.length === 1 &&
            ready[0] &&
            ready[0].session === session &&
            ready[0].code === 1;
        if (!takenClose) {
            command(2, session);
            call();
        }
        sessions[session.slot] = null;
        this._session = null;
        this._active = false;
        this._hasScene = false;
        this._scene = null;
        this._scenePacket = null;
        this._spareScene = null;
        this._sceneProps = null;
        this._syncedShortcuts = false;
        this._attached.clear();
        count--;
        // Keep the enumeration intact for other windows. Identity checks at
        // dispatch reject this session's remaining records after close/reopen.
    }
    dispose() {
        this.close();
        disposeWindowElements(this);
        this._disposed = true;
        this._shortcuts.clear();
    }
}
