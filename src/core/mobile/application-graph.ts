import { createHash } from "node:crypto";
import { kinds, type Fragment, type FrameworkDetection, type PartIndex, type Artifact, type Edge, type Signal, type Related, type BehaviorPath } from "../../shared/mobile/application-ir";

export function sha(data: string | Buffer) { return createHash("sha256").update(data).digest("hex"); }
export const formatVersion = 1;

export function assertGraph(part: Fragment) {
  const ids = new Map<string, Artifact>();
  for (const row of part.items) {
    if (!row.id.startsWith(part.adapter + ":") || ids.has(row.id)) throw new Error("Ambiguous artifact ID.");
    ids.set(row.id, row);
  }
  for (const item of [...part.items, ...part.signals, ...part.edges]) {
    if (ids.get(item.proof.module)?.kind !== "module") throw new Error("Missing evidence module.");
  }
  for (const item of part.items) {
    if (item.kind === "module" && (item.proof.module !== item.id || !item.sha256)) throw new Error("Missing module digest.");
    for (const w of item.view?.widgets ?? []) {
      if (w.reference && !ids.get(w.reference)?.view) throw new Error("Invalid widget reference.");
    }
  }
  for (const e of part.edges) {
    if (!ids.has(e.from) || !ids.has(e.to)) throw new Error("Orphan graph edge.");
    if (e.control !== undefined) {
      const source = ids.get(e.from)?.view?.widgets[e.control];
      if (!source || (e.relation === "navigates_to" && source.type !== "button")) {
        throw new Error("Invalid control evidence.");
      }
    }
    if (e.relation === "navigates_to" && (ids.get(e.from)?.kind !== "screen" || ids.get(e.to)?.kind !== "screen")) {
      throw new Error("Invalid screen relationship.");
    }
  }
}

export function indexPart(part: Fragment, hash: string, bytes: number, stored: number, fingerprint: string, source: boolean): PartIndex {
  const counts = Object.fromEntries(kinds.map(kind => [kind, 0])) as PartIndex["counts"];
  let widgets = 0, operations = 0, sources = 0;
  for (const row of part.items) {
    counts[row.kind]++;
    widgets += row.view?.widgets.length ?? 0;
    if (row.operation) operations++;
    if (row.source) sources++;
  }
  return { adapter: part.adapter, revision: part.revision, hash, bytes, stored, fingerprint, source,
    counts, links: part.edges.length, widgets, operations, sources,
    navigation: part.edges.filter(e => e.relation === "navigates_to").length, signals: part.signals, gaps: part.gaps };
}

export function technologies(parts: PartIndex[]): FrameworkDetection[] {
  const groups = new Map<string, { signals: Map<string, Signal>; features: Set<FrameworkDetection["capabilities"][number]> }>();
  for (const p of parts) {
    for (const s of p.signals) {
      let g = groups.get(s.technology);
      if (!g) { g = { signals: new Map(), features: new Set() }; groups.set(s.technology, g); }
      if (!g.signals.has(s.indicator)) g.signals.set(s.indicator, s);
      if (s.strength === "hint") continue;
      if (p.sources) g.features.add("code");
      if (p.widgets) g.features.add("ui");
      if (p.counts.resource) g.features.add("resources");
      if (p.navigation) g.features.add("navigation");
      if (p.operations) g.features.add("behavior");
    }
  }
  return [...groups].map(([name, group]): FrameworkDetection => {
    const evidence = [...group.signals.values()];
    const direct = evidence.some(s => s.strength === "implementation");
    const structural = evidence.some(s => s.strength === "structure");
    const confidence = direct && evidence.length > 1 ? "high" : direct || (structural && evidence.length > 1) ? "medium" : "low";
    return { name, confidence, signals: evidence.slice(0, 12), capabilities: [...group.features] };
  });
}

export class ApplicationGraph {
  readonly items = new Map<string, Artifact>();
  readonly edges: Edge[] = [];
  private readonly adjacent = new Map<string, Edge[]>();
  constructor(readonly parts: Fragment[]) {
    for (const p of parts) {
      for (const row of p.items) this.items.set(row.id, row);
      for (const e of p.edges) {
        this.edges.push(e);
        for (const id of new Set([e.from, e.to])) {
          const bucket = this.adjacent.get(id);
          if (bucket) bucket.push(e);
          else this.adjacent.set(id, [e]);
        }
      }
    }
  }
  links(id: string) { return this.adjacent.get(id) ?? []; }
  // Show actual graph walks. Do not execute callbacks, infer a missing
  // connection from similar labels or follow a destination into a new screen.
  paths(id:string):BehaviorPath[] {
    const priority=["triggers","binds_to","navigates_to","derived_from","writes","reads","calls","depends_on"];
    const branches=(node:string)=>this.links(node).slice(0,1000)
      .filter(e=>e.from===node && priority.includes(e.relation))
      .sort((a,b)=>Number(b.control!==undefined)-Number(a.control!==undefined)||
        priority.indexOf(a.relation)-priority.indexOf(b.relation));
    const paths:BehaviorPath[]=[];
    const pending=branches(id).slice(0,24).map(e=>[e]);
    const cache=new Map<string,Edge[]>();
    for(let i=0;i<pending.length && i<96 && paths.length<24;i++) {
      const walk=pending[i]!;
      const last=walk.at(-1)!;
      const row=this.items.get(last.to)!;
      const end=row.view || row.operation || row.kind==="dependency" || row.kind==="external" ||
        (row.kind==="model" && last.relation==="binds_to") || last.relation==="navigates_to";
      if(!end && !cache.has(row.id)) cache.set(row.id,branches(row.id));
      const onward=(end?[]:cache.get(row.id)!).filter(next=>!walk.some(prior=>prior.from===next.to || prior.to===next.to));
      if(onward.length && walk.length<6 && pending.length<96) {
        for (const next of onward.slice(0,Math.min(4,96-pending.length))) pending.push([...walk,next]);
      } else {
        paths.push({steps:walk.map(step=>{
          const {id,name,kind}=this.items.get(step.to)!;
          return {...step,other:{id,name,kind}};
        }),bounded:onward.length>0});
      }
    }
    return paths.sort((a,b)=>b.steps.length-a.steps.length);
  }
  related(id: string, offset = 0, limit = 80): Related[] {
    return this.links(id).slice(offset, offset + limit).map(e => {
      const row = this.items.get(e.from === id ? e.to : e.from)!;
      return { ...e, other: { id: row.id, kind: row.kind, name: row.name } };
    });
  }
}
