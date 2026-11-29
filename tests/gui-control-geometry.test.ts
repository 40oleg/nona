import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { stripTypeScriptTypes } from "node:module";

// Only the private native boundary is substituted. No compiler or executable
// runs in these tests; the returned rectangles deliberately disagree with layout.
function managed() {
    const source = ["gui-elements", "gui-layout", "gui-scene", "gui"]
        .map((name) =>
            readFileSync("src/lib/modules/" + name + ".js", "utf8")
                .replace(/^import [\s\S]*?;\r?\n/gm, "")
                .replace(/^export \{ Element \};\r?\n/gm, "")
                .replace(/export (class|function) /g, "$1 "),
        )
        .join("\n");
    const calls: Uint32Array[] = [];
    let failure = 0;
    const context: any = {
        TextEncoder,
        TextDecoder,
        performance: { now: () => 0 },
        process: { execPath: "/app/demo" },
        __nonaIoLoop() {},
        __nonaGui(p: Uint32Array) {
            calls.push(p.slice());
            if (p[0] === 1) {
                p[1] = 0;
                p[2] = 7;
            }
            if (p[0] === 13) {
                if (failure) return failure;
                const floats = new Float32Array(p.buffer, 64, 10);
                floats.set([-3.5, 12.25, 201, 35, 0, 10, 190, 36, 5.5, 13.25]);
            }
            return 0;
        },
    };
    runInNewContext(source + "\nglobalThis.api = {Window, Element};", context);
    return {
        ...context.api,
        calls,
        fail(code: number) {
            failure = code;
        },
    };
}

test("GUI control inspection copies actual border and viewport independently of retained bounds", () => {
    const m = managed(),
        entry = new m.Element("entry", { width: 260, height: 36 });
    const window = new m.Window().setRoot(entry).open();
    const result = window.inspectControl(entry);
    assert.deepEqual(JSON.parse(JSON.stringify(result)), {
        id: entry.id,
        epoch: 1,
        border: { x: -3.5, y: 12.25, width: 201, height: 35 },
        viewport: { x: 0, y: 10, width: 190, height: 36 },
        contentOrigin: { x: 5.5, y: 13.25 },
    });
    assert.deepEqual(Array.from(m.calls.at(-1)!.slice(0, 3)), [13, 0, 7]);
    assert.deepEqual(Array.from(m.calls.at(-1)!.slice(10, 12)), [entry.id, 1]);
    result.border.x = 999;
    assert.equal(window.inspectControl(entry).border.x, -3.5);
    assert.equal(entry.bounds.x, 0);
    m.fail(-2);
    assert.throws(() => window.inspectControl(entry), /GUI operation failed/);
});

test("GUI control inspection rejects closed, detached, foreign and non-control subjects", () => {
    const m = managed(),
        entry = new m.Element("entry");
    const window = new m.Window().setRoot(entry);
    assert.throws(() => window.inspectControl(entry), /not open/);
    window.open();
    const text = new m.Element("text", { text: "label" });
    const other = new m.Window().setRoot(new m.Element("button")).open();
    for (const subject of [text, other.root, {}, { id: entry.id }])
        assert.throws(() => window.inspectControl(subject));
    window.setRoot(null);
    assert.throws(() => window.inspectControl(entry), /not attached/);
    window.dispose();
    assert.throws(() => window.inspectControl(entry), /disposed/);
    other.dispose();
});

