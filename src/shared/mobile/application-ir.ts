import { z } from "zod";
import { digest } from "../android-artifacts";
import { expressionSchema } from "../ghidra-expression";

// Evidence, generation and verification are independent. An adapter may never
// mark a reconstructed behavior as verified or supply executable build input.
export const kinds = ["module", "type", "method", "property", "model", "screen", "component",
  "resource", "service", "dependency", "external", "event", "command", "behavior"] as const;
export type Kind = typeof kinds[number];
export const relationships = ["contains", "creates", "renders", "binds_to", "triggers", "calls",
  "reads", "writes", "navigates_to", "depends_on", "implements", "derived_from", "verified_by"] as const;
export const widgetTypes = ["container", "text", "button", "input", "image", "list", "chart",
  "dialog", "toggle", "progress", "custom"] as const;
export const stages = ["pending", "running", "completed", "partial", "failed", "cancelled", "unsupported"] as const;
export type Stage = typeof stages[number];
export const origin = z.enum(["observed", "decompiled", "inferred", "unavailable", "unsupported"]);
export type Origin = z.infer<typeof origin>;
export type Implementation = "reimplemented" | "simulated" | "unavailable" | "unsupported";
export type Verification = "untested" | "consistent" | "verified" | "divergent";

export const key = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/);
export const adapterKey = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);
const line = (max: number) => z.string().min(1).max(max).regex(/^[^\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]+$/);
const name = line(512);
const count = z.number().int().min(0).max(1_073_741_824);
const token = line(160);
const proof = z.object({ module: key, site: name, origin }).strict();
export type Evidence = z.infer<typeof proof>;
const signal = z.object({ technology: line(60), indicator: token, proof,
  strength: z.enum(["hint", "structure", "implementation"]) }).strict();
export type Signal = z.infer<typeof signal>;
export const frameworkSchema = z.object({
  name: line(60), confidence: z.enum(["high", "medium", "low"]),
  signals: z.array(signal).max(12), capabilities: z.array(z.enum(["code", "ui", "resources", "navigation", "behavior"])).max(5),
}).strict();
export type FrameworkDetection = z.infer<typeof frameworkSchema>;
export const widget = z.object({
  type: z.enum(widgetTypes), name: token, site: token, origin,
  // Local, backwards-only indexes make recursive/cyclic trees impossible.
  parent: z.number().int().min(0).max(511).optional(),
  text: line(240).optional(), binding: token.optional(), event: token.optional(),
  bindings: z.array(token).max(32).optional(),
  resource: line(256).optional(), reference: key.optional(), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  size: z.number().min(6).max(80).optional(), direction: z.enum(["row", "column"]).optional(),
  sample: z.number().finite().min(-1e9).max(1e9).optional(),
}).strict();
export type Widget = z.infer<typeof widget>;
const view = z.object({
  widgets: z.array(widget).max(512), bindingCount: count, layout: z.enum(["partial", "hierarchy", "unknown"]),
  entry: z.boolean().optional(), state: z.array(token).max(50).optional(),
}).strict().refine(v => v.widgets.every((w, index) => w.parent === undefined || w.parent < index), "Invalid component parent.");
export type ScreenIR = z.infer<typeof view>;
export const operation = z.discriminatedUnion("kind", [
  z.object({kind:z.literal("absolute")}).strict(),
  z.object({kind:z.literal("clamp"),min:z.number().finite().min(-1e9).max(1e9),max:z.number().finite().min(-1e9).max(1e9)}).strict()
    .refine(r=>r.min<=r.max),
  z.object({ kind:z.literal("i32"), tokens:expressionSchema.refine(tokens=>
    tokens.includes("p0") && !tokens.includes("p1")) }).strict(),
  z.object({ kind: z.literal("affine"), scale: z.number().finite().min(-1e9).max(1e9), offset: z.number().finite().min(-1e9).max(1e9) }).strict(),
  z.object({ kind: z.literal("range"), min: z.number().min(-1e9).max(1e9), max: z.number().min(-1e9).max(1e9) }).strict()
    .refine(r=>r.min<=r.max),
  z.object({ kind: z.literal("format"), suffix: line(24), digits: z.number().int().min(0).max(6) }).strict(),
]);
export type Operation = z.infer<typeof operation>;
export const artifactSchema = z.object({
  id: key, kind: z.enum(kinds), name, proof,
  category: token.optional(), base: name.optional(), signature: name.optional(),
  sha256: digest.optional(), abi: line(48).optional(), bytes: count.optional(),
  metrics: z.record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9]{0,48}$/), count).optional(),
  source: z.object({ language: z.enum(["csharp", "java", "cil", "dex", "dart", "javascript", "html", "css", "xml", "text"]),
    origin: z.enum(["observed", "decompiled", "inferred"]), text: z.string().min(1).max(98304), partial: z.boolean() }).strict().optional(),
  view: view.optional(), operation: operation.optional(),
  // Previews are downsampled and re-encoded in the isolated worker.
  png: z.string().min(12).max(131072).regex(/^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/).optional(),
}).strict().refine(row => (!row.view || row.kind === "screen" || row.kind === "component")
  && (!row.png || row.kind === "resource") && (!row.operation || row.kind === "method" || row.kind === "behavior"));
