// Bounded bench-only reader for QEMU -d in_asm,exec,nochain. Labels add no
// instructions. Site IDs are local to one map, never a persistent profile.
export function traceReader(symbols) {
    const events = new Map();
    const lookups = new Map(),
        methods = new Map(),
        guards = new Map();
    for (const [name, address] of Object.entries(symbols)) {
        const lookup = /^(.*?)\$callbench\.lookup\.([^$]+)\$(.+)$/.exec(name);
        const method =
            /^(.*?)\$callbench\.method\.(enter|fast|fallback)\$(.+)$/.exec(
                name,
            );
        const guard = /^(.*?)\$callbench\.guard\.(enter|hit)\$(.+)$/.exec(name);
        let event;
        if (lookup) {
            const id = name;
            lookups.set(id, {
                id,
                key: lookup[2],
                entries: 0,
                methodEntries: 0,
                methodMisses: 0,
                methodBypasses: 0,
                slowLookups: 0,
            });
            event = { kind: "lookup", id };
        } else if (method) {
            const id = `${method[1]}$${method[3]}`;
            if (!methods.has(id))
                methods.set(id, { id, entries: 0, fast: 0, fallback: 0 });
            event = { kind: method[2], id };
        } else if (guard) {
            const id = `${guard[1]}$${guard[3]}`;
            if (!guards.has(id)) guards.set(id, { id, entries: 0, hits: 0 });
            event = { kind: "guard", phase: guard[2], id };
        } else if (name === "rt.icMethod") event = { kind: "methodEntry" };
        else if (name === "rt.icMethod.callbenchBypass")
            event = { kind: "methodBypass" };
        else if (name === "rt.icMethod.callbenchMiss")
            event = { kind: "methodMiss" };
        else if (name === "rt.icGet.callbenchSlow")
            event = { kind: "slowLookup" };
        if (event) events.set(address, [...(events.get(address) ?? []), event]);
    }
    const blocks = new Map();
    let building, currentLookup;
    let executions = 0;
    return {
        line(line) {
            if (/^OBJD-T:|^0x[0-9a-f]+:\s*$/i.test(line))
                throw new Error(
                    "disassembling QEMU required; byte-only trace rejected",
                );
            if (line.startsWith("IN:")) {
                building = [];
                return;
            }
            const instruction = /^0x([0-9a-f]+):/i.exec(line);
            if (instruction && building) {
                const address = parseInt(instruction[1], 16);
                building.push(address);
                blocks.set(building[0], building);
                return;
            }
            const trace = /^Trace \d+:.*\[[^/]+\/([0-9a-f]+)\//i.exec(line);
            if (!trace) return;
            const address = parseInt(trace[1], 16);
            const block = blocks.get(address);
            if (!block)
                throw new Error(
                    `missing translation block ${trace[1]}; disassembling QEMU required`,
                );
            executions++;
            for (const pc of block)
                for (const event of events.get(pc) ?? []) {
                    if (event.kind === "lookup") {
                        currentLookup = lookups.get(event.id);
                        currentLookup.entries++;
                    } else if (event.kind === "methodEntry") {
                        if (currentLookup) currentLookup.methodEntries++;
                    } else if (event.kind === "methodBypass") {
                        if (currentLookup) currentLookup.methodBypasses++;
                    } else if (event.kind === "methodMiss") {
                        if (currentLookup) currentLookup.methodMisses++;
                    } else if (event.kind === "slowLookup") {
                        if (currentLookup) currentLookup.slowLookups++;
                    } else if (event.kind === "guard")
                        guards.get(event.id)[
                            event.phase === "enter" ? "entries" : "hits"
                        ]++;
                    else
                        methods.get(event.id)[
                            event.kind === "enter" ? "entries" : event.kind
                        ]++;
                }
        },
        result() {
            for (const entry of methods.values()) {
                if (entry.entries !== entry.fast + entry.fallback)
                    throw new Error(
                        `incomplete method guard trace: ${entry.id}`,
                    );
            }
            return {
                executions,
                lookups: [...lookups.values()],
                methods: [...methods.values()],
                guards: [...guards.values()].map((entry) => ({
                    ...entry,
                    misses: entry.entries - entry.hits,
                })),
            };
        },
    };
}
