import type { ApplicationIR } from "../../shared/mobile/application-ir";
import { names, type AppModel, type Plan, type Target, type ValidationReport } from "../../shared/mobile/reconstruction";
import { zipProject } from "../android-project";
import { template, templateHash } from "./android-template";
import { flutter, maui, reactNative, scalarJS, web } from "./portable-templates";
import { InvalidPlan } from "./reconstruction";

export interface ProjectGenerator {
  instructions: string;
  generate: (model: AppModel,applicationId:string) => Record<string, string>;
  apk?: boolean;
}

const android = (compose: boolean): ProjectGenerator => ({
  apk: true,
  instructions: "Open the project root in Android Studio or use Gradle 9.5, JDK 17 and Android SDK 36. Run gradle :app:assembleDebug. Dependencies must already be cached for an offline build. Edit app/src/main/assets/application.json to change the view model.",
  generate: (model,identity) => ({...template(compose,identity), "app/src/main/assets/application.json": JSON.stringify(model)}),
});
export const generators: Record<Target, ProjectGenerator> = {
  compose: android(true), java: android(false),
  web: { generate: web, instructions: "Open index.html locally. Data is embedded as base64 JSON. The page has no external dependencies." },
  flutter: { generate: flutter, instructions: "Use a Flutter SDK with Dart 3.3 or later. Run flutter create --platforms android --org local.openhack . to create the platform host. Retain the supplied pubspec and lib/main.dart. Then run flutter pub get and flutter run." },
  "react-native": { generate: reactNative, instructions: "Use Node with Expo SDK 54. Install the dependencies listed in package.json locally and run npx expo start --offline." },
  maui: { generate: maui, instructions: "Use .NET 10 with the MAUI Android workload. Build the Android project with dotnet build Recovered.csproj -f net10.0-android." },
};

export function recoveryReport(ir:ApplicationIR, plan?:Plan, validation?:ValidationReport) {
  return {
    schema: 1, buildId: ir.buildId, revision: ir.revision, analysisDate: ir.updatedAt,
    frameworks: ir.frameworks,
    readers: ir.parts.map(({adapter,revision,hash,counts,gaps,links,sources})=>({adapter,revision,hash,counts,gaps,links,sources})),
    target: plan?.target, fingerprint:plan?.fingerprint, identity:plan?.applicationId,
    coverage: validation?.coverage ?? plan?.coverage, validation,
    selection:plan?.evidence, userRoutes: plan?.edits,
    navigation:plan?.model.screens.map(s=>({id:s.id, routes:s.routes})),
    userActions:plan?.model.screens.flatMap(s=>(s.actions??[]).map(a=>({screen:s.id,...a}))),
    simulatedPanels:plan?.model.screens.flatMap(s=>s.panel?[{screen:s.id,section:s.panel}]:[]),
    simulation:plan?.model.simulation, persistence:plan?.model.persistence,
    simulatedSampleRule:plan?.model.sampleRule,
    limitations:plan?.gaps ?? ir.parts.flatMap(p=>p.gaps),
    scope:"Counts refer to identified records only. Planned counts concern the selected project. Expected-value checks cover only their listed inputs. No original app was run.",
  };
}

const checkProject = `import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const {screens,rules,cases,checks}=JSON.parse(readFileSync(new URL("./flows.json",import.meta.url),"utf8"));
${scalarJS}
const ids=new Set(screens.map(s=>s.id));
assert.ok(ids.size>0 && ids.size===screens.length);
for (const s of screens) for (const r of s.routes) assert.ok(ids.has(r.to));
for (const c of checks) assert.ok(screens.find(s=>s.id===c.from)?.routes.some(r=>r.to===c.to));
for (const c of cases) {
  const o=rules.find(r=>r.id===c.id).operation, x=c.input;
  const value=compute(o,x);
  if (o.kind==="affine") assert.ok(c.expected.trim() && Math.abs(value-Number(c.expected))<=(c.tolerance??0));
  else assert.equal(value,c.expected);
}
console.log("Screen records checked",screens.length,"Reference cases checked",cases.length);
`;
function assertSize(data:Buffer) {
  if (data.length>5*1024*1024) throw new InvalidPlan("The application data exceeds 5 MiB. Select fewer screens or images.");
  return data;
}

export function projectArchive(ir:ApplicationIR,plan:Plan,validation?:ValidationReport) {
  const gen=generators[plan.target];
  assertSize(Buffer.from(JSON.stringify(plan.model)));
  const files=gen.generate(plan.model,plan.applicationId);
  const pretty=(obj:unknown)=>JSON.stringify(obj,null,2)+"\n";
  const report=recoveryReport(ir,plan,validation);
  const readme = [
    "# Reconstructed application · "+names[plan.target], "", gen.instructions,"",
    "This is an independent, partial project. The entry view is the first selected screen. The screen picker, manual routes and optional simulation are local additions. Unresolved actions stay disabled. No original source, application keys, remote services or hardware access are required.",
    "", "## Review and validation", "",
    "Run node tests/check.mjs to check the selected graph and the independently supplied examples, if any. Tests do not establish original runtime equivalence. See recovery-report.json and unresolved.json for limitations. The evidence folder contains data only.",
    "", "## Data handling", "",
    "Names, event labels, screen content and selected resources may be private. Keep this archive local. Reuse resources only with permission. Preserve the license and attribution for any material you redistribute.", "",
  ].join("\n");
  return zipProject({...files,
    "README.md":readme,"tests/check.mjs":checkProject, "recovery-report.json":pretty(report),
    "dependencies.json":pretty(plan.dependencies),"unresolved.json":pretty(plan.gaps),
    ...(plan.models.length?{"models/catalog.json":pretty(plan.models)}:{}),
    "evidence/selection.json":pretty(plan.evidence),
    "tests/flows.json":pretty({screens:plan.model.screens.map(s=>({id:s.id,routes:s.routes})),
      rules:plan.model.rules,cases:validation?.cases??[], checks:validation?.routes??[]}),
  });
}

export function compilerPayload(plan:Plan) {
  if (!generators[plan.target].apk) throw new InvalidPlan("Only Android targets support an isolated APK build.");
  return assertSize(Buffer.from(JSON.stringify({runtime:plan.target,applicationId:plan.applicationId,hash:templateHash(plan.target==="compose"),model:plan.model})));
}
