// Historical ba2a38e7 framing baseline for isolated cold compiled comparisons.
// Production and desktop acceptance never use this file.
function appendLog(value, final = false) {
    value = pendingLog + value;
    let start = 0,
        completed = 0;
    // Validate/count even discarded history, without constructing a string,
    // calling a retention helper or shifting the array for every input line.
    while (start < value.length) {
        const end = value.indexOf("\n", start),
            stop = end < 0 ? value.length : end;
        // The demo's numbered child records are short. Fail explicitly on a
        // broken producer rather than retain unlimited data or split its text.
        if (stop - start > 4096)
            throw new RangeError("Child stdout line exceeds 4096 characters");
        if (end < 0) break;
        completed++;
        start = end + 1;
    }
    pendingLog = value.slice(start);
    const finalLine = final && pendingLog.length > 0;
    // A final unterminated line keeps its trailing CR; only CRLF removes it.
    if (finalLine) {
        completed++;
        start = value.length + 1;
        pendingLog = "";
    }
    if (!completed) return;
    let tail = -1;
    if (completed > 28) {
        tail = start - 1;
        for (let i = 0; i < 28; i++) tail = value.lastIndexOf("\n", tail - 1);
    }
    const retained = value.slice(tail + 1, start - 1).split("\n");
    for (let i = 0; i < retained.length; i++)
        if (
            !(finalLine && i === retained.length - 1) &&
            retained[i].endsWith("\r")
        )
            retained[i] = retained[i].slice(0, -1);
    logs =
        completed >= 28
            ? retained
            : logs
                  .slice(Math.max(0, logs.length + completed - 28))
                  .concat(retained);
    lines += completed;
    if (!disposed) logText.update({ text: logs.join("\n") });
}
