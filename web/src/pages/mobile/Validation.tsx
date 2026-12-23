import { useState } from "react";
import { totals } from "../../../../src/shared/mobile/application-ir";
import type { Coverage, Plan, ValidationReport, ValidationRequest } from "../../../../src/shared/mobile/reconstruction";
import { errorMessage, request } from "../../api";
import { Button } from "../../components/controls/Button";
import { Input } from "../../components/controls/Input";
import { Select } from "../../components/controls/Select";
import { ArrowRight, File, X } from "../../components/nucleo-icons";
import { ErrorBanner } from "../../components/ui";
import { VisualComparison } from "./VisualComparison";
import { DeviceValidation, SavedDeviceRun } from "./DeviceValidation";
import { readerNames, saveFile, useStudio } from "./studio";

function ReferenceCases({plan}:{plan:Plan}) {
  const {path,choice,validate,validation,busy,lock}=useStudio();
  const rules=plan.model.rules.map(r=>({value:r.id,label:r.title}));
  const screens=plan.model.screens.map(s=>({value:s.id,label:s.title}));
  const [id,select]=useState(rules[0]?.value??"");
  const [x,input]=useState("");
  const [expected,expect]=useState("");
  const [tolerance,setTolerance]=useState("0");
  const [from,start]=useState(screens[0]?.value??"");
  const [to,end]=useState(screens[1]?.value??"");
  const [error,warn]=useState<string|null>(null);
  const cases=validation?.cases.map(({id,input,expected,tolerance})=>({id,input,expected,tolerance}))??[];
  const routes=validation?.routes.map(({from,to})=>({from,to}))??[];
  async function check(c:ValidationRequest["cases"],r:ValidationRequest["routeChecks"]) {
    if (busy) return;
    lock(true);warn(null);
    try {
      const result=await request<{validation:ValidationReport}>(path+"/validation",{method:"POST",
        body:JSON.stringify({selection:choice,fingerprint:plan.fingerprint,cases:c,routeChecks:r})});
      validate(result.validation);
      input("");expect("");
    } catch(e){warn(errorMessage(e));}
    finally {lock(false);}
  }
  const num=Number(x.replace(",","."));
  const allowed=x.trim() && Number.isFinite(num) && Math.abs(num)<=1e9 && expected.length && +tolerance>=0 && +tolerance<=1000;
  const affine=plan.model.rules.find(r=>r.id===id)?.operation.kind==="affine";
  return <section className="studio-panel studio-stack">
    <strong>Independent expected values</strong>
    <p className="muted">Use known examples with non-sensitive values. Cases are saved locally and included in project exports. A match verifies only the tested inputs to this model.</p>
    {!rules.length?<p>No rules selected. Add a supported operation under Business logic.</p>:
      <div className="studio-actions">
        <Select aria-label="Rule" options={rules} value={id} onValueChange={select}/>
        <Input aria-label="Test input" inputMode="decimal" placeholder="Input" value={x} onChange={e=>input(e.target.value)}/>
        <Input aria-label="Expected output" maxLength={128} placeholder="Expected output" value={expected} onChange={e=>expect(e.target.value)}/>
        {affine && <label>± <Input aria-label="Numeric tolerance" type="number" min={0} max={1000} value={tolerance} onChange={e=>setTolerance(e.target.value)}/></label>}
        <Button className="button primary" disabled={!allowed || cases.length>=100 || busy} onClick={()=>void check([...cases,{id,input:num,expected,tolerance:affine?Number(tolerance):0}],routes)}>Check value</Button>
      </div>}
    {validation?.cases.map((c,i)=><div className="studio-route" key={i}>
      <div><strong>{rules.find(r=>r.value===c.id)?.label}</strong>
        <code>{c.input} → {JSON.stringify(c.actual)} · expected {JSON.stringify(c.expected)}</code></div>
      <span data-state={c.result}>{c.result}</span>
      <Button className="button" aria-label="Remove test" disabled={busy} onClick={()=>void check(cases.filter((_,k)=>k!==i),routes)}><X size={12}/></Button>
    </div>)}
    <strong>Expected transitions</strong>
    <p className="muted">Checks link consistency in the selected plan. Use device instrumentation to confirm real taps.</p>
    {screens.length<2?<span>Select at least two screens.</span>:
      <div className="studio-actions">
        <Select prefix="From" aria-label="Expected start" value={from} options={screens} onValueChange={start}/>
        <Select prefix="To" aria-label="Expected destination" value={to} options={screens} onValueChange={end}/>
        <Button className="button" disabled={busy || from===to || routes.length>=100} onClick={()=>void check(cases,[...routes,{from,to}])}>Check route</Button>
      </div>}
    {validation?.routes.map((r,i)=><div className="studio-route" key={i}>
      <div>{screens.find(s=>s.value===r.from)?.label} <ArrowRight size={12}/> {screens.find(s=>s.value===r.to)?.label}</div>
      <span data-state={r.result}>{r.result}</span>
      <Button className="button" disabled={busy} aria-label="Remove route check" onClick={()=>void check(cases,routes.filter((_,k)=>i!==k))}><X size={12}/></Button>
    </div>)}
    <ErrorBanner message={error}/>
  </section>;
}

