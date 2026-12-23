"""Static, bounded JSX and navigation details. No JS runtime, hooks or imports."""
import re
from .common import caption, proof, view, widget

NODES = {
    "SafeAreaView":"container", "ScrollView":"container", "View":"container", "Text":"text",
    "TextInput":"input", "Image":"image", "FlatList":"list", "SectionList":"list",
    "Switch":"toggle", "Button":"button", "Pressable":"button", "TouchableOpacity":"button",
    "Modal":"dialog", "ActivityIndicator":"progress", "LineChart":"chart", "BarChart":"chart",
}
TAG = re.compile(r"<(/?)("+"|".join(NODES)+r")\b")
SYMBOL = r"[A-Za-z_$][\w$]{0,88}"
DECL = re.compile(r"\bfunction\s+("+SYMBOL+r")\s*\([^()]{0,180}\)\s*\{")
LITERAL = re.compile(r"""(?s)/\*.*?\*/|//[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\x60(?:\\.|[^\x60\\])*\x60""")
SCREEN = re.compile(r"""\.Screen(?:\s+name\s*=\s*|,\s*\{\s*name\s*:\s*)['"]([\w -]{1,64})['"]""")
DEST = re.compile(r"""\.navigate\(\s*['"]([\w -]{1,64})['"]\s*[,)]""")
IMPORT = re.compile(r"""(?:\bfrom\s+|\brequire\(\s*)['"]([a-zA-Z0-9_@./-]{1,100})['"]""")


def regions(code):
    """Match only top level declarations with a complete, bounded body."""
    stripped = LITERAL.sub(lambda x: " "*len(x[0]),code)
    by_name = {}
    pos = 0
    for hit in DECL.finditer(stripped):
        if hit.start()<pos:
            continue
        if len(by_name)>=512:
            break
        pos = hit.end()
        depth = 1
        limit = min(len(stripped),pos+60000)
        while pos<limit and depth:
            if stripped[pos]=="{":
                depth+=1
            if stripped[pos]=="}":
                depth-=1
            pos+=1
        if depth:
            continue
        key = hit[1]
        by_name[key] = (hit.start(),pos) if key not in by_name else None
    return stripped,by_name


def controls(body, syntax, offset):
    nodes,links,parents = [],[],[]
    pos=0
    for match in TAG.finditer(syntax):
        if match.start()<pos:
            continue
        if len(nodes)>=300:
            break
        name=match[2]
        if match[1]:
            if parents and parents[-1][0]==name:
                parents.pop()
            continue
        # Find the end of one tag, ignoring arrow functions in JS props.
        depth=0
        pos=match.end()
        while pos<min(len(body),match.end()+1200):
            c=syntax[pos]
            if c=="{":
                depth+=1
            if c=="}":
                depth-=1
            if c==">" and not depth:
                break
            pos+=1
        if pos>=len(body) or syntax[pos]!=">":
            continue
        attrs=body[match.end():pos]
        masked=syntax[match.end():pos]
        label=re.search(r"""\b(?:title|placeholder|accessibilityLabel)\s*=\s*['"]([^'"\n\\]{1,100})['"]""",attrs)
        literal=re.match(r"([^<>{}\n]{1,120})</Text>",body[pos+1:pos+140]) if name=="Text" else None
        label_text=label[1] if label else literal[1] if literal else ""
        site="JS char "+str(offset+match.start())
        node=widget(name,site,text=label_text)
        node["type"]=NODES[name]
        if parents:
            node["parent"]=parents[-1][1]
        if re.search(r"""accessibilityRole\s*=\s*['"]progressbar['"]""",attrs):
            node["type"]="progress"
        if binding:=re.search(r"\b(?:value|data)\s*=\s*\{\s*("+SYMBOL+r")\s*\}",masked):
            if label:=caption(binding[1]):
                node["binding"]=label
        if name=="Text" and (binding:=re.match(r"\{\s*("+SYMBOL+r")\s*\}",syntax[pos+1:pos+130])):
            if label:=caption(binding[1]):
                node["binding"]=label
        if color:=re.search(r"""\bcolor:\s*['"](#[a-fA-F0-9]{6})['"]""",attrs):
            node["color"]=color[1]
        if size:=re.search(r"\bfontSize:\s*(\d{1,2})\b",masked):
            node["size"]=max(6,min(80,int(size[1])))
        if handler:=re.search(r"\b(onPress|onChangeText|onValueChange)\s*=\s*\{",masked):
            node["event"]=handler[1]
            if node["type"]=="button":
                for route in DEST.finditer(attrs):
                    if masked[route.start():].startswith(".navigate"):
                        links.append((route[1],len(nodes),site,node.get("text")))
        if not masked.rstrip().endswith("/"):
            parents.append((name,len(nodes)))
        nodes.append(node)
    return nodes,links


