import { state } from "nona:internal/gui-elements";
import { serviceScene, sceneClip } from "nona:internal/gui-scene";

const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
function extent(element, axis, available) {
    serviceScene();
    const s = state(element),
        p = s.props,
        name = axis === 0 ? "width" : "height";
    const before = p.padding[axis === 0 ? 3 : 0],
        after = p.padding[axis === 0 ? 1 : 2];
    let value = p[name];
    if (value === "fill") value = available;
    else if (typeof value !== "number") {
        if (["button", "entry", "toggle"].includes(s.kind))
            value =
                axis === 0
                    ? Math.min(available, s.kind === "entry" ? 240 : 120)
                    : 36;
        else if (s.kind === "text")
            value =
                axis === 0
                    ? Math.max(0, available - before - after)
                    : p.text.split("\n").length * p.lineHeight;
        else if (s.kind === "image" || s.kind === "drawing") value = 0;
        else {
            const along =
                (axis === 0 && s.kind === "row") ||
                (axis === 1 && s.kind === "column");
            value = 0;
            for (const child of s.children) {
                const n = extent(
                    child,
                    axis,
                    Math.max(0, available - before - after),
                );
                value = along ? value + n : Math.max(value, n);
            }
            if (along) value += Math.max(0, s.children.length - 1) * p.gap;
        }
        value += before + after;
    }
    return clamp(
        value,
        p[axis === 0 ? "minWidth" : "minHeight"],
        p[axis === 0 ? "maxWidth" : "maxHeight"],
    );
}
function rgba(value) {
    return [
        parseInt(value.slice(1, 3), 16) / 255,
        parseInt(value.slice(3, 5), 16) / 255,
        parseInt(value.slice(5, 7), 16) / 255,
        value.length === 9 ? parseInt(value.slice(7, 9), 16) / 255 : 1,
    ];
}
export function scene(root, width, height, retained = null, previous = null) {
    const commands = [],
        bounds = [];
    const clips = new Map(),
        textRecords = new Map(),
        scrollRecords = new Map(),
        structure = new Map();
    let count = 0;
    const packet = retained ? new Uint32Array(previous.length) : null;
    if (packet) packet.set(previous);
    const scalars = packet
        ? new Float64Array(packet.buffer, 640, previous[10] * 16)
        : null;
    // Only the native geometry-event path supplies a retained scene: every
    // content/tree transaction has already committed or rolled back. Check the
    // exact tree identity as well; no geometry is reused from the old viewport.
    const mismatch = {};
    const push = (op, args = [], text = "", family = "", font = "") => {
        serviceScene();
        if (count >= 16384)
            throw new RangeError("GUI scene command capacity exceeded");
        if (packet) {
            const word = 160 + count * 32;
            if (previous[word] !== op) throw mismatch;
            const n = op === 9 ? 2 : op === 8 ? 4 : Math.min(4, args.length);
            for (let j = 0; j < n; j++) scalars[1 + count * 16 + j] = args[j];
            count++;
            return;
        }
        const command = { op, args, text, family, font };
        commands.push(command);
        count++;
        return command;
    };
    const visit = (element, x, y, w, h, inheritedClip) => {
        const s = state(element),
            p = s.props;
        if (retained && retained.structure.get(element) !== s.children)
            throw mismatch;
        structure.set(element, s.children);
        x += p.x;
        y += p.y;
        let clip = inheritedClip;
        if (p.clip || p.scroll) clip = sceneClip(clip, x, y, w, h);
        clips.set(element, clip);
        const frame = { element, x, y, width: w, height: h },
            first = count;
        bounds.push(frame);
        push(1);
        if (p.background !== "#00000000")
            push(4, [
                x,
                y,
                w,
                h,
                p.radius,
                ...(packet ? [] : rgba(p.background)),
            ]);
        if (p.borderWidth)
            push(5, [
                x,
                y,
                w,
                h,
                p.radius,
                p.borderWidth,
                ...(packet ? [] : rgba(p.borderColor)),
            ]);
        if (
            p.clip ||
            p.scroll ||
            s.kind === "drawing" ||
            s.kind === "image" ||
            s.kind === "text"
        )
            push(3, [x, y, w, h, p.radius]);
        const cx = x + p.padding[3],
            cy = y + p.padding[0];
        const cw = Math.max(0, w - p.padding[1] - p.padding[3]),
            ch = Math.max(0, h - p.padding[0] - p.padding[2]);
        if (s.kind === "text") {
            if (packet) {
                const old = retained.textRecords.get(element),
                    index = count;
                if (!old || old.index !== index) throw mismatch;
                for (let i = 0; i < old.count; i++) {
                    serviceScene();
                    const at = 1 + (index + i) * 16;
                    scalars[at] = cx;
                    scalars[at + 1] = cy + i * p.lineHeight;
                    scalars[at + 2] = cw;
                    scalars[at + 3] = ch;
                }
                count += old.count;
                textRecords.set(element, {
                    ...old,
                    first,
                    bounds: frame,
                    clip,
                    inheritedClip,
                    props: p,
                });
            } else {
                const lines = p.text.split("\n"),
                    color = rgba(p.color),
                    records = [];
                textRecords.set(element, {
                    index: count,
                    records,
                    first,
                    bounds: frame,
                    clip,
                    inheritedClip,
                    props: p,
                });
                for (let i = 0; i < lines.length; i++)
                    records.push(
                        push(
                            6,
                            [
                                cx,
                                cy + i * p.lineHeight,
                                cw,
                                ch,
                                p.fontSize,
                                p.lineHeight,
                                p.fontWeight,
                                ...color,
                            ],
                            lines[i],
                            p.fontFamily,
                            p.font || "",
                        ),
                    );
            }
        }
        if (s.kind === "image" && p.src)
            push(
                7,
                [
                    cx,
                    cy,
                    cw,
                    ch,
                    ["contain", "cover", "stretch"].indexOf(p.imageFit),
                ],
                p.src,
            );
        if (s.kind === "drawing")
            for (const d of p.commands) {
                if (d.op === "line")
                    push(8, [
                        cx + d.x1,
                        cy + d.y1,
                        cx + d.x2,
                        cy + d.y2,
                        d.lineWidth,
                        ...(packet ? [] : rgba(d.color)),
                    ]);
                else if (d.op === "circle")
                    push(9, [
                        cx + d.x,
                        cy + d.y,
                        d.radius,
                        ...(packet ? [] : rgba(d.color)),
                    ]);
                else
                    push(d.op === "fillRect" ? 4 : 5, [
                        cx + d.x,
                        cy + d.y,
                        d.width,
                        d.height,
                        d.radius,
                        ...(d.op === "strokeRect" ? [d.lineWidth] : []),
                        ...(packet ? [] : rgba(d.color)),
                    ]);
            }
        const row = s.kind === "row",
            column = s.kind === "column";
        let used = Math.max(0, s.children.length - 1) * p.gap,
            fills = 0;
        const sizes = [];
        for (const child of s.children) {
            const q = state(child).props;
            // Main-axis fill is assigned below; cross-axis stretch supersedes
            // intrinsic size. Do not recursively measure values we discard.
            const sw =
                    row && q.width === "fill"
                        ? 0
                        : !row &&
                            p.align === "stretch" &&
                            (q.width === undefined || q.width === "auto")
                          ? clamp(cw, q.minWidth, q.maxWidth)
                          : extent(child, 0, cw),
                sh =
                    column && q.height === "fill"
                        ? 0
                        : !column &&
                            p.align === "stretch" &&
                            (q.height === undefined || q.height === "auto")
                          ? clamp(ch, q.minHeight, q.maxHeight)
                          : extent(child, 1, ch);
            sizes.push([sw, sh]);
            if (row || column) {
                if (q[row ? "width" : "height"] === "fill") fills++;
                else used += row ? sw : sh;
            }
        }
        if (fills)
            for (let i = 0; i < s.children.length; i++) {
                const q = state(s.children[i]).props,
                    axis = row ? 0 : 1;
                if (q[row ? "width" : "height"] === "fill") {
                    sizes[i][axis] = clamp(
                        Math.max(0, (row ? cw : ch) - used) / fills,
                        q[row ? "minWidth" : "minHeight"],
                        q[row ? "maxWidth" : "maxHeight"],
                    );
                }
            }
        let total = Math.max(0, s.children.length - 1) * p.gap;
        for (const size of sizes) total += size[row ? 0 : 1];
        const remaining = Math.max(0, (row ? cw : ch) - total);
        let cursor =
            p.justify === "center"
                ? remaining / 2
                : p.justify === "end"
                  ? remaining
                  : 0;
        for (let i = 0; i < s.children.length; i++) {
            const child = s.children[i],
                q = state(child).props;
            let sw = sizes[i][0],
                sh = sizes[i][1];
            let dx =
                p.align === "center"
                    ? Math.max(0, cw - sw) / 2
                    : p.align === "end"
                      ? Math.max(0, cw - sw)
                      : 0;
            let dy =
                p.align === "center"
                    ? Math.max(0, ch - sh) / 2
                    : p.align === "end"
                      ? Math.max(0, ch - sh)
                      : 0;
            if (row) dx = cursor;
            if (column) dy = cursor;
            visit(
                child,
                cx + dx - (p.scroll ? p.scrollX : 0),
                cy + dy - (p.scroll ? p.scrollY : 0),
                sw,
                sh,
                clip,
            );
            const text = textRecords.get(child);
            if (text) {
                // Preserve the operations used by full layout, rather than
                // adding deltas to rounded coordinates on successive scrolls.
                text.originX = cx + dx;
                text.originY = cy + dy;
            }
            cursor += (row ? sw : sh) + p.gap;
        }
        push(2);
        const text = textRecords.get(element);
        if (text) text.after = count;
        // Only leaf text paint can move without native control reconciliation
        // or recomputing descendants' layout/clips. All other shapes fall back.
        if (
            p.scroll &&
            s.children.length &&
            s.children.every((child) => {
                const c = state(child);
                return c.kind === "text" && c.children.length === 0;
            })
        )
            scrollRecords.set(element, {
                children: s.children.slice(),
            });
    };
    try {
        if (root) {
            const p = state(root).props;
            visit(
                root,
                0,
                0,
                clamp(
                    typeof p.width === "number" ? p.width : width,
                    p.minWidth,
                    p.maxWidth,
                ),
                clamp(
                    typeof p.height === "number" ? p.height : height,
                    p.minHeight,
                    p.maxHeight,
                ),
                { x: 0, y: 0, width, height },
            );
        }
        if (
            retained &&
            (structure.size !== retained.structure.size ||
                count !== previous[10] - retained.controlCount)
        )
            return null;
    } catch (error) {
        if (error === mismatch) return null;
        throw error;
    }
    return {
        commands,
        bounds,
        clips,
        textRecords,
        scrollRecords,
        structure,
        drawCount: count,
        packet,
    };
}
export function publishBounds(result) {
    for (const b of result.bounds)
        state(b.element).bounds = {
            x: b.x,
            y: b.y,
            width: b.width,
            height: b.height,
        };
}
// Cover a logical rectangle with integer device pixels, including negative origins.
export function deviceBounds(bounds, scale) {
    if (
        typeof scale !== "number" ||
        !Number.isFinite(scale) ||
        scale <= 0 ||
        scale > 16
    )
        throw new RangeError("Invalid GUI scale");
    const x = Math.floor(bounds.x * scale),
        y = Math.floor(bounds.y * scale);
    return {
        x,
        y,
        width: Math.ceil((bounds.x + bounds.width) * scale) - x,
        height: Math.ceil((bounds.y + bounds.height) * scale) - y,
    };
}
