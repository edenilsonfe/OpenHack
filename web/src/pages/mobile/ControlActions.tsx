import { useState } from "react";
import { evaluate, localReading, sectionTitles, simulationSections, titleOf, type GeneratedControl, type GeneratedRule,
  type SimulationSection } from "../../../../src/shared/mobile/reconstruction";
import { Button } from "../../components/controls/Button";
import { Input } from "../../components/controls/Input";
import { Select } from "../../components/controls/Select";
import { ArrowRight, Plus, X } from "../../components/nucleo-icons";
import type { PreviewData } from "./ScreenPreview";
import { CheckOption, isAndroid, Remote, useRemote, useStudio } from "./studio";

type Option={value:string;label:string};
export function ControlActions({screens}:{screens:Option[]}) {
  const {choice,labels,path,ir,revise,busy}=useStudio();
  const [selected,select]=useState("");
  const [input,changeInput]=useState(""), [button,changeButton]=useState("");
  const [output,changeOutput]=useState(""), [rule,changeRule]=useState("");
  const [open,toggle]=useState(false);
  const current=screens.find(s=>s.value===selected)??screens[0];
  const screen=current?.value;
  const actions=choice.actions??[];
  const panels=choice.panels??[];
  const rules=choice.operations.map(id=>({value:id,label:titleOf(labels[id]??id)}));
  const detail=useRemote<PreviewData>(open && screen && rules.length?
    path+"/preview?revision="+ir.revision+"&id="+encodeURIComponent(screen):undefined);
  const attached=panels.find(item=>item.screen===screen);
  if (!screen || (!(choice.simulation && isAndroid(choice.target)) && !rules.length)) return null;
  const name=(id:string)=>titleOf(labels[id]??id);
  const reset=()=>{changeButton("");changeInput("");changeOutput("");};
  const available=(controls:GeneratedControl[],type:GeneratedControl["type"])=>controls.flatMap((w,i)=>{
    if(w.folded || w.type!==type)return [];
    if(type==="button" && (choice.routes.some(r=>r.from===screen&&r.control===i) ||
        actions.some(a=>a.screen===screen&&a.button===i)))return [];
    return [{value:String(i),label:(i+1)+" · "+(w.display||w.text||w.binding||w.event||w.name)}];
  });
  return <details open={open} onToggle={e=>toggle(e.currentTarget.open)} className="studio-bindings">
    <summary>Connect controls and simulated data · {actions.length} calculations · {panels.length} panels</summary>
    <div className="studio-stack">
      <p className="muted">These are manual connections in your project. Removing a screen or rule also removes its connections.</p>
      {actions.map((a,i)=><div className="studio-route" key={i}><div>
        <strong>{name(a.screen)}</strong> · Input {a.input+1} <ArrowRight size={12}/> Button {a.button+1} <ArrowRight size={12}/> {name(a.operation)}
        {a.output!==undefined?" → Text "+(a.output+1):" → New result"}
      </div><Button className="button" aria-label={"Remove calculation "+(i+1)} disabled={busy} onClick={()=>revise({actions:actions.filter(x=>x!==a)})}><X size={12}/></Button></div>)}
      {panels.map(p=><div className="studio-route" key={p.screen}><span>{name(p.screen)} · {sectionTitles[p.section]} · Simulated</span>
        <Button className="button" aria-label={"Remove panel from "+name(p.screen)} disabled={busy} onClick={()=>revise({panels:panels.filter(x=>x!==p)})}><X size={12}/></Button></div>)}
      <div className="studio-actions">
        <Select aria-label="Connection screen" prefix="Screen" options={screens} value={screen}
          onValueChange={v=>{select(v);reset();}} disabled={busy}/>
        {choice.simulation && isAndroid(choice.target) && <Select aria-label="Simulated panel" prefix="Simulation"
          options={[{value:"",label:"No panel"},...simulationSections.map(v=>({value:v,label:sectionTitles[v]}))]}
          value={attached?.section??""} onValueChange={v=>revise({panels:[...panels.filter(p=>p.screen!==screen),
            ...(v?[{screen,section:v as SimulationSection}]:[])]})} disabled={busy}/>}
      </div>
      {!!rules.length && open && <Remote result={detail}>{data=>{
        const inputs=available(data.controls,"input");
        const buttons=available(data.controls,"button");
        const outputs=available(data.controls,"text");
        if(!inputs.length || !buttons.length) return <p className="muted">Choose a view with an available button and input. Rules are also available from the project toolbar.</p>;
        const source=inputs.find(x=>x.value===input)??inputs[0]!;
        const trigger=buttons.find(x=>x.value===button)??buttons[0]!;
        const operation=rules.find(x=>x.value===rule)??rules[0]!;
        return <>
          <div className="studio-actions">
            <Select prefix="Input" aria-label="Calculation input" options={inputs} value={source.value} onValueChange={changeInput}/>
            <Select prefix="Button" aria-label="Calculation button" options={buttons} value={trigger.value} onValueChange={changeButton}/>
            <Select prefix="Rule" aria-label="Calculation rule" options={rules} value={operation.value} onValueChange={changeRule}/>
            <Select prefix="Output" aria-label="Calculation output" options={[{value:"",label:"New result"},...outputs]} value={output} onValueChange={changeOutput}/>
            <Button className="button" disabled={busy||actions.length>=64} onClick={()=>{
              revise({actions:[...actions,{screen,input:Number(source.value),button:Number(trigger.value),
                operation:operation.value,...(output?{output:Number(output)}:{})}]});
              reset();
            }}><Plus size={12}/>Connect calculation</Button>
          </div>
          <p className="muted">If the chosen button already opens a screen, deselect that transition in Navigation first.</p>
        </>;
      }}</Remote>}
    </div>
  </details>;
}

