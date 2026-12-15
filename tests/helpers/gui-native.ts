import assert from "node:assert/strict";
import {
    readFileSync,
    mkdirSync,
    mkdtempSync,
    writeFileSync,
    chmodSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";
import { removeTemporaryDirectory } from "./cleanup.js";
import { compileModuleToIR } from "../../src/compiler.js";
import { generate } from "../../src/backend/x64/codegen.js";
import {
    withNativeTarget,
    type Assembler,
} from "../../src/backend/machine/context.js";
import { collectSourceUsage } from "../../src/frontend/lexer.js";
import { RuntimeBuilder, slot, failIf } from "../../src/runtime/abi.js";
import { prependFunctionBuiltin } from "../../src/runtime/function-builtin.js";
import {
    guiHelpers,
    GuiRecord as R,
    guiSlots,
    guiSurfaceCalls,
} from "../../src/runtime/gui-bridge.js";
import { replaceImport } from "./native.js";
import { hostTarget, linkHost } from "./program.js";
import type { NativeProgram } from "../../src/backend/machine/model.js";
import { guiRenderCalls } from "../../src/runtime/gui-render-api.js";
import { guiInputCalls } from "../../src/runtime/gui-input.js";
import { guiTextCalls } from "../../src/runtime/gui-text.js";
import type { Target } from "../../src/target.js";

export const canRunGuiProbe =
    (process.platform === "win32" || process.platform === "linux") &&
    process.arch === "x64";
export const guiProbeAccessibilityObject = 0x9000;
// Stable hosted-shape input for stubbed CPU packet comparisons. Relative assets
// in the physical application still resolve beside its executable.
export const guiProbeFont =
    "/home/runner/work/nona/nona/work/gui-probe-FIXED0/gui-assets/Abel-Regular.ttf";
export const guiProbeImage =
    "/home/runner/work/nona/nona/work/gui-probe-FIXED0/gui-assets/pixels.png";
function readGuiModule(name: string): string {
    return readFileSync(
        (process.env.NONA_GUI_RENDER_SOURCE || "src/lib/modules") +
            "/" +
            name +
            ".js",
        "utf8",
    )
        .replace(/^import [\s\S]*?;\r?\n/gm, "")
        .replace(/^export \{[^}]+\};\r?\n/gm, "")
        .replace(/export (class|const|function) /g, "$1 ");
}
const guiModules = ["gui-elements", "gui-layout", "gui-scene"].map(
    readGuiModule,
);
const windowModule = readGuiModule("gui");
// Match named Window and Element imports in the ordinary GUI probes.
export const guiManagedSource = [...guiModules, windowModule].join("\n");
export function virtualGuiManagedSource(): string {
    return [...guiModules, readGuiModule("gui-virtual"), windowModule].join(
        "\n",
    );
}
export function guiNativeWrapper(source: string): string {
    return (
        source
            .replace(
                "const sceneNative = __nonaGui;",
                "const sceneNative = globalThis.guiNative;",
            )
            .replace(
                "const native = __nonaGui;",
                "const native = globalThis.guiNative;",
            )
            // Flattened CPU probes do not have linker-owned builtin module bodies.
            // Supply their native primitives explicitly, like the other GTK test hooks.
            .replaceAll("__nonaGuiFreeze", "globalThis.guiFreezeProperties")
            .replaceAll(
                "__nonaGuiHasPangoSeparators",
                "globalThis.guiHasPangoSeparators",
            )
            .replaceAll("__nonaGuiCopy", "globalThis.guiCopySceneBytes")
            .replaceAll("__nonaGuiPackLines", "globalThis.guiPackLines")
            .replaceAll("__nonaGuiWriteRecord", "globalThis.guiWriteRecord")
            .replace("export class Window", "class Window")
    );
}
export const guiWrapper = guiNativeWrapper(guiManagedSource);

