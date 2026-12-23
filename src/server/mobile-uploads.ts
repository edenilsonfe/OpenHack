import { z } from "zod";
import { packageBytes, type AndroidArtifacts } from "../core/android-artifacts";
import { StaleSelection } from "../core/android-project";
import { DeviceLab } from "./mobile/device";
import type { AnalysisOptions } from "../core/mobile/orchestrator";
import { selectionSchema } from "../shared/ghidra-reconstruction";
import { APK_LIMIT, INVENTORY_LIMIT, MAX_APK_PARTS, UPLOAD_CHUNK, packageSize } from "../shared/android-artifacts";

export class UploadError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const input = z.object({ sizes: z.array(z.number().int().min(4).max(APK_LIMIT)).min(1).max(MAX_APK_PARTS) }).strict();
type Upload = {
  sizes: number[];
  total: number;
  received: number;
  bytes: Buffer;
  build?: string;
  job?: AbortController;
  timer?: ReturnType<typeof setTimeout>;
};

// The dashboard has a fixed aggregate memory budget. There is deliberately no
// read/download endpoint, client-supplied filesystem path, or on-disk APK cache.
export class MobileUploads {
  private readonly uploads = new Map<string, Upload>();
  private running = false;
  constructor(private readonly idleMs = 10 * 60_000) {}

  readonly lab=new DeviceLab();
  get busy() { return this.running || this.lab.active; }

  private renew(id: string, upload: Upload) {
    clearTimeout(upload.timer);
    upload.timer = setTimeout(() => this.release(id), this.idleMs);
    upload.timer.unref();
  }

  private lookup(id: string) {
    const upload = this.uploads.get(id);
    if (!upload) throw new UploadError(410, "The local upload expired. Choose the original files again.");
    if (upload.job) throw new UploadError(409, "This package is being analyzed.");
    return upload;
  }

  create(raw: unknown) {
    const parsed = input.safeParse(raw);
    if (!parsed.success) throw new UploadError(400, "Invalid Android package sizes.");
    const { sizes } = parsed.data;
    let size: number;
    try { size = packageSize(sizes); }
    catch { throw new UploadError(413, "Android packages must fit within 256 MiB in total."); }
    let used = 0;
    for (const upload of this.uploads.values()) used += upload.bytes.length;
    if (this.uploads.size >= 4 || used + size > APK_LIMIT) {
      throw new UploadError(409, "Upload storage is busy. Release an open package or try again later.");
    }
    const id = crypto.randomUUID();
    const total = sizes.reduce((sum, n) => sum + n, 0);
    const upload = { sizes, total, received: 0, bytes: Buffer.alloc(total) };
    this.uploads.set(id, upload);
    this.renew(id, upload);
    return { id, chunkSize: UPLOAD_CHUNK };
  }

  append(id: string, offset: number, data: Uint8Array) {
    const upload = this.lookup(id);
    if (upload.build || upload.received !== offset) throw new UploadError(409, "Unexpected upload offset.");
    if (!data.length || data.length > UPLOAD_CHUNK || offset + data.length > upload.total) {
      throw new UploadError(413, "Unexpected upload size.");
    }
    upload.bytes.set(data, offset);
    upload.received += data.length;
    this.renew(id, upload);
    return { received: upload.received };
  }

  release(id: string) {
    const upload = this.uploads.get(id);
    if (!upload) return;
    if (upload.job) { upload.job.abort(); return; }
    clearTimeout(upload.timer);
    upload.bytes.fill(0);
    this.uploads.delete(id);
  }

