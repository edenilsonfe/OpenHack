// Explicit operator exercise. This file is deliberately outside test discovery.
// All inputs must be locally built fixtures. Never install or launch an input.
import { join } from "node:path";
import { isolatedProbe, isolatedWorker } from "../../src/core/android-worker";
import { AdapterRegistry, type Reader } from "../../src/core/mobile/adapter-registry";
import { ApplicationGraph, assertGraph, indexPart, sha, technologies } from "../../src/core/mobile/application-graph";
import { planApplication } from "../../src/core/mobile/reconstruction";
import { compareScenarios } from "../../src/core/mobile/validation";
import { buildSchema, inventorySchema } from "../../src/shared/android-artifacts";
import { fragmentSchema, type ApplicationIR, type Fragment } from "../../src/shared/mobile/application-ir";
import reference from "./reference.json";

const readers = new Map<string,Reader>([
  ["java","dex"],["kotlin","dex"],["compose","dex"],["maui","managed"],
  ["flutter","flutter"],["react-native","javascript"],["hybrid","javascript"],["native","dex"],
]);

export function measure(parts:Fragment[]) {
  const id=parts[0]?.buildId;
  if(!id || parts.some(p=>p.buildId!==id)) throw new Error("Mixed or missing build.");
  const indices=parts.map(p=>{
    assertGraph(p);
    const bytes=JSON.stringify(p);
    return indexPart(p,sha(bytes),Buffer.byteLength(bytes),0,sha(p.adapter),true);
  });
  const ir:ApplicationIR={schemaVersion:1,buildId:id,revision:sha(JSON.stringify(indices)),
    parts:indices,updatedAt:new Date().toISOString(),frameworks:technologies(indices)};
  const graph=new ApplicationGraph(parts);
  const items=Array.from(graph.items.values());
  const screens=reference.destinations.map(name=>{
    const candidates=items.filter(x=>x.kind==="screen" && x.name.split(".").at(-1)?.replace(/(?:Screen|Page)$/,"")===name);
    if(candidates.length!==1 || !candidates[0]?.view?.widgets.length) throw new Error("Missing or ambiguous reference view.");
    return candidates[0].id;
  });
  const match=items.filter(x=>x.operation && x.name.split(".").at(-1)?.toLowerCase()==="fahrenheit");
  if(match.length!==1)throw new Error("Missing or ambiguous conversion.");
  const rule=match[0]!.id;
  const native=items.filter(x=>x.operation?.kind==="i32" && x.name==="double_sample");
  const extra:{id:string;input:number;expected:string}[]=[];
  if(parts.some(p=>p.adapter==="managed")) {
    for(const [suffix,kind,input,expected] of [
      ["MagnitudeConverter.Convert","absolute",-12,"12"],["Measurements.Bound","clamp",-200,"-40"],
      ["Measurements.Bound","clamp",150,"100"],["Measurements.Offset","affine",10,"4.5"],
    ] as const) {
      const row=items.find(item=>item.name.endsWith(suffix) && item.operation?.kind===kind);
      if(!row) throw new Error("Missing managed expression.");
      extra.push({id:row.id,input,expected});
    }
    if(items.some(item=>item.operation && /ConditionalConverter\.Convert|Measurements\.Unknown/.test(item.name)))
      throw new Error("Incomplete expression was treated as a full numeric rule.");
  }
  const selection={revision:ir.revision,target:"compose",screens,operations:[rule,...native.map(x=>x.id),...new Set(extra.map(x=>x.id))],
    navigation:true,assets:false,models:false,routes:[],simulation:false,persistence:false};
  const plan=planApplication(ir,graph,selection);
  const pairs=[...reference.transitions,["Report","Home"]];
  const key=(name:string)=>screens[reference.destinations.indexOf(name)]!;
  const report=compareScenarios(plan,{selection,fingerprint:plan.fingerprint,
    cases:[...reference.independentCases.map(c=>({id:rule,...c})),...native.map(x=>({id:x.id,input:21,expected:"42"})),...extra],
    routeChecks:pairs.map(pair=>({from:key(pair[0]!),to:key(pair[1]!)}))});
  const links=report.routes.filter(c=>c.result==="consistent");
  const events=links.filter(link=>plan.model.screens.find(s=>s.id===link.from)?.controls.some(w=>w.navigate===link.to));
  const results=report.cases.filter(c=>c.result==="verified");
  const nativeCalls=graph.edges.filter(e=>e.relation==="calls" && graph.items.get(e.from)?.name==="scaled_sample" &&
    graph.items.get(e.to)?.name==="double_sample");
  const ghidra=parts.some(p=>p.adapter==="native");
  const ok=links.length===pairs.length && events.length===pairs.length && results.length===report.cases.length &&
    (!ghidra || (native.length===1 && nativeCalls.length===1));
  return {ok,views:screens.length,controls:plan.coverage.components.planned,boundButtons:events.length,
    routes:links.length,cases:results.length,expectedCases:report.cases.length,callPairs:nativeCalls.length,
    limitations:parts.flatMap(p=>p.gaps)};
}

async function manual(directory:string,name:string,reader:Reader){
  const file=Bun.file(join(directory,name+".apk"));
  if(!file.size || file.size>128*1024*1024)throw new Error("Missing or oversized fixture.");
  const bytes=Buffer.from(await file.arrayBuffer());
  const signal=new AbortController().signal;
  const part=fragmentSchema.parse(await isolatedProbe(reader,bytes,true,signal));
  if(part.buildId!==sha(bytes) || part.adapter!==reader)throw new Error("Wrong fixture.");
  const parts=[part];
  if(name==="native"){
    const inventory=inventorySchema.parse(await isolatedWorker(bytes));
    const library=inventory.libraries.find(x=>x.path==="lib/arm64-v8a/libreadings.so");
    if(!library || inventory.packageName!=="local.openhack.bench.native")throw new Error("Wrong native fixture.");
    const symbols=await isolatedWorker(bytes,library.path,signal,true);
    const build=buildSchema.parse({id:part.buildId,createdAt:new Date().toISOString(),source:"android-sdk",inventory,
      native:{[library.path]:{status:"complete",source:"headless",inventory:symbols}}});
    const adapter=new AdapterRegistry().select(["native"])[0]!;
    parts.push(fragmentSchema.parse(await adapter.analyze({build,signal,source:true,probe:isolatedProbe})));
  }
  return measure(parts);
}

if (import.meta.main) {
  const [mode,folder]=Bun.argv.slice(2);
  if(mode!=="--manual" || !folder) throw new Error("Use --manual <directory of eight locally built samples>.");
  for(const [name,reader] of readers){
    const then=Date.now();
    try {
      const row=await manual(folder,name,reader);
      console.log(JSON.stringify({name,...row,elapsedMs:Date.now()-then}));
      if(!row.ok)process.exitCode=1;
    } catch {
      console.log(JSON.stringify({name,ok:false,reason:"Check fixture files, required local images and adapter results."}));
      process.exitCode=1;
    }
  }
}
