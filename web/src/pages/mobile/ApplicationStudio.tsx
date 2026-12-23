import { useCallback, useEffect, useRef, useState } from "react";
import type { AndroidBuild, BuildSummary } from "../../../../src/shared/android-artifacts";
import { totals, type AnalysisJob, type ApplicationIR } from "../../../../src/shared/mobile/application-ir";
import type { ImportedSelection, Selection, ValidationReport } from "../../../../src/shared/mobile/reconstruction";
import { ApiError, errorMessage, request } from "../../api";
import { Button } from "../../components/controls/Button";
import { ArrowUp, CheckCircle2, ChevronRight, Play } from "../../components/nucleo-icons";
import { ErrorBanner, Loading } from "../../components/ui";
import { releasePackage, uploadSymbols } from "../mobile-upload";
import { ArtifactExplorer } from "./ArtifactExplorer";
import { Navigation, Reconstruction } from "./Reconstruction";
import { Reports, Validation } from "./Validation";
import { applyChoice, CheckOption, emptySelection, readerNames, StudioContext, tabs, type SavedProject, type Studio, type Tab } from "./studio";
import "./studio.css";

type Props={ build:AndroidBuild; baselines:BuildSummary[]; busy:boolean; upload?:string;
  track:(active:boolean,expired?:boolean)=>void; attach:()=>void; showInventory:()=>void };
type State={ir:ApplicationIR|null; job?:AnalysisJob; readers:string[]};
const running=(job?:AnalysisJob)=>job?.status==="running" || job?.status==="pending";

