import { state } from "nona:internal/gui-elements";
import {
    serviceScene,
    sceneClip,
    sceneAssetBase,
} from "nona:internal/gui-scene";

const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
function extent(s, axis, available) {
    const p = s.props,
        name = axis === 0 ? "width" : "height";
    let value = p[name];
    if (typeof value === "number" || value === "fill")
        return clamp(
            value === "fill" ? available : value,
            p[axis === 0 ? "minWidth" : "minHeight"],
            p[axis === 0 ? "maxWidth" : "maxHeight"],
        );
    serviceScene();
    // Validated padding is a frozen array with descriptor-backed indices.
    // String keys avoid allocating numeric property names in its native lookup.
    const before = p.padding[axis === 0 ? "3" : "0"],
        after = p.padding[axis === 0 ? "1" : "2"];
    if (s.kind === "button" || s.kind === "entry" || s.kind === "toggle")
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
        for (let i = 0; i < s.children.length; i++) {
            serviceScene();
            const n = extent(
                state(s.children[i]),
                axis,
                Math.max(0, available - before - after),
            );
            value = along ? value + n : Math.max(value, n);
        }
        if (along) value += Math.max(0, s.children.length - 1) * p.gap;
    }
    value += before + after;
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

// A normal render establishes these rules from private validated state. Fold
// only extents independent of available space, retaining the original operation
// order (including padding and clamps) in every variable rule. Text-only edits
// can change line count only when height is numeric/fill; native control edits
// do not affect intrinsic sizing. Other property/tree edits build a new plan.
function measureRule(s, children, axis, lines) {
    const p = s.props,
        value = p[axis === 0 ? "width" : "height"],
        min = p[axis === 0 ? "minWidth" : "minHeight"],
        max = p[axis === 0 ? "maxWidth" : "maxHeight"];
    if (typeof value === "number") return clamp(value, min, max);
    if (value === "fill") return (available) => clamp(available, min, max);
    const before = p.padding[axis === 0 ? "3" : "0"],
        after = p.padding[axis === 0 ? "1" : "2"];
    if (s.kind === "button" || s.kind === "entry" || s.kind === "toggle") {
        if (axis === 1) return clamp(36 + (before + after), min, max);
        const limit = s.kind === "entry" ? 240 : 120;
        return (available) =>
            clamp(Math.min(available, limit) + (before + after), min, max);
    }
    if (s.kind === "text")
        return axis === 0
            ? (available) =>
                  clamp(
                      Math.max(0, available - before - after) +
                          (before + after),
                      min,
                      max,
                  )
            : clamp(lines * p.lineHeight + (before + after), min, max);
    if (s.kind === "image" || s.kind === "drawing")
        return clamp(0 + (before + after), min, max);
    let variable = false;
    const rules = children.map((c) => {
            serviceScene();
            const rule = axis === 0 ? c.width : c.height;
            if (typeof rule !== "number") variable = true;
            return rule;
        }),
        along =
            (axis === 0 && s.kind === "row") ||
            (axis === 1 && s.kind === "column"),
        gap = Math.max(0, children.length - 1) * p.gap;
    const evaluate = (available) => {
        let size = 0;
        for (let i = 0; i < rules.length; i++) {
            serviceScene();
            const rule = rules[i],
                n =
                    typeof rule === "number"
                        ? rule
                        : rule(Math.max(0, available - before - after));
            size = along ? size + n : Math.max(size, n);
        }
        if (along) size += gap;
        return clamp(size + (before + after), min, max);
    };
    return variable ? evaluate : evaluate(0);
}

