import type { ApplicationIR } from "../../shared/mobile/application-ir";
import { selectionFile, selectionFileLimit, type ImportedSelection, type Plan, type Selection, type ValidationReport } from "../../shared/mobile/reconstruction";
import { sha, type ApplicationGraph } from "./application-graph";
import { InvalidPlan, planApplication } from "./reconstruction";
import { compareScenarios } from "./validation";

// A separately populated inventory can have different unrelated libraries.
// Allow a new revision only when local re-planning yields the same selected
// views, actions, resources, rule definitions and evidence.
function modelHash(plan: Plan) {
  return sha(JSON.stringify([plan.buildId,plan.target,plan.model,plan.models,plan.evidence]));
}

export function exportSelection(plan: Plan, selected: Selection, checked?: ValidationReport) {
  if (selected.revision !== plan.revision || checked && checked.fingerprint !== plan.fingerprint)
    throw new InvalidPlan("Refresh the saved plan before exporting.");
  const file = selectionFile.parse({
    schema:1, buildId:plan.buildId, modelHash:modelHash(plan), selection:selected,
    cases: checked?.cases.map(({id,input,expected,tolerance}) => ({id,input,expected,tolerance})) ?? [],
    routeChecks: checked?.routes.map(({from,to}) => ({from,to})) ?? [],
  });
  if (Buffer.byteLength(JSON.stringify(file)) > selectionFileLimit)
    throw new InvalidPlan("The selection exceeds 60 KiB. Reduce the number of checks or routes.");
  return file;
}

export function inspectSelection(ir: ApplicationIR, graph: ApplicationGraph, raw: unknown): ImportedSelection {
  const file = selectionFile.parse(raw);
  if (ir.buildId !== file.buildId) throw new InvalidPlan("Open the same application build before importing this file.");
  const selected = {...file.selection,revision:ir.revision};
  const plan = planApplication(ir,graph,selected);
  if (modelHash(plan) !== file.modelHash)
    throw new InvalidPlan("Selected evidence differs. Check the analysis readers and image previews for this build.");
  const checks = {cases:file.cases,routeChecks:file.routeChecks};
  compareScenarios(plan,{selection:selected,fingerprint:plan.fingerprint,...checks});
  return {
    selection:selected, checks,
    labels:Object.fromEntries(plan.evidence.map(e => [e.id,e.name])),
    images:Object.keys(plan.model.images).length,
  };
}
