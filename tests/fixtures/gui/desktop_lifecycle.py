"""Desktop budget contracts and isolated, non-acceptance lifecycle diagnostics."""
import contextlib
import hashlib
import json
import math
import os
from pathlib import Path
import sys
import time

from desktop_receipts import observed_surface, validate

TOKEN = "NONA_GUI_LIFECYCLE_DIAGNOSTIC"
FORCED_TOKEN = "NONA_GUI_CANONICAL_GC"
SERVICE_TOKEN = "NONA_GUI_SERVICE_LIFETIME"
SELECTION_TOKEN = "NONA_GUI_SELECTION_GC"
ALLOCATION_TOKEN = "NONA_GUI_ALLOCATION_PROBE"
MODE_TOKENS = (TOKEN, FORCED_TOKEN, SERVICE_TOKEN, SELECTION_TOKEN, ALLOCATION_TOKEN)
ORIGINAL = dict(action=8, ready=60, application=80, outer=180)
CANONICAL = dict(action=8, ready=60, application=180, outer=255)
MULTILINE_CANONICAL = dict(action=8, ready=60, application=300, outer=375)
SERVICE = dict(action=8, ready=60, application=240, outer=330)
DIAGNOSTIC = dict(action=24, ready=60, application=240, outer=360)
SELECTION = dict(action=8, ready=60, overflow=45, overflow_snapshot=8, application=210, outer=180)
# A complete 256-option popup publishes over 2,700 live AT-SPI replies.
# The stress runner served 912 requests in the original eight seconds.
FORCED_SELECTION = dict(action=8, ready=60, overflow=75, overflow_snapshot=40, application=300, outer=360)


def forced_production(binary, *, image="desktop"):
    # Bind the flags to the actual canonical desktop bytes, never its directory
    # name, a matrix/environment hint, or a neighbouring instrumented image.
    try:
        binary = Path(binary)
        compiler = json.loads(binary.with_name("compiler.json").read_text())
        return (binary.name == image and compiler["target"] == "linux-x64"
                and compiler["gcStress"] is True
                and production_image(compiler["images"][image], sha256(binary)))
    except (OSError, ValueError, KeyError, TypeError):
        return False


def contract(args):
    if args.lifecycle_diagnostic:
        return dict(mode="lifecycle-diagnostic", deadlines_seconds=DIAGNOSTIC)
    if getattr(args, "service_diagnostic", False):
        return dict(mode="service-diagnostic", deadlines_seconds=SERVICE)
    if getattr(args, "selection", False):
        forced = not args.expect_allocation_failure and forced_production(args.binary, image="selection")
        return dict(mode="forced-selection" if forced else "selection",
                    deadlines_seconds=FORCED_SELECTION if forced else SELECTION)
    forced = not args.expect_allocation_failure and forced_production(args.binary)
    if forced and getattr(args, "multiline", False):
        return dict(mode="forced-canonical", deadlines_seconds=MULTILINE_CANONICAL)
    return dict(mode="forced-canonical" if forced else "ordinary", deadlines_seconds=CANONICAL if forced else ORIGINAL)


def run_environment(args, inherited):
    mode = contract(args)["mode"]
    result = environment(args.lifecycle_diagnostic, inherited,
                         forced=mode == "forced-canonical", service=mode == "service-diagnostic")
    if mode == "forced-selection": result[SELECTION_TOKEN] = "1"
    if args.expect_allocation_failure: result[ALLOCATION_TOKEN] = "1"
    return result


def require_ready_contract(events, pid, selected):
    ready = [e for e in events if e["type"] == "ready"]
    assert len(ready) == 1 and ready[0]["pid"] == pid, "missing or foreign application ready"
    assert ready[0].get("lifecycleMode") == selected["mode"], "application/driver mode mismatch"
    assert ready[0].get("lifecycleBudgetMs") == selected["deadlines_seconds"]["application"]*1000, "application/driver watchdog mismatch"
    return ready[0]


class CanonicalApplicationDeadline(AssertionError):
    """A reaped failing driver with live owned desktop infrastructure."""


class FirstChooserSelectionFailure(AssertionError):
    """The driver's independent first-folder selection assertion failed."""
    def __init__(self, result):
        self.result = dict(result)
        super().__init__(self.result)


def require_first_selected_folder(result, expected):
    if result["folder"] != str(expected):
        raise FirstChooserSelectionFailure(result)


