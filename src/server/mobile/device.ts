import { z } from "zod";
import type { ArtifactStore } from "../../core/mobile/artifact-store";
import { sha } from "../../core/mobile/application-graph";
import { zipProject } from "../../core/android-project";
import { deviceCases, deviceCheck, deviceReport, labName, matchesPlan, sdkLevel, type DeviceReport, type DeviceRun, type LabStatus } from "../../shared/mobile/device";
import type { Plan, ValidationReport } from "../../shared/mobile/reconstruction";

type Peer=NonNullable<LabStatus["peer"]>;
type Job=NonNullable<LabStatus["job"]>;
const id=z.string().uuid();
const message=z.discriminatedUnion("action",[
  z.object({action:z.literal("poll"),name:labName,sdk:sdkLevel}).strict(),
  z.object({action:z.enum(["project","apk","heartbeat","failed"]),job:id}).strict(),
  z.object({action:z.literal("step"),job:id,check:deviceCheck}).strict(),
  z.object({action:z.literal("finish"),job:id,report:deviceReport}).strict(),
]);
export class LabError extends Error {
  constructor(readonly status:number,message:string) { super(message); }
}

export function deviceExamples(plan:Plan,validation:ValidationReport|undefined,request:Pick<DeviceRun,"testFlow"|"testValue">) {
  const {screens}=plan.model;
  const flow=request.testFlow?[1]:[];
  if (request.testFlow) {
    for (const link of validation?.routes??[]) {
      const current=screens[flow.at(-1)!-1]!;
      const destination=screens.findIndex(s=>s.id===link.to);
      if (current.id!==link.from || destination<0 || link.result!=="consistent" ||
          current.routes.filter(r=>r.to===link.to).length!==1) throw new LabError(400,"Review the expected transitions in order from the initial screen.");
      flow.push(destination+1);
    }
    if (flow.length<2 || flow.length>24) throw new LabError(400,"Choose one continuous path of 1–23 transitions.");
  }
  const cases=request.testValue?deviceCases(plan,validation).map(c=>[String(c.input),c.expected]):[];
  if (request.testValue && !cases.length) throw new LabError(400,"Check a whole-number example for the first rule with exact output.");
  return {flow,example:cases[0]??[],additional:cases.slice(1)};
}

// The SDK promises to visit the first 12 screens and follow their first links.
// A partial or reordered transcript is never a successful live device test.
export function expectedTrace(plan:Plan,{flow,example,additional}:ReturnType<typeof deviceExamples>) {
  const {screens,rules,simulation,persistence}=plan.model;
  const steps:Pick<DeviceReport["checks"][number],"id"|"check">[]=[];
  const captures:string[]=[];
  function add(check:typeof steps[number]["check"],id:string|null=null,name?:string) {
    steps.push({check,id});
    if(name) captures.push(name);
  }
  const first=screens[0]!.id;
  add("start",first,"home");
  const visits=screens.slice(0,12);
  visits.slice(1).forEach((s,i)=>add("open-screen",s.id,"screen-"+(i+1)));
  for (const s of visits) {
    const route=s.routes[0];
    if (!route) continue;
    add("navigate",s.id+">"+route.to);
    if (route.to!==first) add("back",s.id);
  }
  const path=flow.map(i=>screens[i-1]!.id);
  for (let i=1;i<path.length;i++) add("flow-link",path[i-1]+">"+path[i]);
  if (path.length) captures.push("flow-end");
  if (example.length) {
    const rule=rules[0]!.id;
    add("expected-rule",rule,"rule");
    additional.forEach((_,i)=>add("expected-rule",rule,"rule-"+(i+2)));
    const linked=visits.find(s=>s.actions?.some(a=>a.operation===rule));
    if(linked) add("linked-action",linked.id+">"+rule,"linked-action");
  }
  if(simulation) {
    add("offline-error");
    add("simulated-conversion",null,"simulation");
    if(plan.model.sampleRule && plan.model.sampleRule===rules[0]?.id && [example,...additional].some(c=>c[0]==="25"))
      add("sample-rule",plan.model.sampleRule);
    add("report",null,"report");
    add("sample-details",null,"details");
    add(persistence?"local-storage":"volatile-storage");
  }
  add("still-running");
  return {steps,captures,path,inputs:example.length?[example,...additional].map(c=>Number(c[0])):[]};
}

type Work={apk:Buffer; project:Buffer; digest:string; plan:Plan; store:ArtifactStore; started:number;
  examples:ReturnType<typeof deviceExamples>; trace:ReturnType<typeof expectedTrace>};

