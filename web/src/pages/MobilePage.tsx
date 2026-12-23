import { useCallback, useEffect, useRef, useState } from "react";
import { ApplicationStudio } from "./mobile/ApplicationStudio";
import type { RecoveredFunction } from "../../../src/shared/ghidra-reconstruction";
import { MobileReconstruction } from "./MobileReconstruction";
import { exportReconstruction } from "./mobile-reconstruction";
import { analyzeLibrary, packageDropHandlers, releasePackage, uploadMetadata, uploadPackage, type MobileProgress } from "./mobile-upload";
import { componentKey, packageFormat, packageSize, type AndroidBuild, type BuildComparison, type BuildSummary } from "../../../src/shared/android-artifacts";
import { comparisonMarkdown, mobileMarkdown } from "../../../src/shared/android-report";
import { ApiError, errorMessage, request } from "../api";
import { Button } from "../components/controls/Button";
import { Input } from "../components/controls/Input";
import { Checkbox } from "../components/controls/Checkbox";
import { Dialog, DialogTitle } from "../components/controls/Dialog";
import { Select } from "../components/controls/Select";
import { ArrowUp, CheckCircle2, Code, File, Play, Plus, Trash } from "../components/nucleo-icons";
import { ErrorBanner, Loading } from "../components/ui";
import "./mobile.css";

