// This packet is borrowed only while the runtime builds a Cairo recording.
// Cairo owns all paths, glyphs and image references after the synchronous call.
const sceneEncoder = new TextEncoder();
const sceneNative = __nonaGui;
const sceneNow = performance.now.bind(performance);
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
    const strings = [];
    for (const c of result.commands) {
        serviceScene();
        const values = [
            c.op === 7 ? assetPath(c.text) : c.text,
            c.family,
            assetPath(c.font),
        ];
        const offsets = [];
        for (const value of values) {
            if (!value) {
                offsets.push(0);
                continue;
            }
            const encoded = sceneEncoder.encode(value);
            if (c.op === 6 && offsets.length === 0)
                c.textCapacity = encoded.length + 1;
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
    return packet;
}

// Text width uses the available layout width; only the number of lines affects
// intrinsic height. Reuse geometry only while that count and UTF-8 storage fit.
// The copy remains a candidate until native recording succeeds (rollback).
export function textScenePacket(result, previous, element, text) {
    serviceScene();
    const records = result.textRecords.get(element);
    if (!records) return null;
    // The common label redraw needs neither a line array nor a map callback.
    // Keep native UTF-8 encoding and a fresh candidate: the committed packet
    // must remain unchanged if recording fails.
    if (records.length === 1 && !text.includes("\n")) {
        const record = records[0],
            encoded = sceneEncoder.encode(text);
        if (!record.textCapacity || encoded.length + 1 > record.textCapacity)
            return null;
        const packet = new Uint32Array(previous.length),
            raw = new Uint8Array(packet.buffer),
            offset = record.offsets[0];
        packet.set(previous);
        raw.set(encoded, offset);
        raw[offset + encoded.length] = 0;
        packet[12] = 1;
        return packet;
    }
    const lines = text.split("\n");
    if (records.length !== lines.length) return null;
    const encoded = lines.map((line) => {
        serviceScene();
        return sceneEncoder.encode(line);
    });
    for (let i = 0; i < records.length; i++) {
        serviceScene();
        if (
            !records[i].textCapacity ||
            encoded[i].length + 1 > records[i].textCapacity
        )
            return null;
    }
    const packet = new Uint32Array(previous.length),
        raw = new Uint8Array(packet.buffer);
    // Construction from an iterable walks every scalar; set copies in native
    // code, keeping forced-collection work independent of the packet length.
    packet.set(previous);
    for (let i = 0; i < records.length; i++) {
        serviceScene();
        const offset = records[i].offsets[0];
        raw.set(encoded[i], offset);
        raw[offset + encoded[i].length] = 0;
    }
    // Private scene ABI: recording only; retain all committed GTK controls.
    packet[12] = 1;
    return packet;
}
