import { useEffect, useRef, useState } from "react";
import type { Edge } from "../../../../src/shared/mobile/application-ir";
import type { DeviceRun } from "../../../../src/shared/mobile/device";
import { names, targets, titleOf, type Plan, type Selection, type Target } from "../../../../src/shared/mobile/reconstruction";
import { ApiError, errorMessage } from "../../api";
import { Button } from "../../components/controls/Button";
import { Input } from "../../components/controls/Input";
import { Select } from "../../components/controls/Select";
import { ArrowLeft, ArrowRight, CheckCircle2, File, Play, Plus, X } from "../../components/nucleo-icons";
import { ErrorBanner } from "../../components/ui";
import { ScreenPreview, type PreviewData } from "./ScreenPreview";
import { ControlActions, SimulationPanel, type DemoState } from "./ControlActions";
import { SelectionFilePanel } from "./SelectionFilePanel";
import { CheckOption, isAndroid, Pages, Remote, saveFile, useRemote, useStudio } from "./studio";

function useScreens() {
  const {choice,labels}=useStudio();
  return choice.screens.map(id=>({value:id,label:titleOf(labels[id]??id)}));
}
function EntrySelector() {
  const options=useScreens();
  const {choice,revise}=useStudio();
  if (!options.length) return null;
  return <Select aria-label="Initial screen" prefix="Start" value={options[0]!.value} options={options}
    onValueChange={v=>revise({screens:[v,...choice.screens.filter(s=>s!==v)]})}/>;
}

