"""Linux process-group supervisor. No shell, no inherited compiler environment.

The JSON receipt is written even after a timeout/TERM. Linux subreaper adoption
allows wait4 to reap orphaned descendants after the compiler process is killed.
Peak RSS is wait4's maximum individual process high-water mark, not summed RSS.
"""
import ctypes
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import time


def descendants(pid):
    """Include children that created their own sessions/process groups."""
    result = []
    try:
        children = Path(f"/proc/{pid}/task/{pid}/children").read_text().split()
    except FileNotFoundError:
        return result
    for child in children:
        child = int(child)
        result.extend(descendants(child))
        result.append(child)
    return result


def signal_tree(sig):
    for pid in descendants(os.getpid()):
        try:
            os.kill(pid, sig)
        except ProcessLookupError:
            pass


def measure(config):
    if sys.platform != "linux":
        raise RuntimeError("Compiler measurements require Linux (wait4/subreaper)")
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(36, 1, 0, 0, 0) != 0:  # PR_SET_CHILD_SUBREAPER
        raise OSError(ctypes.get_errno(), "prctl subreaper")
    directory = Path(config["directory"])
    receipt = dict(config, startedAt=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()))
    (directory / "started.json").write_text(json.dumps(receipt, indent=2))
    started = time.monotonic()
    interrupted = []
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, lambda number, _frame: interrupted.append(number))
    proc = None
    status = None
    peak = 0
    timed_out = False
    reaped = 0
    error = None
    cleanup_complete = True
    unreaped = []
    try:
        with open(directory / "stdout.txt", "wb") as stdout, open(directory / "stderr.txt", "wb") as stderr:
            proc = subprocess.Popen(config["command"], cwd=config["cwd"], env=config["env"], stdin=subprocess.DEVNULL, stdout=stdout, stderr=stderr, start_new_session=True)
            while status is None:
                pid, value, usage = os.wait4(proc.pid, os.WNOHANG)
                if pid:
                    status = os.waitstatus_to_exitcode(value)
                    peak = max(peak, usage.ru_maxrss)
                    proc.returncode = status
                    break
                if interrupted or time.monotonic() - started >= config["timeoutSeconds"]:
                    timed_out = not interrupted
                    break
                time.sleep(0.01)
    except Exception as exc:
        error = repr(exc)
    finally:
        if proc is not None:
            # Also remove descendants left behind by an apparently successful leader.
            try:
                os.killpg(proc.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            signal_tree(signal.SIGTERM)
            deadline = time.monotonic() + 0.25
            while time.monotonic() < deadline:
                try:
                    pid, value, usage = os.wait4(-1, os.WNOHANG)
                except ChildProcessError:
                    break
                if pid:
                    peak = max(peak, usage.ru_maxrss)
                    reaped += 1
                    if pid == proc.pid:
                        status = os.waitstatus_to_exitcode(value)
                        proc.returncode = status
                else:
                    time.sleep(0.01)
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            cleanup_deadline = time.monotonic() + 2
            cleanup_complete = False
            while time.monotonic() < cleanup_deadline:
                signal_tree(signal.SIGKILL)
                try:
                    pid, value, usage = os.wait4(-1, os.WNOHANG)
                except ChildProcessError:
                    cleanup_complete = True
                    break
                if not pid:
                    time.sleep(0.01)
                    continue
                peak = max(peak, usage.ru_maxrss)
                reaped += 1
                if pid == proc.pid:
                    status = os.waitstatus_to_exitcode(value)
                    proc.returncode = status
            if not cleanup_complete:
                unreaped = descendants(os.getpid())
                error = error or "Process cleanup incomplete after KILL deadline"
    receipt.update(elapsedSeconds=time.monotonic() - started, peakRssKiB=peak,
                   rssScope="maximum individual process high-water mark (wait4), not simultaneous tree RSS",
                   status=status if status is not None and status >= 0 else None,
                   signal=signal.Signals(-status).name if status is not None and status < 0 else None,
                   timedOut=timed_out, interrupted=interrupted, error=error, reaped=reaped,
                   cleanupComplete=cleanup_complete, unreapedPids=unreaped)
    (directory / "result.json").write_text(json.dumps(receipt, indent=2))


if __name__ == "__main__":
    measure(json.loads(Path(sys.argv[1]).read_text()))
