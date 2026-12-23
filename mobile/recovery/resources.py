"""Catalog resources by source, configuration and hash. Never reference archive paths on disk."""
import base64
import re
import subprocess
import xml.etree.ElementTree as ET
from .common import MIB, caption, invoke, proof, sha, source, text, view, widget
from worker import BUILD


def resources_table(dump):
    resources=[]
    last=None
    for line in dump.splitlines():
        if match:=re.match(r"\s+resource (0x[\da-f]+) ([\w]+/[\w.]+)",line):
            last=dict(id=match[1],name=match[2])
        elif last and (val:=re.match(r"\s+\(([^)]*)\) (.*)",line)):
            resources.append({**last, "config":val[1],"value":val[2]})
    return resources


def parse_tree(lines, labels):
    widgets=[]
    levels=[]
    for i,line in enumerate(lines.splitlines()):
        tag=re.match(r"^(\s*)E: ([\w.$-]+)",line)
        if tag:
            if len(widgets)>=512:
                break
            depth=len(tag[1])
            while levels and levels[-1][0]>=depth:
                levels.pop()
            w=widget(tag[2].rsplit(".",1)[-1],"XML node "+str(i+1))
            if levels:
                w["parent"]=levels[-1][1]
            levels.append((depth,len(widgets)))
            widgets.append(w)
        elif widgets and (attr:=re.search(r"A: (?:.*:)?(\w+)(?:\([^)]*\))?=(.+)", line)):
            key,raw=attr[1],attr[2].split(" (Raw:")[0].strip('"')
            val=labels.get(raw.lstrip("@"),raw)
            w=widgets[-1]
            if key in ("text","hint","contentDescription") and caption(val) and not val.startswith("@"):
                w["text"]=caption(val)
            elif key=="orientation":
                w["direction"]="row" if val in ("horizontal","0","0x00000000") else "column"
            elif key in ("src","srcCompat","drawable") and caption(val):
                w["resource"]=caption(val)
            elif key=="onClick" and caption(val):
                w["event"]=caption(val)
            elif key=="textColor" and re.fullmatch(r"#[a-fA-F0-9]{6,8}",val):
                w["color"]="#"+val[-6:]
            elif key=="textSize" and (size:=re.match(r"(\d{1,2})(?:\.\d+)?sp",val)):
                w["size"]=max(6,min(80,int(size[1])))
    return widgets


def xml_lines(raw):
    if b"<!" in raw:
        raise ValueError()
    root=ET.fromstring(raw)
    lines=[]
    def visit(node,depth):
        if depth>40 or len(lines)>=4096:
            return
        lines.append(" "*depth+"E: "+node.tag.split("}")[-1])
        for k,v in list(node.attrib.items())[:40]:
            lines.append(" "*depth+"A: "+k.split("}")[-1]+"="+text(v))
        for child in node:
            visit(child,depth+1)
    visit(root,0)
    return "\n".join(lines)


def category(name):
    if name.endswith((".png",".jpg",".jpeg",".webp",".gif",".avif")):
        return "Image"
    if name.endswith((".ttf",".otf",".woff",".woff2")):
        return "Font"
    if name.endswith(".svg"):
        return "Vector"
    if name.endswith((".arb",".lproj",".po")) or "localization" in name:
        return "Localization"
    if name.endswith(".xml"):
        return "XML"
    if name.endswith((".js",".bundle",".html",".css",".dart")):
        return "Embedded code"
    return "Asset"


