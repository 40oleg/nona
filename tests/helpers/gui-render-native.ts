// Test-only capture of the committed native recording. No production screenshot
// hook, raw handle or managed pointer is exposed by nona:gui.
import { RuntimeBuilder, slot, failIf } from "../../src/runtime/abi.js";
import { guiHelpers, GuiRecord } from "../../src/runtime/gui-bridge.js";
import { guiSystemCall } from "../../src/runtime/gui-abi.js";
import { renderCall as call } from "../../src/runtime/gui-render-api.js";
import { prependFunctionBuiltin } from "../../src/runtime/function-builtin.js";
import { withNativeTarget } from "../../src/backend/machine/context.js";
import { probeProgram } from "./gui-native.js";
import type { NativeProgram } from "../../src/backend/machine/model.js";
import { mkdirSync, writeFileSync, chmodSync } from "node:fs";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { linkHost } from "./program.js";

export function runGuiRenderWork(
    source: string,
    gcStress: boolean,
    kind:
        | "counts"
        | "shared"
        | "per-line"
        | `text-layout-${"foreground" | "wide" | "narrow" | "padding"}`,
) {
    const directory = resolve(
        "work/gui-evidence/render-work-" + kind + "-gc-" + gcStress,
    );
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "fixture.mjs"), source);
    const program = instrumentFontWork(
        guiRenderProgram(source, gcStress, kind === "per-line"),
    );
    const image = linkHost(program, "linux-x64"),
        binary = join(directory, "probe");
    writeFileSync(binary, image);
    chmodSync(binary, 0o755);
    const hash = (value: string | Uint8Array) =>
        createHash("sha256").update(value).digest("hex");
    writeFileSync(
        join(directory, "build.json"),
        JSON.stringify({
            target: "linux-x64",
            gcStress,
            kind,
            sourceSha256: hash(source),
            imageSha256: hash(image),
        }),
    );
    const result = spawnSync(binary, [], {
        timeout: 60_000,
        encoding: "utf8",
        windowsHide: true,
    });
    writeFileSync(join(directory, "stdout.txt"), result.stdout || "");
    writeFileSync(join(directory, "stderr.txt"), result.stderr || "");
    writeFileSync(
        join(directory, "result.json"),
        JSON.stringify({
            status: result.status,
            signal: result.signal,
            error: result.error?.message,
        }),
    );
    return result;
}

export const fontWorkCalls = [
    "pango_cairo_font_map_new",
    "FcInitLoadConfigAndFonts",
    "FcConfigAppFontAddFile",
    "pango_font_map_create_context",
    "pango_layout_new",
    "pango_font_description_new",
    "g_object_unref",
    "FcConfigDestroy",
    "pango_font_description_free",
    "g_try_malloc0",
    "g_free",
    "pango_cairo_show_layout",
] as const;

