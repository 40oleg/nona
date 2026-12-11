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


RUNNER_URI = "mirror+file:/etc/apt/apt-mirrors.txt"
RUNNER_SOURCES = (
    "Types: deb\nURIs: mirror+file:/etc/apt/apt-mirrors.txt\n"
    "Suites: noble noble-updates noble-backports\n"
    "Components: main restricted universe multiverse\n"
    "Architectures: amd64\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n\n"
    "Types: deb\nURIs: mirror+file:/etc/apt/apt-mirrors.txt\n"
    "Suites: noble-security\nComponents: main restricted universe multiverse\n"
    "Architectures: amd64\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n"
)
RUNNER_MIRRORS = (
    "http://us-east-2.ec2.archive.ubuntu.com/ubuntu/\tpriority:1\n"
    "https://archive.ubuntu.com/ubuntu/\tpriority:2\n"
    "https://security.ubuntu.com/ubuntu/\tpriority:3\n"
)


def runner_configuration(apt, mirrors=RUNNER_MIRRORS):
    parts = apt / "sources.list.d"
    parts.mkdir(parents=True)
    (parts / "ubuntu.sources").write_bytes(RUNNER_SOURCES.encode())
    (apt / "apt-mirrors.txt").write_bytes(mirrors.encode())


class UbuntuSourcesTests(unittest.TestCase):
    def test_runner_mirrorlist_is_private_preserved_and_extended_once(self):
        for host in ["us-east-2.ec2.archive.ubuntu.com", "azure.archive.ubuntu.com"]:
            for metadata in [False, True]:
                with self.subTest(host=host, metadata=metadata), TemporaryDirectory() as directory:
                    root = Path(directory)
                    apt = root / "apt"
                    mirrors = RUNNER_MIRRORS.replace("us-east-2.ec2.archive.ubuntu.com", host)
                    if metadata:
                        mirrors = "# Runner mirror preferences\n\n" + mirrors.replace(
                            "priority:1", "priority:1 arch:amd64 suite:noble")
                        mirrors = mirrors.replace("priority:3", "priority:9\ttype:deb").rstrip("\n")
                        mirrors = mirrors.replace("\n", "\r\n")
                    runner_configuration(apt, mirrors)
                    source = RUNNER_SOURCES.replace("\n", "\r\n") if metadata else RUNNER_SOURCES
                    (apt / "sources.list.d/ubuntu.sources").write_bytes(source.encode())
                    vendor = ("Types: deb\nURIs: mirror+file:/etc/apt/vendor-mirrors.txt\n"
                              "Suites: stable\nComponents: main\nSigned-By: /vendor.gpg\n")
                    (apt / "sources.list.d/vendor.sources").write_text(vendor)
                    (apt / "vendor-mirrors.txt").write_text("https://vendor.example/\n")
                    originals = {path.relative_to(apt): path.read_bytes() for path in apt.rglob("*") if path.is_file()}
                    dest = root / "private"
                    dest.mkdir()
                    previous_umask = os.umask(0o077)
                    try:
                        setup.mirror_sources(apt, dest)
                    finally:
                        os.umask(previous_umask)
                    staged = list(dest.glob("mirror-*.txt"))
                    self.assertEqual(len(staged), 1, "both Ubuntu stanzas must share one private list")
                    mirror = staged[0]
                    expected = mirrors + ("" if mirrors.endswith("\n") else "\n")
                    expected += f"https://ftp.osuosl.org/pub/ubuntu/\tpriority:{10 if metadata else 4}\n"
                    self.assertEqual(mirror.read_bytes(), expected.encode())
                    self.assertEqual((dest / "sources.list.d/ubuntu.sources").read_bytes(),
                                     source.replace(RUNNER_URI, f"mirror+file:{mirror}").encode())
                    self.assertEqual((dest / "sources.list.d/vendor.sources").read_text(), vendor)
                    self.assertEqual({path.relative_to(apt): path.read_bytes() for path in apt.rglob("*") if path.is_file()}, originals)
                    if sys.platform == "linux":
                        self.assertEqual(dest.stat().st_mode & 0o777, 0o755)
                        self.assertEqual((dest / "sources.list.d").stat().st_mode & 0o777, 0o755)
                        for path in [mirror, dest / "sources.list", *(dest / "sources.list.d").iterdir()]:
                            self.assertEqual(path.stat().st_mode & 0o777, 0o644)

    def test_existing_unrestricted_lower_priority_fallback_is_not_duplicated(self):
        for priority in [4, 2**64 - 1]:
            with self.subTest(priority=priority), TemporaryDirectory() as directory:
                root = Path(directory)
                apt = root / "apt"
                mirrors = RUNNER_MIRRORS + f"https://ftp.osuosl.org/pub/ubuntu/\tpriority:{priority}\n"
                runner_configuration(apt, mirrors)
                dest = root / "private"
                dest.mkdir()
                setup.mirror_sources(apt, dest)
                staged = list(dest.glob("mirror-*.txt"))
                self.assertEqual(len(staged), 1)
                self.assertEqual(staged[0].read_text(), mirrors)

    def test_only_active_source_uri_fields_are_rewritten(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            apt = root / "apt"
            runner_configuration(apt)
            legacy = f"deb [arch=amd64 signed-by=/ubuntu.gpg] {RUNNER_URI} noble main\n"
            (apt / "sources.list").write_text(legacy)
            untouched = ("# URIs: http://archive.ubuntu.com/ubuntu/\n"
                         "Types: deb\nURIs: mirror+file:/srv/apt-mirrors.txt\n"
                         "Suites: stable\nComponents: main\n"
                         "X-Comment: https://security.ubuntu.com/ubuntu/\n\n"
                         "Types: deb\nURIs: mirror+file:/etc/apt/vendor-mirrors.txt\n"
                         "Suites: stable\nComponents: main\n\n"
                         "Types: deb\nEnabled: no\nURIs: http://archive.ubuntu.com/ubuntu/\n"
                         "Suites: noble\nComponents: universe\n")
            (apt / "sources.list.d/custom.sources").write_text(untouched)
            dest = root / "private"
            dest.mkdir()
            setup.mirror_sources(apt, dest)
            mirror = next(dest.glob("mirror-*.txt"))
            self.assertEqual((dest / "sources.list").read_text(),
                             legacy.replace(RUNNER_URI, f"mirror+file:{mirror}"))
            self.assertEqual((dest / "sources.list.d/custom.sources").read_text(), untouched)
            self.assertEqual(len(list(dest.glob("mirror-*.txt"))), 1)

    def test_unusable_runner_list_fails_before_apt(self):
        for mirrors in [None, "", "# no mirrors\n", "https://vendor.example/\tpriority:1\n",
                        RUNNER_MIRRORS.replace("priority:2", "priority:invalid"),
                        RUNNER_MIRRORS.replace("priority:2", "priority:2 priority:3"),
                        RUNNER_MIRRORS.replace("\tpriority:2", ""),
                        RUNNER_MIRRORS.replace("priority:3", f"priority:{2**64}"),
                        RUNNER_MIRRORS.replace("priority:3", f"priority:{2**64 - 1}"),
                        RUNNER_MIRRORS.replace("https://archive.", "mirror+https://archive."),
                        RUNNER_MIRRORS + "https://ftp.osuosl.org/pub/ubuntu/\tpriority:2\n",
                        RUNNER_MIRRORS + "https://ftp.osuosl.org/pub/ubuntu/\tpriority:4\n" * 2,
                        RUNNER_MIRRORS + "https://ftp.osuosl.org/pub/ubuntu/\tpriority:4 arch:arm64\n"]:
            with self.subTest(mirrors=mirrors), TemporaryDirectory() as directory:
                apt = Path(directory) / "apt"
                runner_configuration(apt, mirrors or "")
                if mirrors is None:
                    (apt / "apt-mirrors.txt").unlink()
                with patch.object(setup.subprocess, "run") as run:
                    with self.assertRaisesRegex(RuntimeError, "Ubuntu.*fallback"):
                        setup.install(["python3-xlib"], apt)
                    run.assert_not_called()

    def test_gui_setup_excludes_only_the_unrelated_microsoft_noble_feed(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            apt = root / "apt"
            runner_configuration(apt)
            prod = "https://packages.microsoft.com/ubuntu/24.04/prod"
            legacy = f"deb [signed-by=/microsoft.gpg] {prod} noble main\n"
            parts = apt / "sources.list.d"
            (parts / "microsoft-prod.list").write_text(legacy)
            mixed = ("Types: deb\nURIs: https://vendor.example/\n"
                     f" {prod}/\nSuites: noble\nComponents: main\n")
            (parts / "mixed.sources").write_text(mixed)
            deb822 = f"Types: deb\nURIs: {prod}\nSuites: noble\nComponents: main\n"
            (parts / "microsoft-prod.sources").write_text(deb822)
            dest = root / "private"
            dest.mkdir()
            setup.mirror_sources(apt, dest)
            staged = dest / "sources.list.d"
            self.assertNotIn(prod, (staged / "microsoft-prod.list").read_text())
            self.assertNotIn(prod, (staged / "microsoft-prod.sources").read_text())
            self.assertIn("URIs: https://vendor.example/\n", (staged / "mixed.sources").read_text())
            self.assertNotIn(prod, (staged / "mixed.sources").read_text())
            self.assertEqual((parts / "microsoft-prod.list").read_text(), legacy)
            self.assertEqual((parts / "microsoft-prod.sources").read_text(), deb822)
            self.assertEqual((parts / "mixed.sources").read_text(), mixed)

    def test_unrecognized_sources_do_not_silently_install_without_fallback(self):
        for source in ["deb https://vendor.example/ubuntu noble main\n",
                       "# deb http://archive.ubuntu.com/ubuntu noble main\n",
                       "deb mirror+file:/etc/apt/custom-mirrors.txt noble main\n",
                       "Types: deb\nEnabled: no\nURIs: http://archive.ubuntu.com/ubuntu/\n"]:
            with self.subTest(source=source), TemporaryDirectory() as directory:
                apt = Path(directory)
                if source.startswith("Types:"):
                    (apt / "sources.list.d").mkdir()
                    (apt / "sources.list.d/ubuntu.sources").write_text(source)
                else:
                    (apt / "sources.list").write_text(source)
                with patch.object(setup.subprocess, "run") as run:
                    with self.assertRaisesRegex(RuntimeError, "Ubuntu.*fallback"):
                        setup.install(["python3-xlib"], apt)
                    run.assert_not_called()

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
            self.assertEqual(options[-8:], ["-o", "Acquire::Retries=1", "-o", "Acquire::http::Timeout=15",
                                           "-o", "Acquire::https::Timeout=15", "-o", "APT::Update::Error-Mode=any"])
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
                        if not self.path.startswith("/fallback/") and not primary_ok:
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
                    runner_configuration(apt)
                    scoped = root / "scoped"
                    scoped.mkdir()
                    options = setup.mirror_sources(apt, scoped)
                    sources = (scoped / "sources.list.d/ubuntu.sources").read_text()
                    uri = sources.split("URIs: ", 1)[1].splitlines()[0]
                    self.assertNotEqual(uri, RUNNER_URI)
                    self.assertTrue(uri.startswith(f"mirror+file:{scoped}/"))
                    mirror = Path(uri.removeprefix("mirror+file:"))
                    self.assertEqual(mirror.read_text(), RUNNER_MIRRORS + f"{setup.FALLBACK}\tpriority:4\n")
                    # Route only URI locations to loopback; exercise the list
                    # produced by the installer with its priorities unchanged.
                    base = f"http://127.0.0.1:{server.server_port}"
                    locations = [
                        ("http://us-east-2.ec2.archive.ubuntu.com/ubuntu/", "primary"),
                        ("https://archive.ubuntu.com/ubuntu/", "archive"),
                        ("https://security.ubuntu.com/ubuntu/", "security"),
                        ("https://ftp.osuosl.org/pub/ubuntu/", "fallback"),
                    ]
                    contents = mirror.read_text()
                    for origin, name in locations:
                        contents = contents.replace(origin, f"{base}/{name}/")
                    mirror.write_text(contents)
                    lists = root / "lists"
                    (lists / "partial").mkdir(parents=True)
                    (lists / "auxfiles").mkdir()
                    target = root / "payload.deb"
                    result = subprocess.run(
                        ["/usr/lib/apt/apt-helper", *options, "-o", f"Dir::State::lists={lists}",
                         "-o", "Acquire::http::Proxy=DIRECT", "download-file",
                         uri + "/pool/payload.deb", str(target),
                         "SHA256:" + hashlib.sha256(good).hexdigest()],
                        capture_output=True, text=True, timeout=20,
                        env={**os.environ, "LC_ALL": "C"})
                    self.assertEqual(requests, [f"/{name}/pool/payload.deb" for _, name in
                                               (locations[:1] if primary_ok else locations)])
                    self.assertEqual((apt / "apt-mirrors.txt").read_bytes(), RUNNER_MIRRORS.encode())
                    self.assertEqual((apt / "sources.list.d/ubuntu.sources").read_bytes(), RUNNER_SOURCES.encode())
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
