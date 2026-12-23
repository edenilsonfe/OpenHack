import { z } from "zod";
import { digest } from "../android-artifacts";
import { scalarFunction } from "../ghidra-expression";
import { key, type Evidence, type Implementation, type Operation, type Verification, type Widget } from "./application-ir";

export const targets = ["compose","java","maui","flutter","react-native","web"] as const;
export type Target = typeof targets[number];
export const names: Record<Target,string> = {
  compose:"Kotlin / Jetpack Compose",java:"Android Java",maui:".NET MAUI",flutter:"Flutter","react-native":"React Native",web:"Web",
};
const unique = (list: string[]) => new Set(list).size === list.length;
export const routeEdit = z.object({
  control:z.number().int().min(0).max(239).optional(),
  from:key, to:key, label:z.string().trim().min(1).max(64).regex(/^[^\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]+$/),
}).strict().refine(e=>e.from!==e.to);
export type RouteEdit = z.infer<typeof routeEdit>;
const position=z.number().int().min(0).max(239);
export const controlAction=z.object({
  screen:key, button:position, input:position, output:position.optional(), operation:key,
}).strict();
export type ControlAction=z.infer<typeof controlAction>;
export const simulationSections=["readings","latest","chart","history"] as const;
export type SimulationSection=typeof simulationSections[number];
export const sectionTitles:Record<SimulationSection,string>={
  readings:"Measurement input",latest:"Latest sample",chart:"History chart",history:"History & report",
};
export const selection = z.object({
  revision:digest,target:z.enum(targets),screens:z.array(key).min(1).max(96).refine(unique),
  operations:z.array(key).max(64).refine(unique),routes:z.array(routeEdit).max(100),
  omit:z.array(z.object({from:key,to:key}).strict()).max(100).default([]),
  models:z.boolean().default(false),
  actions:z.array(controlAction).max(64).optional(),
  sampleRule:key.optional(),
  panels:z.array(z.object({screen:key,section:z.enum(simulationSections)}).strict()).max(96).optional(),
  navigation:z.boolean(), assets:z.boolean(), simulation:z.boolean(), persistence:z.boolean(),
}).strict().refine(p=>p.routes.every(e=>p.screens.includes(e.from) && p.screens.includes(e.to)) &&
  (p.actions??[]).every(a=>p.screens.includes(a.screen) && p.operations.includes(a.operation) &&
    !p.routes.some(r=>r.from===a.screen && r.control===a.button)) &&
  unique((p.actions??[]).map(a=>a.screen+"#"+a.button)) &&
  (p.sampleRule===undefined || p.operations.includes(p.sampleRule) && p.simulation && ["compose","java"].includes(p.target)) &&
  (p.panels??[]).every(a=>p.screens.includes(a.screen) && p.simulation && ["compose","java"].includes(p.target)) &&
  unique((p.panels??[]).map(a=>a.screen)) &&
  p.omit.every(e=>p.screens.includes(e.from) && p.screens.includes(e.to)) &&
  new Set(p.routes.map(e=>e.from+"\n"+e.label)).size===p.routes.length && (p.navigation || !(p.routes.length || p.omit.length)) &&
  unique(p.routes.filter(e=>e.control!==undefined).map(e=>e.from+"#"+e.control)) && (!p.persistence || p.simulation));
export type Selection = z.infer<typeof selection>;
export const buildRequest = z.object({selection, fingerprint:digest, partialAccepted:z.literal(true),
  format:z.enum(["project","apk"]) }).strict();
export type GeneratedControl = Omit<Widget,"reference" | "resource" | "bindings"> & {
  image?:string;depth:number;rule?:string;navigate?:string;
  // Presentation choices stay separate from the observed text and hierarchy.
  display?:string; folded?:true; columns?:2;
};
export type GeneratedScreen = { id:string; title:string; controls: GeneratedControl[];
  actions?: Omit<ControlAction,"screen">[]; panel?:SimulationSection;
  routes: {label:string; to:string; origin:"observed"|"inferred"|"edited"}[]; layout:"unknown"|"partial"|"hierarchy" };
export type GeneratedRule = { id:string; title:string; operation:Operation };
export type AppModel = {
  schema:1; screens:GeneratedScreen[]; rules:GeneratedRule[]; simulation:boolean; persistence:boolean;
  sampleRule?:string;
  images:Record<string,string>;
};
export type Dimension = "screens"|"components"|"navigation"|"methods"|"resources"|"operations";
export type Coverage = Record<Dimension,{identified:number; planned:number; verified:number}>;
export type Plan = {
  revision:string; fingerprint:string; target:Target; model: AppModel; coverage:Coverage;
  gaps:string[]; evidence:{id:string; name:string; proof:Evidence; implementation:Implementation}[];
  dependencies:string[]; edits:RouteEdit[]; applicationId:string; buildId:string;
  models:{id:string;name:string;properties:string[];proof:Evidence}[];
};
export const scenario = z.object({
  id:key, input:z.number().finite().min(-1e9).max(1e9), expected:z.string().min(1).max(128),
  tolerance:z.number().finite().min(0).max(1000).default(0),
}).strict();
export const validationRequest = z.object({selection, fingerprint:digest,
  cases:z.array(scenario).max(100), routeChecks:z.array(z.object({from:key,to:key}).strict()).max(100) }).strict();
export type ValidationRequest = z.infer<typeof validationRequest>;
// Portable selections reference a single original build. They carry no code,
// images, test outcomes, device receipts or prior export/install permissions.
export const selectionFileLimit = 60 * 1024;
export const selectionFile = validationRequest.pick({selection:true, cases:true, routeChecks:true})
  .extend({schema:z.literal(1), buildId:digest, modelHash:digest}).strict();
export type SelectionFile = z.infer<typeof selectionFile>;
export type ImportedSelection = {
  selection: Selection;
  checks: Pick<ValidationRequest, "cases" | "routeChecks">;
  labels: Record<string,string>;
  images: number;
};
export type ValidationReport = { buildId:string; revision:string; fingerprint:string; created:string;
  cases:{id:string; input:number; expected:string; tolerance:number; actual:string; result:Verification}[];
  routes:{from:string;to:string; result:Verification}[];coverage:Coverage; limitations:string[] };
export function evaluate(operation:Operation, x:number):string {
  if (!Number.isFinite(x) || Math.abs(x)>1e9) throw new RangeError("Out of range.");
  switch(operation.kind) {
    case "absolute": return String(Math.abs(x));
    case "clamp": return String(Math.min(operation.max,Math.max(operation.min,x)));
    case "i32": return String(scalarFunction(operation.tokens).evaluate([x]));
    case "affine": return String(x*operation.scale+operation.offset);
    case "range": return String(x>=operation.min && x<=operation.max);
    case "format": return x.toFixed(operation.digits)+operation.suffix;
  }
}
export function localReading(x: number) {
  if (!Number.isFinite(x) || x < -273.15 || x > 10000) throw new RangeError("Enter a temperature between −273.15 and 10000 °C.");
  return (x*1.8+32).toFixed(1)+" °F";
}
export function titleOf(name:string) {
  const clean=name.split(".").at(-1)?.replace(/([a-z0-9])([A-Z])/g,"$1 $2").replace(/[_-]+/g," ").trim();
  return (clean || name).slice(0,100);
}
