"""Isolated package inspection. No input-controlled module imports or file paths."""
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import worker
from recovery.common import Result, archives


def run():
    reader, mode, size = sys.argv[1:]
    if reader == "managed":
        from recovery.managed import read
    elif reader == "resources":
        from recovery.resources import read
    elif reader == "dex":
        from recovery.dex import read
    elif reader == "flutter":
        from recovery.flutter import read
    elif reader == "javascript":
        from recovery.javascript import read
    else:
        raise ValueError()
    n = int(size)
    if mode not in ("index", "source") or n < 0 or n > 16 * worker.MIB or (n and reader != "flutter"):
        raise ValueError()
    debug = sys.stdin.buffer.read(n)
    if len(debug) != n:
        raise ValueError()
    with tempfile.TemporaryDirectory() as work:
        folder = Path(work)
        apk = folder / "input.apk"
        build, _ = worker.read_apk(sys.stdin.buffer, apk)
        result = Result(build, reader, mode == "source")
        read(result, archives(apk, folder), folder, debug)
        sys.stdout.buffer.write(result.serialize())


if __name__ == "__main__":
    try:
        run()
    except Exception:
        sys.exit(1)
