"""JADX is used as a reader, never as a source of code for the compiler."""
import json
import re
import subprocess
from .common import MIB, caption, classify, invoke, proof, sha, source, text, view, widget

CLASS = r"[A-Za-z_$][\w$]{0,100}"
PRIVATE = re.compile(r'"(?:\\.|[^"\\])*"|/\*.*?\*/|//[^\n]*', re.S)


def ui_class(base, code):
    if base.endswith(("Activity", "Fragment", "DialogFragment")):
        return "screen"
    if re.search(r"@Composable\b|[(,]\s*(?:androidx\.compose\.runtime\.)?Composer\s+\w+", code) and "Composer" in code:
        return "screen"
    if base.endswith(("Layout", "View", "Widget", "ProgressBar", "Button", "TextView", "Adapter")):
        return "component"
    if base.endswith("ViewModel"):
        return "model"
    if base.endswith("Service"):
        return "service"
    return "type"


def literal_caption(value):
    safe = caption(value)
    return safe if re.fullmatch(r"[\w .,%°/+()!?º:-]{1,90}", safe) else ""


COMPOSE_TEXT = re.compile(r'\bText(?:-[\w$-]+)?\(\s*"([^"\\\n]{1,90})"')
LAMBDA_NAME = re.compile(r'\b(?:lambda_|lambda\$)(-?\d{1,12})\$lambda\$[\w$-]+\(')
LAMBDA_GET = re.compile(r'\b(ComposableSingletons\$[\w$]{1,130})\.INSTANCE\.getLambda\$(-?\d{1,12})[$(]')
COMPOSE_CALL = re.compile(r'\b(Text|Button|OutlinedButton|FilledTonalButton|TextButton|TextField|OutlinedTextField|Row|Column|LazyColumn|Image|Box|Card|Switch|Slider|LinearProgressIndicator|CircularProgressIndicator)(?:-[\w$-]+)?\(\s*(?:"([^"\\\n]{1,90})")?')


def compose_captions(name, code, labels):
    # In Compose, a button's label often lives in a separate compiler
    # singleton. Match the precise class and lambda ID, never adjacent strings.
    if "ComposableSingletons$" not in name or "$$" in name:
        return
    for fn in LAMBDA_NAME.finditer(code):
        body = code[fn.end():fn.end()+5000]
        body = LAMBDA_NAME.split(body, maxsplit=1)[0].split("\n    }",1)[0]
        matches = {literal_caption(v) for v in COMPOSE_TEXT.findall(body)}
        if len(matches) == 1:
            key = (name, fn[1])
            value = matches.pop()
            labels[key] = value if labels.get(key, value) == value else ""


