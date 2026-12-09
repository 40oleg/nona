import { test } from "node:test";
import assert from "node:assert/strict";
import { StackMapTable } from "../src/runtime/stack-maps.js";
import {
    guiServiceProbe,
    serviceTraceBytes,
} from "./helpers/gui-service-trace.js";

for (const stress of [false, true]) {
    test(`GUI actual desktop diagnostic retains stdout/layout/native phases (GC stress ${stress})`, () => {
        const result = guiServiceProbe(
            stress,
            "/tmp/desktop.service.bin",
            "desktop",
        );
        const phases = Object.values(result.phases);
        for (const phase of [
            "fixture.appendLog",
            "fixture.stdout",
            "managed.render",
            "managed.scene",
            "managed.scenePacket",
            "managed.textScenePacket",
            "managed.copySceneRange",
            "managed.repeatSceneRecords",
            "native.packet-allocate",
            "native.byte-view",
            "native.scalar-view",
            "native.data-view",
            "native.template-move",
            "native.range-copy",
            "managed.decode",
            "native.scene",
            "native.drawText",
            "nona:gui.service",
            "node:child_process.run",
            "timers.pollNetwork",
        ])
            assert.ok(phases.includes(phase + ".enter"), phase);
        // Confirm the linked implementation behind the private raw template's
        // copyWithin call, rather than assuming V8's same-buffer behavior.
        const move = result.program.fragments.find(
            (f) => f.name === "rt.typedArrayCopyWithin.fn.code",
        );
        assert.ok(move?.fixups.some((f) => f.target === "rt.moveBytes"));
        assert.equal(result.image[0], 0x7f);
    });
    test(`GUI service diagnostic cross-links real fixture (GC stress ${stress})`, () => {
        const result = guiServiceProbe(stress, "/tmp/controls.service.bin");
        assert.equal(result.bytes, serviceTraceBytes);
        assert.match(result.costs.scope, /nested spans overlap/);
        assert.equal(result.image[0], 0x7f);
        const fragments = result.program.fragments;
        const maps = fragments.filter((f) => f.name.endsWith(".maps"));
        assert.ok(maps.length > 0);
        for (const map of maps) {
            const base = map.fixups.find(
                (x) => x.offset === StackMapTable.code,
            );
            assert.equal(base?.kind, "va64", map.name);
            assert.equal(base?.target, map.name.slice(0, -5), map.name);
            assert.equal(base?.addend, 0, map.name);
        }
        const wrappers = fragments.filter((f) =>
            f.name.startsWith("service.wrap."),
        );
        const wrappedNames = new Set(wrappers.map((f) => f.name));
        const redirected = fragments.filter(
            (f) =>
                !wrappedNames.has(f.name) &&
                f.fixups.some((x) => wrappedNames.has(x.target)),
        );
        // Calls/direct entries and stored callable identities still use wrappers.
        assert.ok(redirected.some((f) => f.section === ".text"));
        assert.ok(redirected.some((f) => f.section === ".rdata"));
        assert.ok(wrappers.some((f) => f.name.endsWith(".direct")));
        for (const phase of [
            "nona:gui.service",
            "nona:gui.poll",
            "node:child_process.poll",
            "node:child_process.run",
            "timers.pollNetwork",
            "timers.callback",
            "fixture.background",
            "native.gui",
            "native.iteration",
            "native.sleep",
            "native.reserve",
            "native.take",
            "native.set-text",
            "managed.acceptControlState",
            "managed.deliverElementEvent",
            "managed.renderText",
            "managed.render",
            "managed.textScenePacket",
            "managed.properties",
            "child.pipe-ready",
            "child.sys-poll",
            "child.sys-read",
            "stream.queueReadable",
            "stream.flowReadable",
            "jobs.flush",
            "buffer.from",
            "process.build",
            "builtin.array-map",
            "builtin.array-sort",
        ])
            assert.ok(
                Object.values(result.phases).includes(phase + ".enter"),
                phase,
            );
        for (const edge of ["enter", "exit"])
            for (const metric of [
                "allocations",
                "collections",
                "survivors",
                "sweeps",
            ])
                assert.ok(
                    Object.values(result.phases).includes(
                        "timers.pollNetwork.cost." + edge + "." + metric,
                    ),
                    "missing cumulative cost: " + edge + " " + metric,
                );
        assert.ok(
            !Object.values(result.phases).some((name) =>
                name.startsWith("native.iteration.cost."),
            ),
            "GLib iterations must not generate four extra records per edge",
        );
        for (const phase of [
            "input.control.generation-revision",
            "input.control.muted-kind",
            "input.owner.generation-closing",
            "input.head.code-revision",
            "input.packet.code-revision",
            "input.setter.widget",
        ])
            assert.ok(Object.values(result.phases).includes(phase), phase);
        for (const phase of [
            "input.setter.widget-first-byte",
            "input.head.text-value",
            "input.packet.bytes-value",
        ])
            assert.ok(!Object.values(result.phases).includes(phase), phase);
    });
}
