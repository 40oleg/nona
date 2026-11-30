"""Scoped source configuration; native APT transport checks run on hosted Linux."""

import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from unittest.mock import patch

import install_ubuntu_deps as setup


class UbuntuSourcesTests(unittest.TestCase):
    def test_only_archive_uris_change_in_legacy_and_deb822_sources(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            apt = root / "apt"
            parts = apt / "sources.list.d"
            parts.mkdir(parents=True)
            legacy = "deb [arch=amd64 signed-by=/ubuntu.gpg] http://archive.ubuntu.com/ubuntu noble main universe\n"
            deb822 = ("Types: deb\nURIs: http://us-east-1.ec2.archive.ubuntu.com/ubuntu/ https://security.ubuntu.com/ubuntu/\n"
                      "Suites: noble noble-updates noble-backports noble-security\n"
                      "Components: main restricted universe multiverse\nArchitectures: amd64\nSigned-By: /ubuntu.gpg\n")
            third_party = "deb [signed-by=/vendor.gpg] https://vendor.example/ubuntu noble main\n"
            (parts / "ubuntu.sources").write_text(deb822)
            (parts / "vendor.list").write_text(third_party)
            (parts / "ignored.list.save").write_text("ignored")
            # Modern hosted images use deb822 with no main sources.list.
            deb822_only = root / "deb822-only"
            deb822_only.mkdir()
            setup.mirror_sources(apt, deb822_only)
            self.assertEqual((deb822_only / "sources.list").read_text(), "")
            (apt / "sources.list").write_text(legacy)
            dest = root / "scoped"
            dest.mkdir()
            options = setup.mirror_sources(apt, dest)
            self.assertIn(f"Dir::Etc::sourcelist={dest / 'sources.list'}", options)
            self.assertIn(f"Dir::Etc::sourceparts={dest / 'sources.list.d'}", options)
            expected = [legacy, deb822]
            for mirror in dest.glob("mirror-*.txt"):
                primary, fallback = mirror.read_text().splitlines()
                self.assertEqual(fallback, "https://ftp.osuosl.org/pub/ubuntu/\tpriority:2")
                uri = primary.removesuffix("\tpriority:1")
                for i, source in enumerate(expected):
                    # Match both original trailing-slash forms without altering fields.
                    expected[i] = source.replace(uri.rstrip("/") + "/", f"mirror+file:{mirror}").replace(
                        uri.rstrip("/"), f"mirror+file:{mirror}")
            self.assertEqual(len(list(dest.glob("mirror-*.txt"))), 3)
            self.assertEqual((dest / "sources.list").read_text(), expected[0])
            self.assertEqual((dest / "sources.list.d/ubuntu.sources").read_text(), expected[1])
            self.assertEqual((dest / "sources.list.d/vendor.list").read_text(), third_party)
            self.assertFalse((dest / "sources.list.d/ignored.list.save").exists())
            self.assertEqual((apt / "sources.list").read_text(), legacy)
            self.assertEqual((parts / "ubuntu.sources").read_text(), deb822)

    def test_install_preserves_arguments_and_stops_on_apt_failure(self):
        for failure in [None, "update", "install"]:
            with self.subTest(failure=failure), TemporaryDirectory() as directory:
                apt = Path(directory)
                (apt / "sources.list").write_text("deb http://ec2.archive.ubuntu.com/ubuntu noble universe\n")
                calls = []

                def run(command, *, check):
                    self.assertTrue(check)
                    calls.append(command)
                    if failure in command:
                        raise subprocess.CalledProcessError(100, command)

                with patch.object(setup.subprocess, "run", side_effect=run):
                    if failure:
                        with self.assertRaises(subprocess.CalledProcessError):
                            setup.install(["python3-xlib", "wmctrl"], apt)
                    else:
                        setup.install(["python3-xlib", "wmctrl"], apt)
                self.assertEqual(len(calls), 1 if failure == "update" else 2)
                self.assertEqual(calls[0][-2:], ["update", "-qq"])
                if len(calls) == 2:
                    self.assertEqual(calls[1][-4:], ["install", "-y", "python3-xlib", "wmctrl"])


@unittest.skipUnless(sys.platform == "linux", "native APT transport runs on hosted Linux")
class NativeMirrorTests(unittest.TestCase):
    def test_primary_missing_payload_falls_back_and_wrong_digest_is_rejected(self):
        # Exercise APT's real transport with an independent expected digest.
        # Production apt-get obtains its hashes from the signed Ubuntu indexes.
        good = b"independently specified archive payload\n"
        for primary_ok, corrupt in [(True, False), (False, False), (False, True)]:
            with self.subTest(primary_ok=primary_ok, corrupt=corrupt), TemporaryDirectory() as directory:
                root = Path(directory)
                root.chmod(0o755)
                requests = []

                class Handler(BaseHTTPRequestHandler):
                    def do_GET(self):
                        requests.append(self.path)
                        if self.path.startswith("/primary/") and not primary_ok:
                            self.send_error(404)
                            return
                        payload = good.replace(b"archive", b"corrupt") if corrupt else good
                        self.send_response(200)
                        self.send_header("Content-Length", str(len(payload)))
                        self.end_headers()
                        self.wfile.write(payload)

                    def log_message(self, *_args):
                        pass

                server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
                thread = Thread(target=server.serve_forever, daemon=True)
                thread.start()
                try:
                    apt = root / "apt"
                    apt.mkdir()
                    (apt / "sources.list").write_text("deb http://archive.ubuntu.com/ubuntu noble universe\n")
                    scoped = root / "scoped"
                    scoped.mkdir()
                    options = setup.mirror_sources(apt, scoped)
                    mirror = next(scoped.glob("mirror-*.txt"))
                    base = f"http://127.0.0.1:{server.server_port}"
                    mirror.write_text(f"{base}/primary/\tpriority:1\n{base}/fallback/\tpriority:2\n")
                    lists = root / "lists"
                    (lists / "partial").mkdir(parents=True)
                    (lists / "auxfiles").mkdir()
                    target = root / "payload.deb"
                    result = subprocess.run(
                        ["/usr/lib/apt/apt-helper", *options, "-o", f"Dir::State::lists={lists}",
                         "-o", "Acquire::http::Proxy=DIRECT", "download-file",
                         f"mirror+file:{mirror}/pool/payload.deb", str(target),
                         "SHA256:" + hashlib.sha256(good).hexdigest()],
                        capture_output=True, text=True, timeout=20,
                        env={**os.environ, "LC_ALL": "C"})
                    self.assertIn("/primary/pool/payload.deb", requests)
                    self.assertEqual("/fallback/pool/payload.deb" in requests, not primary_ok)
                    if corrupt:
                        self.assertNotEqual(result.returncode, 0)
                        self.assertIn("Hash Sum mismatch", result.stdout + result.stderr)
                        self.assertFalse(target.exists())
                    else:
                        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                        self.assertEqual(target.read_bytes(), good)
                finally:
                    server.shutdown()
                    server.server_close()
                    thread.join()


if __name__ == "__main__":
    unittest.main()
