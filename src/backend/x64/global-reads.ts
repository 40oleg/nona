import type { Assembler, Mem } from "./assembler.js";
import type { Operation } from "../../ir/model.js";
import type { EmitContext } from "./operations.js";

/** Global lookup, including the original callable captured by a trusted module. */
export function emitGlobalRead(
    a: Assembler,
    op: Extract<Operation, { kind: "readGlobalProperty" }>,
    context: Pick<
        EmitContext,
        "privateGlobal" | "globalProperties" | "fragments" | "literal"
    >,
    functionId: string,
    value: (slot: number) => Mem,
    payload: (slot: number) => Mem,
    pointer: (register: "rcx", slot: number) => void,
): void {
    const { privateGlobal, globalProperties, fragments, literal } = context;
    // codegen.ts supplies this capability only for a linker-owned module body.
    // Ordinary code, including nested functions, still resolves a JS global.
    const captured =
        privateGlobal && Object.hasOwn(privateGlobal, op.name)
            ? privateGlobal[op.name]
            : undefined;
    if (captured) {
        a.mov("rax", 5);
        a.store(value(op.dest), "rax");
        a.lea("rax", { rip: captured });
        a.store(payload(op.dest), "rax");
        return;
    }
    // Prelude code is shared by every program and cannot know which
    // names a script declares, so only user code gets the fast path.
    const prelude = functionId.startsWith("js.regexpVm."),
        notBinding =
            !prelude && !globalProperties.some((p) => p.name === op.name);
    pointer("rcx", op.dest);
    a.lea("rdx", { rip: literal(op.name) });
    a.mov("r8", (op.allowMissing ? 1 : 0) | (notBinding ? 2 : 0));
    if (notBinding) {
        const cache = "gc." + fragments.length;
        fragments.push({
            name: cache,
            section: ".data",
            alignment: 8,
            bytes: new Uint8Array(16),
            fixups: [],
            symbols: {},
        });
        a.lea("r9", { rip: cache });
        a.call("rt.readGlobalCached");
    } else a.call("rt.readGlobalProperty");
}
