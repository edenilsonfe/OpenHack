import type { ApplicationIR, Artifact } from "../../shared/mobile/application-ir";
import { totals } from "../../shared/mobile/application-ir";
import { selection, titleOf, type Coverage, type GeneratedControl, type GeneratedScreen, type Plan } from "../../shared/mobile/reconstruction";
import { ApplicationGraph, sha } from "./application-graph";
import { templateHash } from "./android-template";

export class InvalidPlan extends Error {}
function routeName(value: string) {
  return value.split("/").at(-1)?.replace(/\.(png|jpe?g|xml)$/i,"").toLowerCase() || value;
}

// Keep the full component tree for inspection. Present a button containing
// a label and an optional icon as one control on every output platform.
function presentation(controls:GeneratedControl[]) {
  const children=controls.map(()=>[] as number[]);
  controls.forEach((w,i)=>{if(w.parent!==undefined) children[w.parent]!.push(i);});
  for (const [i,c] of controls.entries()) {
    const direct=children[i]!;
    if (c.type==="container" && direct.length>=4 && direct.every(n=>controls[n]!.type==="button")) c.columns=2;
    if (c.type==="text" && !c.text && c.binding && !c.binding.includes("SetBinding @")) {
      const property=c.binding.split(" · ").at(-1)!;
      if (property && !/^(?:width|height|isvisible|padding|margin)$/i.test(property)) c.display=titleOf(property);
    }
    if (c.type!=="button") continue;
    const descendants=[...direct];
    for (let j=0;j<descendants.length;j++) descendants.push(...children[descendants[j]!]!);
    const group=descendants.map(index=>controls[index]!);
    const simple=group.length>0 && group.every(w=>["text","container","image"].includes(w.type) && !w.event && !w.rule);
    const labels=simple ? group.filter(w=>w.type==="text" && w.text).map(w=>w.text) : [];
    if (simple && labels.length<=1) {
      const picture=group.find(w=>w.image)?.image;
      if (picture) c.image=picture;
      for (const w of group) w.folded=true;
    }
    if (!c.text) {
      const event=c.event?.split(" · ").at(-1)?.replace(/(?:Command|Async|Clicked)$/,"");
      c.display=labels.length===1 ? labels[0]! : event ? titleOf(event) : "Unresolved action";
    }
  }
}

function assetIndex(g: ApplicationGraph) {
  const values = new Map<string,Artifact|null>();
  for (const item of g.items.values()) {
    if (item.kind!=="resource" && !(item.kind==="component" && item.view?.layout==="hierarchy")) continue;
    const file=item.kind==="resource" && item.category==="Image" ? item.proof.site.split("/").at(-1) : undefined;
    for (const name of new Set([item.name,item.signature,file,routeName(item.name)].filter(Boolean) as string[])) {
      const current = values.get(name);
      if (current?.category==="Image" && item.category==="Image" &&
          ((current.sha256 && current.sha256===item.sha256) ||
           (current.signature && current.signature===item.signature && current.name===item.name &&
            current.proof.module===item.proof.module))) {
        // A single logical image can have density variants. Prefer a decoded
        // preview without choosing between unrelated, same-basename files.
        if(item.png && (!current.png || (item.bytes??0)>(current.bytes??0))) values.set(name,item);
        continue;
      }
      // A decoded view and its compiled resource describe the same layout.
      if (current?.proof.module===item.proof.module && current.name===item.name && !!current.view!==!!item.view) {
        if (item.view) values.set(name,item);
      } else values.set(name,values.has(name)?null:item);
    }
  }
  return (name: string) => values.has(name)?values.get(name):values.get(routeName(name));
}