type Transitions={edges:(Edge & {fromName:string;toName:string})[];total:number};
export function Navigation() {
  const {choice,revise,path,ir,go}=useStudio();
  const options=useScreens();
  const [offset,setOffset]=useState(0);
  const links=useRemote<Transitions>(path+"/navigation?revision="+ir.revision+"&limit=24&offset="+offset);
  const [from,start]=useState(choice.screens[0]??"");
  const [to,end]=useState(choice.screens[1]??"");
  const [label,rename]=useState("");
  const [control,bind]=useState("");
  const [editing,edit]=useState<number>();
  const preview=useRemote<PreviewData>(from && options.length>=2?path+"/preview?revision="+ir.revision+"&id="+encodeURIComponent(from):undefined);
  const buttons=preview.data?.controls.flatMap((w,i)=>w.type==="button"?[{value:String(i),label:(i+1)+" · "+(w.display??w.text??w.event??w.name)}]:[])??[];
  const names=new Map(options.map(o=>[o.value,o.label]));
  const valid=from && to && from!==to && label.trim() &&
    !(control && choice.actions?.some(a=>a.screen===from && a.button===Number(control))) &&
    !choice.routes.some((r,i)=>i!==editing && r.from===from && (r.label===label.trim() || (control!=="" && r.control===Number(control)))) &&
    (editing!==undefined || choice.routes.length<100);
  return <div className="studio-stack">
    <div className="mobile-row"><h2>Navigation</h2>
      <div className="actions"><Button className="button" onClick={()=>go("Screens")}>Choose screens</Button>
        <Button className="button primary" onClick={()=>go("Reconstruction")}>Review selection</Button></div></div>
    <div className="studio-panel studio-stack">
      <div className="mobile-row">
        <CheckOption label="Include transitions" checked={choice.navigation} change={v=>revise({navigation:v})}/>
        <EntrySelector/>
      </div>
      <p className="muted">The screen picker and back stack are local additions. The first screen opens on launch. Removing a screen also removes its manual transitions.</p>
      {choice.navigation && <>
        <strong>Project transitions · edited by you</strong>
        {choice.routes.map((e,i)=><div className="studio-route" key={i}>
          <div>{names.get(e.from)} <ArrowRight size={13}/> <strong>{e.label}</strong> <ArrowRight size={13}/> {names.get(e.to)}</div>
          <div className="actions">
            <Button className="button" onClick={()=>{start(e.from);end(e.to);rename(e.label);bind(String(e.control??""));edit(i);}}>Edit</Button>
            <Button className="button" aria-label={"Remove "+e.label} disabled={editing!==undefined} onClick={()=>revise({routes:choice.routes.filter(r=>r!==e)})}><X size={12}/></Button>
          </div>
        </div>)}
        {options.length<2?<p className="muted">Select two or more views to create a route.</p>:
          <div className="studio-actions">
            <Select prefix="From" aria-label="Route start" options={options} value={from} onValueChange={v=>{start(v);bind("");}}/>
            <ArrowRight size={14}/>
            <Select prefix="To" aria-label="Route destination" options={options} value={to} onValueChange={end}/>
            {!!buttons.length && <Select aria-label="Route button" options={[{value:"",label:"New route button"},...buttons]} value={control} onValueChange={bind}/>}
            <Input placeholder="Button label" aria-label="Route label" value={label} maxLength={64} onChange={e=>rename(e.target.value)}/>
            <Button className="button" disabled={!valid} onClick={()=>{
              const route={from,to,label:label.trim(),control:control===""?undefined:Number(control)};
              revise({routes:editing===undefined?[...choice.routes,route]:choice.routes.map((e,i)=>i===editing?route:e)});
              const next=choice.screens[choice.screens.indexOf(to)+1]??choice.screens[0]!;
              start(to);end(next);rename("");bind("");edit(undefined);
            }}><Plus size={12}/>{editing===undefined?"Add route":"Save route"}</Button>
            {editing!==undefined && <Button className="button" onClick={()=>{edit(undefined);rename("");bind("");}}>Cancel edit</Button>}
          </div>}
      </>}
    </div>
    <Remote result={links}>{({edges,total})=><>
      <h2>Analysis evidence · {total}</h2>
      {!total && <p className="muted">No explicit transitions identified. Constructing a view alone does not establish navigation.</p>}
      {edges.map((e,i)=>{
        const included=names.has(e.from)&&names.has(e.to);
        const omit=choice.omit.find(o=>o.from===e.from&&o.to===e.to);
        return <div key={i} className="studio-route">
          <div>
            <Button className="studio-text" onClick={()=>go("Screens",e.from)}>{titleOf(e.fromName)}</Button> <ArrowRight size={12}/>
            {" "}<Button className="studio-text" onClick={()=>go("Screens",e.to)}>{titleOf(e.toName)}</Button>
            <code className="muted">{e.proof.origin} · {e.proof.site}{e.control!==undefined?" · "+(e.label??"Linked button"):""}</code>
          </div>
          {included && choice.navigation?<CheckOption label="Use route" checked={!omit} disabled={!omit && choice.omit.length>=100}
            change={v=>revise({omit:v?choice.omit.filter(o=>o!==omit):[...choice.omit,{from:e.from,to:e.to}]})}/>:
            <Button className="button" disabled={new Set([...choice.screens,e.from,e.to]).size>96}
              onClick={()=>revise({screens:[...new Set([...choice.screens,e.from,e.to])],navigation:true},{[e.from]:e.fromName,[e.to]:e.toName})}>Include both screens</Button>}
        </div>;
      })}
      <Pages offset={offset} total={total} limit={24} change={setOffset}/>
    </>}</Remote>
  </div>;
}

export function ProjectPreview({plan}:{plan:Plan}) {
  const pages=plan.model.screens;
  const [simulation,changeSimulation]=useState<DemoState>({online:true,values:[]});
  const [history,set]=useState([pages[0]!.id]);
  const current=pages.find(s=>s.id===history.at(-1))??pages[0]!;
  const go=(id:string)=>set([...history.slice(-48),id]);
  return <div className="studio-stack">
    <div className="studio-actions">
      <Button className="button" aria-label="Preview back" disabled={history.length<=1} onClick={()=>set(history.slice(0,-1))}><ArrowLeft size={13}/></Button>
      <Select aria-label="Preview screen" value={current.id} options={pages.map(s=>({value:s.id,label:s.title}))} onValueChange={go}/>
    </div>
    <ScreenPreview key={current.id} screen={current} images={plan.model.images} rules={plan.model.rules} go={go}/>
    {current.panel && <SimulationPanel key={"demo"+current.id} section={current.panel} state={simulation} change={changeSimulation}
      rule={plan.model.rules.find(r=>r.id===plan.model.sampleRule)}/>}
    <p className="muted">Approximate layout · {current.controls.length} controls · {current.routes.length} routes</p>
  </div>;
}