def extract_widgets(code, types, labels=None, namespace=""):
    controls, variables = [], {}
    compose = "Composer" in code
    recorded = set()
    scope = None
    repeated_scope = False
    layout = re.search(r"setContentView\((?:[\w.]*?R\.layout\.(\w+)|(\d{6,10}))\)", code)
    if layout:
        ref = layout[1] or ("0x%08x" % int(layout[2]))
        controls.append(widget("Layout", "setContentView", resource=ref))
    for n,line in enumerate(code.splitlines()[:4200]):
        if len(controls)>=512:
            break
        site="Java line "+str(n+1)
        if len(line)>4096:
            continue
        decl = re.search(r"(?:("+CLASS+r")\s*=\s*)?new\s+("+CLASS+r")\(",line)
        if decl:
            name = decl[2]
            synthetic = "$$ExternalSynthetic" in name or "$$Lambda" in name or "$lambda$" in name
            if not synthetic and (name in types or classify(name)!="custom" or name.endswith("View")):
                if decl[1]:
                    variables[decl[1]] = len(controls)
                w=widget(name,site)
                if name in types:
                    w["reference"]=types[name]
                controls.append(w)
        alias = re.search(r"(?:this\.)?("+CLASS+r")\s*=\s*(?:this\.)?("+CLASS+r");",line)
        if alias and alias[2] in variables:
            variables[alias[1]] = variables[alias[2]]
        prop = re.search(r"("+CLASS+r")\.(setText|setTitle|setHint|setProgress|setOnClickListener|addView|setTextSize|setTextColor)\((.{0,220})",line)
        if prop and prop[1] in variables:
            parent = variables[prop[1]]
            w = controls[parent]
            name,value=prop[2],prop[3]
            lit = re.match(r'"([^"]{1,100})"', value)
            if name=="addView":
                child=variables.get(value.split(")")[0])
                if child is not None and child>parent:
                    controls[child]["parent"]=parent
            elif name=="setOnClickListener":
                w["event"]="click"
            elif name=="setTextSize" and re.match(r"\d+",value):
                w["size"]=min(80,max(6,int(re.match(r"\d+",value)[0])))
            elif name=="setTextColor" and re.match(r"-?\d{1,10}\)",value):
                w["color"]="#%06x"%(int(value.split(")")[0]) & 0xffffff)
            elif lit and literal_caption(lit[1]):
                w["text"]=literal_caption(lit[1])
            else:
                w["binding"]=name
        sample = re.search(r"("+CLASS+r")\.(?:setProgress|display|setValue|update|render)\((-?\d{1,8})\)",line)
        if sample and sample[1] in variables:
            controls[variables[sample[1]]]["sample"]=int(sample[2])
        if compose and not line.lstrip().startswith(("//","/*","*")):
            if re.match(r"\s*(?:public|static|private|protected) .*\{\s*$",line):
                recorded.clear()
                scope = None
                repeated_scope = False
            column = re.search(r"\b(Column|Row)Scope \w+ = (?:Column|Row)ScopeInstance\.INSTANCE",line)
            if column and scope is not None:
                repeated_scope = True
            elif column:
                scope = len(controls)
                controls.append(widget(column[1],site,direction=column[1].lower()))
            for tag in COMPOSE_CALL.finditer(line):
                if len(controls) >= 512:
                    break
                name = tag[1]
                single = LAMBDA_GET.search(line,tag.end())
                title = literal_caption(tag[2] or "")
                event = binding = ""
                marker = None
                if name.endswith("Button"):
                    event = "onClick"
                    if single:
                        key = (namespace + single[1],single[2])
                        title = (labels or {}).get(key,"")
                        marker = (name,key)
                if name.endswith("TextField"):
                    binding = "state"
                    event = "onValueChange"
                if name == "Text" and not title:
                    binding = "expression"
                # JADX duplicates common continuations in Compose restart /
                # skip branches. Deduplicate only calls sharing a singleton,
                # or repeated inlined controls in a repeated scope.
                if marker is not None and marker in recorded:
                    continue
                if marker is not None:
                    recorded.add(marker)
                if name in ("Text","TextField","OutlinedTextField","LinearProgressIndicator","CircularProgressIndicator"):
                    token = (scope,name,title,binding)
                    if token in recorded and scope is not None and repeated_scope:
                        continue
                    recorded.add(token)
                w = widget(name,site,text=title,binding=binding,event=event)
                if name.endswith("TextField"):
                    w["type"] = "input"
                if scope is not None:
                    w["parent"] = scope
                controls.append(w)
    return controls[:512]


def recover_button_content(controls, calls, labels):
    """Supplement incomplete Compose output only with unambiguous DEX evidence."""
    present = {item.get("text") for item in controls if item["type"] == "button"}
    candidates = {}
    for call in calls[:128]:
        holder = re.fullmatch(r"L([\w$/]+);", call["holder"])
        getter = re.fullmatch(r"getLambda\$(-?\d{1,12})(?:\$[\w$-]+)?", call["getter"])
        if not holder or not getter or call["type"] not in (
                "Button", "OutlinedButton", "FilledTonalButton", "TextButton"):
            continue
        label = labels.get((holder[1].replace("/", "."), getter[1]))
        if not label or label in present:
            continue
        candidates[label] = call if label not in candidates else None
    for label, call in candidates.items():
        if call and len(controls) < 512:
            site = "DEX " + text(call["method"], 90) + " @ %04x" % call["pc"]
            controls.append(widget(call["type"], site, text=label, event="onClick"))


