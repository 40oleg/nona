import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { guiManagedSource } from "./helpers/gui-native.js";

function managed() {
    const packets: Uint32Array[] = [];
    const context: any = {
        TextEncoder,
        TextDecoder,
        process: { execPath: "/app/demo" },
        performance: { now: () => 0 },
        __nonaIoLoop() {},
        __nonaGui(packet: Uint32Array) {
            if (packet[0] === 1) {
                packet[1] = 0;
                packet[2] = 1;
            }
            if (packet[0] === 6) packets.push(packet.slice());
            return 0;
        },
    };
    runInNewContext(
        guiManagedSource +
            "\nglobalThis.api = {Window, Element, state, acceptControlState, deliverElementEvent};",
        context,
    );
    return { ...context.api, packets };
}

function control(packet: Uint32Array) {
    for (let i = 0; i < packet[10]!; i++) {
        const word = 160 + i * 32;
        if (packet[word] === 13) return word;
    }
    assert.fail("missing native password opcode");
}
function text(packet: Uint32Array, at: number) {
    const offset = packet[at]!;
    if (!offset) return "";
    const raw = new Uint8Array(packet.buffer);
    return new TextDecoder().decode(
        raw.subarray(offset, raw.indexOf(0, offset)),
    );
}

test("password API carries application text without an accessible-label fallback, including incremental updates", () => {
    const m = managed();
    const entry = new m.Element("password", { text: "Dummy-Ж🐈" });
    const window = new m.Window().setRoot(entry).open();
    assert.equal(entry.properties.role, "password");
    for (const value of ["Dummy-Ж🐈", "different-ю", ""]) {
        entry.update({ text: value });
        assert.equal(entry.properties.text, value);
        const packet = m.packets.at(-1)!;
        const at = control(packet);
        assert.equal(text(packet, at + 1), value);
        assert.equal(text(packet, at + 30), "");
    }
    entry.update({ accessibleName: "Database password", text: "second-dummy" });
    let packet = m.packets.at(-1)!;
    assert.equal(text(packet, control(packet) + 30), "Database password");
    entry.update({ accessibleName: "" });
    packet = m.packets.at(-1)!;
    assert.equal(text(packet, control(packet) + 30), "");
    window.dispose();
});

test("password application input, Unicode limit, clearing and disposal preserve ordinary-entry behavior", () => {
    const m = managed();
    assert.throws(
        () => new m.Element("password", { text: "🐈".repeat(1025) }),
        /1024/,
    );
    const secret = new m.Element("password", { text: "🐈".repeat(1024) });
    assert.throws(() => secret.update({ role: "textbox" }), /role/);
    const regular = new m.Element("entry", { text: "Visible-Контроль" });
    const root = new m.Element("column", {}, [secret, regular]);
    const window = new m.Window().setRoot(root).open();
    let received = "";
    secret.on("input", (event: any) => (received = event.text));
    const state = m.state(secret);
    const event = {
        code: 5,
        text: "committed-Ж",
        value: 0,
        revision: state.revision,
    };
    m.acceptControlState(secret, event);
    m.deliverElementEvent(secret, "input", event);
    assert.equal(received, "committed-Ж");
    assert.equal(secret.properties.text, "committed-Ж");
    const revision = state.revision;
    secret.update({ text: "" });
    assert.equal(state.revision, revision + 1);
    secret.dispose();
    assert.equal(secret.disposed, true);
    regular.update({ text: "still-visible" });
    assert.equal(regular.properties.role, "textbox");
    assert.equal(regular.properties.text, "still-visible");
    window.dispose();
});
