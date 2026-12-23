import { useEffect, useRef, useState } from "react";
import { deviceCases, deviceCoverage, deviceReport, matchesPlan, type DeviceReceipt, type DeviceReport, type LabStatus } from "../../../../src/shared/mobile/device";
import type { Plan } from "../../../../src/shared/mobile/reconstruction";
import { errorMessage, request } from "../../api";
import { Button } from "../../components/controls/Button";
import { ErrorBanner } from "../../components/ui";
import { downloadProject } from "./Reconstruction";
import { CheckOption, isAndroid, saveFile, useRemote, useStudio } from "./studio";

function Results({report,plan,imported=false}:{report:DeviceReport;plan:Plan;imported?:boolean}) {
  const title=(id:string)=>plan.model.screens.find(s=>s.id===id)?.title ?? plan.model.rules.find(r=>r.id===id)?.title;
  const coverage=deviceCoverage(report,plan);
  const counts=[["Screens",coverage.screens],["Distinct transitions",coverage.transitions],
    ["Rules",coverage.rules],["Screen and rule pairs",coverage.screenRules]] as const;
  return <section className="studio-note studio-stack">
    <div className="mobile-row">
      <strong>{imported?"Imported device report":"Local emulator results"} · Android API {report.sdk}</strong>
      <Button className="button" onClick={()=>saveFile("device-"+plan.fingerprint.slice(0,12)+".json",report)}>Export device report</Button>
    </div>
    <p>{report.checks.length} checks passed · {report.captures.length} captures
      {report.launchMs!==null && " · "+report.launchMs+" ms to start"}</p>
    <div className="studio-table"><table>
      <thead><tr><th>Generated APK</th><th>Exercised</th><th>Available</th></tr></thead>
      <tbody>{counts.map(([name,count])=>count.available>0 &&
        <tr key={name}><th>{name}</th><td>{count.exercised}</td><td>{count.available}</td></tr>)}</tbody>
    </table></div>
    {report.flow && <p>Continuous path · {report.flow.map(title).join(" → ")}</p>}
    {report.ruleInputs && <p>Inputs exercised on the first rule · {report.ruleInputs.join(", ")}</p>}
    <code>APK SHA-256 · {report.apk}</code>
    <p className="muted">{imported && "Local file supplied by the user. Authenticity is unverified. "}These checks concern this generated APK only. They do not establish equivalence to the original. Synthetic features remain simulated.</p>
    <details><summary>Test steps</summary>
      <ol>{report.checks.map((row,i)=><li key={i}>{row.check.replaceAll("-"," ")} {row.id && " · "+row.id.split(">").map(title).join(" → ")}</li>)}</ol>
    </details>
  </section>;
}
export function SavedDeviceRun({plan}:{plan:Plan}) {
  const {path}=useStudio();
  const last=useRemote<{device?:DeviceReceipt}>(path+"/validation");
  const report=last.data?.device?.report;
  return report && matchesPlan(report,plan) ? <Results plan={plan} report={report}/> : null;
}

function Session({peer,plan,onBuild,disabled}:{peer:NonNullable<LabStatus["peer"]>;plan:Plan;
  onBuild:(session:string,flow:boolean,value:boolean)=>void;disabled:boolean}) {
  const {validation}=useStudio();
  const [accepted,tick]=useState(false);
  const [flow,follow]=useState(false);
  const [value,check]=useState(false);
  const cases=deviceCases(plan,validation);
  const transitions=validation?.routes??[];
  const valid=!!transitions.length && transitions.length<24 && transitions.every((link,i)=>
    link.result==="consistent" && link.from===(i?transitions[i-1]?.to:plan.model.screens[0]?.id));
  return <div className="studio-stack">
    <strong>{peer.name} · Android API {peer.sdk}</strong>
    <p>Checks startup, up to 12 screens, the first link per screen and selected simulations. A new APK will be downloaded and installed once on this emulator. The SDK saves screenshots to its local output folder.</p>
    {valid && <CheckOption label="Follow the expected transitions as one path" checked={flow} change={follow} disabled={disabled}/>}
    {cases.length>0 && <CheckOption label={"Test the first rule with "+cases.map(c=>c.input+" → "+c.expected).join(", ")}
      checked={value} change={check} disabled={disabled}/>}
    <CheckOption label="I reviewed this partial project and authorize installing its independent test APK on this disposable emulator."
      checked={accepted} change={tick} disabled={disabled}/>
    <div><Button className="button primary" disabled={!accepted || disabled}
      onClick={()=>{tick(false);onBuild(peer.session,valid && flow,cases.length>0 && value);}}>Build and test on emulator</Button></div>
  </div>;
}

