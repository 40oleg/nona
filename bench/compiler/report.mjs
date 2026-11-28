export const successful = (r) =>
    r?.status === 0 &&
    !r.signal &&
    !r.timedOut &&
    !r.error &&
    r.cleanupComplete !== false &&
    !r.interrupted?.length;
export const compareResults = (a, b) =>
    successful(a) &&
    successful(b) &&
    a.stdout === b.stdout &&
    a.stderr === b.stderr &&
    a.stdoutSha256 === b.stdoutSha256 &&
    a.stderrSha256 === b.stderrSha256;
export const overhead = (plain, diagnostic) =>
    plain > 0 && diagnostic > 0 ? diagnostic / plain : null;

// A cleanly supervised timeout is publishable as a censored observation.
// Incomplete cleanup/cancellation is an invalid run even on the final attempt.
export function acceptableAttempt(r) {
    return (
        !r.error &&
        !r.interrupted?.length &&
        r.cleanupComplete !== false &&
        !r.execution?.interrupted?.length &&
        r.execution?.cleanupComplete !== false &&
        (r.timedOut || (successful(r) && r.validated))
    );
}

// Only closed intervals have timing totals. Open spans retain their begin time;
// killing a process must never fabricate an end event or a completed duration.
export function summarizeTrace(text) {
    const stack = [],
        phases = {};
    let truncatedTail = false,
        last = -Infinity;
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i++) {
        if (!lines[i]) continue;
        let event;
        try {
            event = JSON.parse(lines[i]);
        } catch {
            if (i === lines.length - 1) {
                truncatedTail = true;
                break;
            }
            throw new Error("Malformed profile trace at line " + (i + 1));
        }
        if (!Number.isFinite(event.ms) || event.ms < last)
            throw new Error("Non-monotonic profile trace");
        last = event.ms;
        if (event.event === "begin") {
            if (event.parent !== (stack.at(-1)?.id ?? 0))
                throw new Error("Unbalanced profile trace parent");
            stack.push({ ...event, childMs: 0 });
        } else if (event.event === "end") {
            const begin = stack.pop();
            if (!begin || begin.id !== event.id)
                throw new Error("Unbalanced profile trace end");
            const duration = event.ms - begin.ms;
            const row = (phases[begin.phase] ??= {
                calls: 0,
                inclusiveMs: 0,
                exclusiveMs: 0,
            });
            row.calls++;
            row.inclusiveMs += duration;
            row.exclusiveMs += duration - begin.childMs;
            if (stack.length) stack.at(-1).childMs += duration;
        } else throw new Error("Unknown profile trace event");
    }
    return {
        phases,
        open: stack,
        truncatedTail,
        clock: "Date.now milliseconds, clamped against backward clock changes",
    };
}

export function renderReport(attempts) {
    const rows = [
        "| Compiler | Case | Budget, s | Cache | Attempt | Elapsed, s | Peak RSS, KiB | Outcome |",
        "| --- | --- | ---: | --- | ---: | ---: | ---: | --- |",
    ];
    for (const a of attempts)
        rows.push(
            `| ${a.compiler} | ${a.caseName} | ${a.timeoutSeconds} | ${a.cacheState}${a.cacheState === "retained" && !a.cachePopulatedBefore ? " (empty)" : ""} | ${a.repetition} | ${a.elapsedSeconds.toFixed(3)} | ${a.peakRssKiB} | ${a.timedOut ? "timeout (censored)" : !successful(a) ? `failure ${a.status ?? a.signal ?? a.error}` : a.validated ? "verified" : "unverified output"} |`,
        );
    return (
        rows.join("\n") +
        "\n\nTimeouts are observations at their stated budget, never successful build times. Empty/retained refers to compiler cache only; filesystem cache is uncontrolled. RSS is a per-process high-water maximum, not aggregate tree RSS.\n"
    );
}
