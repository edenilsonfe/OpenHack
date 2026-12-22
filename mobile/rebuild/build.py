"""Compile only the server-generated Java return models in an offline, disposable job."""
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import tempfile
import zipfile

TOOLS = Path("/opt/builder")
PLATFORM = str(TOOLS / "android.jar")
MAX_INPUT = 2 * 1024 * 1024


def validate(payload):
    if set(payload) != {"applicationId", "activityHash", "catalog", "recovered", "manifest"}:
        raise ValueError()
    if not re.fullmatch(r"local\.openhack\.generated\.b[a-f0-9]{16}(?:\.test)?", payload["applicationId"]):
        raise ValueError()
    activity = (TOOLS / "MainActivity.java").read_text(encoding="utf-8")
    if hashlib.sha256(activity.encode()).hexdigest() != payload["activityHash"]:
        raise ValueError()
    if payload["manifest"] != (TOOLS / "AndroidManifest.xml").read_text(encoding="utf-8"):
        raise ValueError()
    rows = json.loads(payload["catalog"])
    if not isinstance(rows, list) or not 1 <= len(rows) <= 1024:
        raise ValueError()
    # The dashboard never accepts Java. As a second check, reconstruct exactly
    # the permitted declarations from the scalar catalog before invoking javac.
    methods, calls = [], []
    for i, row in enumerate(rows):
        if set(row) - {"field"} != {"arity", "name", "path", "expression"}:
            raise ValueError()
        if not re.fullmatch(r"[a-zA-Z_.$][a-zA-Z0-9_.$@]{0,255}", row["name"]):
            raise ValueError()
        if not re.fullmatch(r"lib/[a-zA-Z0-9_-]{1,48}/lib[a-zA-Z0-9_+.-]{1,150}\.so", row["path"]):
            raise ValueError()
        n = row["arity"]
        if type(n) is not int or not 0 <= n <= 4:
            raise ValueError()
        name = f"fn{i}_" + re.sub(r"[^a-zA-Z0-9_]", "_", row["name"])[:64]
        params = ", ".join(f"int p{j}" for j in range(n))
        args = ", ".join(f"args[{j}]" for j in range(n))
        expr = row["expression"]
        if "field" in row:
            expected_expr = {"u8": "input.value & 255", "i32": "input.value"}.get(row["field"])
            if n != 1 or expected_expr is None or expr != expected_expr:
                raise ValueError()
            params = "Sample input"
            args = "new Sample(args[0])"
        elif not re.fullmatch(r"[0-9p() +*-]{1,512}", expr):
            raise ValueError()
        methods.append(f"    public static int {name}({params}) {{\n        return {expr};\n    }}")
        calls.append(f"            case {i}: return {name}({args});")
    expected = ("package local.openhack.lab;\n\n"
                "// Signed 32-bit return expressions from Ghidra P-code. See evidence.json.\n"
                "public final class Recovered {\n"
                "    private Recovered() {}\n"
                f"    public static final int COUNT = {len(rows)};\n\n"
                "    // A user-provided field value. No pointers or native memory are read.\n"
                "    public static final class Sample {\n"
                "        public final int value;\n"
                "        public Sample(int value) { this.value = value; }\n"
                "    }\n\n"
                + "\n\n".join(methods) + "\n\n"
                "    public static int invoke(int id, int[] args) {\n"
                "        switch (id) {\n" + "\n".join(calls) + "\n"
                '            default: throw new IllegalArgumentException("Unknown function");\n'
                "        }\n    }\n}\n")
    if payload["recovered"] != expected:
        raise ValueError()


def run(*args, env=None):
    subprocess.run(args, check=True, timeout=40, stdin=subprocess.DEVNULL, env=env,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def compile_app(payload):
    validate(payload)
    package = payload["applicationId"]
    Path("Recovered.java").write_text(payload["recovered"], encoding="utf-8")
    assets = Path("assets")
    assets.mkdir()
    (assets / "functions.json").write_text(payload["catalog"], encoding="utf-8")
    Path("AndroidManifest.xml").write_text(payload["manifest"].replace(
        "<manifest ", f'<manifest package="{package}" android:versionCode="1" android:versionName="1.0" ', 1), encoding="utf-8")
    Path("classes").mkdir()
    Path("dex").mkdir()
    run("javac", "-proc:none", "-encoding", "UTF-8", "--release", "8", "-classpath", PLATFORM,
        "-d", "classes", str(TOOLS / "MainActivity.java"), "Recovered.java")
    run("java", "-cp", str(TOOLS / "d8.jar"), "com.android.tools.r8.D8", "--release", "--lib", PLATFORM,
        "--min-api", "24", "--output", "dex", *map(str, sorted(Path("classes").rglob("*.class"))))
    run(str(TOOLS / "aapt2"), "link", "-I", PLATFORM, "--manifest", "AndroidManifest.xml",
        "--min-sdk-version", "24", "--target-sdk-version", "36", "-A", "assets", "-o", "unsigned.apk")
    with zipfile.ZipFile("unsigned.apk", "a") as out:
        out.write("dex/classes.dex", "classes.dex", compress_type=zipfile.ZIP_DEFLATED)
    run(str(TOOLS / "zipalign"), "-f", "4", "unsigned.apk", "aligned.apk")
    # New test identity per job. A signing key never leaves the tmpfs.
    env = dict(os.environ, OH_BUILD_PASSWORD=secrets.token_hex(24))
    run("keytool", "-genkeypair", "-noprompt", "-keystore", "test.p12", "-alias", "lab",
        "-storepass:env", "OH_BUILD_PASSWORD", "-keyalg", "RSA", "-keysize", "2048",
        "-validity", "365", "-dname", "CN=OpenHack Local Function Test", env=env)
    signer = ("java", "-jar", str(TOOLS / "apksigner.jar"))
    run(*signer, "sign", "--ks", "test.p12", "--ks-pass", "env:OH_BUILD_PASSWORD",
        "--out", "function-test.apk", "aligned.apk", env=env)
    run(*signer, "verify", "function-test.apk")
    return Path("function-test.apk").read_bytes()


if __name__ == "__main__":
    try:
        data = sys.stdin.buffer.read(MAX_INPUT + 1)
        if len(data) > MAX_INPUT:
            raise ValueError()
        with tempfile.TemporaryDirectory() as work:
            os.chdir(work)
            result = compile_app(json.loads(data))
            os.chdir("/tmp")
        sys.stdout.buffer.write(result)
    except Exception:
        sys.exit(1)
