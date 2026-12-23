import { useEffect, useRef, useState } from "react";
import { names, selection, selectionFile, selectionFileLimit, titleOf, type ImportedSelection } from "../../../../src/shared/mobile/reconstruction";
import { errorMessage, request } from "../../api";
import { Button } from "../../components/controls/Button";
import { ArrowUp, File } from "../../components/nucleo-icons";
import { ErrorBanner } from "../../components/ui";
import { CheckOption, quantity, saveFile, useStudio } from "./studio";

export function SelectionFilePanel() {
  const {path,busy,choice,plan,ir,loadSelection,pendingChecks}=useStudio();
  const input=useRef<HTMLInputElement>(null);
  const [candidate,show]=useState<ImportedSelection>();
  const [accepted,confirm]=useState(false);
  const [error,warn]=useState<string|null>(null);
  const [working,setWorking]=useState(false);
  const url=path+"/reconstruction/selection";
  useEffect(()=>{show(undefined);confirm(false);warn(null);},[choice]);

  async function download() {
    setWorking(true);warn(null);
    try {
      const file=selectionFile.parse(await request(url,{timeoutMs:90000}));
      if (file.buildId!==ir.buildId || JSON.stringify(file.selection)!==JSON.stringify(selection.parse(choice))) {
        warn("The saved selection changed. Refresh before exporting.");
        return;
      }
      saveFile("selection-"+ir.buildId.slice(0,12)+".json",new Blob([JSON.stringify(file)],{type:"application/json"}));
    } catch (e) { warn(errorMessage(e)); }
    finally { setWorking(false); }
  }

  async function inspect(file:File) {
    show(undefined);confirm(false);warn(null);setWorking(true);
    try {
      if (!file.name.toLowerCase().endsWith(".json") || file.size>selectionFileLimit) {
        warn("Choose a selection JSON file up to 60 KiB.");return;
      }
      const parsed=selectionFile.safeParse(JSON.parse(await file.text()));
      if (!parsed.success) { warn("Choose an exported selection file. Reports and inventories have a different format.");return; }
      if (parsed.data.buildId!==ir.buildId) { warn("Open the matching application build to use this selection.");return; }
      show(await request<ImportedSelection>(url,{method:"POST",body:JSON.stringify(parsed.data),timeoutMs:90000}));
    } catch (e) { warn(e instanceof SyntaxError?"The file is not valid JSON.":errorMessage(e)); }
    finally { setWorking(false); }
  }

  const disabled=busy||working;
  return <div className="studio-panel studio-stack">
    <div className="mobile-row">
      <strong>Saved selections</strong>
      <div className="studio-actions">
        <input type="file" hidden ref={input} accept=".json" onChange={e=>{
          const file=e.currentTarget.files?.[0];
          e.currentTarget.value="";
          if (file) void inspect(file);
        }}/>
        <Button className="button" disabled={disabled} onClick={()=>input.current?.click()}><ArrowUp size={13}/>Import selection</Button>
        <Button className="button" disabled={disabled||!plan} onClick={()=>void download()}><File size={13}/>Export selection</Button>
      </div>
    </div>
    <span className="muted">Reuse a plan on the same build. The file contains screen and rule IDs, connection labels and expected values. It omits code, images and test results.</span>
    {working && <span role="status">Checking the saved evidence…</span>}
    {candidate && <div className="studio-stack">
      <strong>{names[candidate.selection.target]} · {quantity(candidate.selection.screens.length,"view")} · {quantity(candidate.selection.operations.length,"rule")} · {quantity(candidate.images,"image")}</strong>
      <span>{candidate.selection.screens.map(id=>titleOf(candidate.labels[id]??id)).join(" → ")}</span>
      <span>{quantity(candidate.selection.routes.length,"edited route")} · {quantity(candidate.checks.cases.length,"input case")} · {quantity(candidate.checks.routeChecks.length,"route check")}</span>
      {candidate.selection.assets && <CheckOption label="I may reuse the selected images in this project" checked={accepted} disabled={disabled} change={confirm}/>}
      <span className="muted">Loading replaces unsaved choices. Generate a plan to save the selection and run its checks locally.</span>
      <div className="studio-actions">
        <Button className="button" disabled={disabled} onClick={()=>show(undefined)}>Discard import</Button>
        <Button className="button primary" disabled={disabled||candidate.selection.assets&&!accepted}
          onClick={()=>loadSelection(candidate)}>Load for review</Button>
      </div>
    </div>}
    {pendingChecks && <span role="status">Ready to check {quantity(pendingChecks.cases.length,"value")} and {quantity(pendingChecks.routeChecks.length,"route")}. Editing the selection clears pending checks.</span>}
    <ErrorBanner message={error}/>
  </div>;
}
