"""Read bounded, unencrypted Dart source sections in debug Kernel images.

Treat all syntax as input data. No Dart SDK, snapshots, build scripts or
imports from the inspected package are run. Never retain device file URIs.
"""
import re
from .common import caption, proof, source, text, view, widget

URI = re.compile(rb"file:///[A-Za-z0-9._~%:/+\-]{1,540}?\.dart")
CLASS = re.compile(r"\bclass\s+([A-Za-z_]\w{0,99})\s+extends\s+(StatelessWidget|StatefulWidget|State|HookWidget|ConsumerWidget)\b(?:\s*<\s*(\w{1,100})\s*>)?")
LITERALS = re.compile(r"""(?s)/\*.*?\*/|//[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'""")
CALL = re.compile(r"\b([A-Z]\w{0,99})(?:\.(\w{1,80}))?\s*\(|([()])")
CONTROL = {
    "Scaffold":"container","SafeArea":"container","AppBar":"container","Container":"container",
    "Column":"container","Row":"container","Stack":"container","Align":"container","SizedBox":"container",
    "Center":"container","Padding":"container","Expanded":"container","Flexible":"container",
    "SingleChildScrollView":"container","Wrap":"container","Card":"container","Form":"container",
    "Text":"text","RichText":"text","TextField":"input","TextFormField":"input","SearchBar":"input",
    "ElevatedButton":"button","FilledButton":"button","OutlinedButton":"button","TextButton":"button",
    "IconButton":"button","InkWell":"button","GestureDetector":"button","FloatingActionButton":"button",
    "Image":"image","Icon":"image","ListView":"list","ListTile":"container","GridView":"list",
    "CircularProgressIndicator":"progress","LinearProgressIndicator":"progress","Switch":"toggle",
    "Checkbox":"toggle","AlertDialog":"dialog","BarChart":"chart","LineChart":"chart",
}
SUFFIX = re.compile(r"""['"]\$(?:\{(\w{1,80})\}|(\w{1,80}))([ ]{0,3}(?:%|°[CF]|km/h|rpm|kg|mV|ms))['"]""")
FUNCTION = re.compile(r"\bdouble\s+(\w{1,80})\s*\(\s*double\s+(\w{1,50})\s*\)\s*=>\s*\2\s*\*\s*(-?\d{1,7}(?:\.\d{1,8})?)(?:\s*([+-])\s*(\d{1,7}(?:\.\d{1,8})?))?\s*;")


def packed(data, pos):
    if pos >= len(data):
        raise ValueError()
    v = data[pos]
    n = 1 if v < 128 else 2 if v < 192 else 4
    if pos+n > len(data):
        raise ValueError()
    value = int.from_bytes(data[pos:pos+n],"big") & {1:127,2:0x3fff,4:0x3fffffff}[n]
    return value, pos+n


def units(data):
    if not data.startswith(b"\x90\xab\xcd\xef"):
        return []
    found, roots = [], set()
    for i, match in enumerate(URI.finditer(data)):
        if i >= 20000:
            break
        uri = match[0]
        if b"/lib/" not in uri:
            continue
        try:
            size, start = packed(data,match.end())
        except ValueError:
            continue
        if not (32 <= size <= 320000 and start+size <= len(data)):
            continue
        root, name = uri.rsplit(b"/lib/",1)
        if b".." in name.split(b"/") or len(name)>200:
            continue
        if re.fullmatch(rb"main(?:_\w+)?\.dart",name) and b"runApp(" in data[start:start+size]:
            roots.add(root)
        found.append((root,name,start,size))
    result, filenames, budget = [], set(), 2_000_000
    for root, name, start, size in found:
        if root not in roots or name in filenames or size > budget:
            continue
        try:
            code = data[start:start+size].decode("utf-8")
        except UnicodeDecodeError:
            continue
        if "\0" in code or len(result)>=90:
            continue
        filenames.add(name)
        budget-=size
        result.append((name.decode("ascii"),start,code))
    return result


