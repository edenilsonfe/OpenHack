import { z } from "zod";

export const INVENTORY_LIMIT = 4 * 1024 * 1024;
export const APK_LIMIT = 256 * 1024 * 1024;
export const digest = z.string().regex(/^[0-9a-f]{64}$/);
const count = z.number().int().min(0).max(1024 * 1024 * 1024);
const identifier = z.string().min(1).max(256).regex(/^[a-zA-Z_$][\w$]*(?:\.[\w$]+)*$/);
const label = z.string().min(1).max(96).regex(/^[a-zA-Z0-9][a-zA-Z0-9.+_-]*$/);
const names = (schema: z.ZodString, limit: number) => z.array(schema).max(limit)
  .refine(items => new Set(items).size === items.length).transform(items => items.sort());
const metadata = z.object({ name: label, version: label });
const sdk = z.number().int().min(1).max(10000).nullable();
const nativePath = z.string().regex(/^lib\/[a-zA-Z0-9_-]{1,48}\/lib[a-zA-Z0-9_+.-]{1,150}\.so$/);
const symbolName = z.string().regex(/^[a-zA-Z_.$][a-zA-Z0-9_.$@]{0,255}$/);
const libraryName = z.string().regex(/^[a-zA-Z0-9_+.-]{1,150}\.so(?:\.\d+)*$/);
export const symbolSchema = z.object({
  schema: z.literal(1), apkSha256: digest, librarySha256: digest, path: nativePath,
  tool: metadata.extend({ name: z.literal("Ghidra") }), project: label.optional(),
  exports: names(symbolName, 20000), dependencies: names(libraryName, 1024),
});
export type SymbolInventory = z.output<typeof symbolSchema>;

const library = z.object({ path: nativePath, bytes: count.positive(), sha256: digest });
export const inventorySchema = z.object({
  schema: z.literal(1), format: z.literal("apk"), sha256: digest, bytes: count.positive().max(APK_LIMIT),
  tool: metadata, packageName: identifier, versionCode: z.number().int().nonnegative(),
  versionName: label.nullable(), minSdk: sdk, targetSdk: sdk, signerSha256: digest.nullable(),
  permissions: names(identifier, 2048),
  components: z.array(z.object({
    type: z.enum(["activity", "activity-alias", "service", "receiver", "provider"]), name: identifier,
  })).max(8192).refine(items => new Set(items.map(componentKey)).size === items.length)
    .transform(items => items.sort((a, b) => componentKey(a).localeCompare(componentKey(b)))),
  files: z.object({ count: count.min(1).max(20000), dexBytes: count, nativeBytes: count, resourceBytes: count, otherBytes: count }),
  dex: z.object({ count: count.max(20000), status: z.enum(["complete", "partial", "not-applicable"]), packages: names(identifier, 20000) }),
  libraries: z.array(library).max(1024).refine(items => new Set(items.map(l => l.path.toLowerCase())).size === items.length)
    .transform(items => items.sort((a, b) => a.path.localeCompare(b.path))),
}).refine(row => {
  const { files, libraries, dex } = row;
  return libraries.reduce((total, lib) => total + lib.bytes, 0) === files.nativeBytes &&
    files.dexBytes + files.nativeBytes + files.resourceBytes + files.otherBytes <= 1024 * 1024 * 1024 &&
    files.count >= libraries.length + dex.count + 1 &&
    (dex.count > 0 ? files.dexBytes > 0 && dex.status !== "not-applicable"
      : files.dexBytes === 0 && dex.status === "not-applicable" && !dex.packages.length);
});
export type AndroidInventory = z.output<typeof inventorySchema>;

