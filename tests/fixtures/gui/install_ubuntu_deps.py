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
RUNNER_URI = "mirror+file:/etc/apt/apt-mirrors.txt"
SOURCE_URI = re.compile(ARCHIVE.pattern + "|" + r"(?<!\S)" + re.escape(RUNNER_URI) + r"(?=\s|$)")
MICROSOFT_NOBLE = re.compile(r"https?://packages\.microsoft\.com/ubuntu/24\.04/prod/?")
# APT's unsigned long mirror priority on the supported 64-bit Ubuntu runner.
MAX_PRIORITY = 2**64 - 1


def runner_mirrors(apt):
    """Extend only the official runner list, without rebuilding its entries."""
    try:
        original = (apt / "apt-mirrors.txt").read_bytes()
        entries = []
        for line in original.decode("utf-8").splitlines():
            if not line.strip() or line.lstrip().startswith("#"):
                continue
            uri, _, metadata = line.partition("\t")
            fields = metadata.split()
            priorities = [field.removeprefix("priority:") for field in fields if field.startswith("priority:")]
            # APT puts entries without a priority last. We cannot append a
            # strictly lower-priority fallback while preserving such an entry.
            if (not (ARCHIVE.fullmatch(uri) or uri.rstrip("/") + "/" == FALLBACK)
                    or len(priorities) != 1 or not priorities[0].isascii()
                    or not priorities[0].isdigit() or int(priorities[0]) > MAX_PRIORITY):
                raise ValueError("unsupported mirror entry or priority")
            entries.append((uri.rstrip("/") + "/", int(priorities[0]), fields))
        primaries = [priority for uri, priority, _ in entries if uri != FALLBACK]
        fallbacks = [(priority, fields) for uri, priority, fields in entries if uri == FALLBACK]
        if not primaries:
            raise ValueError("no Ubuntu archive entries")
        if fallbacks:
            if len(fallbacks) != 1 or fallbacks[0][0] <= max(primaries) or len(fallbacks[0][1]) != 1:
                raise ValueError("existing fallback is duplicated, restricted or not lower priority")
            return original
        if max(primaries) == MAX_PRIORITY:
            raise ValueError("no lower fallback priority is available")
        separator = b"" if original.endswith(b"\n") else b"\n"
        return original + separator + f"{FALLBACK}\tpriority:{max(primaries) + 1}\n".encode()
    except (OSError, UnicodeError, ValueError) as error:
        raise RuntimeError(f"Ubuntu runner mirrorlist has no usable fallback: {error}") from error


def mirror_sources(apt, destination):
    # _apt must be able to read these root-created source copies and mirrorlists.
    destination.chmod(0o755)
    parts = destination / "sources.list.d"
    parts.mkdir(mode=0o755)
    parts.chmod(0o755)
    mirrors = {}

    def replace(match):
        uri = match.group(0)
        original = uri if uri == RUNNER_URI else uri.rstrip("/") + "/"
        if original not in mirrors:
            mirror = destination / f"mirror-{len(mirrors)}.txt"
            contents = (runner_mirrors(apt) if original == RUNNER_URI else
                        f"{original}\tpriority:1\n{FALLBACK}\tpriority:2\n".encode())
            mirror.write_bytes(contents)
            mirror.chmod(0o644)
            mirrors[original] = f"mirror+file:{mirror}"
        return mirrors[original]

    def rewrite(text, suffix):
        if suffix == ".sources":
            def stanza(match):
                block = match.group(0)
                if re.search(r"^Enabled:[ \t]*no[ \t]*\r?$", block, re.M | re.I):
                    return block
                field = re.search(r"^(URIs:)([^\r\n]*(?:\r?\n[ \t]+[^\r\n]+)*)",
                                  block, flags=re.M | re.I)
                if not field:
                    return block
                uris = field.group(2).split()
                kept = [uri for uri in uris if not MICROSOFT_NOBLE.fullmatch(uri)]
                if not kept and uris:
                    return ""
                value = field.group(2) if kept == uris else " " + " ".join(kept)
                return block[:field.start(2)] + SOURCE_URI.sub(replace, value) + block[field.end(2):]
            return re.sub(r"(?:[^\r\n]+\r?\n?)+", stanza, text)
        # The hosted GUI packages are Ubuntu packages. Keep the runner's
        # Microsoft product feed outside this private transaction.
        return re.sub(r"^([ \t]*deb(?:-src)?[ \t]+(?:\[[^\]\r\n]*\][ \t]+)?)(\S+)([^\r\n]*)",
                      lambda line: "" if MICROSOFT_NOBLE.fullmatch(line.group(2)) else
                      line.group(1) + SOURCE_URI.sub(replace, line.group(2)) + line.group(3), text, flags=re.M)

    main = apt / "sources.list"
    sources = ([main] if main.exists() else []) + sorted(
        path for path in (apt / "sources.list.d").glob("*")
        if path.suffix in (".list", ".sources")
    )
    (destination / "sources.list").write_text("", encoding="utf-8")
    (destination / "sources.list").chmod(0o644)
    for source in sources:
        target = destination / "sources.list" if source == main else parts / source.name
        target.write_bytes(rewrite(source.read_bytes().decode("utf-8"), source.suffix).encode("utf-8"))
        target.chmod(0o644)
    if not mirrors:
        raise RuntimeError("Ubuntu hosted sources have no usable fallback")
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
