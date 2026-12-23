import { useMemo, useState } from "react";
import type { AndroidBuild } from "../../../src/shared/android-artifacts";
import {
  evidenceKey, javaMethod, MAX_REBUILT_FUNCTIONS, model, reconstructionIndex, returnModelKey, type RecoveredFunction,
} from "../../../src/shared/ghidra-reconstruction";
import { Button, Checkbox, Input, Select } from "../components/controls";
import { Code, File, Play, Search } from "../components/nucleo-icons";
import "./reconstruction.css";

type Props = {
  build: AndroidBuild;
  busy: boolean;
  attached: boolean;
  attach: () => void;
  importSymbols: () => void;
  analyze: (path: string, discover: boolean) => void;
  download: (format: "project" | "apk", rows: RecoveredFunction[]) => void;
  cancel: () => void;
  exporting?: "project" | "apk";
  notice: string;
};
type State = "ready" | "review" | "data" | "unknown";
const labels: Record<State, string> = { ready: "Ready", review: "Needs review", data: "Data", unknown: "Untyped" };
type Row = {
  key: string;
  name: string;
  path: string;
  status: State;
  entry?: string;
  internal?: boolean;
  fn?: RecoveredFunction;
};
const base = (path: string) => path.split("/").pop()!;

function MethodPreview({ fn, position }: { fn: RecoveredFunction; position: number }) {
  const [values, setValues] = useState<string[]>([]);
  const scalar = model(fn);
  const inputs = scalar.parameters.map((_, i) => values[i] ?? "0");
  const valid = inputs.every(value => /^-?\d{1,10}$/.test(value) && Number(value) >= -2147483648 && Number(value) <= 2147483647);
  return <>
    <pre className="rebuild-code"><code>{javaMethod(fn, position)}</code></pre>
    <div className="rebuild-test">
      {scalar.parameters.map((param, i) => <label key={param}>{param}
        <Input aria-label={"Argument " + param} value={inputs[i]} maxLength={11} autoComplete="off" spellCheck={false}
          onChange={event => {
            const next = [...inputs];
            next[i] = event.currentTarget.value;
            setValues(next);
          }} />
      </label>)}
      <output aria-live="polite">
        <span className="muted">{inputs.length ? "Return value" : "Constant return"}</span>
        <strong>{valid ? scalar.evaluate(inputs.map(Number)) : "Enter signed 32-bit integers"}</strong>
      </output>
    </div>
    <p className="muted">{fn.field
      ? "Field read model. Supply the value of one " + (fn.field === "u8" ? "unsigned byte" : "32-bit integer") + " field. No object data was recovered."
      : "This evaluates a 32-bit return expression. Check it against known inputs. It does not call the native library."}</p>
  </>;
}

function explanation(row: Row) {
  if (row.name === "mono_aot_file_info") {
    return "This Mono AOT descriptor holds metadata. It contains no managed method body that the function builder can use.";
  }
  if (row.status === "data") return "This export is data. It has no executable function body.";
  if (row.status === "unknown") return "This symbol has no recorded function type. Reanalyze its library to check for supported expressions.";
  return "Ghidra identified the function but could not provide a supported return expression. This includes calls, complex memory access, branches and functions outside the analysis limits.";
}