def operations(code):
    # Match the entire body of a small double-returning method. No eval or
    # substitution into source, and no integer wrapping guesses.
    matches = re.finditer(r"\b(double|boolean)\s+("+CLASS+r")\(\s*(?:final\s+)?double\s+("+CLASS+r")\s*\)\s*\{\s*return\s+([^;{}]{1,110});\s*\}", PRIVATE.sub(" ",code))
    for m in matches:
        num = r"(-?\d{1,7}(?:\.\d{1,8})?)[dD]?"
        x = re.escape(m[3])
        expr = m[4].strip()
        if m[1] == "boolean":
            bounds = re.fullmatch(x+r"\s*>=\s*"+num+r"\s*&&\s*"+x+r"\s*<=\s*"+num,expr)
            if bounds and float(bounds[1]) <= float(bounds[2]):
                yield m[2], dict(kind="range",min=float(bounds[1]),max=float(bounds[2]))
            continue
        # JADX can place the constant before the input. Preserve operation
        # order: do not flatten x * (a + b), casts or calls into a linear rule.
        addend = re.fullmatch(r"(.{1,90}?)\s*([+-])\s*"+num,expr)
        offset = 0
        if addend and not addend[1].rstrip().endswith("*"):
            expr = addend[1].strip()
            offset = float(addend[3]) * (-1 if addend[2]=="-" else 1)
        if expr.startswith("(") and expr.endswith(")"):
            expr = expr[1:-1].strip()
        factor = re.fullmatch(x+r"\s*\*\s*"+num,expr) or re.fullmatch(num+r"\s*\*\s*"+x,expr)
        if factor or expr==m[3]:
            yield m[2], dict(kind="affine",scale=float(factor[1]) if factor else 1,offset=offset)


def consume(out, module, rows, calls, methods, destinations):
    lines=[]
    dependencies=set()
    for row in rows:
        if row.get("limited"):
            out.gap("DEX class or method index is partial.")
            continue
        if row.get("dependency"):
            package=row["name"].rsplit(".",1)[0]
            if package not in dependencies and len(dependencies)<600:
                dependencies.add(package)
                site=proof(module,"DEX class hierarchy")
                dep=out.item(module+":d"+str(len(dependencies)),"dependency",package,site,category="Runtime package")
                out.link(module,dep,"depends_on",site)
            continue
        code=row.get("source","")
        if "kotlin.Metadata" in code or "@Metadata(" in code:
            out.signal("Kotlin","Class metadata",module,"implementation")
        if ui_class("",code)=="screen":
            out.signal("Compose","Composable declarations",module,"implementation")
        code=re.sub(r"^@(?:kotlin\.)?Metadata\(.*$", "", code, flags=re.M)
        role=ui_class(row["parent"],code)
        if row["name"].rsplit(".",1)[-1].startswith("ComposableSingletons$"):
            role="type"  # A compiler-generated callback holder is not a destination.
        key=module+":t"+str(len(lines))
        lines.append((key,row,role,code))
    types, singleton_labels = {}, {}
    for key,row,role,code in lines:
        compose_captions(row["name"],code,singleton_labels)
        if role in ("component","screen"):
            simple=row["name"].split(".")[-1]
            types[simple]=None if simple in types else key
    types={k:v for k,v in types.items() if v}
    for key,row,role,code in lines:
        if len(out.ids)>23500:
            out.gap("DEX member index is partial.")
            break
        name=row["name"]
        p=proof(module,name)
        visual=None
        if role in ("screen","component"):
            controls=extract_widgets(code,types,singleton_labels,name.rpartition(".")[0]+("." if "." in name else ""))
            if row.get("partial"):
                recover_button_content(controls, row.get("buttonContent", []), singleton_labels)
            states = [label for marker,label in (("mutableStateOf","Mutable state"),("rememberSaveable","Saved state"),
                ("collectAsState","Observed state")) if marker in code]
            visual=view(controls, sum("binding" in w for w in controls), **({"state":states} if states else {}))
            for w in controls:
                if "reference" in w:
                    out.link(key,w["reference"],"creates",proof(module,w["site"],"decompiled"))
            if not controls and role=="component" and classify(row["parent"])!="custom":
                visual=view([widget(row["parent"].split(".")[-1], "Superclass")])
            if "throw new UnsupportedOperationException(\"Method not decompiled" in code:
                out.gap("JADX could not decompile some UI methods. Their controls may be incomplete.")
            if role=="screen":
                for nav in re.finditer(r"\b(?:new\s+Intent|replace|navigate)\([^;{}]{0,132}?\b("+CLASS+r")\.class",code):
                    destinations.append((key,nav[1],p))
        category="Interface" if row["interface"] else "Compose candidate" if "Composer" in code else "DEX type"
        st=source("java",PRIVATE.sub('"…"',code),"decompiled",row.get("partial",False))
        out.item(key,role,name,p,base=text(row["parent"],470),source=st,view=visual,category=category,
                 signature=text(", ".join(row["interfaces"]),450))
        out.link(module,key,"contains",p)
        ops=dict(operations(code))
        labels=[x["name"] for x in row["methods"]]
        for j,fn in enumerate(row["methods"]):
            s=proof(module,fn["id"]+" @ "+str(fn["offset"]))
            mid=key+":f"+str(j)
            methods[fn["id"]]=mid
            out.item(mid,"method",name+"."+fn["name"],s,signature=text(fn["signature"],450),
                     category="DEX" if fn["body"] else "No DEX body",
                     operation=ops.get(fn["name"]) if labels.count(fn["name"])==1 else None)
            out.link(key,mid,"contains",s)
            for caller in fn["usedBy"]:
                if len(calls)<36000:
                    calls.append((caller,mid,s))
            if fn["name"].startswith(("onClick","onItemClick","onCheckedChanged")):
                out.link(key,mid,"triggers",proof(module,s["site"],"inferred"),fn["name"])
        for j,field in enumerate(row["fields"]):
            fid=out.item(key+":p"+str(j),"property",field,p,category="DEX field")
            out.link(key,fid,"contains",p)
        if (fmt:=re.search(r'(?:\.intValue\(\)|\b\w+)\s*\+\s*"(\s*(?:%|°[CF]|km/h|rpm|kg|mV|ms))"',code)) and ".setText(" in code:
            operation=dict(kind="format",digits=0,suffix=fmt[1])
            bid=out.item(key+":fmt","behavior",name+" · Display value",proof(module,name,"inferred"),
                         category="Value formatting",operation=operation)
            out.link(key,bid,"binds_to",proof(module,name,"inferred"))


