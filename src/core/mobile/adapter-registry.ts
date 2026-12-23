import type { AndroidBuild } from "../../shared/android-artifacts";
import { classifySymbols, model, reconstructionIndex } from "../../shared/ghidra-reconstruction";
import { adapterKey, type Fragment, type Evidence, type Artifact } from "../../shared/mobile/application-ir";
import { sha } from "./application-graph";

export type Reader = "resources" | "dex" | "managed" | "flutter" | "javascript";
export type Probe = (reader: Reader, input: Buffer, source: boolean, signal: AbortSignal, symbols?: Buffer) => Promise<unknown>;
export type AnalysisContext = { build: AndroidBuild; bytes?: Buffer; symbols?: Buffer; source: boolean; signal: AbortSignal; probe: Probe };
export interface MobileAnalysisAdapter {
  id: string;
  revision: number;
  needsPackage: boolean;
  supportsSource?: boolean;
  fingerprint?(ctx: AnalysisContext): string;
  analyze(ctx: AnalysisContext): Promise<unknown>;
}
export function emptyFragment(id: string, build: AndroidBuild, revision = 1): Fragment {
  return { version: 1, buildId: build.id, adapter: id, revision, items: [], edges: [], signals: [], gaps: [] };
}
const inventory: MobileAnalysisAdapter = {
  id: "inventory", revision: 1, needsPackage: false,
  async analyze({build}) {
    const f = emptyFragment(this.id,build);
    const apk = build.inventory;
    const proof: Evidence = { module: "inventory:base", site: "AndroidManifest.xml", origin: "observed" };
    f.items.push({id:proof.module, kind:"module", sha256:build.id, name:apk.packageName, category:apk.format, bytes:apk.bytes, proof});
    const indicator = (technology: string, name: string, hint = true) => {
      f.signals.push({ technology, indicator:name, proof:{...proof, site:name}, strength:hint ? "hint" : "structure" });
    };
    indicator("Android","AndroidManifest.xml",false);
    if (apk.dex.count) indicator("Android","DEX bytecode",false);
    if (apk.libraries.length) indicator("Native","Native library inventory",false);
    const libs = apk.libraries.map(l=>l.path.split("/").at(-1));
    for (const [needle, name] of [["libflutter.so","Flutter"],["libassembly-store.so",".NET Android"],
      ["libmonosgen-2.0.so","Mono"],["libhermes.so","Hermes"],["libreactnative.so","React Native"],
      ["libunity.so","Unity"],["libil2cpp.so","Unity"]] as const) {
      if (libs.includes(needle)) indicator(name,needle);
    }
    for (const [pkg,name] of [["kotlin","Kotlin"],["androidx.compose","Compose"],["io.flutter","Flutter"],["com.facebook.react","React Native"]] as const) {
      if (apk.dex.packages.some(p=> p===pkg || p.startsWith(pkg+"."))) indicator(name,pkg);
    }
    for (const [i,entry] of apk.components.entries()) {
      // An Activity may host multiple destinations. Keep this as a declaration.
      const id = "inventory:c"+i;
      f.items.push({id, kind:entry.type==="service"?"service":"type",name:entry.name,category:entry.type,proof});
      f.edges.push({from:proof.module,to:id,relation:"contains",proof});
    }
    if (build.source==="import") f.gaps.push("Imported metadata. Attach the matching package to recover application content.");
    return f;
  },
};

