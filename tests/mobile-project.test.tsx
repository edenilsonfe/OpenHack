import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { AndroidArtifacts } from "../src/core/android-artifacts";
import { type MobileCompiler } from "../src/core/android-worker";
import { LocalWorkspace } from "../src/core/workspace";
import { compilerPayload, projectArchive, projectFiles, generators } from "../src/core/mobile/project-generator";
import { planApplication, preview } from "../src/core/mobile/reconstruction";
import { compareScenarios } from "../src/core/mobile/validation";
import { exportSelection, inspectSelection } from "../src/core/mobile/selection-file";
import { ApplicationGraph, assertGraph, sha } from "../src/core/mobile/application-graph";
import { startDashboard } from "../src/server";
import { DeviceLab } from "../src/server/mobile/device";
import { deviceReport, matchesPlan } from "../src/shared/mobile/device";
import { compareLayouts, layoutSchema } from "../src/shared/mobile/layout";
import { fragmentSchema, operation, type Fragment, type Widget } from "../src/shared/mobile/application-ir";
import { evaluate, localReading, selection, targets } from "../src/shared/mobile/reconstruction";
import { emptySelection, applyChoice } from "../web/src/pages/mobile/studio";
import { ScreenPreview } from "../web/src/pages/mobile/ScreenPreview";
import { difference } from "../web/src/pages/mobile/VisualComparison";

const homes:string[]=[];
const bytes=Buffer.from("PK\x03\x04private bytes");
const buildId=sha(bytes);
const proof={module:"dex:mod",site:"source offset 106",origin:"observed"} as const;
const button:Widget={type:"button",site:"1",name:"Clickable",origin:"observed",event:"OpenCommand"};
const blank={layout:"partial" as const,bindingCount:0,widgets:[] as Widget[]};

function fragment():Fragment {
  const part:Fragment={version:1,buildId,adapter:"dex",revision:1,gaps:[],signals:[],items:[
    {id:"dex:mod",kind:"module",name:"classes.dex",proof,sha256:sha("module")},
    {id:"dex:menu",kind:"screen",name:"MenuPage",proof,view:{...blank,widgets:[
      button,{...button,type:"text",text:"Open",parent:0,event:undefined},
      {...button,type:"container",reference:"dex:panel",sample:42}]}},
    {id:"dex:panel",kind:"component",name:"Panel",proof,view:{...blank,widgets:[
      {type:"text",name:"Result",site:"2",origin:"observed",binding:"reading"}]},
      source:{language:"java",text:"sensitive source only",origin:"decompiled",partial:true}},
    {id:"dex:details",kind:"screen",name:"ReadingsPage",proof,view:{...blank,widgets:[
      {type:"text",name:"Title",text:"</script><img src=x>",site:"3",origin:"observed"}]}},
    {id:"dex:missing",kind:"screen",name:"Unresolved",proof,view:blank},
    {id:"dex:model",kind:"model",name:"LocalData",proof},
    {id:"dex:field",kind:"property",name:"Temperature",proof},
    {id:"dex:bad",kind:"method",name:"wrongRule",proof,operation:{kind:"format",suffix:" kg",digits:1}},
    {id:"dex:fmt",kind:"behavior",name:"percent",proof,operation:{kind:"format",suffix:" %",digits:0}},
    {id:"dex:fn",kind:"method",name:"scale",proof,operation:{kind:"affine",scale:1.8,offset:32}},
    {id:"dex:service",kind:"external",name:"Equipment",proof},
  ],edges:[
    {from:"dex:menu",to:"dex:details",relation:"navigates_to",proof:{...proof,origin:"inferred"}},
    {from:"dex:panel",to:"dex:fmt",relation:"binds_to",proof},
    {from:"dex:model",to:"dex:field",relation:"contains",proof},
  ]};
  assertGraph(part);
  return fragmentSchema.parse(part);
}

async function setup(compiler?:MobileCompiler) {
  const home=await mkdtemp(join(tmpdir(),"mobile-project-"));
  homes.push(home);
  const mobile=new AndroidArtifacts(home,async()=>({
    schema:1,format:"apk",sha256:buildId,bytes:bytes.length,packageName:"local.fixture",versionName:"1",versionCode:1,
    signerSha256:null,minSdk:24,targetSdk:36,tool:{name:"SDK",version:"1"},components:[],permissions:[],libraries:[],
    dex:{count:1,packages:[],status:"complete"},files:{count:2,dexBytes:88,nativeBytes:0,resourceBytes:0,otherBytes:10}
  }),undefined,async()=>fragment(),compiler);
  const build=await mobile.importApk(bytes);
  const {store}=mobile.analysis;
  const ir=await store.save(fragment(),sha("stage"),true);
  const graph=await store.graph(ir);
  const choice=applyChoice(emptySelection(ir),{screens:["dex:menu","dex:details"],models:true,
    operations:["dex:bad","dex:fmt","dex:fn"],simulation:true,persistence:true});
  const plan=planApplication(ir,graph,choice);
  return {home,mobile,build,store,ir,graph,choice,plan};
}
afterEach(async()=>{for(const home of homes.splice(0))await rm(home,{recursive:true,force:true});});

