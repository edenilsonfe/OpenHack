import { useEffect, useRef, useState } from "react";
import { componentKey, type AndroidBuild, type BuildComparison, type BuildSummary } from "../../../src/shared/android-artifacts";
import { comparisonMarkdown, mobileMarkdown } from "../../../src/shared/android-report";
import { errorMessage, request } from "../api";
import { Button } from "../components/controls/Button";
import { Checkbox } from "../components/controls/Checkbox";
import { Dialog, DialogTitle } from "../components/controls/Dialog";
import { Select } from "../components/controls/Select";
import { File, Plus, Trash } from "../components/nucleo-icons";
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
  return rows.map(row => ({ value: row.id, label: row.packageName + " · " + (row.versionName ?? row.versionCode) + " · " + row.id.slice(0, 8) }));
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
    <p className="muted">Signing identity · {diff.identity} &nbsp; APK size · {diff.byteDelta.toLocaleString()} B &nbsp; DEX count · {diff.dexDelta}</p>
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
export function MobileInventory({ build, onSymbols }: { build: AndroidBuild; onSymbols: () => void }) {
  const apk = build.inventory;
  return <>
    <div className="mobile-row">
      <div><h2>{apk.packageName}</h2><p className="muted">{build.source === "import" ? "Imported inventory" : "Local SDK"} · {apk.tool.name} {apk.tool.version} · {new Date(build.createdAt).toLocaleString()}</p></div>
      <div className="actions">
        <Button className="button" onClick={() => download("inventory.json", apk)}>Inventory JSON</Button>
        <Button className="button" onClick={() => download("android-report.md", mobileMarkdown(build))}>Markdown</Button>
      </div>
    </div>
    <div className="mobile-metrics">
      {[
        ["Version", (apk.versionName ?? "—") + " (" + apk.versionCode + ")"],
        ["Min / target SDK", (apk.minSdk ?? "?") + " / " + (apk.targetSdk ?? "?")],
        ["APK size", bytes(apk.bytes)], ["Files", apk.files.count.toLocaleString()],
      ].map(([label, value]) => <div key={label}><span className="muted">{label}</span><strong>{value}</strong></div>)}
    </div>
    <div className="mobile-identity">
      <span>APK SHA-256</span><code>{build.id}</code>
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
      <div className="mobile-row"><h2>Native libraries</h2>{!!apk.libraries.length && <Button className="button" onClick={onSymbols}>Import Ghidra JSON</Button>}</div>
      {!apk.libraries.length && <p className="muted">Not applicable. This APK contains no native libraries.</p>}
      {apk.libraries.map(lib => {
        const item = build.native[lib.path];
        return <details className="mobile-list" key={lib.path}>
          <summary>{lib.path} · {bytes(lib.bytes)} · Symbols {item?.status ?? "unavailable"}</summary>
          <code>SHA-256 · {lib.sha256}</code>
          {item?.status === "complete" && <>
            <p>Ghidra {item.inventory.tool.version} · {item.source}{item.inventory.project && " · " + item.inventory.project}</p>
            <Names label="Exports" rows={item.inventory.exports} />
            <Names label="Dependencies" rows={item.inventory.dependencies} />
            <Button className="button" onClick={() => download("symbols.json", item.inventory)}>Download symbols</Button>
          </>}
        </details>;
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
  const [busy, setBusy] = useState(false);
  const [remove, setRemove] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const selected = useRef<string>("");
  const revision = useRef(0);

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
    reset(); setBuild(response?.build);
  }
  useEffect(() => { void act(() => refresh()); return () => { revision.current++; }; }, []);

  function pick(id = "") {
    if (busy) return;
    selected.current = id;
    file.current?.click();
  }
  async function upload(input: File) {
    if (input.size > 64 * 1024 || !/\.json$/i.test(input.name)) throw new Error("Choose inventory JSON up to 64 KiB. Use the local CLI for APKs and larger inventories.");
    const path = selected.current ? "/mobile/" + selected.current + "/symbols" : "/mobile";
    const saved = await request<{ build: AndroidBuild }>(path, { method: "POST", body: await input.text() });
    await refresh(saved.build.id);
  }
  const candidates = rows?.filter(row => row.packageName === build?.inventory.packageName && row.id !== build?.id) ?? [];
  const previous = candidates.find(row => row.id === baseline);
  const check = previous && (!previous.signerSha256 || previous.signerSha256 !== build?.inventory.signerSha256);
  return <section className="page mobile-page">
    <input type="file" ref={file} hidden accept=".json,application/json" onChange={event => {
      const input = event.currentTarget.files?.[0]; event.currentTarget.value = "";
      if (input) void act(() => upload(input));
    }} />
    <div className="pagebar">
      <div className="page-title"><h1>Mobile</h1><span className="muted">Android</span></div>
      <div className="actions">
        <Button className="button" disabled={busy} onClick={() => act(() => refresh(build?.id))}>Refresh</Button>
        <Button className="button primary" disabled={busy} onClick={() => pick()}><Plus size={12} />Import JSON</Button>
      </div>
    </div>
    <div className="mobile-body">
      <ErrorBanner message={error} />
      {!rows && busy && <Loading />}
      <details className="mobile-guide" open={!rows?.length}>
        <summary><File size={14} /> Local APK review</summary>
        <p>Import a build inventory or use the CLI with the isolated SDK image. Only review apps you own or have permission to inspect.</p>
        <code>openhack mobile import app.apk</code>
        <p>For a library, import its symbol inventory below or run the optional Ghidra image. Refresh after a CLI import.</p>
        <code>openhack mobile native &lt;build-id&gt; app.apk lib/arm64-v8a/libexample.so</code>
        <p className="muted">One APK per build. Bundles and split APKs are unsupported. No app is installed or launched.</p>
      </details>
      {build && rows && <>
        <div className="mobile-row mobile-controls">
          <Select aria-label="Android build" value={build.id} disabled={busy} options={options(rows)} prefix="Build" onValueChange={id => act(() => refresh(id))} />
          <Button className="button" disabled={busy} onClick={() => setRemove(true)} aria-label="Remove inventory"><Trash size={14} /></Button>
        </div>
        <div key={build.id}>
          <MobileInventory build={build} onSymbols={() => pick(build.id)} />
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
        <Dialog open={remove} onOpenChange={setRemove}>
          <DialogTitle>Remove saved inventory?</DialogTitle>
          <p>Delete the metadata and symbols for {build.inventory.packageName} ({build.id.slice(0, 8)}) from OpenHack. The original APK stays on your computer.</p>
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
