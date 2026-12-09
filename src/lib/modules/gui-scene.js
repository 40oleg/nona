import { state, sceneRole } from "nona:internal/gui-elements";
// This packet is borrowed only while the runtime builds a Cairo recording.
// Cairo owns all paths, glyphs and image references after the synchronous call.
const sceneEncoder = new TextEncoder();
const accessibilityLimit = new RangeError(
    "GUI accessibility capacity exceeded",
);
const sceneNative = __nonaGui;
const sceneNow = performance.now.bind(performance);
const noSceneStrings = [0, 0, 0];
const sceneServicePacket = new Uint32Array(160);
sceneServicePacket[0] = 12;
let sceneServiceAt = sceneNow() + 10;
// Private construction checkpoints only: GTK sees the committed recording and
// controls, queues native events, and never takes ready work or calls JS. Use a
// separate packet; the wrapper's scratch may still hold a taken event. Never
// call this while native borrows a scene or while publishing/staging controls.
export function serviceScene() {
    if (sceneNow() < sceneServiceAt) return;
    if (sceneNative(sceneServicePacket) < 0)
        throw new Error("GUI native service failed");
    sceneServiceAt = sceneNow() + 10;
}
export function sceneAssetBase(assets) {
    if (assets.executable === null) assets.executable = process.execPath;
    return assets.executable;
}
function assetPath(value, assets) {
    if (!value || value[0] === "/") return value;
    const executable = sceneAssetBase(assets);
    return executable.slice(0, executable.lastIndexOf("/") + 1) + value;
}
// Logical clipping shared by full layout and retained scroll candidates.
export function sceneClip(clip, x, y, width, height) {
    const left = Math.max(clip.x, x),
        top = Math.max(clip.y, y);
    return {
        x: left,
        y: top,
        width: Math.max(0, Math.min(clip.x + clip.width, x + width) - left),
        height: Math.max(0, Math.min(clip.y + clip.height, y + height) - top),
    };
}
// Accessibility is a submission-only trailer. Retained draw packets keep their
// original offsets and command counts, including all optimized reuse paths.
// Every submission derives peers from candidate bounds/private properties; no
// service or native call can observe a partially built trailer.
export function accessibleScenePacket(packet, bounds, textRecords, structure) {
    const peers = [],
        parents = new Map(),
        ancestry = new Map();
    const source = new Uint8Array(packet.buffer);
    // setChildren publishes parent links only AFTER native success. Derive
    // ancestry from the candidate topology, never from those committed links.
    if (structure)
        for (const [parent, node] of structure)
            for (const child of node.children) ancestry.set(child, parent);
    let bytes = packet.byteLength;
    for (const frame of bounds) {
        serviceScene();
        const s = state(frame.element),
            p = s.props;
        const owner = structure ? ancestry.get(frame.element) : s.parent;
        if (s.kind === "button" || s.kind === "entry" || s.kind === "toggle")
            continue;
        if (p.role === "option") {
            if (!owner || state(owner).props.role !== "listbox")
                throw new TypeError(
                    "GUI option requires a direct listbox parent",
                );
        }
        if (s.kind !== "text" && !p.role) continue;
        const clip = sceneClip(
            frame.inheritedClip,
            frame.x,
            frame.y,
            frame.width,
            frame.height,
        );
        // Role containers may have overflowing visible descendants even when
        // their own box is empty. Keep the parent needed by those descendants.
        if (
            (clip.width <= 0 || clip.height <= 0) &&
            p.role !== "group" &&
            p.role !== "listbox"
        )
            continue;
        let parent = owner,
            ancestor = null;
        while (parent) {
            ancestor = parents.get(parent);
            if (ancestor) break;
            parent = structure ? ancestry.get(parent) : state(parent).parent;
        }
        // Packed paint text already owns the UTF-8 bytes. Reuse them, restoring
        // LF separators in the trailer instead of encoding the text again.
        const span = textRecords && textRecords.get(frame.element);
        const packed = span && span.packed;
        const last = packed
            ? packet[161 + (span.index + span.count - 1) * 32]
            : 0;
        const text = packed
            ? new Uint8Array(
                  packet.buffer,
                  span.start,
                  source.indexOf(0, last) - span.start,
              )
            : sceneEncoder.encode(s.kind === "text" ? p.text : "");
        const name =
            p.accessibleName && p.accessibleName !== p.text
                ? sceneEncoder.encode(p.accessibleName)
                : text;
        const peer = {
            frame,
            clip,
            text,
            name,
            role: sceneRole(p.role),
            packed,
            selected: p.selected === null ? -1 : p.selected ? 1 : 0,
            parent: ancestor ? ancestor.index : 0,
            ancestor,
            index: peers.length + 1,
        };
        peers.push(peer);
        parents.set(frame.element, peer);
        bytes += 64 + text.length + 1 + (name === text ? 0 : name.length + 1);
    }
    if (peers.length > 4096)
        throw new RangeError("GUI accessibility capacity exceeded");
    // Retained packets can carry reusable string reservations. Let the caller
    // retry fresh construction when those, plus peers, exceed the shared cap.
    if (bytes > 8388608) throw accessibilityLimit;
    if (!peers.length) return packet;
    const result = new Uint32Array(Math.ceil(bytes / 4)),
        raw = new Uint8Array(result.buffer),
        view = new DataView(result.buffer),
        start = packet.byteLength;
    copySceneBytes(packet.buffer, result.buffer, 0, packet.byteLength, 0);
    result[11] = result.byteLength;
    result[13] = start;
    result[14] = peers.length;
    let at = start + peers.length * 64;
    for (let i = 0; i < peers.length; i++) {
        serviceScene();
        const p = peers[i],
            offset = start + i * 64;
        view.setUint32(offset, p.role, true);
        view.setUint32(offset + 4, p.parent, true);
        view.setUint32(offset + 8, at, true);
        raw.set(p.text, at);
        if (p.packed)
            for (let j = 0; j < p.text.length; j++)
                if (raw[at + j] === 0) raw[at + j] = 10;
        if (p.name === p.text) view.setUint32(offset + 12, at, true);
        at += p.text.length + 1;
        if (p.name !== p.text) {
            view.setUint32(offset + 12, at, true);
            raw.set(p.name, at);
            at += p.name.length + 1;
        }
        view.setInt32(offset + 16, p.selected, true);
        view.setFloat64(
            offset + 32,
            p.clip.x - (p.ancestor ? p.ancestor.clip.x : 0),
            true,
        );
        view.setFloat64(
            offset + 40,
            p.clip.y - (p.ancestor ? p.ancestor.clip.y : 0),
            true,
        );
        view.setFloat64(offset + 48, p.clip.width, true);
        view.setFloat64(offset + 56, p.clip.height, true);
    }
    return result;
}
export function scenePacket(result, session) {
    if (result.writer) return result.writer.finish(result, session);
    const assets = { executable: null };
    serviceScene();
    for (const c of result.controls || []) result.commands.push(c);
    for (const c of result.pointers || []) result.commands.push(c);
    if (result.commands.length > 16384)
        throw new RangeError("GUI scene command capacity exceeded");
    const recordsEnd = 640 + result.commands.length * 128;
    let bytes = recordsEnd;
    const strings = [],
        encodings = new Map();
    const encode = (value) => {
        let encoded = encodings.get(value);
        if (!encoded) {
            encoded = sceneEncoder.encode(value);
            encodings.set(value, encoded);
        }
        return encoded;
    };
    // Each text leaf owns one contiguous payload. Encode LF once and replace
    // its one-byte separators with NUL, retaining distinct native line draws.
    // Font strings are shared only inside this leaf's span, as in text edits.
    for (const text of result.textRecords.values()) {
        serviceScene();
        const encoded = sceneEncoder.encode(text.props.text),
            start = bytes,
            family = text.props.fontFamily
                ? encode(text.props.fontFamily)
                : null,
            font = text.props.font
                ? encode(assetPath(text.props.font, assets))
                : null,
            familyAt = start + encoded.length + 1,
            fontAt = familyAt + (family ? family.length + 1 : 0);
        strings.push({ offset: start, encoded });
        if (family) strings.push({ offset: familyAt, encoded: family });
        bytes = fontAt;
        if (font) {
            strings.push({ offset: fontAt, encoded: font });
            bytes += font.length + 1;
        }
        let offset = 0;
        for (const c of text.records) {
            serviceScene();
            c.offsets = [
                start + offset,
                family ? familyAt : 0,
                font ? fontAt : 0,
            ];
            const end = encoded.indexOf(10, offset);
            if (end >= 0) encoded[end] = 0;
            offset = end + 1;
        }
        text.records[0].textCapacity = encoded.length + 1;
        text.records[0].lineCount = text.records.length;
        text.records[text.records.length - 1].stringsEnd = bytes;
    }
    for (const c of result.commands) {
        serviceScene();
        if (c.op === 6) continue;
        if (!c.text && !c.family && !c.font) {
            c.offsets = noSceneStrings;
            continue;
        }
        const values = [
            c.op === 7 ? assetPath(c.text, assets) : c.text,
            c.family,
            assetPath(c.font, assets),
        ];
        const offsets = [];
        for (const value of values) {
            if (!value) {
                offsets.push(0);
                continue;
            }
            const encoded = encode(value);
            offsets.push(bytes);
            strings.push({ offset: bytes, encoded });
            bytes += encoded.length + 1;
        }
        c.offsets = offsets;
    }
    if (bytes > 8388608) throw new RangeError("GUI scene exceeds 8 MiB");
    const packet = new Uint32Array(Math.ceil(bytes / 4));
    packet[0] = 6;
    packet[1] = session.slot;
    packet[2] = session.generation;
    packet[10] = result.commands.length;
    packet[11] = packet.byteLength;
    const raw = new Uint8Array(packet.buffer),
        stringRanges = [],
        // The private backend is little-endian x64; the record area is aligned
        // independently of the variable-length string tail.
        scalars = new Float64Array(
            packet.buffer,
            640,
            result.commands.length * 16,
        );
    for (let i = 0; i < result.commands.length; i++) {
        serviceScene();
        const c = result.commands[i],
            start = 640 + i * 128;
        // Fresh zero-filled aligned records need no stores for absent strings.
        const word = 160 + i * 32;
        packet[word] = c.op;
        if (c.offsets !== noSceneStrings) {
            packet[word + 1] = c.offsets[0];
            packet[word + 30] = c.offsets[1];
            packet[word + 31] = c.offsets[2];
        }
        // At most fourteen scalars: avoid general array-source .set validation
        // and conversion on every short command in the managed runtime.
        for (let j = 0; j < c.args.length; j++)
            scalars[i * 16 + 1 + j] = c.args[j];
        const count = c.lineCount || 1;
        if (count > 1) {
            // All lines of this leaf have identical style, dimensions and font
            // pointers. Seed the complete native record once, then change only
            // each line's exact layout Y and owned text pointer.
            repeatSceneRecords(raw, start, count);
            for (let j = 1; j < count; j++) {
                serviceScene();
                const line = result.commands[i + j];
                packet[161 + (i + j) * 32] = line.offsets[0];
                scalars[(i + j) * 16 + 2] = line.y;
            }
        }
        if (c.offsets !== noSceneStrings) {
            const last = stringRanges[stringRanges.length - 1];
            if (last && last.index + last.count === i) last.count += count;
            else stringRanges.push({ index: i, count });
        }
        i += count - 1;
    }
    for (const s of strings) {
        serviceScene();
        // Encodings and their spans are private and checked above. Copy the
        // actual view range, including offset encodings, without a managed
        // per-byte loop or the general typed-array setter's preparation.
        copySceneBytes(
            s.encoded.buffer,
            packet.buffer,
            s.encoded.byteOffset,
            s.encoded.byteLength,
            s.offset,
        );
    }
    const textRecords = new Map();
    for (const [element, text] of result.textRecords) {
        serviceScene();
        const records = text.records;
        const first = records[0],
            last = records[records.length - 1];
        textRecords.set(element, {
            first: text.first,
            after: text.after,
            bounds: text.bounds,
            clip: text.clip,
            inheritedClip: text.inheritedClip,
            originX: text.originX,
            originY: text.originY,
            props: text.props,
            index: text.index,
            count: records.length,
            start: first.offsets[0],
            end: last.stringsEnd,
            capacity: first.textCapacity,
            packed: true,
        });
    }
    // Layout commands are construction-only. Retain spans and leaf geometry,
    // not a second command tree which would become stale after a transaction.
    return {
        packet,
        scene: {
            textRecords,
            scrollRecords: result.scrollRecords,
            structure: result.structure,
            layoutPlan: result.layoutPlan,
            bounds: result.bounds,
            executable: assets.executable,
            controlCount: (result.controls || []).length,
            pointerCount: (result.pointers || []).length,
            stringRanges,
            bytes,
        },
    };
}

