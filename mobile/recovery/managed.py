"""Read PE/CIL in an isolated helper. Never use the CLR loader on a package."""
import json
import re
import struct
from .common import MIB, caption, invoke, proof, sha, source, text, view, widget

COMMAND = ["/opt/dotnet/dotnet", "/opt/managed/Reader.dll"]


def payloads(data):
    if not data.startswith(b"\x7fELF"):
        yield data
        return
    if len(data) < 64 or data[5] != 1 or data[4] not in (1, 2):
        raise ValueError()
    bits64 = data[4] == 2
    table = struct.unpack_from("<Q" if bits64 else "<I", data, 40 if bits64 else 32)[0]
    size, count = struct.unpack_from("<HH", data, 58 if bits64 else 46)
    if size != (64 if bits64 else 40) or not 1 <= count <= 4096 or table + count * size > len(data):
        raise ValueError()
    for i in range(count):
        pos, length = struct.unpack_from("<QQ" if bits64 else "<II", data, table + size*i + (24 if bits64 else 16))
        if length >= 12 and pos + length <= len(data) and data[pos:pos+4] in (b"XABA", b"XALZ", b"MZ\x90\x00"):
            yield data[pos:pos+length]


def blocks(blob):
    if blob.startswith((b"MZ", b"XALZ")):
        yield blob
        return
    marker, version, count, entries, length = struct.unpack_from("<4sIIII", blob)
    if marker != b"XABA" or not 1 <= count <= 512:
        raise ValueError()
    if version == 1:  # Legacy Xamarin.Android store
        base, stride, prefix = 20, 24, 0
    elif version & 0xffff in (2, 3):
        base, stride, prefix = 20+length, 28, 4
        if entries > 4*count or length > entries*16:
            raise ValueError()
    else:
        raise ValueError()
    end = base+count*stride
    if end > len(blob):
        raise ValueError()
    for i in range(count):
        pos, size = struct.unpack_from("<II", blob, base+i*stride+prefix)
        if pos < end or size < 12 or size > 48*MIB or pos + size > len(blob):
            raise ValueError()
        if not blob.startswith((b"XALZ", b"MZ"), pos):
            raise ValueError()
        yield blob[pos:pos+size]


def extract(result, archives, folder):
    records, used = {}, set()
    budget = 220*MIB
    for part, _, archive, items in archives:
        for name, entry in items:
            if not (re.fullmatch(r"assemblies/[^/]+(?:/[^/]+)?\.(?:dll|blob)", name, re.I)
                    or re.fullmatch(r"lib/[^/]+/(?:libassembl(?:y-store|ies[^/]*)|lib_[^/]+\.dll)\.so", name)):
                continue
            if entry.file_size > 128*MIB:
                result.gap("Large .NET payload skipped.")
                continue
            try:
                match = False
                for container in payloads(archive.read(entry)):
                    for i, block in enumerate(blocks(container)):
                        match = True
                        digest = sha(block)
                        if digest in used:
                            continue
                        used.add(digest)
                        budget -= len(block)
                        if budget < 0 or len(records) >= 512:
                            result.gap("Managed input budget reached.")
                            return records
                        key = "a%04d" % len(records)
                        (folder / (key+".block")).write_bytes(block)
                        records[key] = "part %d · %s · entry %d" % (part, text(entry.filename, 380), i)
                if not match:
                    result.gap("Unrecognized .NET payload.")
            except (ValueError, struct.error):
                result.gap("Malformed or unsupported .NET assembly store.")
    return records


def ordered_widgets(source):
    # XamlC frequently instantiates leaves before their parent. Produce a
    # stable, parent-first tree without accepting dangling or cyclic parents.
    children, roots, position, result = {}, [], {}, []
    for i, record in enumerate(source):
        parent = record.get("parent")
        if type(parent) is int and 0 <= parent < len(source) and parent != i:
            children.setdefault(parent, []).append(i)
        else:
            roots.append(i)
    for start in roots + list(range(len(source))):
        queue = [(start, None)]
        while queue:
            i, parent = queue.pop()
            if i in position:
                continue
            row = dict(source[i])
            row.pop("parent", None)
            if parent is not None:
                row["parent"] = position[parent]
            position[i] = len(result)
            result.append(row)
            queue.extend((child, i) for child in reversed(children.get(i, [])))
    return result


