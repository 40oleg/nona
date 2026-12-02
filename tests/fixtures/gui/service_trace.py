"""Decode fixture-native numeric records only after owned-process teardown."""
from contextlib import contextmanager
import json
import struct

CAPACITY = 262144
SIZE = 64 + CAPACITY * 32


def decode(destination, stem="controls", discovery="controls.discovery.jsonl"):
    manifest = json.loads((destination / (stem + ".service-schema.json")).read_text(encoding="utf-8"))
    raw = (destination / (stem + ".service.bin")).read_bytes()
    count, dropped = struct.unpack_from("<QQ", raw)
    if len(raw) != SIZE or count > CAPACITY:
        raise ValueError("Invalid native service trace")
    events = []
    for i in range(count):
        ns, phase, arg, detail = struct.unpack_from("<QQqq", raw, 64 + i * 32)
        events.append(dict(monotonic_ms=ns / 1e6, phase=manifest["phases"][str(phase)],
                           arg=arg, detail=detail))
    polls, iterations, sleeps = [], [], []
    current, iteration, sleep = None, None, None
    for event in events:
        phase, at = event["phase"], event["monotonic_ms"]
        if phase == "native.gui.enter":
            current = dict(start_ms=at, operation=event["arg"], budget_ms=event["detail"],
                           iterations=0, dispatched=0, iteration_ms=0, sleep_ms=0, requested_sleep_us=0)
            polls.append(current)
        elif phase == "native.gui.exit" and current is not None:
            current.update(end_ms=at, elapsed_ms=at-current["start_ms"])
            current = None
        elif phase == "native.iteration.enter":
            iteration = at
        elif phase == "native.iteration.exit" and iteration is not None:
            duration = at-iteration
            iterations.append(dict(start_ms=iteration, end_ms=at, dispatched=bool(event["arg"])))
            if current is not None:
                current["iterations"] += 1
                current["dispatched"] += bool(event["arg"])
                current["iteration_ms"] += duration
            iteration = None
        elif phase == "native.sleep.enter":
            sleep = (at, event["arg"], bool(event["detail"]))
        elif phase == "native.sleep.exit" and sleep is not None:
            sleeps.append(dict(start_ms=sleep[0], end_ms=at, requested_us=sleep[1],
                               pending_before=sleep[2]))
            if current is not None:
                current["sleep_ms"] += at-sleep[0]
                current["requested_sleep_us"] += sleep[1]
            sleep = None
    gui_polls = [p for p in polls if p["operation"] in [3, 12]]
    gaps = [dict(start_ms=a["end_ms"], end_ms=b["start_ms"],
                 elapsed_ms=b["start_ms"]-a["end_ms"])
            for a, b in zip(gui_polls, gui_polls[1:]) if "end_ms" in a]
    if events and gui_polls and gui_polls[0]["start_ms"] > events[0]["monotonic_ms"]:
        start, end = events[0]["monotonic_ms"], gui_polls[0]["start_ms"]
        gaps.insert(0, dict(start_ms=start, end_ms=end, elapsed_ms=end-start, initial=True))
    queries, receipts = [], []
    discovery = destination / discovery
    for line in discovery.read_text(encoding="utf-8").splitlines() if discovery.exists() else []:
        receipt = json.loads(line)
        receipts.append(receipt)
    # Include the final unserviced interval before driver cleanup, even if there
    # is never another poll. Do not count postmortem driver work as app latency.
    cleanup = next((r["monotonic_ms"] for r in reversed(receipts)
                    if r.get("stage") == "cleanup" and r.get("process_status") is None), None)
    observed_end = events[-1]["monotonic_ms"] if events else 0
    if not dropped and cleanup is not None:
        observed_end = max(observed_end, cleanup)
    if events and not gui_polls:
        # With no poll, the whole observed interval is unserviced. The same
        # overflow boundary above applies; cleanup cannot extend a full capture.
        start = events[0]["monotonic_ms"]
        if observed_end > start:
            gaps.append(dict(start_ms=start, end_ms=observed_end,
                             elapsed_ms=observed_end-start, initial=True, final=True))
    if gui_polls and "end_ms" in gui_polls[-1]:
        end = gui_polls[-1]["end_ms"]
        if observed_end > end:
            gaps.append(dict(start_ms=end, end_ms=observed_end, elapsed_ms=observed_end-end, final=True))
    def correlate(start, end):
        # Capture overflow censors all later time; it is not evidence of an
        # idle/stalled application after the final retained native record.
        end = min(end, observed_end)
        overlap = lambda a, b: max(0, min(end, b) - max(start, a))
        relevant = [p for p in gui_polls if overlap(p["start_ms"], p.get("end_ms", observed_end))]
        return dict(outside_poll_ms=sum(overlap(g["start_ms"], g["end_ms"]) for g in gaps),
                    iteration_ms=sum(overlap(i["start_ms"], i["end_ms"]) for i in iterations),
                    unfinished_iteration_ms=overlap(iteration, observed_end) if iteration is not None else 0,
                    dispatched=sum(i["dispatched"] for i in iterations if start <= i["end_ms"] <= end),
                    sleep_ms=sum(overlap(s["start_ms"], s["end_ms"]) for s in sleeps),
                    unfinished_sleep_ms=overlap(sleep[0], observed_end) if sleep is not None else 0,
                    polls=len(relevant), zero_budget_polls=sum(p["budget_ms"] == 0 for p in relevant))
    observations, awaiting = [], {}
    for receipt in receipts:
        for query in receipt.get("queries", []):
            start = query["started_monotonic_ms"]
            end = start + query.get("elapsed_ms", 0)
            queries.append(dict(operation=query["operation"], start_ms=start, end_ms=end,
                                status=query["status"], **correlate(start, end)))
        key = (receipt.get("owned_pid"), receipt.get("description"))
        if receipt.get("stage") == "awaiting":
            awaiting[key] = receipt["monotonic_ms"]
        elif receipt.get("stage") in ["observed", "failed"] and key in awaiting:
            start, end = awaiting.pop(key), receipt["monotonic_ms"]
            observations.append(dict(description=key[1], start_ms=start, end_ms=end,
                                     status=receipt["stage"], capture_end_ms=min(end, observed_end),
                                     **correlate(start, end)))
    return dict(version=1, clock="CLOCK_MONOTONIC", count=count, dropped=dropped,
                capture_status="truncated" if dropped else "captured" if count else "empty",
                observed_end_ms=observed_end,
                events=events, polls=polls, gaps=gaps, sleeps=sleeps, queries=queries, observations=observations,
                # An entry without an exit is retained; SIGKILL/throw is not completion.
                incomplete_native=current, incomplete_iteration_ms=iteration,
                incomplete_sleep=sleep)


@contextmanager
def capture(destination, stem="controls", discovery="controls.discovery.jsonl"):
    # Preallocate once, before launch. MAP_SHARED retains records even on SIGKILL.
    with (destination / (stem + ".service.bin")).open("wb") as output:
        output.truncate(SIZE)
    try:
        yield
    finally:
        try:
            result = decode(destination, stem, discovery)
        except Exception as error:
            result = dict(version=1, decode_error=str(error))
        (destination / (stem + ".service.json")).write_text(json.dumps(result, separators=(",", ":")), encoding="utf-8")