// Full construction can write private aligned records directly. The command
// interpreter above remains the fallback/oracle; neither path borrows public
// properties, drawings or mutable application buffers.
const fullSceneLimit = {};
export function sceneWriterOverflow(error) {
    return error === fullSceneLimit || error === accessibilityLimit;
}
function copyFullSceneBytes(source, target, start, length, offset) {
    if (length <= 4096) {
        copySceneBytes(source, target, start, length, offset);
        return;
    }
    for (let at = 0; at < length; at += 4096) {
        serviceScene();
        copySceneBytes(
            source,
            target,
            start + at,
            Math.min(4096, length - at),
            offset + at,
        );
    }
}
export function createSceneWriter(
    retained = null,
    previous = null,
    width = 0,
    height = 0,
    spare = null,
    props = null,
) {
    const assets = { executable: null };
    let records = new Uint32Array(2048),
        scalars = new Float64Array(records.buffer),
        payload = new Uint8Array(1024),
        count = 0,
        used = 0;
    const stringRanges = [],
        encodings = new Map();
    const reserve = (n) => {
        if (count + n > 16384)
            throw new RangeError("GUI scene command capacity exceeded");
        if ((count + n) * 32 <= records.length) return;
        const next = new Uint32Array(
            Math.min(
                16384 * 32,
                Math.max((count + n) * 32, records.length * 2),
            ),
        );
        copyFullSceneBytes(records.buffer, next.buffer, 0, count * 128, 0);
        records = next;
        scalars = new Float64Array(records.buffer);
        serviceScene();
    };
    const encode = (value) => {
        let result = encodings.get(value);
        if (!result) {
            result = sceneEncoder.encode(value);
            encodings.set(value, result);
        }
        return result;
    };
    const string = (encoded) => {
        const end = used + encoded.byteLength + 1;
        if (640 + count * 128 + end > 8388608) throw fullSceneLimit;
        if (end > payload.length) {
            const next = new Uint8Array(
                Math.min(8388608, Math.max(end, payload.length * 2)),
            );
            copyFullSceneBytes(payload.buffer, next.buffer, 0, used, 0);
            payload = next;
        }
        const offset = used + 1;
        copyFullSceneBytes(
            encoded.buffer,
            payload.buffer,
            encoded.byteOffset,
            encoded.byteLength,
            used,
        );
        used = end;
        serviceScene();
        return offset;
    };
    const range = (index, n) => {
        const last = stringRanges[stringRanges.length - 1];
        if (last && last.index + last.count === index) last.count += n;
        else stringRanges.push({ index, count: n });
    };
    // Missing fields are consumed only by their guards below. Default
    // parameters would normalize all five arguments even for save/restore.
    const push = (op, args, text, family, font) => {
        serviceScene();
        reserve(1);
        const index = count++,
            word = index * 32;
        if (!(
            writeSceneRecord &&
            args &&
            writeSceneRecord(records, index, op, args)
        )) {
            records[word] = op;
            if (args)
                for (let j = 0; j < args.length; j++)
                    scalars[index * 16 + 1 + j] = args[j];
        }
        if (text)
            records[word + 1] = string(
                encode(op === 7 ? assetPath(text, assets) : text),
            );
        if (family) records[word + 30] = string(encode(family));
        if (font) records[word + 31] = string(encode(assetPath(font, assets)));
        if (text || family || font) range(index, 1);
    };
    const text = (props, args) => {
        const encoded = sceneEncoder.encode(props.text),
            index = count;
        let n = 1,
            at = encoded.indexOf(10);
        while (at >= 0) {
            serviceScene();
            n++;
            at = encoded.indexOf(10, at + 1);
        }
        reserve(n);
        const start = string(encoded),
            family = props.fontFamily ? string(encode(props.fontFamily)) : 0,
            font = props.font
                ? string(encode(assetPath(props.font, assets)))
                : 0;
        const word = index * 32;
        records[word] = 6;
        records[word + 1] = start;
        records[word + 30] = family;
        records[word + 31] = font;
        if (!(writeSceneRecord && writeSceneRecord(records, index, 6, args)))
            for (let j = 0; j < args.length; j++)
                scalars[index * 16 + 1 + j] = args[j];
        repeatSceneRecords(new Uint8Array(records.buffer), index * 128, n);
        let offset = 0;
        for (let i = 0; i < n; i++) {
            serviceScene();
            records[(index + i) * 32 + 1] = start + offset;
            if (i)
                scalars[(index + i) * 16 + 2] = args[1] + i * props.lineHeight;
            const end = encoded.indexOf(10, offset);
            if (end >= 0) payload[start - 1 + end] = 0;
            offset = end + 1;
        }
        count += n;
        range(index, n);
        return {
            index,
            count: n,
            start,
            end: used + 1,
            capacity: encoded.length + 1,
            packed: true,
        };
    };
    const copyRecords = (source, first, after) => {
        const n = after - first;
        reserve(n);
        copyFullSceneBytes(
            source.buffer,
            records.buffer,
            640 + first * 128,
            n * 128,
            count * 128,
        );
        count += n;
    };
    const copyText = (source, span, shift) => {
        const start = used + 1;
        // Include the original terminators/reservation. string adds its own
        // terminator; omit the last owned NUL to keep the span exact.
        string({
            buffer: source.buffer,
            byteOffset: span.start,
            byteLength: span.end - span.start - 1,
        });
        const delta = start - span.start,
            index = span.index + shift;
        for (let i = 0; i < span.count; i++) {
            serviceScene();
            const word = (index + i) * 32;
            records[word + 1] += delta;
            if (records[word + 30]) records[word + 30] += delta;
            if (records[word + 31]) records[word + 31] += delta;
        }
        range(index, span.count);
        return {
            ...span,
            first: span.first + shift,
            after: span.after + shift,
            index,
            start,
            end: used + 1,
        };
    };
    const copyImage = (source, index, shift) => {
        const offset = source[161 + index * 32],
            raw = new Uint8Array(source.buffer),
            encoded = {
                buffer: source.buffer,
                byteOffset: offset,
                byteLength: raw.indexOf(0, offset) - offset,
            };
        records[(index + shift) * 32 + 1] = string(encoded);
        range(index + shift, 1);
    };
    const finish = (result, session) => {
        // Full writers serialize each freshly reconciled control directly.
        // The original command interpreter still supplies separate commands.
        if (result.controls !== result.controlBounds)
            for (const c of result.controls || [])
                push(c.op, c.args, c.text, c.family, c.font);
        for (const c of result.pointers || []) push(c.op, c.args);
        const recordsEnd = 640 + count * 128,
            bytes = recordsEnd + used;
        if (bytes > 8388608) throw fullSceneLimit;
        const packet = new Uint32Array(Math.ceil(bytes / 4)),
            delta = recordsEnd - 1;
        packet[0] = 6;
        packet[1] = session.slot;
        packet[2] = session.generation;
        packet[10] = count;
        packet[11] = packet.byteLength;
        copyFullSceneBytes(records.buffer, packet.buffer, 0, count * 128, 640);
        copyFullSceneBytes(payload.buffer, packet.buffer, 0, used, recordsEnd);
        for (const r of stringRanges) {
            for (let i = r.index; i < r.index + r.count; i++) {
                serviceScene();
                const word = 160 + i * 32;
                if (packet[word + 1]) packet[word + 1] += delta;
                if (packet[word + 30]) packet[word + 30] += delta;
                if (packet[word + 31]) packet[word + 31] += delta;
            }
        }
        for (const span of result.textRecords.values()) {
            serviceScene();
            span.start += delta;
            span.end += delta;
        }
        return {
            packet,
            scene: {
                textRecords: result.textRecords,
                scrollRecords: result.scrollRecords,
                structure: result.structure,
                layoutPlan: result.layoutPlan,
                bounds: result.bounds,
                executable: assets.executable,
                controlCount: (result.controls || []).length,
                pointerCount: (result.pointers || []).length,
                stringRanges,
                bytes,
            },
        };
    };
    return {
        push,
        text,
        finish,
        copyRecords,
        copyText,
        copyImage,
        retained,
        previous,
        width,
        height,
        spare,
        props,
        assets,
    };
}