const native: MobileAnalysisAdapter = {
  id: "native", revision: 2, needsPackage: false, supportsSource: true,
  fingerprint: ctx => sha(JSON.stringify(ctx.build.native)),
  async analyze({build}) {
    const f = emptyFragment(this.id,build,this.revision);
    const models = new Map(reconstructionIndex(build).functions.map(fn=>[fn.path+"#"+fn.name,fn]));
    let checked = 0, limited = false;
    for (const [index,lib] of build.inventory.libraries.entries()) {
      const module = "native:m"+index;
      const proof: Evidence = { module, site:lib.path, origin:"observed" };
      f.items.push({ id:module, name:lib.path, kind:"module", category:"ELF candidate", abi:lib.path.split("/")[1],
        sha256: lib.sha256, bytes: lib.bytes, proof });
      const record = build.native[lib.path];
      if (record?.status !== "complete") continue;
      checked++;
      const symbols = classifySymbols(record.inventory);
      limited ||= symbols.limited;
      for (const [i,name] of record.inventory.dependencies.entries()) {
        const id = module+":d"+i;
        f.items.push({ id, name, kind:"dependency", category:"Native",proof });
        f.edges.push({from:module,to:id,relation:"depends_on",proof});
      }
      const byName = new Map(symbols.functions.map((fn,i)=>[fn.name,module+":f"+i]));
      for (const [i,fn] of symbols.functions.entries()) {
        const id = module+":f"+i;
        const recovered = models.get(lib.path+"#"+fn.name);
        const row: Artifact = {id, name:fn.name,kind:"method",category: recovered?"Return model":"Native function",
          proof:{module,site:fn.entry,origin:recovered?"decompiled":"observed"}};
        if (recovered) {
          const m = model(recovered);
          row.signature = "(" + m.parameters.join(", ") + ") → int32";
          // A single, pure scalar projection can supply an input transformation.
          // Multi-input expressions and field reads remain in Function Lab.
          if (m.parameters.length===1 && recovered.i32) {
            row.operation={kind:"i32",tokens:recovered.i32};
            row.category="Signed integer transformation";
          }
          if (m.expression.length <= 98304) row.source = {language:"text",text:m.expression,origin:"decompiled",partial:true};
        }
        for (const callee of fn.calls ?? []) {
          const to=byName.get(callee);
          if (to) f.edges.push({from:id,to,relation:"calls",proof:{module,site:fn.entry,origin:"observed"}});
        }
        f.items.push(row);
        f.edges.push({from:module,to:id,relation:"contains",proof});
      }
    }
    if (checked) f.signals.push({technology:"Native", indicator:"Ghidra symbols",strength:"implementation",
      proof:{module:f.items.find(x=>x.kind==="module" && build.native[x.name]?.status==="complete")!.id,site:"Ghidra",origin:"observed"}});
    if (limited) f.gaps.push("Ghidra coverage is partial. Function Lab models return values only.");
    if (checked < build.inventory.libraries.length) f.gaps.push("Some native libraries have no Ghidra analysis. Choose them in Inventory.");
    return f;
  },
};
function isolated(id: Reader): MobileAnalysisAdapter {
  return { id, revision:["flutter","managed","resources","dex"].includes(id) ? 2 : 1, needsPackage:true,
    fingerprint: ctx=> id==="flutter" && ctx.symbols ? sha(ctx.symbols) : "",
    async analyze(ctx) {
      if (!ctx.bytes) throw new Error("Missing package.");
      return ctx.probe(id,ctx.bytes,ctx.source,ctx.signal,id==="flutter" ? ctx.symbols : undefined);
    } };
}

// The registry is built from trusted application code. API requests can select
// registered readers only. They never supply scripts, commands or image names.
export class AdapterRegistry {
  private readonly readers = new Map<string,MobileAnalysisAdapter>();
  constructor(adapters: MobileAnalysisAdapter[] = [inventory,native,isolated("resources"),isolated("managed"),
    isolated("dex"),isolated("flutter"),isolated("javascript")]) {
    for (const a of adapters) {
      if (this.readers.has(adapterKey.parse(a.id))) throw new Error("Duplicate adapter.");
      this.readers.set(a.id,a);
    }
  }
  select(ids?: string[]) {
    if (ids?.some(id=>!this.readers.has(id))) throw new Error("Unknown adapter.");
    return [...this.readers.values()].filter(a=>!ids || ids.includes(a.id));
  }
}