export function preview(graph: ApplicationGraph, item: Artifact, includeImages: boolean,
  images: Record<string,string> = {}, assets = assetIndex(graph), used = new Set<string>(),
  enabledRules?: Set<string>, represented = new Set<string>()) {
  const controls: GeneratedControl[] = [];
  // The inspector can expose all bindings without copying analysis-only
  // properties to a generated application or expanding a reference twice.
  const sites:{id:string;index:number;bindings?:string[]}[]=[];
  const rootPositions = new Map<number, number>();
  let truncated = false;
  function expand(row:Artifact, parents:Set<string>, depth:number, parent?:number, sample?:number) {
    if (!row.view) return;
    if (parents.has(row.id) || depth>8 || controls.length>=240) {truncated=true;return;}
    const path = new Set([...parents,row.id]);
    const rules=graph.links(row.id).filter(e=>e.from===row.id && e.relation==="binds_to" &&
      graph.items.get(e.to)?.operation?.kind==="format");
    const bound=rules.length===1 && row.view.widgets.filter(w=>w.type==="text" && w.binding).length===1
      ? rules[0]!.to : undefined;
    const placed = new Map<number,number>();
    for (const [i,w] of row.view.widgets.entries()) {
      if (controls.length >= 240) {truncated=true;break;}
      const {reference,resource,parent:local,bindings,...props} = w;
      const at = local===undefined ? parent : (placed.get(local)??parent);
      const level = at===undefined ? depth : Math.min(8,controls[at]!.depth+1);
      const output:GeneratedControl={...props,depth:level};
      if (bound && w.type==="text" && w.binding && (!enabledRules || enabledRules.has(bound))) output.rule=bound;
      represented.add(row.id+"#"+i);
      if (at!==undefined) output.parent=at;
      const x=w.sample??sample;
      if (x!==undefined) output.sample=x;
      const related = reference ? graph.items.get(reference) : resource ? assets(resource) : undefined;
      if (includeImages && related?.png && related.sha256) {
        const name = "img"+related.sha256.slice(0,20);
        if (images[name] || Object.keys(images).length<20) {
          images[name]=related.png;
          output.image=name;
          used.add(related.id);
        } else truncated=true;
      }
      const index=controls.length;
      if (row === item) rootPositions.set(i,index);
      placed.set(i,index);
      controls.push(output);
      sites.push({id:row.id,index:i,bindings});
      if (related?.view) expand(related,path,level+1,index,x);
    }
  }
  expand(item,new Set(),0);
  presentation(controls);
  return {controls,truncated,rootPositions,sites};
}

