"""Synthetic archives only. No Android installation, network, Docker or Ghidra required."""
import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

import worker

XML = """<manifest xmlns:android="http://schemas.android.com/apk/res/android"
package="org.example.app" android:versionCode="12" android:versionName="2.0">
<uses-sdk android:minSdkVersion="21" android:targetSdkVersion="34"/>
<uses-permission android:name="android.permission.INTERNET"/>
<application android:label="PRIVATE_FIXTURE_MARKER">
<activity android:name=".Main"/><service android:name="Worker"/>
</application></manifest>"""
LIB = "lib/x86_64/libsample.so"
BINARY = b"\x7fELF synthetic test data"
SHA = "c" * 64


class WorkerTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.apk = Path(temp.name) / "input.apk"

    def archive(self, *rows):
        with ZipFile(self.apk, "w") as archive:
            archive.writestr("AndroidManifest.xml", b"fixture")
            for name, value in rows:
                archive.writestr(name, value)

    def test_bad_paths_ambiguous_names_and_links(self):
        link = ZipInfo("assets/link")
        link.external_attr = 0o120777 << 16
        for name in ("/file", "../outside", "lib/../../outside", "C:/bad", "a\\b", "a//b",
                     "androidmanifest.xml", link, "base.apk", "BundleConfig.pb", "toc.pb"):
            with self.subTest(name=name):
                # Windows normalizes backslashes when creating an entry. Preserve the raw malformed name on disk.
                self.archive(("a|b" if name == "a\\b" else name, b"example"))
                if name == "a\\b":
                    self.apk.write_bytes(self.apk.read_bytes().replace(b"a|b", b"a\\b"))
                with self.assertRaises(ValueError):
                    worker.inspect_archive(self.apk)
        self.assertEqual(list(self.apk.parent.iterdir()), [self.apk])

    def test_count_expansion_and_compression_limits(self):
        self.archive(("assets/a", b"data"))
        for limit in ("MAX_ENTRIES", "MAX_EXPANDED", "MAX_INPUT"):
            with patch.object(worker, limit, 1), self.assertRaises(ValueError):
                worker.inspect_archive(self.apk)
        with ZipFile(self.apk, "a") as archive:
            archive.writestr("assets/large", b"a" * 200000, compress_type=ZIP_DEFLATED)
        with self.assertRaises(ValueError):
            worker.inspect_archive(self.apk)

    def test_manifest_and_split_rejection(self):
        info = worker.manifest(XML)
        self.assertEqual(info["targetSdk"], 34)
        self.assertEqual(info["components"][0]["name"], "org.example.app.Main")
        self.assertEqual(info["permissions"], ["android.permission.INTERNET"])
        self.assertNotIn("PRIVATE_FIXTURE_MARKER", json.dumps(info))
        for xml in (XML.replace("<manifest ", '<manifest split="config.en" '),
                    XML.replace("<application ", '<application android:isSplitRequired="true" '),
                    "<!DOCTYPE x>" + XML):
            with self.assertRaises(ValueError):
                worker.manifest(xml)

    @patch.object(worker, "property_value", return_value="14.0")
    @patch.object(worker, "invoke")
    def test_inventory_and_incomplete_dex(self, invoke, _version):
        self.archive(("classes.dex", b"dex"), ("classes2.dex", b"dex"),
                     (LIB, BINARY), ("lib/arm64-v8a/libsample.so", BINARY))
        invoke.side_effect = [XML, "Signer #1 certificate SHA-256 digest: " + SHA,
                              "P d 1\t1\t85\t<TOTAL>\nP d 1 1 85 org.example\nC d 1 1 85 org.example.App\n"]
        info = worker.inventory(self.apk, SHA, self.apk.stat().st_size)
        self.assertEqual(info["files"]["nativeBytes"], 2 * len(BINARY))
        self.assertEqual(info["signerSha256"], SHA)
        self.assertEqual(info["dex"], {"count": 2, "status": "complete", "packages": ["org.example"]})
        analyzer, signer, dex = [call.args[0] for call in invoke.call_args_list]
        self.assertIn("-Dcom.android.sdklib.toolsdir=" + worker.SDK, analyzer)
        self.assertIn(worker.BUILD + "/lib/apksigner.jar", signer)
        self.assertEqual(analyzer[:-3], dex[:-4])
        invoke.side_effect = [XML, "", "P d 2 2 85 <TOTAL>\nP d 1 1 50 org.example\nP d 1 1 35 invalid!"]
        self.assertEqual(worker.inventory(self.apk, SHA, 42)["dex"]["status"], "partial")
        invoke.side_effect = [XML, OSError(), ValueError()]
        partial = worker.inventory(self.apk, SHA, 42)
        self.assertEqual(partial["dex"]["status"], "partial")
        self.assertIsNone(partial["signerSha256"])
        self.assertEqual(partial["libraries"], info["libraries"])

    @patch.object(worker, "property_value", return_value="12.0")
    def test_fixed_native_adapter_with_hash_binding(self, _version):
        self.archive((LIB, BINARY))

        def simulate(args, timeout):
            self.assertIn("-noanalysis", args)
            self.assertIn("-deleteProject", args)
            self.assertNotIn(LIB, args)
            self.assertEqual(args[args.index("-postScript") + 1], "MobileInventory.java")
            out = Path(args[args.index("-postScript") + 2])
            self.addCleanup((out.parent / "library.so").chmod, 0o600)
            out.write_text('{"exports":["hello"],"dependencies":["libc.so"],"raw":"PRIVATE_FIXTURE_MARKER"}')
            return ""

        with patch.object(worker, "invoke", side_effect=simulate):
            result = worker.native_inventory(self.apk, SHA, LIB)
        self.assertNotIn("PRIVATE_FIXTURE_MARKER", json.dumps(result))
        self.assertEqual(result["librarySha256"], hashlib.sha256(BINARY).hexdigest())
        self.assertEqual(result["exports"], ["hello"])
