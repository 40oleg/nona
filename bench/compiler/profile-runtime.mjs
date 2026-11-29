// Deliberately restricted to APIs supported by bootstrap-selfhost's native CLI.
import { appendFileSync } from "node:fs";
let serial = 0;
const stack = [];
let previous = 0;
function now() {
    previous = Math.max(previous, Date.now());
    return previous;
}
export function profileEnter(phase) {
    const path = process.env.NONA_PROFILE;
    if (!path) return 0;
    const id = ++serial;
    appendFileSync(
        path,
        JSON.stringify({
            event: "begin",
            id,
            parent: stack.length ? stack[stack.length - 1] : 0,
            phase,
            ms: now(),
        }) + "\n",
    );
    stack.push(id);
    return id;
}
export function profileExit(id) {
    if (!id) return;
    appendFileSync(
        process.env.NONA_PROFILE,
        JSON.stringify({ event: "end", id, ms: now() }) + "\n",
    );
    stack.pop();
}