// Called only for a native geometry observation, after the shared layout has
// proved the same committed tree and command structure. Draw/style/string bytes
// come from the actual packet, including all preceding retained text edits.
// Controls are rebuilt from current managed/native input state and attachments.
export function reflowScenePacket(result, retained, previous, session) {
    const controls = result.controls;
    if (
        (retained.executable !== null &&
            retained.executable !== process.execPath) ||
        controls.length !== retained.controlCount ||
        previous[1] !== session.slot ||
        previous[2] !== session.generation
    )
        return null;
    // Layout already owns this packet. Grow only for changed control strings
    // that cannot fit their old slots; never write into the published packet.
    let packet = result.packet,
        bytes = retained.bytes,
        strings = null,
        old = null,
        rangesChanged = false;
    const scalars = new Float64Array(packet.buffer, 640, previous[10] * 16);
    for (let i = 0; i < controls.length; i++) {
        serviceScene();
        const c = controls[i],
            s = c.control,
            p = s.props,
            prior = c.previousProps,
            word = 160 + (result.drawCount + i) * 32,
            at = 1 + (result.drawCount + i) * 16,
            op = s.kind === "button" ? 10 : s.kind === "entry" ? 11 : 12;
        if (
            !prior ||
            previous[word] !== op ||
            scalars[at] !== s.id ||
            scalars[at + 1] !== c.epoch
        )
            return null;
        let textEncoding = null;
        for (let j = 0; j < 3; j++) {
            const value =
                    j === 2
                        ? op === 10
                            ? p.src || ""
                            : ""
                        : j
                          ? p.accessibleName || p.text
                          : p.text,
                before =
                    j === 2
                        ? op === 10
                            ? prior.src || ""
                            : ""
                        : j
                          ? prior.accessibleName || prior.text
                          : prior.text;
            if (value === before) continue;
            const field = word + (j === 2 ? 31 : j ? 30 : 1);
            let offset = 0;
            if (value) {
                const encoded =
                    j === 1 && value === p.text && textEncoding
                        ? textEncoding
                        : sceneEncoder.encode(
                              j === 2
                                  ? assetPath(value, { executable: null })
                                  : value,
                          );
                if (!j) textEncoding = encoded;
                if (!old) old = new Uint8Array(previous.buffer);
                offset = previous[field];
                const capacity = offset
                    ? old.indexOf(0, offset) + 1 - offset
                    : 0;
                if (encoded.length + 1 > capacity) {
                    offset = bytes;
                    bytes += encoded.length + 1;
                }
                if (!strings) strings = [];
                strings.push({ offset, encoded });
            }
            packet[field] = offset;
        }
        if (
            !!(
                previous[word + 1] ||
                previous[word + 30] ||
                previous[word + 31]
            ) !== !!(packet[word + 1] || packet[word + 30] || packet[word + 31])
        )
            rangesChanged = true;
        const clip = c.clip,
            x = Math.max(c.x, clip.x),
            y = Math.max(c.y, clip.y);
        // Identity and generation were proved above. Write live state and new
        // geometry directly, without temporary command/argument records.
        scalars[at + 2] = c.x;
        scalars[at + 3] = c.y;
        scalars[at + 4] = c.width;
        scalars[at + 5] = c.height;
        scalars[at + 6] = p.checked ? 1 : 0;
        scalars[at + 7] = p.enabled ? 1 : 0;
        scalars[at + 8] = s.revision;
        scalars[at + 9] = x;
        scalars[at + 10] = y;
        scalars[at + 11] = Math.max(
            0,
            Math.min(c.x + c.width, clip.x + clip.width) - x,
        );
        scalars[at + 12] = Math.max(
            0,
            Math.min(c.y + c.height, clip.y + clip.height) - y,
        );
    }
    if (bytes > 8388608) return null;
    if (bytes > packet.byteLength) {
        packet = copyScenePacket(result.packet, Math.ceil(bytes / 4));
    }
    let stringRanges = retained.stringRanges;
    if (rangesChanged) {
        stringRanges = [];
        // Copy before coalescing; the preceding snapshot remains immutable.
        for (const range of retained.stringRanges) {
            serviceScene();
            if (range.index >= result.drawCount) break;
            stringRanges.push({
                index: range.index,
                count: Math.min(range.count, result.drawCount - range.index),
            });
        }
        for (let i = 0; i < controls.length; i++) {
            serviceScene();
            const index = result.drawCount + i,
                word = 160 + index * 32;
            if (packet[word + 1] || packet[word + 30] || packet[word + 31]) {
                const last = stringRanges[stringRanges.length - 1];
                if (last && last.index + last.count === index) last.count++;
                else stringRanges.push({ index, count: 1 });
            }
        }
    }
    if (strings) {
        const raw = new Uint8Array(packet.buffer);
        for (const s of strings) {
            serviceScene();
            if (s.encoded.length <= 32) {
                for (let i = 0; i < s.encoded.length; i++)
                    raw[s.offset + i] = s.encoded[i];
            } else raw.set(s.encoded, s.offset);
            raw[s.offset + s.encoded.length] = 0;
        }
    }
    packet[11] = packet.byteLength;
    packet[12] = 0;
    return {
        packet,
        scene: {
            ...retained,
            textRecords: result.textRecords,
            scrollRecords: result.scrollRecords,
            structure: result.structure,
            layoutPlan: result.layoutPlan,
            bounds: result.bounds,
            stringRanges,
            bytes,
        },
    };
}