export async function downloadProject(plan:Plan,choice:Selection,format:"project"|"apk",signal:AbortSignal,
  device?:Pick<DeviceRun,"session"|"testFlow"|"testValue">) {
  const res=await fetch("/api/mobile/"+plan.buildId+(device?"/validation/android":"/reconstruction/build"),{
    method:"POST",cache:"no-store",headers:{"X-OpenHack-Client":"dashboard","Content-Type":"application/json"},
    signal:AbortSignal.any([signal,AbortSignal.timeout(320000)]),
    body:JSON.stringify({selection:choice,fingerprint:plan.fingerprint,partialAccepted:true,...(device?{...device,installOnEmulator:true}:{format})}),
  });
  if (!res.ok) {
    const data=await res.json().catch(()=>({}));
    throw new ApiError(typeof data?.error==="string"?data.error:"Export failed.",res.status);
  }
  const bytes=await res.blob();
  const apk=format==="apk";
  if (!bytes.size || res.headers.get("X-OpenHack-Plan")!==plan.fingerprint ||
    bytes.type!==(apk?"application/vnd.android.package-archive":"application/zip")) throw new Error("Unrecognized output.");
  signal.throwIfAborted();
  saveFile((device?"openhack-device-":"openhack-app-")+plan.buildId.slice(0,12)+"-"+plan.target+(apk?".apk":".zip"),bytes);
}

