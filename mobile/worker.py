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


MAX_PARTS = 64
SET_MAGIC = b"OHAPKS01"


def checked(archive, budget):
    seen = set()
    for entry in archive.infolist():
        name = entry.filename
        relative = name.removesuffix("/")
        normalized = unicodedata.normalize("NFC", relative).casefold()
        mode = stat.S_IFMT(entry.external_attr >> 16)
        budget[0] += 1
        budget[1] += entry.file_size
        if (budget[0] > MAX_ENTRIES or budget[1] > MAX_EXPANDED
                or not name or len(name) > 1024 or name != entry.orig_filename or "\\" in name or ":" in name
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
        yield entry


def varint(data, pos):
    value = 0
    for shift in range(0, 64, 7):
        if pos >= len(data):
            raise ValueError()
        byte = data[pos]
        pos += 1
        value |= (byte & 127) << shift
        if byte < 128:
            return value, pos
    raise ValueError()


def messages(data, field):
    """Read only length-delimited fields of bundletool's bounded toc.pb."""
    pos = 0
    while pos < len(data):
        tag, pos = varint(data, pos)
        wire = tag & 7
        if tag < 8:
            raise ValueError()
        if wire == 2:
            length, pos = varint(data, pos)
            end = pos + length
            if end > len(data):
                raise ValueError()
            if tag >> 3 == field:
                yield data[pos:end]
            pos = end
        elif wire == 0:
            _, pos = varint(data, pos)
        elif wire in (1, 5):
            pos += 8 if wire == 1 else 4
        else:
            raise ValueError()
        if pos > len(data):
            raise ValueError()


def variant_paths(toc):
    # BuildApksResult.variant -> Variant.apk_set -> ApkSet.apk_description.
    # Alternative device variants can each have a different base and the same
    # library paths. Prefer the first split variant, otherwise one standalone.
    standalone = None
    for variant in messages(toc, 1):
        split = []
        for apk_set in messages(variant, 2):
            for desc in messages(apk_set, 2):
                path = next(messages(desc, 2), b"").decode("utf-8")
                if next(messages(desc, 3), None) is not None:
                    split.append(path)
                    if len(split) > MAX_PARTS:
                        raise ValueError()
                elif standalone is None and next(messages(desc, 4), None) is not None:
                    standalone = path
        if split:
            return split
    if standalone:
        return [standalone]
    raise ValueError()


def write_part(stream, folder, parts, length):
    if len(parts) >= MAX_PARTS or length < 4 or length + sum(p.stat().st_size for p in parts) > MAX_INPUT:
        raise ValueError()
    target = folder / f"part{len(parts)}.apk"
    with target.open("xb") as out:
        while length:
            chunk = stream.read(min(length, MIB))
            if not chunk:
                raise ValueError()
            out.write(chunk)
            length -= len(chunk)
    parts.append(target)


def unpack(file, folder, budget):
    parts = []
    with file.open("rb") as stream:
        if stream.read(len(SET_MAGIC)) == SET_MAGIC:
            while length := stream.read(4):
                if len(length) != 4:
                    raise ValueError()
                write_part(stream, folder, parts, int.from_bytes(length, "big"))
            if len(parts) < 2:
                raise ValueError()
            return "split", parts, 0
    with zipfile.ZipFile(file) as archive:
        names = set(archive.namelist())
        if "AndroidManifest.xml" in names:
            return "apk", [file], 0
        if "BundleConfig.pb" in names:
            if "base/manifest/AndroidManifest.xml" not in names or "toc.pb" in names:
                raise ValueError()
            return "aab", [file], 0
        entries = {item.filename: item for item in checked(archive, budget)}
        apks = {name for name in entries if name.lower().endswith(".apk")}
        kind = "xapk" if "manifest.json" in entries else "apks"
        if "toc.pb" in entries:
            if entries["toc.pb"].file_size > MAX_OUTPUT or kind != "apks":
                raise ValueError()
            chosen = variant_paths(archive.read("toc.pb"))
        else:
            chosen = sorted(apks)
        if not chosen or len(set(chosen)) != len(chosen) or not set(chosen) <= apks:
            raise ValueError()
        for name in chosen:
            with archive.open(entries[name]) as stream:
                write_part(stream, folder, parts, entries[name].file_size)
        return kind, parts, len(apks) - len(chosen)


def inspect_archive(apk, selected=None, output=None, *, budget=None, bundle=False):
    counts = dict(count=0, dexBytes=0, nativeBytes=0, resourceBytes=0, otherBytes=0)
    libraries = []
    dex = 0
    with zipfile.ZipFile(apk) as archive:
        names = set(archive.namelist())
        if not bundle and "AndroidManifest.xml" not in names:
            raise ValueError()
        for entry in checked(archive, budget if budget is not None else [0, 0]):
            name = entry.filename
            if (not bundle and name == "BundleConfig.pb") or name == "toc.pb" or name.lower().endswith(".apk"):
                raise ValueError()
            if bundle:
                module, _, relative = name.partition("/")
                if f"{module}/manifest/AndroidManifest.xml" in names:
                    name = relative.removeprefix("dex/")
                elif relative.startswith(("lib/", "dex/")):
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
            elif name.startswith(("assets/", "res/")) or name in ("resources.arsc", "resources.pb"):
                category = "resourceBytes"
            else:
                category = "otherBytes"
            counts[category] += entry.file_size
            sha = hashlib.sha256()
            written = 0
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


def manifest(xml, allow_split=False):
    if len(xml) > MAX_OUTPUT or "<!" in xml:
        raise ValueError()
    root = ET.fromstring(xml)
    app = root.find("application")
    if root.tag != "manifest" or (app is None and not allow_split):
        raise ValueError()
    if not allow_split and ("split" in root.attrib or root.find("uses-split") is not None
                            or root.get(ANDROID + "isSplitRequired") == "true"
                            or app.get(ANDROID + "isSplitRequired") == "true"):
        raise ValueError()
    package = root.attrib["package"]
    sdk = root.find("uses-sdk")

    def sdk_value(key):
        value = sdk.get(ANDROID + key, "") if sdk is not None else ""
        return int(value) if value.isdigit() else None

    components = []
    for node in app if app is not None else ():
        if node.tag in ("activity", "activity-alias", "service", "receiver", "provider"):
            name = node.attrib[ANDROID + "name"]
            if name.startswith("."):
                name = package + name
            elif "." not in name:
                name = package + "." + name
            components.append(dict(type=node.tag, name=name))
    version = root.get(ANDROID + "versionName", "")
    return dict(_split=root.get("split", ""), packageName=package, versionCode=int(root.get(ANDROID + "versionCode", "0")),
                versionName=version if re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,95}", version) else None,
                minSdk=sdk_value("minSdkVersion"), targetSdk=sdk_value("targetSdkVersion"), components=components,
                permissions=sorted({n.attrib[ANDROID + "name"] for n in root
                                    if n.tag in ("uses-permission", "uses-permission-sdk-23", "uses-permission-sdk-m") }))


