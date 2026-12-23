import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AndroidArtifacts } from "../src/core/android-artifacts";
import { recoveryArgs } from "../src/core/android-worker";
import { LocalWorkspace } from "../src/core/workspace";
import { AdapterRegistry, emptyFragment, type MobileAnalysisAdapter } from "../src/core/mobile/adapter-registry";
import { ArtifactStore, PreviewPrivacyError } from "../src/core/mobile/artifact-store";
import { assertGraph, sha } from "../src/core/mobile/application-graph";
import { MobileAnalysis } from "../src/core/mobile/orchestrator";
import { startDashboard } from "../src/server";
import { fragmentSchema, type Fragment } from "../src/shared/mobile/application-ir";

const homes: string[] = [];
const data=Buffer.from("PK\x03\x04local");
const id=sha(data);
const apk={schema:1,format:"apk",sha256:id,bytes:data.length, packageName:"app.readings",versionName:"1",versionCode:1,
  signerSha256:null, minSdk:24,targetSdk:36,tool:{name:"SDK",version:"1"},components:[],permissions:[],libraries:[],
  dex:{count:1,packages:["kotlin","androidx.compose"],status:"complete"},
  files:{count:2,dexBytes:88,nativeBytes:0,resourceBytes:0,otherBytes:67}};
const proof={module:"dex:0",site:"classes.dex",origin:"observed"} as const;
function fixture(): Fragment {
  return {version:1,buildId:id,adapter:"dex",revision:2,gaps:[],
    signals:[{technology:"Kotlin",indicator:"Metadata",strength:"implementation",proof}],
    items:[{id:"dex:0",name:"classes.dex",kind:"module",sha256:sha("dex"),proof},
      {id:"dex:1",name:"Home",kind:"screen",proof,view:{widgets:[{type:"text",name:"label",site:"2",origin:"inferred"}],layout:"partial",bindingCount:0},
        source:{language:"java",text:"private local example",origin:"decompiled",partial:true}}],
    edges:[{from:"dex:0",to:"dex:1",relation:"contains",proof}]};
}
async function setup() {
  const home=await mkdtemp(join(tmpdir(),"application-ir-"));
  homes.push(home);
  let calls=0;
  const mobile=new AndroidArtifacts(home,async()=>apk,undefined,async()=>{calls++;return fixture();});
  const build=await mobile.importApk(data);
  return {home,mobile,build,engine:mobile.analysis,calls:()=>calls};
}
afterEach(async()=>{for(const home of homes.splice(0)) await rm(home,{recursive:true,force:true});});

