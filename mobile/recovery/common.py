"""The isolated reader contract. Only closed data shapes cross the worker boundary."""
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tempfile
import zipfile

from worker import checked, unpack, MIB

LIMIT = 36 * MIB
SECRET = re.compile(r'(?i)password|access[_-]?token|api[_-]?key|authorization|credential|private[_-]?key|bearer\s|secret|://[^/\s]+@|[\w.+-]+@[\w.-]+\.\w+|[A-Za-z0-9_\-+/=]{32,}')
BREAKS = re.compile(r"[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069\ud800-\udfff]")


def text(value, limit=240):
    return BREAKS.sub(" ", str(value or "")).strip()[:limit]


def caption(value, limit=160):
    s = text(value, limit)
    return "" if SECRET.search(s) or "://" in s else s


def sha(data):
    return hashlib.sha256(data).hexdigest()


def classify(name):
    name = name.rsplit(".", 1)[-1].lower()
    for kind, keywords in (
        ("button", ("button", "submit", "action", "fab")),
        ("chart", ("chart", "graph", "grafico", "plot")),
        ("toggle", ("checkbox", "toggle", "switch", "radio")),
        ("input", ("edittext", "textfield", "textbox", "entry", "editor", "input", "searchbar", "textarea")),
        ("progress", ("indicator", "progress", "slider")),
        ("text", ("text", "title", "label", "heading", "paragraph")),
        ("image", ("image", "icon", "picture", "avatar")),
        ("list", ("collection", "list", "recycler", "lazycolumn", "table")),
        ("dialog", ("dialog", "modal", "alert")),
        ("container", ("layout", "container", "grid", "card", "scroll", "border", "column", "row", "frame", "stack", "box", "panel")),
    ):
        if any(s in name for s in keywords):
            return kind
    return "custom"


def widget(name, site, origin="inferred", **fields):
    label = text(name, 150) or "Unknown"
    w = dict(name=label, site=text(site, 160), origin=origin, type=classify(label))
    for k in ("text", "event", "binding", "resource", "reference"):
        if k == "reference" and k in fields and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,119}", fields[k]):
            w[k] = fields[k]
        elif k in fields and (v := caption(fields[k])):
            w[k] = v
    for k in ("parent", "size", "color", "direction"):
        if k in fields:
            w[k] = fields[k]
    return w


def view(widgets, binding_count=0, layout="partial", **fields):
    return dict(widgets=widgets[:512], bindingCount=binding_count, layout=layout if widgets else "unknown", **fields)


def proof(module, site, origin="observed"):
    return dict(module=module, site=text(site, 510) or "unknown", origin=origin)


def source(language, value, origin="observed", partial=True):
    # Decompilers can emit literals and comments. Keep previews local and
    # conservative, including for embedded scripts. Never build from them.
    if not value:
        return None
    lines = []
    for line in value[:95000].splitlines():
        if SECRET.search(line) or re.search(r"\b(?:https?|wss?)://", line):
            lines.append("…")
        else:
            lines.append(BREAKS.sub(" ", line))
    cleaned = "\n".join(lines).strip()
    if not cleaned:
        return None
    return dict(language=language, text=cleaned, origin=origin, partial=partial or cleaned != value.strip())


class Result:
    def __init__(self, build_id, reader, keep):
        revision = {"flutter": 2, "managed": 2, "resources": 2, "dex": 2}.get(reader, 1)
        self.data = dict(version=1, revision=revision, buildId=build_id, adapter=reader, items=[], signals=[], edges=[], gaps=[])
        self.prefix = reader + ":"
        self.ids = set()
        self.by_id = {}
        self.keep = keep
        self.media = 0

    def gap(self, msg):
        gaps = self.data["gaps"]
        if msg not in gaps and len(gaps) < 80:
            gaps.append(msg)

    def signal(self, name, indicator, module, strength="hint"):
        values = self.data["signals"]
        if len(values) < 512 and not any(s["technology"] == name and s["indicator"] == indicator for s in values):
            values.append(dict(technology=name, indicator=text(indicator, 155), proof=proof(module, indicator), strength=strength))

    def item(self, id_, kind, name, evidence, **fields):
        if id_ in self.ids:
            return id_
        if len(self.ids) >= 54000:
            self.gap("Artifact index limit reached.")
            return ""
        if not self.keep:
            fields.pop("source", None)
            fields.pop("png", None)
        if fields.get("source"):
            cost = len(fields["source"]["text"].encode())
            if self.media + cost > 10 * MIB:
                fields.pop("source")
                self.gap("Source preview limit reached.")
            else:
                self.media += cost
        data = dict(id=id_, kind=kind, name=text(name, 500) or "Unnamed", proof=evidence)
        data.update({k: v for k, v in fields.items() if v is not None and v != ""})
        self.data["items"].append(data)
        self.ids.add(id_)
        self.by_id[id_] = data
        return id_

    def module(self, name, site, hash_, **fields):
        key = self.prefix + "m" + sha((site + hash_).encode())[:18]
        return self.item(key, "module", name, proof(key, site), sha256=hash_, **fields)

    def link(self, a, b, relation, evidence, label=None, control=None):
        if not a or not b:
            return
        edges = self.data["edges"]
        if len(edges) >= 79500:
            self.gap("Relationship index limit reached.")
            return
        row = {"from": a, "to": b, "relation": relation, "proof": evidence}
        if label:
            row["label"] = text(label, 150)
        if control is not None:
            row["control"] = control
        edges.append(row)

    def serialize(self):
        edges = self.data["edges"]
        filtered = [e for e in edges if e["from"] in self.ids and e["to"] in self.ids]
        if len(filtered) < len(edges):
            self.gap("Some references fall outside the indexed modules.")
        self.data["edges"] = filtered
        for row in self.data["items"]:
            for w in row.get("view", {}).get("widgets", []):
                if "reference" in w and not self.by_id.get(w["reference"], {}).get("view"):
                    del w["reference"]
        for drop in (None, "source", "edges"):
            if drop == "source":
                self.gap("Source previews omitted at the worker output limit.")
                for row in self.data["items"]:
                    row.pop("source", None)
                    row.pop("png", None)
            if drop == "edges":
                self.gap("Large call graph truncated at the worker output limit.")
                self.data["edges"] = self.data["edges"][:8000]
            raw = json.dumps(self.data, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
            if len(raw) <= LIMIT:
                return raw
        raise ValueError()


def archives(apk, folder):
    budget = [0, 0]
    kind, parts, _ = unpack(apk, folder, budget)
    for i, part in enumerate(parts):
        with zipfile.ZipFile(part) as archive:
            names = set(archive.namelist())
            rows = []
            for e in checked(archive, budget):
                name = e.filename
                if kind == "aab":
                    mod, _, path = name.partition("/")
                    if mod + "/manifest/AndroidManifest.xml" not in names:
                        continue
                    name = path.removeprefix("dex/")
                rows.append((name, e))
            yield i, part, archive, rows


def invoke(argv, timeout=70, limit=16 * MIB):
    with tempfile.TemporaryFile() as output:
        subprocess.run(argv, check=True, stdout=output, stderr=subprocess.DEVNULL,
                       stdin=subprocess.DEVNULL, timeout=timeout)
        if output.tell() > limit:
            raise ValueError()
        output.seek(0)
        return output.read().decode("utf-8", "replace")
