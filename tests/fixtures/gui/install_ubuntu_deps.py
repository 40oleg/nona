"""Install hosted GUI dependencies using APT's authenticated mirror failover."""

from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory


# Ubuntu 24.04 includes mirror+file (APT >= 1.6). Restrict rewriting to the
# runner's Ubuntu archives, including regional/EC2 hosts; retain all other fields.
ARCHIVE = re.compile(
    r"(?<!\S)https?://(?:[a-z0-9-]+\.)*(?:archive|security)\.ubuntu\.com/ubuntu/?(?=\s|$)"
)
FALLBACK = "https://ftp.osuosl.org/pub/ubuntu/"


def mirror_sources(apt, destination):
    # _apt must be able to read these root-created source copies and mirrorlists.
    destination.chmod(0o755)
    parts = destination / "sources.list.d"
    parts.mkdir(mode=0o755)
    mirrors = {}

    def replace(match):
        original = match.group(0).rstrip("/") + "/"
        if original not in mirrors:
            mirror = destination / f"mirror-{len(mirrors)}.txt"
            mirror.write_text(f"{original}\tpriority:1\n{FALLBACK}\tpriority:2\n", encoding="utf-8")
            mirror.chmod(0o644)
            mirrors[original] = f"mirror+file:{mirror}"
        return mirrors[original]

    main = apt / "sources.list"
    sources = ([main] if main.exists() else []) + sorted(
        path for path in (apt / "sources.list.d").glob("*")
        if path.suffix in (".list", ".sources")
    )
    (destination / "sources.list").write_text("", encoding="utf-8")
    for source in sources:
        target = destination / "sources.list" if source == main else parts / source.name
        target.write_text(ARCHIVE.sub(replace, source.read_text(encoding="utf-8")), encoding="utf-8")
        target.chmod(0o644)
    return [
        "-o", f"Dir::Etc::sourcelist={destination / 'sources.list'}",
        "-o", f"Dir::Etc::sourceparts={parts}",
        "-o", "Acquire::Retries=1",
        "-o", "Acquire::http::Timeout=15",
        "-o", "Acquire::https::Timeout=15",
        "-o", "APT::Update::Error-Mode=any",
    ]


def install(packages, apt=Path("/etc/apt")):
    # No system source changes, manual .deb downloads or dependency resolution.
    # APT verifies InRelease and the selected package's filename/size/hash itself.
    with TemporaryDirectory(prefix="nona-gui-apt-") as directory:
        options = mirror_sources(apt, Path(directory))
        subprocess.run(["apt-get", *options, "update", "-qq"], check=True)
        subprocess.run(["apt-get", *options, "install", "-y", *packages], check=True)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit("Usage: sudo python3 install_ubuntu_deps.py PACKAGE...")
    if not Path("/usr/lib/apt/methods/mirror").is_file():
        sys.exit("Hosted GUI setup requires APT's native mirror transport")
    install(sys.argv[1:])
