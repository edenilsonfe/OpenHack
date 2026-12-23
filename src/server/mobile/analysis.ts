import { z } from "zod";
import type { AndroidArtifacts } from "../../core/android-artifacts";
import { digest } from "../../shared/android-artifacts";
import { adapterKey, key, kinds, type Artifact } from "../../shared/mobile/application-ir";
import { selection, titleOf } from "../../shared/mobile/reconstruction";
import { MobileUploads, UploadError } from "../mobile-uploads";

const options = z.object({
  readers:z.array(adapterKey).min(1).max(16).optional(),
  upload:z.string().uuid().optional(), symbols:z.string().uuid().optional(),
  source:z.boolean().default(false), force:z.boolean().optional(),
}).strict();
const page = z.object({
  kind:z.enum(kinds).optional(), adapter:adapterKey.optional(), q:z.string().max(160).optional(),
  id:key.optional(), revision:digest.optional(), offset:z.coerce.number().int().min(0).max(600000).default(0),
  limit:z.coerce.number().int().min(1).max(100).default(40), available:z.enum(["source","view","operation"]).optional(),
}).strict();
export type MobileRoute = {
  path:string; url:URL; method:string; mobile:AndroidArtifacts; uploads:MobileUploads;
  read:()=>Promise<unknown>; json:(value:unknown,status?:number)=>Response; signal:AbortSignal; headers:Headers;
  timeout:()=>void;
};
function summary({source, png, view, ...row}: Artifact) {
  return {...row, hasSource:!!source, hasPreview:!!png, controls:view?.widgets.length,
    bindings:view?.bindingCount, layout:view?.layout, entry:view?.entry};
}
// Rank the complete list before paginating. A host Activity can be the
// Android entry point and yet have less evidence than its embedded UI.
function viewRank(row: Artifact) {
  const view=row.view;
  return (view?.widgets.length ? 4 : 0) + (view?.entry ? 2 : 0) + (view?.layout==="hierarchy" ? 1 : 0);
}
function matches(row:Artifact,query:string) {
  const includes=(text?:string)=>text?.toLowerCase().includes(query);
  return [row.name,row.signature,row.category,row.base,row.proof.site].some(includes) ||
    (row.view && (includes(titleOf(row.name)) || row.view.widgets.some(w=>
      [w.name,w.text,w.binding,w.event,w.resource,...(w.bindings??[])].some(includes)))) || includes(row.source?.text);
}
export async function analysisRoute(ctx: MobileRoute): Promise<Response | undefined> {
  const {path, url, method, json, read, mobile, uploads} = ctx;
  const engine=mobile.analysis;
  const jobMatch = path.match(/^\/api\/mobile\/jobs\/([0-9a-f-]{36})(\/cancel)?$/);
  if (jobMatch) {
    if (method !== (jobMatch[2] ? "POST":"GET")) throw new UploadError(405,"Method not allowed.");
    if (jobMatch[2]) z.object({}).strict().parse(await read());
    const job=jobMatch[2] ? engine.cancel(jobMatch[1]!) : engine.get(jobMatch[1]!);
    if (!job) throw new UploadError(404,"Unknown analysis job.");
    return json(job);
  }
  const route=path.match(/^\/api\/mobile\/([0-9a-f]{64})\/(analysis|artifacts|frameworks|navigation|screens|behaviors|source|resources|dependencies)$/);
  if (!route) return;
  const id=route[1]!, action=route[2]!;
  if (action==="analysis" && method==="POST") return json(await uploads.application(mobile,id,options.parse(await read())),202);
  if (action==="source" && method==="POST") {
    const command=z.object({revision:digest,removePreviews:z.literal(true)}).strict().parse(await read());
    return await uploads.exclusive(async()=>{
      await mobile.get(id);
      const current=await engine.store.manifest(id);
      if (!current || current.revision!==command.revision || engine.active(id)) {
        throw new UploadError(409,"The analysis changed. Reload before removing previews.");
      }
      const next=await engine.store.removePreviews(current);
      const saved=selection.safeParse(await engine.store.record(id,"draft"));
      if(saved.success && saved.data.revision===current.revision && current.revision!==next.revision) {
        await engine.store.record(id,"draft",{...saved.data,revision:next.revision,assets:false});
      }
      return json({revision:next.revision});
    });
  }
  if (method!=="GET") throw new UploadError(405,"Method not allowed.");
  await mobile.get(id);
  const ir=await engine.store.manifest(id);
  if (action==="analysis") return json({ir:ir ?? null, job:engine.active(id),readers:engine.registry.select().map(a=>a.id)});
  if (!ir) throw new UploadError(404,"Analyze this build first.");
  if (action==="frameworks") return json({frameworks:ir.frameworks});
  const p=page.parse(Object.fromEntries(url.searchParams));
  if (p.revision && p.revision!==ir.revision) throw new UploadError(409,"The analysis changed. Reload this view.");
  const graph=await engine.store.graph(ir);
  const revision=ir.revision;
  if (p.id) {
    const item=graph.items.get(p.id);
    if (!item) throw new UploadError(404,"Unknown artifact.");
    return json({revision,item,edges:graph.related(item.id,p.offset,p.limit),
      total:graph.links(item.id).length,paths:item.kind==="module"?[]:graph.paths(item.id)});
  }
  if (action==="navigation") {
    const links=graph.edges.filter(e=>e.relation==="navigates_to");
    const edges=links.slice(p.offset,p.offset+p.limit).map(e=>({...e,
      fromName:graph.items.get(e.from)!.name,toName:graph.items.get(e.to)!.name}));
    return json({revision,total:links.length,edges});
  }
  const q=(p.q??"").toLowerCase().trim();
  const records:Artifact[]=[];
  for (const row of graph.items.values()) {
    if ((p.kind && row.kind!==p.kind) || (p.adapter && !row.id.startsWith(p.adapter+":")) ||
        (p.available && !row[p.available]) || (action==="source" && !row.source) ||
        (action==="screens" && row.kind!=="screen") || (action==="resources" && row.kind!=="resource") ||
        (action==="dependencies" && !["external","dependency","service"].includes(row.kind)) ||
        (action==="behaviors" && !row.operation && !["method","command","behavior","event"].includes(row.kind))) continue;
    if (q && !matches(row,q)) continue;
    records.push(row);
  }
  if (action==="screens" || p.available==="view") records.sort((a,b)=>viewRank(b)-viewRank(a));
  const items=records.slice(p.offset,p.offset+p.limit).map(summary);
  return json({revision, items,total:records.length});
}