def read(out, archives, folder, debug):
    pictures=[]
    layouts, decoded, packed=0,0,0
    for part, apk, archive, items in archives:
        names={n for n,_ in items}
        resources=[(name,e) for name,e in items if name.startswith(("res/","assets/")) or name in ("resources.arsc","resources.pb")]
        if not resources:
            continue
        site="part %d · resources"%part
        m=out.module("Resources · "+str(part+1),site,sha((out.data["buildId"]+site).encode()),category="Package resource index",
                     metrics={"entries":len(resources)})
        out.signal("Android","Packaged resources",m,"structure")
        mapping={}
        labels={}
        if "resources.arsc" in names and "AndroidManifest.xml" in names:
            try:
                table=resources_table(invoke([BUILD+"/aapt2","dump","resources",str(apk)],timeout=14))
                for i,row in enumerate(table[:7000]):
                    value=row["value"]
                    tag=row["name"].split("/")[0]
                    if value.startswith("(file) "):
                        mapping[value.split(" ")[1]]=row
                        labels[row["id"]]=row["name"]
                    elif tag in ("string","dimen","color","style","anim","font","integer","bool","plurals"):
                        loc=proof(m,row["id"]+" "+row["config"])
                        label=caption(value.strip('"'),200)
                        if not row["config"] and label:
                            labels[row["id"]]=label
                        key=out.item(m+":t"+str(i),"resource",row["name"],loc,category=tag,signature=row["id"],
                                     source=source("text",label,partial=False) if out.keep else None)
                        out.link(m,key,"contains",loc)
                if len(table)>7000:
                    out.gap("Resource configuration index is partial.")
            except (ValueError,OSError,subprocess.SubprocessError):
                out.gap("Compiled resource table unavailable.")
        for i,(name,entry) in enumerate(resources):
            if len(out.ids)>=18000:
                out.gap("Resource catalog limit reached.")
                break
            if entry.file_size>48*MIB or decoded+entry.file_size>300*MIB:
                out.gap("Large resources omitted.")
                continue
            decoded+=entry.file_size
            data=archive.read(entry)
            row=mapping.get(name,{})
            label=row.get("name",name)
            kind=category(name.lower())
            p=proof(m,entry.filename)
            key=m+":r"+str(i)
            layout=label.startswith("layout/") or name.startswith(("res/layout","res/menu/"))
            xml=None
            if layout and name.endswith(".xml") and entry.file_size<=512000 and layouts<100:
                layouts+=1
                try:
                    if data.lstrip().startswith(b"<"):
                        xml=xml_lines(data)
                    else:
                        xml=invoke([BUILD+"/aapt2","dump","xmltree",str(apk),"--file",entry.filename],timeout=5,limit=MIB)
                    controls=parse_tree(xml,labels)
                    if controls:
                        ui=out.item(key+":layout","component",label, p,category="XML layout",view=view(controls,layout="hierarchy"),
                                    signature=row.get("id"),source=source("xml",xml) if out.keep else None)
                        out.link(ui,key,"derived_from",p)
                except (ValueError,ET.ParseError,subprocess.SubprocessError):
                    out.gap("Some layout resources cannot be decoded.")
            elif layout:
                out.gap("Additional layout previews omitted.")
            out.item(key,"resource",label,p,category=kind,signature=row.get("id"),bytes=len(data),sha256=sha(data))
            out.link(m,key,"contains",p)
            if out.keep and name.lower().endswith((".png",".jpeg",".jpg")):
                if len(pictures)>=256 or len(data)>=2*MIB or packed+len(data)>10*MIB:
                    out.gap("Image preview budget reached. Additional assets are indexed by name and digest.")
                    continue
                path=folder/("image%d.bin"%len(pictures))
                path.write_bytes(data)
                packed+=len(data)
                pictures.append((key,path))
    if pictures:
        try:
            invoke(["java","-cp","/opt/reader","Thumb",str(folder)],timeout=30)
        except (OSError,ValueError,subprocess.SubprocessError):
            out.gap("Raster thumbnails unavailable.")
        total=0
        for key,path in pictures:
            dest=path.with_suffix(".bin.png")
            if not dest.is_file():
                out.gap("Some images could not be decoded within the preview limits.")
            elif dest.stat().st_size<=96000 and total+dest.stat().st_size<=3*MIB:
                raw=dest.read_bytes()
                total+=len(raw)
                out.by_id[key]["png"]=base64.b64encode(raw).decode("ascii")
            else:
                out.gap("Image preview byte budget reached.")