def bundle_views(file, folder):
    """Make disposable manifest/DEX views for the SDK without generating keys or installing."""
    with zipfile.ZipFile(file) as archive:
        modules = sorted(name.split("/")[0] for name in archive.namelist()
                         if re.fullmatch(r"[^/]+/manifest/AndroidManifest\.xml", name))
        if "base" not in modules or len(modules) > MAX_PARTS:
            raise ValueError()
        for module in modules:
            proto, binary = folder / "manifest.zip", folder / "view.apk"
            source = archive.getinfo(module + "/manifest/AndroidManifest.xml")
            if source.file_size > MAX_OUTPUT:
                raise ValueError()
            with zipfile.ZipFile(proto, "x") as view:
                view.writestr("AndroidManifest.xml", archive.read(source))
            # Only the manifest goes through AAPT2. The original bundle is read-only.
            invoke([BUILD + "/aapt2", "convert", "--output-format", "binary", "-o", str(binary), str(proto)])
            count = 0
            with zipfile.ZipFile(binary, "a") as view:
                for name in archive.namelist():
                    if name.startswith(module + "/dex/") and re.fullmatch(r"classes(?:[1-9]\d*)?\.dex", name.split("/", 2)[2]):
                        with archive.open(name) as src, view.open(name.split("/")[-1], "w") as dst:
                            while chunk := src.read(MIB):
                                dst.write(chunk)
                        count += 1
            yield binary, count, module
            proto.unlink()
            binary.unlink()


def signing_certificate(apk):
    try:
        certificates = invoke(["java", "-jar", BUILD + "/lib/apksigner.jar", "verify", "--print-certs", str(apk)])
        hashes = re.findall(r"^Signer #\d+ certificate SHA-256 digest: ([0-9a-fA-F]{64})\s*$", certificates, re.M)
        if len(hashes) == 1:
            return hashes[0].lower()
    except (OSError, ValueError, subprocess.SubprocessError):
        pass
    return None