export type DemoState={online:boolean;values:number[]};
export function SimulationPanel({section,state,change,rule}:{section:SimulationSection;state:DemoState;change:(s:DemoState)=>void;rule?:GeneratedRule}) {
  const [raw,enter]=useState("25");
  const [message,set]=useState("");
  const values=state.values;
  const last=values.at(-1);
  const points=values.length?values:[20,24,22,29,25,32,28];
  const range=Math.max(...points)-Math.min(...points);
  function add(){
    const sample=Number(raw.trim().replace(",","."));
    if (!state.online) {set("Disconnected");return;}
    try {
      if(!raw.trim())throw new Error();
      set(localReading(sample));
      change({...state,values:[...values.slice(-49),sample]});
    }catch{set("Invalid temperature");}
  }
  return <div className="studio-simulation studio-stack" aria-label="Simulated measurement panel">
    <strong>Simulation · {sectionTitles[section]}</strong>
    {rule && last!==undefined && <output>Last sample · {rule.title}({last}) → {
      rule.operation.kind==="i32" && !Number.isInteger(last)?"Whole numbers only":evaluate(rule.operation,last)
    } · manual link</output>}
    {section==="readings" && <>
      <CheckOption label="Simulated connection" checked={state.online} change={online=>{change({...state,online});set(online?"Waiting for sample":"Disconnected");}}/>
      <Input aria-label="Sample in Celsius" value={raw} onChange={e=>enter(e.target.value)}/>
      <Button className="button" onClick={add}>Add sample</Button>
      <output>{message}</output>
    </>}
    {section==="latest" && <span>{last!==undefined?localReading(last):"No saved values"}</span>}
    {section==="chart" && <>
      <small>{values.length?"Local samples":"Illustrative series"}</small>
      <svg viewBox="0 0 280 100" role="img" aria-label="Simulated measurement series">
        <polyline fill="none" stroke="currentColor" strokeWidth="2" points={points.map((n,i)=>
          [points.length===1?140:10+260*i/(points.length-1),range?90-(n-Math.min(...points))*80/range:50].join(",")).join(" ")}/>
        {points.length===1 && <circle cx={140} cy={50} r={4} fill="currentColor"/>}
      </svg>
    </>}
    {section==="history" && (values.length?<><strong>Mean · {localReading(values.reduce((s,n)=>s+n,0)/values.length)}</strong>
      <ol>{values.map((v,i)=><li key={i}>{localReading(v)}</li>)}</ol>
      <Button className="button" onClick={()=>change({...state,values:[]})}>Clear preview</Button></>:<span>No saved values</span>)}
    <small>Preview data stays in this tab until you leave the project preview.</small>
  </div>;
}