export function MobileReconstruction({ build, busy, attached, attach, importSymbols, analyze, download, exporting, cancel, notice }: Props) {
  const index = useMemo(() => reconstructionIndex(build), [build]);
  const [path, setPath] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<string>(index.functions.length ? "ready" : "");
  const [focus, setFocus] = useState("");
  const [selection, setSelection] = useState<string[]>([]);
  const [limit, setLimit] = useState(50);
  const [examplesOnly, setExamplesOnly] = useState(false);

  const info = index.libraries.find(lib => lib.path === path);
  const selected = useMemo(() => {
    const ready = new Map(index.functions.map(f => [evidenceKey(f), f]));
    return selection.flatMap(k => ready.get(k) ?? []);
  }, [selection, index]);
  const checked = new Set(selected.map(evidenceKey));
  const options = useMemo(() => {
    const saved = new Map(index.libraries.map(l => [l.path, l]));
    return [{ value: "", label: "All libraries" }, ...build.inventory.libraries.map(lib => {
      const row = saved.get(lib.path);
      return { value: lib.path, label: lib.path, detail: row ? row.ready.length + " ready" : "Not analyzed" };
    })];
  }, [index, build]);
  const matches = useMemo(() => {
    const out: Row[] = [];
    const search = query.trim().toLowerCase();
    for (const lib of index.libraries) {
      if (path && lib.path !== path) continue;
      const ready = new Map(lib.ready.map(fn => [fn.name, fn]));
      function add(name: string, status: State, entry?: string, internal?: boolean) {
        if (filter && status !== filter) return;
        if (search && !(name + " " + lib.path).toLowerCase().includes(search)) return;
        out.push({ key: evidenceKey({ path: lib.path, name }), name, path: lib.path, status, entry, internal, fn: ready.get(name) });
      }
      for (const fn of lib.functions) add(fn.name, fn.i32 || fn.field ? "ready" : "review", fn.entry, fn.internal);
      for (const name of lib.data) add(name, "data");
      for (const name of lib.unknown) add(name, "unknown");
    }
    return out.sort((a, b) => Number(!!b.fn) - Number(!!a.fn));
  }, [index, query, filter, path]);
  const { counts, examples, available, fields, constants } = useMemo(() => {
    const counts = new Map<string, number>();
    const examples: Row[] = [];
    const available = matches.filter(row => row.fn);
    let fields = 0, constants = 0;
    for (const row of available) {
      const fn = row.fn!;
      const key = returnModelKey(fn);
      if (!counts.has(key)) examples.push(row);
      counts.set(key, (counts.get(key) ?? 0) + 1);
      if (fn.field) fields++;
      if (fn.i32?.length === 1 && typeof fn.i32[0] === "number") constants++;
    }
    return { counts, examples, available, fields, constants };
  }, [matches]);
  const grouped = examplesOnly && examples.length < available.length;
  const rows = grouped ? examples : matches;
  const current = rows.find(row => row.key === focus) ?? rows[0];
  const sameModel = current?.fn ? counts.get(returnModelKey(current.fn)) ?? 1 : 0;
  const visible = rows.slice(0, limit);
  const ready = grouped ? examples : available;
  const allChecked = !!ready.length && ready.every(row => checked.has(row.key));
  const canAdd = selected.length < MAX_REBUILT_FUNCTIONS;
  const clearView = () => { setFocus(""); setLimit(50); setExamplesOnly(false); };
  function chooseLibrary(value: string) {
    setPath(value); setQuery(""); setFilter(""); clearView();
  }
  const tally = [
    ["ready", path ? info?.ready.length ?? 0 : index.functions.length],
    ["review", path ? (info?.functions.length ?? 0) - (info?.ready.length ?? 0) : index.declared - index.functions.length],
    ["data", path ? info?.data.length ?? 0 : index.objects], ["unknown", path ? info?.unknown.length ?? 0 : index.untyped],
  ] as const;
  const isMono = index.libraries.some(lib => lib.data.includes("mono_aot_file_info"));

  return <section className="rebuild" aria-label="Reconstruct from Ghidra">
    <div className="mobile-row">
      <div>
        <h2>Function Lab · Reconstruct from Ghidra</h2>
        <p className="muted">{index.libraries.length} of {build.inventory.libraries.length} libraries analyzed · {index.declared} identified functions</p>
      </div>
      <div className="actions">
        <Button className="button" disabled={busy} onClick={importSymbols}>Import Ghidra JSON</Button>
        <Button className="button" disabled={busy || !selected.length} onClick={() => download("project", selected)}>
          <File size={14} />Android Studio ZIP
        </Button>
        <Button className="button primary" disabled={busy || !selected.length} onClick={() => download("apk", selected)}>
          <Play size={13} />Build test APK
        </Button>
      </div>
    </div>
    <p>Choose native functions to generate editable Java methods and an offline test app. Screens, managed code and the original signing identity are outside this reconstruction.</p>
    <div className="rebuild-stats">
      {tally.map(([status, count]) => <Button key={status} className="rebuild-stat"
        aria-pressed={filter === status} onClick={() => { setFilter(filter === status ? "" : status); setQuery(""); clearView(); }}>
        {labels[status]}<strong>{count.toLocaleString()}</strong>
      </Button>)}
    </div>
    {isMono && <p className="mobile-note">Mono AOT detected. <b>mono_aot_file_info</b> is data. Use Discover functions to look for unnamed native routines in a selected library.</p>}
    {!!index.legacy && <p className="muted">{index.legacy} symbol-only {index.legacy === 1 ? "record" : "records"}. Choose a library and analyze it again to capture return expressions.</p>}
    {index.libraries.some(lib => lib.limited) && <p className="muted">Some symbol lists or analysis passes reached their limits. Counts reflect saved evidence only.</p>}
    <div className="rebuild-filters">
      <Select aria-label="Filter by native library" value={path} onValueChange={chooseLibrary} options={options} disabled={busy}/>
      <label className="search"><Search size={14} /><Input type="search" aria-label="Filter Ghidra symbols"
        value={query} placeholder="Find a symbol or library" onChange={e => { setQuery(e.currentTarget.value); clearView(); }} /></label>
      <Button className="button" onClick={() => chooseLibrary("")}>Clear filters</Button>
    </div>
    <div className="mobile-row rebuild-action">
      <div className="muted">{path
        ? info ? "Ghidra " + info.version + " · " + info.source + " · " + info.ready.length + " ready" + (info.omitted ? " · " + info.omitted + " export names omitted" : "") : "No results for this library."
        : "Choose a library to run Ghidra on the attached package."}</div>
      {attached ? <div className="actions">
        {info?.discovered === undefined && <Button className="button" disabled={busy || !path} onClick={() => analyze(path, false)}>Analyze exports</Button>}
        <Button className="button primary" disabled={busy || !path} onClick={() => analyze(path, true)}>
          <Play size={13} />Discover functions
        </Button>
      </div> : <Button className="button" disabled={busy} onClick={attach}>Attach original package</Button>}
    </div>
    {info?.discovered !== undefined && <p className="muted">{info.discovered.toLocaleString()} internal candidates found · {info.attempted !== undefined && info.attempted.toLocaleString() + " checked · "}{info.functions.filter(f => f.internal).length.toLocaleString()} retained. FUN_ labels refer to addresses. Original method names are unknown.</p>}
    {!!available.length && <div className="mobile-row rebuild-summary">
      <span className="muted">{available.length} ready · {counts.size} distinct return {counts.size === 1 ? "expression" : "expressions"} · {constants} constant returns · {fields} field reads · {available.length - fields - constants} parameter expressions</span>
      {examples.length < available.length && <label>
        <Checkbox aria-label="Show one per expression" checked={grouped} disabled={busy}
          onCheckedChange={v => { clearView(); setExamplesOnly(v); }} />
        Show one per expression
      </label>}
    </div>}
    {grouped && <p className="muted">Showing one example of each return expression. Filtering keeps your selection, including hidden functions.</p>}
    {exporting && <div className="mobile-row rebuild-action" role="status">
      <span>{exporting === "apk" ? "Compiling and signing locally…" : "Preparing Android Studio project…"}</span>
      <Button className="button" onClick={cancel}>Cancel</Button>
    </div>}
    {notice && <p role="status">{notice}</p>}
    <div className="rebuild-workbench">
      <div className="rebuild-list">
        <div className="mobile-row rebuild-list-bar">
          <label><Checkbox aria-label="Select all matching ready functions" disabled={busy || !ready.length || (!canAdd && !allChecked)}
            checked={allChecked} onCheckedChange={v => {
              const keys = new Set(ready.map(r => r.key));
              setSelection(v ? [...new Set([...checked, ...keys])].slice(0, MAX_REBUILT_FUNCTIONS)
                : [...checked].filter(key => !keys.has(key)));
            }} />
            Select all ({ready.length}) · {selected.length} selected
          </label>
          <Button className="button" disabled={busy || !checked.size} onClick={() => setSelection([])}>Clear selection</Button>
        </div>
        {(!canAdd || ready.length > MAX_REBUILT_FUNCTIONS) && <p className="muted">Up to {MAX_REBUILT_FUNCTIONS} functions per export.</p>}
        <div className="rebuild-items">
          {visible.map(row => <div key={row.key} className={"rebuild-item" + (row === current ? " active" : "")}>
            {row.fn ? <Checkbox aria-label={"Select " + row.name + " in " + row.path} checked={checked.has(row.key)}
              disabled={busy || (!checked.has(row.key) && !canAdd)} onCheckedChange={v => {
                if (v) checked.add(row.key); else checked.delete(row.key);
                setSelection([...checked]); setFocus(row.key);
              }} /> : <span className="rebuild-spacer" />}
            <Button className="rebuild-pick" aria-pressed={row === current} onClick={() => setFocus(row.key)}>
              <span>{row.name}</span>
              <small className="muted">{row.fn?.field ? "Field read" : row.fn?.i32?.length === 1 && typeof row.fn.i32[0] === "number" ? "Constant" : labels[row.status]} · {base(row.path)}</small>
            </Button>
          </div>)}
          {!rows.length && <p className="muted">No matching symbols. Clear the filters or choose a library to analyze.</p>}
          {limit < rows.length && <Button className="button" onClick={() => setLimit(limit + 50)}>Show more ({rows.length - limit})</Button>}
        </div>
      </div>
      <div className="rebuild-preview">
        {current ? <>
          <div className="rebuild-label"><Code size={14} />{current.fn ? "Java preview" : labels[current.status]}</div>
          <h3>{current.name}</h3>
          <div className="muted">{current.path} {current.entry && " · " + current.entry + (current.internal ? " · Internal candidate" : " · Exported function")}</div>
          {sameModel > 1 && <p className="muted">{sameModel} matching functions share this return expression. Their original roles may differ.</p>}
          {current.fn ? <MethodPreview key={current.key} fn={current.fn}
            position={checked.has(current.key) ? [...checked].indexOf(current.key) : selected.length} /> : <p>{explanation(current)}</p>}
          {!path && <Button className="button" disabled={busy} onClick={() => chooseLibrary(current.path)}>View this library</Button>}
        </> : <p className="muted">When a supported return expression is available, select it to inspect the generated method.</p>}
      </div>
    </div>
    <p className="muted">The ZIP includes a map to the Ghidra artifacts. The test APK uses a new disposable certificate each time and may require removing a previous test build before reinstalling.</p>
  </section>;
}
