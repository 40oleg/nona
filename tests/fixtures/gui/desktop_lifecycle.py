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


class CanonicalApplicationDeadline(AssertionError):
    """A reaped failing driver with live owned desktop infrastructure."""


def confirm_deadline(destination):
    # Called only after the launcher's owned contexts unwind successfully with
    # CanonicalApplicationDeadline. Teardown/startup/outer wait failures cannot
    # confirm a tentative application receipt left by the driver.
    path = destination / "APPLICATION-DEADLINE.json"
    if path.exists():
        result = json.loads(path.read_text())
        result["launcher_confirmed"] = True
        path.write_text(json.dumps(result, indent=2))


def environment(diagnostic, inherited):
    result = dict(inherited, NONA_GUI_ACCEPTANCE="1")
    result.pop(TOKEN, None)  # canonical launch AND direct drive enforce this
    # Retain the existing token so every backend replays the exact production
    # ELF. Matrix identity is established by the checked canonical receipt.
    if diagnostic: result[TOKEN] = "x11-1-forced"
    return result


def sha256(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def configuration(backend, scale, live_scale):
    assert backend in ["x11", "wayland"] and type(scale) is int and scale in [1, 2], "invalid physical matrix row"
    assert type(live_scale) is bool and live_scale == (backend == "wayland" and scale == 1), "invalid live-scale setting"
    return dict(backend=backend, scale=scale, live_scale=live_scale)


def production_image(image, digest):
    return image["sha256"] == digest and image["build"] == "production" and image["allocation_fault"] is None


def record_deadline(destination, binary, error, events, observation, app, *, backend, scale, live_scale):
    identity = configuration(backend, scale, live_scale)
    compiler = json.loads(Path(binary).with_name("compiler.json").read_text())
    digest = sha256(binary)
    image = json.loads((destination / "image.json").read_text())
    if compiler["target"] != "linux-x64" or compiler["gcStress"] is not True or not production_image(image, digest): return
    if any(e["pid"] != app.pid for e in events) or any(e["type"] in ["late-control", "child-error", "overflow"] for e in events): return
    ready = any(e["type"] == "ready" and e.get("lifecycleBudgetMs") == ORIGINAL["application"]*1000 for e in events)
    status = app.poll()
    watchdog = any(e["type"] == "deadline" and e["pid"] == app.pid for e in events)
    waiting = observation.get("waiting")
    surfaces = [e for e in events if observed_surface(e, backend)]
    native_input = (surfaces and surfaces[0].get("scaleFactor") == scale
                    and surfaces[0].get("backend") == ("GdkX11Display" if backend == "x11" else "GdkWaylandDisplay")
                    and any(e["type"] == "state" and e["pid"] == app.pid for e in events))
    observation_deadline = (isinstance(error, TimeoutError) and waiting and waiting != "application ready"
                            and str(error).startswith("observation deadline awaiting " + waiting + ";"))
    watchdog_exit = (isinstance(error, AssertionError) and waiting and waiting != "application ready"
                     and str(error) == "owned process exited while awaiting " + waiting + ": 91")
    # Only a wait's own deadline or the observed real application watchdog can
    # admit a replay. A watchdog trace cannot excuse an unrelated assertion.
    if ready and native_input and ((observation_deadline and status is None)
                                  or (watchdog and status in [None, 91] and (observation_deadline or watchdog_exit))):
        (destination / "APPLICATION-DEADLINE.json").write_text(json.dumps(dict(
            kind="canonical-application-deadline", owned_pid=app.pid, process_status=status,
            reason="application-watchdog" if watchdog else "application-observation-deadline",
            waiting=waiting, error=repr(error), sha256=digest, compiler=compiler, **identity,
            monotonic_ms=round(time.monotonic()*1000)), indent=2))


def eligible(canonical, binary, backend, scale, live_scale):
    try:
        identity = configuration(backend, scale, live_scale)
        canonical = Path(canonical)
        result = json.loads((canonical / "APPLICATION-DEADLINE.json").read_text())
        image = json.loads((canonical / "image.json").read_text())
        compiler = json.loads(Path(binary).with_name("compiler.json").read_text())
        digest = sha256(binary)
        return (result["kind"] == "canonical-application-deadline"
                and result["launcher_confirmed"] is True
                and all(result[k] == v for k, v in identity.items())
                and result["sha256"] == digest and production_image(image, digest)
                and result["compiler"] == compiler and compiler["gcStress"] is True and compiler["target"] == "linux-x64"
                and not (canonical / "PASS.json").exists())
    except (OSError, ValueError, KeyError, TypeError, AssertionError):
        return False


def check_invocation(args, environ):
    assert environ.get("GITHUB_ACTIONS") == "true" and environ.get("RUNNER_ENVIRONMENT") == "github-hosted", "lifecycle diagnostic is hosted-only"
    configuration(args.backend, args.scale, args.live_scale)
    assert not (args.service_diagnostic or args.allocation_negatives or args.expect_allocation_failure), "diagnostic requires the unmodified full production sequence"
    canonical, destination = Path(args.canonical_output).resolve(), Path(args.output).resolve()
    assert canonical.parent == destination.parent and canonical != destination, "diagnostic needs a separate sibling directory"
    assert eligible(canonical, args.binary, args.backend, args.scale, args.live_scale), "no matching canonical app deadline"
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
        environment, image = result["environment"], result["image"]
        identity = configuration(environment["requested_backend"], environment["requested_scale"], environment["requested_live_scale"])
        canonical = environment["canonical_deadline"]
        assert all(canonical[k] == v for k, v in identity.items()), "canonical matrix identity mismatch"
        assert production_image(image, canonical["sha256"]), "canonical production ELF mismatch"
        assert environment["compiler"]["target"] == "linux-x64" and environment["compiler"]["gcStress"] is True, "not a forced-GC production ELF"
        result["validation"] = validate(events, **identity, captures=read("captures.json"))
        result["status"] = "completed"
    except Exception as error:
        result["failure"] = repr(error)
    (destination / "LIFECYCLE-DIAGNOSTIC.json").write_text(json.dumps(result, ensure_ascii=False, indent=2))
    return result


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("canonical")
    parser.add_argument("binary")
    parser.add_argument("--backend", required=True, choices=["x11", "wayland"])
    parser.add_argument("--scale", required=True, type=int, choices=[1, 2])
    parser.add_argument("--live-scale", action="store_true")
    args = parser.parse_args()
    sys.exit(0 if eligible(args.canonical, args.binary, args.backend, args.scale, args.live_scale) else 1)