export type Artifact = z.infer<typeof artifactSchema>;
export const edgeSchema = z.object({ from: key, to: key, relation: z.enum(relationships), proof, label: token.optional(),
  // This is the index in the source view, before dependent subtrees expand.
  control: z.number().int().min(0).max(511).optional() }).strict();
export type Edge = z.infer<typeof edgeSchema>;
export const fragmentSchema = z.object({
  version: z.literal(1), buildId: digest, adapter: adapterKey, revision: z.number().int().positive(),
  signals: z.array(signal).max(512), items: z.array(artifactSchema).max(55000),
  edges: z.array(edgeSchema).max(80000), gaps: z.array(name).max(100),
}).strict();
export type Fragment = z.infer<typeof fragmentSchema>;
export const partIndex = z.object({
  adapter: adapterKey, revision: z.number().int().positive(), hash: digest, bytes: count, stored: count,
  source: z.boolean(), fingerprint: digest, signals: z.array(signal).max(512), gaps: z.array(name).max(100),
  counts: z.record(z.enum(kinds), count), links: count, widgets: count, operations: count, navigation: count, sources: count,
}).strict();
export type PartIndex = z.infer<typeof partIndex>;
export const applicationSchema = z.object({
  schemaVersion: z.literal(1), buildId: digest, revision: digest, updatedAt: z.string().datetime(),
  parts: z.array(partIndex).max(32), frameworks: z.array(frameworkSchema).max(64),
}).strict();
export type ApplicationIR = z.infer<typeof applicationSchema>;
export type AnalysisJob = {
  id: string; buildId: string; status: Stage; stages: { id: string; status: Stage; message?: string }[];
};
export type Summary = Omit<Artifact, "source" | "png" | "view"> & {
  hasSource: boolean; hasPreview: boolean; controls?: number; bindings?: number; layout?: ScreenIR["layout"]; entry?: boolean;
};
export type ArtifactList = { revision: string; total: number; items: Summary[] };
export type Related = Edge & { other: Pick<Artifact, "id" | "name" | "kind"> };
export type BehaviorPath = { steps:Related[]; bounded:boolean };
export type Detail = { revision: string; item: Artifact; edges: Related[]; total: number; paths:BehaviorPath[] };
export function totals(ir: ApplicationIR) {
  const count = (kind: Kind) => ir.parts.reduce((n, p) => n + p.counts[kind], 0);
  return { screens: count("screen"), components: ir.parts.reduce((n, p) => n + p.widgets, 0),
    methods: count("method"), resources: count("resource"), navigation: ir.parts.reduce((n,p) => n+p.navigation,0),
    operations: ir.parts.reduce((n,p) => n+p.operations,0), modules: count("module"),
    sources: ir.parts.reduce((n,p) => n+p.sources,0), links: ir.parts.reduce((n,p) => n+p.links,0) };
}
