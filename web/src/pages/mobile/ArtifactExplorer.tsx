import { useState } from "react";
import { kinds, type Artifact, type ArtifactList, type Detail, type Operation, type Related } from "../../../../src/shared/mobile/application-ir";
import { evaluate, titleOf } from "../../../../src/shared/mobile/reconstruction";
import { Button } from "../../components/controls/Button";
import { Input } from "../../components/controls/Input";
import { Select } from "../../components/controls/Select";
import { ArrowLeft, ArrowRight, Check, ChevronRight, File } from "../../components/nucleo-icons";
import { CheckOption, Pages, readerNames, Remote, saveFile, useRemote, useStudio, type Tab } from "./studio";
import { ScreenDetails } from "./ScreenPreview";

const paths:Partial<Record<Tab,string>>={"Resources":"resources","Dependencies":"dependencies","Business logic":"behaviors"};
const endpoint=(id:string)=>encodeURIComponent(id);
const limit=30;
export function ArtifactExplorer({tab,record}:{tab:Tab;record?:string}) {
  const {ir,path,choice,toggle,revise}=useStudio();
  const addAll=(items:ArtifactList["items"])=>revise({screens:[...choice.screens,...items.map(i=>i.id)]},Object.fromEntries(items.map(i=>[i.id,i.name])));
  const views=tab==="Screens", code=tab==="Source code", behavior=tab==="Business logic";
  const [query,search]=useState("");
  const [adapter,filter]=useState("");
  const [kind,selectKind]=useState(views?"screen":"");
  const [available,showOnly]=useState(behavior && ir.parts.some(p=>p.operations>0));
  const [offset,setOffset]=useState(0);
  const [stack,navigate]=useState<string[]>(record?[record]:[]);
  const params=new URLSearchParams({q:query,revision:ir.revision,offset:String(offset),limit:String(limit)});
  if (adapter) params.set("adapter",adapter);
  if (kind) params.set("kind",kind);
  if (views) params.set("available","view");
  if (available) params.set("available",behavior?"operation":"source");
  const rows=useRemote<ArtifactList>(path+"/"+(paths[tab]??"artifacts")+"?"+params.toString(),query?200:0);
  const id=stack.at(-1)??rows.data?.items[0]?.id;
  function reset() {navigate([]);setOffset(0);}
  return <>
    <div className="mobile-row">
      <h2>{tab} {rows.data && <span className="muted"> · {rows.data.total.toLocaleString()}</span>}</h2>
      {views && <span className="muted">Select a screen, then add it to your project · {choice.screens.length} / 96</span>}
      {behavior && <span className="muted">{choice.operations.length} / 64 rules selected</span>}
    </div>
    <div className="studio-actions">
      <Input type="search" aria-label="Search artifacts" maxLength={160} placeholder={views?"Find a view or binding":"Search names, signatures, sites or saved code"}
        value={query} onChange={e=>{search(e.target.value);reset();}}/>
      <Select aria-label="Reader filter" options={[{value:"",label:"All readers"},...ir.parts.filter(p=>p.counts.module>0)
        .map(p=>({value:p.adapter,label:readerNames[p.adapter]??p.adapter}))]} value={adapter} onValueChange={v=>{filter(v);reset();}}/>
      {views && <Select aria-label="View type" value={kind} onValueChange={v=>{selectKind(v);reset();}}
        options={[{value:"screen",label:"Screens"},{value:"component",label:"Components & layouts"},{value:"",label:"All views"}]}/>}
      {code && <Select aria-label="Record type" value={kind} onValueChange={v=>{selectKind(v);reset();}}
        options={[{value:"",label:"All records"},...kinds.map(k=>({value:k,label:k}))]}/>}
      {(code||behavior) && <CheckOption label={behavior?"Runnable rules":"With code"} checked={available} change={v=>{showOnly(v);reset();}}/>}
    </div>
    <div className="studio-browser">
      <div className="studio-index">
        <Remote result={rows}>{r=><>
          {!r.total && <p className="muted">No matching records. Try another reader or filter.</p>}
          <div className="studio-rows">
            {r.items.map(item=><Button className="studio-record" key={item.id} aria-pressed={id===item.id}
              onClick={()=>navigate([item.id])}>
              <span>
                <span className="studio-name">{views?titleOf(item.name):item.name}</span>
                <small>{item.id.split(":")[0]} · {views?item.controls+" controls · "+item.layout:item.kind+" · "+item.proof.origin}
                  {item.hasSource?" · code":""}</small>
              </span>
              {choice.screens.includes(item.id)||choice.operations.includes(item.id)?<Check size={14}/>:<ChevronRight size={13}/>}
            </Button>)}
          </div>
          <Pages offset={offset} total={r.total} limit={limit} change={n=>{setOffset(n);navigate([]);}}/>
          {views && r.items.length>1 && <Button className="button" disabled={r.items.every(i=>choice.screens.includes(i.id)) || choice.screens.length+r.items.filter(i=>!choice.screens.includes(i.id)).length>96}
            onClick={()=>{const pending=r.items.filter(i=>!choice.screens.includes(i.id)); if (pending.length===1) toggle(pending[0]!,"screens"); else addAll(pending);}}>Add page to project</Button>}
        </>}</Remote>
      </div>
      {id && <div className="studio-detail">
        {stack.length>1 && <Button className="button" onClick={()=>navigate(stack.slice(0,-1))}><ArrowLeft size={12}/>Previous record</Button>}
        <RecordDetails key={id} id={id} follow={v=>navigate([...(stack.length?stack:[id]).slice(-40),v])}/>
      </div>}
    </div>
  </>;
}

