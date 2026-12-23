"""Data-only regression cases. No SDK, Gradle, APK installation, or networks."""
import hashlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import xml.etree.ElementTree as ET
import zipfile

from app.build import validate
from validation import device


def small_model():
    link = {"to": "dex:detail", "label": "Choose", "origin": "edited"}
    button = {"type": "button", "name": "Entry", "origin": "observed", "depth": 0,
              "display": "Choose", "site": "1", "navigate": "dex:detail"}
    screen = {"id": "dex:main", "title": "List", "controls": [button], "routes": [link], "layout": "partial"}
    detail = {"id": "dex:detail", "title": "Detail", "controls": [], "routes": [], "layout": "unknown"}
    return {"schema": 1, "screens": [screen, detail], "rules": [], "images": {}, "simulation": False, "persistence": False}


def archive(files):
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w") as z:
        for name, value in files.items():
            z.writestr(name, value)
    return stream.getvalue()


class BuildTests(unittest.TestCase):
    def test_sdk_examples_allow_only_distinct_short_ascii_integers(self):
        valid=[["-20","20"],["0","0"],["5","5.0 kg"]]
        self.assertEqual(device.validate_examples(valid),valid)
        for unexpected in [["1.0","1"],["1\n","1"],["٢","2"],["-0","0"],["1; echo","1"],
                           ["001","1"],["100000000","X"],["2",""],["2",{}],["5","5.0 kg"]]:
            with self.subTest(sample=unexpected),self.assertRaises(device.DeviceError):
                device.validate_examples(valid+[unexpected])
        with self.assertRaises(device.DeviceError):
            device.validate_examples([[str(n),str(n)] for n in range(7)])

    def test_button_actions_are_closed_typed_and_screen_local(self):
        model=small_model()
        page=model["screens"][0]
        page["routes"][0]["origin"]="inferred"
        page["controls"].extend([dict(type=kind,depth=0,name="field",site="2",origin="inferred")
                                 for kind in ("button","input","text")])
        model["rules"]=[dict(title="Convert",id="native:r1",operation=dict(kind="i32",tokens=["p0",2,"mul"]))]
        action=dict(button=1,input=2,output=3,operation="native:r1")
        page["actions"]=[action]
        validate(model)
        for field,value in (("input",3),("button",0),("output",1),("input",False),("script","run"),
                            ("operation","missing"),("output",1000)):
            page["actions"]=[{**action,field:value}]
            with self.subTest(field=field), self.assertRaises(ValueError):
                validate(model)
        page["actions"]=[action,action]
        with self.assertRaises(ValueError):
            validate(model)
        page["actions"]=[action]
        page["panel"]="chart"
        with self.assertRaises(ValueError):
            validate(model)
        model["simulation"]=True
        validate(model)
        for tokens in [["p0","mul"],[2],["p0",2],["p0","call"],["p1"],["p0",2.1,"add"],
                       ["p0",True,"add"],["p0",2147483648,"mul"],["p0"]+[1,"add"]*16]:
            model["rules"][0]["operation"]["tokens"]=tokens
            with self.subTest(tokens=tokens), self.assertRaises(ValueError):
                validate(model)

    def test_graph_contract_rejects_code_in_controls_and_forged_bindings(self):
        validate(small_model())
        for field, value in [("navigate", "dex:absent"), ("parent", 0), ("type", "image"), ("rule", "fake"),
                             ("columns", 2), ("depth", 9), ("url", "example"), ("class", "user class"),
                             ("handler", "user code"), ("image", "../file"), ("color", "red"), ("sample", float("inf"))]:
            model = small_model()
            model["screens"][0]["controls"][0][field] = value
            with self.subTest(field=field), self.assertRaises(ValueError):
                validate(model)
        for key, value in [("argv", ["--unsafe"]), ("schema", True), ("persistence", True), ("simulation", 1)]:
            model = small_model()
            model[key] = value
            with self.subTest(field=key), self.assertRaises(ValueError):
                validate(model)

    def test_compiler_limits_and_typed_rules(self):
        model = small_model()
        rule = {"id": "dex:scale", "title": "Scale", "operation": {"kind": "affine", "scale": 1.8, "offset": 32}}
        model["rules"] = [rule]
        validate(model)
        for op in [{"kind":"absolute"}, {"kind":"clamp","min":-20,"max":80}]:
            rule["operation"] = op
            validate(model)
        model["sampleRule"]="dex:scale"
        with self.assertRaises(ValueError):
            validate(model)
        model["simulation"]=True
        validate(model)
        model["sampleRule"]="foreign:scale"
        with self.assertRaises(ValueError):
            validate(model)
        del model["sampleRule"]
        for op in [{"kind": "affine", "scale": 1.8, "offset": 0, "source": "opaque"},
                   {"kind":"absolute","value":"expression"},
                   {"kind":"clamp","min":2,"max":1},{"kind":"clamp","min":False,"max":10},
                   {"kind": "format", "digits": 10, "suffix": " kg"},
                   {"kind": "range", "min": 100, "max": 80}, {"kind": "opaque"}]:
            rule["operation"] = op
            with self.subTest(kind=op["kind"]), self.assertRaises(ValueError):
                validate(model)
        model = small_model()
        model["screens"][0]["controls"] *= 241
        with self.assertRaises(ValueError):
            validate(model)

    def test_validation_requires_openhack_identity_and_exact_runtime_and_assets(self):
        with tempfile.TemporaryDirectory() as work:
            folder = Path(work)
            project, apk = folder/"test.zip", folder/"app.apk"
            files = {"classes.dex": b"data", "AndroidManifest.xml": b"unsigned", "resources.arsc": b"resources"}
            trusted = archive(files)
            (folder/"compose.apk").write_bytes(trusted)
            (folder/"compose.digest").write_text(hashlib.sha256(trusted).hexdigest())
            model = json.dumps(small_model())
            report = dict(identity="local.openhack.recovered.p"+"a"*20, fingerprint="a"*64, target="compose")
            source = {"app/src/main/"+device.ASSET: model, "recovery-report.json": json.dumps(report)}
            project.write_bytes(archive(source))
            package = {**files, device.ASSET: model}
            apk.write_bytes(archive(package))
            recovered, data = device.verify_inputs(project, apk, folder)
            self.assertEqual(recovered, report)
            self.assertEqual(data, small_model())
            for key, value in [("classes.dex", b"else"), ("classes2.dex", b"new"), ("my.so", b"x"),
                               (device.ASSET, "{}"), ("META-INF/foreign", b"x")]:
                apk.write_bytes(archive({**package, key: value}))
                with self.subTest(name=key), self.assertRaises(device.DeviceError):
                    device.verify_inputs(project, apk, folder)
            report["identity"] = "local.unrelated"
            project.write_bytes(archive({**source, "recovery-report.json": json.dumps(report)}))
            with self.assertRaises(device.DeviceError):
                device.verify_inputs(project, apk, folder)

    def test_accessibility_capture_is_bounded_and_excludes_inputs(self):
        root=ET.fromstring("""<node class="Root" bounds="[0,0][100,200]">
            <node class="android.widget.Button" text="Select" bounds="[0,1][30,10]"/>
            <node class="android.widget.EditText" text="redacted" bounds="[0,1][30,10]"/>
            <node class="android.widget.TextView" password="true" text="redacted" bounds="[0,1][30,10]"/>
            <node class="TextView" text="redacted" bounds="[-5,1][30,10]"/>
            </node>""")
        result=device.layout(list(root.iter("node")),100,200)
        self.assertNotIn("redacted", json.dumps(result))
        self.assertEqual(len(result["items"]),4)
        self.assertEqual(result["items"][1]["parent"],0)
        self.assertEqual(result["items"][1]["text"],"Select")

    def test_selected_avd_only(self):
        class Defaults:
            adb, aapt2, port, serial, output, avd="adb","aapt2",5037,"emulator-5554",".","OH_Mobile_Fixture"
        worker=device.Device(Defaults())
        for responses in [["Other"],["OH_Mobile_Fixture","0"],["OH_Mobile_Fixture","1","0"]]:
            with patch.object(worker,"call",side_effect=responses), self.assertRaises(device.DeviceError):
                worker.verify_device()
        with patch.object(worker,"call",side_effect=["OH_Mobile_Fixture","1","1"]):
            worker.verify_device()