export function probeProgram(
    source: string,
    gcStress: boolean,
    target: Target = hostTarget,
): NativeProgram {
    return withNativeTarget(target, () => {
        const { result, usage } = collectSourceUsage(() =>
            compileModuleToIR(
                source,
                resolve("gui-probe.mjs"),
                undefined,
                "",
                target,
            ),
        );
        return generate(result, { link: usage, gcStress });
    });
}

/** All executables and output stay in this checkout; no visible local windows. */
export function runGuiProbe(
    program: NativeProgram,
    inputs: readonly Uint8Array[] = [],
) {
    mkdirSync("work", { recursive: true });
    const directory = mkdtempSync(resolve("work/gui-probe-"));
    try {
        const file = join(
            directory,
            process.platform === "win32" ? "probe.exe" : "probe",
        );
        writeFileSync(file, linkHost(program));
        // Opaque fixture bytes avoid rebuilding a production scene merely to
        // supply an isolated primitive probe. Reading is outside its intervals.
        for (const [index, input] of inputs.entries())
            writeFileSync(file + ".input-" + index, input);
        if (process.platform !== "win32") chmodSync(file, 0o755);
        return spawnSync(file, [], {
            // Forced collections run at every allocation in the retained UI.
            // Use the same bound as the shared native runner, including on CI.
            timeout: 60_000,
            encoding: "utf8",
            windowsHide: true,
        });
    } finally {
        // mkdtemp's literal prefix resolves inside the current checkout.
        assert.equal(resolve(directory, ".."), resolve("work"));
        removeTemporaryDirectory(directory);
    }
}

type Options = {
    failNew?: boolean;
    failConnect?: boolean;
    initFails?: boolean;
    wrongThread?: boolean;
    exhausted?: boolean;
    width?: number;
    height?: number;
    scale?: number;
    busy?: boolean;
    dispatchMicros?: number;
    closeOnIteration?: number;
    closeSlot?: number;
    widthFromIterations?: boolean;
    iterationWait?: number;
    render?: boolean;
    failImage?: boolean;
    drawOnIteration?: boolean;
    surface?: boolean;
    activeFromIterations?: boolean;
};
export const guiPangoForegroundAlphaStat = 23;

