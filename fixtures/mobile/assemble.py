"""Wrap controlled sample inputs in ZIPs for static tests. Never install these files."""
from pathlib import Path
import argparse
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).parent


def assemble(manifest, directory, assembly=None):
    if assembly:
        with ZipFile(directory / "maui.apk", "w", ZIP_DEFLATED) as output:
            output.writestr("AndroidManifest.xml", manifest)
            output.write(assembly, "assemblies/Bench.dll")
    with ZipFile(directory / "hybrid.apk", "w", ZIP_DEFLATED) as output:
        output.writestr("AndroidManifest.xml", manifest)
        for file in sorted((ROOT / "hybrid-web").iterdir()):
            if file.suffix in {".js", ".css", ".html"}:
                output.write(file, "assets/www/" + file.name)
    jsx = ROOT / "react-native" / "Bench.jsx"
    if jsx.is_file():
        with ZipFile(directory / "react-native.apk", "w", ZIP_DEFLATED) as output:
            output.writestr("AndroidManifest.xml", manifest)
            output.write(jsx, "assets/Bench.jsx")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--android-fixture", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--assembly", type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    with ZipFile(args.android_fixture) as template:
        entry = template.getinfo("AndroidManifest.xml")
        if entry.file_size > 65536:
            parser.error("Use a manifest from the small Android benchmark.")
        assemble(template.read(entry), args.output, args.assembly)
