"""Static-only HTML and JavaScript observations. Never instantiate a JS runtime or browser here."""
from html.parser import HTMLParser
import posixpath
import re
from .common import MIB, caption, proof, sha, source, text, view, widget

HERMES = bytes.fromhex("c61fbc03c103191f")
TAG = {"div":"container","section":"container","main":"container","header":"container","li":"text","p":"text",
       "form":"container","label":"text","span":"text","h1":"text","h2":"text","h3":"text","button":"button",
       "a":"button","input":"input","textarea":"input","select":"input","img":"image","canvas":"custom",
       "ul":"list","ol":"list","dialog":"dialog","progress":"progress","ion-button":"button","ion-list":"list",
       "ion-title":"text","ion-input":"input","ion-content":"container"}


def local(name, path):
    if not name or ":" in name or name.startswith(("//","#")) or "\\" in name:
        return None
    target=posixpath.normpath(posixpath.join(posixpath.dirname(path),name.split("#")[0].split("?")[0]))
    return target if target.startswith("assets/") else None


class Markup(HTMLParser):
    def __init__(self, path):
        super().__init__()
        self.path=path
        self.nodes=[]
        self.stack=[]
        self.disabled=None
        self.links=[]
        self.title=""
        self.in_title=False
        self.scripts=[]

    def handle_starttag(self,tag,attrs):
        if self.disabled:
            return
        att=dict(attrs)
        if tag in ("script","style","iframe","object","template","noscript"):
            if tag=="script" and (src:=local(att.get("src"),self.path)):
                self.scripts.append(src)
            self.disabled=tag
            return
        if tag=="title":
            self.in_title=True
        if tag not in TAG or len(self.nodes)>=500:
            return
        site="HTML line "+str(self.getpos()[0])
        w=widget(tag,site,"observed",text=att.get("alt") or att.get("placeholder") or att.get("aria-label"))
        w["type"]=TAG[tag]
        if self.stack:
            w["parent"]=self.stack[-1][1]
        if tag=="img" and (path:=local(att.get("src"),self.path)):
            w["resource"]=text(path,156)
        if tag=="a" and (target:=local(att.get("href"),self.path)):
            self.links.append((len(self.nodes),target,site))
            w["event"]="navigate"
        if att.get("onclick") and (event:=re.fullmatch(r"\s*([\w$]{1,60})\(\s*\);?\s*",att["onclick"])):
            w["event"]=event[1]
        css=(att.get("style") or "")[:500]
        if color:=re.search(r"(?:^|;)\s*color\s*:\s*(#[a-fA-F0-9]{6})\b",css):
            w["color"]=color[1]
        if size:=re.search(r"font-size\s*:\s*(\d{1,2})px",css):
            w["size"]=max(6,min(80,int(size[1])))
        if tag not in ("img","input"):
            self.stack.append((tag,len(self.nodes)))
        self.nodes.append(w)

    def handle_endtag(self,tag):
        if tag==self.disabled:
            self.disabled=None
        if tag=="title":
            self.in_title=False
        if self.stack and tag==self.stack[-1][0]:
            self.stack.pop()

    def handle_data(self,data):
        label=caption(" ".join(data.split()))
        if not label or self.disabled:
            return
        if self.in_title:
            self.title=label
        elif self.stack:
            w=self.nodes[self.stack[-1][1]]
            if w["type"] in ("text","button"):
                w["text"]=caption((w.get("text","")+" "+label).strip())