export function DeviceValidation({plan}:{plan:Plan}) {
  const {path,choice,busy,lock}=useStudio();
  const [status,set]=useState<LabStatus>();
  const [building,build]=useState(false);
  const [error,warn]=useState<string|null>(null);
  const [file,inspect]=useState<DeviceReport>();
  const field=useRef<HTMLInputElement>(null);
  const action=useRef<AbortController|null>(null);
  const endpoint=path+"/validation/android";
  const android=isAndroid(plan.target);
  useEffect(()=>{
    if(!android)return;
    const controller=new AbortController();
    const {signal}=controller;
    let timer:ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const response=await request<LabStatus>(endpoint,{signal});
        if (!signal.aborted) set(response);
      } catch(e) { if (!signal.aborted) {set(undefined);warn(errorMessage(e));} }
      if (!signal.aborted) timer=setTimeout(()=>void poll(),2200);
    }
    void poll();
    return ()=>{clearTimeout(timer);controller.abort();action.current?.abort();};
  },[endpoint,android]);
  async function start(session:string,testFlow:boolean,testValue:boolean) {
    if (busy || building) return;
    const ctrl=new AbortController();
    action.current=ctrl;
    warn(null);build(true);lock(true);
    try {
      await downloadProject(plan,choice,"apk",ctrl.signal,{session,testFlow,testValue});
      set(await request<LabStatus>(endpoint,{signal:ctrl.signal}));
    } catch(e) { if(!ctrl.signal.aborted) warn(errorMessage(e)); }
    finally {lock(false);build(false);}
  }
  async function cancel(job:string) {
    try { set(await request<LabStatus>(endpoint+"/cancel",{method:"POST",body:JSON.stringify({job})})); }
    catch(e){warn(errorMessage(e));}
  }
  async function read(input?:File) {
    warn(null);inspect(undefined);
    if(!input) return;
    try {
      if(input.size>65536)throw new Error();
      const report=deviceReport.parse(JSON.parse(await input.text()));
      if(!matchesPlan(report,plan))throw new Error();
      inspect(report);
    } catch { warn("Choose a device-report.json from this exact plan, up to 64 KiB."); }
  }
  const job=status?.job?.fingerprint===plan.fingerprint?status.job:undefined;
  const running=job?.state==="waiting" || job?.state==="running";
  if(!android)return null;
  return <section className="studio-panel studio-stack">
    <strong>Android emulator · optional</strong>
    <ErrorBanner message={error}/>
    {building?<div className="mobile-row"><span role="status">Building the test package…</span>
      <Button className="button" onClick={()=>action.current?.abort()}>Cancel build</Button></div>:
      status?.active?<div className="mobile-row">
        <span role="status">{running?"Device test · "+job.state+" · "+job.checks+" checks"+(job.last?" · "+job.last.replaceAll("-"," "):""):"Another plan is being tested."}</span>
        {running && <Button className="button" onClick={()=>void cancel(job.id)}>Cancel device test</Button>}
      </div>:status?.peer?<Session plan={plan} peer={status.peer} key={status.peer.session} disabled={busy} onBuild={start}/>:
        <p className="muted">No disposable emulator connected. Run the optional SDK helper on this computer, or import a report from a separate test.</p>}
    {job?.state==="cancelled" && <p>Test cancelled. Work stops at the next check. Discard the temporary emulator after use.</p>}
    {job?.state==="failed" && <p className="mobile-note">Test stopped after {job.checks} checks. Inspect the SDK helper and use a fresh emulator for a retry.</p>}
    {!running && <SavedDeviceRun key={job?.id} plan={plan}/>}
    <details><summary>Connect a local emulator</summary>
      <p>Start a fresh, disposable OH_Mobile_ AVD with Android API 24 or newer. From the OpenHack Mobile tools directory, run the helper with local paths, the emulator serial and the runtime folder prepared for your build. A helper accepts one test and waits up to 15 minutes. Physical devices are refused.</p>
      <pre className="studio-code">{"python validation/live.py --adb <adb> --aapt2 <aapt2> --trusted <runtimes> --serial emulator-5554 --avd OH_Mobile_Test --dashboard-port "+(window.location.port || "80")+" --output <new-folder>"}</pre>
      <p>Use a new output directory per run. Only the check results and screenshot hashes return to OpenHack. No original APK is installed.</p>
    </details>
    <div><input hidden type="file" ref={field} accept="application/json,.json" onChange={e=>{void read(e.target.files?.[0]);e.target.value="";}}/>
      <Button className="button" onClick={()=>field.current?.click()}>Inspect device report</Button></div>
    {file && <Results plan={plan} report={file} imported/>}
  </section>;
}
