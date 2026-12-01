"""Isolated hosted lifecycle diagnostics; never a release acceptance receipt."""
import contextlib
import hashlib
import json
import os
from pathlib import Path
import sys
import time

from desktop_receipts import observed_surface, validate

TOKEN = "NONA_GUI_LIFECYCLE_DIAGNOSTIC"
ORIGINAL = dict(action=8, ready=60, application=80, outer=180)
DIAGNOSTIC = dict(action=24, ready=60, application=240, outer=360)


def environment(diagnostic, inherited):
    result = dict(inherited, NONA_GUI_ACCEPTANCE="1")
    result.pop(TOKEN, None)  # canonical launch AND direct drive enforce this
    if diagnostic: result[TOKEN] = "x11-1-forced"
    return result


def sha256(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def record_deadline(destination, binary, error, events, observation, app):
    ready = any(e["type"] == "ready" and e["pid"] == app.pid for e in events)
    status = app.poll()
    watchdog = any(e["type"] == "deadline" and e["pid"] == app.pid for e in events)
    waiting = observation.get("waiting")
    native_input = (any(observed_surface(e, "x11") and e["pid"] == app.pid for e in events)
                    and any(e["type"] == "state" and e["pid"] == app.pid for e in events))
    action_deadline = (isinstance(error, TimeoutError) and waiting and waiting != "application ready"
                       and str(error).startswith("observation deadline awaiting " + waiting + ";")
                       and status is None and native_input)
    # The real watchdog can still be draining its child when failure unwinds.
    if ready and (action_deadline or (watchdog and status in [None, 91])):
        (destination / "APPLICATION-DEADLINE.json").write_text(json.dumps(dict(
            kind="canonical-application-deadline", owned_pid=app.pid, process_status=status,
            reason="application-watchdog" if watchdog else "application-observation-deadline",
            waiting=waiting, error=repr(error), sha256=sha256(binary),
            monotonic_ms=round(time.monotonic()*1000)), indent=2))


def eligible(canonical, binary):
    try:
        canonical = Path(canonical)
        result = json.loads((canonical / "APPLICATION-DEADLINE.json").read_text())
        return (result["kind"] == "canonical-application-deadline"
                and result["sha256"] == sha256(binary) and not (canonical / "PASS.json").exists())
    except (OSError, ValueError, KeyError, TypeError):
        return False


def check_invocation(args, environ):
    assert environ.get("GITHUB_ACTIONS") == "true" and environ.get("RUNNER_ENVIRONMENT") == "github-hosted", "lifecycle diagnostic is hosted-only"
    assert args.backend == "x11" and args.scale == 1, "only X11 1x diagnostic is authorized"
    assert not (args.service_diagnostic or args.live_scale or args.allocation_negatives or args.expect_allocation_failure), "diagnostic requires the unmodified full production sequence"
    canonical, destination = Path(args.canonical_output).resolve(), Path(args.output).resolve()
    assert canonical.parent == destination.parent and canonical != destination, "diagnostic needs a separate sibling directory"
    assert eligible(canonical, args.binary), "no matching canonical app deadline"
    build = json.loads(Path(args.binary).with_name("compiler.json").read_text())
    assert build["target"] == "linux-x64" and build["gcStress"] is True, "diagnostic requires production forced-GC ELF"
    # drive is launched by launch into its newly created evidence directory.
    if getattr(args, "mode", "launch") == "launch":
        assert not destination.exists(), "diagnostic output must be fresh"


class Timing:
    def __init__(self):
        self.ready = None
        self.ended = None
        self.cleanup_started = None
        self.driver_budget_armed = None
        self.driver_budget_disarmed = None
        self.records = []

    @contextlib.contextmanager
    def observing(self, description, seconds):
        started = time.monotonic()
        actual = seconds if self.ready is None else min(DIAGNOSTIC["action"], max(0, self.ready+240-started))
        record = dict(description=description, started_monotonic_ms=round(started*1000),
                      canonical_deadline_monotonic_ms=round((started+seconds)*1000),
                      diagnostic_deadline_monotonic_ms=round((started+actual)*1000), status="failed")
        self.records.append(record)
        try:
            yield actual
            record["status"] = "observed"
        finally:
            ended = time.monotonic()
            record.update(ended_monotonic_ms=round(ended*1000), actual_elapsed_ms=round((ended-started)*1000),
                          canonical_exceeded=ended > started+seconds)
            if description == "application ready" and record["status"] == "observed": self.ready = ended

    def lifetime(self):
        if self.ready is None: return {}
        result = dict(ready_observed_monotonic_ms=round(self.ready*1000),
                      cleanup_started_monotonic_ms=round(self.cleanup_started*1000) if self.cleanup_started is not None else None,
                      cleanup_finished_monotonic_ms=round(self.ended*1000) if self.ended is not None else None)
        if self.driver_budget_armed is not None:
            result.update(driver_budget_armed_monotonic_ms=round(self.driver_budget_armed*1000),
                          driver_budget_disarmed_monotonic_ms=round(self.driver_budget_disarmed*1000) if self.driver_budget_disarmed is not None else None,
                          driver_budget_deadline_monotonic_ms=round((self.driver_budget_armed+240)*1000))
        return result

    def first_exceedance(self):
        candidates = [r for r in self.records if r["canonical_exceeded"]]
        return min(candidates, key=lambda r: r["canonical_deadline_monotonic_ms"]) if candidates else None


def application_watchdog(events):
    # performance.now() is application-relative, not the driver's monotonic
    # clock. Compare its own arm/disarm edges, never ready observation or reap.
    ready = next(e for e in events if e["type"] == "ready")
    owned = [e for e in events if e["pid"] == ready["pid"]]
    armed = ready["lifecycleArmedAtMs"]
    disarmed = next((e for e in owned if e["type"] == "watchdog-disarmed"), None)
    active = owned[:owned.index(disarmed)+1] if disarmed else owned
    ended = disarmed["lifecycleDisarmedAtMs"] if disarmed else active[-1]["time"]
    deadline = armed + ORIGINAL["application"]*1000
    first = next((e for e in active if (e["lifecycleDisarmedAtMs"] if e is disarmed else e["time"]) > deadline), None)
    return dict(clock="application-performance", armed_application_ms=armed,
                disarmed_application_ms=ended if disarmed else None,
                observed_until_application_ms=ended, actual_elapsed_ms=ended-armed,
                canonical_deadline_application_ms=deadline,
                diagnostic_deadline_application_ms=armed+DIAGNOSTIC["application"]*1000,
                canonical_exceeded=ended > deadline, first_exceedance=first)


def cleanup(destination):
    result = {}
    for name in ["application", "driver", "display", "window-manager"]:
        path = destination / (name + ".pid")
        if not path.exists():
            result[name] = "not-started"
            continue
        try:
            os.killpg(int(path.read_text()), 0)
            result[name] = True
        except ProcessLookupError:
            result[name] = False
    return result


def write_receipt(destination, launch_error=None):
    def read(name):
        path = destination / name
        return json.loads(path.read_text()) if path.exists() else None
    result = dict(kind="full-lifecycle-diagnostic", release_acceptance=False, status="failed",
                  launcher_failure=launch_error,
                  original_deadlines_seconds=ORIGINAL, diagnostic_deadlines_seconds=DIAGNOSTIC)
    try:
        for name in ["environment", "image", "diagnostic-timing", "driver-budget"]:
            if (destination / (name+".json")).exists(): result[name] = read(name+".json")
        exceedances = [result.get("diagnostic-timing", {}).get("first_exceedance")]
        outer = result.get("driver-budget")
        if outer and outer["canonical_exceeded"]: exceedances.append(outer)
        # Ordering is only meaningful within one clock. App watchdog evidence
        # below retains its separate performance.now() edges and first event.
        result["first_canonical_exceedance_clock"] = "driver-monotonic"
        result["first_canonical_exceedance"] = min((e for e in exceedances if e), key=lambda e: e["canonical_deadline_monotonic_ms"], default=None)
        result["application_exit"] = read("application-exit.json")
        result["driver_exit"] = read("driver-exit.json")
        result["cleanup_groups_alive"] = cleanup(destination)
        events = [json.loads(line) for line in (destination / "events.jsonl").read_text().splitlines()]
        # Raw events retain every timer/Promise/stdout. Keep actual app clocks,
        # sessions, folder results and all lifecycle edges in the summary too.
        result["application_lifecycle"] = [e for e in events if e["type"] not in ["surface", "timer", "promise", "stdout"]]
        ready = next(e for e in events if e["type"] == "ready")
        result["application_event_horizon_after_ready_ms"] = events[-1]["time"]-ready["time"]
        lifetime = result.get("diagnostic-timing", {}).get("lifetime", {})
        result["application_watchdog"] = watchdog = application_watchdog(events)
        result["canonical_lifetime_crossed_in_app_events"] = watchdog["canonical_exceeded"]
        result["first_app_event_beyond_canonical_lifetime"] = watchdog["first_exceedance"]
        if lifetime.get("cleanup_finished_monotonic_ms") is not None:
            result["driver_ready_to_cleanup_elapsed_ms"] = lifetime["cleanup_finished_monotonic_ms"]-lifetime["ready_observed_monotonic_ms"]
        assert watchdog["disarmed_application_ms"] is not None, "missing application watchdog disarm"
        assert result["application_exit"] == result["driver_exit"] == 0, "abnormal diagnostic exit"
        assert all(v is False for v in result["cleanup_groups_alive"].values()), "missing or live owned process group"
        assert launch_error is None, "launcher failed: " + str(launch_error)
        result["validation"] = validate(events, "x11", 1, captures=read("captures.json"))
        result["status"] = "completed"
    except Exception as error:
        result["failure"] = repr(error)
    (destination / "LIFECYCLE-DIAGNOSTIC.json").write_text(json.dumps(result, ensure_ascii=False, indent=2))
    return result


if __name__ == "__main__":
    sys.exit(0 if eligible(sys.argv[1], sys.argv[2]) else 1)