export function ApplicationStudio({build,baselines,busy,upload,track,attach,showInventory}:Props) {
  const path="/mobile/"+build.id;
  const [state,setState]=useState<State>();
  const [job,setJob]=useState<AnalysisJob>();
  const [error,setError]=useState<string|null>(null);
  const [tab,setTab]=useState<Tab>("Overview");
  const [record,setRecord]=useState<string>();
  const [locked,lock]=useState(false);
  const [source,setSource]=useState(false);
  const [confirmRemoval,setConfirmRemoval]=useState(false);
  const [force,setForce]=useState(false);
  const [readers,select]=useState<string[]>();
  const [symbols,attachSymbols]=useState<File>();
  const [uploading,setUploading]=useState<number>();
  const action=useRef<AbortController|null>(null);
  const [saved,save]=useState<SavedProject>({});
  const [choice,choose]=useState<Selection>();
  const [pendingChecks,setPendingChecks]=useState<ImportedSelection["checks"]>();
  const [labels,setLabels]=useState<Record<string,string>>({});
  const heading=useRef<HTMLDivElement>(null);
  const ir=state?.ir;
  const active=running(job)||uploading!==undefined;

  const reload=useCallback(async(signal:AbortSignal)=>{
    const data=await request<State>(path+"/analysis",{signal});
    if (signal.aborted) return;
    if (data.job) setJob(data.job);
    if (data.ir && !data.job) {
      const current=await request<SavedProject>(path+"/reconstruction/plan",{signal,timeoutMs:90000});
      if (signal.aborted) return;
      save(current);
      setPendingChecks(undefined);
      choose(current.selection??emptySelection(data.ir));
      setLabels(Object.fromEntries(current.plan?.evidence.map(e=>[e.id,e.name])??[]));
    }
    setState(data);
  },[path]);
  useEffect(()=>{
    const controller=new AbortController();
    void reload(controller.signal).catch(e=>{ if (!controller.signal.aborted) setError(errorMessage(e)); });
    return ()=>{controller.abort();action.current?.abort();};
  },[reload,build]);
  useEffect(()=>{
    if (!job || !running(job)) return;
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    async function poll() {
      const signal=controller.signal;
      try {
        const updated=await request<AnalysisJob>("/mobile/jobs/"+job!.id,{signal});
        if(signal.aborted) return;
        if (running(updated)) { setJob(updated); return; }
        await reload(signal);
        if (!signal.aborted) {
          setJob(updated);
          track(false,updated.status==="cancelled");
          attachSymbols(undefined);
          setForce(false);
        }
      } catch(e) {
        if (signal.aborted) return;
        setError(errorMessage(e));
        setJob(undefined);
        track(false,true);
      }
    }
    timer=setTimeout(()=>void poll(),650);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[job,reload,track]);
  useEffect(()=>{
    if (active) track(true);
  },[active,track]);
  useEffect(()=>()=>{track(false);},[track]);
  useEffect(()=>{ if (!upload) attachSymbols(undefined); },[upload]);

  function go(target:Tab,id?:string) {
    setRecord(id);setTab(target);setError(null);
    if (heading.current && heading.current.getBoundingClientRect().top<40) heading.current.scrollIntoView({block:"start"});
  }
  async function analyze(only?:string[]) {
    if (busy || active || locked) return;
    const controller=new AbortController();
    action.current=controller;
    const signal=controller.signal;
    let aux:string|undefined;
    setError(null);
    setUploading(0);
    try {
      const selected=only??readers;
      if (symbols && upload && (!selected || selected.includes("flutter"))) {
        aux=await uploadSymbols(symbols,signal,p=>{if(p.stage==="upload")setUploading(Math.floor(p.received/p.total*100));});
      }
      const result=await request<AnalysisJob>(path+"/analysis",{method:"POST",signal,
        body:JSON.stringify({upload,source:!!upload&&source,force:!!upload&&force,readers:selected,symbols:aux})});
      aux=undefined;
      setJob(result);
      if (!running(result)) {await reload(signal);track(false);}
    } catch (e) {
      if (!signal.aborted) setError(errorMessage(e));
      track(false,e instanceof ApiError && e.status===410);
    } finally {
      if (aux) void releasePackage(aux);
      setUploading(undefined);
      action.current=null;
    }
  }
  async function cancel() {
    action.current?.abort();
    if (job && running(job)) try {await request("/mobile/jobs/"+job.id+"/cancel",{method:"POST",body:"{}"});}
    catch(e){setError(errorMessage(e));}
  }
  async function removePreviews(){
    if(!ir||busy||active||locked||!confirmRemoval) return;
    lock(true);setError(null);
    const controller=new AbortController();
    action.current=controller;
    try{
      await request(path+"/source",{method:"POST",body:JSON.stringify({removePreviews:true,revision:ir.revision}),
        signal:controller.signal,timeoutMs:90000});
      setSource(false);
      setConfirmRemoval(false);
      await reload(controller.signal);
    }catch(e){if(!controller.signal.aborted)setError(errorMessage(e));}
    finally{lock(false);}
  }
  async function review() {
    if (!choice || !choice.screens.length || locked) return;
    lock(true);setError(null);
    try {
      const result=await request<SavedProject>(path+"/reconstruction/plan",{method:"POST",body:JSON.stringify(choice),timeoutMs:90000});
      save(result);
      if (pendingChecks && result.plan) {
        const {validation}=await request<{validation:ValidationReport}>(path+"/validation",{
          method:"POST",timeoutMs:90000,
          body:JSON.stringify({...pendingChecks,selection:choice,fingerprint:result.plan.fingerprint}),
        });
        save({...result,validation});
        setPendingChecks(undefined);
      }
    } catch(e){ setError(errorMessage(e)); }
    finally {lock(false);}
  }
  function revise(update:Partial<Selection>,names?:Record<string,string>) {
    if(!choice) return;
    setPendingChecks(undefined);
    choose(applyChoice(choice,update));
    if(names)setLabels(prev=>({...prev,...names}));
    save({});setError(null);
  }
  function loadSelection(candidate:ImportedSelection) {
    if(!ir || candidate.selection.revision!==ir.revision) {
      setError("The analysis changed. Import the selection again.");
      return;
    }
    choose(candidate.selection);
    setLabels(candidate.labels);
    setPendingChecks(candidate.checks.cases.length || candidate.checks.routeChecks.length ? candidate.checks : undefined);
    save({});
    setError(null);
  }
  const toggle:Studio["toggle"]=(item,key)=>{
    if (!choice) return;
    const values=choice[key];
    revise({[key]:values.includes(item.id)?values.filter(id=>id!==item.id):[...values,item.id]},{[item.id]:item.name});
  };
  const ctx:Studio|undefined=ir && choice && choice.revision===ir.revision ? {
    path,ir,build,baselines,go,choice,revise,review,labels,plan:saved.plan,validation:saved.validation,loadSelection,pendingChecks,
    toggle,validate:validation=>save(s=>({...s,validation})),busy:busy||active||locked,lock,
  } : undefined;
  const count=ir?totals(ir):undefined;
  const done=job?.stages.filter(s=>s.status!=="pending" && s.status!=="running").length??0;
  const apk=build.inventory;
  const unavailable=active||busy||locked;
  return <section className="studio" aria-label="Application recovery">
    <div ref={heading} className="mobile-row studio-heading">
      <div><h2>{apk.packageName}</h2><span className="muted">{apk.versionName??apk.versionCode} · {apk.format.toUpperCase()} · {build.id.slice(0,12)} · {upload?"Files attached":"Saved inventory"}</span></div>
      {ctx && <div className="actions">
        <Button className="button" disabled={unavailable} onClick={()=>go("Screens")}>Explore screens</Button>
        <Button className="button primary" disabled={unavailable} onClick={()=>go("Reconstruction")}>Reconstruct app{choice?.screens.length?" · "+choice.screens.length:""} <ChevronRight size={14}/></Button>
      </div>}
    </div>
    {ctx && <nav className="studio-tabs" aria-label="Application sections">
      {tabs.map(name=><Button key={name} className="studio-tab" aria-current={tab===name?"page":undefined}
        disabled={unavailable} onClick={()=>go(name)}>{name}</Button>)}
    </nav>}
    <ErrorBanner message={error}/>
    {!state && !error && <Loading/>}
    {state && (tab==="Overview" || !ctx) && <>
      {count && ir && <>
        <div className="mobile-metrics">
          {([["Screens",count.screens],["Components",count.components],["Methods",count.methods],["Resources",count.resources],["Source previews",count.sources],["Graph links",count.links]] as const).map(([label,n])=>
            <div key={label}><span className="muted">{label}</span><strong>{n.toLocaleString()}</strong></div>)}
        </div>
        <div className="studio-chips">{ir.frameworks.map(f=><Button className="studio-chip" key={f.name} disabled={unavailable} onClick={()=>go("Frameworks")}>
          {f.name} <span className="muted">{f.confidence}</span></Button>)}</div>
        <p className="muted">Identified records · {ir.parts.reduce((n,p)=>n+p.gaps.length,0)} limitations · {new Date(ir.updatedAt).toLocaleString()}</p>
        {ir.parts.some(p=>p.source) && <details className="studio-options">
          <summary>Retained source previews &amp; thumbnails</summary>
          <p className="muted">Stored locally until removed. Clearing previews preserves the inventory, extracted labels, structure and last saved selection. Unsaved changes and earlier checks will no longer be shown. Downloaded files and other open tabs are unaffected.</p>
          <CheckOption label="Remove all retained code previews and thumbnails for this build" checked={confirmRemoval}
            change={setConfirmRemoval} disabled={unavailable}/>
          <Button className="button" disabled={!confirmRemoval || unavailable} onClick={()=>void removePreviews()}>Remove previews</Button>
        </details>}
      </>}
      <div className="studio-panel studio-stack">
        <div className="mobile-row">
          <div><h2>{ir?"Analyze again":"Recover application structure"}</h2>
            <p className="muted">{upload?"Read available code, views, resources and behavior offline.":"Attach the matching package to recover new evidence. Saved results remain available."}</p></div>
          <div className="actions">
            {!upload && <Button className="button" disabled={unavailable} onClick={attach}><ArrowUp size={13}/>Attach package</Button>}
            {active ? <Button className="button" onClick={()=>void cancel()}>Cancel analysis</Button> :
             <Button className="button primary" disabled={unavailable || readers?.length===0}
              onClick={()=>void analyze()}><Play size={13}/>{upload?"Analyze application":"Index saved metadata"}</Button>}
          </div>
        </div>
        {upload && <>
          <CheckOption label="Keep source previews and image thumbnails on this computer" checked={source} change={setSource} disabled={unavailable}/>
          <span className="muted">Opt in only for authorized material. Snippets may contain private data. Reanalyze a reader without this option to replace its previews, or remove the build to erase saved artifacts.</span>
        </>}
        <details className="studio-options">
          <summary>Analysis options{symbols?" · Symbols attached":""}</summary>
          <div className="studio-checks">{state.readers.map(id=><CheckOption key={id} label={readerNames[id]??id}
            checked={(readers??state.readers).includes(id)} disabled={unavailable}
            change={v=>select(v?[...(readers??state.readers),id]:(readers??state.readers).filter(k=>k!==id))}/>)}</div>
          {upload && <>
            <CheckOption label="Repeat selected readers even if their results are cached" checked={force} change={setForce} disabled={unavailable}/>
            <label className="studio-file">Flutter symbols · optional matching ELF file up to 16 MiB
              <input aria-label="Flutter symbols" type="file" key={symbols?.name??"none"} disabled={unavailable}
                accept=".symbols,.debug,.so" onChange={e=>attachSymbols(e.currentTarget.files?.[0])}/>
            </label>
            {!!symbols && <div className="mobile-row"><span>{symbols.name}</span><Button className="button" disabled={unavailable} onClick={()=>attachSymbols(undefined)}>Detach symbols</Button></div>}
          </>}
        </details>
        {uploading!==undefined && <div role="status">{symbols?"Attaching symbols · "+uploading+"%":"Preparing analysis…"}</div>}
        {job && <div className="studio-stack">
          <div role="status" className="mobile-row"><strong>Analysis · {job.status}</strong><span>{done} / {job.stages.length} readers</span></div>
          <progress aria-label="Analysis readers" max={job.stages.length} value={done}/>
          {job.stages.map(s=><div key={s.id} className="studio-stage">
            <span>{readerNames[s.id]??s.id}</span><span data-state={s.status}>{s.status}</span>
            <span className="muted">{s.message}</span>
            {!unavailable && (s.status==="failed" || s.status==="cancelled") && <Button className="button" onClick={()=>void analyze([s.id])}>Retry</Button>}
          </div>)}
        </div>}
      </div>
      <div className="mobile-row studio-note">
        <p className="muted">Only identified evidence is counted. An analysis never launches the original application.</p>
        <Button className="button" disabled={unavailable} onClick={showInventory}>Inventory & Ghidra</Button>
      </div>
    </>}
    {ctx && <StudioContext.Provider value={ctx}>
      {tab==="Frameworks" && <>
        <h2>Detected technologies</h2>
        <p className="muted">Libraries may come from dependencies. Inspect the evidence before attributing a view to a framework.</p>
        <div className="studio-grid">{ctx.ir.frameworks.map(f=><div key={f.name} className="studio-panel">
          <div className="mobile-row"><strong>{f.name}</strong><span className="studio-chip">{f.confidence} confidence</span></div>
          <p className="muted">{f.capabilities.join(" · ") || "Detection only"}</p>
          {f.signals.map(s=><div className="studio-evidence" key={s.indicator}>
            <span>{s.indicator}</span><span className="muted">{s.strength}</span>
            <code>{s.proof.site}</code>
          </div>)}
        </div>)}</div>
        <h2>Scope by reader</h2>
        {ctx.ir.parts.map(p=><div key={p.adapter} className="studio-note">
          <strong>{readerNames[p.adapter]??p.adapter} · v{p.revision}</strong>
          <span className="muted"> · {p.sources} previews · {p.links.toLocaleString()} links</span>
          {p.gaps.map(g=><p key={g} className="mobile-note">{g}</p>)}
        </div>)}
      </>}
      {(["Source code","Resources","Screens","Business logic","Dependencies"] as Tab[]).includes(tab) &&
        <ArtifactExplorer key={tab+":"+record} tab={tab} record={record}/>}
      {tab==="Navigation" && <Navigation/>}
      {tab==="Reconstruction" && <Reconstruction/>}
      {tab==="Validation" && <Validation/>}
      {tab==="Reports" && <Reports/>}
      {tab==="Overview" && ctx.plan && <div className="studio-note mobile-row">
        <span><CheckCircle2 size={13}/> Saved plan · {ctx.plan.model.screens.length} {ctx.plan.model.screens.length===1?"view":"views"} · {ctx.plan.model.rules.length} {ctx.plan.model.rules.length===1?"rule":"rules"}</span>
        <Button className="button" onClick={()=>go("Reconstruction")}>Open project plan</Button>
      </div>}
    </StudioContext.Provider>}
  </section>;
}