// Cache the normal layout's exact size/offset pairs. An axis independent of
// available space needs no new sizing/cursor traversal; otherwise evaluate its
// rules only when that available dimension changes. Never update the cache in
// a candidate: earlier scenes and failed transactions retain their own data.
function placementRule(s, children, axis, initial, available) {
    const p = s.props,
        along = axis === 0 ? s.kind === "row" : s.kind === "column",
        name = axis === 0 ? "width" : "height",
        minName = axis === 0 ? "minWidth" : "minHeight",
        maxName = axis === 0 ? "maxWidth" : "maxHeight",
        gap = Math.max(0, children.length - 1) * p.gap;
    let fills = 0,
        variable = along
            ? p.justify !== "start"
            : p.align === "center" || p.align === "end";
    const rules = children.map((c) => {
        serviceScene();
        const q = c.s.props;
        if (along && q[name] === "fill") {
            fills++;
            variable = true;
            return null;
        }
        const rule =
            !along &&
            p.align === "stretch" &&
            (q[name] === undefined || q[name] === "auto")
                ? (n) => clamp(n, q[minName], q[maxName])
                : axis === 0
                  ? c.width
                  : c.height;
        if (typeof rule !== "number") variable = true;
        return rule;
    });
    if (!variable) return () => initial;
    if (!fills && (!along || p.justify === "start"))
        return (space) => {
            if (space === available) return initial;
            const values = [];
            let cursor = 0;
            for (let i = 0; i < rules.length; i++) {
                serviceScene();
                const rule = rules[i],
                    size = typeof rule === "number" ? rule : rule(space),
                    offset = along
                        ? cursor
                        : p.align === "center"
                          ? Math.max(0, space - size) / 2
                          : p.align === "end"
                            ? Math.max(0, space - size)
                            : 0;
                values.push(size, offset);
                if (along) cursor += size + p.gap;
            }
            return values;
        };
    return (space) => {
        if (space === available) return initial;
        const values = [];
        let used = gap;
        for (let i = 0; i < rules.length; i++) {
            serviceScene();
            const rule = rules[i],
                n =
                    rule === null
                        ? 0
                        : typeof rule === "number"
                          ? rule
                          : rule(space);
            values.push(n, 0);
            if (along && rule !== null) used += n;
        }
        if (fills)
            for (let i = 0; i < rules.length; i++) {
                serviceScene();
                if (rules[i] === null) {
                    const q = children[i].s.props;
                    values[i * 2] = clamp(
                        Math.max(0, space - used) / fills,
                        q[minName],
                        q[maxName],
                    );
                }
            }
        let cursor = 0;
        if (along && p.justify !== "start") {
            let total = gap;
            for (let i = 0; i < rules.length; i++) {
                serviceScene();
                total += values[i * 2];
            }
            const remaining = Math.max(0, space - total);
            cursor = p.justify === "center" ? remaining / 2 : remaining;
        }
        for (let i = 0; i < rules.length; i++) {
            serviceScene();
            const size = values[i * 2];
            values[i * 2 + 1] = along
                ? cursor
                : p.align === "center"
                  ? Math.max(0, space - size) / 2
                  : p.align === "end"
                    ? Math.max(0, space - size)
                    : 0;
            if (along) cursor += size + p.gap;
        }
        return values;
    };
}
function layoutNode(
    element,
    s,
    reusable,
    children = [],
    xs = [],
    ys = [],
    cw = 0,
    ch = 0,
    lines = 0,
) {
    const p = s.props;
    // Full layout already visits every child for paint and current geometry.
    // Reuse only immutable rules whose exact property snapshot and child rules
    // still match. This cache owns no bounds, packet spans or control state;
    // even a failed candidate may safely retain its independently valid rules.
    if (reusable && s.layout && s.layout.props === p) return s.layout;
    const rects = [];
    if (p.background !== "#00000000") rects.push(4);
    if (p.borderWidth) rects.push(5);
    if (
        p.clip ||
        p.scroll ||
        s.kind === "drawing" ||
        s.kind === "image" ||
        s.kind === "text"
    )
        rects.push(3);
    return (s.layout = {
        element,
        s,
        props: p,
        children,
        rects,
        width: measureRule(s, children, 0, lines),
        height: measureRule(s, children, 1, lines),
        xs: children.length ? placementRule(s, children, 0, xs, cw) : null,
        ys: children.length ? placementRule(s, children, 1, ys, ch) : null,
    });
}

