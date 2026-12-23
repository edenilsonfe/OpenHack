"""Package a validated data model with an immutable, precompiled Android runtime."""
import base64
import hashlib
import json
import math
import os
from pathlib import Path
import re
import secrets
import struct
import subprocess
import sys
import tempfile
import zipfile

ROOT = Path("/opt/app")
TOOLS = Path("/opt/builder")
LIMIT = 5 * 1024 * 1024
ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9.:_-]{0,119}")


def check(ok):
    if not ok:
        raise ValueError()


def string(value, limit=240):
    check(type(value) is str and 0<len(value)<=limit and not re.search(r"[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]",value))


def number(value, lower=-1e9, upper=1e9):
    check(type(value) in (float,int) and math.isfinite(value) and lower<=value<=upper)


def validate(model):
    check(set(model)-{"sampleRule"}=={"schema","screens","rules","images","simulation","persistence"})
    check(type(model["schema"]) is int and model["schema"]==1)
    check(all(type(model[k]) is bool for k in ("simulation","persistence")))
    check(not model["persistence"] or model["simulation"])
    images=model["images"]
    check(isinstance(images,dict) and len(images)<=20)
    for name,png in images.items():
        check(re.fullmatch(r"img[0-9a-f]{20}",name) and len(png)<=131072)
        data=base64.b64decode(png,validate=True)
        check(data.startswith(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"))
        check(all(0<x<=144 for x in struct.unpack_from(">II",data,16)))
    screens=model["screens"]
    check(isinstance(screens,list) and 1<=len(screens)<=96)
    ids={s["id"] for s in screens}
    check(len(ids)==len(screens) and all(ID.fullmatch(v) for v in ids))
    total=0
    actions=0
    for screen in screens:
        check(set(screen)-{"panel","actions"}=={"id","title","controls","layout","routes"})
        if "panel" in screen:
            check(model["simulation"] and screen["panel"] in ("readings","latest","chart","history"))
        check(screen["layout"] in ("partial","hierarchy","unknown"))
        string(screen["title"])
        check(isinstance(screen["routes"],list) and len(screen["routes"])<=200)
        for link in screen["routes"]:
            check(set(link)=={"to","label","origin"} and link["to"] in ids)
            check(link["origin"] in ("observed","inferred","edited"))
            string(link["label"])
        check(isinstance(screen["controls"],list) and len(screen["controls"])<=240)
        total+=len(screen["controls"])
        check(total<=3600)
        for i,w in enumerate(screen["controls"]):
            check(set(w)<={"type","name","site","origin","parent","text","binding","event","color","size","direction","sample","image","depth","rule","navigate","display","folded","columns"})
            if "columns" in w:
                check(w["type"]=="container" and w["columns"]==2)
            if "folded" in w:
                check(w["folded"] is True and "parent" in w and w["type"] in ("text","image","container"))
            if "navigate" in w:
                check(w["type"]=="button" and any(link["to"]==w["navigate"]
                    and link["label"]==w.get("display") for link in screen["routes"]))
            if "rule" in w:
                check(w["type"]=="text" and "binding" in w and ID.fullmatch(w["rule"]))
            for field in ("name","site"):
                string(w[field])
            check(w["type"] in ("container","text","button","input","image","list","chart","dialog","toggle","progress","custom"))
            check(w["origin"] in ("observed","inferred","decompiled","unsupported","unavailable"))
            check(type(w["depth"]) is int and 0<=w["depth"]<=8)
            if "parent" in w:
                check(type(w["parent"]) is int and 0<=w["parent"]<i)
            for field in ("text","binding","event","display"):
                if field in w:
                    string(w[field])
            if "color" in w:
                check(re.fullmatch(r"#[a-fA-F0-9]{6}",w["color"]))
            if "size" in w:
                number(w["size"],6,80)
            if "direction" in w:
                check(w["direction"] in ("column","row"))
            if "sample" in w:
                number(w["sample"])
            if "image" in w:
                check(w["image"] in images)
        check(isinstance(screen.get("actions",[]),list))
        used=set()
        for a in screen.get("actions",[]):
            actions+=1
            check(actions<=64 and set(a)-{"output"}=={"button","input","operation"})
            for key,expected in (("input","input"),("button","button"),("output","text")):
                if key not in a:
                    continue
                i=a[key]
                check(type(i) is int and 0<=i<len(screen["controls"]))
                w=screen["controls"][i]
                check(not w.get("folded") and w["type"]==expected and "navigate" not in w)
            check(a["button"] not in used)
            used.add(a["button"])
            check(any(r["id"]==a["operation"] for r in model["rules"]))
    check(isinstance(model["rules"],list) and len(model["rules"])<=64)
    check(len({r["id"] for r in model["rules"]})==len(model["rules"]))
    if "sampleRule" in model:
        check(model["simulation"] and any(rule["id"]==model["sampleRule"] for rule in model["rules"]))
    formats={r["id"] for r in model["rules"] if r["operation"]["kind"]=="format"}
    check(all(w["rule"] in formats for s in screens for w in s["controls"] if "rule" in w))
    for rule in model["rules"]:
        check(set(rule)=={"title","id","operation"} and ID.fullmatch(rule["id"]))
        string(rule["title"])
        op=rule["operation"]
        if op["kind"]=="i32":
            check(set(op)=={"kind","tokens"} and isinstance(op["tokens"],list))
            check(1<=len(op["tokens"])<=31 and "p0" in op["tokens"])
            depth=0
            for t in op["tokens"]:
                if t=="p0" or (type(t) is int and -2147483648<=t<=2147483647):
                    depth+=1
                else:
                    check(t in ("add","sub","mul") and depth>=2)
                    depth-=1
            check(depth==1)
        elif op["kind"]=="absolute":
            check(set(op)=={"kind"})
        elif op["kind"]=="format":
            check(set(op)=={"kind","digits","suffix"} and type(op["digits"]) is int and 0<=op["digits"]<=6)
            string(op["suffix"],24)
        else:
            check(op["kind"] in ("affine","range","clamp"))
            fields=["scale","offset"] if op["kind"]=="affine" else ["min","max"]
            check(set(op)=={"kind",*fields})
            for field in fields:
                number(op[field])
            if op["kind"] in ("range","clamp"):
                check(op["min"]<=op["max"])


def run(*cmd,env=None):
    subprocess.run(cmd, check=True, env=env, timeout=40, stdin=subprocess.DEVNULL,
                   stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)


def package(payload):
    check(set(payload)=={"runtime","hash","model","applicationId"})
    app_id=payload["applicationId"]
    check(re.fullmatch(r"local\.openhack\.recovered\.p[0-9a-f]{20}",app_id))
    target=payload["runtime"]
    check(target in ("java","compose"))
    check(payload["hash"]==(ROOT/(target+".sha256")).read_text().strip())
    validate(payload["model"])
    body=json.dumps(payload["model"],ensure_ascii=False,separators=(",",":")).encode()
    check(len(body)<=LIMIT)
    original=ROOT/(target+".apk")
    template=original.read_bytes()
    check(hashlib.sha256(template).hexdigest()==(ROOT/(target+".digest")).read_text().strip())
    # Link only the bundled manifest with a validated local application id.
    # All classes, providers and resources come from the trusted Gradle build.
    manifest=(ROOT/(target+".xml")).read_text(encoding="utf-8")
    manifest=manifest.replace("local.openhack.recovered."+target,app_id)
    check('package="'+app_id+'"' in manifest)
    Path("AndroidManifest.xml").write_text(manifest,encoding="utf-8")
    run(str(TOOLS/"aapt2"),"link","-I",str(TOOLS/"android.jar"),"--manifest","AndroidManifest.xml","-o","identity.apk")
    with zipfile.ZipFile("identity.apk") as identity:
        binary=identity.read("AndroidManifest.xml")
    with zipfile.ZipFile(original) as src,zipfile.ZipFile("app.apk","w") as out:
        check("assets/application.json" not in src.namelist() and "classes.dex" in src.namelist())
        for item in src.infolist():
            contents=binary if item.filename=="AndroidManifest.xml" else src.read(item)
            out.writestr(item.filename, contents, compress_type=item.compress_type)
        out.writestr("assets/application.json",body,compress_type=zipfile.ZIP_DEFLATED)
    run(str(TOOLS/"zipalign"),"-P","16","-f","4","app.apk","aligned.apk")
    env=dict(os.environ, OH_BUILD_PASSWORD=secrets.token_hex(24))
    run("keytool","-genkeypair","-noprompt","-keystore","local.p12","-alias","local","-storepass:env","OH_BUILD_PASSWORD",
        "-keyalg","RSA","-keysize","2048","-validity","365","-dname","CN=OpenHack Reconstructed Test",env=env)
    signer=("java","-jar",str(TOOLS/"apksigner.jar"))
    run(*signer,"sign","--ks","local.p12","--ks-pass","env:OH_BUILD_PASSWORD","--out","signed.apk","aligned.apk",env=env)
    run(*signer,"verify","signed.apk")
    with zipfile.ZipFile("signed.apk") as signed:
        check(signed.read("assets/application.json")==body)
    return Path("signed.apk").read_bytes()


if __name__=="__main__":
    try:
        raw=sys.stdin.buffer.read(LIMIT+1)
        check(len(raw)<=LIMIT)
        with tempfile.TemporaryDirectory() as work:
            os.chdir(work)
            data=package(json.loads(raw))
            os.chdir("/tmp")
        sys.stdout.buffer.write(data)
    except Exception:
        sys.exit(1)
