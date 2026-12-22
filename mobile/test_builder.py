"""Verify the offline compiler's input contract without invoking any SDK tools."""
import hashlib
import json
from pathlib import Path
import unittest
from unittest.mock import patch

from rebuild import build


ROOT = Path(__file__).parent / "rebuild"
SOURCE = """package local.openhack.lab;

// Signed 32-bit return expressions from Ghidra P-code. See evidence.json.
public final class Recovered {
    private Recovered() {}
    public static final int COUNT = 2;

    // A user-provided field value. No pointers or native memory are read.
    public static final class Sample {
        public final int value;
        public Sample(int value) { this.value = value; }
    }

    public static int fn0_add_1(int p0) {
        return (p0 + 1);
    }

    public static int fn1_FUN_a4(Sample input) {
        return input.value & 255;
    }

    public static int invoke(int id, int[] args) {
        switch (id) {
            case 0: return fn0_add_1(args[0]);
            case 1: return fn1_FUN_a4(new Sample(args[0]));
            default: throw new IllegalArgumentException("Unknown function");
        }
    }
}
"""


class CompilerValidation(unittest.TestCase):
    def setUp(self):
        tools = patch.object(build, "TOOLS", ROOT)
        tools.start()
        self.addCleanup(tools.stop)
        self.rows = [
            {"name": "add.1", "path": "lib/arm64-v8a/libsample.so", "arity": 1, "expression": "(p0 + 1)"},
            {"name": "FUN_a4", "path": "lib/arm64-v8a/libsample.so", "arity": 1,
             "field": "u8", "expression": "input.value & 255"},
        ]
        self.payload = {
            "applicationId": "local.openhack.generated.b0123456789abcdef",
            "manifest": (ROOT / "AndroidManifest.xml").read_text(encoding="utf-8"),
            "activityHash": hashlib.sha256((ROOT / "MainActivity.java").read_text(encoding="utf-8").encode()).hexdigest(),
            "catalog": json.dumps(self.rows), "recovered": SOURCE,
        }

    def test_validate_only_fixed_sources_before_build(self):
        build.validate(self.payload)
        for override in [
            {"manifest": "<manifest/>"}, {"applicationId": "org.example.demo"},
            {"activityHash": "0" * 64}, {"compilerOptions": []}, {"recovered": SOURCE + "// extra"},
            {"catalog": "[]"}, {"catalog": json.dumps(self.rows * 513)},
        ]:
            with self.assertRaises(ValueError):
                build.validate({**self.payload, **override})

    def test_reject_inconsistent_catalog(self):
        for index, override in [
            (0, {"arity": True}), (0, {"arity": 5}), (0, {"name": "other"}), (0, {"path": "../app.so"}),
            (0, {"expression": "other()"}), (0, {"expression": "(p0 + 2)"}), (0, {"body": ""}),
            (1, {"field": "i32"}), (1, {"expression": "input.other"}), (1, {"field": "unknown"}),
        ]:
            rows = self.rows.copy()
            rows[index] = {**rows[index], **override}
            with self.assertRaises(ValueError):
                build.validate({**self.payload, "catalog": json.dumps(rows)})