def inventory(apk, sha, size):
    analyzer = ["java", "-Dcom.android.sdklib.toolsdir=" + SDK, "-classpath", SDK + "/lib/apkanalyzer-classpath.jar",
                "com.android.tools.apk.analyzer.ApkAnalyzerCli"]
    budget = [0, 0]
    with tempfile.TemporaryDirectory(dir=apk.parent) as tmp:
        folder = Path(tmp)
        kind, parts, omitted = unpack(apk, folder, budget)
        bundle = kind == "aab"
        files, libraries, views = {}, [], []
        for part in parts:
            stats, libs, count = inspect_archive(part, budget=budget, bundle=bundle)
            for key, value in stats.items():
                files[key] = files.get(key, 0) + value
            libraries.extend(libs)
            views.append((part, count, None))
        if len(libraries) > 1024 or len({lib["path"].casefold() for lib in libraries}) != len(libraries):
            raise ValueError()
        records, splits, certs = [], set(), set()
        packages, dex, incomplete = set(), 0, False
        for part, count, module in (bundle_views(apk, folder) if bundle else views):
            xml = invoke([*analyzer, "manifest", "print", str(part)])
            info = manifest(xml, allow_split=bundle or len(parts) > 1)
            split = info.pop("_split")
            if bundle:
                split = "" if module == "base" else module
            if split in splits:
                raise ValueError()
            splits.add(split)
            records.append((split, info))
            if not bundle:
                certs.add(signing_certificate(part))
            if count:
                dex += count
                try:
                    rows = invoke([*analyzer, "dex", "packages", "--defined-only", str(part)])
                    names = {line.split()[-1] for line in rows.splitlines() if re.match(r"^P\s+d\s+", line)}
                    names.discard("<TOTAL>")
                    valid = {n for n in names if re.fullmatch(r"[a-zA-Z_$][a-zA-Z0-9_$]*(?:\.[a-zA-Z0-9_$]+)*", n)
                             and len(n) <= 256}
                    packages.update(valid)
                    incomplete |= not valid or valid != names
                except (OSError, ValueError, subprocess.SubprocessError):
                    incomplete = True
        base = next((info for split, info in records if not split), None)
        if not base or len(certs) > 1 or (len(parts) > 1 and None in certs):
            raise ValueError()
        components = {}
        permissions = set()
        for _, info in records:
            if info["packageName"] != base["packageName"] or (
                    info["versionCode"] != base["versionCode"] and not (bundle and not info["versionCode"])):
                raise ValueError()
            for item in info["components"]:
                components[item["type"], item["name"]] = item
            permissions.update(info["permissions"])
        base.update(components=list(components.values()), permissions=sorted(permissions))
        if kind != "apk":
            base.update(parts=len(records), omittedApks=omitted)
        status = "not-applicable" if not dex else "partial" if incomplete or len(packages) > 20000 else "complete"
        return dict(schema=1, format=kind, sha256=sha, bytes=size, **base, files=files, libraries=libraries,
                    dex=dict(count=dex, status=status, packages=sorted(packages)[:20000]),
                    signerSha256=next(iter(certs), None),
                    tool=dict(name="apkanalyzer", version=property_value(SDK + "/source.properties", "Pkg.Revision")))


def native_inventory(apk, sha, selected, discover=False):
    if not NATIVE.fullmatch(selected):
        raise ValueError()
    binary, result = apk.parent / "library.so", apk.parent / "symbols.json"
    budget = [0, 0]
    with tempfile.TemporaryDirectory(dir=apk.parent) as tmp:
        kind, parts, _ = unpack(apk, Path(tmp), budget)
        libraries = []
        for part in parts:
            _, libs, _ = inspect_archive(part, selected, binary, budget=budget, bundle=kind == "aab")
            libraries.extend(libs)
    library = next((item for item in libraries if item["path"] == selected), None)
    if not library or not binary.exists():
        raise ValueError()
    binary.chmod(0o400)
    analysis = (["-analysisTimeoutPerFile", "55", "-preScript", "MobileFunctionScope.java"]
                if discover else ["-noanalysis"])
    invoke([GHIDRA + "/support/analyzeHeadless", str(apk.parent), "Inventory", "-import", str(binary),
            "-scriptPath", "/opt/adapter", *analysis, "-postScript", "MobileInventory.java", str(result),
            *(["discover"] if discover else []), "-deleteProject"], timeout=210 if discover else 150)
    if result.stat().st_size > MAX_OUTPUT:
        raise ValueError()
    symbols = json.loads(result.read_text())
    return dict(schema=1, apkSha256=sha, librarySha256=library["sha256"], path=selected,
                tool=dict(name="Ghidra", version=property_value(GHIDRA + "/Ghidra/application.properties", "application.version")),
                exports=symbols["exports"], dependencies=symbols["dependencies"],
                **({"analysis": symbols["analysis"]} if "analysis" in symbols else {}))


def main():
    with tempfile.TemporaryDirectory() as work:
        apk = Path(work) / "input.apk"
        sha, size = read_apk(sys.stdin.buffer, apk)
        if sys.argv[1:] == ["inventory"]:
            data = inventory(apk, sha, size)
        elif len(sys.argv) == 3 and sys.argv[1] in ("native", "functions"):
            data = native_inventory(apk, sha, sys.argv[2], discover=sys.argv[1] == "functions")
        else:
            raise ValueError()
        output = json.dumps(data, separators=(",", ":"))
        if len(output) > MAX_OUTPUT:
            raise ValueError()
        sys.stdout.write(output)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, zipfile.BadZipFile, ET.ParseError, subprocess.CalledProcessError):
        sys.exit(2)
    except Exception:
        sys.exit(1)
