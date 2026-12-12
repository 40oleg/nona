import type { Assembler } from "../backend/machine/context.js";

// All storage is native, process owned. No managed Value crosses a callback.
export const GuiControl = {
    size: 320,
    widget: 0,
    wrapper: 8,
    owner: 16,
    generation: 24,
    id: 32,
    epoch: 40,
    kind: 48,
    revision: 56,
    muted: 64,
    seen: 72,
    key: 80,
    focus: 88,
    click: 96,
    attached: 104,
    layout: 112,
    content: 120, // owned off-tree button candidate; zero outside transactions
    // Per-kind storage shared by password, textview and dropdown. Guard reads
    // and cleanup with kind before accessing any of these layouts.
    secret: 192,
    delegate: 200,
    secretMirror: 208,
    secretInsert: 216,
    secretDelete: 224,
    secretVisibility: 232,
    buffer: 192,
    scroller: 200,
    preedit: 208,
    shortcutHeld: 216,
    insertSignal: 224,
    preeditSignal: 232,
    bufferSignal: 240,
    viewport: 248,
    popupKey: 192,
    popupKeyPressed: 200,
    popupKeyReleased: 208,
    selection: 256,
    pendingSelection: 264,
    selected: 272,
    selectionList: 280,
    popover: 288,
    selectionSignal: 296,
    closedSignal: 304,
    programmaticFocus: 312,
} as const;
export const GuiEvent = {
    size: 128,
    owner: 0,
    generation: 8,
    id: 16,
    epoch: 24,
    code: 32,
    value: 40,
    modifiers: 48,
    revision: 56,
    text: 64,
    x: 72,
    y: 80,
    dx: 88,
    dy: 96,
} as const;

// R10: window record (128 bytes) -> its synthetic control (GuiControl.size bytes).
export function windowControl(a: Assembler) {
    a.lea("r11", { rip: "gui.records" });
    a.sub("r10", "r11");
    a.shr("r10", 7);
    a.mov("r11", GuiControl.size);
    a.imul("r10", "r11");
    a.lea("r11", { rip: "gui.input.windows" });
    a.add("r10", "r11");
}