function download(name: string, value: unknown) {
  const text = typeof value === "string";
  const blob = new Blob([text ? value : JSON.stringify(value, null, 2)], { type: text ? "text/markdown" : "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function options(rows: BuildSummary[]) {
  return rows.map(row => ({ value: row.id, label: row.format.toUpperCase() + " · " + row.packageName + " · " + (row.versionName ?? row.versionCode) + " · " + row.id.slice(0, 8) }));
}
function bytes(size: number) {
  if (size < 1024) return size + " B";
  return size < 1048576 ? (size / 1024).toFixed(1) + " KiB" : (size / 1048576).toFixed(1) + " MiB";
}
function Names({ label, rows }: { label: string; rows: string[] }) {
  const [limit, setLimit] = useState(100);
  return <details className="mobile-list">
    <summary>{label} <span className="muted">{rows.length}</span></summary>
    {rows.length ? rows.slice(0, limit).map(row => <code key={row}>{row}</code>) : <span className="muted">None recorded</span>}
    {limit < rows.length && <Button className="button" onClick={() => setLimit(limit + 100)}>Show more</Button>}
  </details>;
}
function Delta({ label, data }: { label: string; data: { added: string[]; removed: string[] } | null }) {
  if (!data) return <p>{label} · Inconclusive</p>;
  if (!data.added.length && !data.removed.length) return <p className="muted">{label} · No changes</p>;
  return <div className="mobile-delta"><strong>{label}</strong>
    {data.added.map(name => <code key={name} className="mobile-added">+ {name}</code>)}
    {data.removed.map(name => <code key={name} className="mobile-removed">− {name}</code>)}
  </div>;
}
export function MobileComparison({ diff }: { diff: BuildComparison }) {
  return <section className="mobile-section">
    <div className="mobile-row"><h2>Changes from {diff.baseline.slice(0, 8)}</h2>
      <div className="actions">
        <Button className="button" onClick={() => download("android-diff.json", diff)}>JSON</Button>
        <Button className="button" onClick={() => download("android-diff.md", comparisonMarkdown(diff))}>Markdown</Button>
      </div>
    </div>
    <p className="muted">Signing identity · {diff.identity} &nbsp; Package size · {diff.byteDelta.toLocaleString()} B &nbsp; DEX count · {diff.dexDelta}</p>
    {[...diff.manifest, ...diff.files].map(row => <p key={row.field}>{row.field} · {row.from ?? "unknown"} → {row.to ?? "unknown"}</p>)}
    <Delta label="Declared permissions" data={diff.permissions} />
    <Delta label="Manifest components" data={diff.components} />
    <Delta label="DEX packages" data={diff.packages} />
    <Delta label="Library paths" data={diff.libraries} />
    {diff.libraries.compared.map(lib => <details key={lib.path} className="mobile-list">
      <summary>{lib.path} · {lib.changed ? "Binary changed" : "Same binary"} · {lib.symbols ? "Symbols compared" : "Symbols inconclusive"}</summary>
      <code>{lib.from} → {lib.to}</code>
      <Delta label="Exports" data={lib.symbols?.exports ?? null} />
      <Delta label="Dependencies" data={lib.symbols?.dependencies ?? null} />
    </details>)}
  </section>;
}
type NativeControls = {
  enabled: boolean;
  busy: boolean;
  checked: string[];
  change: (paths: string[]) => void;
  run: () => void;
  progress?: MobileProgress;
  cancel: () => void;
  notice?: string;
};

export function AnalysisProgress({ state, onCancel }: { state: MobileProgress; onCancel: () => void }) {
  const title = state.stage === "upload" ? "Uploading to this dashboard" : state.stage === "inventory"
    ? "Reading manifest, DEX and libraries" : state.stage === "metadata" ? "Reading JSON" : "Ghidra · Library " + (state.done + 1) + " of " + state.total;
  const detail = state.stage === "native" ? state.path : state.stage === "inventory"
    ? "Android SDK · Running locally" : state.stage === "metadata" ? "Validating the inventory" : Math.floor(100 * state.received / state.total) + "% · " + bytes(state.received) + " of " + bytes(state.total);
  const fraction = state.stage === "native" ? (state.done ? state.done / state.total : undefined)
    : state.stage === "upload" ? state.received / state.total : undefined;
  return <div className="mobile-progress">
    <div className="mobile-row">
      <div role="status"><strong>{title}</strong><div className="muted">{detail}</div></div>
      <Button className="button" onClick={onCancel}>Cancel</Button>
    </div>
    <progress aria-label={title} value={fraction} max={1} />
  </div>;
}

export function MobileInventory({ build, onSymbols, controls }: { build: AndroidBuild; onSymbols: () => void; controls?: NativeControls }) {
  const apk = build.inventory;
  const [libraryQuery, setLibraryQuery] = useState("");
  const query = libraryQuery.trim().toLowerCase();
  const visible = apk.libraries.filter(lib => lib.path.toLowerCase().includes(query));
  const matching = new Set(visible.map(lib => lib.path));
  const checked = new Set(controls?.checked);
  const selectLabel = query ? "Select matching libraries (" + visible.length + ")" : "Select all libraries";
  const unit = apk.format === "aab" ? "module" : "APK";
  return <>
    <div className="mobile-row">
      <div><h2>{apk.packageName}</h2><p className="muted">{apk.format.toUpperCase()} · {apk.parts ? apk.parts + " " + unit + (apk.parts === 1 ? "" : "s") + " · " : ""}{build.source === "import" ? "Imported inventory" : "Local SDK"} · {apk.tool.name} {apk.tool.version} · {new Date(build.createdAt).toLocaleString()}</p></div>
      <div className="actions">
        <Button className="button" onClick={() => download("inventory.json", apk)}>Inventory JSON</Button>
        <Button className="button" onClick={() => download("android-report.md", mobileMarkdown(build))}>Markdown</Button>
      </div>
    </div>
    {!!apk.omittedApks && <p className="mobile-note">Showing one device variant. {apk.omittedApks} alternative APKs were excluded.</p>}
    <div className="mobile-metrics">
      {[
        ["Version", (apk.versionName ?? "—") + " (" + apk.versionCode + ")"],
        ["Min / target SDK", (apk.minSdk ?? "?") + " / " + (apk.targetSdk ?? "?")],
        ["Package size", bytes(apk.bytes)], ["Files", apk.files.count.toLocaleString()],
      ].map(([label, value]) => <div key={label}><span className="muted">{label}</span><strong>{value}</strong></div>)}
    </div>
    <div className="mobile-identity">
      <span>{apk.format === "split" ? "Set" : apk.format.toUpperCase()} SHA-256</span><code>{build.id}</code>
      <span>Certificate SHA-256</span><code>{apk.signerSha256 ?? "Unknown"}</code>
    </div>
    <section className="mobile-section">
      <h2>AndroidManifest.xml</h2>
      <Names label="Declared permissions" rows={apk.permissions} />
      <Names label="Components" rows={apk.components.map(componentKey)} />
    </section>
    <section className="mobile-section">
      <h2>Files and packages</h2>
      <p className="muted">Uncompressed · DEX {bytes(apk.files.dexBytes)} · Native {bytes(apk.files.nativeBytes)} · Resources {bytes(apk.files.resourceBytes)} · Other {bytes(apk.files.otherBytes)}</p>
      <Names label={apk.dex.count + (apk.dex.count === 1 ? " DEX file · " : " DEX files · ") + apk.dex.status + " · Packages"} rows={apk.dex.packages} />
    </section>
    <section className="mobile-section">
      <div className="mobile-row"><h2>Native libraries</h2>{!!apk.libraries.length && <Button className="button" disabled={controls?.busy} onClick={onSymbols}>Import Ghidra JSON</Button>}</div>
      {!apk.libraries.length && <p className="muted">Not applicable. This package contains no native libraries.</p>}
      {controls && !!apk.libraries.length && <>
        {controls.enabled ? <div className="mobile-native-tools">
          {controls.progress?.stage === "native" ? <AnalysisProgress state={controls.progress} onCancel={controls.cancel} /> :
            <div className="mobile-row">
              <label className="mobile-select-all">
                <Checkbox aria-label={selectLabel} checked={!!visible.length && visible.every(lib => checked.has(lib.path))}
                  disabled={controls.busy || !visible.length} onCheckedChange={v => controls.change(v
                    ? [...new Set([...checked, ...matching])]
                    : controls.checked.filter(path => !matching.has(path)))} />
                {controls.checked.length ? controls.checked.length + " of " + apk.libraries.length + " selected" : selectLabel}
              </label>
              <Button className="button primary" disabled={controls.busy || !controls.checked.length} onClick={controls.run}>
                <Play size={13} />Analyze with Ghidra
              </Button>
            </div>}
        </div> : <p className="muted">Upload the original package above to select libraries for Ghidra.</p>}
        {controls.notice && <p role="status">{controls.notice}</p>}
      </>}
      {apk.libraries.length > 10 && <Input type="search" aria-label="Filter libraries" placeholder="Find a library or ABI"
        value={libraryQuery} onChange={event => setLibraryQuery(event.currentTarget.value)} />}
      {query && !visible.length && <p className="muted">No matching libraries.</p>}
      {visible.map(lib => {
        const item = build.native[lib.path];
        const marked = checked.has(lib.path);
        const running = controls?.progress?.stage === "native" && controls.progress.path === lib.path;
        return <div key={lib.path} className={"mobile-lib" + (marked ? " is-selected" : "")}>
          {controls?.enabled && <Checkbox aria-label={"Select " + lib.path} disabled={controls.busy}
            checked={!!marked} onCheckedChange={v => controls.change(v ? [...controls.checked, lib.path] : controls.checked.filter(p => p !== lib.path))} />}
          <details className="mobile-list">
          <summary>{lib.path} · {bytes(lib.bytes)} <span className={item?.status === "complete" && !running ? "mobile-added" : "muted"}>
            · {running ? "Analyzing…" : item ? "Symbols " + item.status : "Not analyzed"}
          </span></summary>
          <code>SHA-256 · {lib.sha256}</code>
          {item?.status === "complete" && <>
            <p>Ghidra {item.inventory.tool.version} · {item.source}{item.inventory.project && " · " + item.inventory.project}</p>
            {item.inventory.analysis ? <p>{item.inventory.analysis.functions.length} identified functions · {item.inventory.analysis.functions.filter(fn => fn.i32 || fn.field).length} returns ready to reconstruct · {item.inventory.analysis.data.length} data exports{item.inventory.analysis.limited && " · Limited analysis"}</p>
              : <p className="muted">Symbol-only record. Reanalyze to check for supported function bodies.</p>}
            <Names label="Exports" rows={item.inventory.exports} />
            <Names label="Dependencies" rows={item.inventory.dependencies} />
            <Button className="button" onClick={() => download("symbols.json", item.inventory)}>Download symbols</Button>
          </>}
          </details>
        </div>;
      })}
    </section>
  </>;
}

export function MobilePage() {
  const [rows, setRows] = useState<BuildSummary[]>();
  const [build, setBuild] = useState<AndroidBuild>();
  const [baseline, setBaseline] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const [diff, setDiff] = useState<BuildComparison>();
  const [error, setError] = useState<string | null>(null);
  const [working, setBusy] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const busy = working || analyzing;
  const [remove, setRemove] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const selected = useRef<string>("");
  const revision = useRef(0);

  const picker = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState<MobileProgress>();
  const [message, setMessage] = useState("");
  const [notice, setNotice] = useState("");
  const [checked, setChecked] = useState<string[]>([]);
  const [attached, setAttached] = useState("");
  const [area, setArea] = useState<"application"|"inventory"|"lab">("application");
  const reconstruct = area==="lab";
  const [exporting, setExporting] = useState<"project" | "apk">();
  const session = useRef<{ id: string; buildId: string } | null>(null);
  const operation = useRef<AbortController | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  function release() {
    clearTimeout(timer.current);
    const current = session.current;
    session.current = null;
    setAttached(""); setChecked([]); setNotice("");
    if (current) return releasePackage(current.id);
  }

  function expireLater() {
    clearTimeout(timer.current);
    if (session.current) timer.current = setTimeout(() => {
      void release();
      setMessage("Package released after 10 minutes of inactivity. The inventory is saved.");
    }, 600_000);
  }

  function cancel() {
    operation.current?.abort();
    void release();
  }

  const trackAnalysis = useCallback((active:boolean, expired=false) => {
    setAnalyzing(active);
    if (active) clearTimeout(timer.current);
    else if (expired) void release();
    else expireLater();
  }, []);

  async function importFiles(files: File[]) {
    if (busy || !files.length) return;
    await act(async () => {
      packageFormat(files.map(f => f.name));
      packageSize(files.map(f => f.size));
      const controller = new AbortController();
      operation.current = controller;
      setMessage("");
      try {
        await release();
        controller.signal.throwIfAborted();
        const result = await uploadPackage(files, controller.signal, setProgress);
        const libs = result.build.inventory.libraries.length;
        session.current = { id: result.id, buildId: result.build.id };
        setAttached(result.build.id);
        expireLater();
        await refresh(result.build.id);
        setMessage(!libs ? "Inventory ready. No native libraries found." : reconstruct && result.build.id === build?.id
          ? "Package attached. Choose a library to analyze its functions." : "Inventory ready. Analyze the application or open Inventory to run Ghidra.");
      } catch (e) {
        if (controller.signal.aborted) setMessage("Upload or analysis cancelled.");
        else throw e;
      } finally { operation.current = null; setProgress(undefined); }
    });
  }

  function downloadFunctions(format: "project" | "apk", functions: RecoveredFunction[]) {
    if (!build || busy || !functions.length) return;
    void act(async () => {
      const controller = new AbortController();
      operation.current = controller;
      setExporting(format); setNotice(""); setMessage("");
      try {
        await exportReconstruction(build, functions, format, controller.signal);
        setNotice((format === "apk" ? "Test APK" : "Android Studio project") + " ready · " + functions.length + " selected.");
      } catch (e) {
        if (controller.signal.aborted) setNotice("Reconstruction cancelled.");
        else throw e;
      } finally { operation.current = null; setExporting(undefined); }
    });
  }

  function runGhidra(paths = checked, discover = false) {
    const current = session.current;
    if (busy || !current || current.buildId !== build?.id || !paths.length) return;
    const queue = [...paths];
    void act(async () => {
      const controller = new AbortController();
      operation.current = controller;
      clearTimeout(timer.current);
      setNotice(""); setMessage(""); setDiff(undefined);
      let done = 0;
      try {
        for (const path of queue) {
          controller.signal.throwIfAborted();
          setProgress({ stage: "native", path, done, total: queue.length });
          const previous = build.native[path];
          const repeatDiscovery = previous?.status === "complete" && previous.inventory.analysis?.discovered !== undefined;
          const saved = await analyzeLibrary(current.id, path, controller.signal, discover || repeatDiscovery);
          controller.signal.throwIfAborted();
          setBuild(saved);
          setChecked(paths => paths.filter(p => p !== path));
          done++;
        }
        setNotice("Ghidra finished · " + done + " of " + queue.length + " saved.");
      } catch (e) {
        if (controller.signal.aborted || (e instanceof ApiError && e.status === 410)) void release();
        const reason = controller.signal.aborted ? "Analysis cancelled." : errorMessage(e);
        setNotice(reason + " " + done + " of " + queue.length + " saved.");
        const saved = await request<{ build: AndroidBuild }>("/mobile/" + current.buildId).catch(() => undefined);
        if (saved) setBuild(saved.build);
      } finally {
        operation.current = null;
        setProgress(undefined);
        expireLater();
      }
    });
  }

  function reset() { setBaseline(""); setReviewed(false); setDiff(undefined); }
  async function act(task: () => Promise<void>) {
    setBusy(true); setError(null);
    try { await task(); } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  }
  async function refresh(id?: string) {
    const seq = ++revision.current;
    const { builds, invalid } = await request<{ builds: BuildSummary[]; invalid: number }>("/mobile");
    if (seq !== revision.current) return;
    setRows(builds);
    if (invalid) setError(invalid + " unreadable inventory files omitted.");
    const key = id && builds.some(b => b.id === id) ? id : builds[0]?.id;
    const response = key ? await request<{ build: AndroidBuild }>("/mobile/" + key) : undefined;
    if (seq !== revision.current) return;
    if (session.current && session.current.buildId !== key) void release();
    if (key !== build?.id) { setMessage(""); setNotice(""); setArea("application"); }
    reset(); setBuild(response?.build);
  }
  useEffect(() => {
    void act(() => refresh());
    window.addEventListener("pagehide", cancel);
    return () => { revision.current++; window.removeEventListener("pagehide", cancel); cancel(); };
  }, []);

  function pick(id = "") {
    if (busy) return;
    selected.current = id;
    file.current?.click();
  }
  async function upload(input: File) {
    const controller = new AbortController();
    operation.current = controller;
    setMessage(""); setNotice("");
    try {
      const saved = await uploadMetadata(input, selected.current, controller.signal, setProgress);
      await refresh(saved.build.id);
      setMessage(selected.current ? "Ghidra artifact imported." : "Inventory imported.");
    } catch (e) {
      if (controller.signal.aborted) setMessage("Import cancelled.");
      else throw e;
    } finally { operation.current = null; setProgress(undefined); }
  }
  const candidates = rows?.filter(row => row.packageName === build?.inventory.packageName && row.id !== build?.id) ?? [];
  const previous = candidates.find(row => row.id === baseline);
  const check = previous && (!previous.signerSha256 || previous.signerSha256 !== build?.inventory.signerSha256);
  return <section className="page mobile-page">
    <input type="file" ref={picker} hidden multiple accept=".apk,.aab,.apks,.xapk" aria-label="Android package files" onChange={event => {
      const files = Array.from(event.currentTarget.files ?? []); event.currentTarget.value = "";
      void importFiles(files);
    }} />
    <input type="file" ref={file} hidden accept=".json,application/json" onChange={event => {
      const input = event.currentTarget.files?.[0]; event.currentTarget.value = "";
      if (input) void act(() => upload(input));
    }} />
    <div className="pagebar">
      <div className="page-title"><h1>Mobile</h1><span className="muted">Android</span></div>
      <div className="actions">
        <Button className="button" disabled={busy} onClick={() => act(() => refresh(build?.id))}>Refresh</Button>
        <Button className="button" disabled={busy} onClick={() => pick()}><Plus size={12} />Import JSON</Button>
      </div>
    </div>
    <div className="mobile-body">
      <ErrorBanner message={error} />
      {!rows && busy && <Loading />}
      {(!reconstruct || (progress && progress.stage !== "native")) && <div className={"mobile-drop" + (dragging ? " is-dragging" : "")}
        {...packageDropHandlers(busy, setDragging, files => void importFiles(files))}>
        {progress && progress.stage !== "native" ? <AnalysisProgress state={progress} onCancel={cancel} /> :
          <div className="mobile-drop-content">
            <span className="mobile-drop-icon"><ArrowUp size={19} /></span>
            <div className="mobile-drop-copy">
              <strong>{dragging ? "Release to analyze" : "Drop Android files here"}</strong>
              <span className="muted">APK, AAB, APKS or XAPK · Up to 256 MiB</span>
              <span className="muted">For split APKs, select the base and its splits together.</span>
            </div>
            <Button className="button primary" disabled={busy} onClick={() => picker.current?.click()}>Choose files</Button>
          </div>}
      </div>}
      {(!reconstruct || attached) && <div className="mobile-row mobile-policy">
        <span className="muted">Only upload apps you own or may inspect. Files stay local and are never launched.</span>
        {attached && <Button className="button" disabled={busy} onClick={() => {
          void release(); setMessage("Package released. The inventory is saved.");
        }}>Release files</Button>}
      </div>}
      {message && <div className="mobile-message" role="status"><CheckCircle2 size={15} />{message}</div>}
      {!rows?.length && <details className="mobile-guide">
        <summary><File size={14} /> How local analysis works</summary>
        <p>Docker reads packages offline. The inventory and requested analysis are saved locally. Source previews are opt-in. Uploaded files are released when you leave Mobile or after 10 minutes of inactivity.</p>
        <p>Use Import JSON to open an inventory without Docker.</p>
      </details>}
      {build && rows && <>
        <div className="mobile-row mobile-controls">
          <Select aria-label="Android build" value={build.id} disabled={busy} options={options(rows)} prefix="Build" onValueChange={id => act(() => refresh(id))} />
          <div className="mobile-modes" role="group" aria-label="Mobile workspace">
            {(["application","inventory","lab"] as const).map(value=>
              <Button key={value} className="button" disabled={busy || (value==="lab" && !build.inventory.libraries.length)}
                aria-pressed={area===value} onClick={() => { setArea(value); setMessage(""); setNotice(""); }}>
                {value==="lab" && <Code size={14}/>}
                {value==="inventory" ? "Inventory" : value==="lab" ? "Function Lab" : "Application"}
              </Button>)}
          </div>
          <Button className="button" disabled={busy} onClick={() => setRemove(true)} aria-label="Remove inventory"><Trash size={14} /></Button>
        </div>
        {area==="application" ? <ApplicationStudio key={build.id} build={build} busy={working}
          upload={attached===build.id ? session.current?.id : undefined} track={trackAnalysis}
          attach={()=>picker.current?.click()} baselines={candidates} showInventory={()=>setArea("inventory")} />
        : reconstruct ? <>
          {progress?.stage === "native" && <AnalysisProgress state={progress} onCancel={cancel} />}
          <MobileReconstruction key={build.id} build={build} busy={busy} attached={attached === build.id}
            attach={() => picker.current?.click()} importSymbols={() => pick(build.id)} analyze={(path, discover) => runGhidra([path], discover)} download={downloadFunctions}
            cancel={() => operation.current?.abort()} exporting={exporting} notice={notice} />
        </> : <>
        <div key={build.id}>
          <MobileInventory build={build} onSymbols={() => pick(build.id)} controls={{
            enabled: attached === build.id, busy, checked, change: setChecked, run: () => runGhidra(), progress, cancel, notice,
          }} />
        </div>
        <section className="mobile-section">
          <h2>Compare builds</h2>
          {!candidates.length ? <p className="muted">Import another build with the same application ID to compare changes.</p> :
            <div className="mobile-row">
              <Select prefix="Baseline" aria-label="Comparison baseline" value={baseline} disabled={busy}
                options={[{ value: "", label: "Choose an earlier build" }, ...options(candidates)]}
                onValueChange={id => { reset(); setBaseline(id); }} />
              <Button className="button primary" disabled={busy || !baseline || (!!check && !reviewed)}
                onClick={() => act(async () => {
                  const value = await request<{ diff: BuildComparison }>("/mobile/" + build.id + "/diff", { method: "POST", body: JSON.stringify({ baseline, reviewed }) });
                  setDiff(value.diff);
                })}>Compare</Button>
            </div>}
          {check && <div className="mobile-review">
            <p>Signing certificates differ or one is unknown.</p>
            <code>Baseline · {previous.signerSha256 ?? "unknown"}</code>
            <code>Selected · {build.inventory.signerSha256 ?? "unknown"}</code>
            <label><Checkbox checked={reviewed} disabled={busy} onCheckedChange={v => { setReviewed(v); setDiff(undefined); }} />I reviewed these identities and want to compare the builds.</label>
          </div>}
        </section>
        {diff && <MobileComparison diff={diff} />}
        </>}
        <Dialog open={remove} onOpenChange={setRemove}>
          <DialogTitle>Remove saved inventory?</DialogTitle>
          <p>Delete the inventory, symbols, sources, recovered resources, plans and validation results for {build.inventory.packageName} ({build.id.slice(0, 8)}) from OpenHack. Original files and exported projects stay on your computer.</p>
          <div className="actions">
            <Button className="button" onClick={() => setRemove(false)}>Cancel</Button>
            <Button className="button primary" onClick={() => act(async () => {
              setRemove(false);
              await request("/mobile/" + build.id, { method: "DELETE", body: "{}" });
              setBuild(undefined); await refresh();
            })}>Remove</Button>
          </div>
        </Dialog>
      </>}
    </div>
  </section>;
}
