"""Fixed offline adapters. Never install an APK, load a library or use archive names as output paths."""
import hashlib
import json
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile
import unicodedata
import xml.etree.ElementTree as ET
import zipfile

MIB = 1024 * 1024
MAX_INPUT = 256 * MIB
MAX_EXPANDED = 1024 * MIB
MAX_ENTRIES = 20000
MAX_OUTPUT = 4 * MIB
NATIVE = re.compile(r"lib/[A-Za-z0-9_-]{1,48}/lib[A-Za-z0-9_+.-]{1,150}\.so")
SDK = "/opt/android/cmdline-tools/latest"
BUILD = "/opt/android/build-tools/current"
GHIDRA = "/opt/ghidra"
ANDROID = "{http://schemas.android.com/apk/res/android}"


def read_apk(stream, target):
    sha = hashlib.sha256()
    size = 0
    with target.open("xb") as out:
        while chunk := stream.read(MIB):
            size += len(chunk)
            if size > MAX_INPUT:
                raise ValueError()
            sha.update(chunk)
            out.write(chunk)
    target.chmod(0o400)
    return sha.hexdigest(), size


def inspect_archive(apk, selected=None, output=None):
    counts = dict(count=0, dexBytes=0, nativeBytes=0, resourceBytes=0, otherBytes=0)
    libraries, seen = [], set()
    expanded = dex = 0
    with zipfile.ZipFile(apk) as archive:
        if len(archive.infolist()) > MAX_ENTRIES:
            raise ValueError()
        for entry in archive.infolist():
            name = entry.filename
            relative = name.removesuffix("/")
            normalized = unicodedata.normalize("NFC", relative).casefold()
            mode = stat.S_IFMT(entry.external_attr >> 16)
            if (not name or len(name) > 1024 or name != entry.orig_filename or "\\" in name or ":" in name
                    or any(ord(char) < 32 for char in name)
                    or any(part in ("", ".", "..") for part in relative.split("/"))
                    or normalized in seen or mode not in (0, stat.S_IFDIR if entry.is_dir() else stat.S_IFREG)
                    or entry.flag_bits & 1 or entry.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)
                    or entry.file_size > MAX_INPUT or entry.file_size > max(1, entry.compress_size) * 200):
                raise ValueError()
            seen.add(normalized)
            if entry.is_dir():
                if entry.file_size:
                    raise ValueError()
                continue
            if name in ("BundleConfig.pb", "toc.pb") or name.lower().endswith(".apk"):
                raise ValueError()
            expanded += entry.file_size
            if expanded > MAX_EXPANDED:
                raise ValueError()
            counts["count"] += 1
            native = NATIVE.fullmatch(name)
            if name.startswith("lib/") and name.endswith(".so") and not native:
                raise ValueError()
            if re.fullmatch(r"classes(?:[1-9]\d*)?\.dex", name):
                dex += 1
                category = "dexBytes"
            elif native:
                category = "nativeBytes"
            elif name.startswith(("assets/", "res/")) or name == "resources.arsc":
                category = "resourceBytes"
            else:
                category = "otherBytes"
            counts[category] += entry.file_size
            sha = hashlib.sha256()
            written = 0
            # Stream all members to verify CRCs and the real decompression budget.
            with archive.open(entry) as source:
                out = output.open("xb") if native and selected == name and output else None
                try:
                    while chunk := source.read(MIB):
                        written += len(chunk)
                        if written > entry.file_size:
                            raise ValueError()
                        if native:
                            sha.update(chunk)
                        if out:
                            if written == len(chunk) and not chunk.startswith(b"\x7fELF"):
                                raise ValueError()
                            out.write(chunk)
                finally:
                    if out:
                        out.close()
            if written != entry.file_size:
                raise ValueError()
            if native:
                libraries.append(dict(path=name, bytes=written, sha256=sha.hexdigest()))
                if len(libraries) > 1024:
                    raise ValueError()
        if "AndroidManifest.xml" not in archive.namelist():
            raise ValueError()
    return counts, libraries, dex


def invoke(argv, timeout=40):
    with tempfile.TemporaryFile() as output:
        subprocess.run(argv, check=True, stdout=output, stderr=subprocess.DEVNULL,
                       stdin=subprocess.DEVNULL, timeout=timeout)
        if output.tell() > 64 * MIB:
            raise ValueError()
        output.seek(0)
        return output.read().decode("utf-8")


def property_value(path, key):
    for line in Path(path).read_text().splitlines():
        name, _, value = line.partition("=")
        if name.strip() == key:
            return value.strip()
    raise ValueError()


