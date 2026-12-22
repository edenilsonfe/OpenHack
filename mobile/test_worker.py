"""Synthetic archives only. No Android installation, network, Docker or Ghidra required."""
import hashlib
import io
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

    @patch.object(worker, "property_value", return_value="12.1.4")
    def test_internal_discovery_uses_fixed_scripts_and_bounded_analysis(self, _version):
        self.archive((LIB, BINARY))
        analysis = {"schema": 1, "discovered": 12, "attempted": 4, "limited": True, "data": [],
                    "functions": [{"name": "FUN_f0", "entry": "0xf0", "internal": True, "field": "u8"}]}

        def simulate(args, timeout):
            self.assertEqual(timeout, 210)
            self.assertEqual(args[args.index("-analysisTimeoutPerFile") + 1], "55")
            self.assertEqual(args[args.index("-preScript") + 1], "MobileFunctionScope.java")
            self.assertEqual(args[args.index("-postScript") + 1], "MobileInventory.java")
            self.assertEqual(args[-2:], ["discover", "-deleteProject"])
            self.assertNotIn("-noanalysis", args)
            self.assertNotIn(LIB, args)
            out = Path(args[args.index("-postScript") + 2])
            self.addCleanup((out.parent / "library.so").chmod, 0o600)
            out.write_text(json.dumps({"exports": [], "dependencies": [], "analysis": analysis,
                                       "pseudocode": "PRIVATE_FIXTURE_MARKER"}))
            return ""

        with patch.object(worker, "invoke", side_effect=simulate):
            result = worker.native_inventory(self.apk, SHA, LIB, discover=True)
        self.assertEqual(result["analysis"], analysis)
        self.assertNotIn("PRIVATE_FIXTURE_MARKER", json.dumps(result))
        self.assertEqual(result["librarySha256"], hashlib.sha256(BINARY).hexdigest())

    def apk_part(self, *rows):
        buffer = io.BytesIO()
        with ZipFile(buffer, "w") as archive:
            archive.writestr("AndroidManifest.xml", b"fixture")
            for name, value in rows:
                archive.writestr(name, value)
        return buffer.getvalue()

    def test_set_identity_and_split_checks(self):
        base, split = self.apk_part(), self.apk_part((LIB, BINARY))
        self.apk.write_bytes(worker.SET_MAGIC + b"".join(len(p).to_bytes(4, "big") + p for p in (base, split)))
        part_xml = XML.replace("<manifest ", '<manifest split="config.x86" ')
        certificate = "Signer #1 certificate SHA-256 digest: " + SHA

        def read(part, cert):
            with patch.object(worker, "invoke", side_effect=[XML, certificate, part, cert]), \
                    patch.object(worker, "property_value", return_value="24.0"):
                return worker.inventory(self.apk, SHA, self.apk.stat().st_size)

        info = read(part_xml, certificate)
        self.assertEqual((info["format"], info["parts"], info["signerSha256"]), ("split", 2, SHA))
        self.assertEqual(len(info["components"]), 2)
        self.assertEqual(info["libraries"][0]["sha256"], hashlib.sha256(BINARY).hexdigest())
        for part, cert in [(XML, certificate), (part_xml, ""), (part_xml, certificate.replace(SHA, "a" * 64)),
                           (part_xml.replace("org.example.app", "org.example.other"), certificate),
                           (part_xml.replace('"12"', '"13"'), certificate)]:
            with self.subTest(part=part, cert=cert), self.assertRaises(ValueError):
                read(part, cert)

    def test_nested_sets_share_archive_limits_and_reject_unsafe_paths(self):
        def wrap(name, data):
            with ZipFile(self.apk, "w") as archive:
                archive.writestr("manifest.json", "{}")
                archive.writestr(name, data)
        wrap("base.apk", self.apk_part((LIB, BINARY)))
        with patch.object(worker, "MAX_ENTRIES", 3), self.assertRaises(ValueError):
            worker.inventory(self.apk, SHA, 42)
        with patch.object(worker, "invoke", side_effect=[XML, ""]), \
                patch.object(worker, "property_value", return_value="24.0"):
            self.assertEqual(worker.inventory(self.apk, SHA, 42)["format"], "xapk")
        for name, data in [("../escape.apk", self.apk_part()), ("base.apk", self.apk_part(("../escape", b"x"))),
                           ("base.apk", self.apk_part(("inner.apk", b"x")))]:
            wrap(name, data)
            with self.assertRaises(ValueError):
                worker.inventory(self.apk, SHA, 42)
        self.apk.write_bytes(worker.SET_MAGIC + b"\x00\x00\x00\x40small")
        with self.assertRaises(ValueError):
            worker.inventory(self.apk, SHA, 42)

    def test_bundletool_selects_one_variant_and_checks_the_index(self):
        def message(number, value):
            return bytes((number * 8 + 2, len(value))) + value

        def variant(filename):
            desc = message(2, filename) + message(3, b"")
            return message(1, message(2, message(2, desc)))
        toc = variant(b"one.apk") + variant(b"two.apk")
        self.assertEqual(worker.variant_paths(toc), ["one.apk"])
        for invalid in [b"", b"\x00", b"\x80" * 15, b"\x0a\x64missing"]:
            with self.assertRaises(ValueError):
                worker.variant_paths(invalid)
        with ZipFile(self.apk, "w") as outer:
            outer.writestr("toc.pb", toc)
            outer.writestr("one.apk", self.apk_part((LIB, BINARY)))
            outer.writestr("two.apk", self.apk_part())
        with patch.object(worker, "invoke", side_effect=[XML, ""]), \
                patch.object(worker, "property_value", return_value="24.0"):
            info = worker.inventory(self.apk, SHA, self.apk.stat().st_size)
        self.assertEqual((info["format"], info["parts"], info["omittedApks"]), ("apks", 1, 1))
        self.assertEqual(info["libraries"][0]["path"], LIB)

    def test_app_bundle_uses_fixed_views_and_never_treats_the_upload_key_as_an_apk_signer(self):
        with ZipFile(self.apk, "w") as bundle:
            bundle.writestr("BundleConfig.pb", b"config")
            bundle.writestr("base/manifest/AndroidManifest.xml", b"proto")
            bundle.writestr("feature/manifest/AndroidManifest.xml", b"another")
            bundle.writestr("base/dex/classes.dex", b"dex")
            bundle.writestr("feature/" + LIB, BINARY)

        def fake(args):
            if "convert" in args:
                with ZipFile(args[-1]) as view:
                    self.assertEqual(view.namelist(), ["AndroidManifest.xml"])
                with ZipFile(args[args.index("-o") + 1], "w") as view:
                    view.writestr("AndroidManifest.xml", b"converted")
                return ""
            if "dex" in args:
                return "P d 1 1 10 org.example"
            self.assertIn("manifest", args)
            return XML
        with patch.object(worker, "invoke", side_effect=fake), patch.object(worker, "property_value", return_value="24.0"):
            data = worker.inventory(self.apk, SHA, self.apk.stat().st_size)
        self.assertEqual((data["format"], data["parts"], data["signerSha256"]), ("aab", 2, None))
        self.assertEqual(data["dex"]["count"], 1)
        self.assertEqual(data["libraries"][0]["path"], LIB)
        self.assertEqual(list(self.apk.parent.iterdir()), [self.apk])
