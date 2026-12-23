import { evaluate, validationRequest, type Plan, type ValidationReport } from "../../shared/mobile/reconstruction";
import { InvalidPlan } from "./reconstruction";

// Independent expected outputs are supplied explicitly. Running this model
// never certifies the original app, a physical device or code inside an APK.
export function compareScenarios(plan:Plan,raw:unknown):ValidationReport {
  const input=validationRequest.parse(raw);
  if (input.fingerprint!==plan.fingerprint) throw new InvalidPlan("Review the current project before comparing results.");
  const coverage=structuredClone(plan.coverage);
  const cases=input.cases.map(item=>{
    const rule=plan.model.rules.find(r=>r.id===item.id);
    if (!rule) throw new InvalidPlan("Select a rule from this project.");
    if (rule.operation.kind==="i32" && !Number.isInteger(item.input)) throw new InvalidPlan("Enter an integer for this rule.");
    const actual=evaluate(rule.operation,item.input);
    const ok=rule.operation.kind==="affine" ? item.expected.trim().length>0 && Number.isFinite(Number(item.expected)) &&
      Math.abs(Number(item.expected)-Number(actual))<=item.tolerance : actual===item.expected;
    return {...item,actual,result:ok?"verified" as const:"divergent" as const};
  });
  const routes=input.routeChecks.map(item=>{
    const screen=plan.model.screens.find(s=>s.id===item.from);
    if (!screen || !plan.model.screens.some(s=>s.id===item.to)) throw new InvalidPlan("Select screens in this project.");
    const result=screen.routes.some(r=>r.to===item.to);
    return {...item,result:result?"consistent" as const:"divergent" as const};
  });
  coverage.operations.verified=plan.model.rules.filter(rule=>cases.some(c=>c.id===rule.id) &&
    !cases.some(c=>c.id===rule.id && c.result!=="verified")).length;
  return {buildId:plan.buildId,revision:plan.revision,fingerprint:plan.fingerprint,created:new Date().toISOString(),
    cases,routes,coverage,limitations:["Expected outputs come from the supplied local cases. Only those inputs were checked.",
      "Route checks inspect the project plan. They do not measure runtime navigation or visual equivalence.",
      "Coverage uses identified records only. Unknown and omitted functionality has no measured denominator."]};
}