const evidence = z.discriminatedUnion("status", [
  z.object({ status: z.literal("complete"), source: z.enum(["import", "headless"]), inventory: symbolSchema }),
  z.object({ status: z.enum(["unavailable", "interrupted", "partial"]) }),
]);
export type Evidence = z.output<typeof evidence>;
export const buildSchema = z.object({
  id: digest, createdAt: z.string().datetime(), source: z.enum(["import", "android-sdk"]),
  inventory: inventorySchema, native: z.record(nativePath, evidence),
}).refine(build => build.id === build.inventory.sha256 && Object.entries(build.native).every(([path, item]) => {
  const lib = build.inventory.libraries.find(l => l.path === path);
  return !!lib && (item.status !== "complete" || matches(build.inventory, lib, item.inventory));
}));
export type AndroidBuild = z.output<typeof buildSchema>;

export function matches(apk: AndroidInventory, lib: AndroidInventory["libraries"][number], symbols: SymbolInventory) {
  return symbols.apkSha256 === apk.sha256 && symbols.librarySha256 === lib.sha256 && symbols.path === lib.path;
}
export function componentKey(component: { type: string; name: string }) { return component.type + " " + component.name; }
export function buildSummary(build: AndroidBuild) {
  const { id, createdAt, source, inventory: apk } = build;
  const total = apk.libraries.length;
  const complete = apk.libraries.filter(lib => build.native[lib.path]?.status === "complete").length;
  return { id, createdAt, source, packageName: apk.packageName, versionName: apk.versionName, versionCode: apk.versionCode,
    signerSha256: apk.signerSha256, nativeStatus: !total ? "not-applicable" : complete === total ? "complete" : complete ? "partial" : "unavailable" };
}
export type BuildSummary = ReturnType<typeof buildSummary>;

function changes(before: string[], after: string[]) {
  const a = new Set(before), b = new Set(after);
  return { added: after.filter(x => !a.has(x)), removed: before.filter(x => !b.has(x)) };
}
export function compareBuilds(before: AndroidBuild, after: AndroidBuild, reviewed = false) {
  const a = before.inventory, b = after.inventory;
  if (a.packageName !== b.packageName) throw new Error("Cannot compare different Android applications.");
  const identity = a.sha256 === b.sha256 ? "identical" : !a.signerSha256 || !b.signerSha256 ? "unknown" :
    a.signerSha256 === b.signerSha256 ? "matching" : "different";
  if (!reviewed && (identity === "unknown" || identity === "different")) throw new Error("Review the signing identities before comparing these builds.");
  const old = new Map(a.libraries.map(lib => [lib.path, lib]));
  const libraries = changes([...old.keys()], b.libraries.map(lib => lib.path));
  const compared = b.libraries.flatMap(lib => {
    const prev = old.get(lib.path);
    if (!prev) return [];
    const x = before.native[lib.path], y = after.native[lib.path];
    const symbols = x?.status === "complete" && y?.status === "complete" ? {
      exports: changes(x.inventory.exports, y.inventory.exports),
      dependencies: changes(x.inventory.dependencies, y.inventory.dependencies),
    } : null;
    return [{ path: lib.path, changed: prev.sha256 !== lib.sha256, from: prev.sha256, to: lib.sha256,
      byteDelta: lib.bytes - prev.bytes, symbols }];
  });
  const manifest = (["versionCode", "versionName", "minSdk", "targetSdk"] as const)
    .filter(field => a[field] !== b[field]).map(field => ({ field, from: a[field], to: b[field] }));
  return {
    baseline: before.id, current: after.id, identity, manifest, byteDelta: b.bytes - a.bytes,
    permissions: changes(a.permissions, b.permissions),
    components: changes(a.components.map(componentKey), b.components.map(componentKey)),
    files: (Object.keys(a.files) as (keyof typeof a.files)[]).filter(key => a.files[key] !== b.files[key])
      .map(field => ({ field, from: a.files[field], to: b.files[field] })),
    dexDelta: b.dex.count - a.dex.count,
    packages: a.dex.status === "partial" || b.dex.status === "partial" ? null : changes(a.dex.packages, b.dex.packages),
    libraries: { ...libraries, compared },
  };
}
export type BuildComparison = ReturnType<typeof compareBuilds>;