// The SDK is never exposed to the server. An operator starts a single-use,
// loopback-only client on a disposable AVD. It can receive one locally built
// package and a data-only model after the user selects that specific session.
export class DeviceLab {
  private connection?:{key:string; peer:Peer; seen:number};
  private job?:{build:string; state:Job};
  private work?:Work;
  private timer?:ReturnType<typeof setTimeout>;
  constructor(private readonly now=Date.now) {}
  private sweep() {
    if (!this.connection) return;
    if (this.now()-this.connection.seen>(this.work?90000:15000) ||
        (this.work && this.now()-this.work.started>15*60000)) this.stop("failed");
  }
  get active() { this.sweep(); return !!this.work; }
  status(build:string):LabStatus {
    this.sweep();
    return {peer:this.connection?.peer,active:!!this.work,job:this.job?.build===build?this.job.state:undefined};
  }
  private stop(end:"cancelled"|"failed"|"completed") {
    clearTimeout(this.timer);
    if (this.job && this.work) this.job.state.state=end;
    this.work?.apk.fill(0);
    this.work?.project.fill(0);
    this.work=undefined;
    this.connection=undefined;
  }
  private renew() {
    clearTimeout(this.timer);
    this.timer=setTimeout(()=>this.stop("failed"),this.work?90000:15000);
    this.timer.unref();
  }
  cancel(build:string,job:string) {
    if (!this.active || this.job?.build!==build || this.job.state.id!==job) throw new LabError(409,"This device test is no longer active.");
    this.stop("cancelled");
  }
  forget(build:string) { if (!this.active && this.job?.build===build) this.job=undefined; }
  ready(session:string) {
    if (this.active || this.connection?.peer.session!==session) throw new LabError(409,"Reconnect the disposable emulator and review the new session.");
  }
  start(store:ArtifactStore,plan:Plan,apk:Buffer,session:string,examples:Work["examples"]) {
    this.ready(session);
    const project=zipProject({"recovery-report.json":JSON.stringify({
      target:plan.target,fingerprint:plan.fingerprint,identity:plan.applicationId}),
      "app/src/main/assets/application.json":JSON.stringify(plan.model)});
    this.work={plan,apk:Buffer.from(apk),project,digest:sha(apk),examples,trace:expectedTrace(plan,examples),started:this.now(),store};
    this.job={build:plan.buildId,state:{id:crypto.randomUUID(),fingerprint:plan.fingerprint,state:"waiting",checks:0}};
    this.renew();
  }

  async exchange(request:Request,raw:unknown,headers:Headers) {
    this.sweep();
    const secret=request.headers.get("X-OpenHack-Lab")??"";
    if (request.headers.has("origin") || request.headers.has("sec-fetch-site") || !/^[0-9a-f]{64}$/.test(secret))
      throw new LabError(403,"A local SDK client is required.");
    const key=sha(secret);
    const msg=message.parse(raw);
    if (!this.connection && msg.action==="poll")
      this.connection={key,seen:this.now(),peer:{name:msg.name,sdk:msg.sdk,session:crypto.randomUUID()}};
    if (!this.connection || this.connection.key!==key) throw new LabError(409,"The emulator session is unavailable.");
    const peer=this.connection.peer;
    this.connection.seen=this.now();
    this.renew();
    const work=this.work;
    const state=this.job?.state;
    const json=(data:unknown)=>Response.json(data,{headers});
    if (msg.action==="poll") {
      if (msg.sdk!==peer.sdk || msg.name!==peer.name) throw new LabError(403,"Emulator identity changed.");
      if (!work || !state) return json({waiting:true});
      if (state.state!=="waiting") throw new LabError(409,"This test was already claimed.");
      state.state="running";
      return json({job:state.id,apk:work.digest,fingerprint:work.plan.fingerprint,...work.examples});
    }
    if (!state || !work || msg.job!==state.id || state.state!=="running") throw new LabError(409,"This device test has stopped.");
    switch (msg.action) {
      case "heartbeat": break;
      case "project":case "apk":
        headers.set("Content-Type","application/octet-stream");
        return new Response(new Uint8Array(work[msg.action]),{headers});
      case "step":
        if (work.trace.steps[state.checks]?.check!==msg.check) {
          this.stop("failed");
          throw new LabError(400,"Unexpected emulator step.");
        }
        state.checks++;
        state.last=msg.check;
        break;
      case "failed":
        this.stop("failed");
        break;
      case "finish": {
        const {report}=msg;
        const {steps,captures,path,inputs}=work.trace;
        if (report.apk!==work.digest || report.sdk!==peer.sdk || report.checks.length!==state.checks ||
            !matchesPlan(report,work.plan) || steps.length!==report.checks.length ||
            steps.some((s,i)=>s.check!==report.checks[i]!.check || s.id!==report.checks[i]!.id) ||
            (report.flow?.length??0)!==path.length || path.some((id,i)=>id!==report.flow![i]) ||
            (report.ruleInputs?.length??0)!==inputs.length || inputs.some((x,i)=>x!==report.ruleInputs![i]) ||
            captures.length!==report.captures.length || captures.some((name,i)=>name!==report.captures[i]!.name)) {
          this.stop("failed");
          throw new LabError(400,"Device results do not match this plan.");
        }
        try {
          await work.store.record(work.plan.buildId,"device",{source:"local-lab",created:new Date().toISOString(),report});
        } catch { if (this.work===work) this.stop("failed"); throw new LabError(500,"Could not save device results."); }
        if (this.work===work) this.stop("completed");
        break;
      }
    }
    return json({ok:true});
  }
}