// Reuse a committed scroller of text leaves. The viewport's own paint/clip and
// every control record stay byte-identical. Each translated leaf gets its full
// paint range, new logical bounds and effective clip, including offscreen leaves.
export function scrollScenePacket(result, previous, element, props) {
    if (result.pointerCount) return null;
    const region = result.scrollRecords.get(element);
    if (!region) return null;
    serviceScene();
    const packet = copyScenePacket(previous);
    const view = new DataView(packet.buffer),
        textRecords = new Map(result.textRecords),
        bounds = [];
    for (const child of region.children) {
        serviceScene();
        const record = result.textRecords.get(child),
            p = record.props,
            old = record.bounds,
            x = record.originX - props.scrollX + p.x,
            y = record.originY - props.scrollY + p.y,
            frame = { ...old, x, y },
            clip =
                p.clip || p.scroll
                    ? sceneClip(
                          record.inheritedClip,
                          x,
                          y,
                          old.width,
                          old.height,
                      )
                    : record.inheritedClip;
        for (let i = record.first; i < record.after; i++) {
            serviceScene();
            const at = 640 + i * 128,
                op = packet[160 + i * 32];
            if (op === 1 || op === 2) continue;
            if (
                op === 6 &&
                i === record.index &&
                writeSceneTextGeometry(
                    packet,
                    record.index,
                    record.count,
                    x + p.padding[3],
                    y + p.padding[0],
                    view.getFloat64(at + 24, true),
                    view.getFloat64(at + 32, true),
                    p.lineHeight,
                )
            ) {
                i += record.count - 1;
                continue;
            }
            // Text leaves have only save/restore, background/border, clip and
            // per-line text commands. Reconstruct coordinates in layout order.
            view.setFloat64(at + 8, op === 6 ? x + p.padding[3] : x, true);
            view.setFloat64(
                at + 16,
                op === 6
                    ? y + p.padding[0] + (i - record.index) * p.lineHeight
                    : y,
                true,
            );
        }
        bounds.push(frame);
        textRecords.set(child, { ...record, bounds: frame, clip });
    }
    packet[12] = 1;
    // Public bounds publication only visits changed leaves. Retained metadata
    // and accessibility need the complete candidate tree, including ancestors
    // and siblings, with these translated frames carried into later text edits.
    const translated = new Map(bounds.map((frame) => [frame.element, frame]));
    return {
        packet,
        scene: {
            ...result,
            textRecords,
            bounds: result.bounds.map(
                (frame) => translated.get(frame.element) || frame,
            ),
        },
        bounds,
    };
}