test("IR validates link destinations, UI parents, module ownership and forbids adapter verification",()=>{
  const f=fixture();
  expect(()=>assertGraph(f)).not.toThrow();
  expect(fragmentSchema.safeParse({...f,verified:true}).success).toBe(false);
  f.items[1]!.view!.widgets[0]!.parent=0;
  expect(fragmentSchema.safeParse(f).success).toBe(false);
  f.edges[0]!.to="dex:missing";
  expect(()=>assertGraph(f)).toThrow("Orphan");
  expect(()=>assertGraph({...fixture(),items:fixture().items.slice(1)})).toThrow("module");
  const args=recoveryArgs("sandbox","managed",false,0);
  for(const s of ["--pull=never","--network=none","--read-only","--cap-drop=ALL","--user=65534:65534"])expect(args).toContain(s);
});
test("synthetic adapter and failed or cancelled retries preserve earlier fragments",async()=>{
  const {mobile,build}=await setup();
  let block=false;
  const custom: MobileAnalysisAdapter={id:"test",revision:1,needsPackage:false,async analyze(ctx){
    if (block) return new Promise((_,reject)=>ctx.signal.addEventListener("abort",()=>reject(Error("hidden"))));
    return emptyFragment("test",ctx.build);
  }};
  const engine=new MobileAnalysis(mobile.analysis.store,async()=>{throw Error("hidden");},new AdapterRegistry([custom]));
  const first=engine.start({build},{source:false});
  await engine.wait(first.id);
  const ir=await engine.current(id);
  expect(ir.parts[0]!.adapter).toBe("test");
  block=true;
  const second=engine.start({build},{source:false,force:true});
  await Bun.sleep(20);
  engine.cancel(second.id);
  await engine.wait(second.id);
  expect(second.status).toBe("cancelled");
  expect(JSON.stringify(second)).not.toContain("hidden");
  expect((await engine.current(id)).revision).toBe(ir.revision);
});
test("indexes mixed apps incrementally, avoids retaining optional source, detects stale revisions and deletes only owned blobs",async()=>{
  const {home,build,mobile,engine,calls}=await setup();
  const run=async(source:boolean)=>engine.wait(engine.start({build,bytes:data},{source,readers:["inventory","dex"]}).id);
  await run(false);
  const ir=await engine.current(id);
  expect(ir.frameworks.find(x=>x.name==="Compose")?.confidence).toBe("low");
  expect(ir.frameworks.find(x=>x.name==="Kotlin")?.confidence).toBe("high");
  expect((await engine.store.graph(ir)).items.get("dex:1")!.source).toBeUndefined();
  await run(false);
  expect(calls()).toBe(1);
  await run(true);
  expect(calls()).toBe(2);
  await expect(engine.current(id,ir.revision)).rejects.toThrow("Stale");
  const saved=new AndroidArtifacts(home);
  const full=await saved.analysis.current(id);
  expect((await saved.analysis.store.graph(full)).items.get("dex:1")?.source?.text).toBe("private local example");
  const dir=join(home,"mobile","artifacts",id);
  expect((await readdir(dir)).filter(f=>f.endsWith(".gz64"))).toHaveLength(2);
  await mobile.remove(id);
  expect(await engine.store.manifest(id)).toBeUndefined();
});
test("a reader revision keeps an older offline analysis and refreshes only the affected reader on attachment",async()=>{
  const {engine,build,calls}=await setup();
  await engine.wait(engine.start({build},{readers:["inventory"],source:false}).id);
  const saved=await engine.store.save({...fixture(),revision:1},sha("previous DEX reader"),false);
  await engine.wait(engine.start({build},{readers:["inventory","dex"],source:false}).id);
  expect((await engine.current(id)).revision).toBe(saved.revision);
  expect(calls()).toBe(0);
  const fresh=await engine.wait(engine.start({build,bytes:data},{readers:["inventory","dex"],source:false}).id);
  expect(fresh?.stages.find(s=>s.id==="inventory")?.message).toBe("Saved evidence");
  expect((await engine.current(id)).parts.find(p=>p.adapter==="dex")?.revision).toBe(2);
  expect(calls()).toBe(1);
});
test("unsafe preview storage surfaces an actionable warning, preserves the previous analysis and permits an index-only retry",async()=>{
  const {home,build}=await setup();
  class RestrictedStore extends ArtifactStore {
    override async save(...args:Parameters<ArtifactStore["save"]>) {
      if (args[2]) throw new PreviewPrivacyError();
      return super.save(...args);
    }
  }
  const engine=new MobileAnalysis(new RestrictedStore(join(home,"mobile")),async()=>fixture());
  const run=(source:boolean)=>engine.wait(engine.start({build,bytes:data},{readers:["dex"],source,force:true}).id);
  expect((await run(false))?.status).toBe("completed");
  const first=await engine.current(id);
  const denied=await run(true);
  expect(denied?.status).toBe("failed");
  expect(denied?.stages[0]?.message).toContain("Private storage required");
  expect(JSON.stringify(denied)).not.toContain("private local example");
  expect((await engine.current(id)).revision).toBe(first.revision);
  expect((await run(false))?.status).toBe("completed");
  expect((await engine.store.graph(await engine.current(id))).items.get("dex:1")?.source).toBeUndefined();
});
test("large optional previews stay out of the index, deduplicate, reject tampering and can be purged",async()=>{
  const {engine,home}=await setup();
  const f=fixture();
  for(let i=0;i<64;i++) f.items.push({id:"dex:sample"+i,kind:"type",proof,name:"Example"+i,
    source:{language:"java",text:"Synthetic source ".repeat(4400),origin:"decompiled",partial:true}});
  const fingerprint=sha("stage");
  const ir=await engine.store.save(f,fingerprint,true);
  expect(ir.parts[0]!.bytes).toBeGreaterThan(4*1024*1024);
  expect(ir.parts[0]!.stored).toBeLessThan(100000);
  expect(JSON.stringify(ir)).not.toContain("Synthetic source");
  const [one,two]=await Promise.all([engine.store.graph(ir),engine.store.graph(ir)]);
  expect(one===two).toBeTrue();
  expect(one.items.get("dex:sample61")!.source!.text.startsWith("Synthetic source")).toBeTrue();
  const folder=join(home,"mobile","artifacts",id);
  const repeated=await engine.store.save(f,fingerprint,true);
  expect(repeated.revision).toBe(ir.revision);
  const blob=ir.parts[0]!.hash+".gz64";
  expect((await readdir(folder)).filter(f=>f.endsWith(".gz64"))).toEqual([blob]);
  await writeFile(join(folder,blob),"corrupt");
  const reader=new AndroidArtifacts(home);
  await expect(reader.analysis.store.graph(ir)).rejects.toThrow();
  await engine.store.save(f,fingerprint,true);
  const restricted=await engine.store.save(f,sha("without previews"),false);
  expect(restricted.parts[0]!.sources).toBe(0);
  expect((await readdir(folder))).not.toContain(blob);
  expect((await engine.store.graph(restricted)).items.get("dex:sample61")!.source).toBeUndefined();
  expect(f.items[2]!.source).toBeDefined();
  await expect(engine.store.record(id,"draft",{large:"A".repeat(1024*1024)})).rejects.toThrow();
});

