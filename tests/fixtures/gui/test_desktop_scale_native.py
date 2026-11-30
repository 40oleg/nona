"""Opt-in hosted Weston 13 / GTK 4.14 protocol regression, serial and bounded."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import unittest
from desktop import ROOT, owned, run, wait


@unittest.skipUnless(os.environ.get("NONA_WESTON_SCALE_TEST") == "1", "requires hosted Weston 13 and GTK 4.14")
class WestonScale(unittest.TestCase):
    def test_real_outputs_deliver_live_scale_and_static_rows_do_not_fake_it(self):
        module = (ROOT / "work/gui-evidence/weston-input.so").resolve()
        self.assertTrue(module.is_file(), module)
        for mode in ["live", "1", "2"]:
            with self.subTest(mode=mode):
                destination = ROOT / "work/gui-evidence" / ("weston-scale-" + mode)
                runtime = destination / "runtime"
                runtime.mkdir(parents=True, mode=0o700, exist_ok=True)
                runtime.chmod(0o700)
                env = dict(os.environ, XDG_RUNTIME_DIR=str(runtime), WAYLAND_DISPLAY="scale-test",
                           NONA_WESTON_INPUT=str(runtime / "input.sock"), GDK_BACKEND="wayland",
                           GSK_RENDERER="cairo", GTK_A11Y="none")
                for key in ["DISPLAY", "GDK_SCALE", "GDK_DPI_SCALE", "NONA_WESTON_LIVE_SCALE"]:
                    env.pop(key, None)
                if mode == "live": env["NONA_WESTON_LIVE_SCALE"] = "1"
                command = ["weston", "--backend=headless-backend.so", "--use-pixman", "--no-config",
                           "--socket=scale-test", "--width=1920", "--height=1600", "--idle-time=0",
                           "--scale=" + ("1" if mode == "live" else mode), "--modules=" + str(module),
                           "--log=" + str(destination / "weston.log")]
                with (destination / "display.stdout.txt").open("w") as stdout, \
                     (destination / "display.stderr.txt").open("w") as stderr, \
                     owned(command, env=env, stdout=stdout, stderr=stderr) as display:
                    def ready():
                        result = subprocess.run(["wayland-info"], env=env, capture_output=True, timeout=2)
                        if result.returncode: return False
                        (destination / "outputs.txt").write_bytes(result.stdout)
                        return True
                    wait(ready, description="private scale test output readiness", seconds=8, process=display)
                    with (destination / "client.jsonl").open("w") as client_out, \
                         (destination / "protocol.txt").open("w") as protocol:
                        run([sys.executable, Path(__file__).with_name("weston-scale-client.py"), mode],
                            env=dict(env, WAYLAND_DEBUG="client"), stdout=client_out, stderr=protocol, timeout=12)
                rows = [json.loads(line) for line in (destination / "client.jsonl").read_text().splitlines()]
                closed = [r for r in rows if r["type"] == "closed"]
                self.assertEqual(len(closed), 1)
                self.assertEqual(closed[0]["scale"], 2 if mode == "live" else int(mode))
                self.assertFalse(any(r["type"] == "deadline" for r in rows))
                presented = [r for r in rows if r["type"] == "presented"]
                self.assertEqual([r["scale"] for r in presented], [1, 2, 1, 2] if mode == "live" else [int(mode)])
                self.assertEqual(len({r["surface"] for r in presented}), 1)
                wire = (destination / "protocol.txt").read_text()
                scales = {output: int(scale) for output, scale in re.findall(r"wl_output@(\d+)\.scale\((\d+)\)", wire)}
                self.assertEqual(sorted(scales.values()), [1, 2] if mode == "live" else [int(mode)])
                self.assertNotIn("preferred_buffer_scale", wire)  # core surface version 5
                self.assertNotIn(".global_remove(", wire, "outputs must remain advertised")
                if mode == "live":
                    entered = re.findall(r"wl_surface@(\d+)\.enter\(wl_output@(\d+)\)", wire)
                    main = next(surface for surface, output in entered if scales[output] == 2)
                    self.assertEqual([scales[output] for surface, output in entered if surface == main], [1, 2, 1, 2])
                    left = re.findall(r"wl_surface@(\d+)\.leave\(wl_output@(\d+)\)", wire)
                    departures = [scales[output] for surface, output in left if surface == main]
                    self.assertEqual(departures[:3], [1, 2, 1])
                    self.assertIn(departures[3:], [[], [2]])  # final unmap during genuine close may send leave
                else:
                    self.assertTrue(any(r["type"] == "rejected" for r in rows))


if __name__ == "__main__": unittest.main()