// Text width uses available width. Intrinsic height depends on the line count;
// numeric/fill heights do not. Keep separate per-line Pango draws and the exact
// saved/clipped command order, replacing only this element's packet spans.
// Private fixed buffers with already checked spans, independent of species.
// Use the same native byte copy as typed .set without repeating its general
// typed-source/offset preparation for these known byte ranges.
const copySceneBytes =
    typeof __nonaGuiCopy === "function"
        ? __nonaGuiCopy
        : (source, target, start, length, offset) =>
              new Uint8Array(target).set(
                  new Uint8Array(source, start, length),
                  offset,
              );
export function copyScenePacket(previous, length = previous.length) {
    const packet = new Uint32Array(length);
    copySceneBytes(
        previous.buffer,
        packet.buffer,
        previous.byteOffset,
        previous.byteLength,
        0,
    );
    return packet;
}
const packSceneLines =
    typeof __nonaGuiPackLines === "function" ? __nonaGuiPackLines : null;
const writeSceneRecord =
    typeof __nonaGuiWriteRecord === "function" ? __nonaGuiWriteRecord : null;
export function writeSceneTextGeometry(
    packet,
    index,
    count,
    x,
    y,
    width,
    height,
    lineHeight,
) {
    // Share the compact writer's checked numeric-prefix kernel. The header is
    // five record widths; very large leaves keep the serviced interpreter.
    return (
        writeSceneRecord &&
        count > 1 &&
        count <= 32 &&
        index + count + 5 <= 16384 &&
        writeSceneRecord(
            packet,
            index + 5,
            6,
            [x, y, width, height],
            count,
            lineHeight,
        )
    );
}
function copySceneRange(raw, buffer, first, end, target) {
    if (first === end) return;
    serviceScene();
    // These are private, fixed ArrayBuffers with checked packet spans. A direct
    // range view needs neither the general subarray preparation nor species.
    const source = new Uint8Array(buffer, first, end - first);
    serviceScene();
    raw.set(source, target);
    serviceScene();
}
function repeatSceneRecords(raw, first, count) {
    // Only the newly added, still-unpatched records contain the same template.
    // copyWithin selects native moveBytes; same-buffer .set would instead run
    // managed element loops. Bound each native move to 4 KiB before servicing.
    let initialized = 1;
    while (initialized < count) {
        serviceScene();
        const n = Math.min(initialized, count - initialized, 32);
        raw.copyWithin(first + initialized * 128, first, first + n * 128);
        initialized += n;
    }
    serviceScene();
}
export function textScenePacket(result, previous, element, props) {
    serviceScene();
    const record = result.textRecords.get(element),
        text = props.text;
    if (!record) return null;
    if (
        packSceneLines &&
        record.packed &&
        record.count > 1 &&
        record.count <= 32 &&
        record.capacity <= 4097 &&
        text.length < record.capacity &&
        packSceneLines(
            previous,
            record.index,
            record.count,
            record.start,
            record.capacity - 1,
            text,
            true,
        )
    ) {
        // The read-only query proves ASCII, exact LF count and owned capacity.
        // Encode directly into independently owned storage; Unicode and count
        // changes keep the full UTF-8/relocation path without a discarded copy.
        serviceScene();
        const packet = new Uint32Array(previous.length);
        copySceneBytes(
            previous.buffer,
            packet.buffer,
            previous.byteOffset,
            previous.byteLength,
            0,
        );
        packSceneLines(
            packet,
            record.index,
            record.count,
            record.start,
            record.capacity - 1,
            text,
        );
        packet[12] = 1;
        return { packet, scene: result };
    }
    // A candidate always owns its bytes; earlier recordings and their metadata
    // remain immutable even when native recording fails.
    const encoded = sceneEncoder.encode(text);
    serviceScene();
    if (
        record.count === 1 &&
        !text.includes("\n") &&
        encoded.length + 1 <= record.capacity &&
        record.capacity - encoded.length - 1 <= 4096
    ) {
        // Keep the whole-packet bulk copy. A typed-source constructor reaches
        // Array.from and per-word conversion on the compiled runtime.
        const packet = new Uint32Array(previous.length),
            raw = new Uint8Array(packet.buffer),
            offset = record.start;
        copySceneBytes(
            previous.buffer,
            packet.buffer,
            previous.byteOffset,
            previous.byteLength,
            0,
        );
        copySceneBytes(
            encoded.buffer,
            packet.buffer,
            encoded.byteOffset,
            encoded.length,
            offset,
        );
        raw[offset + encoded.length] = 0;
        packet[12] = 1;
        return { packet, scene: result };
    }
    if (
        record.count === 1 &&
        encoded.length <= 32 &&
        encoded.length + 1 > record.capacity &&
        !text.includes("\n")
    ) {
        // The first short status often outgrows its compact initial slot. Put
        // its owned span at the end instead of relocating every other command.
        // Unused old bytes remain charged to the cap; normal compaction below
        // still falls back to a fresh scene before rejecting a fitting edit.
        const old = new Uint8Array(previous.buffer),
            word = 160 + record.index * 32,
            fontStart = record.start + record.capacity,
            start = result.bytes,
            capacity = encoded.length + 1 + 64,
            end = start + capacity + record.end - fontStart;
        if (end > 8388608) return null;
        const packet = new Uint32Array(Math.ceil(end / 4)),
            raw = new Uint8Array(packet.buffer);
        packet.set(previous);
        if (record.end > fontStart)
            raw.set(old.subarray(fontStart, record.end), start + capacity);
        for (let i = 0; i < encoded.length; i++) raw[start + i] = encoded[i];
        raw[start + encoded.length] = 0;
        packet[word + 1] = start;
        const delta = start + capacity - fontStart;
        if (packet[word + 30]) packet[word + 30] += delta;
        if (packet[word + 31]) packet[word + 31] += delta;
        packet[11] = packet.byteLength;
        packet[12] = 1;
        const textRecords = new Map(result.textRecords);
        textRecords.set(element, {
            ...record,
            start,
            end,
            capacity,
            packed: true,
        });
        return { packet, scene: { ...result, textRecords, bytes: end } };
    }
    if (
        record.packed &&
        encoded.length + 1 <= record.capacity &&
        record.capacity - encoded.length - 1 <= 4096
    ) {
        const packet = new Uint32Array(previous.length),
            raw = new Uint8Array(packet.buffer);
        copySceneBytes(
            previous.buffer,
            packet.buffer,
            previous.byteOffset,
            previous.byteLength,
            0,
        );
        copySceneBytes(
            encoded.buffer,
            packet.buffer,
            encoded.byteOffset,
            encoded.length,
            record.start,
        );
        raw[record.start + encoded.length] = 0;
        if (packSceneLines && encoded.length <= 4096 && record.count <= 32) {
            serviceScene();
            const matched = packSceneLines(
                packet,
                record.index,
                record.count,
                record.start,
                encoded.length,
            );
            serviceScene();
            if (matched) {
                packet[12] = 1;
                return { packet, scene: result };
            }
        } else {
            let end = encoded.indexOf(10),
                count = 1;
            // Scan the original encoding while converting only the private copy.
            // Fuse offset packing into this pass; stable byte widths retain their
            // existing pointers. Verify every LF, including the last/empty line:
            // equal total byte lengths do not prove equal separator positions.
            while (end >= 0 && count < record.count) {
                serviceScene();
                const word = 161 + (record.index + count++) * 32,
                    offset = record.start + end + 1;
                raw[record.start + end] = 0;
                if (packet[word] !== offset) packet[word] = offset;
                end = encoded.indexOf(10, end + 1);
            }
            if (end < 0 && count === record.count) {
                packet[12] = 1;
                return { packet, scene: result };
            }
        }
        // Count changes use normal relocation below. Neither the encoding nor
        // the committed packet/metadata was modified by the attempted reuse.
        serviceScene();
    }
    // UTF-8 encodes LF as one byte, never inside another code point. Replacing
    // those separators with NUL yields exactly the separately encoded lines,
    // including empty/trailing lines and replacement of unpaired surrogates.
    const lines = [0];
    let end = encoded.indexOf(10);
    while (end >= 0) {
        serviceScene();
        encoded[end] = 0;
        lines.push(end + 1);
        end = encoded.indexOf(10, end + 1);
    }
    serviceScene();
    if (
        lines.length !== record.count &&
        typeof props.height !== "number" &&
        props.height !== "fill"
    )
        return null;
    const count = previous[10] + lines.length - record.count;
    if (count > 16384)
        throw new RangeError("GUI scene command capacity exceeded");
    const old = new Uint8Array(previous.buffer);
    serviceScene();
    const at = 640 + record.index * 128,
        y = new Float64Array(previous.buffer, at, 16)[2],
        after = at + record.count * 128,
        recordDelta = (lines.length - record.count) * 128;
    serviceScene();
    const family = previous[160 + record.index * 32 + 30],
        font = previous[160 + record.index * 32 + 31],
        familyLength = family ? old.indexOf(0, family) + 1 - family : 0,
        fontLength = font ? old.indexOf(0, font) + 1 - font : 0,
        start = record.start + recordDelta,
        // At most 4 KiB of spare payload per edited element. Small labels get
        // 64 bytes; longer logs get 25%. Full serialization stays compact.
        capacity =
            encoded.length +
            1 +
            Math.min(4096, Math.max(64, Math.ceil((encoded.length + 1) / 4))),
        familyAt = start + capacity,
        fontAt = familyAt + familyLength,
        finish = fontAt + fontLength,
        stringDelta = finish - start - (record.end - record.start),
        bytes = result.bytes + recordDelta + stringDelta;
    // Discard all reservations through a fresh compact serialization before
    // enforcing the cap. An update which fits fresh must also fit retained.
    if (bytes > 8388608) return null;
    serviceScene();
    const packet = new Uint32Array(Math.ceil(bytes / 4));
    serviceScene();
    const raw = new Uint8Array(packet.buffer),
        // The private x64 packet owns an aligned, fixed command range. These
        // views represent its existing little-endian scalar/offset fields.
        scalars = new Float64Array(packet.buffer, at, lines.length * 16);
    serviceScene();
    // Header/prefix and kept records have zero shift. Remaining records and
    // earlier strings share recordDelta, so each pair is one contiguous copy.
    const kept = Math.min(record.count, lines.length);
    copySceneRange(raw, previous.buffer, 0, at + kept * 128, 0);
    copySceneRange(
        raw,
        previous.buffer,
        after,
        record.start,
        after + recordDelta,
    );
    copySceneRange(raw, previous.buffer, record.end, result.bytes, finish);
    // Normalize kept font pointers before seeding the added records. A fresh
    // full scene can have distinct per-line strings; a packed scene shares
    // them. Replication carries the normalized pair to every new line.
    for (let i = 0; i < kept; i++) {
        serviceScene();
        const word = 160 + (record.index + i) * 32;
        packet[word + 30] = family ? familyAt : 0;
        packet[word + 31] = font ? fontAt : 0;
    }
    if (lines.length > kept) {
        const first = at + kept * 128;
        serviceScene();
        raw.copyWithin(first, at, at + 128);
        repeatSceneRecords(raw, first, lines.length - kept);
    }
    // Full serialization gives each text element an owned contiguous string
    // span. Only its new lines share font strings, inside that same span. Thus
    // unrelated pointers lie entirely before or after the replaced strings.
    const relocate = (offset) =>
        offset
            ? offset + recordDelta + (offset >= record.end ? stringDelta : 0)
            : 0;
    const stringRanges = [];
    for (const range of result.stringRanges) {
        serviceScene();
        if (range.index === record.index) {
            stringRanges.push({ index: range.index, count: lines.length });
            continue;
        }
        const index =
            range.index +
            (range.index > record.index ? lines.length - record.count : 0);
        stringRanges.push({ index, count: range.count });
        for (let i = 0; i < range.count; i++) {
            serviceScene();
            const word = 160 + (index + i) * 32;
            packet[word + 1] = relocate(packet[word + 1]);
            packet[word + 30] = relocate(packet[word + 30]);
            packet[word + 31] = relocate(packet[word + 31]);
        }
    }
    for (let i = 0; i < lines.length; i++) {
        serviceScene();
        const word = 160 + (record.index + i) * 32;
        scalars[i * 16 + 2] = y + i * props.lineHeight;
        packet[word + 1] = start + lines[i];
    }
    serviceScene();
    raw.set(encoded, start);
    serviceScene();
    raw[start + encoded.length] = 0;
    copySceneRange(
        raw,
        previous.buffer,
        family,
        family + familyLength,
        familyAt,
    );
    copySceneRange(raw, previous.buffer, font, font + fontLength, fontAt);
    const textRecords = new Map();
    for (const [key, span] of result.textRecords) {
        serviceScene();
        textRecords.set(
            key,
            key === element
                ? {
                      ...span,
                      after: span.after + lines.length - record.count,
                      index: record.index,
                      count: lines.length,
                      start,
                      end: finish,
                      capacity,
                      packed: true,
                  }
                : {
                      ...span,
                      first:
                          span.first > record.index
                              ? span.first + lines.length - record.count
                              : span.first,
                      after:
                          span.after > record.index
                              ? span.after + lines.length - record.count
                              : span.after,
                      index:
                          span.index > record.index
                              ? span.index + lines.length - record.count
                              : span.index,
                      start: relocate(span.start),
                      end: relocate(span.end),
                  },
        );
    }
    packet[10] = count;
    packet[11] = packet.byteLength;
    // Private scene ABI: recording only; retain all committed GTK controls.
    packet[12] = 1;
    serviceScene();
    return { packet, scene: { ...result, textRecords, stringRanges, bytes } };
}