export function Validation() {
  const {plan,go}=useStudio();
  return <div className="studio-stack">
    <div className="mobile-row"><h2>Validation</h2><Button className="button" onClick={()=>go("Reports")}>Coverage report</Button></div>
    {!plan?<Button className="button" onClick={()=>go("Reconstruction")}>Generate a plan to check rules and routes</Button>:<ReferenceCases plan={plan}/>}
    {plan && <DeviceValidation key={plan.fingerprint} plan={plan}/>}
    <VisualComparison/>
  </div>;
}

export function Reports() {
  const {path,ir,plan,validation,choice}=useStudio();
  const [error,warn]=useState<string|null>(null);
  const count=totals(ir);
  const coverage=validation?.coverage??plan?.coverage;
  const dimensions:(keyof Coverage)[]=["screens","components","navigation","methods","resources","operations"];
  async function download() {
    try {
      const report=await request<{fingerprint?:string}>(path+"/report");
      if (report.fingerprint!==plan?.fingerprint) throw new Error("Generate a plan to report on your latest selection.");
      saveFile("recovery-"+ir.buildId.slice(0,12)+".json",report);
    } catch(e){warn(errorMessage(e));}
  }
  return <div className="studio-stack">
    <div className="mobile-row">
      <h2>Recovery coverage</h2>
      <Button className="button" onClick={()=>void download()} disabled={!plan && !!choice.screens.length}><File size={13}/>Export report</Button>
    </div>
    <ErrorBanner message={error}/>
    <div className="studio-table"><table>
      <thead><tr><th>Dimension</th><th>Identified</th><th>In plan</th><th>Verified</th></tr></thead>
      <tbody>{dimensions.map(key=><tr key={key}><th>{key}</th><td>{count[key].toLocaleString()}</td>
        <td>{coverage?.[key].planned.toLocaleString()??"—"}</td><td>{coverage?.[key].verified.toLocaleString()??"—"}</td></tr>)}</tbody>
    </table></div>
    <p className="muted">Counts cover identified records only. Some code or assets may be missing, duplicated across runtimes or optimized away. Planning a view does not prove its appearance or behavior. Manual links and synthetic features are excluded from recovered counts.</p>
    {!plan && <p className="mobile-note">Generate a plan to see selected coverage and verified reference cases.</p>}
    {validation?.limitations.map(l=><div key={l}>{l}</div>)}
    {plan && <SavedDeviceRun plan={plan}/>}
    <h2>Evidence and gaps</h2>
    {ir.parts.map(p=><div className="studio-note" key={p.adapter}>
      <div><strong>{readerNames[p.adapter]??p.adapter} · v{p.revision}</strong> · {p.counts.module} modules · {p.sources} previews · {p.widgets} controls</div>
      {p.gaps.map(l=><p className="muted" key={l}>{l}</p>)}
    </div>)}
    {plan && <code className="muted">Plan SHA-256 · {plan.fingerprint}</code>}
  </div>;
}
