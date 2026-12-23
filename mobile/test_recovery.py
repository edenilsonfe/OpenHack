"""Small offline fixtures only. No package is executed or passed to Docker."""
import io
import json
from pathlib import Path
import struct
import tempfile
import unittest
from unittest.mock import patch
import zipfile

from recovery import common, dex, managed, resources, javascript, flutter


def output(reader, retain=True):
    return common.Result("0"*64, reader, retain)


def files(items):
    body = io.BytesIO()
    with zipfile.ZipFile(body,"w") as archive:
        for name, value in items.items():
            archive.writestr(name,value)
    with zipfile.ZipFile(body) as archive:
        yield 0,None,archive,[(e.filename,e) for e in archive.infolist()]


class Tests(unittest.TestCase):
    def test_store_offsets_and_expansion(self):
        image=b"MZ"+b"A"*20
        header=struct.pack("<4sIIII",b"XABA",0x80010003,1,2,26)
        table=bytes(26)+struct.pack("<7I",0,74,len(image),0,0,0,0)
        self.assertEqual(list(managed.blocks(header+table+image)),[image])
        old=struct.pack("<4sIIII",b"XABA",1,1,0,0)+struct.pack("<6I",44,len(image),0,0,0,0)
        self.assertEqual(list(managed.blocks(old+image)),[image])
        for bad in [header+table,header+bytes(54)+image,header+bytes(26)+struct.pack("<7I",0,0xfffffff0,40,0,0,0,0)+image]:
            with self.assertRaises(ValueError):
                list(managed.blocks(bad))
        with tempfile.TemporaryDirectory() as work:
            folder=Path(work)
            r=output("managed")
            rows=managed.extract(r,files({"assemblies/main.dll":image,"assemblies/fr/main.dll":image}),folder)
            self.assertEqual(len(rows),1)
            self.assertEqual([x.name for x in folder.iterdir()],["a0000.block"])

    def test_no_source_by_default_and_no_dangling_edges(self):
        r=output("dex",False)
        m=r.module("Classes","classes.dex","b"*64)
        r.item("dex:1","type","test",common.proof(m,"offset"),source={"text":"DO NOT RETAIN"})
        r.link("dex:1","absent","calls",common.proof(m,"offset"))
        data=r.serialize()
        self.assertNotIn(b"DO NOT RETAIN",data)
        self.assertEqual(json.loads(data)["edges"],[])
        self.assertEqual(common.caption("Bearer fake"),"")
        self.assertNotIn("sensitive",common.source("text","line\npassword = sensitive")["text"])

    def test_kotlin_ui_events_and_typed_operations(self):
        code='''@Metadata()
        class Sample extends Activity {
        void run() {
          LinearLayout parent = new LinearLayout(this);
          Button action = new Button(this);
          action.setText("Calculate");
          action.setOnClickListener(listener);
          parent.addView(action);
          ReadingPanel panel = new ReadingPanel(this);
          panel.display(42);
        }
        double convert(double n) { return n * 1.8 + 32; }
        }'''
        controls=dex.extract_widgets(code,{"ReadingPanel":"dex:panel"})
        self.assertEqual(controls[1]["text"],"Calculate")
        self.assertEqual(controls[1]["parent"],0)
        self.assertEqual(controls[1]["event"],"click")
        self.assertEqual(controls[2]["sample"],42)
        self.assertEqual(dict(dex.operations(code))["convert"],dict(kind="affine",scale=1.8,offset=32))
        self.assertFalse(list(dex.operations("double f(double n) { return n * sideEffect(); }")))
        self.assertFalse(list(dex.operations("int f(int n) { return n * 2; }")))
        real_decompiler = "static double fahrenheit(double value) { return (1.8d * value) + 32.0d; }"
        self.assertEqual(dict(dex.operations(real_decompiler))["fahrenheit"],dict(kind="affine",scale=1.8,offset=32))
        self.assertEqual(dict(dex.operations("double f(double x) { return x * -2.0d - 4.0d; }"))["f"],
                         dict(kind="affine",scale=-2.0,offset=-4.0))
        self.assertEqual(dict(dex.operations("boolean valid(double x) { return x >= -1.0d && x <= 3.0d; }"))["valid"],
                         dict(kind="range",min=-1.0,max=3.0))
        for invalid in ("x * (1.8 + 32)", "x * 2 + b", "x * next()", "x / 0", "x + 1 + 2", "(float) x"):
            self.assertFalse(list(dex.operations("double f(double x) { return "+invalid+"; }")))
        self.assertFalse(list(dex.operations("// "+real_decompiler)))

    def test_compose_separate_evidence(self):
        code='import androidx.compose.runtime.Composer;\n@Composable void Screen(Composer c){\nText("Hello",c);\n}'
        self.assertEqual(dex.ui_class("Object",code),"screen")
        self.assertEqual(dex.extract_widgets(code,{})[0]["text"],"Hello")
        self.assertEqual(dex.ui_class("Object","import androidx.compose.runtime.Composer;"),"type")

    def test_compose_dex_content_requires_exact_singleton_and_unique_caption(self):
        call = dict(holder="Lapp/ComposableSingletons$ViewsKt;", getter="getLambda$-210$main",
                    type="Button", method="Browse", pc=23)
        labels = {("app.ComposableSingletons$ViewsKt", "-210"): "Details"}
        controls = []
        dex.recover_button_content(controls, [call, dict(call, pc=44)], labels)
        dex.recover_button_content(controls, [dict(call, holder="Lother/ComposableSingletons$ViewsKt;")], labels)
        dex.recover_button_content(controls, [dict(call, getter="getLambda$-2100$main")], labels)
        self.assertEqual(controls, [])
        dex.recover_button_content(controls, [call], labels)
        dex.recover_button_content(controls, [call], labels)
        self.assertEqual(len(controls), 1)
        self.assertEqual(controls[0]["site"], "DEX Browse @ 0017")
        self.assertEqual(controls[0]["text"], "Details")
        self.assertEqual(controls[0]["origin"], "inferred")

    def test_xml_layout_and_string_lookup(self):
        xml=b'<LinearLayout><TextView text="@0x1234" textSize="14sp"/><Button text="Details"/></LinearLayout>'
        controls=resources.parse_tree(resources.xml_lines(xml),{"0x1234":"Readings"})
        self.assertEqual(controls[1]["text"],"Readings")
        self.assertEqual(controls[2]["parent"],0)
        with self.assertRaises(ValueError):
            resources.xml_lines(b'<!DOCTYPE test><Button/>')

    def test_static_html_never_exports_active_content(self):
        r=output("javascript")
        javascript.read(r,files({"assets/www/index.html":'<main><script>window.alert("unsafe")</script><a href="info.html">Details</a><a href="https://invalid">Remote</a></main>',
              "assets/www/info.html":"<p>Result</p>", "assets/www/calc.js":"function scale(n){return n*2+1;}",
              "assets/index.android.bundle":javascript.HERMES+b"\x60\0\0\0"}),None,None)
        blob=r.serialize()
        self.assertNotIn(b"unsafe",blob)
        self.assertNotIn(b"https:",blob)
        self.assertTrue(any(x.get("operation",{}).get("scale")==2 for x in r.data["items"]))
        self.assertEqual(len([e for e in r.data["edges"] if e["relation"]=="navigates_to"]),1)
        self.assertTrue(any(s["technology"]=="Hermes" for s in r.data["signals"]))

    def test_dwarf_identity_binds_to_both_abi_and_build(self):
        class Symbol:
            name="_kDartSnapshotData"
        class Binary:
            def get_section_by_name(self,name): return self
            def iter_symbols(self): return [Symbol()]
        for bid,arch,expected in [("abc","ARM",True),("abc","x64",False),("def","ARM",False)]:
            r=output("flutter")
            with patch.object(flutter,"elf",return_value=(Binary(),"abc","ARM")), patch.object(flutter,"methods",return_value=(bid,arch,[("FirstScreen",1,20)])):
                flutter.read(r,files({"lib/arm64-v8a/libapp.so":b"ELF"}),None,b"dummy")
            self.assertEqual(any(i["kind"]=="method" for i in r.data["items"]),expected)
            self.assertFalse(any(e["relation"]=="navigates_to" for e in r.data["edges"]))
