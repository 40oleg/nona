import type { ReadCacheOptions } from "./read-cache-layout.js";
import {
    createAssembler,
    currentNativeTarget,
    Assembler,
} from "../backend/machine/context.js";
import type {
    NamedFragment,
    ImportSymbol,
    UnwindFunction,
} from "../backend/machine/model.js";
export interface RuntimeRequest {
    operations: ReadonlySet<string>;
    propertyCache?: ReadCacheOptions;
    /** Link the native RegExp engine hooks (default true). */ regexpEngine?: boolean;
    /** Link the native literal replaceAll hook (default true). */ regexpReplaceAll?: boolean;
    realms?: number;
    /** Link the normalization tables (default true). */ unicodeNormalization?: boolean;
    /** Link the half-precision built-ins (default true). */ float16?: boolean;
    /** Write bounded collection diagnostics at process exit. */ gcProfile?: string;
}
export interface RuntimeBundle {
    fragments: NamedFragment[];
    imports: ImportSymbol[];
    functions: UnwindFunction[];
}
export class RuntimeBuilder {
    bundle: RuntimeBundle = { fragments: [], imports: [], functions: [] };
    /** The float16 part is linked: Float16Array (element type 12) exists. */
    float16 = true;
    propertyCache: ReadCacheOptions = {};
    gcProfile = false;
    readonly gcProfileSites = new Map<string, number>();
    private profileAssembler(a: Assembler, name: string): void {
        if (!this.gcProfile) return;
        a.allocationProfileSite = () => {
            const previous = this.gcProfileSites.get(name);
            if (previous !== undefined) return previous;
            const id =
                this.gcProfileSites.size < 2047
                    ? this.gcProfileSites.size + 1
                    : 0;
            this.gcProfileSites.set(name, id);
            return id;
        };
    }
    fn(name: string, size: number, body: (a: Assembler) => void): void {
        const a = createAssembler(name);
        this.profileAssembler(a, name);
        a.sub("rsp", size);
        const p = a.offset;
        body(a);
        a.add("rsp", size);
        a.ret();
        a.label(name + ".end");
        this.bundle.fragments.push({ ...a.finish(), name, section: ".text" });
        this.bundle.functions.push({
            begin: name,
            end: name + ".end",
            prologSize: p,
            stackAllocation: size,
            savedRegisters: [],
        });
    }
    /** A function without a frame of its own (a stub that works on its caller's stack); body ends with a jump. */
    raw(name: string, body: (a: Assembler) => void): void {
        const a = createAssembler(name);
        this.profileAssembler(a, name);
        body(a);
        a.label(name + ".end");
        this.bundle.fragments.push({ ...a.finish(), name, section: ".text" });
        this.bundle.functions.push({
            begin: name,
            end: name + ".end",
            prologSize: 0,
            stackAllocation: 0,
            savedRegisters: [],
        });
    }
    data(
        name: string,
        bytes: Uint8Array,
        section: ".rdata" | ".data" = ".rdata",
    ): void {
        this.bundle.fragments.push({
            name,
            section,
            alignment: 8,
            bytes,
            fixups: [],
            symbols: {},
        });
    }
}
export const slot = (disp: number) => ({ base: "rsp" as const, disp });

/** Compose native exit writers; neither writer may allocate or change exit status. */
export function appendExitHook(bundle: RuntimeBundle, target: string): void {
    const hook = bundle.fragments.find((f) => f.name === "rt.exitHook")!;
    const previous = hook.fixups[0]?.target;
    if (previous) {
        const b = new RuntimeBuilder();
        const chain = target + ".exitChain";
        b.fn(chain, 40, (a) => {
            a.call(previous);
            a.call(target);
        });
        bundle.fragments.push(...b.bundle.fragments);
        bundle.functions.push(...b.bundle.functions);
        target = chain;
    }
    hook.fixups = [{ offset: 0, kind: "va64", target, addend: 0 }];
}
/** Conditional failure keeps the caller's aligned frame and unwind chain. */
export function failIf(
    a: Assembler,
    c: import("../backend/machine/context.js").Condition,
    target = "rt.fail",
): void {
    const inverse = {
        e: "ne",
        ne: "e",
        l: "ge",
        le: "g",
        g: "le",
        ge: "l",
        b: "ae",
        be: "a",
        a: "be",
        ae: "b",
        p: "np",
        np: "p",
        s: "ns",
        ns: "s",
        o: "no",
        no: "o",
    } as const;
    const skip = a.unique("noError");
    a.jcc(inverse[c], skip);
    a.call(target);
    a.label(skip);
}
