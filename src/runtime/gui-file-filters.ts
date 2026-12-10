import { RuntimeBuilder, slot } from "./abi.js";
import { renderCall as call } from "./gui-render-api.js";
import { GuiChooser as Q } from "./gui-input-records.js";

// Private command 21: header/title/initialFolder followed by up to eight
// 1168-byte filter slots at 4800. Each slot has name[128], two u32 counts,
// padding, and eight rule[128] strings at 144 (patterns, then MIME types).
// Validation completes before allocation or GTK calls. The caller copies the
// bounded packet into native storage; no list/filter retains managed memory.
export function fileFilters(b: RuntimeBuilder) {
    b.fn("gui.file.stringValid", 40, (a) => {
        const no = a.unique("no"),
            yes = a.unique("yes"),
            loop = a.unique("loop"),
            done = a.unique("done");
        a.load("rax", { base: "rcx", disp: 127 }, 8);
        a.test("rax", "rax");
        a.jcc("ne", no);
        a.mov("r8", 0);
        a.mov("r9", 0);
        a.label(loop);
        a.mov("r10", "rcx");
        a.add("r10", "r8");
        a.load("rax", { base: "r10" }, 8);
        a.test("rax", "rax");
        a.jcc("e", yes);
        a.cmp("rax", 32);
        a.jcc("b", no);
        a.cmp("rax", 127);
        a.jcc("e", no);
        const next = a.unique("next"),
            mime = a.unique("mime");
        a.cmp("rdx", 0);
        a.jcc("e", next);
        a.cmp("rdx", 2);
        a.jcc("e", mime);
        for (const char of [47, 92]) {
            a.cmp("rax", char);
            a.jcc("e", no);
        }
        a.jmp(next);
        a.label(mime);
        const slash = a.unique("slash"),
            wildcard = a.unique("wildcard"),
            token = a.unique("token");
        a.cmp("rax", 47);
        a.jcc("e", slash);
        a.cmp("rax", 42);
        a.jcc("e", wildcard);
        for (const [lo, hi] of [
            [48, 57],
            [65, 90],
            [97, 122],
        ] as const) {
            const skip = a.unique("skip");
            a.cmp("rax", lo);
            a.jcc("b", skip);
            a.cmp("rax", hi);
            a.jcc("be", token);
            a.label(skip);
        }
        for (const char of "!#$&^_.+-") {
            a.cmp("rax", char.charCodeAt(0));
            a.jcc("e", token);
        }
        a.jmp(no);
        a.label(slash);
        a.test("r8", "r8");
        a.jcc("e", no);
        a.test("r9", "r9");
        a.jcc("ne", no);
        a.mov("r9", "r8");
        a.jmp(next);
        a.label(wildcard);
        a.test("r9", "r9");
        a.jcc("e", no);
        a.mov("r11", "r9");
        a.add("r11", 1);
        a.cmp("r8", "r11");
        a.jcc("ne", no);
        a.load("rax", { base: "r10", disp: 1 }, 8);
        a.test("rax", "rax");
        a.jcc("ne", no);
        a.label(token);
        a.label(next);
        a.add("r8", 1);
        a.jmp(loop);
        a.label(yes);
        a.test("r8", "r8");
        a.jcc("e", no);
        const valid = a.unique("valid");
        a.cmp("rdx", 2);
        a.jcc("ne", valid);
        a.test("r9", "r9");
        a.jcc("e", no);
        a.add("r9", 1);
        a.cmp("r8", "r9");
        a.jcc("be", no);
        a.label(valid);
        call(a, "g_utf8_validate", ["rcx", -1, 0]);
        a.shl("rax", 32);
        a.shr("rax", 32);
        a.jmp(done);
        a.label(no);
        a.mov("rax", 0);
        a.label(done);
    });
    b.fn("gui.file.validate", 104, (a) => {
        const no = a.unique("no"),
            done = a.unique("done"),
            loop = a.unique("loop"),
            yes = a.unique("yes");
        a.cmp("rdx", 4800);
        a.jcc("b", no);
        a.store(slot(48), "rcx");
        a.load("rax", { base: "rcx", disp: 40 }, 32);
        a.cmp("rax", 8);
        a.jcc("a", no);
        a.store(slot(56), "rax");
        a.mov("r10", 1168);
        a.imul("rax", "r10");
        a.add("rax", 4800);
        a.cmp("rdx", "rax");
        a.jcc("b", no);
        for (const offset of [575, 4735]) {
            a.load("rax", { base: "rcx", disp: offset }, 8);
            a.test("rax", "rax");
            a.jcc("ne", no);
        }
        a.load("rax", { base: "rcx", disp: 640 }, 8);
        a.test("rax", "rax");
        const local = a.unique("local");
        a.jcc("e", local);
        a.cmp("rax", 47);
        a.jcc("ne", no);
        a.label(local);
        a.load("rax", { base: "rcx", disp: 60 }, 32);
        a.test("rax", "rax");
        a.jcc("e", no);
        a.cmp("rax", 0x7fffffff);
        a.jcc("a", no);
        for (const offset of [64, 640]) {
            a.load("rcx", slot(48));
            a.add("rcx", offset);
            call(a, "g_utf8_validate", ["rcx", -1, 0]);
            a.shl("rax", 32);
            a.shr("rax", 32);
            a.test("rax", "rax");
            a.jcc("e", no);
        }
        a.load("rcx", slot(48));
        a.add("rcx", 4800);
        a.store(slot(48), "rcx");
        a.label(loop);
        a.load("rax", slot(56));
        a.test("rax", "rax");
        a.jcc("e", yes);
        a.load("rcx", slot(48));
        a.mov("rdx", 0);
        a.call("gui.file.stringValid");
        a.test("rax", "rax");
        a.jcc("e", no);
        a.load("r10", slot(48));
        a.load("rax", { base: "r10", disp: 128 }, 32);
        a.cmp("rax", 8);
        a.jcc("a", no);
        a.store(slot(64), "rax");
        a.load("r11", { base: "r10", disp: 132 }, 32);
        a.cmp("r11", 8);
        a.jcc("a", no);
        a.add("rax", "r11");
        a.test("rax", "rax");
        a.jcc("e", no);
        a.cmp("rax", 8);
        a.jcc("a", no);
        a.store(slot(72), "rax");
        a.mov("rax", 0);
        a.store(slot(80), "rax");
        const rule = a.unique("rule");
        a.label(rule);
        a.load("rax", slot(80));
        a.shl("rax", 7);
        a.load("rcx", slot(48));
        a.add("rcx", "rax");
        a.add("rcx", 144);
        a.load("rax", slot(80));
        a.load("r10", slot(64));
        a.mov("rdx", 1);
        a.cmp("rax", "r10");
        const pattern = a.unique("pattern");
        a.jcc("b", pattern);
        a.mov("rdx", 2);
        a.label(pattern);
        a.call("gui.file.stringValid");
        a.test("rax", "rax");
        a.jcc("e", no);
        a.load("rax", slot(80));
        a.add("rax", 1);
        a.store(slot(80), "rax");
        a.load("r10", slot(72));
        a.cmp("rax", "r10");
        a.jcc("b", rule);
        a.load("rax", slot(48));
        a.add("rax", 1168);
        a.store(slot(48), "rax");
        a.load("rax", slot(56));
        a.sub("rax", 1);
        a.store(slot(56), "rax");
        a.jmp(loop);
        a.label(yes);
        a.mov("rax", 1);
        a.jmp(done);
        a.label(no);
        a.mov("rax", 0);
        a.label(done);
    });
    b.fn("gui.file.filters", 120, (a) => {
        a.store(slot(48), "rcx");
        a.store(slot(56), "rdx");
        a.load("rax", { base: "rdx", disp: 40 }, 32);
        a.store(slot(64), "rax");
        const yes = a.unique("yes"),
            failed = a.unique("failed"),
            done = a.unique("done"),
            loop = a.unique("loop");
        a.test("rax", "rax");
        a.jcc("e", yes);
        call(a, "gtk_file_filter_get_type", []);
        call(a, "g_list_store_new", ["rax"]);
        a.load("r10", slot(48));
        a.store({ base: "r10", disp: Q.filters }, "rax");
        a.test("rax", "rax");
        a.jcc("e", failed);
        a.load("rax", slot(56));
        a.add("rax", 4800);
        a.store(slot(56), "rax");
        a.label(loop);
        call(a, "gtk_file_filter_new", []);
        a.store(slot(72), "rax");
        a.test("rax", "rax");
        a.jcc("e", failed);
        call(a, "gtk_file_filter_set_name", [slot(72), slot(56)]);
        a.load("r10", slot(56));
        a.load("rax", { base: "r10", disp: 128 }, 32);
        a.store(slot(80), "rax");
        a.load("r11", { base: "r10", disp: 132 }, 32);
        a.add("rax", "r11");
        a.store(slot(88), "rax");
        a.mov("rax", 0);
        a.store(slot(96), "rax");
        const rule = a.unique("rule"),
            pattern = a.unique("pattern"),
            next = a.unique("next");
        a.label(rule);
        a.load("rax", slot(96));
        a.shl("rax", 7);
        a.load("rdx", slot(56));
        a.add("rdx", "rax");
        a.add("rdx", 144);
        a.load("rax", slot(96));
        a.load("r10", slot(80));
        a.cmp("rax", "r10");
        a.jcc("b", pattern);
        call(a, "gtk_file_filter_add_mime_type", [slot(72), "rdx"]);
        a.jmp(next);
        a.label(pattern);
        call(a, "gtk_file_filter_add_pattern", [slot(72), "rdx"]);
        a.label(next);
        a.load("rax", slot(96));
        a.add("rax", 1);
        a.store(slot(96), "rax");
        a.load("r10", slot(88));
        a.cmp("rax", "r10");
        a.jcc("b", rule);
        a.load("r10", slot(48));
        a.load("rcx", { base: "r10", disp: Q.filters });
        call(a, "g_list_store_append", ["rcx", slot(72)]);
        // Both GtkFileDialog and the retained GListStore hold references. The
        // first filter is the default; the host chooser exposes alternatives.
        a.load("r10", slot(48));
        a.load("rcx", { base: "r10", disp: Q.dialog });
        a.load("rdx", { base: "r10", disp: Q.filters });
        call(a, "gtk_file_dialog_set_filters", ["rcx", "rdx"]);
        a.load("r10", slot(48));
        a.load("rdx", { base: "r10", disp: Q.packet });
        a.load("rax", { base: "rdx", disp: 40 }, 32);
        a.load("r11", slot(64));
        a.cmp("rax", "r11");
        const notFirst = a.unique("notFirst");
        a.jcc("ne", notFirst);
        a.load("rcx", { base: "r10", disp: Q.dialog });
        call(a, "gtk_file_dialog_set_default_filter", ["rcx", slot(72)]);
        a.label(notFirst);
        call(a, "g_object_unref", [slot(72)]);
        a.load("rax", slot(56));
        a.add("rax", 1168);
        a.store(slot(56), "rax");
        a.load("rax", slot(64));
        a.sub("rax", 1);
        a.store(slot(64), "rax");
        a.jcc("ne", loop);
        a.label(yes);
        a.mov("rax", 1);
        a.jmp(done);
        a.label(failed);
        a.mov("rax", 0);
        a.label(done);
    });
}