test("numeric projections accept finite inputs and only the closed shape for each operation",()=>{
  const abs=operation.parse({kind:"absolute"});
  const clamp=operation.parse({kind:"clamp",min:-30,max:70});
  for(const x of [-5,0,5]) expect(evaluate(abs,x)).toBe(x?"5":"0");
  expect([-31,-30,0,70,80].map(x=>evaluate(clamp,x))).toEqual(["-30","-30","0","70","70"]);
  for(const x of [Infinity,NaN,1e10]) expect(()=>evaluate(abs,x)).toThrow();
  expect(operation.safeParse({...abs,expression:"anything"}).success).toBeFalse();
  expect(operation.safeParse({...clamp,min:100}).success).toBeFalse();
  expect(operation.safeParse({...clamp,max:Infinity}).success).toBeFalse();
});

test("walks button, command and continuation evidence without following cycles or leaking secondary bindings",()=>{
  const f=fragment();
  const widgets=f.items.find(row=>row.id==="dex:menu")!.view!.widgets;
  widgets[0]!.bindings=["IsVisible · Allowed","Command · Open"];
  f.edges.push(
    {from:"dex:menu",to:"dex:field",relation:"binds_to",proof,control:0},
    {from:"dex:field",to:"dex:bad",relation:"triggers",proof},
    {from:"dex:field",to:"dex:menu",relation:"calls",proof},
  );
  const g=new ApplicationGraph([fragmentSchema.parse(f)]);
  const paths=g.paths("dex:menu");
  const flow=paths.find(v=>v.steps[0]?.control===0)!;
  expect(flow.steps.map(e=>e.other.name)).toEqual(["Temperature","wrongRule"]);
  expect(flow.steps[1]?.proof.site).toBe(proof.site);
  expect(flow.bounded).toBeFalse();
  const result=preview(g,g.items.get("dex:menu")!,false);
  expect(result.sites[0]?.bindings).toEqual(widgets[0]!.bindings);
  expect(result.sites[3]?.id).toBe("dex:panel");
  expect(JSON.stringify(result.controls)).not.toContain("IsVisible · Allowed");
  const many=fragment();
  for(let i=0;i<120;i++)many.edges.push({from:"dex:menu",to:"dex:fn",relation:"calls",proof});
  expect(new ApplicationGraph([many]).paths("dex:menu")).toHaveLength(24);
});

test("image lookup respects opt-in, density variants and ambiguous file names",()=>{
  const f=fragment();
  const screen=f.items.find(x=>x.id==="dex:menu")!;
  screen.view!.widgets.push({name:"Icon",site:"23",origin:"observed",type:"image",resource:"help.png"});
  const asset={id:"dex:asset",kind:"resource" as const,name:"drawable/help",category:"Image",signature:"0xff2",
    proof:{...proof,site:"res/drawable/help.png"},sha256:sha("one")};
  f.items.push(asset,{...asset,id:"dex:larger",proof:{...proof,site:"res/drawable-xhdpi/help.png"},
    png:"iVBORw0KGgoAAA==",sha256:sha("two"),bytes:120});
  const g=new ApplicationGraph([fragmentSchema.parse(f)]);
  const shown=preview(g,screen,true).controls.at(-1);
  expect(shown?.image).toBe("img"+sha("two").slice(0,20));
  expect(preview(g,screen,false).controls.at(-1)?.image).toBeUndefined();
  f.items.push({...asset,id:"dex:third",name:"other/help",signature:"0x123",
    proof:{...proof,site:"assets/other/help.png"},sha256:sha("conflict")});
  expect(preview(new ApplicationGraph([f]),screen,true).controls.at(-1)?.image).toBeUndefined();
});

test("a manual synthetic source can feed a selected rule without claiming an observed event",async()=>{
  const {ir,graph,choice}=await setup();
  const edit=applyChoice(choice,{sampleRule:"dex:fn"});
  const plan=planApplication(ir,graph,edit);
  expect(plan.model.sampleRule).toBe("dex:fn");
  expect(plan.gaps.some(g=>g.includes("synthetic samples"))).toBeTrue();
  expect(plan.coverage.operations.verified).toBe(0);
  expect(applyChoice(edit,{simulation:false}).sampleRule).toBeUndefined();
  expect(applyChoice(edit,{operations:[]}).sampleRule).toBeUndefined();
  expect(applyChoice(edit,{target:"maui"}).sampleRule).toBeUndefined();
  expect(selection.safeParse({...edit,sampleRule:"dex:other"}).success).toBeFalse();
});

