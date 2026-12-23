import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import type { AndroidBuild, BuildSummary } from "../../../../src/shared/android-artifacts";
import type { ApplicationIR, Artifact, Summary } from "../../../../src/shared/mobile/application-ir";
import type { ImportedSelection, Plan, Selection, ValidationReport } from "../../../../src/shared/mobile/reconstruction";
import { errorMessage, request } from "../../api";
import { Button } from "../../components/controls/Button";
import { Checkbox } from "../../components/controls/Checkbox";
import { ArrowLeft, ChevronRight } from "../../components/nucleo-icons";
import { ErrorBanner, Loading } from "../../components/ui";

export const tabs = ["Overview", "Frameworks", "Source code", "Resources", "Screens", "Navigation", "Business logic", "Dependencies", "Reconstruction", "Validation", "Reports"] as const;
export type Tab = typeof tabs[number];
export function quantity(n:number, noun:string) {
  return n+" "+noun+(n===1?"":"s");
}
export type SavedProject = {selection?:Selection; plan?:Plan; validation?:ValidationReport};
export type Studio = {
  path:string;
  ir:ApplicationIR;
  build:AndroidBuild;
  baselines:BuildSummary[];
  choice:Selection;
  labels:Record<string,string>;
  plan?:Plan;
  validation?:ValidationReport;
  revise:(partial:Partial<Selection>,names?:Record<string,string>)=>void;
  review:()=>Promise<void>;
  loadSelection:(candidate:ImportedSelection)=>void;
  pendingChecks?:ImportedSelection["checks"];
  validate:(report:ValidationReport)=>void;
  toggle:(item:Pick<Artifact|Summary,"id"|"name">,kind:"screens"|"operations")=>void;
  go:(target:Tab, record?:string)=>void;
  lock:(value:boolean)=>void;
  busy:boolean;
};
export const StudioContext = createContext<Studio | null>(null);
export function useStudio() {
  const value=useContext(StudioContext);
  if (!value) throw new Error("Open an application first.");
  return value;
}
export function useRemote<T>(path?:string, delay=0) {
  const [result,set]=useState<{path:string;data?:T;error?:string}>();
  useEffect(()=>{
    if (!path) return;
    const controller=new AbortController();
    const timer=setTimeout(()=>{
      void request<T>(path,{signal:controller.signal, timeoutMs:75000}).then(data=>{
        if (!controller.signal.aborted) set({path,data});
      }).catch(e=>{ if (!controller.signal.aborted) set({path,error:errorMessage(e)}); });
    },delay);
    return ()=>{ clearTimeout(timer);controller.abort(); };
  },[path,delay]);
  if (!path || result?.path!==path) return {data:undefined,error:undefined};
  return result;
}
export function saveFile(name:string,data:Blob|string|object) {
  const link=document.createElement("a");
  link.download=name;
  link.href=URL.createObjectURL(data instanceof Blob?data:typeof data==="string"?
    new Blob([data],{type:"text/plain"}):new Blob([JSON.stringify(data,null,2)],{type:"application/json"}));
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),30000);
}
export function CheckOption({label,checked,change,disabled=false}:{label:string;checked:boolean;change:(v:boolean)=>void;disabled?:boolean}) {
  return <label className="studio-check"><Checkbox aria-label={label} checked={checked} disabled={disabled} onCheckedChange={change}/>{label}</label>;
}
export function Pages({offset,limit,total,change}:{offset:number;limit:number;total:number;change:(i:number)=>void}) {
  if (total<=limit) return null;
  return <div className="mobile-row studio-pager">
    <Button className="button" aria-label="Previous page" disabled={!offset} onClick={()=>change(Math.max(0,offset-limit))}><ArrowLeft size={13}/></Button>
    <span className="muted">{(offset+1).toLocaleString()}–{Math.min(offset+limit,total).toLocaleString()} of {total.toLocaleString()}</span>
    <Button className="button" aria-label="Next page" disabled={offset+limit>=total} onClick={()=>change(offset+limit)}><ChevronRight size={13}/></Button>
  </div>;
}
export function Remote<T>({result,children}:{result:{data?:T;error?:string};children:(value:T)=>ReactNode}) {
  if (result.error) return <ErrorBanner message={result.error}/>;
  if (!result.data) return <Loading/>;
  return <>{children(result.data)}</>;
}
export const readerNames:Record<string,string>={
  inventory:"Package & manifest", native:"Native · Ghidra records", managed:".NET assemblies",
  dex:"Android · DEX", resources:"Resources & layouts", flutter:"Flutter & Dart", javascript:"JavaScript & web",
};
export function emptySelection(ir:ApplicationIR):Selection {
  return {revision:ir.revision,target:"compose",screens:[],operations:[],routes:[],omit:[],models:false,navigation:true,assets:false,persistence:false,simulation:false};
}
export function applyChoice(choice:Selection, update:Partial<Selection>):Selection {
  const next={...choice,...update};
  next.routes=next.navigation ? next.routes.filter(e=>next.screens.includes(e.from)&&next.screens.includes(e.to)) : [];
  next.omit=next.navigation ? next.omit.filter(e=>next.screens.includes(e.from)&&next.screens.includes(e.to)) : [];
  if(next.actions) next.actions=next.actions.filter(a=>next.screens.includes(a.screen)&&next.operations.includes(a.operation));
  if(next.panels) next.panels=next.panels.filter(p=>next.screens.includes(p.screen)&&next.simulation&&isAndroid(next.target));
  if(next.sampleRule && (!next.operations.includes(next.sampleRule)||!next.simulation||!isAndroid(next.target))) delete next.sampleRule;
  if (!["java","compose"].includes(next.target) || !next.simulation) next.persistence=false;
  return next;
}
export function isAndroid(target:string) { return target==="compose" || target==="java"; }