def declarations(units):
    rows = []
    for name,start,code in units:
        # Keep offsets stable when matching braces and method arguments.
        skeleton = LITERALS.sub(lambda x: " "*len(x[0]),code)
        for match in CLASS.finditer(skeleton):
            if len(rows)>=500:
                return rows
            if match[2]=="StatefulWidget":
                continue  # Match the State<T> below.
            key = match[3] if match[2]=="State" and match[3] else match[1]
            opening=skeleton.find("{",match.end(),match.end()+260)
            if opening<0:
                continue
            depth=0
            end=None
            for index in range(opening,min(len(code),opening+60000)):
                ch=skeleton[index]
                if ch=="{":
                    depth+=1
                if ch=="}":
                    depth-=1
                if not depth:
                    end=index+1
                    break
            if not end:
                continue
            body=code[match.start():end]
            syntax=skeleton[match.start():end]
            build=re.search(r"\bbuild\s*\(\s*BuildContext\b",syntax)
            if build:
                site="Kernel · "+name+" · source "+str(start)+" · line "+str(1+code.count("\n",0,match.start()))
                rows.append((key,site,body,syntax,build.start()))
    return rows


def controls(body,syntax,start,refs,owner,presses=None):
    result,stack,closing=[],[],[]
    # A destination passed to a router is not part of the sender's view.
    # Keep its syntax for route attribution, but skip that argument subtree.
    route_depth=None
    fmt=None
    for match in CALL.finditer(syntax,start):
        if len(result)>=320 or len(stack)>192:
            break
        name=match[1]
        if match[3]==")":
            if stack:
                child=stack.pop()
                if child is not None:
                    closing.append((child,match.start()))
                if route_depth==len(stack):
                    route_depth=None
            continue
        if route_depth is not None or name in ("Navigator","MaterialPageRoute","CupertinoPageRoute","PageRouteBuilder"):
            if route_depth is None:
                route_depth=len(stack)
            stack.append(None)
            continue
        if not name or (name not in CONTROL and name not in refs):
            stack.append(None)
            continue
        p=next((x for x in reversed(stack) if x is not None),None)
        w=widget(name,"build · line "+str(1+body.count("\n",0,match.start())))
        if name in CONTROL:
            w["type"]=CONTROL[name]
        if p is not None:
            w["parent"]=p
        if name in ("Column","Row"):
            w["direction"]="row" if name=="Row" else "column"
        if name in refs and refs[name]!=owner:
            w.update(reference=refs[name],type="container")
        if match[2]=="asset" and name=="Image":
            path=re.match(r"""\s*['"]([\w./-]{1,150})['"]""",body[match.end():match.end()+180])
            if path and caption(path[1]):
                w["resource"]=path[1]
        stack.append(len(result))
        result.append((w,match.end()))
    for index,end in closing:
        w,begin=result[index]
        expr=body[begin:min(end,begin+500)]
        plain=syntax[begin:min(end,begin+500)]
        if "reference" in w:
            x=re.search(r"(?:^|,)\s*\w{1,50}\s*:\s*(-?\d{1,8}(?:\.\d{1,6})?)\s*(?:$|,)",plain)
            if x:
                w["sample"]=float(x[1])
        if w["type"]=="text":
            lit=re.match(r"""\s*['"]([^$'"\n\\]{1,100})['"]""",expr)
            if lit and caption(lit[1]):
                w["text"]=lit[1]
            prop=re.match(r"\s*([A-Za-z_]\w{0,60}(?:\.\w{1,60})?)\s*(?:,|$)",plain)
            if prop and caption(prop[1]):
                w["binding"]=prop[1]
            display=SUFFIX.search(expr)
            if display:
                w["binding"]=display[1] or display[2]
                fmt=dict(kind="format",digits=0,suffix=display[3])
            size=re.search(r"\bfontSize\s*:\s*(\d{1,2})\b",plain)
            if size and 6<=int(size[1])<=80:
                w["size"]=int(size[1])
        if w["type"]=="input":
            label=re.search(r"""\b(?:labelText|hintText)\s*:\s*['"]([^$'"\n\\]{1,100})['"]""",expr)
            if label and caption(label[1]):
                w["text"]=label[1]
        handler=re.search(r"\b(onPressed|onTap)\s*:\s*(?:([A-Za-z_]\w{0,65})\s*(?:,|$))?",plain)
        if w["type"]=="button" and handler and handler[2]!="null":
            w["event"]=handler[1]
            if handler[2] and caption(handler[2]):
                w["event"]+=" · "+handler[2]
            if presses is not None:
                presses.append((begin,end,index))
        if w["type"]=="progress":
            fixed=re.search(r"\bvalue\s*:\s*((?:0|1)(?:\.\d{1,8})?)\s*(?:,|$)",plain)
            val=re.search(r"\bvalue\s*:\s*\(?\s*([A-Za-z_]\w{0,79})",plain)
            if fixed and float(fixed[1])<=1:
                w["sample"]=float(fixed[1])*100
            elif val and val[1]!="null" and caption(val[1]):
                w["binding"]=val[1]
    return [w for w,_ in result],fmt