// Execute the production emitter's instruction stream with only GTK replaced.
// This is a small data-flow check, not a GTK allocation or machine-code proof.
// It catches reading the wrapper twice, a wrong target window, stale IDs, lost
// pointers across calls, and ignored GTK failures without running native code.
function nativeInspection(
    id = 2,
    epoch = 1,
    fault = "",
    border = id === 3 ? [284, 186, 150, 36] : [16, 186, 260, 36],
) {
    const instructions: { op: string; args: any[] }[] = [];
    let serial = 0;
    const assembler = new Proxy(
        {},
        {
            get(_object, op: string) {
                if (op === "unique") return (name: string) => name + serial++;
                return (...args: any[]) => instructions.push({ op, args });
            },
        },
    );
    const context: any = {
        TextEncoder,
        guiSystemCall() {},
        slot: (disp: number) => ({ base: "rsp", disp }),
    };
    const sources = [
        "src/runtime/gui-render-api.ts",
        "src/runtime/gui-input.ts",
    ].map((path) =>
        stripTypeScriptTypes(readFileSync(path, "utf8"))
            .replace(/^import [\s\S]*?;\r?\n/gm, "")
            .replace(/^export /gm, ""),
    );
    runInNewContext(
        sources[0] +
            "\nconst call = renderCall;\n" +
            sources[1] +
            "\nglobalThis.emit = guiInput;",
        context,
    );
    context.emit({
        data() {},
        fn(name: string, _frame: number, body: (a: any) => void) {
            if (name === "gui.input.inspect") body(assembler);
        },
    });
    assert.ok(instructions.length, "missing native inspection implementation");
    const memory = new DataView(new ArrayBuffer(200000));
    const regs: Record<string, bigint> = { rsp: 170000n, rcx: 256n, rdx: 512n };
    const put = (address: number, value: number) =>
        memory.setBigUint64(address, BigInt(value), true);
    put(256, 1024); // real window; any overlay target is a bug
    put(256 + 112, 8192);
    put(8192, 4096);
    put(8192 + 8, 4352);
    put(8192 + 32, 2);
    put(8192 + 40, 1);
    put(8192 + 256, 4608);
    put(8192 + 264, 4864);
    put(8192 + 288, 3);
    put(8192 + 296, 1);
    memory.setUint32(512 + 40, id, true);
    memory.setUint32(512 + 44, epoch, true);
    function value(input: any): bigint {
        if (typeof input === "string") return regs[input] ?? 0n;
        if (typeof input === "number" || typeof input === "bigint")
            return BigInt(input);
        return address(input);
    }
    function address(input: any): bigint {
        if (input.rip) {
            assert.equal(input.rip, "gui.input.zero");
            return 160000n;
        }
        return (regs[input.base] ?? 0n) + BigInt(input.disp || 0);
    }
    let zero = false;
    const queries: string[] = [];
    const labels = new Map(
        instructions.map((i, n) => [i.op === "label" ? i.args[0] : null, n]),
    );
    for (let pc = 0, steps = 0; pc < instructions.length; pc++) {
        assert.ok(++steps < 20000, "unbounded native query");
        const { op, args: a } = instructions[pc]!;
        const destination = a[0];
        if (op === "mov") regs[destination] = value(a[1]);
        else if (op === "lea") regs[destination] = address(a[1]);
        else if (op === "load")
            regs[destination] =
                a[2] === 32
                    ? BigInt(memory.getUint32(Number(address(a[1])), true))
                    : memory.getBigUint64(Number(address(a[1])), true);
        else if (op === "store")
            memory.setBigUint64(
                Number(address(destination)),
                BigInt.asUintN(64, value(a[1])),
                true,
            );
        else if (op === "add" || op === "sub") {
            regs[destination] =
                value(destination) +
                (op === "add" ? value(a[1]) : -value(a[1]));
            zero = regs[destination] === 0n;
        } else if (op === "shl")
            regs[destination] = BigInt.asUintN(
                64,
                value(destination) << value(a[1]),
            );
        else if (op === "shr")
            regs[destination] =
                BigInt.asUintN(64, value(destination)) >> value(a[1]);
        else if (op === "cmp") zero = value(a[0]) === value(a[1]);
        else if (op === "test") zero = (value(a[0]) & value(a[1])) === 0n;
        else if (
            op === "jmp" ||
            (op === "jcc" && (a[0] === "e" ? zero : !zero))
        ) {
            assert.ok(labels.has(a.at(-1)));
            pc = labels.get(a.at(-1))!;
        } else if (op === "call") {
            const name = a[0].replace("gui.abi.", "");
            queries.push(name);
            const widget = Number(regs.rcx),
                viewport = widget === 4096 ? 4400 : 4900;
            let result = 0xfeedbeef00000001n; // gboolean upper bits are unspecified
            if (name === "gtk_scrolled_window_get_child") {
                assert.ok([4352, 4864].includes(widget));
                result =
                    fault === "missing-viewport"
                        ? 0n
                        : widget === 4352
                          ? 4400n
                          : 4900n;
            } else if (name === "gtk_widget_get_root")
                result = fault === "foreign" ? 999n : 1024n;
            else if (
                name === "gtk_widget_get_mapped" ||
                name === "gtk_widget_is_ancestor"
            ) {
                if (name.endsWith("ancestor"))
                    assert.equal(Number(regs.rdx), viewport);
                if (fault === "unmapped" || fault === "detached")
                    result = 0xfeedbeef00000000n;
            } else if (name === "gtk_widget_compute_bounds") {
                assert.equal(regs.rdx, 1024n);
                assert.ok(
                    [4096, 4608, 4400, 4900].includes(widget),
                    "never replace the viewport with its wrapper",
                );
                const rect =
                    widget === 4096
                        ? border
                        : widget === 4608
                          ? border
                          : widget === 4400
                            ? [16, 186, 260, 36]
                            : [284, 186, 150, 36];
                rect.forEach((v, i) =>
                    memory.setFloat32(Number(regs.r8) + i * 4, v, true),
                );
                if (fault === "bounds") result = 0xfeedbeef00000000n;
            } else if (name === "gtk_widget_compute_point") {
                assert.ok([4096, 4608].includes(widget));
                assert.equal(regs.rdx, 1024n);
                assert.equal(memory.getBigUint64(Number(regs.r8), true), 0n);
                const origin = widget === 4096 ? [25, 187] : [301, 191];
                origin.forEach((v, i) =>
                    memory.setFloat32(Number(regs.r9) + i * 4, v, true),
                );
                if (fault === "point") result = 0xfeedbeef00000000n;
            } else assert.fail("unexpected native call " + name);
            for (const reg of ["rcx", "rdx", "r8", "r9", "r10", "r11"])
                regs[reg] = 0xbadn;
            regs.rax = result;
        } else assert.ok(["label", "jcc"].includes(op), op);
    }
    return {
        status: regs.rax,
        queries,
        rectangles: Array.from({ length: 10 }, (_, i) =>
            memory.getFloat32(512 + 64 + i * 4, true),
        ),
    };
}