function plannedScene(root, width, height, retained, previous) {
    const plan = retained.layoutPlan;
    if (plan.element !== root) return null;
    const packet = new Uint32Array(previous.length);
    packet.set(previous);
    const scalars = new Float64Array(packet.buffer, 640, previous[10] * 16),
        bounds = [],
        controlBounds = [],
        textRecords = new Map(),
        mismatch = {};
    let count = 0;
    const skip = (op) => {
        if (previous[160 + count++ * 32] !== op) throw mismatch;
    };
    const move = (op, x, y, w, h) => {
        if (previous[160 + count * 32] !== op) throw mismatch;
        const at = 1 + count++ * 16;
        scalars[at] = x;
        scalars[at + 1] = y;
        if (op !== 9) {
            scalars[at + 2] = w;
            scalars[at + 3] = h;
        }
    };
    const visitPlan = (node, x, y, w, h, inheritedClip) => {
        serviceScene();
        const s = node.s,
            p = s.props,
            element = node.element;
        if (retained.structure.get(element) !== s.children) throw mismatch;
        x += p.x;
        y += p.y;
        const clip =
                p.clip || p.scroll
                    ? sceneClip(inheritedClip, x, y, w, h)
                    : inheritedClip,
            frame = { element, x, y, width: w, height: h },
            first = count;
        bounds.push(frame);
        if (s.kind === "button" || s.kind === "entry" || s.kind === "toggle") {
            frame.control = s;
            frame.clip = clip;
            controlBounds.push(frame);
        }
        skip(1);
        for (let i = 0; i < node.rects.length; i++)
            move(node.rects[i], x, y, w, h);
        if (
            !node.children.length &&
            s.kind !== "text" &&
            s.kind !== "image" &&
            s.kind !== "drawing"
        ) {
            skip(2);
            return;
        }
        const cx = x + p.padding["3"],
            cy = y + p.padding["0"],
            cw = Math.max(0, w - p.padding["1"] - p.padding["3"]),
            ch = Math.max(0, h - p.padding["0"] - p.padding["2"]);
        if (s.kind === "text") {
            const old = retained.textRecords.get(element);
            if (!old || old.index !== count || old.first !== first)
                throw mismatch;
            for (let i = 0; i < old.count; i++) {
                serviceScene();
                const at = 1 + count++ * 16;
                scalars[at] = cx;
                scalars[at + 1] = cy + i * p.lineHeight;
                scalars[at + 2] = cw;
                scalars[at + 3] = ch;
            }
            textRecords.set(element, {
                ...old,
                bounds: frame,
                clip,
                inheritedClip,
                props: p,
            });
        }
        if (s.kind === "image" && p.src) move(7, cx, cy, cw, ch);
        if (s.kind === "drawing")
            for (let i = 0; i < p.commands.length; i++) {
                serviceScene();
                const d = p.commands[i];
                if (d.op === "line")
                    move(8, cx + d.x1, cy + d.y1, cx + d.x2, cy + d.y2);
                else if (d.op === "circle") move(9, cx + d.x, cy + d.y);
                else
                    move(
                        d.op === "fillRect" ? 4 : 5,
                        cx + d.x,
                        cy + d.y,
                        d.width,
                        d.height,
                    );
            }
        if (node.children.length) {
            const xs = node.xs(cw),
                ys = node.ys(ch);
            for (let i = 0; i < node.children.length; i++) {
                const child = node.children[i],
                    dx = xs[i * 2 + 1],
                    dy = ys[i * 2 + 1];
                visitPlan(
                    child,
                    cx + dx - (p.scroll ? p.scrollX : 0),
                    cy + dy - (p.scroll ? p.scrollY : 0),
                    xs[i * 2],
                    ys[i * 2],
                    clip,
                );
                const text =
                    child.s.kind === "text" && textRecords.get(child.element);
                if (text) {
                    text.originX = cx + dx;
                    text.originY = cy + dy;
                }
            }
        }
        skip(2);
    };
    try {
        const p = plan.s.props;
        visitPlan(
            plan,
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
        if (
            bounds.length !== retained.structure.size ||
            count !== previous[10] - retained.controlCount
        )
            return null;
    } catch (error) {
        if (error === mismatch) return null;
        throw error;
    }
    return {
        packet,
        bounds,
        controlBounds,
        textRecords,
        drawCount: count,
        scrollRecords: retained.scrollRecords,
        structure: retained.structure,
        layoutPlan: plan,
    };
}
// Reconstruct current record indices from immutable topology and current text
// spans. Retained text may have changed counts/offsets since the plan was made.
// This runs only for full transactions, never on each stdout/text update.
// Every descendant must still have its exact privately owned properties and
// child-array identity. The current scene's successful text/scroll overrides
// are distinct from the immutable overrides archived with the preceding scene.
// Native control input is reconciled separately, using live state and epochs.
function fullSceneSpans(source, assets) {
    const old = source.retained;
    if (
        !old ||
        !old.layoutPlan ||
        !old.bounds ||
        (old.executable !== null && old.executable !== sceneAssetBase(assets))
    )
        return null;
    const entries = [],
        byElement = new Map();
    let count = 0,
        at = 0;
    const visit = (node, inheritedClip) => {
        serviceScene();
        const text = old.textRecords.get(node.element),
            frame = text ? text.bounds : old.bounds[at],
            p = node.props,
            clip =
                p.clip || p.scroll
                    ? sceneClip(
                          inheritedClip,
                          frame.x,
                          frame.y,
                          frame.width,
                          frame.height,
                      )
                    : inheritedClip,
            control =
                frame.control &&
                old.attachments &&
                old.attachments.get(frame.control.id),
            props =
                (source.props && source.props.get(node.element)) ||
                (text ? text.props : control ? control.props : p),
            entry = {
                node,
                frame,
                inheritedClip,
                clip,
                props,
                first: count,
                start: at++,
                after: 0,
                end: 0,
                clean:
                    node.s.props === props &&
                    node.s.children === old.structure.get(node.element),
            };
        entries.push(entry);
        byElement.set(node.element, entry);
        count += 1 + node.rects.length;
        if (text) count += text.count;
        else if (node.s.kind === "image" && p.src) count++;
        else if (node.s.kind === "drawing") count += p.commands.length;
        for (const child of node.children)
            if (!visit(child, clip)) entry.clean = false;
        count++;
        entry.after = count;
        entry.end = at;
        return entry.clean;
    };
    visit(old.layoutPlan, {
        x: 0,
        y: 0,
        width: source.width,
        height: source.height,
    });
    if (
        count !== source.previous[10] - old.controlCount ||
        at !== old.bounds.length
    )
        return null;
    return { entries, byElement };
}
export function scene(
    root,
    width,
    height,
    retained = null,
    previous = null,
    writer = null,
) {
    if (retained && retained.layoutPlan) {
        const result = plannedScene(root, width, height, retained, previous);
        if (result) return result;
    }
    const commands = [],
        bounds = [],
        controlBounds = [];
    const textRecords = new Map(),
        scrollRecords = retained ? retained.scrollRecords : new Map(),
        structure = retained ? retained.structure : new Map();
    const spans = writer && fullSceneSpans(writer, writer.assets);
    let spareSpans;
    const committedProps = writer ? new Map() : null;
    let count = 0,
        elements = 0,
        layoutPlan = null;
    const packet = retained ? new Uint32Array(previous.length) : null;
    if (packet) packet.set(previous);
    const scalars = packet
        ? new Float64Array(packet.buffer, 640, previous[10] * 16)
        : null;
    // Only the native geometry-event path supplies a retained scene: every
    // content/tree transaction has already committed or rolled back. Check the
    // exact tree identity as well; no geometry is reused from the old viewport.
    const mismatch = {};
    const push = (op, args = null, text = "", family = "", font = "") => {
        if (writer) {
            writer.push(op, args, text, family, font);
            count++;
            return;
        }
        serviceScene();
        if (count >= 16384)
            throw new RangeError("GUI scene command capacity exceeded");
        if (packet) {
            const word = 160 + count * 32;
            if (previous[word] !== op) throw mismatch;
            const n = args ? (op === 9 ? 2 : Math.min(4, args.length)) : 0;
            for (let j = 0; j < n; j++) scalars[1 + count * 16 + j] = args[j];
            count++;
            return;
        }
        const command = { op, args: args || [], text, family, font };
        commands.push(command);
        count++;
        return command;
    };
    // Reflow changes at most four coordinates of each proven draw command.
    // Pass scalars directly: even a short array/spread allocates on the AOT path.
    const move = (op, x, y, w, h) => {
        serviceScene();
        if (count >= 16384)
            throw new RangeError("GUI scene command capacity exceeded");
        if (previous[160 + count * 32] !== op) throw mismatch;
        const at = 1 + count++ * 16;
        scalars[at] = x;
        scalars[at + 1] = y;
        if (op !== 9) {
            scalars[at + 2] = w;
            scalars[at + 3] = h;
        }
    };
    const visit = (element, x, y, w, h, inheritedClip, s) => {
        const p = s.props,
            prior = s.layout;
        let reusable = prior && prior.children.length === s.children.length;
        if (retained && retained.structure.get(element) !== s.children)
            throw mismatch;
        if (!retained) structure.set(element, s.children);
        elements++;
        x += p.x;
        y += p.y;
        let clip = inheritedClip;
        if (p.clip || p.scroll) clip = sceneClip(clip, x, y, w, h);
        let source = writer,
            index = spans,
            old = spans && spans.byElement.get(element);
        if ((!old || !old.clean) && writer && writer.spare) {
            if (spareSpans === undefined)
                spareSpans = fullSceneSpans(writer.spare, writer.assets);
            const candidate = spareSpans && spareSpans.byElement.get(element);
            if (candidate && candidate.clean) {
                source = writer.spare;
                index = spareSpans;
                old = candidate;
            }
        }
        if (
            old &&
            old.clean &&
            old.frame.x === x &&
            old.frame.y === y &&
            old.frame.width === w &&
            old.frame.height === h &&
            old.inheritedClip.x === inheritedClip.x &&
            old.inheritedClip.y === inheritedClip.y &&
            old.inheritedClip.width === inheritedClip.width &&
            old.inheritedClip.height === inheritedClip.height
        ) {
            // Geometry and inherited clipping match at the subtree root. With
            // unchanged private inputs, all descendant allocations and paint
            // records are certified by the source transaction. Relocate only
            // owned string spans; never copy its GTK control suffix/epochs.
            const shift = count - old.first;
            writer.copyRecords(source.previous, old.first, old.after);
            for (let i = old.start; i < old.end; i++) {
                serviceScene();
                const entry = index.entries[i],
                    key = entry.node.element,
                    frame = entry.frame,
                    text = source.retained.textRecords.get(key);
                structure.set(key, source.retained.structure.get(key));
                if (entry.node.props !== entry.props)
                    committedProps.set(key, entry.props);
                const region = source.retained.scrollRecords.get(key);
                if (region) scrollRecords.set(key, region);
                if (frame.control) {
                    const fresh = { ...frame };
                    bounds.push(fresh);
                    controlBounds.push(fresh);
                } else bounds.push(frame);
                if (text)
                    textRecords.set(
                        key,
                        writer.copyText(source.previous, text, shift),
                    );
                else if (entry.node.s.kind === "image" && entry.node.props.src)
                    writer.copyImage(
                        source.previous,
                        entry.first + 1 + entry.node.rects.length,
                        shift,
                    );
            }
            count += old.after - old.first;
            return old.node;
        }
        const frame = { element, x, y, width: w, height: h },
            first = count;
        bounds.push(frame);
        if (s.kind === "button" || s.kind === "entry" || s.kind === "toggle") {
            frame.control = s;
            frame.clip = clip;
            controlBounds.push(frame);
        }
        push(1);
        if (p.background !== "#00000000") {
            if (packet) move(4, x, y, w, h);
            else push(4, [x, y, w, h, p.radius, ...rgba(p.background)]);
        }
        if (p.borderWidth) {
            if (packet) move(5, x, y, w, h);
            else
                push(5, [
                    x,
                    y,
                    w,
                    h,
                    p.radius,
                    p.borderWidth,
                    ...rgba(p.borderColor),
                ]);
        }
        if (
            p.clip ||
            p.scroll ||
            s.kind === "drawing" ||
            s.kind === "image" ||
            s.kind === "text"
        ) {
            if (packet) move(3, x, y, w, h);
            else push(3, [x, y, w, h, p.radius]);
        }
        if (
            !s.children.length &&
            s.kind !== "text" &&
            s.kind !== "image" &&
            s.kind !== "drawing"
        ) {
            push(2);
            return retained ? null : layoutNode(element, s, reusable);
        }
        const cx = x + p.padding["3"],
            cy = y + p.padding["0"];
        const cw = Math.max(0, w - p.padding["1"] - p.padding["3"]),
            ch = Math.max(0, h - p.padding["0"] - p.padding["2"]);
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
            } else if (writer) {
                const color = rgba(p.color),
                    record = writer.text(p, [
                        cx,
                        cy,
                        cw,
                        ch,
                        p.fontSize,
                        p.lineHeight,
                        p.fontWeight,
                        ...color,
                    ]);
                textRecords.set(element, {
                    ...record,
                    first,
                    bounds: frame,
                    clip,
                    inheritedClip,
                    props: p,
                });
                count += record.count;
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
                // The packet seeds all records from the first complete line.
                // Later entries need only their exact Y; keep per-line command
                // order, capacity checks and construction service opportunities.
                records.push(
                    push(
                        6,
                        [
                            cx,
                            cy,
                            cw,
                            ch,
                            p.fontSize,
                            p.lineHeight,
                            p.fontWeight,
                            ...color,
                        ],
                        lines[0],
                        p.fontFamily,
                        p.font || "",
                    ),
                );
                for (let i = 1; i < lines.length; i++) {
                    serviceScene();
                    if (count >= 16384)
                        throw new RangeError(
                            "GUI scene command capacity exceeded",
                        );
                    const line = { op: 6, y: cy + i * p.lineHeight };
                    records.push(line);
                    commands.push(line);
                    count++;
                }
            }
        }
        if (s.kind === "image" && p.src) {
            if (packet) move(7, cx, cy, cw, ch);
            else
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
        }
        if (s.kind === "drawing")
            for (let i = 0; i < p.commands.length; i++) {
                const d = p.commands[i];
                if (d.op === "line") {
                    if (packet)
                        move(8, cx + d.x1, cy + d.y1, cx + d.x2, cy + d.y2);
                    else
                        push(8, [
                            cx + d.x1,
                            cy + d.y1,
                            cx + d.x2,
                            cy + d.y2,
                            d.lineWidth,
                            ...rgba(d.color),
                        ]);
                } else if (d.op === "circle") {
                    if (packet) move(9, cx + d.x, cy + d.y);
                    else
                        push(9, [
                            cx + d.x,
                            cy + d.y,
                            d.radius,
                            ...rgba(d.color),
                        ]);
                } else {
                    if (packet)
                        move(
                            d.op === "fillRect" ? 4 : 5,
                            cx + d.x,
                            cy + d.y,
                            d.width,
                            d.height,
                        );
                    else
                        push(d.op === "fillRect" ? 4 : 5, [
                            cx + d.x,
                            cy + d.y,
                            d.width,
                            d.height,
                            d.radius,
                            ...(d.op === "strokeRect" ? [d.lineWidth] : []),
                            ...rgba(d.color),
                        ]);
                }
            }
        const childPlans = [],
            xs = [],
            ys = [];
        if (s.children.length) {
            const row = s.kind === "row",
                column = s.kind === "column";
            let used = Math.max(0, s.children.length - 1) * p.gap,
                fills = 0;
            const sizes = [];
            for (let i = 0; i < s.children.length; i++) {
                // Fixed sizes and fill/stretch may skip intrinsic measurement.
                serviceScene();
                const childState = state(s.children[i]),
                    q = childState.props;
                // Main-axis fill is assigned below; cross-axis stretch supersedes
                // intrinsic size. Do not recursively measure values we discard.
                const sw =
                        row && q.width === "fill"
                            ? 0
                            : !row &&
                                p.align === "stretch" &&
                                (q.width === undefined || q.width === "auto")
                              ? clamp(cw, q.minWidth, q.maxWidth)
                              : extent(childState, 0, cw),
                    sh =
                        column && q.height === "fill"
                            ? 0
                            : !column &&
                                p.align === "stretch" &&
                                (q.height === undefined || q.height === "auto")
                              ? clamp(ch, q.minHeight, q.maxHeight)
                              : extent(childState, 1, ch);
                // One flat scratch array retains each validated state and size;
                // later passes need neither a WeakMap lookup nor a pair per child.
                sizes.push(childState, sw, sh);
                if (row || column) {
                    if (q[row ? "width" : "height"] === "fill") fills++;
                    else used += row ? sw : sh;
                }
            }
            if (fills)
                for (let i = 0; i < s.children.length; i++) {
                    serviceScene();
                    const q = sizes[i * 3].props,
                        axis = row ? 0 : 1;
                    if (q[row ? "width" : "height"] === "fill") {
                        sizes[i * 3 + 1 + axis] = clamp(
                            Math.max(0, (row ? cw : ch) - used) / fills,
                            q[row ? "minWidth" : "minHeight"],
                            q[row ? "maxWidth" : "maxHeight"],
                        );
                    }
                }
            let cursor = 0;
            if ((row || column) && p.justify !== "start") {
                let total = Math.max(0, s.children.length - 1) * p.gap;
                for (let i = 0; i < s.children.length; i++) {
                    serviceScene();
                    total += sizes[i * 3 + (row ? 1 : 2)];
                }
                const remaining = Math.max(0, (row ? cw : ch) - total);
                cursor = p.justify === "center" ? remaining / 2 : remaining;
            }
            for (let i = 0; i < s.children.length; i++) {
                const child = s.children[i],
                    childState = sizes[i * 3];
                const sw = sizes[i * 3 + 1],
                    sh = sizes[i * 3 + 2];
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
                const childPlan = visit(
                    child,
                    cx + dx - (p.scroll ? p.scrollX : 0),
                    cy + dy - (p.scroll ? p.scrollY : 0),
                    sw,
                    sh,
                    clip,
                    childState,
                );
                if (!retained) {
                    if (reusable && childPlan !== prior.children[i])
                        reusable = false;
                    childPlans.push(childPlan);
                    xs.push(sw, dx);
                    ys.push(sh, dy);
                }
                const text =
                    childState.kind === "text" && textRecords.get(child);
                if (text) {
                    // Preserve the operations used by full layout, rather than
                    // adding deltas to rounded coordinates on successive scrolls.
                    text.originX = cx + dx;
                    text.originY = cy + dy;
                }
                cursor += (row ? sw : sh) + p.gap;
            }
        }
        push(2);
        const text = s.kind === "text" && textRecords.get(element);
        if (text) text.after = count;
        // Only leaf text paint can move without native control reconciliation
        // or recomputing descendants' layout/clips. All other shapes fall back.
        if (
            !retained &&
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
        return retained
            ? null
            : layoutNode(
                  element,
                  s,
                  reusable,
                  childPlans,
                  xs,
                  ys,
                  cw,
                  ch,
                  text ? (writer ? text.count : text.records.length) : 0,
              );
    };
    try {
        if (root) {
            const s = state(root),
                p = s.props;
            layoutPlan = visit(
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
                s,
            );
        }
        if (
            retained &&
            (elements !== retained.structure.size ||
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
        controlBounds,
        textRecords,
        scrollRecords,
        structure,
        drawCount: count,
        packet,
        // The shared geometry interpreter proved the same committed topology
        // and draw count too. Preserve its immutable plan for subsequent full
        // transactions, just as plannedScene does; it owns no viewport bounds.
        layoutPlan: retained ? retained.layoutPlan : layoutPlan,
        writer,
        committedProps,
    };
}
export function publishBounds(result) {
    // Frames are complete before native submission and their coordinates never
    // mutate afterward. The public getter copies only the four rectangle fields.
    for (let i = 0; i < result.bounds.length; i++) {
        const b = result.bounds[i];
        state(b.element).bounds = b;
    }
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