def kernel(out,module,data):
    files=units(data)
    if not files:
        out.gap("No supported Dart source section found in the debug kernel.")
        return
    out.signal("Flutter","Embedded Dart source sections",module,"implementation")
    rows=declarations(files)
    classes={}
    for i,(name,_,_,_,_) in enumerate(rows):
        classes[name]=module+":v"+str(i) if name not in classes else None
    refs={name:key for name,key in classes.items() if key}
    home=set()
    for _,_,code in files:
        home.update(re.findall(r"\bhome\s*:\s*(?:const\s+)?([A-Z]\w{0,99})\s*\(",LITERALS.sub(" ",code)))
    destinations=[]
    for i,(name,site,body,syntax,start) in enumerate(rows):
        key=module+":v"+str(i)
        presses=[]
        widgets,fmt=controls(body,syntax,start,refs,key,presses)
        is_page=name in home or name.endswith(("Page","Screen")) or any(w["name"]=="Scaffold" for w in widgets)
        p=proof(module,site)
        masked=LITERALS.sub(lambda x:"" if x[0].startswith("/") else '"…"',body)
        out.item(key,"screen" if is_page else "component",name,p,category="Dart widget",
                 view=view(widgets,sum("binding" in w for w in widgets),entry=name in home),
                 source=source("dart",masked))
        out.link(module,key,"contains",p)
        fn=out.item(key+":b","method",name+".build",p,category="Dart declaration")
        out.link(key,fn,"contains",p)
        for w in widgets:
            if "reference" in w:
                out.link(key,w["reference"],"renders",proof(module,w["site"],"inferred"))
        if fmt:
            f=proof(module,site,"inferred")
            bid=out.item(key+":fmt","behavior",name+" · Display value",f,category="Value formatting",operation=fmt)
            out.link(key,bid,"binds_to",f)
        if is_page:
            for dest in re.finditer(r"\b(?:Navigator\.\w+|push)\s*\([^;]{0,280}?\b([A-Z]\w{0,99}(?:Screen|Page))\s*\(",syntax):
                if dest[1] in refs:
                    owners=[i for a,b,i in presses if a<=dest.start()<b]
                    click=owners[0] if len(owners)==1 else None
                    titles=[w["text"] for w in widgets if click is not None and w.get("parent")==click and "text" in w]
                    destinations.append((key,refs[dest[1]],site,click,titles[0] if len(titles)==1 else None))
    for src,dst,site,control,title in destinations:
        if src!=dst and out.by_id.get(dst,{}).get("kind")=="screen":
            out.link(src,dst,"navigates_to",proof(module,site,"inferred"),title,control=control)
    j=0
    for name,start,code in files:
        p=proof(module,"Kernel · "+name+" · source "+str(start),"inferred")
        for match in FUNCTION.finditer(LITERALS.sub(" ",code)):
            if j>=64:
                break
            operation=dict(kind="affine",scale=float(match[3]),offset=float(match[5] or 0)*(-1 if match[4]=="-" else 1))
            fn=out.item(module+":f"+str(j),"method",match[1],p,category="Dart expression",operation=operation)
            out.link(module,fn,"contains",p)
            j+=1
    out.gap("Only static widget construction in recognized debug source sections is represented.")
