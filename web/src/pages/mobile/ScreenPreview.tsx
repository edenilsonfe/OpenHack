import { useState } from "react";
import type { Artifact } from "../../../../src/shared/mobile/application-ir";
import { evaluate, titleOf, type GeneratedControl, type GeneratedScreen, type GeneratedRule } from "../../../../src/shared/mobile/reconstruction";
import { Button } from "../../components/controls/Button";
import { Input } from "../../components/controls/Input";
import { Checkbox } from "../../components/controls/Checkbox";
import { ChevronRight } from "../../components/nucleo-icons";
import { Remote, useRemote, useStudio } from "./studio";

export type PreviewData={id:string;revision:string;controls:GeneratedControl[];truncated:boolean;images:Record<string,string>;
  sites:{id:string;index:number;bindings?:string[]}[]};
type Props={screen:GeneratedScreen; images:Record<string,string>; rules?:GeneratedRule[];
  go?:(id:string)=>void; active?:number; focus?:(n:number)=>void};

export function ScreenPreview({screen,images,rules,go,active,focus}:Props) {
  const [values,update]=useState<Record<number,boolean>>({});
  const [input,enter]=useState<Record<number,string>>({});
  const [results,show]=useState<Record<number,string>>({});
  function activate(i:number) {
    const action=screen.actions?.find(a=>a.button===i);
    const rule=rules?.find(r=>r.id===action?.operation);
    if (!action || !rule) return;
    const raw=(input[action.input]??"").trim().replace(",",".");
    let value="Invalid value";
    try {
      if (raw && /^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(raw)) value=evaluate(rule.operation,Number(raw));
    } catch { /* Non-integer or out of range. */ }
    show(prev=>({...prev,[action.output??i]:value}));
  }
  const groups=new Map<number,number[]>();
  screen.controls.forEach((w,i)=>{
    const parent=w.parent??-1;
    const siblings=groups.get(parent)??[];
    siblings.push(i);
    groups.set(parent,siblings);
  });
  function render(i:number):React.ReactNode {
    const w=screen.controls[i]!;
    const name=w.display||w.text||w.name;
    if(w.folded)return null;
    const sample=w.sample;
    const measured=sample!==undefined && w.binding;
    const op=rules?.find(r=>r.id===w.rule)?.operation;
    const text=results[i]??(measured ? op?evaluate(op,sample):String(sample):name);
    const linked=screen.actions?.find(a=>a.button===i);
    return <div key={i} className={"studio-widget"+(active===i?" is-active":"")} data-type={w.type}
      onClick={focus?e=>{e.stopPropagation();focus(i);}:undefined}>
      {w.type==="container" ? null :
       w.type==="button"?<><Button disabled={!go || !(w.navigate||linked)} className="button"
         onClick={()=>w.navigate?go?.(w.navigate):activate(i)}>{w.image && images[w.image] && <img src={"data:image/png;base64,"+images[w.image]} alt=""/>}{name}</Button>
         {linked && linked.output===undefined && <output>{results[i]??"Waiting for input"}</output>}</>:
       w.type==="input"?<Input aria-label={name} placeholder={name} autoComplete="off" maxLength={128}
         value={input[i]??""} onChange={e=>{const value=e.target.value;enter(prev=>({...prev,[i]:value}));}}/>:
       w.type==="toggle"?<label className="studio-check"><Checkbox aria-label={name} checked={!!values[i]} onCheckedChange={v=>update(prev=>({...prev,[i]:v}))}/>{name}</label>:
       w.type==="progress"?<progress aria-label={name} value={sample??0} max={100}/>:
       w.type==="image" && w.image && images[w.image]?<img src={"data:image/png;base64,"+images[w.image]} alt={name}/>:
       w.type==="text"?<span style={{color:w.color,fontSize:w.size}}>{text}</span>:
        <span className="studio-placeholder">{name} <small>{w.type==="custom"?"Unresolved":w.type}</small></span>}
      {groups.has(i) && <div className={"studio-children "+(w.columns===2?"grid":w.direction??"column")}>{groups.get(i)!.map(render)}</div>}
    </div>;
  }
  return <section className="studio-phone" aria-label="Screen preview">
    <strong>{screen.title}</strong>
    <div className="studio-disclaimer">{screen.controls.length?"Approximate rendering · local inputs":"Layout unavailable · reference required"}</div>
    {screen.routes.filter(link=>!screen.controls.some(w=>w.navigate===link.to && w.display===link.label)).map((link,i)=><Button key={i} className="button studio-link" title={link.origin}
      disabled={!go} onClick={()=>go?.(link.to)}>{link.label}<ChevronRight size={13}/></Button>)}
    {(groups.get(-1)??[]).map(render)}
  </section>;
}

export function ScreenDetails({item}:{item:Artifact}) {
  const {path,ir,choice,toggle}=useStudio();
  const data=useRemote<PreviewData>(path+"/preview?revision="+ir.revision+"&id="+encodeURIComponent(item.id));
  const [index,focus]=useState(0);
  const added=choice.screens.includes(item.id);
  return <>
    <div className="mobile-row studio-note">
      <span>{item.view?.layout} · {item.view?.bindingCount} binding sites</span>
      <Button className={"button"+(added?"":" primary")} disabled={!added&&choice.screens.length>=96}
        onClick={()=>toggle(item,"screens")}>{added?"Remove from project":"Add to project"}</Button>
    </div>
    <Remote result={data}>{v=>{
      const w=v.controls[index];
      const site=v.sites[index];
      return <>
        {v.truncated && <p className="mobile-note">Some nested controls were omitted.</p>}
        <div className="studio-inspector">
          <ScreenPreview screen={{id:item.id,title:titleOf(item.name),layout:item.view!.layout,routes:[],controls:v.controls}}
            images={v.images} active={index} focus={focus}/>
          <div className="studio-stack">
            <strong>Component tree · {v.controls.length}</strong>
            <div className="studio-tree">
              {v.controls.map((entry,i)=><Button key={i} className="studio-tree-item" style={{paddingLeft:8+entry.depth*12}} aria-pressed={i===index} onClick={()=>focus(i)}>
                <span className="muted">{i+1}</span> {entry.name}
              </Button>)}
            </div>
            {w && <dl className="studio-props">{Object.entries(w).map(([field,value])=>
              <div key={field}><dt>{field}</dt><dd>{field==="parent"?Number(value)+1:String(value)}</dd></div>)}</dl>}
            {site?.bindings && site.bindings.length>1 && <div className="studio-stack">
              <strong>Property bindings · {site.bindings.length}</strong>
              {site.bindings.map((value,i)=><code key={i}>{value}</code>)}
            </div>}
            {!w && <p className="muted">A view was identified. No control hierarchy was available.</p>}
          </div>
        </div>
      </>;
    }}</Remote>
  </>;
}