  async metadata(mobile: AndroidArtifacts, id: string, buildId?: string) {
    const upload = this.lookup(id);
    if (upload.build || upload.received !== upload.total || upload.sizes.length !== 1) {
      throw new UploadError(409, "Upload one complete inventory or Ghidra JSON file.");
    }
    try {
      if (upload.total > INVENTORY_LIMIT) throw new UploadError(413, "Use a JSON file up to 4 MiB.");
      let data: unknown;
      try { data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(upload.bytes)); }
      catch { throw new UploadError(400, "Invalid JSON file."); }
      return buildId ? mobile.importSymbols(buildId, data) : mobile.importInventory(data);
    } finally { this.release(id); }
  }

  async application(mobile: AndroidArtifacts, buildId: string, options: AnalysisOptions & { upload?: string; symbols?: string }) {
    const build = await mobile.get(buildId);
    if (this.busy || mobile.analysis.active(buildId)) throw new UploadError(409,"Wait for the current Mobile task to finish.");
    const pack = options.upload ? this.lookup(options.upload) : undefined;
    const symbols = options.symbols ? this.lookup(options.symbols) : undefined;
    if (pack && pack.build !== buildId) throw new UploadError(409,"Choose the original package of this build.");
    if (symbols && (!pack || symbols.build || symbols.received !== symbols.total || symbols.sizes.length !== 1 ||
        symbols.total > 16 * 1024 * 1024 || symbols.bytes.readUInt32BE(0) !== 0x7f454c46)) {
      throw new UploadError(400,"Attach matching ELF debug symbols up to 16 MiB.");
    }
    const ctrl = new AbortController();
    for (const upload of [pack,symbols]) if (upload) { clearTimeout(upload.timer); upload.job=ctrl; }
    this.running = true;
    const release = () => {
      this.running = false;
      if (pack) {
        pack.job=undefined;
        if (ctrl.signal.aborted) this.release(options.upload!);
        else this.renew(options.upload!,pack);
      }
      if (symbols) { symbols.job=undefined; this.release(options.symbols!); }
    };
    try {
      return mobile.analysis.start({build,bytes:pack?.bytes,symbols:symbols?.bytes},options,release,ctrl);
    } catch { release(); throw new UploadError(400,"Check the package and reader selection."); }
  }

  async exclusive<T>(fn: () => Promise<T>) {
    if (this.busy) throw new UploadError(409,"Wait for the current Mobile task to finish.");
    this.running = true;
    try { return await fn(); } finally { this.running = false; }
  }

  async reconstruct(mobile: AndroidArtifacts, id: string, raw: unknown, format: "project" | "apk", signal: AbortSignal) {
    const selection = selectionSchema.parse(raw);
    if (this.busy) throw new UploadError(409, "Wait for the current Mobile task to finish.");
    this.running = true;
    try {
      return await mobile.reconstruct(id, selection, format, signal);
    } catch (error) {
      if (error instanceof StaleSelection) {
        throw new UploadError(409, "The selected Ghidra results changed. Refresh Mobile and select them again.");
      }
      if (signal.aborted) throw new UploadError(409, "Reconstruction cancelled.");
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        throw new UploadError(404, "The source inventory is no longer available.");
      }
      if (error instanceof Error && error.message.startsWith("Mobile analysis interrupted")) {
        throw new UploadError(504, "The local build exceeded its time or output limit.");
      }
      if (format === "apk") throw new UploadError(503, "Build failed. Check Docker and the local openhack-mobile-builder:1 image. The source ZIP is still available.");
      throw new UploadError(400, "Could not read the selected Ghidra results.");
    } finally { this.running = false; }
  }

  async analyze(mobile: AndroidArtifacts, id: string, requestSignal: AbortSignal, library?: string, discover = false) {
    const upload = this.lookup(id);
    if (this.busy) throw new UploadError(409, "Another Mobile analysis is running. Try again when it finishes.");
    if (upload.received !== upload.total) throw new UploadError(409, "The upload is incomplete.");
    if (Boolean(upload.build) !== Boolean(library)) throw new UploadError(409, "Import the package once before choosing a library.");
    const job = new AbortController();
    const signal = AbortSignal.any([requestSignal, job.signal]);
    clearTimeout(upload.timer);
    upload.job = job;
    this.running = true;
    try {
      signal.throwIfAborted();
      if (library && upload.build) return await mobile.native(upload.build, upload.bytes, library, signal, discover);
      let offset = 0;
      const parts = upload.sizes.map(length => {
        const part = upload.bytes.subarray(offset, offset + length);
        offset += length;
        return part;
      });
      const data = packageBytes(parts);
      if (parts.length > 1) upload.bytes.fill(0);
      upload.bytes = data;
      const build = await mobile.importApk(data, signal);
      upload.build = build.id;
      // DEX and resource-only packages can also be inspected until released.
      return build;
    } catch (error) {
      if (signal.aborted) throw new UploadError(409, "Mobile analysis cancelled.");
      const message = error instanceof Error ? error.message : "";
      if (/^(Choose the original package|APK, library)/.test(message)) {
        throw new UploadError(400, "Choose a library listed in the attached package.");
      }
      if (/^(Invalid Android package|Expected an Android|Duplicate APK|Conflicting metadata|APK fingerprint|Invalid Ghidra|Invalid Android inventory)/.test(message)) {
        throw new UploadError(400, "Check the Android package and library. For split APKs include one base and matching signed splits.");
      }
      if (message.startsWith("Mobile analysis interrupted")) throw new UploadError(504, "The local analysis exceeded its time or output limit.");
      throw new UploadError(503, "Analysis failed. Check local Docker and the " + (library ? "Ghidra" : "Android SDK") + " image.");
    } finally {
      upload.job = undefined;
      this.running = false;
      if (!upload.build || signal.aborted) this.release(id);
      else this.renew(id, upload);
    }
  }
}