def recover(out, module, code, handlers):
    syntax,functions = regions(code)
    screens,links,seen = {},[],set()
    first = re.search(r"""initialRouteName\s*=\s*['"]([\w -]{1,64})['"]""",code)
    for i,imp in enumerate(IMPORT.finditer(code)):
        if i>=300:
            break
        if imp[1] in seen or syntax[imp.start()].isspace() or not caption(imp[1]):
            continue
        seen.add(imp[1])
        why = proof(module,"JS char "+str(imp.start()))
        dep=out.item(module+":d"+str(i),"dependency",imp[1],why,category="Script reference")
        out.link(module,dep,"depends_on",why)
    for j,match in enumerate(SCREEN.finditer(code)):
        if j>=100:
            out.gap("Script route index is partial.")
            break
        if syntax[match.start()]!="." or not caption(match[1]):
            continue
        why=proof(module,"JS char "+str(match.start()),"inferred")
        attrs=syntax[match.end():match.end()+300].split(">")[0].split(")")[0]
        decl=re.search(r"\bcomponent\s*(?:=\s*\{\s*|:\s*)("+SYMBOL+r")",attrs)
        block = functions.get(decl[1]) if decl else None
        controls_found,nav,states=[],[],[]
        if block:
            a,b=block
            controls_found,nav=controls(code[a:b],syntax[a:b],a)
            for hook in re.finditer(r"\b(?:const|let)\s*\[\s*("+SYMBOL+r")[^\]]{0,100}\]\s*=\s*use(?:State|Reducer)\(",syntax[a:b]):
                if len(states)<50 and caption(hook[1]):
                    states.append(hook[1])
        page=out.item(module+":s"+str(j),"screen",match[1],why,category="Declared route",
                      view=view(controls_found,sum("binding" in w for w in controls_found),entry=bool(first and first[1]==match[1]),state=states))
        out.link(module,page,"contains",why)
        screens[match[1]]=page if match[1] not in screens else None
        if decl:
            targets=[x for x in handlers.get(decl[1],[]) if x.startswith(module+":")]
            if len(targets)==1:
                out.link(page,targets[0],"renders",why)
        links.extend((page,*row) for row in nav)
    for page,name,idx,site,title in links:
        if screens.get(name) and page!=screens[name]:
            out.link(page,screens[name],"navigates_to",proof(module,site,"inferred"),title,control=idx)
    if not any(out.by_id[k]["view"]["widgets"] for k in screens.values() if k):
        # For transformed/createElement bundles without a known component
        # scope keep construction sites unattached to any specific screen.
        flat=[]
        for hit in re.finditer(r"(?:<|(?:createElement|jsx|jsxs)\(\s*)(?:\w{1,60}\.)?("+"|".join(NODES)+r")\b",syntax):
            node=widget(hit[1],"JS char "+str(hit.start()))
            node["type"]=NODES[hit[1]]
            flat.append(node)
            if len(flat)>=300:
                break
        if flat:
            out.item(module+":root","component","Bundle components",proof(module,"Bundle","inferred"),view=view(flat))
    if re.search(r"\b(?:useState|useReducer|createStore)\(",syntax):
        out.item(module+":state","model","State hook",proof(module,"State usage","inferred"))
    for i,nav in enumerate(DEST.finditer(code)):
        if i>=300:
            break
        if screens.get(nav[1]) and syntax[nav.start()]==".":
            event=out.item(module+":ev"+str(i),"event","Navigate · "+nav[1],proof(module,"JS char "+str(nav.start())))
            out.link(event,screens[nav[1]],"triggers",proof(module,"Route reference","inferred"))
    out.gap("Static React Native declarations only. Dynamic routes, effects and callbacks are not executed.")
