"""Reference-driven adapter tests. Only in-memory data and source fixtures."""
import json
from pathlib import Path
import unittest

from recovery import common, dart, dex, javascript, managed
from test_recovery import files, output

ROOT=Path(__file__).resolve().parents[1]/"fixtures"/"mobile"
REFERENCE=json.loads((ROOT/"reference.json").read_text(encoding="utf-8"))


class Bench(unittest.TestCase):
    def assert_bench(self,result):
        data=json.loads(result.serialize())
        pages={x["id"]:x for x in data["items"] if x["kind"]=="screen"}
        def name(key):
            return pages[key]["name"].removesuffix("Screen")
        self.assertEqual(set(map(name,pages)),set(REFERENCE["destinations"]))
        self.assertTrue(all(x["view"]["widgets"] for x in pages.values()))
        links=[e for e in data["edges"] if e["relation"]=="navigates_to"]
        pairs={(name(e["from"]),name(e["to"])) for e in links}
        for a,b in REFERENCE["transitions"]:
            self.assertIn((a,b),pairs)
        self.assertIn(("Report","Home"),pairs)
        for e in links:
            source=pages[e["from"]]["view"]["widgets"][e["control"]]
            self.assertEqual(source["type"],"button")
        operations=[x["operation"] for x in data["items"] if x.get("operation")]
        self.assertEqual(len(operations),1)
        rule=operations[0]
        self.assertEqual(rule["kind"],"affine")
        for example in REFERENCE["independentCases"]:
            actual=example["input"]*rule["scale"]+rule["offset"]
            self.assertAlmostEqual(actual,float(example["expected"]))

    def test_flutter_debug_declarations(self):
        code=(ROOT/"flutter"/"bench.dart").read_bytes()
        self.assertLess(len(code),16384)
        kernel=b"\x90\xab\xcd\xef\x00file:///bench/lib/main.dart"+(len(code)|0x8000).to_bytes(2,"big")+code
        result=output("flutter")
        module=result.module("kernel_blob.bin","Debug Kernel",common.sha(kernel))
        dart.kernel(result,module,kernel)
        self.assert_bench(result)
        self.assertNotIn(b"file:///",result.serialize())
        self.assertFalse(any(e["relation"]=="renders" for e in result.data["edges"]))
        views={x["name"]:x["view"]["widgets"] for x in result.data["items"] if "view" in x}
        details=views["DetailsScreen"]
        self.assertFalse(any("reference" in w for w in details))
        self.assertTrue(any(w.get("binding")=="result" for w in details))
        self.assertTrue(any(w.get("event")=="onPressed · convert" for w in details))
        self.assertTrue(any(w.get("text")=="Degrees Celsius" for w in details))
        self.assertTrue(any(w.get("sample")==20 for w in views["ChartScreen"]))

    def test_nested_route_builder_keeps_real_children_only(self):
        code="""Column(children: [CardView(), ElevatedButton(
            onPressed: () => Navigator.of(context).push(MaterialPageRoute(
              builder: (_) => NextScreen(child: Text("Next title")))),
            child: Text("Open")), Text("After")])"""
        syntax=dart.LITERALS.sub(lambda x:" "*len(x[0]),code)
        controls,_=dart.controls(code,syntax,0,{"CardView":"card","NextScreen":"next"},"home")
        self.assertEqual([w.get("reference") for w in controls if w.get("reference")],["card"])
        self.assertEqual([(w["text"],w["parent"]) for w in controls if "text" in w],[("Open",2),("After",0)])

    def test_hybrid_multiple_documents_and_local_script(self):
        rows={"assets/www/"+f.name:f.read_bytes() for f in (ROOT/"hybrid-web").iterdir()
              if f.suffix in {".html",".css",".js"}}
        result=output("javascript")
        javascript.read(result,files(rows),None,None)
        self.assert_bench(result)
        self.assertTrue(any(e["relation"]=="triggers" and e.get("label")=="convert" for e in result.data["edges"]))

    def test_react_native_events_state_and_styles(self):
        js=(ROOT/"react-native"/"Bench.jsx").read_bytes()
        result=output("javascript",False)
        javascript.read(result,files({"assets/Bench.jsx":js}),None,None)
        self.assert_bench(result)
        pages={x["name"]:x["view"] for x in result.data["items"] if x["kind"]=="screen"}
        self.assertEqual(pages["Home"]["widgets"][1]["color"],"#155e75")
        self.assertIn("reading",pages["Details"]["state"])
        self.assertTrue(any(w.get("binding")=="reading" for w in pages["Details"]["widgets"]))
        self.assertNotIn(b"AsyncStorage.setItem",result.serialize())
        self.assertFalse(any("source" in x for x in result.data["items"]))

    def test_synthetic_compose_singletons_and_ambiguous_routes(self):
        one='''class ComposableSingletons$BenchKt {
          static final Unit lambda_123$lambda$0(RowScope a, Composer b, int c) {
            TextKt.Text--suffix("Next", b);
          }
        }'''
        code='''public final void HomeScreen(Composer composer, int changed) {
          ColumnScope col = ColumnScopeInstance.INSTANCE;
          TextKt.Text--suffix("Home", composer);
          ButtonKt.Button(item, ComposableSingletons$BenchKt.INSTANCE.getLambda$123$Bench());
          ColumnScope col2 = ColumnScopeInstance.INSTANCE;
          TextKt.Text--suffix("Home", composer2);
          ButtonKt.Button(item, ComposableSingletons$BenchKt.INSTANCE.getLambda$123$Bench());
          new Chart$$ExternalSyntheticLambda0();
        }'''
        result=output("dex")
        module=result.module("classes.dex","classes.dex","f"*64)
        rows=[dict(name="bench."+name,source=source,interface=False,methods=[],fields=[],interfaces=[],parent=parent)
              for name,source,parent in [("ComposableSingletons$BenchKt",one,"Object"),("Home",code,"Activity")]]
        dex.consume(result,module,rows,[],{},[])
        screen=next(x for x in result.data["items"] if x["kind"]=="screen")
        self.assertEqual([(w["type"],w.get("text")) for w in screen["view"]["widgets"]],
                         [("container",None),("text","Home"),("button","Next")])
        self.assertEqual(screen["view"]["widgets"][2]["parent"],0)
        self.assertEqual(screen["view"]["widgets"][2]["event"],"onClick")

    def test_managed_handler_index_preserves_unambiguous_origin(self):
        result=output("managed")
        module=result.module("Bench.dll","Managed test assembly","a"*64)
        evidence=common.proof(module,"test")
        button=common.widget("Button","IL_1",text="Next",event="Clicked · Advance")
        home=result.item(module+":00000001","screen","Bench.HomePage",evidence,view=common.view([button]))
        details=result.item(module+":00000002","screen","Bench.DetailsPage",evidence,view=common.view([]))
        method=result.item(module+":00000003","method","Advance",evidence)
        result.link(home,method,"contains",evidence)
        managed.connect_views(result,module,[dict(owner=1,page="DetailsPage",method=3,at=6,via="PushAsync")])
        links=result.data["edges"]
        self.assertTrue(any(e.get("control")==0 and e["to"]==method and e["relation"]=="triggers" for e in links))
        self.assertTrue(any(e.get("control")==0 and e["to"]==details and e["relation"]=="navigates_to" for e in links))
        result.item(module+":00000004","screen","Other.DetailsPage",evidence,view=common.view([]))
        managed.connect_views(result,module,[dict(owner=1,page="DetailsPage",method=3,at=6,via="PushAsync")])
        self.assertEqual(len([e for e in links if e["relation"]=="navigates_to"]),1)

    def test_managed_async_commands_link_origin_and_keep_ambiguous_handlers_unresolved(self):
        for overloaded in [False, True]:
            result=output("managed")
            module=result.module("Feature.dll","Managed test assembly","1"*64)
            p=common.proof(module,"IL test")
            button=common.widget("Button","IL_10",text="Details",event="OpenCommand",binding="IsVisible · Enabled")
            def item(n,kind,name,owner=None,**kw):
                key=result.item(module+":%08x"%n,kind,name,p,**kw)
                if owner:
                    result.link(owner,key,"contains",p)
                return key
            home=item(1,"screen","A.HomePage",view=common.view([button]))
            details=item(2,"screen","A.DetailsPage",view=common.view([]))
            vm=item(3,"model","A.HomeViewModel")
            cmd=item(4,"property","OpenCommand",vm)
            handle=item(5,"method","OpenAsync",vm)
            state=item(6,"type","<OpenAsync>d__5")
            later=item(7,"method","MoveNext",state)
            if overloaded:
                item(8,"method","OpenAsync",vm)
            managed.connect_views(result,module,
                [dict(owner=3,page="DetailsPage",method=7,at=32,via="PushAsync")],
                [dict(owner=3,handler="OpenAsync",method=7,state=6)])
            edges=result.data["edges"]
            self.assertTrue(any(e["from"]==home and e["to"]==cmd for e in edges))
            route=next(e for e in edges if e["relation"]=="navigates_to")
            self.assertEqual(route["to"],details)
            self.assertEqual(route.get("control"),None if overloaded else 0)
            self.assertEqual(any(e["from"]==handle and e["to"]==later for e in edges),not overloaded)
            self.assertEqual(route["proof"]["origin"],"inferred")
