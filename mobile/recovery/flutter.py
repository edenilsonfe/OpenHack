"""Flutter evidence. AOT names are hints. Only matching ELF/DWARF pairs yield method sites."""
import io
import re
from . import dart
from .common import MIB, caption, proof, sha, text, view, widget

NAMES = re.compile(rb"(?<![A-Za-z0-9_$])([A-Z][A-Za-z0-9_]{2,75}(?:Screen|Page|Panel|Widget|Graph|Chart|View|Dialog))(?![A-Za-z0-9_$])")
BUILD = re.compile(r"^([A-Z][a-zA-Z0-9_]{1,110})\.build$")


def elf(data):
    from elftools.elf.elffile import ELFFile
    e = ELFFile(io.BytesIO(data))
    if not 0 < e.num_sections() < 4000:
        raise ValueError()
    identity = None
    for s in e.iter_sections():
        if s["sh_type"]=="SHT_NOTE" and 0 < s["sh_size"] < 10240:
            for n in s.iter_notes():
                if n["n_type"] == "NT_GNU_BUILD_ID" and n["n_name"]=="GNU":
                    identity = n["n_desc"]
    return e, identity, (e.header.e_machine, e.elfclass, e.little_endian)


def methods(data):
    binary, bid, arch = elf(data)
    if not bid or not binary.get_section_by_name(".debug_info"):
        raise ValueError()
    sites=[]
    dwarf = binary.get_dwarf_info(follow_links=False)
    for i,unit in enumerate(dwarf.iter_CUs()):
        if i >= 3000:
            break
        for j,die in enumerate(unit.iter_DIEs()):
            if j>350000 or len(sites)>=5000:
                break
            if die.tag != "DW_TAG_subprogram" or "DW_AT_name" not in die.attributes:
                continue
            name=die.attributes["DW_AT_name"].value.decode("utf8","replace")
            match=BUILD.fullmatch(name)
            if not match:
                continue
            line=die.attributes.get("DW_AT_decl_line")
            sites.append((match[1],die.offset,line.value if line else None))
    return bid,arch,sites


def add_view(out, m, name, key, location, confirmed):
    is_screen=name.endswith(("Page","Screen"))
    w=widget(name,location)
    # A build() method identifies a candidate, not its children. The assembly
    # contains no verified layout for an optimized or omitted widget tree.
    item = out.item(key,"screen" if is_screen else "component",name,proof(m,location,"inferred"),
                    category="Dart widget candidate" if confirmed else "AOT string candidate",
                    view=view([] if is_screen else [w]))
    out.link(m,item,"contains",proof(m,location,"inferred"))


def read(out, archives, folder, debug):
    match=False
    aux=None
    if debug:
        try:
            aux=methods(debug)
        except Exception:
            out.gap("Could not read the supplied DWARF symbols.")
    for part,_,archive,items in archives:
        for name,entry in items:
            site="part %d · %s"%(part,entry.filename)
            if name in ("assets/flutter_assets/AssetManifest.bin","assets/flutter_assets/FontManifest.json",
                        "assets/flutter_assets/AssetManifest.json","assets/flutter_assets/kernel_blob.bin"):
                if entry.file_size>50*MIB:
                    out.gap("Large Flutter payload skipped.")
                    continue
                data=archive.read(entry)
                m=out.module(name,site,sha(data),bytes=entry.file_size,category="Dart Kernel" if name.endswith("kernel_blob.bin") else "Flutter asset index")
                out.signal("Flutter","Packaged Flutter assets",m,"structure")
                if name.endswith("kernel_blob.bin"):
                    dart.kernel(out,m,data)
                continue
            if not re.fullmatch(r"lib/[^/]+/libapp\.so", name):
                continue
            if entry.file_size>96*MIB:
                out.gap("Large AOT payload skipped.")
                continue
            data=archive.read(entry)
            try:
                binary,bid,arch=elf(data)
                symbols=binary.get_section_by_name(".dynsym")
                if not symbols or not any("Dart" in s.name and "Snapshot" in s.name for s in symbols.iter_symbols()):
                    continue
            except Exception:
                continue
            abi=name.split("/")[1]
            m=out.module(name,site,sha(data),bytes=len(data),abi=abi,category="Dart AOT",signature=text(bid,128))
            out.signal("Flutter","Dart AOT snapshot exports",m,"implementation")
            out.gap("Dart AOT. Widget nesting, state and original Dart source are unresolved.")
            if aux and bid and bid==aux[0] and arch==aux[1]:
                match=True
                debug_id=out.module("Debug symbols","DWARF · "+bid,sha(debug),bytes=len(debug),abi=abi,category="Matched symbols")
                out.link(debug_id,m,"derived_from",proof(m,"ELF Build ID and CPU match"))
                out.signal("Flutter","Matching DWARF and ABI",m,"implementation")
                for i,(label,offset,line) in enumerate(aux[2]):
                    loc="DIE 0x%x"%offset + (" · line %d"%line if line else "")
                    key=m+":c"+str(i)
                    add_view(out,m,label,key,loc,True)
                    f=out.item(key+":b","method",label+".build",proof(debug_id,loc),category="Dart build method")
                    out.link(key,f,"contains",proof(debug_id,loc))
            else:
                signals={}
                for hit in NAMES.finditer(data):
                    signals[hit[1].decode()]=hit.start(1)
                    if len(signals)>=400:
                        out.gap("Dart name candidate limit reached.")
                        break
                for i,(label,offset) in enumerate(signals.items()):
                    add_view(out,m,label,m+":c"+str(i),"ELF string 0x%x"%offset,False)
    if debug and not match:
        out.gap("Symbols rejected. No matching ELF Build ID and CPU were found.")