function Delivery({plan}:{plan:Plan}) {
  const {choice,lock,go,validation,busy}=useStudio();
  const [accepted,tick]=useState(false);
  const [format,start]=useState<string>();
  const [notice,set]=useState("");
  const [error,warn]=useState<string|null>(null);
  const cancel=useRef<AbortController|null>(null);
  useEffect(()=>()=>cancel.current?.abort(),[]);
  async function build(kind:"apk"|"project") {
    if (!accepted || format || !plan || busy) return;
    start(kind);lock(true);set("");warn(null);
    const ctrl=new AbortController();
    cancel.current=ctrl;
    try {
      await downloadProject(plan,choice,kind,ctrl.signal);
      set(kind==="apk"?"Signed test APK downloaded. Device checks are separate.":"Editable project downloaded.");
    } catch(e) { if (ctrl.signal.aborted) set("Export cancelled.");else warn(errorMessage(e)); }
    finally { start(undefined);lock(false);cancel.current=null; }
  }
  return <section className="studio-panel studio-stack">
    <strong>3 · Review the partial reconstruction</strong>
    <div className="studio-review">
      <div className="studio-stack">
        <h2>{names[plan.target]}</h2>
        <span>{plan.model.screens.length} {plan.model.screens.length===1?"view":"views"} · {plan.model.rules.length} {plan.model.rules.length===1?"rule":"rules"} · {plan.models.length} model descriptions · {Object.keys(plan.model.images).length} images</span>
        <code>{plan.applicationId}</code>
        <div className="studio-gaps">{plan.gaps.map(gap=><p key={gap}>{gap}</p>)}</div>
        <p className="muted">{validation?.cases.length ? validation.coverage.operations.verified+(validation.coverage.operations.verified===1?" rule":" rules")+" matched supplied cases.":"No value checks for this plan."}</p>
        <div className="actions"><Button disabled={busy} className="button" onClick={()=>go("Validation")}>Validate project</Button>
          <Button disabled={busy} className="button" onClick={()=>go("Reports")}>Coverage report</Button></div>
      </div>
      <ProjectPreview plan={plan}/>
    </div>
    <strong>4 · Generate and build</strong>
    <CheckOption label="I reviewed the gaps and may reuse the selected material in a partial app." checked={accepted} change={tick} disabled={busy}/>
    <div className="actions">
      {format?<><span role="status">{format==="apk"?"Validating the model, packaging and signing locally…":"Generating and checking the project…"}</span>
        <Button className="button" onClick={()=>cancel.current?.abort()}>Cancel build</Button></>:<>
        <Button className="button" disabled={!accepted || busy} onClick={()=>void build("project")}><File size={13}/>Export project</Button>
        {isAndroid(choice.target) && <Button className="button primary" disabled={!accepted || busy} onClick={()=>void build("apk")}><Play size={13}/>Build test APK</Button>}
      </>}
    </div>
    <p className="muted">{isAndroid(choice.target)?"An offline worker uses the precompiled OpenHack runtime with a disposable signing key. The APK opens the selected start screen.":"This target supports project export. Choose a Kotlin or Java target to build a test APK here."}</p>
    {notice && <span role="status"><CheckCircle2 size={13}/> {notice}</span>}
    <ErrorBanner message={error}/>
  </section>;
}
export function Reconstruction() {
  const {choice,revise,labels,toggle,go,plan,review,busy}=useStudio();
  const canBuild=isAndroid(choice.target);
  const screens=useScreens();
  return <div className="studio-stack">
    <div className="mobile-row">
      <h2>Reconstructed app</h2><span className="muted">Selections are saved locally when you review the plan.</span>
    </div>
    <SelectionFilePanel/>
    <div className="studio-panel studio-stack">
      <strong>1 · Choose a target</strong>
      <Select aria-label="Target framework" value={choice.target} disabled={busy} onValueChange={v=>revise({target:v as Target})}
        options={targets.map(k=>({value:k,label:names[k],detail:isAndroid(k)?"Project + APK":"Project preview"}))}/>
      <strong>2 · Choose screens and modules</strong>
      <div className="studio-actions">
        <Button className="button" disabled={busy} onClick={()=>go("Screens")}><Plus size={12}/>Choose screens</Button>
        <Button className="button" disabled={busy} onClick={()=>go("Business logic")}><Plus size={12}/>Choose rules</Button>
        <Button className="button" disabled={busy} onClick={()=>go("Navigation")}>Edit navigation</Button>
      </div>
      {!screens.length && <p className="mobile-note">Add a screen or layout to begin. If none are available, check the analysis readers under Overview.</p>}
      <div className="studio-chips">
        {screens.map(s=><Button key={s.value} disabled={busy} className="studio-chip" aria-label={"Remove "+s.label} onClick={()=>toggle({id:s.value,name:labels[s.value]!},"screens")}>{s.label}<X size={12}/></Button>)}
        {choice.operations.map(id=><Button key={id} disabled={busy} className="studio-chip" aria-label={"Remove "+labels[id]}
          onClick={()=>toggle({id,name:labels[id]!},"operations")}>{titleOf(labels[id]??id)} · rule <X size={12}/></Button>)}
      </div>
      <EntrySelector/>
      <div className="studio-checks">
        <CheckOption label="Navigation" disabled={busy} checked={choice.navigation} change={v=>revise({navigation:v})}/>
        <CheckOption label="Reuse authorized image thumbnails" disabled={busy} checked={choice.assets} change={v=>revise({assets:v})}/>
        <CheckOption label="Data model catalog in project ZIP" disabled={busy} checked={choice.models} change={v=>revise({models:v})}/>
        <CheckOption label="Simulated measurements" disabled={busy} checked={choice.simulation} change={v=>revise({simulation:v})}/>
        <CheckOption label="Keep local measurement history" checked={choice.persistence} disabled={busy || !choice.simulation || !canBuild} change={v=>revise({persistence:v})}/>
      </div>
      {choice.simulation && <p className="mobile-note">Simulated data uses a local temperature example. No device, account or remote service is contacted.</p>}
      {canBuild && choice.simulation && choice.operations.length>0 && <div className="studio-stack">
        <strong>Apply a rule to simulated samples</strong>
        <Select aria-label="Sample transformation" value={choice.sampleRule??""} disabled={busy}
          onValueChange={v=>revise({sampleRule:v||undefined})}
          options={[{label:"No extra transformation",value:""},...choice.operations.map(id=>({value:id,label:titleOf(labels[id]??id)}))]}/>
        <p className="muted">This manual connection displays the selected rule’s output alongside the synthetic reading. It does not change the raw value or reproduce the original sensor pipeline.</p>
      </div>}
      <ControlActions screens={screens}/>
      {!plan && <div className="actions"><Button className="button primary" disabled={!screens.length||busy} onClick={()=>void review()}>Generate plan <ArrowRight size={13}/></Button></div>}
    </div>
    {plan && <Delivery key={plan.fingerprint} plan={plan}/>}
  </div>;
}