def interrupted_first_chooser(error, events, pid):
    # This provenance is created only at the first selection assertion. A
    # watchdog elsewhere cannot turn an arbitrary assertion into a deadline.
    if not isinstance(error, FirstChooserSelectionFailure): return None
    result = error.result
    if type(result.get("request")) is not int or result["request"] != 1 or "folder" not in result or result["folder"] is not None: return None
    if any(type(e.get("seq")) is not int for e in events) or [e["seq"] for e in events] != list(range(1, len(events)+1)): return None
    def one(kind):
        matches = [e for e in events if e["type"] == kind]
        return matches[0] if len(matches) == 1 else None
    ready, opened, watchdog, disposed, actual = (one(kind) for kind in
        ["ready", "chooser-open", "deadline", "dispose-pending", "chooser-result"])
    chain = [ready, opened, watchdog, disposed, actual]
    if any(e is None for e in chain) or actual != result: return None
    session = result.get("session")
    if type(session) is not int or session <= 0 or any(e.get("pid") != pid or e.get("session") != session for e in chain): return None
    if type(opened.get("request")) is not int or opened["request"] != 1: return None
    if not all(a["seq"] < b["seq"] for a, b in zip(chain, chain[1:])): return None
    times = [e.get("time") for e in chain]
    armed = ready.get("lifecycleArmedAtMs")
    if not all(type(t) in [int, float] and math.isfinite(t) for t in [armed, *times]): return None
    if not all(a < b for a, b in zip(times, times[1:])) or watchdog["time"] < armed+CANONICAL["application"]*1000: return None
    if any(e["type"] in ["close", "reopen", "watchdog-disarmed"] and e["seq"] < actual["seq"] for e in events): return None
    return dict(pid=pid, session=session, request=1, open_seq=opened["seq"],
                watchdog_seq=watchdog["seq"], disposal_seq=disposed["seq"], result_seq=actual["seq"])


def confirm_driver_cleanup(destination, failure):
    path = destination / "APPLICATION-DEADLINE.json"
    if path.exists():
        result = json.loads(path.read_text())
        result["driver_cleanup_confirmed"] = not getattr(failure, "desktop_cleanup_failed", False)
        path.write_text(json.dumps(result, indent=2))


def confirm_deadline(destination):
    # Called only after the launcher's owned contexts unwind successfully with
    # CanonicalApplicationDeadline. Teardown/startup/outer wait failures cannot
    # confirm a tentative application receipt left by the driver.
    path = destination / "APPLICATION-DEADLINE.json"
    if path.exists():
        result = json.loads(path.read_text())
        if result.get("driver_cleanup_confirmed") is not True: return
        result["launcher_confirmed"] = True
        path.write_text(json.dumps(result, indent=2))


