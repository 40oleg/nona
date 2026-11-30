// This packet is borrowed only while the runtime builds a Cairo recording.
// Cairo owns all paths, glyphs and image references after the synchronous call.
const sceneEncoder = new TextEncoder();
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
function assetPath(value) {
    if (!value || value[0] === "/") return value;
    const executable = process.execPath;
    return executable.slice(0, executable.lastIndexOf("/") + 1) + value;
}
export function scenePacket(result, session) {
    serviceScene();
    for (const c of result.controls || []) result.commands.push(c);
    const recordsEnd = 640 + result.commands.length * 128;
    let bytes = recordsEnd;
    const strings = [],
        encodings = new Map();
    for (const c of result.commands) {
        serviceScene();
        if (c.op !== 6 && !c.text && !c.family && !c.font) {
            c.offsets = noSceneStrings;
            continue;
        }
        const values = [
            c.op === 7 ? assetPath(c.text) : c.text,
            c.family,
            assetPath(c.font),
        ];
        const offsets = [];
        for (const value of values) {
            if (!value && !(c.op === 6 && offsets.length === 0)) {
                offsets.push(0);
                continue;
            }
            let encoded = encodings.get(value);
            if (!encoded) {
                encoded = sceneEncoder.encode(value);
                encodings.set(value, encoded);
            }
            if (c.op === 6 && offsets.length === 0)
                c.textCapacity = encoded.length + 1;
            offsets.push(bytes);
            strings.push({ offset: bytes, encoded });
            bytes += encoded.length + 1;
        }
        c.offsets = offsets;
        if (c.op === 6) c.stringsEnd = bytes;
    }
    if (bytes > 8388608) throw new RangeError("GUI scene exceeds 8 MiB");
    const packet = new Uint32Array(Math.ceil(bytes / 4));
    packet[0] = 6;
    packet[1] = session.slot;
    packet[2] = session.generation;
    packet[10] = result.commands.length;
    packet[11] = packet.byteLength;
    const view = new DataView(packet.buffer),
        raw = new Uint8Array(packet.buffer),
        // The private backend is little-endian x64. Bulk native copying avoids
        // a JS loop/forced collection for every scalar in every redraw.
        scalars = new Float64Array(
            packet.buffer,
            640,
            result.commands.length * 16,
        );
    for (let i = 0; i < result.commands.length; i++) {
        serviceScene();
        const c = result.commands[i],
            start = 640 + i * 128;
        view.setUint32(start, c.op, true);
        view.setUint32(start + 4, c.offsets[0], true);
        view.setUint32(start + 120, c.offsets[1], true);
        view.setUint32(start + 124, c.offsets[2], true);
        scalars.set(c.args, i * 16 + 1);
    }
    for (const s of strings) {
        serviceScene();
        raw.set(s.encoded, s.offset);
    }
    const textRecords = new Map();
    for (const [element, text] of result.textRecords) {
        serviceScene();
        const records = text.records;
        const first = records[0],
            last = records[records.length - 1];
        textRecords.set(element, {
            index: text.index,
            count: records.length,
            start: first.offsets[0],
            end: last.stringsEnd,
            capacity: first.textCapacity,
        });
    }
    // Layout commands are construction-only. Retain packet spans, not a second
    // mutable command tree which would become stale after a paint transaction.
    return { packet, scene: { textRecords, bytes } };
}

