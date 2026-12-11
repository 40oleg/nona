"""Private-server startup scheduling; no native desktop is run locally."""
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
import subprocess
import tempfile
import unittest

import desktop


class DisplayStartup(unittest.TestCase):
    def check(self, *, signal_at=0.15, handshake_delay=0.01, failed=False, exited=False):
        self.now, self.calls = 0.0, []
        with tempfile.TemporaryDirectory() as directory:
            destination = Path(directory)
            number = destination / "display-number.txt"
            number.write_bytes(b"")
            def sleep(seconds):
                self.now += seconds
                if self.now >= signal_at: number.write_bytes(b"94\n")
            def command(args, **kwargs):
                self.calls.append((args, kwargs["timeout"]))
                self.assertEqual(number.read_bytes(), b"94\n", "premature Xlib connection")
                self.assertEqual(kwargs["env"]["DISPLAY"], ":94")
                self.assertLessEqual(kwargs["timeout"], 8-self.now)
                self.assertLessEqual(kwargs["timeout"], 5)
                self.now += handshake_delay
                if failed: raise subprocess.CalledProcessError(1, args, stderr=b"unable to open display :94")
                return SimpleNamespace(stdout=b"genuine xdpyinfo reply")
            process = SimpleNamespace(poll=lambda: 1 if exited else None, returncode=1 if exited else None)
            with patch.object(desktop.time, "monotonic", lambda: self.now), \
                 patch.object(desktop.time, "sleep", sleep), patch.object(desktop, "run", command):
                try:
                    desktop.wait_display(["xdpyinfo"], {"DISPLAY": ":94", "GDK_BACKEND": "x11"}, destination, process,
                                         display_number=number)
                finally:
                    self.written = (destination / "display-ready.txt").exists()
                    failure = destination / "display-ready-error.txt"
                    self.failure = failure.read_text() if failure.exists() else ""

    def test_absent_server_does_not_enter_xlib_until_displayfd_then_checks_protocol(self):
        self.check()
        self.assertEqual(len(self.calls), 1)
        self.assertTrue(self.written)
        self.assertLess(self.now, 8)

    def test_no_ready_signal_keeps_the_existing_deadline_without_a_connection(self):
        with self.assertRaisesRegex(TimeoutError, "display readiness"): self.check(signal_at=9)
        self.assertEqual(self.calls, [])
        self.assertFalse(self.written)
        self.assertLessEqual(self.now, 8)

    def test_ready_signal_does_not_replace_protocol_success_or_allow_a_late_reply(self):
        for options in [dict(failed=True), dict(handshake_delay=8)]:
            with self.subTest(options=options), self.assertRaises(TimeoutError): self.check(**options)
            self.assertFalse(self.written)

    def test_live_probe_failure_retains_the_protocol_error(self):
        with self.assertRaises(TimeoutError): self.check(failed=True)
        self.assertIn("exit 1", self.failure)
        self.assertIn("unable to open display :94", self.failure)

    def test_owned_server_exit_before_readiness_is_reported(self):
        with self.assertRaisesRegex(AssertionError, "owned process exited"): self.check(exited=True)
        self.assertEqual(self.calls, [])
        self.assertFalse(self.written)


if __name__ == "__main__": unittest.main()