def connect_views(out, module, navigation, continuations=()):
    """Keep ambiguous cross-namespace matches unresolved."""
    pages, models, children = {}, {}, {}
    items = [row for row in out.data["items"] if row["proof"]["module"] == module]
    for row in items:
        if row["kind"] not in ("screen", "model"):
            continue
        simple = row["name"].rsplit(".", 1)[-1]
        index = pages if row["kind"] == "screen" else models
        index[simple] = row["id"] if simple not in index else None
    for edge in out.data["edges"]:
        if edge["proof"]["module"] != module or edge["relation"] != "contains":
            continue
        target = out.by_id.get(edge["to"], {})
        if target.get("kind") in ("property", "method"):
            name = target["name"]
            bucket = children.setdefault(edge["from"], {})
            bucket[name] = target["id"] if name not in bucket else None
    kickoff = {}
    for row in continuations:
        owner = module+":%08x" % row["owner"]
        method = module+":%08x" % row["method"]
        state = module+":%08x" % row["state"]
        start = children.get(owner, {}).get(row["handler"])
        if (not start or out.by_id[start]["kind"]!="method"
                or children.get(state, {}).get("MoveNext")!=method):
            continue
        location = "0x%08x · IAsyncStateMachine.MoveNext · 0x%08x" % (row["state"],row["method"])
        out.link(start,method,"triggers",proof(module,location,"inferred"),"Async continuation")
        kickoff[method] = (owner,start)
    hosts, actions = {}, {}
    for name, screen in pages.items():
        if not screen:
            continue
        hosts[screen] = screen
        controls = out.by_id[screen].get("view", {}).get("widgets", [])
        for i, w in enumerate(controls):
            event = w.get("event", "").split(" · ")
            handler = children.get(screen, {}).get(event[-1]) if len(event)==2 else None
            if not handler or out.by_id[handler]["kind"]!="method":
                continue
            site = proof(module, name+" · "+w["site"], "inferred")
            out.link(screen, handler, "triggers", site, event[0], control=i)
            if w["type"]=="button":
                actions.setdefault((screen,handler),[]).append((i,w.get("text")))
        stem = re.sub(r"(Page|View|Screen)$", "", name)
        candidates = {models.get(stem+"ViewModel"), models.get(name+"ViewModel")} - {None}
        if len(candidates) != 1:
            continue
        model = candidates.pop()
        hosts[model] = screen if model not in hosts else None
        p = proof(module, "Unique view and model names · "+name, "inferred")
        out.link(screen, model, "binds_to", p)
        for i,w in enumerate(controls):
            # XAML can bind both visibility and a command on the same control.
            event=w.get("event","").split(" · ")[-1]
            names=[w.get("binding", "").split(" · ")[-1]]
            for path in w.get("bindings",[]):
                name_to_bind=path.split(" · ")[-1]
                if name_to_bind not in names:
                    names.append(name_to_bind)
            if event.endswith("Command") and event not in names:
                names.append(event)
            for binding in names:
                if not binding or " " in binding:
                    continue
                prop=children.get(model,{}).get(binding)
                if not prop or out.by_id[prop]["kind"]!="property":
                    continue
                site=proof(module, name+" · "+w["site"], "inferred")
                out.link(screen,prop,"binds_to",site,binding,control=i)
                if not binding.endswith("Command"):
                    continue
                action=binding.removesuffix("Command")
                candidates=[children[model][n] for n in (action,action+"Async") if n in children[model]]
                if len(candidates)!=1 or not candidates[0] or out.by_id[candidates[0]]["kind"]!="method":
                    continue
                method=candidates[0]
                out.link(prop,method,"triggers",site,binding)
                if w["type"]=="button":
                    actions.setdefault((screen,method),[]).append((i,w.get("text")))
    seen = set()
    for row in navigation:
        owner = module+":%08x" % row["owner"]
        src = hosts.get(owner)
        dst = pages.get(row["page"])
        if not src or not dst or src == dst:
            continue
        method = module+":%08x" % row["method"]
        start = kickoff.get(method)
        sender = start[1] if start and start[0]==owner else method
        handlers = actions.get((src,sender),[])
        control, caption = handlers[0] if len(handlers)==1 else (None,None)
        if (src,dst,control) in seen:
            continue
        seen.add((src,dst,control))
        why = "0x%08x · IL_%04x · %s" % (row["method"],row["at"],row["via"])
        out.link(src, dst, "navigates_to", proof(module, why, "inferred"), caption, control=control)
        out.link(method, dst, "derived_from", proof(module, why, "inferred"), row["via"])