def environment(diagnostic, inherited, *, forced=False, service=False):
    result = dict(inherited, NONA_GUI_ACCEPTANCE="1")
    for key in MODE_TOKENS:
        result.pop(key, None)
    # Retain the existing token so every backend replays the exact production
    # ELF. Matrix identity is established by the checked canonical receipt.
    if diagnostic: result[TOKEN] = "x11-1-forced"
    elif service: result[SERVICE_TOKEN] = "instrumented"
    elif forced: result[FORCED_TOKEN] = "linux-x64-forced"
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
    selected = dict(mode="forced-canonical", deadlines_seconds=CANONICAL)
    if not forced_production(binary) or not production_image(image, digest): return
    if any(image.get(k) != v for k, v in selected.items()): return
    if any(e["pid"] != app.pid for e in events) or any(e["type"] in ["late-control", "child-error", "overflow"] for e in events): return
    try: ready = require_ready_contract(events, app.pid, selected)
    except AssertionError: return
    status = app.poll()
    watchdog = any(e["type"] == "deadline" and e["pid"] == app.pid for e in events)
    if watchdog:
        armed = ready.get("lifecycleArmedAtMs")
        fired = [e.get("time") for e in events if e["type"] == "deadline"]
        if not all(type(t) in [int, float] and math.isfinite(t) for t in [armed, *fired]): return
        if any(t < armed+CANONICAL["application"]*1000 for t in fired): return
    waiting = observation.get("waiting")
    surfaces = [e for e in events if observed_surface(e, backend)]
    native_input = (surfaces and surfaces[0].get("scaleFactor") == scale
                    and surfaces[0].get("backend") == ("GdkX11Display" if backend == "x11" else "GdkWaylandDisplay")
                    and any(e["type"] == "state" and e["pid"] == app.pid for e in events))
    observation_deadline = (isinstance(error, TimeoutError) and waiting and waiting != "application ready"
                            and str(error).startswith("observation deadline awaiting " + waiting + ";"))
    watchdog_exit = (isinstance(error, AssertionError) and waiting and waiting != "application ready"
                     and str(error) == "owned process exited while awaiting " + waiting + ": 91")
    interrupted = interrupted_first_chooser(error, events, app.pid)
    # Admit wait failures or the exact typed first-selection interruption proven
    # above. A watchdog trace cannot excuse an unrelated assertion or mismatch.
    if ready and native_input and ((observation_deadline and status is None)
                                  or (watchdog and status in [None, 91] and (observation_deadline or watchdog_exit or interrupted))):
        (destination / "APPLICATION-DEADLINE.json").write_text(json.dumps(dict(
            kind="canonical-application-deadline", owned_pid=app.pid, process_status=status,
            reason="application-watchdog" if watchdog else "application-observation-deadline",
            waiting=waiting, error=repr(error), sha256=digest, compiler=compiler, **identity, **selected,
            **(dict(watchdog_interrupted_chooser=interrupted) if interrupted else {}),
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
                and result["driver_cleanup_confirmed"] is True
                and all(result[k] == v for k, v in identity.items())
                and result["sha256"] == digest and production_image(image, digest)
                and forced_production(binary)
                and result["mode"] == image["mode"] == "forced-canonical"
                and result["deadlines_seconds"] == image["deadlines_seconds"] == CANONICAL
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
    deadline = armed + CANONICAL["application"]*1000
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
            pid = int(path.read_text())
            assert pid > 0, "invalid owned process group"
            os.killpg(pid, 0)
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
                  original_deadlines_seconds=CANONICAL, diagnostic_deadlines_seconds=DIAGNOSTIC)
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
        require_ready_contract(events, ready["pid"], dict(mode="lifecycle-diagnostic", deadlines_seconds=DIAGNOSTIC))
        result["application_event_horizon_after_ready_ms"] = events[-1]["time"]-ready["time"]
        lifetime = result.get("diagnostic-timing", {}).get("lifetime", {})
        result["application_watchdog"] = watchdog = application_watchdog(events)
        result["canonical_lifetime_crossed_in_app_events"] = watchdog["canonical_exceeded"]
        result["first_app_event_beyond_canonical_lifetime"] = watchdog["first_exceedance"]
        if lifetime.get("cleanup_finished_monotonic_ms") is not None:
            result["driver_ready_to_cleanup_elapsed_ms"] = lifetime["cleanup_finished_monotonic_ms"]-lifetime["ready_observed_monotonic_ms"]
        assert watchdog["disarmed_application_ms"] is not None, "missing application watchdog disarm"
        assert result["application_exit"] == result["driver_exit"] == 0, "abnormal diagnostic exit"
        assert launch_error is None, "launcher failed: " + str(launch_error)
        environment, image = result["environment"], result["image"]
        for evidence in [environment, image, result["driver-budget"]]:
            assert evidence.get("mode") == "lifecycle-diagnostic" and evidence.get("deadlines_seconds") == DIAGNOSTIC, "diagnostic mode/budget mismatch"
        outer = result["driver-budget"]
        assert outer["canonical_deadline_monotonic_ms"]-outer["started_monotonic_ms"] == CANONICAL["outer"]*1000, "canonical outer accounting mismatch"
        assert outer["deadline_monotonic_ms"] == outer["diagnostic_deadline_monotonic_ms"] == outer["started_monotonic_ms"]+DIAGNOSTIC["outer"]*1000, "diagnostic outer accounting mismatch"
        identity = configuration(environment["requested_backend"], environment["requested_scale"], environment["requested_live_scale"])
        canonical = environment["canonical_deadline"]
        assert all(canonical[k] == v for k, v in identity.items()), "canonical matrix identity mismatch"
        assert production_image(image, canonical["sha256"]), "canonical production ELF mismatch"
        assert environment["compiler"]["target"] == "linux-x64" and environment["compiler"]["gcStress"] is True, "not a forced-GC production ELF"
        result["validation"] = validate(events, **identity, captures=read("captures.json"))
        # Use the verified native backend before interpreting an absent group.
        # Only X11 starts an owned WM; a Wayland WM record is foreign/stale.
        groups = result["cleanup_groups_alive"]
        assert set(groups) == {"application", "driver", "display", "window-manager"}, "missing or malformed owned process groups"
        assert all(groups[name] is False for name in ["application", "driver", "display"]), "missing or live owned process group"
        if identity["backend"] == "x11":
            assert groups["window-manager"] is False, "missing or live owned X11 window manager"
        else:
            assert groups["window-manager"] == "not-started", "unexpected Wayland window-manager record"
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