test("a click site survives subtree expansion, ambiguous routes and manual rule bindings stay distinct",async()=>{
  const {ir,choice}=await setup();
  const part=fragment();
  const view=part.items.find(x=>x.id==="dex:menu")!.view!;
  view.widgets.push({...button,event:"click",text:"Details"},
    {...button,type:"input",event:undefined,name:"Sample"},{...button,text:"Convert"});
  part.edges[0]!.control=3;
  part.edges[0]!.label="Details";
  assertGraph(part);
  const graph=new ApplicationGraph([part]);
  const action={screen:"dex:menu",button:6,input:5,operation:"dex:fn"};
  const updated=applyChoice(choice,{actions:[action],panels:[{screen:"dex:details",section:"history"}]});
  const plan=planApplication(ir,graph,updated);
  const screen=plan.model.screens[0]!;
  expect(screen.controls[4]?.navigate).toBe("dex:details");
  expect(screen.controls[6]?.navigate).toBeUndefined();
  expect(screen.actions?.[0]?.operation).toBe("dex:fn");
  expect(plan.model.screens[1]!.panel).toBe("history");
  expect(plan.coverage.operations.verified).toBe(0);
  expect(applyChoice(updated,{screens:["dex:details"]}).actions).toEqual([]);
  expect(applyChoice(updated,{operations:[]}).actions).toEqual([]);
  expect(applyChoice(updated,{simulation:false}).panels).toEqual([]);
  expect(()=>planApplication(ir,graph,{...updated,actions:[{...action,button:4}]})).toThrow("navigates");
  expect(()=>planApplication(ir,graph,{...updated,actions:[{...action,output:1}]})).toThrow("available");
  expect(()=>planApplication(ir,graph,{...updated,actions:[action,action]})).toThrow();
  expect(()=>planApplication(ir,graph,{...updated,actions:[{...action,input:0}]})).toThrow();
  expect(()=>planApplication(ir,graph,{...updated,actions:[{...action,source:"opaque"}]})).toThrow();
  part.edges.push({...part.edges[0]!,to:"dex:missing"});
  expect(planApplication(ir,new ApplicationGraph([part]),choice).model.screens[0]!.controls[4]?.navigate).toBeUndefined();
  part.edges[0]!.control=2;
  expect(()=>assertGraph(part)).toThrow("control");
});

test("a single signed integer expression preserves wraparound without accepting arbitrary tokens or multiple inputs",()=>{
  const op={kind:"i32" as const,tokens:["p0" as const,3,"mul" as const]};
  expect(evaluate(op,21)).toBe("63");
  expect(evaluate(op,1000000000)).toBe("-1294967296");
  expect(()=>evaluate(op,0.5)).toThrow();
  const f=fragment();
  const fn=f.items.find(r=>r.id==="dex:fn")!;
  fn.operation=op;
  expect(fragmentSchema.safeParse(f).success).toBe(true);
  for (const tokens of [["p0","p1","add"],["p0","add"],["p0","write"],[1]]){
    const value={...f,items:f.items.map(x=>x===fn?{...x,operation:{kind:"i32",tokens}}:x)};
    expect(fragmentSchema.safeParse(value).success).toBe(false);
  }
});

test("the project follows evidence instead of the first matching expression or app name",async()=>{
  const {ir,graph,choice,plan}=await setup();
  const menu=plan.model.screens[0]!;
  expect(menu.controls[0]!.display).toBe("Open");
  expect(menu.controls[1]!.folded).toBeTrue();
  expect(menu.controls.at(-1)).toMatchObject({name:"Result",sample:42,rule:"dex:fmt",parent:2});
  expect(plan.models[0]!.properties).toEqual(["Temperature"]);
  expect(plan.coverage.navigation).toEqual({identified:1,planned:1,verified:0});
  expect(plan.dependencies).toEqual(["Equipment"]);
  expect(menu.routes[0]!.origin).toBe("inferred");
  const unmatched=planApplication(ir,graph,{...choice,operations:["dex:bad"]});
  expect(unmatched.model.screens[0]!.controls.at(-1)!.rule).toBeUndefined();
  expect(unmatched.fingerprint).not.toEqual(plan.fingerprint);
  expect(unmatched.applicationId).not.toEqual(plan.applicationId);
  const html=renderToStaticMarkup(<ScreenPreview screen={menu} images={{}} rules={plan.model.rules}/>);
  expect(html).toContain("42 %");
  const text=renderToStaticMarkup(<ScreenPreview screen={plan.model.screens[1]!} images={{}}/>);
  expect(text).toContain("&lt;/script&gt;");
  expect(text).not.toContain("<img");
});

test("editing routes keeps analyzed edges independent and does not enable non-buttons",async()=>{
  const {ir,graph,choice}=await setup();
  const edit={from:"dex:menu",to:"dex:details",label:"View readings",control:0};
  const next=applyChoice(choice,{routes:[edit],omit:[{from:edit.from,to:edit.to}]});
  const plan=planApplication(ir,graph,next);
  expect(plan.model.screens[0]?.routes).toEqual([{label:edit.label,to:edit.to,origin:"edited"}]);
  expect(plan.model.screens[0]?.controls[0]?.navigate).toEqual(edit.to);
  expect(plan.coverage.navigation.planned).toBe(0);
  expect(graph.items.get("dex:menu")?.view?.widgets[0]?.text).toBeUndefined();
  expect(()=>planApplication(ir,graph,{...next,routes:[{...edit,control:1}]})).toThrow("button");
  expect(()=>planApplication(ir,graph,{...next,screens:["dex:missing"]})).toThrow();
  expect(applyChoice(next,{screens:[edit.from]})).toMatchObject({routes:[],omit:[]});
  expect(applyChoice(next,{simulation:false}).persistence).toBeFalse();
  expect(selection.safeParse({...choice,screens:["dex:menu","dex:menu"]}).success).toBeFalse();
  expect(selection.safeParse({...choice,script:"gradlew"}).success).toBeFalse();
  expect(()=>planApplication(ir,graph,{...choice,operations:["dex:service"]})).toThrow("operation");
  expect(()=>planApplication(ir,graph,{...choice,revision:"9".repeat(64)})).toThrow("changed");
  const missing=planApplication(ir,graph,{...choice,screens:["dex:missing"]});
  expect(missing.coverage.screens.planned).toBe(0);
  expect(missing.evidence[0]?.implementation).toBe("unavailable");
});

