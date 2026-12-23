import { fragmentSchema, type AnalysisJob, type ApplicationIR, type Stage } from "../../shared/mobile/application-ir";
import { AdapterRegistry, type AnalysisContext, type Probe } from "./adapter-registry";
import { ArtifactStore, PreviewPrivacyError } from "./artifact-store";
import { sha } from "./application-graph";

export type AnalysisOptions = { readers?: string[]; source: boolean; force?: boolean };
type Entry = { controller: AbortController; job: AnalysisJob; done: Promise<void> };
export function running(state: Stage) { return state === "running" || state === "pending"; }

export class MobileAnalysis {
  private readonly jobs = new Map<string,Entry>();
  private tail = Promise.resolve();
  constructor(readonly store: ArtifactStore, private readonly probe: Probe, readonly registry = new AdapterRegistry()) {}

  get(id: string) { return this.jobs.get(id)?.job; }
  cancel(id: string) {
    const e = this.jobs.get(id);
    if (e && running(e.job.status)) e.controller.abort();
    return e?.job;
  }
  async wait(id: string) { await this.jobs.get(id)?.done; return this.get(id); }
  active(buildId: string) {
    return [...this.jobs.values()].find(e => e.job.buildId === buildId && running(e.job.status))?.job;
  }
  clear(buildId: string) {
    if (this.active(buildId)) throw new Error("Analysis still running.");
    for (const [id,e] of this.jobs) if (e.job.buildId===buildId) this.jobs.delete(id);
  }

  start(input: Pick<AnalysisContext, "build"|"bytes"|"symbols">, options: AnalysisOptions,
    release: () => void = () => {}, controller = new AbortController()) {
    if (this.active(input.build.id) || [...this.jobs.values()].filter(e=>running(e.job.status)).length >= 4) throw new Error("Analysis busy.");
    if (input.bytes && sha(input.bytes)!==input.build.id) throw new Error("Wrong package.");
    const readers = this.registry.select(options.readers);
    if (!readers.length) throw new Error("No adapters.");
    const job: AnalysisJob = { id:crypto.randomUUID(), buildId:input.build.id,status:"pending",
      stages:readers.map(a=>({id:a.id,status:"pending"})) };
    const ctx: AnalysisContext = { ...input, signal:controller.signal,source:options.source,probe:this.probe };
    const run = async () => {
      job.status = "running";
      try {
        let ir = await this.store.manifest(job.buildId);
        for (const [i,a] of readers.entries()) {
          ctx.signal.throwIfAborted();
          const stage = job.stages[i]!;
          stage.status = "running";
          const source = (a.needsPackage || !!a.supportsSource) && options.source;
          const previous = ir?.parts.find(p=>p.adapter===a.id);
          const fingerprint = sha(JSON.stringify([job.buildId,a.id,a.revision,a.fingerprint?.(ctx),source]));
          if (!options.force && previous && (previous.fingerprint===fingerprint || (!ctx.bytes && a.needsPackage))) {
            stage.status = previous.gaps.length ? "partial" : previous.counts.module ? "completed" : "unsupported";
            stage.message = "Saved evidence";
            continue;
          }
          if (a.needsPackage && !ctx.bytes) {
            stage.status = "unsupported";
            stage.message = "Attach the original package.";
            continue;
          }
          try {
            const output = fragmentSchema.parse(await a.analyze(ctx));
            if (output.buildId !== job.buildId || output.adapter !== a.id || output.revision !== a.revision) throw new Error("Wrong result.");
            ctx.signal.throwIfAborted();
            ir = await this.store.save(output,fingerprint,source,ctx.signal);
            stage.status = output.gaps.length ? "partial" : output.items.length ? "completed" : "unsupported";
            stage.message = output.gaps[0] ?? (output.items.length ? output.items.length.toLocaleString("en-US")+" records" : "No matching artifacts");
          } catch (error) {
            if (ctx.signal.aborted) throw error;
            stage.status = "failed";
            stage.message = error instanceof PreviewPrivacyError ? error.message :
              error instanceof Error && error.message==="Artifact storage is full."
              ? "Storage limit reached. Remove an unused analysis."
              : "Reader failed. Check the recovery image and limits. Earlier results are preserved.";
          }
        }
        ctx.signal.throwIfAborted();
        const any = (s: Stage) => job.stages.some(p=>p.status===s);
        job.status = !any("completed") && !any("partial") ? (any("failed")?"failed":"unsupported") :
          any("failed") || any("partial") ? "partial" : "completed";
      } catch {
        job.status = ctx.signal.aborted ? "cancelled" : "failed";
        for (const stage of job.stages) if (running(stage.status)) stage.status=job.status;
      } finally { release(); }
    };
    for (const [id,e] of this.jobs) if (this.jobs.size>=32 && !running(e.job.status)) this.jobs.delete(id);
    const done = this.tail.then(run,run);
    this.jobs.set(job.id,{controller,job,done});
    this.tail=done.catch(()=>{});
    return job;
  }

  async current(id: string, revision?: string): Promise<ApplicationIR> {
    const ir = await this.store.manifest(id);
    if (!ir || (revision && revision!==ir.revision)) throw new Error("Stale mobile analysis.");
    return ir;
  }
}