export function RuleInput({operation}:{operation:Operation}) {
  const [text,set]=useState("");
  const x=Number(text.replace(",","."));
  const value=!text.trim()?"Enter an input":!Number.isFinite(x)||Math.abs(x)>1e9?"Value outside range":
    operation.kind==="i32" && !Number.isInteger(x)?"Enter a whole number":evaluate(operation,x);
  return <div className="studio-stack">
    <code>{operation.kind==="i32"?"Signed 32-bit · "+operation.tokens.join(" "):
      operation.kind==="absolute"?"y = |x|":
      operation.kind==="clamp"?"y = clamp(x, "+operation.min+", "+operation.max+")":
      operation.kind==="affine"?"y = x × "+operation.scale+" + "+operation.offset:
      operation.kind==="range"?operation.min+" ≤ x ≤ "+operation.max:"Format · "+operation.digits+" decimals · "+JSON.stringify(operation.suffix)}</code>
    <div className="studio-actions"><Input type="text" inputMode="decimal" aria-label="Rule input" placeholder="Input value" value={text}
      onChange={e=>set(e.target.value)}/><output>{value}</output></div>
  </div>;
}

function RecordDetails({id,follow}:{id:string;follow:(id:string)=>void}) {
  const {path,ir,choice,toggle,go}=useStudio();
  const [offset,page]=useState(0);
  const detail=useRemote<Detail>(path+"/artifacts?id="+endpoint(id)+"&revision="+ir.revision+"&limit=30&offset="+offset);
  const has=choice.operations.includes(id);
  return <Remote result={detail}>{({item,edges,total,paths})=><>
    <div className="studio-object">
      <div className="studio-chips"><span className="studio-chip">{item.kind}</span><span>{item.proof.origin}</span>
        {item.category && <span className="muted">{item.category}</span>}</div>
      <h2>{item.name}</h2>
      {item.base && <code>{item.base}</code>}
      {item.signature && <code>{item.signature}</code>}
      <code className="muted">{item.proof.site}</code>
      {item.proof.module!==id && <Button className="studio-text" onClick={()=>follow(item.proof.module)}>Open module · {item.proof.module}</Button>}
      {item.bytes!==undefined && <span>{item.bytes.toLocaleString()} bytes {item.abi && " · "+item.abi}</span>}
      {item.sha256 && <code className="muted">{item.sha256}</code>}
      {item.metrics && <div className="studio-chips">{Object.entries(item.metrics).map(([k,v])=><span className="studio-chip" key={k}>{k} · {v.toLocaleString()}</span>)}</div>}
    </div>
    {item.png && <img className="studio-resource" src={"data:image/png;base64,"+item.png} alt={item.name}/>}
    {item.operation && <div className="studio-panel studio-stack">
      <strong>Independent rule · reference test needed</strong>
      <RuleInput operation={item.operation}/>
      <div className="actions">
        <Button className="button" onClick={()=>toggle(item,"operations")} disabled={!has && choice.operations.length>=64}>{has?"Remove rule":"Add rule to project"}</Button>
        {has && <Button className="button" onClick={()=>go("Reconstruction")}>Review selection</Button>}
      </div>
    </div>}
    {item.view && <ScreenDetails item={item}/>}
    {paths.length>0 && <details className="studio-note studio-bindings">
      <summary>Behavior paths · {paths.length}</summary>
      <p className="muted">Static references from this record, up to six steps per path. Conditions and execution order may be unknown. Select a step to inspect its evidence.</p>
      {paths.map(({steps,bounded},index)=>{
        const first=steps[0]!;
        const control=first.control===undefined?undefined:item.view?.widgets[first.control];
        return <div className="studio-path" key={index}>
          <strong>{control?((first.control!+1)+" · "+(control.text||control.event||control.name)):titleOf(item.name)}</strong>
          {steps.map((step,i)=><Reference key={i} edge={step} id={step.from} follow={follow}/>)}
          {bounded && <span className="muted">Trace limit reached</span>}
        </div>;
      })}
    </details>}
    {item.source && <SourceCode item={item}/>}
    {!item.source && ["method","type","service","model"].includes(item.kind) &&
      <p className="muted">No standalone body retained. Follow the declaring type for a possible source preview.</p>}
    <div className="studio-note">
      <strong>References · {total.toLocaleString()}</strong>
      {edges.map((e,i)=><Reference key={i} id={id} edge={e} follow={follow}/>)}
      <Pages offset={offset} total={total} limit={limit} change={page}/>
    </div>
  </>}</Remote>;
}