test("dashboard runs DEX-only analysis from a bounded upload, serves paged records, rejects stale, foreign and untrusted requests",async()=>{
  const {home,mobile}=await setup();
  const workspace=Object.assign(new LocalWorkspace({home}),{mobile});
  const server=startDashboard({workspace,port:0});
  const base="http://127.0.0.1:"+server.port+"/api/mobile/";
  const headers={"Content-Type":"application/json","X-OpenHack-Client":"dashboard"};
  const post=(path:string,body:unknown)=>fetch(base+path,{method:"POST",headers,body:JSON.stringify(body)});
  try {
    const {id:upload}=await(await post("uploads",{sizes:[data.length]})).json();
    const prefix="uploads/"+upload;
    const chunk=await fetch(base+prefix+"/chunks/0",{method:"POST",headers:{...headers,"Content-Type":"application/octet-stream"},body:data});
    expect(chunk.status).toBe(200);
    expect((await post(prefix+"/inventory",{})).status).toBe(201);
    expect((await post(id+"/analysis",{upload,readers:["unknown"]})).status).toBe(400);
    expect((await post(id+"/analysis",{upload,script:"private"})).status).toBe(400);
    expect((await fetch(base+id+"/analysis",{method:"POST",headers:{...headers,Origin:"https://foreign.invalid"},body:"{}"})).status).toBe(403);
    const start=await post(id+"/analysis",{upload,readers:["dex"],source:true});
    expect(start.status).toBe(202);
    const j=await start.json();
    await mobile.analysis.wait(j.id);
    expect((await(await fetch(base+"jobs/"+j.id)).json()).status).toBe("completed");
    const page=await(await fetch(base+id+"/artifacts?limit=1&offset=1")).json();
    expect(page.total).toBe(2);
    expect(page.items[0].name).toBe("Home");
    expect(JSON.stringify(page)).not.toContain("private local");
    const detail=await(await fetch(base+id+"/source?id=dex:1")).json();
    expect(detail.item.source.text).toBe("private local example");
    expect(detail.edges[0].other.id).toBe("dex:0");
    expect((await fetch(base+id+"/screens?revision="+"a".repeat(64))).status).toBe(409);
    expect((await fetch(base+id+"/artifacts?limit=99999")).status).toBe(400);
    expect((await post(id+"/source",{revision:page.revision})).status).toBe(400);
    expect((await post(id+"/source",{revision:"a".repeat(64),removePreviews:true})).status).toBe(409);
    const clear=await post(id+"/source",{revision:page.revision,removePreviews:true});
    expect(clear.status).toBe(200);
    const next=await clear.json();
    expect(next.revision).not.toBe(page.revision);
    expect((await (await fetch(base+id+"/source")).json()).total).toBe(0);
    expect((await (await fetch(base+id+"/screens")).json()).total).toBe(1);
  } finally {server.stop(true);}
});
