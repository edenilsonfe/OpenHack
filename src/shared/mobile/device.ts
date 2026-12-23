import { z } from "zod";
import { digest } from "../android-artifacts";
import { key } from "./application-ir";
import { selection, type Plan, type ValidationReport } from "./reconstruction";

export const labName=z.string().regex(/^OH_Mobile_[A-Za-z0-9_-]{1,60}$/);
export const sdkLevel=z.number().int().min(24).max(1000);
export const deviceCheck=z.enum([
  "start","expected-text","expected-rule","linked-action","open-screen","navigate","back","flow-link",
  "offline-error","simulated-conversion","sample-rule","report","sample-details","local-storage","volatile-storage","still-running",
]);
export const deviceReport=z.object({
  schema:z.literal(1),apk:digest, fingerprint:digest, identity:z.string().regex(/^local\.openhack\.recovered\.p[a-f0-9]{20}$/),
  sdk:sdkLevel, launchMs:z.number().int().nonnegative().max(600000).nullable(),
  checks:z.array(z.object({check:deviceCheck,id:z.string().max(241).nullable(),result:z.literal("passed")}).strict()).min(2).max(96),
  captures:z.array(z.object({name:z.string().regex(/^[a-z0-9-]{1,32}$/),sha256:digest}).strict()).min(1).max(32),
  flow:z.array(key).min(2).max(24).optional(),
  ruleInputs:z.array(z.number().int().min(-99999999).max(99999999)).min(1).max(6).optional(),
}).strict();
export type DeviceReport=z.infer<typeof deviceReport>;
export const deviceRequest=z.object({
  selection,fingerprint:digest,partialAccepted:z.literal(true),installOnEmulator:z.literal(true),
  session:z.string().uuid(),testFlow:z.boolean(),testValue:z.boolean(),
}).strict();
export type DeviceRun=z.infer<typeof deviceRequest>;
// Only whole numbers go to ADB. Require the literal expected output, since
// the SDK checks accessibility text rather than rounding a numeric result.
export function deviceCases(plan:Plan,validation?:ValidationReport) {
  const seen=new Set<number>();
  return (validation?.cases??[]).filter(c=>{
    if(c.id!==plan.model.rules[0]?.id || c.result!=="verified" || c.tolerance ||
        c.expected!==c.actual || !/^-?\d{1,8}$/.test(String(c.input)) || seen.has(c.input)) return false;
    seen.add(c.input);
    return true;
  }).slice(0,6);
}
export type LabStatus={
  peer?:{name:string;sdk:number;session:string};
  active:boolean;
  job?:{id:string; fingerprint:string; state:"waiting"|"running"|"cancelled"|"failed"|"completed";
    checks:number; last?:z.infer<typeof deviceCheck>};
};
export type DeviceReceipt={source:"local-lab";created:string;report:DeviceReport};
export const deviceReceipt=z.object({source:z.literal("local-lab"),created:z.string().datetime(),report:deviceReport}).strict();

// These denominators describe only the generated project. The same transition
// can be visited by a smoke check and again by a continuous scenario.
export function deviceCoverage(report:DeviceReport,plan:Plan) {
  const {screens,rules}=plan.model;
  const visited=new Set<string>(), traversed=new Set<string>(), tested=new Set<string>(), actions=new Set<string>();
  for (const {check,id} of report.checks) {
    if (!id) continue;
    if (check==="start" || check==="open-screen") visited.add(id);
    if (check==="navigate" || check==="flow-link") {
      traversed.add(id);
      id.split(">").forEach(s=>visited.add(s));
    }
    if (check==="linked-action") actions.add(id);
    if (check==="expected-rule") tested.add(id);
  }
  const transitions=new Set(screens.flatMap(s=>s.routes.map(r=>s.id+">"+r.to)));
  const connections=new Set(screens.flatMap(s=>s.actions?.map(a=>s.id+">"+a.operation)??[]));
  const count=(exercised:number,available:number)=>({exercised,available});
  return {
    screens:count(visited.size,screens.length),
    transitions:count(traversed.size,transitions.size),
    rules:count(tested.size,rules.length),
    screenRules:count(actions.size,connections.size),
    paths:report.flow?[report.flow]:[],
  };
}

export function matchesPlan(report:DeviceReport,plan:Plan) {
  const {screens,rules}=plan.model;
  if (report.fingerprint!==plan.fingerprint || report.identity!==plan.applicationId ||
      report.checks[0]?.check!=="start" || report.checks[0].id!==screens[0]?.id ||
      report.checks.at(-1)?.check!=="still-running") return false;
  const links=new Set(screens.flatMap(s=>s.routes.map(r=>s.id+">"+r.to)));
  if (report.ruleInputs && (report.ruleInputs.length!==report.checks.filter(r=>r.check==="expected-rule").length ||
      new Set(report.ruleInputs).size!==report.ruleInputs.length)) return false;
  const flowLinks=report.checks.filter(row=>row.check==="flow-link").map(row=>row.id);
  if (report.flow) {
    if (report.flow[0]!==screens[0]?.id || flowLinks.length+1!==report.flow.length ||
        report.flow.some((id,i)=>i>0 && flowLinks[i-1]!==report.flow![i-1]+">"+id)) return false;
  } else if (flowLinks.length) return false;
  return report.checks.every(({id,check})=>{
    switch(check) {
      case "expected-rule":return rules.some(r=>r.id===id);
      case "sample-rule":return plan.model.simulation && id===plan.model.sampleRule && !!report.ruleInputs?.includes(25);
      case "linked-action":return screens.some(s=>s.actions?.some(a=>s.id+">"+a.operation===id));
      case "flow-link":case "navigate":return !!id && links.has(id);
      case "start":case "expected-text":case "open-screen":case "back":return screens.some(s=>s.id===id);
      case "still-running":return id===null;
      case "local-storage":return id===null && plan.model.persistence;
      case "volatile-storage":return id===null && plan.model.simulation && !plan.model.persistence;
      default:return id===null && plan.model.simulation;
    }
  });
}