def manifest(xml):
    if len(xml) > MAX_OUTPUT or "<!" in xml:
        raise ValueError()
    root = ET.fromstring(xml)
    if (root.tag != "manifest" or "split" in root.attrib or root.find("uses-split") is not None
            or root.get(ANDROID + "isSplitRequired") == "true"
            or root.find("application") is None or root.find("application").get(ANDROID + "isSplitRequired") == "true"):
        raise ValueError()
    package = root.attrib["package"]
    sdk = root.find("uses-sdk")

    def sdk_value(key):
        value = sdk.get(ANDROID + key, "") if sdk is not None else ""
        return int(value) if value.isdigit() else None

    components = []
    for node in root.find("application"):
        if node.tag in ("activity", "activity-alias", "service", "receiver", "provider"):
            name = node.attrib[ANDROID + "name"]
            if name.startswith("."):
                name = package + name
            elif "." not in name:
                name = package + "." + name
            components.append(dict(type=node.tag, name=name))
    version = root.get(ANDROID + "versionName", "")
    return dict(packageName=package, versionCode=int(root.get(ANDROID + "versionCode", "0")),
                versionName=version if re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,95}", version) else None,
                minSdk=sdk_value("minSdkVersion"), targetSdk=sdk_value("targetSdkVersion"), components=components,
                permissions=sorted({n.attrib[ANDROID + "name"] for n in root
                                    if n.tag in ("uses-permission", "uses-permission-sdk-23", "uses-permission-sdk-m") }))


def inventory(apk, sha, size):
    files, libraries, dex = inspect_archive(apk)
    analyzer = ["java", "-Dcom.android.sdklib.toolsdir=" + SDK, "-classpath", SDK + "/lib/apkanalyzer-classpath.jar",
                "com.android.tools.apk.analyzer.ApkAnalyzerCli"]
    info = manifest(invoke([*analyzer, "manifest", "print", str(apk)]))
    signer = None
    try:
        certificates = invoke(["java", "-jar", BUILD + "/lib/apksigner.jar", "verify", "--print-certs", str(apk)])
        hashes = re.findall(r"^Signer #\d+ certificate SHA-256 digest: ([0-9a-fA-F]{64})\s*$", certificates, re.M)
        if len(hashes) == 1:
            signer = hashes[0].lower()
    except (OSError, ValueError, subprocess.SubprocessError):
        pass
    packages = []
    status = "not-applicable"
    if dex:
        status = "partial"
        try:
            rows = invoke([*analyzer, "dex", "packages", "--defined-only", str(apk)])
            names = {line.split()[-1] for line in rows.splitlines() if re.match(r"^P\s+d\s+", line)}
            # apkanalyzer prints this summary as a package row, including with --defined-only.
            names.discard("<TOTAL>")
            packages = sorted(n for n in names if re.fullmatch(r"[a-zA-Z_$][a-zA-Z0-9_$]*(?:\.[a-zA-Z0-9_$]+)*", n) and len(n) <= 256)[:20000]
            if packages and len(packages) == len(names):
                status = "complete"
        except (OSError, ValueError, subprocess.SubprocessError):
            pass
    return dict(schema=1, format="apk", sha256=sha, bytes=size, **info, files=files, libraries=libraries,
                dex=dict(count=dex, status=status, packages=packages), signerSha256=signer,
                tool=dict(name="apkanalyzer", version=property_value(SDK + "/source.properties", "Pkg.Revision")))


def native_inventory(apk, sha, selected):
    if not NATIVE.fullmatch(selected):
        raise ValueError()
    binary, result = apk.parent / "library.so", apk.parent / "symbols.json"
    _, libraries, _ = inspect_archive(apk, selected, binary)
    library = next((item for item in libraries if item["path"] == selected), None)
    if not library or not binary.exists():
        raise ValueError()
    binary.chmod(0o400)
    invoke([GHIDRA + "/support/analyzeHeadless", str(apk.parent), "Inventory", "-import", str(binary),
            "-noanalysis", "-scriptPath", "/opt/adapter", "-postScript", "MobileInventory.java", str(result),
            "-deleteProject"], timeout=150)
    if result.stat().st_size > MAX_OUTPUT:
        raise ValueError()
    symbols = json.loads(result.read_text())
    return dict(schema=1, apkSha256=sha, librarySha256=library["sha256"], path=selected,
                tool=dict(name="Ghidra", version=property_value(GHIDRA + "/Ghidra/application.properties", "application.version")),
                exports=symbols["exports"], dependencies=symbols["dependencies"])


def main():
    with tempfile.TemporaryDirectory() as work:
        apk = Path(work) / "input.apk"
        sha, size = read_apk(sys.stdin.buffer, apk)
        if sys.argv[1:] == ["inventory"]:
            data = inventory(apk, sha, size)
        elif len(sys.argv) == 3 and sys.argv[1] == "native":
            data = native_inventory(apk, sha, sys.argv[2])
        else:
            raise ValueError()
        output = json.dumps(data, separators=(",", ":"))
        if len(output) > MAX_OUTPUT:
            raise ValueError()
        sys.stdout.write(output)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, zipfile.BadZipFile, ET.ParseError):
        sys.exit(2)
    except Exception:
        sys.exit(1)