def read(out, archives, folder, debug):
    calls,methods,destinations=[],{},[]
    count=0
    for part, _, archive, items in archives:
        for name,entry in items:
            if not re.fullmatch(r"classes(?:[1-9]\d*)?\.dex",name):
                continue
            count+=1
            if count>8 or entry.file_size>50*MIB or len(out.ids)>51000:
                out.gap("Additional DEX files exceed the analysis budget.")
                continue
            data=archive.read(entry)
            if not data.startswith(b"dex\n"):
                out.gap("Unknown DEX container.")
                continue
            m=out.module(name,"part %d · %s"%(part,entry.filename),sha(data),bytes=len(data),category="DEX")
            out.signal("Android","DEX header",m,"implementation")
            for marker,tech in ((b"Lkotlin/Metadata;","Kotlin"),(b"Landroidx/compose/runtime/Composer;","Compose"),
                                (b"Lio/flutter/embedding/","Flutter"),(b"Lcom/facebook/react/","React Native")):
                if marker in data:
                    out.signal(tech,marker.decode(),m,"structure")
            block=folder/("classes%d.dex"%count)
            result=folder/("dex%d.jsonl"%count)
            block.write_bytes(data)
            try:
                invoke(["java","-cp","/opt/reader:/opt/tools/jadx.jar","ReadDex",str(block),str(result)],timeout=70)
                if result.stat().st_size>48*MIB:
                    raise ValueError()
                with result.open(encoding="utf-8") as f:
                    consume(out,m,(json.loads(s) for s in f),calls,methods,destinations)
            except (OSError,ValueError,subprocess.SubprocessError):
                out.gap("JADX could not finish one DEX file.")
    for caller,mid,s in calls:
        if caller in methods:
            out.link(methods[caller],mid,"calls",s)
    screens={}
    for row in out.data["items"]:
        if row["kind"]=="screen":
            screens.setdefault(row["name"].split(".")[-1],[]).append(row["id"])
    observed = set()
    for key,name,p in destinations:
        if len(screens.get(name,[]))==1:
            dst = screens[name][0]
            if key == dst or (key,dst) in observed:
                continue
            observed.add((key,dst))
            labels = {name.lower(),re.sub(r"(Activity|Screen|Page|Fragment)$","",name).lower()}
            actions = [(i,w) for i,w in enumerate(out.by_id[key]["view"]["widgets"])
                       if w["type"]=="button" and w.get("event") and w.get("text","").lower() in labels]
            i,button = actions[0] if len(actions)==1 else (None,{})
            out.link(key,dst,"navigates_to",proof(p["module"],p["site"]+" "+button.get("site",""),"inferred"),
                     button.get("text"), control=i)
