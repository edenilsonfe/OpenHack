import { gzipSync, gunzipSync } from "node:zlib";
import { lstat, readdir, rmdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { digest } from "../../shared/android-artifacts";
import { applicationSchema, fragmentSchema, type ApplicationIR, type Fragment, type PartIndex } from "../../shared/mobile/application-ir";
import { assertPrivateWindowsPath, atomicText, isMissing, privateDirectory, processLock, readRegular } from "../files";
import { ApplicationGraph, assertGraph, formatVersion, indexPart, sha, technologies } from "./application-graph";

const MiB = 1024 * 1024;
export const PART_LIMIT = 40 * MiB;
export class PreviewPrivacyError extends Error {
  constructor() { super("Private storage required. Check the owner and access rules of your Mobile data directory, or rerun without previews."); }
}
const TOTAL_LIMIT = 96 * MiB;
const STORAGE_LIMIT = 512 * MiB;
const BLOB = /^[a-f0-9]{64}\.gz64$/;
const owned = (s: string) => BLOB.test(s) || ["manifest.json", "validation.json", "draft.json", "device.json"].includes(s);
const revisionOf = (id: string, parts: PartIndex[]) => sha(JSON.stringify([formatVersion, id, parts.map(p => [p.adapter,p.revision,p.hash,p.fingerprint,p.source])]));
const maybe = (e: unknown) => { if (!isMissing(e)) throw e; return undefined; };

export class ArtifactStore {
  private cache?: { revision: string; graph: ApplicationGraph };
  private loading?: {revision:string; task:Promise<ApplicationGraph>};
  constructor(private readonly mobile: string) {}
  private invalidate() {
    this.cache=undefined;
    this.loading=undefined;
  }
  private async root() {
    await privateDirectory(this.mobile);
    const root = join(this.mobile, "artifacts");
    await privateDirectory(root);
    return root;
  }
  private async folder(id: string, create = false) {
    const path = join(await this.root(), digest.parse(id));
    if (create) await privateDirectory(path);
    else {
      const info = await lstat(path);
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Invalid artifact directory.");
    }
    return path;
  }

  async manifest(id: string): Promise<ApplicationIR | undefined> {
    const dir = await this.folder(id).catch(maybe);
    if (!dir) return;
    const raw = await readRegular(join(dir,"manifest.json"), 4 * MiB).catch(maybe);
    if (raw === undefined) return;
    const m = applicationSchema.parse(JSON.parse(raw));
    if (m.buildId !== id || m.revision !== revisionOf(id, m.parts) ||
      new Set(m.parts.map(p => p.adapter)).size !== m.parts.length ||
      m.parts.some(p => p.bytes > PART_LIMIT || p.stored > PART_LIMIT) ||
      m.parts.reduce((n,p) => n+p.bytes,0) > TOTAL_LIMIT) throw new Error("Invalid artifact index.");
    return m;
  }

  private async size() {
    const root = await this.root();
    let size = 0;
    for (const id of await readdir(root)) {
      if (!digest.safeParse(id).success) continue;
      const folder = await this.folder(id);
      for (const file of await readdir(folder)) {
        if (owned(file)) size += (await lstat(join(folder,file)).catch(maybe))?.size ?? 0;
      }
    }
    return size;
  }

  async save(value: Fragment, fingerprint: string, source: boolean, signal?: AbortSignal, expectedRevision?:string) {
    const part = fragmentSchema.parse(value);
    if (!source) for (const row of part.items) { delete row.source; delete row.png; }
    assertGraph(part);
    const json = Buffer.from(JSON.stringify(part));
    if (json.length > PART_LIMIT) throw new Error("Adapter result is too large.");
    const body = gzipSync(json, {level: 4}).toString("base64");
    if (body.length > PART_LIMIT) throw new Error("Adapter result is too large.");
    const hash = sha(json);
    const partInfo = indexPart(part, hash, json.length, body.length, fingerprint, source);
    const id = part.buildId;
    const unlock = await processLock(join(await this.root(), ".publish.lock"));
    try {
      signal?.throwIfAborted();
      const last = await this.manifest(id);
      if (expectedRevision && last?.revision!==expectedRevision) throw new Error("Stale mobile analysis.");
      const folder = await this.folder(id, true);
      // Windows inherits ACLs independently of mkdir's POSIX mode. Check
      // before publishing optional snippets or raster content to this build.
      if (process.platform==="win32" && source && part.items.some(row=>row.source || row.png)) {
        try { await assertPrivateWindowsPath(folder); }
        catch { throw new PreviewPrivacyError(); }
        signal?.throwIfAborted();
      }
      const parts = [...(last?.parts ?? []).filter(p => p.adapter !== part.adapter), partInfo]
        .sort((a,b) => a.adapter.localeCompare(b.adapter));
      const next = applicationSchema.parse({ schemaVersion: formatVersion, buildId: id,
        revision: revisionOf(id, parts), updatedAt: new Date().toISOString(), frameworks: technologies(parts), parts });
      const meta = JSON.stringify(next);
      const path = join(folder, hash + ".gz64");
      const current=await readRegular(path, PART_LIMIT).catch(maybe);
      const oldMeta=(await lstat(join(folder,"manifest.json")).catch(maybe))?.size??0;
      const replaced=last?.parts.find(p=>p.adapter===part.adapter && p.hash!==hash);
      const oldBlob=replaced?(await lstat(join(folder,replaced.hash+".gz64")).catch(maybe))?.size??0:0;
      const growth=body.length-(current?.length??0)+Buffer.byteLength(meta)-oldMeta-oldBlob;
      if (parts.reduce((n,p) => n+p.bytes,0) > TOTAL_LIMIT || Buffer.byteLength(meta) > 4 * MiB ||
        (growth>0 && (await this.size())+growth>STORAGE_LIMIT)) throw new Error("Artifact storage is full.");
      // Content first, then one atomic manifest update. A previous valid stage
      // remains readable if a new run fails before publication.
      if (current !== body) await atomicText(path,body);
      try {
        signal?.throwIfAborted();
        await atomicText(join(folder,"manifest.json"),meta,{durable:true});
      } catch (e) {
        if (!last?.parts.some(p => p.hash === hash)) await unlink(path).catch(maybe);
        throw e;
      }
      this.invalidate();
      for (const f of await readdir(folder)) {
        if (BLOB.test(f) && !parts.some(p => p.hash + ".gz64" === f)) await unlink(join(folder, f)).catch(maybe);
      }
      return next;
    } finally { await unlock(); }
  }

  async graph(manifest: ApplicationIR) {
    if (manifest.revision === this.cache?.revision) return this.cache.graph;
    if (this.loading?.revision===manifest.revision) return this.loading.task;
    // Both the inspector and the project can request a graph when a build opens.
    // Share decoding. A concurrent delete or replacement invalidates the slot.
    const loading={revision:manifest.revision,task:this.readGraph(manifest)};
    this.loading=loading;
    try {
      const graph=await loading.task;
      if (this.loading===loading) this.cache={revision:manifest.revision,graph};
      return graph;
    } finally { if (this.loading===loading) this.loading=undefined; }
  }
  // Re-publish only opted-in parts. A different tab cannot silently replace
  // newer evidence, and every successful stage removes its previous blob.
  async removePreviews(ir:ApplicationIR) {
    const graph=await this.graph(ir);
    let current=ir;
    for(const index of ir.parts.filter(part=>part.source)) {
      const part=graph.parts.find(p=>p.adapter===index.adapter)!;
      current=await this.save(part,sha("removed:"+index.fingerprint),false,undefined,current.revision);
    }
    return current;
  }
  private async readGraph(manifest:ApplicationIR) {
    const folder = await this.folder(manifest.buildId);
    const parts: Fragment[] = [];
    for (const part of manifest.parts) {
      const body = await readRegular(join(folder, digest.parse(part.hash) + ".gz64"), PART_LIMIT);
      const bytes = gunzipSync(Buffer.from(body, "base64"), {maxOutputLength: Math.max(1,part.bytes)});
      if (body.length !== part.stored || bytes.length !== part.bytes || sha(bytes) !== part.hash) throw new Error("Corrupt mobile artifact.");
      const data = fragmentSchema.parse(JSON.parse(bytes.toString("utf8")));
      if (data.buildId !== manifest.buildId || data.adapter !== part.adapter || data.revision !== part.revision) throw new Error("Wrong artifact owner.");
      assertGraph(data);
      if (!part.source && data.items.some(row=>row.source || row.png)) throw new Error("Unexpected retained content.");
      parts.push(data);
    }
    return new ApplicationGraph(parts);
  }
  async record(id: string, file: "draft" | "validation" | "device", value?: unknown) {
    const path = join(await this.folder(id),file+".json");
    if (value !== undefined) {
      const serialized = JSON.stringify(value);
      const bytes=Buffer.byteLength(serialized);
      if (bytes>MiB) throw new Error("Record too large.");
      const unlock=await processLock(join(await this.root(),".publish.lock"));
      try {
        await this.folder(id);
        const growth=bytes-((await lstat(path).catch(maybe))?.size??0);
        if (growth>0 && (await this.size())+growth>STORAGE_LIMIT) throw new Error("Artifact storage is full.");
        await atomicText(path,serialized,{durable:true});
      } finally { await unlock(); }
      return value;
    }
    const raw = await readRegular(path,MiB).catch(maybe);
    return raw === undefined ? undefined : JSON.parse(raw) as unknown;
  }
  async remove(id: string) {
    const unlock = await processLock(join(await this.root(), ".publish.lock"));
    try {
      this.invalidate();
      const dir = await this.folder(id).catch(maybe);
      if (!dir) return;
      for (const name of await readdir(dir)) {
        if (owned(name)) await unlink(join(dir,name)).catch(maybe);
      }
      await rmdir(dir);
    } finally { await unlock(); }
  }
}
