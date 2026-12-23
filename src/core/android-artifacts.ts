import { createHash } from "node:crypto";
import { readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import {
  APK_LIMIT, INVENTORY_LIMIT, buildSchema, buildSummary, compareBuilds, digest, inventorySchema, matches, packageSize, symbolSchema,
  type AndroidBuild, type BuildSummary, type Evidence,
} from "../shared/android-artifacts";
import { androidProject } from "./android-project";
import { atomicJson, isMissing, privateDirectory, processLock, readRegular } from "./files";
import { isolatedCompiler, isolatedWorker, isolatedProbe, isolatedAppCompiler, type MobileCompiler, type MobileWorker } from "./android-worker";
import { MobileAnalysis } from "./mobile/orchestrator";
import { ArtifactStore } from "./mobile/artifact-store";
import type { Probe } from "./mobile/adapter-registry";

const splitHeader = Buffer.from("OHAPKS01");
function isArchive(input: Buffer) {
  return input.length >= 4 && input.readUInt32LE(0) === 0x04034b50;
}

// Delimit original APK bytes without opening an archive on the host. Sorting by
// digest makes the build ID independent of filenames and picker order.
export function packageBytes(parts: Buffer[]) {
  const size = packageSize(parts.map(part => part.length));
  if (!parts.every(isArchive)) throw new Error("Expected an Android archive.");
  if (parts.length === 1) return parts[0]!;
  const ordered = parts.map(data => ({ data, sha: hash(data) })).sort((a, b) => a.sha < b.sha ? -1 : a.sha > b.sha ? 1 : 0);
  if (new Set(ordered.map(p => p.sha)).size !== parts.length) throw new Error("Duplicate APK in the selection.");
  const output = Buffer.allocUnsafe(size);
  let offset = splitHeader.copy(output);
  for (const { data } of ordered) {
    offset = output.writeUInt32BE(data.length, offset);
    offset += data.copy(output, offset);
  }
  return output;
}
function hash(input: Buffer) {
  if (input.length > APK_LIMIT || (!isArchive(input) && !input.subarray(0, splitHeader.length).equals(splitHeader))) throw new Error("Expected an Android package up to 256 MiB.");
  return createHash("sha256").update(input).digest("hex");
}
function checkSize(value: unknown) {
  if (Buffer.byteLength(JSON.stringify(value) ?? "") > INVENTORY_LIMIT) throw new Error("Inventory exceeds 4 MiB.");
}

export class AndroidArtifacts {
  private readonly dir: string;
  readonly analysis: MobileAnalysis;
  constructor(home: string, private readonly worker: MobileWorker = isolatedWorker,
    private readonly compile: MobileCompiler = isolatedCompiler, probe: Probe = isolatedProbe,
    readonly compileApplication: MobileCompiler = isolatedAppCompiler) {
    this.dir = join(home, "mobile");
    this.analysis = new MobileAnalysis(new ArtifactStore(this.dir),probe);
  }

  private path(id: string) {
    if (!digest.safeParse(id).success) throw new Error("Invalid Android build ID.");
    return join(this.dir, id + ".json");
  }

  async get(id: string): Promise<AndroidBuild> {
    const file = this.path(id);
    await privateDirectory(this.dir);
    const text = await readRegular(file, 8 * 1024 * 1024);
    try {
      const build = buildSchema.parse(JSON.parse(text));
      if (build.id === id) return build;
    } catch { /* Do not include imported content in errors. */ }
    throw new Error("Invalid saved Android inventory.");
  }

  async list() {
    await privateDirectory(this.dir);
    const builds: BuildSummary[] = [];
    let invalid = 0;
    for (const name of await readdir(this.dir)) {
      if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
      try { builds.push(buildSummary(await this.get(name.slice(0, -5)))); } catch { invalid++; }
    }
    return { builds: builds.sort((a, b) => b.createdAt.localeCompare(a.createdAt)), invalid };
  }

  private async locked<T>(id: string, fn: () => Promise<T>) {
    const path = this.path(id);
    await privateDirectory(this.dir);
    const release = await processLock(path + ".lock");
    try { return await fn(); } finally { await release(); }
  }

  async importInventory(input: unknown) { return this.store(input); }

  async importApk(input: Buffer, signal?: AbortSignal) {
    const sha = hash(input);
    const inventory = await this.worker(input, undefined, signal);
    signal?.throwIfAborted();
    return this.store(inventory, { sha, bytes: input.length });
  }

  private async store(raw: unknown, verified?: { sha: string; bytes: number }) {
    checkSize(raw);
    const parsed = inventorySchema.safeParse(raw);
    if (!parsed.success) throw new Error("Invalid Android inventory. Expected a schema 1 package.");
    const inventory = parsed.data;
    const id = inventory.sha256;
    if (verified && (id !== verified.sha || inventory.bytes !== verified.bytes)) throw new Error("APK fingerprint or size mismatch.");
    return this.locked(id, async () => {
      const saved = await this.get(id).catch(error => { if (!isMissing(error)) throw error; });
      if (saved && JSON.stringify(saved.inventory) !== JSON.stringify(inventory)) throw new Error("Conflicting metadata for the same APK.");
      if (saved && (!verified || saved.source === "android-sdk")) return saved;
      const build: AndroidBuild = { id, createdAt: saved?.createdAt ?? new Date().toISOString(),
        source: verified ? "android-sdk" : "import", inventory, native: saved?.native ?? {} };
      await atomicJson(this.path(id), build, { durable: true });
      return build;
    });
  }

  private async record(id: string, path: string, evidence: Evidence) {
    return this.locked(id, async () => {
      const build = await this.get(id);
      const lib = build.inventory.libraries.find(l => l.path === path);
      if (!lib || (evidence.status === "complete" && !matches(build.inventory, lib, evidence.inventory))) {
        throw new Error("APK, library hash or ABI path does not match this build.");
      }
      const previous = build.native[path];
      if (previous?.status === "complete") {
        if (evidence.status !== "complete") return build;
        // A short export pass may finish after a discovery in another tab.
        // Never let it erase the discovered functions for the same binary.
        if (evidence.source === "headless" && previous.inventory.analysis?.discovered !== undefined
          && evidence.inventory.analysis?.discovered === undefined) return build;
      }
      build.native[path] = evidence;
      checkSize(build);
      if (Buffer.byteLength(JSON.stringify(build, null, 2)) >= 8 * 1024 * 1024) throw new Error("Saved inventory would exceed the storage limit.");
      await atomicJson(this.path(id), build, { durable: true });
      return build;
    });
  }

  async importSymbols(id: string, raw: unknown) {
    checkSize(raw);
    const value = symbolSchema.safeParse(raw);
    if (!value.success) throw new Error("Invalid Ghidra symbol inventory.");
    return this.record(id, value.data.path, { status: "complete", source: "import", inventory: value.data });
  }

  async native(id: string, input: Buffer, path: string, signal?: AbortSignal, discover = false) {
    const build = await this.get(id);
    if (hash(input) !== id || !build.inventory.libraries.some(lib => lib.path === path)) {
      throw new Error("Choose the original package and a library from this build.");
    }
    try {
      const raw = await this.worker(input, path, signal, discover);
      signal?.throwIfAborted();
      checkSize(raw);
      const result = symbolSchema.safeParse(raw);
      if (!result.success || result.data.path !== path || (discover && result.data.analysis?.discovered === undefined)) {
        throw new Error("Invalid Ghidra result.");
      }
      return await this.record(id, path, { status: "complete", source: "headless", inventory: result.data });
    } catch (error) {
      await this.record(id, path, { status: signal?.aborted ? "interrupted" : "unavailable" });
      throw error;
    }
  }

  async reconstruct(id: string, selection: unknown, format: "project" | "apk", signal: AbortSignal) {
    const build = await this.get(id);
    signal.throwIfAborted();
    const project = androidProject(build, selection);
    if (format === "project") return project.zip();
    const apk = await this.compile(project.compileInput(), signal);
    signal.throwIfAborted();
    if (!isArchive(apk) || apk.length > INVENTORY_LIMIT) throw new Error("Invalid test APK.");
    return apk;
  }

  async diff(before: string, after: string, reviewed = false) {
    return compareBuilds(await this.get(before), await this.get(after), reviewed);
  }

  async remove(id: string) {
    return this.locked(id, async () => {
      this.analysis.clear(id);
      await this.analysis.store.remove(id);
      await unlink(this.path(id));
    });
  }
}