export function planApplication(ir: ApplicationIR, graph: ApplicationGraph, raw:unknown):Plan {
  const choice=selection.parse(raw);
  const portable = !["compose","java"].includes(choice.target);
  if (ir.revision!==choice.revision) throw new InvalidPlan("The analysis changed. Review the current selection.");
  const gaps = new Set(ir.parts.flatMap(p=>p.gaps));
  if (portable) gaps.add("This target exports an editable preview. Local history, charts and advanced controls require the Android runtime.");
  if (portable && choice.persistence) throw new InvalidPlan("Local persistence requires an Android target.");
  const evidence:Plan["evidence"]=[];
  const tracked = new Set<string>();
  const represented=new Set<string>(), activeRules=new Set(choice.operations);
  const images:Record<string,string>={};
  const assets=assetIndex(graph);
  let total=0, automatic=0;
  const screens=choice.screens.map((id):GeneratedScreen=>{
    const row=graph.items.get(id);
    if (!row?.view) throw new InvalidPlan("A selected view is missing.");
    const {controls,truncated,rootPositions}=preview(graph,row,choice.assets,images,assets,tracked,activeRules,represented);
    total+=controls.length;
    if (total>3600) throw new InvalidPlan("Select fewer screens. At most 3,600 expanded controls fit in one project.");
    if (!controls.length) gaps.add(titleOf(row.name)+" has no recovered controls.");
    if (truncated) gaps.add("A deep, repeated or large subtree was bounded.");
    if (row.view.layout!=="hierarchy") gaps.add("Some positions and component roles are approximate.");
    evidence.push({id,name:row.name,proof:row.proof,implementation:controls.length?"reimplemented":"unavailable"});
    const routes:GeneratedScreen["routes"]=[];
    if (choice.navigation) {
      const actions=new Map<number,Set<string>>();
      for (const e of graph.links(id)) {
        if (e.from!==id || e.relation!=="navigates_to" || e.control===undefined) continue;
        const bucket=actions.get(e.control) ?? new Set<string>();
        bucket.add(e.to);
        actions.set(e.control,bucket);
      }
      for (const e of graph.links(id)) {
        if (e.from!==id || e.relation!=="navigates_to" || e.to===id) continue;
        if (choice.omit.some(o=>o.from===id && o.to===e.to)) continue;
        if (!choice.screens.includes(e.to)) {gaps.add("Some destinations are outside the selection.");continue;}
        const label=e.label??titleOf(graph.items.get(e.to)!.name);
        if (choice.routes.some(r=>r.from===id && r.label===label)) continue;
        if (routes.length>=100) {gaps.add("Additional routes were omitted.");break;}
        if(e.control!==undefined && actions.get(e.control)?.size===1) {
          const index=rootPositions.get(e.control);
          const button=index===undefined ? undefined : controls[index];
          if (button?.type==="button") {
            button.navigate=e.to;
            button.display=label;
          }
        }
        routes.push({label,to:e.to,origin:e.proof.origin==="observed"?"observed":"inferred"});
        automatic++;
      }
      for (const edit of choice.routes) if (edit.from===id) {
        if (edit.control!==undefined) {
          const button=controls[edit.control];
          if (button?.type!=="button") throw new InvalidPlan("A selected route requires an existing button.");
          button.navigate=edit.to;
          button.display=edit.label;
        }
        routes.push({label:edit.label,to:edit.to,origin:"edited"});
      }
    }
    const actions:GeneratedScreen["actions"]=[];
    for(const action of choice.actions??[]) {
      if(action.screen!==id) continue;
      const {button,input,output,operation}=action;
      const trigger=controls[button];
      if(!trigger || trigger.type!=="button" || trigger.folded || controls[input]?.type!=="input" ||
        (output!==undefined && (controls[output]?.type!=="text" || controls[output]?.folded))) {
        throw new InvalidPlan("Choose an available button, input and output from the same screen.");
      }
      if(trigger.navigate) throw new InvalidPlan("This button navigates. Deselect its route before attaching a calculation.");
      actions.push({button,input,output,operation});
    }
    const panel=choice.panels?.find(item=>item.screen===id)?.section;
    return {id,title:titleOf(row.name),controls,routes,layout:row.view.layout,
      ...(actions.length?{actions}:{}),...(panel?{panel}:{})};
  });
  const rules=choice.operations.map(id=>{
    const item=graph.items.get(id);
    if (!item?.operation) throw new InvalidPlan("Unsupported operation.");
    evidence.push({id,name:item.name,proof:item.proof,implementation:"reimplemented"});
    return {id,title:titleOf(item.name),operation:item.operation};
  });
  const model:Plan["model"]={schema:1,screens,rules,simulation:choice.simulation,persistence:choice.persistence,images};
  if(choice.sampleRule) {
    model.sampleRule=choice.sampleRule;
    gaps.add("The link from synthetic samples to the selected rule was added manually. It is independent of the original data source and event wiring.");
  }
  const dependencies=Array.from(graph.items.values()).filter(r=>["service","external","dependency"].includes(r.kind))
    .map(r=>r.name);
  const models:Plan["models"]=[];
  if (choice.models) for (const row of graph.items.values()) {
    if (row.kind!=="model") continue;
    if (models.length>=256) { gaps.add("Model catalog limited to 256 entries.");break; }
    const properties=graph.links(row.id).filter(e=>e.from===row.id && e.relation==="contains")
      .map(e=>graph.items.get(e.to)!).filter(i=>i.kind==="property").slice(0,100).map(i=>i.name);
    models.push({id:row.id,name:row.name,properties,proof:row.proof});
  }
  if (choice.models) gaps.add("Data models are structural descriptions only. No original data or persistence code is exported.");
  if (choice.screens.length>1 && !automatic) gaps.add("No original transitions confirmed for this selection. The screen picker is a local navigation aid.");
  if (choice.simulation) gaps.add("The local measurement service, history and sample report use synthetic data.");
  if (dependencies.length) gaps.add("External services, permissions and device integrations are not carried into the project.");
  if (choice.routes.length) gaps.add("Manual transitions are labeled separately from analyzed routes.");
  if (choice.actions?.length) gaps.add("Calculation controls are linked by the project author. The original event handlers are not verified.");
  if (choice.panels?.length) gaps.add("In-screen measurement panels use the local simulated service.");
  gaps.add("Unresolved actions stay disabled. No original code, signed identity or network client is embedded.");
  const stats=totals(ir);
  const metric=(identified:number,planned:number)=>({identified,planned,verified:0});
  // Count original controls once, even when the same component is expanded
  // repeatedly. A preview node is not a verified view.
  const coverage:Coverage={
    screens:metric(stats.screens,choice.screens.filter(id=>graph.items.get(id)!.kind==="screen" && graph.items.get(id)!.view!.widgets.length).length),
    components:metric(stats.components,represented.size),
    navigation:metric(stats.navigation,automatic),methods:metric(stats.methods,rules.filter(r=>graph.items.get(r.id)!.kind==="method").length),
    resources:metric(stats.resources,tracked.size),operations:metric(stats.operations,rules.length),
  };
  // An APK built by a different renderer must never inherit device checks.
  const generator=portable ? (choice.target==="web" ? "web-4" : "preview-3") : templateHash(choice.target==="compose");
  const fingerprint=sha(JSON.stringify([ir.revision,choice,model,generator]));
  const identity=portable?choice.target.replace("-",""):"p"+fingerprint.slice(0,20);
  return {revision:ir.revision,fingerprint,target:choice.target,applicationId:"local.openhack.recovered."+identity,
    buildId:ir.buildId,model,models,evidence,coverage,edits:choice.routes,dependencies:[...new Set(dependencies)].slice(0,4000),gaps:[...gaps]};
}