test("cycles and repeated referenced subtrees are bounded without crediting duplicate controls",async()=>{
  const {ir,choice}=await setup();
  const f=fragment();
  const row=f.items[2]!;
  row.view!.widgets=[{...button,type:"container",reference:row.id}];
  const graph=new ApplicationGraph([f]);
  expect(preview(graph,row,false).truncated).toBeTrue();
  row.view!.widgets=Array.from({length:400},()=>button);
  expect(preview(graph,row,false).controls).toHaveLength(240);
  expect(planApplication(ir,graph,choice).gaps.join()).toContain("bounded");
});

test("a selection reopens only on identical selected evidence and never imports results",async()=>{
  const {ir,choice,plan,graph}=await setup();
  const checks={cases:[{id:"dex:fn",input:25,expected:"77",tolerance:0}],routeChecks:[{from:"dex:menu",to:"dex:details"}]};
  const validation=compareScenarios(plan,{selection:choice,fingerprint:plan.fingerprint,...checks});
  const file=exportSelection(plan,choice,validation);
  expect(JSON.stringify(file)).not.toMatch(/sensitive source|private bytes|verified|\.png|actual|partialAccepted|installOnEmulator/);
  const imported=inspectSelection({...ir,revision:sha("another native inventory")},graph,file);
  expect(imported.selection.revision).toBe(sha("another native inventory"));
  expect(imported.checks).toEqual(checks);
  expect(imported.labels["dex:menu"]).toBe("MenuPage");
  expect(()=>inspectSelection(ir,graph,{...file,buildId:sha("other")})).toThrow("same application");
  expect(()=>inspectSelection(ir,graph,{...file,modelHash:sha("changed")})).toThrow("differs");
  expect(()=>inspectSelection(ir,graph,{...file,cases:[{...checks.cases[0],actual:"77",result:"verified"}]})).toThrow();
  expect(()=>inspectSelection(ir,graph,{...file,selection:{...choice,gradle:"run"}})).toThrow();
  expect(()=>inspectSelection(ir,graph,{...file,device:{checks:["success"]}})).toThrow();
  expect(()=>inspectSelection(ir,graph,{...file,cases:[{...checks.cases[0],id:"dex:other"}]})).toThrow("rule");
  const modified=fragment();
  modified.items.find(s=>s.id==="dex:fn")!.operation={kind:"absolute"};
  expect(()=>inspectSelection(ir,new ApplicationGraph([modified]),file)).toThrow("differs");
});

test("all editable targets preserve reviewed input, result and action connections",async()=>{
  const {ir,choice}=await setup();
  const part=fragment();
  part.items.find(x=>x.id==="dex:menu")!.view!.widgets.push(
    {...button,type:"input",event:undefined,name:"Celsius"},{...button,text:"Convert"},
    {...button,type:"text",event:undefined,name:"Fahrenheit"});
  assertGraph(part);
  const graph=new ApplicationGraph([part]);
  const action={screen:"dex:menu",button:5,input:4,output:6,operation:"dex:fn"};
  for(const target of targets) {
    const selected=applyChoice({...choice,actions:[action]},{target});
    expect(selected.actions).toEqual([action]);
    const plan=planApplication(ir,graph,selected);
    expect(plan.model.screens[0]!.actions).toEqual([{button:5,input:4,output:6,operation:"dex:fn"}]);
    const files=generators[target].generate(plan.model,plan.applicationId);
    if (target==="flutter") {
      expect(files["lib/main.dart"]).toContain("action['operation']");
      expect(files["lib/operation.dart"]).toContain("toSigned(32)");
    } else if (target==="maui") {
      expect(files["App.cs"]).toContain("Calculations.Compute");
      expect(files["Calculations.cs"]).toContain("unchecked(");
    } else if (target==="react-native") {
      expect(files["App.js"]).toContain("rule(action.operation)");
      expect(files["operations.js"]).toContain("Math.imul");
    }
  }
});

test("every target exports a deterministic project with source-free evidence and a fixed template",async()=>{
  const {ir,graph,choice}=await setup();
  for(const target of targets) {
    const plan=planApplication(ir,graph,applyChoice(choice,{target}));
    const bytes=projectArchive(ir,plan);
    expect(bytes.readUInt32LE(0)).toEqual(0x04034b50);
    expect(bytes.equals(projectArchive(ir,plan))).toBeTrue();
    for(const entry of ["recovery-report.json","tests/check.mjs","models/catalog.json","dependencies.json","unresolved.json"])expect(bytes.includes(entry)).toBeTrue();
    expect(bytes.includes("sensitive source only")).toBeFalse();
    expect(bytes.includes("private bytes")).toBeFalse();
    if (generators[target].apk) {
      const payload=JSON.parse(compilerPayload(plan).toString());
      expect(payload.applicationId).toBe(plan.applicationId);
      expect(payload.model).toEqual(JSON.parse(JSON.stringify(plan.model)));
      expect(Object.keys(payload).sort()).toEqual(["applicationId","hash","model","runtime"]);
      expect(bytes.includes("RecoveredApp.java")).toBeTrue();
      expect(bytes.includes("assets/application.json")).toBeTrue();
      expect(bytes.includes("android.permission.INTERNET")).toBeFalse();
    } else expect(()=>compilerPayload(plan)).toThrow("Android");
    if (target==="web")expect(generators.web.generate(plan.model,plan.applicationId)["index.html"]).not.toContain("</script><img");
  }
});