test("native control query reads both actual widgets and each viewport against the real window", () => {
    assert.deepEqual(
        nativeInspection().rectangles,
        [16, 186, 260, 36, 16, 186, 260, 36, 25, 187],
    );
    assert.deepEqual(
        nativeInspection(3).rectangles,
        [284, 186, 150, 36, 284, 186, 150, 36, 301, 191],
    );
    for (const [id, viewport, bad] of [
        [2, [16, 186, 260, 36], [17, 186, 260, 36]],
        [2, [16, 186, 260, 36], [16, 186, 259, 35]],
        [3, [284, 186, 150, 36], [285, 186, 150, 36]],
        [3, [284, 186, 150, 36], [284, 186, 149, 35]],
    ] as const) {
        const result = nativeInspection(id, 1, "", [...bad]);
        assert.equal(result.status, 0n);
        assert.deepEqual(result.rectangles.slice(0, 4), bad);
        assert.deepEqual(result.rectangles.slice(4, 8), viewport);
    }
});

test("native control query rejects stale identity, detached controls and failed GTK queries", () => {
    for (const [id, epoch, fault] of [
        [99, 1, ""],
        [2, 2, ""],
        [2, 1, "foreign"],
        [2, 1, "unmapped"],
        [2, 1, "detached"],
        [2, 1, "missing-viewport"],
        [2, 1, "bounds"],
        [2, 1, "point"],
    ] as const) {
        const result = nativeInspection(id, epoch, fault);
        assert.equal(result.status, -2n, fault);
        if (id === 99 || epoch === 2) assert.equal(result.queries.length, 0);
    }
});