// Count actual production-to-library calls, forwarding to the real GTK stack.
// A one-shot null result lets the same production rollback path be exercised.
export function instrumentFontWork(program: NativeProgram) {
    const b = new RuntimeBuilder();
    b.bundle = program;
    b.data(
        "gui.fontWork",
        new Uint8Array(8 * (fontWorkCalls.length + 1)),
        ".data",
    );
    const stat = (i: number) => ({ rip: "gui.fontWork", addend: 8 * i });
    // Shared GLib deallocators also handle input data and passive GTK peers.
    // Count the font callers so the existing exact allocation/free budget
    // continues to cover the recording's owners.
    const fontCallers = new Set([
        "gui.textFont",
        "gui.textFontsFree",
        "gui.textCreate",
        "gui.drawText",
        "gui.layoutText",
    ]);
    fontWorkCalls.forEach((name, i) => {
        const target = "gui.abi." + name,
            wrapper = "gui.fontWork." + name;
        for (const fragment of program.fragments) {
            if (
                (name === "g_object_unref" ||
                    name === "g_try_malloc0" ||
                    name === "g_free") &&
                !fontCallers.has(fragment.name)
            )
                continue;
            for (const fixup of fragment.fixups)
                if (fixup.target === target) fixup.target = wrapper;
        }
        // Old renderers have no owner allocation. Leave the count at zero.
        if (!program.fragments.some((f) => f.name === target)) return;
        b.fn(wrapper, 72, (a) => {
            for (const [j, reg] of (
                ["rcx", "rdx", "r8", "r9"] as const
            ).entries())
                a.store(slot(32 + j * 8), reg);
            a.load("rax", stat(i));
            a.add("rax", 1);
            a.store(stat(i), "rax");
            const forward = a.unique("forward"),
                done = a.unique("done");
            a.load("rax", stat(fontWorkCalls.length));
            a.cmp("rax", i + 1);
            a.jcc("ne", forward);
            a.mov("rax", 0);
            a.store(stat(fontWorkCalls.length), "rax");
            a.jmp(done);
            a.label(forward);
            for (const [j, reg] of (
                ["rcx", "rdx", "r8", "r9"] as const
            ).entries())
                a.load(reg, slot(32 + j * 8));
            a.call(target);
            a.label(done);
        });
    });
    for (const [name, fail] of [
        ["guiFontWork", false],
        ["guiFontFail", true],
    ] as const) {
        const symbol = "gui.fontWork." + name;
        prependFunctionBuiltin(b, symbol, name, 1, "rt.globalObject");
        b.fn(symbol + ".code", 8, (a) => {
            a.movsd("xmm0", { base: "r8", disp: 8 });
            a.cvttsd2si("rax", "xmm0");
            a.cmp("rax", fontWorkCalls.length);
            failIf(a, "ae");
            if (fail) {
                a.add("rax", 1);
                a.store(stat(fontWorkCalls.length), "rax");
            } else {
                a.shl("rax", 3);
                a.lea("r10", stat(0));
                a.add("r10", "rax");
                a.load("rax", { base: "r10" });
            }
            a.cvtsi2sd("xmm0", "rax");
            a.mov("rax", 3);
            a.store({ base: "rcx" }, "rax");
            a.storesd({ base: "rcx", disp: 8 }, "xmm0");
        });
    }
    return program;
}