// Text width uses available width. Intrinsic height depends on the line count;
// numeric/fill heights do not. Keep separate per-line Pango draws and the exact
// saved/clipped command order, replacing only this element's packet spans.
export function textScenePacket(result, previous, element, props) {
    serviceScene();
    const record = result.textRecords.get(element),
        text = props.text;
    if (!record) return null;
    // The common label redraw needs neither a line array nor a map callback.
    // Keep native UTF-8 encoding and a fresh candidate: the committed packet
    // must remain unchanged if recording fails.
    const encoded = sceneEncoder.encode(text);
    if (
        record.count === 1 &&
        !text.includes("\n") &&
        encoded.length + 1 <= record.capacity
    ) {
        // Keep the whole-packet bulk copy. A typed-source constructor reaches
        // Array.from and per-word conversion on the compiled runtime.
        const packet = new Uint32Array(previous.length),
            raw = new Uint8Array(packet.buffer),
            offset = record.start;
        packet.set(previous);
        // Only label writes bypass the general setter's preparation. Bound
        // scalar stores to 32 UTF-8 bytes; longer strings retain bulk copying.
        if (encoded.length <= 32) {
            for (let i = 0; i < encoded.length; i++)
                raw[offset + i] = encoded[i];
        } else raw.set(encoded, offset);
        raw[offset + encoded.length] = 0;
        packet[12] = 1;
        return { packet, scene: result };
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
    if (
        lines.length !== record.count &&
        typeof props.height !== "number" &&
        props.height !== "fill"
    )
        return null;
    const count = previous[10] + lines.length - record.count;
    if (count > 16384)
        throw new RangeError("GUI scene command capacity exceeded");
    const old = new Uint8Array(previous.buffer),
        oldView = new DataView(previous.buffer),
        at = 640 + record.index * 128,
        template = old.subarray(at, at + 128),
        y = oldView.getFloat64(at + 16, true),
        after = at + record.count * 128,
        recordDelta = (lines.length - record.count) * 128,
        recordsEnd = 640 + previous[10] * 128;
    const family = oldView.getUint32(at + 120, true),
        font = oldView.getUint32(at + 124, true),
        familyBytes = family
            ? old.subarray(family, old.indexOf(0, family) + 1)
            : old.subarray(0, 0),
        fontBytes = font
            ? old.subarray(font, old.indexOf(0, font) + 1)
            : old.subarray(0, 0),
        start = record.start + recordDelta,
        familyAt = start + encoded.length + 1,
        fontAt = familyAt + familyBytes.length,
        finish = fontAt + fontBytes.length,
        stringDelta = finish - start - (record.end - record.start),
        bytes = result.bytes + recordDelta + stringDelta;
    if (bytes > 8388608) throw new RangeError("GUI scene exceeds 8 MiB");
    const packet = new Uint32Array(Math.ceil(bytes / 4)),
        raw = new Uint8Array(packet.buffer),
        view = new DataView(packet.buffer);
    raw.set(old.subarray(0, at));
    raw.set(old.subarray(after, recordsEnd), after + recordDelta);
    raw.set(old.subarray(recordsEnd, record.start), recordsEnd + recordDelta);
    raw.set(old.subarray(record.end, result.bytes), finish);
    // Full serialization gives each text element an owned contiguous string
    // span. Only its new lines share font strings, inside that same span. Thus
    // unrelated pointers lie entirely before or after the replaced strings.
    const relocate = (offset) =>
        offset
            ? offset + recordDelta + (offset >= record.end ? stringDelta : 0)
            : 0;
    for (let i = 0; i < count; i++) {
        serviceScene();
        if (i >= record.index && i < record.index + lines.length) continue;
        const word = 160 + i * 32;
        packet[word + 1] = relocate(packet[word + 1]);
        packet[word + 30] = relocate(packet[word + 30]);
        packet[word + 31] = relocate(packet[word + 31]);
    }
    for (let i = 0; i < lines.length; i++) {
        serviceScene();
        const target = at + i * 128;
        raw.set(template, target);
        view.setFloat64(target + 16, y + i * props.lineHeight, true);
        view.setUint32(target + 4, start + lines[i], true);
        view.setUint32(target + 120, family ? familyAt : 0, true);
        view.setUint32(target + 124, font ? fontAt : 0, true);
    }
    raw.set(encoded, start);
    raw.set(familyBytes, familyAt);
    raw.set(fontBytes, fontAt);
    const textRecords = new Map();
    for (const [key, span] of result.textRecords) {
        serviceScene();
        textRecords.set(
            key,
            key === element
                ? {
                      index: record.index,
                      count: lines.length,
                      start,
                      end: finish,
                      capacity:
                          lines[1] === undefined
                              ? encoded.length + 1
                              : lines[1],
                  }
                : {
                      ...span,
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
    return { packet, scene: { textRecords, bytes } };
}