// Executable native doubles isolate Nona's machine code from GTK. Stats are
// test-only builtins, never production exports. The real GTK fixture is separate.
export function guiProbe(
    source: string,
    gcStress: boolean,
    options: Options = {},
) {
    const program = probeProgram(source, gcStress),
        b = new RuntimeBuilder();
    b.bundle = program;
    for (const [name, code, length] of [
        ["guiFreezeProperties", "rt.Object.freeze.fn.code", 1],
        ["guiHasPangoSeparators", "gui.hasPangoSeparators.code", 1],
        ["guiCopySceneBytes", "rt.arrayBufferCopy.fn.code", 5],
        ["guiPackLines", "gui.packLines.code", 5],
        ["guiWriteRecord", "gui.writeRecord.code", 4],
    ] as const) {
        const symbol = "gui.test." + name;
        prependFunctionBuiltin(b, symbol, name, length, "rt.globalObject");
        const callable = program.fragments.find((f) => f.name === symbol)!;
        callable.fixups.find((f) => f.target === symbol + ".code")!.target =
            code;
    }
    const helpers = withNativeTarget("linux-x64", () => guiHelpers().bundle);
    if (process.platform === "win32" || options.wrongThread) {
        const code = helpers.fragments.find((f) => f.name === "gui.code")!;
        for (const [i, call] of code.syscalls!.entries()) {
            // Fake only Linux thread identity on a Windows CPU probe. Never
            // execute a Linux syscall number on Windows. Linux uses real IDs.
            assert.deepEqual(
                Array.from(code.bytes.slice(call.offset, call.offset + 2)),
                [15, 5],
            );
            code.bytes.set(
                options.wrongThread && i === 1 ? [0xb0, 1] : [0x31, 0xc0],
                call.offset,
            );
        }
        code.syscalls = [];
    }
    if (options.exhausted) {
        const data = helpers.fragments.find((f) => f.name === "gui.records")!;
        const view = new DataView(data.bytes.buffer);
        for (let i = 0; i < guiSlots; i++)
            view.setBigUint64(
                i * R.size + R.generation,
                i === 0 ? 2147483646n : 2147483647n,
                true,
            );
    }
    program.fragments.push(...helpers.fragments);
    program.functions.push(...helpers.functions);
    program.imports.push(...helpers.imports);
    prependFunctionBuiltin(b, "gui", "guiNative", 1, "rt.globalObject");
    // Counts: creations, destructions, disconnects, iterations, sleep us,
    // clock us, initialization calls, signal connection attempts.
    b.data("gui.test.stats", new Uint8Array(256), ".data");
    b.data("gui.test.windows", new Uint8Array(1024), ".data");
    b.data("gui.test.fontOwners", new Uint8Array(65536), ".data");
    b.data("gui.test.textLayout", new Uint8Array(96), ".data");
    const stat = (index: number) => ({
        rip: "gui.test.stats",
        addend: index * 8,
    });
    const bump = (a: Assembler, index: number) => {
        a.load("rax", stat(index));
        a.add("rax", 1);
        a.store(stat(index), "rax");
    };
    prependFunctionBuiltin(b, "gui.test.stat", "guiStat", 1, "rt.globalObject");
    b.fn("gui.test.stat.code", 8, (a) => {
        a.movsd("xmm0", { base: "r8", disp: 8 });
        a.cvttsd2si("rax", "xmm0");
        a.shl("rax", 3);
        a.lea("r10", { rip: "gui.test.stats" });
        a.add("r10", "rax");
        a.load("rax", { base: "r10" });
        a.cvtsi2sd("xmm0", "rax");
        a.mov("rax", 3);
        a.store({ base: "rcx" }, "rax");
        a.storesd({ base: "rcx", disp: 8 }, "xmm0");
    });
    function stub(name: string, body: (a: Assembler) => void, frame = 8) {
        b.fn("gui.test." + name, frame, body);
        replaceImport(program, "gui.import." + name, "gui.test." + name);
    }
    b.data("gui.test.backend", new TextEncoder().encode("GdkWaylandDisplay\0"));
    for (const name of [...guiSurfaceCalls, "g_type_name_from_instance"])
        stub(name, (a) => {
            if (!options.surface) {
                a.mov("rax", 0);
                return;
            }
            if (name === "g_type_name_from_instance") {
                a.lea("rax", { rip: "gui.test.backend" });
                return;
            }
            if (name === "gdk_frame_clock_get_timings") {
                a.mov("rax", "rsi"); // use the frame counter as a fake timing handle
                return;
            }
            if (name === "gdk_frame_timings_get_complete") {
                const done = a.unique("complete");
                a.mov("rax", 0xfeedbeef00000000n);
                a.cmp("rdi", 17); // current timing is incomplete; previous is complete
                a.jcc("e", done);
                a.add("rax", 1);
                a.label(done);
                return;
            }
            const results: Record<string, number | bigint> = {
                gtk_native_get_surface: 0x1234567887654321n,
                gdk_surface_get_mapped: 1,
                gdk_surface_get_display: 0x1000,
                gdk_surface_get_width: 760,
                gdk_surface_get_height: 650,
                gdk_surface_get_scale_factor: 2,
                gdk_surface_get_frame_clock: 0x2000,
                gdk_frame_clock_get_frame_counter: 17,
                gdk_frame_clock_get_timings: 0x3000,
                gdk_frame_timings_get_presentation_time: 4294967303,
                gdk_frame_timings_get_complete: 1,
            };
            a.mov("rax", results[name] ?? 0);
        });
    stub("gtk_init_check", (a) => {
        bump(a, 6);
        a.mov(
            "rax",
            options.initFails ? 0xfeedbeef00000000n : 0xfeedbeef00000001n,
        );
    });
    stub("gtk_window_new", (a) => {
        bump(a, 0);
        const done = a.unique("new");
        if (options.failNew) {
            a.cmp("rax", 1);
            a.jcc("ne", done);
            a.mov("rax", 0);
            const end = a.unique("end");
            a.jmp(end);
            a.label(done);
            a.lea("rax", { rip: "gui.test.windows" });
            a.label(end);
        } else {
            a.shl("rax", 3);
            a.lea("r10", { rip: "gui.test.windows" });
            a.add("rax", "r10");
        }
    });
    stub("gtk_window_set_title", (a) => {
        a.load("rax", { base: "rsi" }, 8);
        a.store(stat(24), "rax");
        a.mov("rax", 0);
    });
    stub("gtk_window_set_icon_name", (a) => {
        const cleared = a.unique("clearedIcon");
        a.mov("rax", 0);
        a.test("rsi", "rsi");
        a.jcc("e", cleared);
        a.load("rax", { base: "rsi" }, 8);
        a.label(cleared);
        a.store(stat(25), "rax");
    });
    stub("gtk_window_is_active", (a) => {
        if (options.activeFromIterations) {
            a.load("rax", stat(3));
            a.and("rax", 1);
            a.mov("r10", 0xfeedbeef00000000n);
            a.or("rax", "r10");
        } else a.mov("rax", 0xfeedbeef00000000n);
    });
    stub("gtk_window_set_default_size", (a) => {
        a.mov("rax", 0);
    });
    stub("gtk_window_present", (a) => {
        a.mov("rax", 0);
    });
    stub(
        "g_signal_connect_data",
        (a) => {
            const input = a.unique("input"),
                endSignal = a.unique("endSignal");
            a.lea("rax", { rip: "gui.closeSignal" });
            a.cmp("rsi", "rax");
            a.jcc("ne", input);
            // These are actual SysV arguments after the production Win64 adapter.
            a.load("rax", { base: "rcx", disp: R.window });
            a.cmp("rdi", "rax");
            failIf(a, "ne");
            a.lea("rax", { rip: "gui.closeSignal" });
            a.cmp("rsi", "rax");
            failIf(a, "ne");
            a.lea("rax", { rip: "gui.closeCallback" });
            a.cmp("rdx", "rax");
            failIf(a, "ne");
            a.cmp("r8", 0);
            failIf(a, "ne");
            a.cmp("r9", 0);
            failIf(a, "ne");
            bump(a, 7);
            const done = a.unique("connected");
            if (options.failConnect) {
                a.cmp("rax", 1);
                a.jcc("ne", done);
                a.mov("rax", 0);
                const end = a.unique("end");
                a.jmp(end);
                a.label(done);
                a.mov("rax", 11);
                a.label(end);
            } else a.mov("rax", 11);
            a.jmp(endSignal);
            a.label(input);
            a.mov("rax", 12);
            a.label(endSignal);
        },
        40,
    );
    stub(
        "g_signal_handler_disconnect",
        (a) => {
            const input = a.unique("input");
            a.cmp("rsi", 11);
            a.jcc("ne", input);
            bump(a, 2);
            a.label(input);
        },
        40,
    );
    stub(
        "gtk_window_destroy",
        (a) => {
            // Invalidation precedes GTK destruction, including nested signals.
            a.lea("rsi", { rip: "gui.records" });
            a.mov("r10", guiSlots);
            const loop = a.unique("invalidated");
            a.label(loop);
            a.load("rax", { base: "rsi", disp: R.window });
            a.cmp("rax", "rdi");
            failIf(a, "e");
            a.add("rsi", R.size);
            a.sub("r10", 1);
            a.jcc("ne", loop);
            bump(a, 1);
            // A synchronously arriving old signal must not revive slot zero.
            a.lea("rsi", { rip: "gui.records" });
            a.call("gui.closeCallback");
            a.load("rax", { rip: "gui.records", addend: R.close });
            a.cmp("rax", 0);
            failIf(a, "ne");
        },
        40,
    );
    for (const [name, value] of [
        ["gtk_widget_get_width", options.width ?? 640],
        ["gtk_widget_get_height", options.height ?? 480],
        ["gtk_widget_get_scale_factor", options.scale ?? 2],
    ] as const)
        stub(name, (a) => {
            if (
                name === "gtk_widget_get_width" &&
                options.widthFromIterations
            ) {
                a.load("rax", stat(3));
                a.add("rax", value);
                a.mov("r10", 0xfeedbeef00000000n);
                a.or("rax", "r10");
            } else a.mov("rax", 0xfeedbeef00000000n | BigInt(value >>> 0));
        });
    stub("g_get_monotonic_time", (a) => a.load("rax", stat(5)));
    stub("g_usleep", (a) => a.store(stat(4), "rdi"));
    stub(
        "g_main_context_iteration",
        (a) => {
            if (options.iterationWait) {
                // The real Nona wait primitive makes timer progress during an
                // open synthetic session deterministic without a busy loop.
                a.mov("rcx", options.iterationWait);
                a.callImport("Sleep");
            }
            a.cmp("rdi", 0);
            failIf(a, "ne");
            a.cmp("rsi", 0);
            failIf(a, "ne");
            bump(a, 3);
            if (options.drawOnIteration) {
                a.mov("rax", 1);
                a.store(stat(18), "rax");
                a.load("r8", stat(17));
                const noArea = a.unique("noArea");
                a.test("r8", "r8");
                a.jcc("e", noArea);
                a.mov("rdi", 0x2000);
                a.mov("rsi", 0x3000);
                a.mov("rdx", 640);
                a.mov("rcx", 480);
                a.call("gui.drawCallback");
                a.label(noArea);
                a.mov("rax", 0);
                a.store(stat(18), "rax");
            }
            if (options.closeOnIteration !== undefined) {
                const done = a.unique("noClose");
                a.cmp("rax", options.closeOnIteration);
                a.jcc("ne", done);
                a.lea("rsi", {
                    rip: "gui.records",
                    addend: (options.closeSlot ?? 0) * R.size,
                });
                a.load("rdi", { base: "rsi", disp: R.window });
                a.call("gui.closeCallback");
                a.cmp("rax", 1);
                failIf(a, "ne");
                a.label(done);
            }
            a.load("rax", stat(5));
            // A continuously ready source must advance the deterministic clock.
            a.add("rax", options.dispatchMicros ?? (options.busy ? 250 : 0));
            a.store(stat(5), "rax");
            a.mov(
                "rax",
                options.busy ? 0xfeedbeef00000001n : 0xfeedbeef00000000n,
            );
        },
        40,
    );
    // Window-only probes never invoke rendering. Resolve its optional native
    // imports so CPU/ABI probes remain runnable on a Windows host without GTK.
    for (const [, name] of guiRenderCalls)
        stub(
            name,
            (a) => {
                if (!options.render) {
                    a.mov("rax", 0);
                    return;
                }
                if (name.startsWith("gtk_")) {
                    a.load("rax", stat(18));
                    a.test("rax", "rax");
                    failIf(a, "ne");
                }
                if (name === "cairo_recording_surface_create") {
                    bump(a, 8);
                    a.mov("rax", 0x1000);
                } else if (name === "g_try_malloc0") {
                    a.cmp("rdi", 40);
                    failIf(a, "ne");
                    bump(a, 22);
                    a.mov("r10", 40);
                    a.imul("rax", "r10");
                    a.cmp("rax", 65536 - 40);
                    failIf(a, "ae");
                    a.lea("r10", { rip: "gui.test.fontOwners" });
                    a.add("rax", "r10");
                } else if (name === "cairo_surface_destroy") bump(a, 9);
                else if (name === "cairo_create") {
                    bump(a, 10);
                    a.mov("rax", 0x3000);
                } else if (name === "cairo_destroy") bump(a, 11);
                else if (name === "cairo_paint") bump(a, 12);
                else if (name === "gtk_drawing_area_new") {
                    bump(a, 13);
                    a.mov("rax", 0x2000);
                } else if (name === "gtk_widget_queue_draw") bump(a, 14);
                else if (name === "gtk_drawing_area_set_draw_func") {
                    a.store(stat(16), "rsi");
                    a.store(stat(17), "rdx");
                    a.mov("rax", 0);
                } else if (name === "cairo_image_surface_create_from_png") {
                    bump(a, 19);
                    a.mov("rax", 0x5000);
                } else if (
                    name === "cairo_image_surface_get_width" ||
                    name === "cairo_image_surface_get_height"
                )
                    a.mov("rax", 0xfeedbeef00000002n);
                else if (name === "cairo_surface_status" && options.failImage) {
                    const good = a.unique("good"),
                        end = a.unique("end");
                    a.cmp("rdi", 0x5000);
                    a.jcc("ne", good);
                    a.mov("rax", 0xfeedbeef00000012n);
                    a.jmp(end);
                    a.label(good);
                    a.mov("rax", 0xfeedbeef00000000n);
                    a.label(end);
                } else if (
                    name === "cairo_status" ||
                    name === "cairo_surface_status"
                )
                    a.mov("rax", 0xfeedbeef00000000n);
                else if (name === "FcConfigAppFontAddFile")
                    a.mov("rax", 0xfeedbeef00000001n);
                else if (name === "pango_attr_foreground_alpha_new") {
                    a.store(stat(guiPangoForegroundAlphaStat), "rdi");
                    a.lea("rax", { rip: "gui.test.textLayout" });
                } else if (
                    [
                        "pango_layout_get_iter",
                        "pango_layout_iter_get_line_readonly",
                        "pango_attr_list_new",
                        "pango_attr_foreground_new",
                    ].includes(name)
                )
                    a.lea("rax", { rip: "gui.test.textLayout" });
                else if (name === "pango_layout_iter_get_line_extents") {
                    for (const [reg, values] of [
                        ["rsi", [1024, 3072, 30720, 14336]],
                        ["rdx", [0, 0, 32768, 19456]],
                    ] as const)
                        for (const [i, value] of values.entries()) {
                            a.mov("rax", value);
                            a.store({ base: reg, disp: i * 4 }, "rax", 32);
                        }
                } else if (name === "pango_layout_iter_get_baseline")
                    a.mov("rax", 15360);
                else if (
                    [
                        "pango_cairo_font_map_new",
                        "pango_font_map_create_context",
                        "pango_layout_new",
                        "pango_font_description_new",
                        "FcInitLoadConfigAndFonts",
                    ].includes(name)
                ) {
                    bump(a, 20);
                    a.mov("rax", 0x4000);
                } else if (name === "g_object_unref") {
                    const done = a.unique("unrefDone");
                    a.cmp("rdi", guiProbeAccessibilityObject);
                    a.jcc("e", done);
                    bump(a, 21);
                    a.cmp("rdi", 0x4000); // probe-owned Pango object
                    a.jcc("ne", done);
                    bump(a, 28);
                    a.label(done);
                } else if (
                    ["pango_font_description_free", "FcConfigDestroy"].includes(
                        name,
                    )
                ) {
                    bump(a, 21);
                    bump(a, 28);
                } else a.mov("rax", 0);
            },
            40,
        );
    for (const [, name] of [...guiInputCalls, ...guiTextCalls])
        stub(
            name,
            (a) => {
                if (name === "gtk_widget_set_size_request") {
                    a.store(stat(26), "rsi");
                    a.store(stat(27), "rdx");
                }
                if (name === "g_object_new") {
                    a.mov("rax", guiProbeAccessibilityObject);
                } else if (name === "g_object_ref_sink") {
                    a.mov("rax", "rdi");
                } else {
                    a.mov("rax", name.endsWith("_new") ? 0x6000 : 0);
                }
            },
            40,
        );
    return program;
}
