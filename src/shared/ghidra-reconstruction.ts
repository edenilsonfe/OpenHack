import { z } from "zod";
import { digest, type AndroidBuild, type SymbolInventory } from "./android-artifacts";
import { scalarFunction, type I32Expression } from "./ghidra-expression";

export const MAX_REBUILT_FUNCTIONS = 1024;

// A selection points at stored evidence. Source text, compiler flags, package
// names, input bytes and return expressions are never supplied by this API.
export const selectionSchema = z.object({
  indices: z.array(z.number().int().min(0).max(2_000_000)).min(1).max(MAX_REBUILT_FUNCTIONS)
    .refine(indices => new Set(indices).size === indices.length),
  fingerprint: digest,
}).strict();

type RecoveredEntry = {
  path: string;
  librarySha256: string;
  source: "headless" | "import";
  ghidra: string;
  name: string;
  entry: string;
  internal: boolean;
};
export type RecoveredFunction = RecoveredEntry & (
  { i32: I32Expression; field?: never } | { field: "u8" | "i32"; i32?: never }
);

// Group exact model representations only. Identical projections need not
// describe the same native method, so keep every evidence key selectable.
export function returnModelKey(fn: RecoveredFunction) {
  return fn.field ?? JSON.stringify(fn.i32);
}

export function evidenceKey(f: Pick<RecoveredFunction, "path" | "name">) {
  return f.path + "#" + f.name;
}

export function classifySymbols(inv: SymbolInventory) {
  const functions = inv.analysis?.functions ?? [];
  const data = new Set(inv.analysis?.data);
  // Older records lack ELF types. Mono AOT publishes a file metadata descriptor
  // under this name. It cannot supply any managed method implementation.
  if (inv.exports.includes("mono_aot_file_info")) data.add("mono_aot_file_info");
  const typed = new Set([...functions.map(f => f.name), ...data]);
  const unknown = inv.exports.filter(name => !typed.has(name));
  return { functions, data: [...data], unknown, discovered: inv.analysis?.discovered, attempted: inv.analysis?.attempted, omitted: inv.analysis?.omitted ?? 0, limited: !!inv.analysis?.limited, legacy: !inv.analysis };
}

export function reconstructionIndex(build: AndroidBuild) {
  const functions: RecoveredFunction[] = [];
  let declared = 0, untyped = 0, objects = 0, legacy = 0;
  const libraries = build.inventory.libraries.flatMap(lib => {
    const record = build.native[lib.path];
    if (record?.status !== "complete") return [];
    const inv = record.inventory;
    const details = classifySymbols(inv);
    declared += details.functions.length;
    untyped += details.unknown.length;
    objects += details.data.length;
    if (details.legacy) legacy++;
    const ready: RecoveredFunction[] = [];
    for (const f of details.functions) {
      if (!f.i32 && !f.field) continue;
      const item = {
        path: lib.path, librarySha256: lib.sha256, source: record.source, ghidra: inv.tool.version,
        name: f.name, entry: f.entry, internal: !!f.internal,
      };
      const recovered: RecoveredFunction = f.field ? { ...item, field: f.field } : { ...item, i32: f.i32! };
      functions.push(recovered);
      ready.push(recovered);
    }
    return [{ path: lib.path, source: record.source, version: inv.tool.version, ready, ...details }];
  });
  return { libraries, functions, declared, objects, untyped, legacy };
}

export function fingerprintInput(id: string, functions: RecoveredFunction[]) {
  // Include the actual instructions, not just the APK digest. A new analysis or
  // an import in a second tab can replace evidence for the same binary.
  return JSON.stringify([id, functions.map(f => [
    f.path, f.librarySha256, f.source, f.ghidra, f.name, f.entry, f.internal, f.i32, f.field,
  ])]);
}

export function methodName(f: RecoveredFunction, index: number) {
  return "fn" + index + "_" + f.name.replace(/[^A-Za-z0-9_]/g, "_").slice(0, 64);
}

export function model(f: RecoveredFunction) {
  if (!f.field) return scalarFunction(f.i32);
  return {
    parameters: ["field"],
    expression: f.field === "u8" ? "input.value & 255" : "input.value",
    evaluate(values: number[]) {
      const n = values[0]!;
      if (values.length !== 1 || !Number.isInteger(n) || n < -2147483648 || n > 2147483647) {
        throw new Error("Provide an integer value for the field.");
      }
      return f.field === "u8" ? n & 255 : n;
    },
  };
}

export function javaMethod(f: RecoveredFunction, index: number) {
  const { parameters, expression } = model(f);
  const argumentsList = f.field ? "Sample input" : parameters.map(p => "int " + p).join(", ");
  return "public static int " + methodName(f, index) + "(" + argumentsList
    + ") {\n    return " + expression + ";\n}";
}