def consume(out, records, lines):
    by_name, dependencies, references, classes, modules = {}, [], [], {}, {}
    properties = 0
    for line in lines:
        r = json.loads(line)
        kind = r["kind"]
        if kind == "gap":
            out.gap(r["reason"])
            continue
        if kind == "module":
            name = r["name"]
            m = out.module(name+".dll", records[r["site"]], r["hash"], bytes=r["bytes"], category=".NET "+r["version"],
                           signature=r["mvid"], metrics=dict(types=r["types"], methods=r["methods"]))
            modules[m] = {}
            by_name[name] = m
            out.signal(".NET Android", "PE and CLI metadata", m, "implementation")
            if "entry" in records[r["site"]] and ".so" in records[r["site"]]:
                out.signal(".NET Android", "Managed payload in ELF", m, "structure")
            for lib, tech in (("Microsoft.Maui.Controls", ".NET MAUI"), ("Xamarin.Forms.Core", "Xamarin.Forms")):
                if name == lib:
                    out.signal(tech, lib+".dll", m, "structure")
                if lib in r["references"] or lib in r["missing"]:
                    out.signal(tech, "Assembly reference to "+lib, m, "structure")
            dependencies.extend((m, n) for n in r["references"])
            for i, missing in enumerate(r["missing"][:32]):
                p = proof(m, "AssemblyRef")
                key = out.item(m+":d"+str(i), "dependency", missing, p, category="Unresolved assembly")
                out.link(m, key, "depends_on", p)
            if r["missing"] and r["selected"]:
                out.gap("Some managed assembly references are absent.")
            continue
        if kind == "summary":
            connect_views(out, m, r.get("navigation", []),r.get("continuations", []))
            out.by_id[m]["metrics"].update({key:r[key] for key in ["readable", "noRva", "init", "views"]})
            for i, name in enumerate(r["resources"]):
                out.item(m+":r"+str(i), "resource", name, proof(m,"ManifestResource"),category="Embedded resource")
            continue
        token = r["token"]
        key = m+":%08x" % token
        p = proof(m, "0x%08x" % token)
        if kind == "method":
            ref = m+":%08x" % r["owner"]
            role = "IL" if r["size"] else "No IL body"
            if r["native"]:
                role = "P/Invoke"
                n = r["native"]
                dep = out.item(m+":pin"+sha(n.encode())[:12], "external", n, p, category="Native import")
                out.link(key, dep, "depends_on", p)
            if r["operation"]:
                role="CIL · finite Double path"
                p=proof(m,p["site"]+" · numeric branch only","inferred")
            out.item(key,"method",r["name"],p,signature=r["signature"],category=role,bytes=r["size"],operation=r["operation"])
            out.link(ref,key,"contains",p)
            for call in r["calls"]:
                target = m+":%08x" % call["target"]
                site = proof(m, p["site"]+" · IL_%04x" % call["at"])
                out.link(key,target,"creates" if call["op"]=="newobj" else "calls",site,call["op"])
            continue
        name, role = r["name"], r["role"]
        modules[m][token] = name
        classes.setdefault(name, []).append(key)
        category = "Interface" if r["isInterface"] else "ViewModel" if name.endswith("ViewModel") else "Converter" if name.endswith("Converter") else ".NET type"
        cs = source("csharp", r["cs"], "decompiled", r["partial"])
        screen = r["screen"]
        visual = None
        if role in ("screen", "component"):
            controls = []
            if screen:
                for w in ordered_widgets(screen["widgets"]):
                    choice = {k:w[k] for k in ("parent","text","event","binding","resource","color","size","direction") if k in w}
                    if "refToken" in w:
                        target = m+":%08x" % w["refToken"]
                        choice["reference"] = target
                        out.link(key, target, "creates", proof(m,p["site"]+" · "+w["site"]))
                    control=widget(w["name"],w["site"],**choice)
                    bindings=[value for path in w.get("bindings",[]) if (value:=caption(path))]
                    if bindings:
                        control["bindings"]=bindings[:32]
                    controls.append(control)
            visual = view(controls,screen["bindings"] if screen else 0)
            if r["basis"].startswith("Microsoft.Maui."):
                out.signal(".NET MAUI", "UI type hierarchy", m, "implementation")
            if r["basis"].startswith("Xamarin.Forms."):
                out.signal("Xamarin.Forms","UI type hierarchy",m,"implementation")
        out.item(key, role, name, p, view=visual, base=r["basis"], category=category,source=cs,
                 signature=text(", ".join(r["attrs"]),480),metrics=dict(properties=len(r["props"]),events=len(r["events"])))
        out.link(m,key,"contains",p)
        if properties < 5500:
            for tag, labels in (("property", r["props"]),("event",r["events"])):
                for i, label in enumerate(labels):
                    child = out.item(key+":"+tag[0]+str(i),tag,label,p,category=tag)
                    out.link(key,child,"contains",p)
                    properties += 1
        for n in r["refs"]:
            references.append((key,n,"depends_on",p))
        for n in r["interfaces"]:
            references.append((key,n,"implements",p))
    for key,n,relation,p in references:
        if len(classes.get(n, [])) == 1:
            out.link(key,classes[n][0],relation,p)
    for m,n in dependencies:
        if n in by_name:
            out.link(m,by_name[n],"depends_on",proof(m,"AssemblyRef"))
    # Include the declaring type in the search index for ambiguous method names.
    for edge in out.data["edges"]:
        if edge["relation"] != "contains":
            continue
        method = out.by_id.get(edge["to"], {})
        if method.get("kind") == "method" and edge["from"] in out.by_id:
            owner = out.by_id[edge["from"]]["name"]
            method["name"] = text(owner+"."+method["name"],490)


def read(out, archives, folder, debug):
    records = extract(out, archives, folder)
    if not records:
        return
    lines = invoke([*COMMAND, str(folder), "source" if out.keep else "index"], timeout=206, limit=64*MIB)
    consume(out,records,lines.splitlines())