test("the web renderer keeps labels and approved button images in data outside its fixed script",async()=>{
  const {ir,choice}=await setup();
  const f=fragment();
  const png="iVBORw0KGgoAAA==";
  f.items.push({kind:"resource",id:"dex:logo",proof,category:"Image",name:"logo.png",png,sha256:sha("logo")});
  f.items[1]!.view!.widgets.push({type:"image",name:"Logo",parent:0,site:"2",origin:"observed",resource:"logo.png"});
  const g=new ApplicationGraph([f]);
  const render=(assets:boolean)=>{
    const plan=planApplication(ir,g,applyChoice(choice,{target:"web",assets}));
    const html=projectFiles(ir,plan)["index.html"]!;
    const model=html.match(/id="application-model">"([a-zA-Z0-9+/=]+)"/)![1]!;
    const script=html.match(/<script>([\s\S]*?)<\/script>/)![1]!;
    expect(html).toContain("script-src 'sha256-"+Buffer.from(sha(script),"hex").toString("base64")+"'");
    expect(html).not.toContain("</script><img");
    expect(script).not.toMatch(/innerHTML|eval\(|OpenCommand|iVBORw0KGgoAAA==/);
    expect(script).toContain("picture(btn,w,");
    expect(JSON.parse(Buffer.from(model,"base64").toString())).toEqual(JSON.parse(JSON.stringify(plan.model)));
    expect(Boolean(plan.model.screens[0]!.controls[0]!.image)).toBe(assets);
    return script;
  };
  expect(render(true)).toBe(render(false));
});

test("export checks read actual project data and reject changed routes or button bindings on every target",async()=>{
  const {home,ir,choice,graph}=await setup();
  for (const target of targets) {
    const selected=applyChoice(choice,{target,routes:[{from:"dex:menu",to:"dex:details",label:"Review",control:0}]});
    const plan=planApplication(ir,graph,selected);
    const checked=compareScenarios(plan,{selection:selected,fingerprint:plan.fingerprint,
      cases:[{id:"dex:fn",input:20,expected:"68"}],routeChecks:[{from:"dex:menu",to:"dex:details"}]});
    expect(()=>projectFiles(ir,plan,{...checked,buildId:sha("other")})).toThrow("same build");
    const files=projectFiles(ir,plan,checked);
    const root=join(home,"trusted-"+target);
    const modelPath=Object.keys(files).find(x=>x.endsWith("application.json") || x==="index.html")!;
    const save=async(file:string,text:string)=>{
      const path=join(root,file);
      await mkdir(dirname(path),{recursive:true});
      await writeFile(path,text);
    };
    // Only run our own checker and the synthetic model, no project scripts.
    for (const path of [modelPath,"tests/flows.json","tests/check.mjs"]) await save(path,files[path]!);
    const check=()=>Bun.spawn([process.execPath,"tests/check.mjs"],{
      cwd:root,stdout:"ignore",stderr:"ignore",stdin:"ignore",
    }).exited;
    expect(await check()).toBe(0);
    const altered=structuredClone(plan.model);
    delete altered.screens[0]!.controls[0]!.navigate;
    await save(modelPath,generators[target].generate(altered,plan.applicationId)[modelPath]!);
    expect(await check()).not.toBe(0);
    altered.screens[0]!.routes=[];
    await save(modelPath,generators[target].generate(altered,plan.applicationId)[modelPath]!);
    expect(await check()).not.toBe(0);
  }
},15000);

test("expected values stay separate from internal checks, simulations and untested behavior",async()=>{
  const {plan,choice}=await setup();
  const base={selection:choice,fingerprint:plan.fingerprint,routeChecks:[{from:"dex:menu",to:"dex:details"}]};
  const cases=[{id:"dex:fn",input:25,expected:"77"},{id:"dex:fmt",input:42,expected:"42 %"}];
  const ok=compareScenarios(plan,{...base,cases});
  expect(ok.cases.map(c=>c.result)).toEqual(["verified","verified"]);
  expect(ok.coverage.operations.verified).toBe(2);
  expect(ok.routes[0]?.result).toBe("consistent");
  expect(ok.coverage.navigation.verified).toBe(0);
  expect(ok.coverage.screens.verified).toBe(0);
  expect(plan.coverage.operations.verified).toBe(0);
  const mismatch=compareScenarios(plan,{...base,cases:[...cases,{id:"dex:fn",input:0,expected:"31"}]});
  expect(mismatch.cases.at(-1)?.result).toBe("divergent");
  expect(mismatch.coverage.operations.verified).toBe(1);
  expect(()=>compareScenarios(plan,{...base,cases:[{...cases[0],id:"dex:menu"}]})).toThrow();
  expect(()=>compareScenarios(plan,{...base,cases,fingerprint:sha("other")})).toThrow();
  expect(evaluate({kind:"range",min:0,max:10},10)).toBe("true");
  expect(()=>evaluate({kind:"range",min:0,max:10},Infinity)).toThrow();
  expect(localReading(-40)).toBe("-40.0 °F");
  expect(()=>localReading(-280)).toThrow();
});

test("image comparisons identify changed areas with a fixed, bounded sample",()=>{
  const a=new Uint8ClampedArray(96*192*4);
  const b=a.slice();
  b[0]=24;
  b[1]=27;
  b[b.length-1]=255;
  const {count,grid}=difference(a,b);
  expect(count).toBe(2);
  expect(grid[0]).toBe(1);
  expect(grid[127]).toBe(1);
  expect(difference(a,a).count).toBe(0);
  expect(()=>difference(a,b.slice(1))).toThrow();
});

test("layout comparisons use relative bounds and separate missing elements from changed properties",()=>{
  const frame=layoutSchema.parse({version:1,width:100,height:100,items:[
    {kind:"View",bounds:[0,0,100,100]},
    {kind:"Button",key:"next",text:"Next",parent:0,bounds:[10,10,90,30],color:"#009900",enabled:true},
    {kind:"Text",text:"Result",parent:0,bounds:[10,31,90,45]}]});
  const same=layoutSchema.parse({...frame,width:200,height:200,
    items:frame.items.map(row=>({...row,bounds:row.bounds.map(n=>n*2)}))});
  expect(compareLayouts(frame,same).difference).toEqual([]);
  const other=layoutSchema.parse({...frame,items:[frame.items[0],
    {...frame.items[1],parent:undefined,bounds:[15,10,95,60],enabled:false,text:"Details",color:"#FF0000"},
    {kind:"Text",text:"Added",bounds:[20,40,50,80]}]});
  const diff=compareLayouts(frame,other);
  expect(diff).toMatchObject({matched:2,missing:1,added:1,measured:{color:1,fontSize:0}});
  expect(diff.difference[0]?.changes).toEqual(["text","position","size","parent","color","enabled"]);
  expect(layoutSchema.safeParse({...frame,items:[{...frame.items[1],parent:0}]}).success).toBeFalse();
  expect(layoutSchema.safeParse({...frame,items:[{...frame.items[0],bounds:[0,0,101,10]}]}).success).toBeFalse();
  expect(layoutSchema.safeParse({...frame,items:[...frame.items,frame.items[1]]}).success).toBeFalse();
});

test("dashboard binds previews, exports and validation to the saved build and reviewed selection",async()=>{
  let builds=0;
  let received="";
  const {home,mobile,choice,plan}=await setup(async data=>{
    received=data.toString();
    builds++;
    if (builds===2) throw new Error("sensitive source only");
    return bytes;
  });
  const workspace=Object.assign(new LocalWorkspace({home}),{mobile});
  const server=startDashboard({workspace,port:0});
  const base="http://127.0.0.1:"+server.port+"/api/mobile/"+buildId+"/";
  const get=(route:string)=>fetch(base+route);
  const post=(route:string,body:unknown,origin?:string)=>fetch(base+route,{method:"POST",
    headers:{"Content-Type":"application/json","X-OpenHack-Client":"dashboard",...(origin?{Origin:origin}:{})},body:JSON.stringify(body)});
  const route="reconstruction/plan";
  const build="reconstruction/build";
  const reviewed={selection:choice,fingerprint:plan.fingerprint};
  const apk={...reviewed,format:"apk",partialAccepted:true};
  try {
    expect((await get("preview?id=dex:menu&revision="+sha("x"))).status).toBe(409);
    expect((await get("preview?id=dex:menu&revision="+choice.revision)).status).toBe(200);
    expect((await (await get("artifacts?available=view&q=reading&limit=1")).json()).items[0].id).toBe("dex:panel");
    expect((await (await get("screens?q=menu%20page")).json()).total).toBe(1);
    expect((await (await get("screens?q=OpenCommand")).json()).total).toBe(1);
    expect((await post(build,apk)).status).toBe(409);
    expect((await post(route,choice,"https://other.invalid")).status).toBe(403);
    expect((await post(route,{...choice,screens:["dex:none"]})).status).toBe(400);
    expect((await post(route,choice)).status).toBe(200);
    expect((await(await get(route)).json()).plan.fingerprint).toBe(plan.fingerprint);
    expect((await post(build,{...apk,partialAccepted:false})).status).toBe(400);
    expect((await post(build,{...apk,fingerprint:sha("stale")})).status).toBe(409);
    expect((await post(build,{...apk,gradle:"execute"})).status).toBe(400);
    expect((await post(build,{...apk,selection:{...choice,assets:true}})).status).toBe(409);
    expect((await post("validation",{...reviewed,cases:[{id:"dex:fn",input:25,expected:"77"}],routeChecks:[]})).status).toBe(200);
    const report=await(await get("report")).json();
    expect(report.coverage.operations.verified).toBe(1);
    expect(JSON.stringify(report)).not.toContain("sensitive source only");
    const portability="reconstruction/selection";
    const file=await (await get(portability)).json();
    expect(file.cases[0].expected).toBe("77");
    expect(file.cases[0].result).toBeUndefined();
    expect((await post(portability,file,"https://other.invalid")).status).toBe(403);
    expect((await post(portability,{...file,installOnEmulator:true})).status).toBe(400);
    expect((await post(portability,{...file,buildId:sha("unrelated")})).status).toBe(400);
    const staged=await post(portability,{...file,cases:[{...file.cases[0],expected:"0"}]});
    expect(staged.status).toBe(200);
    expect((await staged.json()).checks.cases[0].expected).toBe("0");
    expect((await(await get("report")).json()).validation.cases[0].expected).toBe("77");
    expect(builds).toBe(0);
    const project=await post(build,{...apk,format:"project"});
    expect(project.headers.get("Content-Type")).toBe("application/zip");
    expect(Buffer.from(await project.arrayBuffer()).includes("recovery-report.json")).toBeTrue();
    expect(builds).toBe(0);
    const response=await post(build,apk);
    expect(response.headers.get("X-OpenHack-Plan")).toBe(plan.fingerprint);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
    expect(JSON.parse(received).applicationId).toBe(plan.applicationId);
    expect(received).not.toContain("sensitive source only");
    const failure=await post(build,apk);
    expect(failure.status).toBe(503);
    expect(await failure.text()).not.toContain("sensitive source only");
    expect((await post(route,{...choice,target:"java"})).status).toBe(200);
    expect((await post(build,apk)).status).toBe(409);
    expect((await(await get("coverage")).json()).coverage.operations.verified).toBe(0);
  } finally {server.stop(true);}
});

test("a single-use SDK session checks the signed output and plan, enforces consent, excludes mobile tasks and stores only metrics",async()=>{
  let builds=0;
  const {home,mobile,choice,plan}=await setup(async()=>{builds++;return bytes;});
  const workspace=Object.assign(new LocalWorkspace({home}),{mobile});
  const server=startDashboard({workspace,port:0});
  const url="http://127.0.0.1:"+server.port+"/api/mobile/";
  const base=url+buildId+"/";
  const headers={"Content-Type":"application/json","X-OpenHack-Client":"dashboard"};
  const post=(route:string,data:unknown,extra:Record<string,string>={})=>fetch(route,{method:"POST",
    headers:{...headers,...extra},body:JSON.stringify(data)});
  const token=sha("temporary emulator client");
  const poll={action:"poll",name:"OH_Mobile_Test",sdk:28};
  const command=(message:unknown,key=token)=>post(url+"lab",message,{"X-OpenHack-Lab":key});
  const path=base+"validation/android";
  const status=async()=>await (await fetch(path)).json();
  const reviewed={selection:choice,fingerprint:plan.fingerprint};
  const request={...reviewed,partialAccepted:true,installOnEmulator:true,testFlow:true,testValue:true};
  const check=(name:string,id:string|null=null)=>({check:name,id,result:"passed"});
  try {
    expect((await post(base+"reconstruction/plan",choice)).status).toBe(200);
    expect((await post(url+"lab",poll)).status).toBe(403);
    expect((await post(url+"lab",poll,{"X-OpenHack-Lab":token,Origin:url.split("/api/")[0]!})).status).toBe(403);
    expect((await command({...poll,name:"physical"})).status).toBe(400);
    expect((await command(poll)).status).toBe(200);
    expect((await command(poll,sha("stranger"))).status).toBe(409);
    const idle=await status();
    expect(JSON.stringify(idle)).not.toContain(token);
    const input={...request,session:idle.peer.session};
    expect((await post(path,{...input,installOnEmulator:false})).status).toBe(400);
    expect((await post(path,{...input,apk:"untrusted.apk"})).status).toBe(400);
    expect((await post(path,input)).status).toBe(400);
    expect((await post(base+"validation",{...reviewed,cases:[{id:"dex:bad",input:5,expected:"5.0 kg"},
      {id:"dex:bad",input:-20,expected:"-20.0 kg"},{id:"dex:bad",input:5,expected:"5.0 kg"},
      {id:"dex:bad",input:3.5,expected:"3.5 kg"},{id:"dex:bad",input:7,expected:"-1.0 kg"}],
      routeChecks:[{from:"dex:menu",to:"dex:details"}]})).status).toBe(200);
    expect((await post(path,{...input,session:crypto.randomUUID()})).status).toBe(409);
    expect(builds).toBe(0);
    const first=await post(path,input);
    expect(Buffer.from(await first.arrayBuffer())).toEqual(bytes);
    const task=await(await command(poll)).json();
    expect(task.flow).toEqual([1,2]);
    expect(task.example).toEqual(["5","5.0 kg"]);
    expect(task.additional).toEqual([["-20","-20.0 kg"]]);
    expect(task.apk).toBe(sha(bytes));
    const job=task.job;
    expect((await status()).active).toBeTrue();
    expect((await post(path,input)).status).toBe(409);
    expect((await post(base+"analysis",{readers:["inventory"]})).status).toBe(409);
    expect((await command({job,action:"apk"},sha("different"))).status).toBe(409);
    const payload=await command({job,action:"project"});
    const bundle=Buffer.from(await payload.arrayBuffer());
    expect(bundle.includes("assets/application.json")).toBeTrue();
    expect(bundle.includes("build.gradle")).toBeFalse();
    expect(bundle.includes("sensitive source only")).toBeFalse();
    expect(Buffer.from(await(await command({job,action:"apk"})).arrayBuffer())).toEqual(bytes);
    const checks=[check("start","dex:menu"),check("open-screen","dex:details"),check("navigate","dex:menu>dex:details"),
      check("back","dex:menu"),check("flow-link","dex:menu>dex:details"),check("expected-rule","dex:bad"),
      check("expected-rule","dex:bad"),check("offline-error"),check("simulated-conversion"),check("report"),check("sample-details"),
      check("local-storage"),check("still-running")];
    const captures=["home","screen-1","flow-end","rule","rule-2","simulation","report","details"].map(name=>({name,sha256:sha(name)}));
    const report={schema:1,apk:sha(bytes),identity:plan.applicationId,fingerprint:plan.fingerprint,
      checks,flow:choice.screens,ruleInputs:[5,-20],captures,sdk:28,launchMs:400};
    for (const {check} of checks) expect((await command({job,action:"step",check})).status).toBe(200);
    expect((await command({job,action:"finish",report})).status).toBe(200);
    expect((await command({job,action:"apk"})).status).toBe(409);
    const complete=await status();
    expect(complete.active).toBeFalse();
    expect(complete.peer).toBeUndefined();
    expect(complete.job.state).toBe("completed");
    const result=await(await fetch(base+"report")).json();
    expect(result.device.report).toEqual(report);
    expect(result.coverage.navigation.verified).toBe(0);
    expect(result.device.coverage).toEqual({
      screens:{exercised:2,available:2},transitions:{exercised:1,available:1},
      rules:{exercised:1,available:3},screenRules:{exercised:0,available:0},paths:[choice.screens],
    });
    expect((await(await fetch(base+"coverage")).json()).emulator).toEqual(result.device.coverage);
    expect((await post(path,input)).status).toBe(409);
    for(const failure of ["order","skipped","wrong capture","wrong id","wrong inputs"]) {
      await command(poll);
      const retry={...input,session:(await status()).peer.session};
      expect((await post(path,retry)).status).toBe(200);
      const attempt=(await(await command(poll)).json()).job;
      if (failure==="order") {
        expect((await command({job:attempt,action:"step",check:"still-running"})).status).toBe(400);
      } else {
        const invalid=structuredClone(report);
        if(failure==="skipped") invalid.checks.pop();
        if(failure==="wrong capture") invalid.captures[1]!.name="home";
        if(failure==="wrong id") invalid.checks[1]!.id="dex:menu";
        if(failure==="wrong inputs") invalid.ruleInputs[1]=99;
        for(const {check} of invalid.checks) expect((await command({job:attempt,action:"step",check})).status).toBe(200);
        expect((await command({job:attempt,action:"finish",report:invalid})).status).toBe(400);
      }
      expect((await status()).job.state).toBe("failed");
      expect((await(await fetch(base+"report")).json()).device.report).toEqual(report);
    }
    await command(poll);
    const second={...input,session:(await status()).peer.session};
    expect((await post(path,second)).status).toBe(200);
    const cancelled=(await status()).job.id;
    expect((await post(path+"/cancel",{job})).status).toBe(409);
    expect((await post(path+"/cancel",{job:cancelled})).status).toBe(200);
    expect((await status()).job.state).toBe("cancelled");
    expect((await command({job:cancelled,action:"project"})).status).toBe(409);
    await mobile.remove(buildId);
    expect(await mobile.analysis.store.manifest(buildId)).toBeUndefined();
  } finally {server.stop(true);}
});

test("device receipts never transfer between plans and idle clients expire",async()=>{
  const {plan}=await setup();
  const report=deviceReport.parse({schema:1,apk:sha(bytes),identity:plan.applicationId,fingerprint:plan.fingerprint,
    checks:[{check:"start",id:"dex:menu",result:"passed"},{check:"still-running",id:null,result:"passed"}],
    captures:[{name:"home",sha256:sha("capture")}],sdk:28,launchMs:null});
  expect(matchesPlan(report,plan)).toBeTrue();
  expect(matchesPlan({...report,fingerprint:sha("other")},plan)).toBeFalse();
  expect(matchesPlan({...report,flow:["dex:menu","dex:details"]},plan)).toBeFalse();
  expect(matchesPlan({...report,checks:[report.checks[0]!,{id:"dex:unknown",check:"open-screen",result:"passed"},report.checks[1]!]},plan)).toBeFalse();
  expect(deviceReport.safeParse({...report,captures:[{name:"../remote",sha256:sha("any")}]}).success).toBeFalse();
  let time=100;
  const lab=new DeviceLab(()=>time);
  const req=new Request("http://127.0.0.1:60123/api/mobile/lab",{headers:{"X-OpenHack-Lab":sha("transient")}});
  await lab.exchange(req,{action:"poll",name:"OH_Mobile_Test",sdk:28},new Headers());
  const session=lab.status(buildId).peer!.session;
  time+=16000;
  expect(()=>lab.ready(session)).toThrow();
});