def read(out,archives,folder,debug):
    pages,links,scripts,handlers={},{},{},{}
    cap=22*MIB
    for part,_,archive,items in archives:
        for name,entry in items:
            if not (name.startswith("assets/") and name.endswith((".html",".htm",".js",".css",".jsx",".bundle",".hbc"))):
                continue
            if entry.file_size>12*MIB or cap<entry.file_size or len(out.ids)>8000:
                out.gap("Script and template index is partial.")
                continue
            data=archive.read(entry)
            cap-=len(data)
            m=out.module(name,"part %d · %s"%(part,entry.filename),sha(data),bytes=len(data),category="Embedded application")
            p=proof(m,entry.filename)
            if data.startswith(HERMES):
                out.signal("Hermes","Bytecode header",m,"implementation")
                if name.endswith("index.android.bundle"):
                    out.signal("React Native","Hermes application bundle",m,"structure")
                if len(data)>=12:
                    out.by_id[m]["signature"]="Bytecode version "+str(int.from_bytes(data[8:12],"little"))
                out.gap("Hermes bytecode is inventoried. JavaScript and component bodies are unavailable.")
                continue
            try:
                code=data.decode("utf8")
            except UnicodeDecodeError:
                out.gap("Binary script payload skipped.")
                continue
            if name.endswith((".htm",".html")):
                out.signal("Embedded web","HTML document",m,"implementation")
                if name.startswith(("assets/www/","assets/public/")):
                    out.signal("Embedded web","Application asset directory",m,"structure")
                if "ion-" in code:
                    out.signal("Ionic","Ionic elements",m,"implementation")
                parser=Markup(name)
                parser.feed(code[:600000])
                parser.close()
                if len(code)>600000 or len(parser.nodes)>=500:
                    out.gap("HTML component budget reached.")
                # Keep a structural outline. Script bodies and raw attributes never enter the preview.
                outline="\n".join("<"+n["name"]+"> "+n.get("text","") for n in parser.nodes)
                key=out.item(m+":page","screen",parser.title or name,p,view=view(parser.nodes,layout="hierarchy",entry=name.endswith("/index.html")),
                             category="HTML document",source=source("html",outline) if out.keep else None)
                pages[name]=key
                links[key]=(m,parser)
                out.link(m,key,"contains",p)
                continue
            if name.endswith(".css"):
                if out.keep:
                    css="\n".join(line for line in code[:96000].splitlines() if not re.search("url\\(|@import",line,re.I))
                    if preview:=source("css",css):
                        out.by_id[m]["source"]=preview
                continue
            scripts[name]=m
            if name.endswith("/cordova.js") or "cordova.define(" in code:
                out.signal("Cordova","Cordova runtime",m,"structure")
            rn=name.endswith("index.android.bundle") or "react-native" in code or "AppRegistry.registerComponent" in code
            if rn:
                out.signal("React Native","Application script bundle",m,"structure")
                if "AppRegistry" in code or "react-native" in code:
                    out.signal("React Native","Native component registration",m,"implementation")
            code=code[:1600000]
            if out.keep:
                safe=re.sub(r"""'[^'\n]*'|"[^"\n]*"|[^\n]*""" + chr(96) + r"""[^\n]*""",'"…"',code[:95000])
                if preview:=source("javascript",safe):
                    out.by_id[m]["source"]=preview
            for i,func in enumerate(re.finditer(r"\bfunction\s+([A-Za-z_$][\w$]{0,80})\s*\(([^()]{0,120})\)",code)):
                if i>=1000:
                    out.gap("JavaScript function limit reached.")
                    break
                site=proof(m,"JS char "+str(func.start()))
                key=out.item(m+":f"+str(i),"method",func[1],site,category="JavaScript",signature=text(func[0]))
                handlers.setdefault(func[1],[]).append(key)
                out.link(m,key,"contains",site)
                body=code[func.end():func.end()+160]
                if (expr:=re.match(r"\s*\{\s*return\s+(\w+)\s*\*\s*(-?\d{1,6}(?:\.\d{1,6})?)\s*(?:\+\s*(-?\d{1,6}(?:\.\d{1,6})?))?\s*;?\s*\}",body)) and expr[1]==func[2].strip():
                    out.by_id[key]["operation"]=dict(kind="affine",scale=float(expr[2]),offset=float(expr[3] or 0))
            if rn:
                from .react_native import recover
                recover(out,m,code,handlers)
    for key,(m,parser) in links.items():
        for i,path,site in parser.links:
            if path in pages:
                out.link(key,pages[path],"navigates_to",proof(m,site),parser.nodes[i].get("text"),control=i)
        for path in parser.scripts:
            if path in scripts:
                out.link(key,scripts[path],"depends_on",proof(m,"script src"))
        for w in parser.nodes:
            targets=handlers.get(w.get("event"),[])
            if len(targets)==1:
                out.link(key,targets[0],"triggers",proof(m,w["site"],"inferred"),w["event"])
    if pages:
        out.gap("Static web structure only. Scripts, remote content and live styles are disabled.")