export function guiRenderProgram(
    source: string,
    gcStress: boolean,
    perLineFonts = false,
) {
    const program = probeProgram(source, gcStress, "linux-x64"),
        b = new RuntimeBuilder();
    b.bundle = program;
    const helpers = withNativeTarget("linux-x64", () => guiHelpers().bundle);
    program.fragments.push(...helpers.fragments);
    program.functions.push(...helpers.functions);
    program.imports.push(...helpers.imports);
    if (perLineFonts) {
        for (const fragment of program.fragments)
            for (const fixup of fragment.fixups)
                if (fixup.target === "gui.drawText")
                    fixup.target = "gui.test.perLineText";
        // Reference workload: make every line use fresh production font setup,
        // just as before recording-scoped reuse. Preserve all drawing inputs.
        b.fn("gui.test.perLineText", 72, (a) => {
            a.mov("rax", 0);
            a.store(slot(48), "rax");
            a.lea("r9", slot(48));
            a.call("gui.drawText");
            a.store(slot(56), "rax");
            a.load("rcx", slot(48));
            a.call("gui.textFontsFree");
            a.load("rax", slot(56));
        });
    }
    prependFunctionBuiltin(b, "gui", "guiNative", 1, "rt.globalObject");
    for (const [name, signature] of [
        ["cairo_image_surface_create", "ppp"],
        ["cairo_image_surface_get_data", "p"],
        ["cairo_surface_flush", "p"],
    ])
        guiSystemCall(b, "libcairo.so.2", name!, signature!);
    b.data("gui.capture.storage", new Uint8Array(24), ".data");
    const memory = (offset: number) => ({
        rip: "gui.capture.storage",
        addend: offset,
    });
    prependFunctionBuiltin(
        b,
        "gui.capture",
        "guiCapture",
        1,
        "rt.globalObject",
    );
    b.fn("gui.capture.code", 120, (a) => {
        a.store(slot(48), "rcx");
        a.movsd("xmm0", { base: "r8", disp: 8 });
        a.cvttsd2si("rax", "xmm0");
        a.store(slot(56), "rax");
        a.cmp("rax", 2);
        failIf(a, "a");
        a.load("rcx", memory(0));
        a.test("rcx", "rcx");
        const empty = a.unique("empty"),
            done = a.unique("done");
        a.jcc("e", empty);
        call(a, "cairo_surface_destroy", ["rcx"]);
        a.label(empty);
        a.load("rax", slot(56));
        a.store(memory(16), "rax");
        a.mov("r11", 0);
        a.store(memory(0), "r11");
        a.store(memory(8), "r11");
        a.test("rax", "rax");
        a.jcc("e", done);
        a.mov("rcx", 0);
        a.mov("rdx", "rax");
        a.shl("rdx", 6);
        a.mov("r8", "rdx");
        a.call("gui.abi.cairo_image_surface_create");
        a.store(memory(0), "rax");
        call(a, "cairo_surface_status", [memory(0)]);
        a.shl("rax", 32);
        a.shr("rax", 32);
        a.test("rax", "rax");
        failIf(a, "ne");
        call(a, "cairo_create", [memory(0)]);
        a.store(slot(64), "rax");
        a.load("rax", slot(56));
        a.cvtsi2sd("xmm0", "rax");
        a.storesd(slot(72), "xmm0");
        call(a, "cairo_scale", [
            slot(64),
            { double: slot(72) },
            { double: slot(72) },
        ]);
        call(a, "cairo_set_source_surface", [
            slot(64),
            { rip: "gui.records", addend: GuiRecord.surface },
            { double: { rip: "gui.render.constants" } },
            { double: { rip: "gui.render.constants" } },
        ]);
        call(a, "cairo_paint", [slot(64)]);
        call(a, "cairo_destroy", [slot(64)]);
        call(a, "cairo_surface_flush", [memory(0)]);
        call(a, "cairo_image_surface_get_data", [memory(0)]);
        a.store(memory(8), "rax");
        a.label(done);
        a.load("rcx", slot(48));
        a.mov("rax", 2);
        a.store({ base: "rcx" }, "rax");
        a.mov("rax", 1);
        a.store({ base: "rcx", disp: 8 }, "rax");
    });
    prependFunctionBuiltin(b, "gui.pixel", "guiPixel", 1, "rt.globalObject");
    b.fn("gui.pixel.code", 8, (a) => {
        a.movsd("xmm0", { base: "r8", disp: 8 });
        a.cvttsd2si("rax", "xmm0");
        a.load("r10", memory(8));
        a.test("r10", "r10");
        failIf(a, "e");
        const ink = a.unique("ink"),
            result = a.unique("result");
        a.cmp("rax", -1);
        a.jcc("e", ink);
        a.load("r11", memory(16));
        a.imul("r11", "r11");
        a.shl("r11", 12);
        a.cmp("rax", "r11");
        failIf(a, "ae");
        a.shl("rax", 2);
        a.add("r10", "rax");
        a.load("rax", { base: "r10" }, 32);
        a.jmp(result);
        a.label(ink);
        a.load("r11", memory(16));
        a.imul("r11", "r11");
        a.mov("rdx", "r11");
        a.mov("rax", 44 * 64 * 4);
        a.imul("rax", "r11");
        a.add("r10", "rax");
        a.mov("rax", 20 * 64);
        a.imul("rdx", "rax");
        a.mov("rax", 0);
        const loop = a.unique("loop"),
            white = a.unique("white");
        a.label(loop);
        a.load("r8", { base: "r10" }, 32);
        a.mov("r11", 0xffffffff);
        a.cmp("r8", "r11");
        a.jcc("e", white);
        a.add("rax", 1);
        a.label(white);
        a.add("r10", 4);
        a.sub("rdx", 1);
        a.jcc("ne", loop);
        a.label(result);
        a.cvtsi2sd("xmm0", "rax");
        a.mov("rax", 3);
        a.store({ base: "rcx" }, "rax");
        a.storesd({ base: "rcx", disp: 8 }, "xmm0");
    });
    // Fingerprint every captured device pixel without a managed per-pixel loop
    // (which would turn forced GC into the dominant cost of the regression).
    prependFunctionBuiltin(
        b,
        "gui.fingerprint",
        "guiFingerprint",
        0,
        "rt.globalObject",
    );
    b.fn("gui.fingerprint.code", 8, (a) => {
        a.load("r10", memory(8));
        a.test("r10", "r10");
        failIf(a, "e");
        a.load("r11", memory(16));
        a.imul("r11", "r11");
        a.shl("r11", 12);
        a.mov("rax", 2166136261);
        const loop = a.unique("loop");
        a.label(loop);
        a.load("rdx", { base: "r10" }, 32);
        a.xor("rax", "rdx");
        a.mov("rdx", 16777619);
        a.imul("rax", "rdx");
        a.shl("rax", 32);
        a.shr("rax", 32);
        a.add("r10", 4);
        a.sub("r11", 1);
        a.jcc("ne", loop);
        a.cvtsi2sd("xmm0", "rax");
        a.mov("rax", 3);
        a.store({ base: "rcx" }, "rax");
        a.storesd({ base: "rcx", disp: 8 }, "xmm0");
    });
    // Tight nontransparent device-pixel edges, maximum alpha and presence of
    // a chromatic pixel, independent of Pango. Scan inside the native fixture
    // so each query incurs a single managed call under forced GC.
    prependFunctionBuiltin(
        b,
        "gui.inkEdge",
        "guiInkEdge",
        1,
        "rt.globalObject",
    );
    b.fn("gui.inkEdge.code", 88, (a) => {
        a.store(slot(32), "rcx");
        a.movsd("xmm0", { base: "r8", disp: 8 });
        a.cvttsd2si("rax", "xmm0");
        a.store(slot(40), "rax");
        a.cmp("rax", 5);
        failIf(a, "a");
        a.load("r10", memory(8));
        a.test("r10", "r10");
        failIf(a, "e");
        a.load("r11", memory(16));
        a.shl("r11", 6);
        a.store(slot(48), "r11");
        a.mov("rdx", 0);
        a.store(slot(56), "rdx");
        const maximum = a.unique("maximum"),
            initialized = a.unique("initialized");
        a.cmp("rax", 2);
        a.jcc("ae", maximum);
        a.mov("rdx", "r11");
        a.label(maximum);
        a.store(slot(64), "rdx");
        a.mov("r8", 0);
        a.mov("r9", 0);
        a.label(initialized);
        const loop = a.unique("pixel"),
            skip = a.unique("skip"),
            nextRow = a.unique("nextRow"),
            done = a.unique("done");
        a.label(loop);
        a.load("rax", { base: "r10" }, 32);
        a.shr("rax", 24);
        a.test("rax", "rax");
        a.jcc("e", skip);
        a.mov("rdx", 1);
        a.store(slot(56), "rdx");
        a.load("rcx", slot(40));
        const alpha = a.unique("alpha"),
            chromatic = a.unique("chromatic"),
            candidate = a.unique("candidate"),
            keep = a.unique("keep");
        a.cmp("rcx", 4);
        a.jcc("e", alpha);
        a.cmp("rcx", 5);
        a.jcc("e", chromatic);
        a.mov("rax", "r8");
        a.and("rcx", 1);
        a.test("rcx", "rcx");
        a.jcc("e", candidate);
        a.mov("rax", "r9");
        a.label(candidate);
        a.load("rcx", slot(40));
        a.cmp("rcx", 2);
        const minimum = a.unique("minimum");
        a.jcc("b", minimum);
        a.add("rax", 1);
        a.label(alpha);
        a.load("rdx", slot(64));
        a.cmp("rax", "rdx");
        a.jcc("be", keep);
        a.store(slot(64), "rax");
        a.jmp(keep);
        a.label(minimum);
        a.load("rdx", slot(64));
        a.cmp("rax", "rdx");
        a.jcc("ae", keep);
        a.store(slot(64), "rax");
        a.jmp(keep);
        a.label(chromatic);
        a.load("rax", { base: "r10" }, 32);
        a.mov("rdx", "rax");
        a.shr("rdx", 8);
        a.xor("rax", "rdx");
        // The low two bytes are B^G and G^R in a Cairo ARGB32 pixel.
        a.and("rax", 0xffff);
        a.jcc("e", skip);
        a.mov("rax", 1);
        a.jmp(done);
        a.label(keep);
        a.label(skip);
        a.add("r10", 4);
        a.add("r8", 1);
        a.cmp("r8", "r11");
        a.jcc("e", nextRow);
        a.jmp(loop);
        a.label(nextRow);
        a.mov("r8", 0);
        a.add("r9", 1);
        a.cmp("r9", "r11");
        a.jcc("b", loop);
        a.load("rax", slot(56));
        a.test("rax", "rax");
        a.jcc("e", done);
        a.load("rax", slot(64));
        a.label(done);
        a.cvtsi2sd("xmm0", "rax");
        a.load("rcx", slot(32));
        a.mov("rax", 3);
        a.store({ base: "rcx" }, "rax");
        a.storesd({ base: "rcx", disp: 8 }, "xmm0");
    });
    return program;
}