function Reference({edge:e,id,follow}:{edge:Related;id:string;follow:(id:string)=>void}) {
  return <Button className="studio-edge" onClick={()=>follow(e.other.id)} title={e.proof.site}>
    <span>{e.from===id?<ArrowRight size={13}/>:<ArrowLeft size={13}/>} {e.relation.replaceAll("_"," ")}</span>
    <span>{e.other.name}</span>
    <span className="muted">{e.proof.origin}</span>
  </Button>;
}

// Render only escaped React text. This also applies to HTML and JavaScript.
function CodeText({value,baseline}:{value:string;baseline?:string}) {
  const before=baseline?.split("\n");
  const lines=value.split("\n");
  const [cap,limitLines]=useState(180);
  return <>
    <pre className="studio-code">{lines.slice(0,cap).map((text,index)=><span className={before && before[index]!==text?"is-change":undefined} key={index}>
      <small>{index+1}</small>{text.slice(0,2400).split(/(\b(?:namespace|package|import|public|private|internal|protected|class|static|abstract|async|await|function|const|new|return|if|else|throw|extends|implements|void|null|true|false)\b)/g)
        .map((part,i)=>i%2?<b key={i}>{part}</b>:part)}{text.length>2400?"…":""}{"\n"}</span>)}</pre>
    {lines.length>cap && <Button className="button" onClick={()=>limitLines(cap+180)}>Show more lines</Button>}
  </>;
}

function SourceCode({item}:{item:Artifact}) {
  const {baselines,build}=useStudio();
  const [id,select]=useState("");
  const [approved,allow]=useState(false);
  const [exportable,permit]=useState(false);
  const other=baselines.find(b=>b.id===id);
  const mismatch=!!other && (!other.signerSha256 || other.signerSha256!==build.inventory.signerSha256);
  const path=other && (!mismatch||approved)?"/mobile/"+other.id+"/artifacts?":undefined;
  const results=useRemote<ArtifactList>(path?path+new URLSearchParams({q:item.name.slice(0,160),kind:item.kind,
    adapter:item.id.split(":")[0]!,available:"source",limit:"100"}):undefined);
  const matches=results.data?.items.filter(r=>r.name===item.name && r.signature===item.signature);
  const match=matches?.length===1 && results.data!.total<=100 ? matches[0]:undefined;
  const data=useRemote<Detail>(path&&match?path+"id="+endpoint(match.id)+"&revision="+results.data!.revision:undefined);
  const original=path && match ? data.data?.item.source:undefined;
  const current=item.source!;
  return <section className="studio-stack studio-note">
    <strong>{current.language} · {current.origin}{current.partial?" · Partial":""}</strong>
    <p className="muted">Treat this as untrusted text. Names, literals and structure can be missing or altered.</p>
    {!!baselines.length && <Select aria-label="Source baseline" value={id} onValueChange={v=>{select(v);allow(false);}}
      options={[{value:"",label:"Compare with another build"},...baselines.map(b=>({label:(b.versionName??b.versionCode)+" · "+b.id.slice(0,12),value:b.id}))]}/>}
    {mismatch && <div className="mobile-review">
      <code>{other?.signerSha256??"Unknown baseline signer"}</code><code>{build.inventory.signerSha256??"Unknown current signer"}</code>
      <CheckOption label="I reviewed these different or unknown signing identities" checked={approved} change={allow}/>
    </div>}
    {path && (results.error || data.error || (results.data&&!match)) && <p className="mobile-note">No unique saved preview for the same reader, type, name and signature in that build.</p>}
    {original && <span className="muted">{original.text===current.text?"Matching snippet":"Changed snippet · changed line positions highlighted"}</span>}
    <div className={original?"studio-comparison":""}>
      {original && <div><strong>Baseline</strong><CodeText value={original.text} baseline={current.text}/></div>}
      <div>{original && <strong>Current</strong>}<CodeText value={current.text} baseline={original?.text}/></div>
    </div>
    <div className="mobile-row">
      <CheckOption label="I may export this snippet" checked={exportable} change={permit}/>
      <Button className="button" disabled={!exportable} onClick={()=>saveFile("source-"+build.id.slice(0,10)+"-"+current.language+".txt",current.text)}><File size={13}/>Save as text</Button>
    </div>
  </section>;
}
