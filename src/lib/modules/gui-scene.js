// This packet is borrowed only while the runtime builds a Cairo recording.
// Cairo owns all paths, glyphs and image references after the synchronous call.
const sceneEncoder = new TextEncoder();
function assetPath(value) {
    if (!value || value[0] === "/") return value;
    const executable = process.execPath;
    return executable.slice(0, executable.lastIndexOf("/") + 1) + value;
}
export function scenePacket(result, session) {
    for (const c of result.controls || []) result.commands.push(c);
    const recordsEnd = 640 + result.commands.length * 128;
    let bytes = recordsEnd;
    const strings = [];
    for (const c of result.commands) {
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
        const c = result.commands[i],
            start = 640 + i * 128;
        view.setUint32(start, c.op, true);
        view.setUint32(start + 4, c.offsets[0], true);
        view.setUint32(start + 120, c.offsets[1], true);
        view.setUint32(start + 124, c.offsets[2], true);
        scalars.set(c.args, i * 16 + 1);
    }
    for (const s of strings) raw.set(s.encoded, s.offset);
    return packet;
}
