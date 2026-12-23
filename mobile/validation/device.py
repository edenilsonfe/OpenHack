"""Manual validation for OpenHack-generated Android packages on a disposable AVD.

This command never looks for a phone, starts an AVD, uninstalls existing apps,
runs project scripts, or runs the original package. See mobile/README.md.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import struct
import subprocess
import sys
import xml.etree.ElementTree as ET
import zipfile


ASSET = "assets/application.json"
ACTIVITY = "local.openhack.recovered.MainActivity"
MIB = 1024 * 1024


class DeviceError(ValueError):
    pass


def require(condition, reason):
    if not condition:
        raise DeviceError(reason)


def digest(value):
    return hashlib.sha256(value).hexdigest()


def layout(nodes, width, height):
    """Keep package-local accessibility geometry. Never include other apps,
    keyboard text, resource paths, editable input or password content."""
    allowed = set(nodes)
    parents = {child:parent for parent in nodes for child in parent if child in allowed}
    items, indexes = [], {}
    for node in nodes:
        rect = list(map(int, re.findall(r"-?\d+", node.get("bounds",""))))
        if len(rect)!=4 or not (0<=rect[0]<rect[2]<=width and 0<=rect[1]<rect[3]<=height):
            continue
        kind = node.get("class","").rsplit(".",1)[-1][:100] or "View"
        row = dict(kind=kind, bounds=rect, enabled=node.get("enabled")=="true", selected=node.get("selected")=="true")
        if node.get("password")!="true" and kind!="EditText" and node.get("text"):
            row["text"]=re.sub(r"[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]"," ",node.get("text"))[:240]
        parent=parents.get(node)
        if parent in indexes:
            row["parent"]=indexes[parent]
        indexes[node]=len(items)
        items.append(row)
        if len(items)>=512:
            break
    return dict(version=1,width=width,height=height,items=items)


def read_member(archive, name, limit):
    info = archive.getinfo(name)
    require(0 < info.file_size <= limit, "Unexpected file size.")
    return archive.read(info)


def verify_inputs(project, apk, trusted):
    require(apk.stat().st_size <= 24*MIB and project.stat().st_size <= 24*MIB, "Unexpected archive size.")
    with zipfile.ZipFile(project) as z:
        report = json.loads(read_member(z, "recovery-report.json", 10*MIB))
        model = json.loads(read_member(z, "app/src/main/"+ASSET, 5*MIB))
    identity = report["identity"]
    fingerprint = report["fingerprint"]
    require(report["target"] in ("java","compose") and re.fullmatch(r"[a-f0-9]{64}", fingerprint)
            and identity=="local.openhack.recovered.p"+fingerprint[:20], "Expected a generated Android identity.")
    runtime = trusted/(report["target"]+".apk")
    require(digest(runtime.read_bytes())==(trusted/(report["target"]+".digest")).read_text().strip(),
            "Use the trusted unsigned runtime from collect-mobile-runtime.")
    with zipfile.ZipFile(apk) as package, zipfile.ZipFile(runtime) as original:
        require(len(package.infolist()) == len(set(package.namelist())), "Duplicate entry.")
        require(json.loads(read_member(package, ASSET, 5*MIB))==model, "Project and APK models differ.")
        names=set(original.namelist())
        signature={"META-INF/MANIFEST.MF","META-INF/LOCAL.RSA","META-INF/LOCAL.SF"}
        added=set(package.namelist())-names-{ASSET}
        require("classes.dex" in names and ASSET not in names and names.issubset(package.namelist())
                and (not added or added==signature) and all(package.getinfo(n).file_size<256*1024 for n in added),
                "The archive does not match the OpenHack runtime.")
        for name in names - {"AndroidManifest.xml"}:
            require(package.getinfo(name).file_size == original.getinfo(name).file_size and
                    package.read(name) == original.read(name), "Runtime content differs from the trusted build.")
    return report,model


def validate_examples(values):
    require(isinstance(values,list) and len(values)<=6, "Invalid example count.")
    inputs=set()
    for pair in values:
        require(isinstance(pair,list) and len(pair)==2 and all(isinstance(x,str) for x in pair)
                and re.fullmatch(r"(?:0|-?[1-9]\d{0,7})",pair[0],re.ASCII)
                and 0<len(pair[1])<=128 and pair[0] not in inputs,"Invalid input or expected output.")
        inputs.add(pair[0])
    return values


class Device:
    def __init__(self, args):
        self.adb=[str(args.adb),"-H","127.0.0.1","-P",str(args.port),"-s",args.serial]
        self.aapt=str(args.aapt2)
        self.output=args.output
        self.avd=args.avd

    def command(self,*args,raw=False):
        result=subprocess.run(args, stdin=subprocess.DEVNULL, capture_output=True, timeout=60, check=False)
        require(not result.returncode,"An Android SDK command failed.")
        return result.stdout if raw else result.stdout.decode("utf8","replace").strip()

    def call(self,*args,raw=False):
        return self.command(*self.adb,*args,raw=raw)

    def verify_device(self):
        require(self.call("emu","avd","name").splitlines()[0].strip()==self.avd, "Wrong emulator.")
        require(self.call("shell","getprop","ro.kernel.qemu")=="1"
                and self.call("shell","getprop","sys.boot_completed")=="1", "Expected a booted emulator.")
        require(re.fullmatch(r"OH_Mobile_[A-Za-z0-9_-]{1,60}",self.avd), "Choose a dedicated OH_Mobile_ AVD.")

    def check_package(self,apk):
        permissions=self.command(self.aapt,"dump","permissions",str(apk))
        require(permissions.strip()=="package: "+self.package,"Unexpected package or permissions.")
        desc=self.command(self.aapt,"dump","xmltree",str(apk),"--file","AndroidManifest.xml")
        require(desc.count("E: activity ")==1 and ('"'+ACTIVITY+'"') in desc and
                not re.search(r"E: (?:receiver|service|activity-alias|uses-permission|permission|instrumentation)\b",desc)
                and desc.count("E: provider ")<=1, "Unexpected Android components.")
        if "E: provider " in desc:
            require('"androidx.startup.InitializationProvider"' in desc and self.package+".androidx-startup" in desc,
                    "Unexpected provider.")

    def start(self):
        result=self.call("shell","am","start","-W","-n",self.package+"/"+ACTIVITY)
        require("Status: ok" in result and self.package in result,"Startup failed.")
        ms=re.search(r"TotalTime:\s*(\d+)",result)
        return int(ms[1]) if ms else None

    def tree(self):
        for _ in range(3):
            self.call("shell","uiautomator","dump","/data/local/tmp/openhack-window.xml")
            raw=self.call("exec-out","cat","/data/local/tmp/openhack-window.xml",raw=True)
            require(len(raw)<2*MIB and b"<!DOCTYPE" not in raw,"Invalid UI hierarchy.")
            root=ET.fromstring(raw)
            nodes=[v for v in root.iter("node") if v.get("package")==self.package]
            if nodes:
                return nodes
        raise DeviceError("The generated application is not in the foreground.")

    def capture(self,name):
        nodes=self.tree()
        png=self.call("exec-out","screencap","-p",raw=True)
        require(png.startswith(b"\x89PNG") and 24<len(png)<9*MIB,"Invalid capture.")
        (self.output/(name+".png")).write_bytes(png)
        frame=layout(nodes,*struct.unpack_from(">II",png,16))
        (self.output/(name+".layout.json")).write_text(json.dumps(frame,indent=2),encoding="utf-8")
        self.log["captures"].append({"name":name,"sha256":digest(png)})

    def locate(self,label,*,scroll=False):
        # A dump can observe the accessibility tree before Compose/AndroidView
        # has committed the update from the last tap. Poll fresh snapshots
        # without sending another tap or scrolling past the first frame.
        for attempt in range(10 if scroll else 3):
            nodes=self.tree()
            for item in nodes:
                if label in (item.get("text"),item.get("content-desc")):
                    return item
            if scroll and attempt >= 2:
                region=next((v for v in nodes if v.get("scrollable")=="true" and "Horizontal" not in v.get("class","")),None)
                if region is None:
                    break
                x,y,w,h=bounds(region)
                self.call("shell","input","swipe",str((x+w)//2),str(h-48),str((x+w)//2),str(y+90),"300")
        raise DeviceError("An expected control is missing.")

    def tap(self,label,scroll=False):
        v=self.locate(label,scroll=scroll)
        require(v.get("enabled")=="true","Expected control is disabled.")
        x,y,w,h=bounds(v)
        self.call("shell","input","tap",str((x+w)//2),str((y+h)//2))

    def step(self,name,identity=None):
        self.log["checks"].append({"check":name,"id":identity,"result":"passed"})
        print("passed",name,flush=True)

    def before_install(self):
        self.verify_device()

    def screen(self, item):
        # A screen name may also occur inside the picker. Await the actual
        # content area before counting a successful transition.
        self.locate(item["title"])
        self.locate("Independent preview · unresolved actions disabled" if item["controls"]
                    else "Layout unavailable · reference required")

    def select_screen(self, item):
        self.tap("Screens")
        self.locate("Find a screen")
        self.tap(item["title"],scroll=True)
        self.screen(item)

    def follow(self, screens, path):
        current=screens[0]
        for index in path[1:]:
            target=screens[index-1]
            routes=[r for r in current["routes"] if r["to"]==target["id"]]
            require(len(routes)==1, "The selected flow requires a unique link for each transition.")
            self.tap(routes[0]["label"]+"  ›",scroll=True)
            self.screen(target)
            self.step("flow-link",current["id"]+">"+target["id"])
            current=target
        self.log["flow"]=[screens[i-1]["id"] for i in path]
        self.capture("flow-end")
        if current!=screens[0]:
            self.select_screen(screens[0])

    def linked_action(self,screens,rule,example):
        for screen in screens[:12]:
            action=next((a for a in screen.get("actions",[]) if a["operation"]==rule),None)
            if not action:
                continue
            self.select_screen(screen)
            self.tap("Calculation input "+str(action["input"]+1),scroll=True)
            self.call("shell","input","text",example[0])
            if "mInputShown=true" in self.call("shell","dumpsys","input_method"):
                self.call("shell","input","keyevent","KEYCODE_BACK")
            i=action["button"]
            button=screen["controls"][i]
            title=button.get("display") or button.get("text") or button["name"]
            self.tap(title+" · Calculate "+str(i+1),scroll=True)
            self.locate("Calculation result "+str(i+1)+" · "+example[1],scroll=True)
            self.step("linked-action",screen["id"]+">"+rule)
            self.capture("linked-action")
            if screen!=screens[0]:
                self.select_screen(screens[0])
            break

    def run(self,report,model,args):
        cases=validate_examples(([args.case] if args.case else [])+getattr(args,"additional",[]))
        require(not cases or model["rules"],"Select a rule before testing an example.")
        if args.flow:
            require(2<=len(args.flow)<=24 and args.flow[0]==1 and all(0<i<=len(model["screens"]) for i in args.flow),
                    "Supply a path starting with screen 1, with up to 24 screens.")
        self.package=report["identity"]
        self.check_package(args.apk)
        self.verify_device()
        existing=self.call("shell","pm","path",self.package) if self.package in self.call("shell","pm","list","packages",self.package) else ""
        require(not existing,"This identity is installed. Start a fresh temporary AVD.")
        self.output.mkdir(parents=True,exist_ok=False)
        self.log={"schema":1,"apk":digest(args.apk.read_bytes()),"fingerprint":report["fingerprint"],
                  "identity":self.package,"checks":[],"captures":[],"sdk":int(self.call("shell","getprop","ro.build.version.sdk"))}
        self.before_install()
        require("Success" in self.call("install",str(args.apk.resolve())), "Install failed.")
        self.log["launchMs"]=self.start()
        screens=model["screens"]
        home=screens[0]
        self.screen(home)
        self.step("start",home["id"])
        self.capture("home")
        if args.expect_text:
            self.locate(args.expect_text,scroll=True)
            self.step("expected-text",home["id"])
        for i,s in enumerate(screens[1:12],1):
            self.select_screen(s)
            self.step("open-screen",s["id"])
            self.capture("screen-"+str(i))
            self.select_screen(home)
        for i,s in enumerate(screens[:12]):
            if not s["routes"]:
                continue
            if i:
                self.select_screen(s)
            link=s["routes"][0]
            target=next(t for t in screens if t["id"]==link["to"])
            self.tap(link["label"]+"  ›",scroll=True)
            self.screen(target)
            self.step("navigate",s["id"]+">"+target["id"])
            if target!=home:
                self.tap("Back")
                self.screen(s)
                self.step("back",s["id"])
            if i and target!=home:
                self.select_screen(home)
        if args.flow:
            self.follow(screens,args.flow)
        for i,example in enumerate(cases):
            self.tap("Rules")
            self.tap("Input value")
            self.call("shell","input","text",example[0])
            self.tap("Calculate",scroll=True)
            self.locate("Rule result · "+example[1])
            self.step("expected-rule",model["rules"][0]["id"])
            if "mInputShown=true" in self.call("shell","dumpsys","input_method"):
                self.call("shell","input","keyevent","KEYCODE_BACK")
                self.locate("Rule result · "+example[1])
            self.capture("rule" if i==0 else "rule-"+str(i+1))
            self.tap("Back")
            self.screen(home)
        if cases:
            self.log["ruleInputs"]=[int(example[0]) for example in cases]
            self.linked_action(screens,model["rules"][0]["id"],cases[0])
        if model["simulation"]:
            self.tap("Simulation")
            self.tap("Simulated connection")
            self.tap("Add sample",scroll=True)
            self.locate("Disconnected")
            self.step("offline-error")
            self.tap("Simulated connection")
            self.tap("Add sample",scroll=True)
            self.locate("25.0 °C  •  77.0 °F")
            self.step("simulated-conversion")
            reference=next((case for case in cases if case[0]=="25"),None)
            if reference and model.get("sampleRule")==model["rules"][0]["id"]:
                self.locate("Sample result · "+reference[1],scroll=True)
                self.step("sample-rule",model["sampleRule"])
            self.capture("simulation")
            self.tap("History and report",scroll=True)
            self.locate("Mean · 25.0 °C  •  77.0 °F")
            self.step("report")
            self.capture("report")
            self.tap("Sample 1 · 25.0 °C  •  77.0 °F",scroll=True)
            self.locate("Sample 1")
            self.step("sample-details")
            self.capture("details")
            self.call("shell","input","keyevent","KEYCODE_BACK")
            self.call("shell","am","force-stop",self.package)
            self.start()
            self.tap("Simulation")
            self.tap("History and report",scroll=True)
            self.locate("Simulation · 1 samples" if model["persistence"] else "No saved values")
            self.step("local-storage" if model["persistence"] else "volatile-storage")
        require(self.call("shell","pidof",self.package),"The generated application exited.")
        self.step("still-running")
        (self.output/"device-report.json").write_text(json.dumps(self.log,indent=2),encoding="utf-8")


def bounds(node):
    rect=list(map(int,re.findall(r"\d+",node.get("bounds",""))))
    require(len(rect)==4 and rect[0]<rect[2] and rect[1]<rect[3], "Invalid layout bounds.")
    return rect


def options(live=False):
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ("adb","aapt2","trusted","output"):
        parser.add_argument("--"+name,required=True,type=Path)
    parser.add_argument("--avd",required=True)
    parser.add_argument("--serial",required=True)
    parser.add_argument("--port",default=5037,type=int)
    if live:
        parser.add_argument("--dashboard-port",default=6969,type=int)
    else:
        for name in ("project","apk"):
            parser.add_argument("--"+name,required=True,type=Path)
        parser.add_argument("--expect-text",help="Independent expected text on the first screen")
        parser.add_argument("--case",nargs=2,metavar=("INPUT","EXPECTED"),help="Independent integer example for the first rule")
        parser.add_argument("--flow",nargs="+",type=int,help="Follow a sequence of 1-based screen numbers, starting at 1")
    args=parser.parse_args()
    require(re.fullmatch(r"emulator-\d{4,5}",args.serial) and 1024<=args.port<=65535,
            "An explicit emulator serial and local ADB port are required.")
    return args


def main():
    args=options()
    report,model=verify_inputs(args.project,args.apk,args.trusted)
    Device(args).run(report,model,args)


if __name__=="__main__":
    try:
        main()
    except Exception as e:
        # Keep child process diagnostics, UI text and inspected paths private.
        print(str(e) if isinstance(e,DeviceError) else "Validation stopped. Check the trusted runtime, selected project and emulator state.",file=sys.stderr)
        sys.exit(1)
