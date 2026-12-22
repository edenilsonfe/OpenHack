import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { AndroidArtifacts } from "../src/core/android-artifacts";
import { androidProject, StaleSelection } from "../src/core/android-project";
import { builderArgs, workerArgs, type MobileCompiler } from "../src/core/android-worker";
import { LocalWorkspace } from "../src/core/workspace";
import { startDashboard } from "../src/server";
import { MobileUploads } from "../src/server/mobile-uploads";
import { symbolSchema, type AndroidBuild } from "../src/shared/android-artifacts";
import { mobileMarkdown } from "../src/shared/android-report";
import { expressionSchema, scalarFunction } from "../src/shared/ghidra-expression";
import {
  classifySymbols, fingerprintInput, javaMethod, model, reconstructionIndex,
} from "../src/shared/ghidra-reconstruction";
import { MobileReconstruction } from "../web/src/pages/MobileReconstruction";

const homes: string[] = [];
const buildId = "a".repeat(64);
const path = "lib/arm64-v8a/libexample.so";
const lib = { path, sha256: "b".repeat(64), bytes: 42 };
const marker = "PRIVATE_FIXTURE_MARKER";
const inventory = {
  schema: 1, format: "apk", sha256: buildId, bytes: 2048, packageName: "org.example.demo",
  versionName: "1.0", versionCode: 1, minSdk: 24, targetSdk: 36, signerSha256: "c".repeat(64),
  tool: { name: "apkanalyzer", version: "24" }, permissions: ["android.permission.INTERNET"],
  components: [], dex: { count: 0, status: "not-applicable", packages: [] },
  files: { count: 2, nativeBytes: 42, dexBytes: 0, resourceBytes: 0, otherBytes: 5 }, libraries: [lib],
};
const symbols = {
  schema: 1, apkSha256: buildId, path, librarySha256: lib.sha256, tool: { name: "Ghidra", version: "12.1.4" },
  exports: ["demo.add@1", "demo_branch", "mono_aot_file_info", "demo_count"], dependencies: ["libc.so"],
};
const analysis = {
  schema: 1, limited: false, data: ["mono_aot_file_info"],
  functions: [
    { name: "demo.add@1", entry: "0x100", i32: ["p0", "p1", "add"] },
    { name: "demo_branch", entry: "0x120" },
  ],
};

async function fixture(compile?: MobileCompiler, legacy = false) {
  const home = await mkdtemp(join(tmpdir(), "function-test-"));
  homes.push(home);
  const mobile = new AndroidArtifacts(home, async () => { throw new Error("No package needed"); },
    compile ?? (async () => { throw new Error("No compiler expected"); }));
  await mobile.importInventory(inventory);
  const build = await mobile.importSymbols(buildId, legacy ? symbols : { ...symbols, analysis, raw: marker });
  return { home, mobile, build };
}
afterEach(async () => { for (const dir of homes.splice(0)) await rm(dir, { recursive: true, force: true }); });

function selection(build: AndroidBuild) {
  const rows = reconstructionIndex(build).functions;
  return { indices: rows.map((_, i) => i), fingerprint: createHash("sha256").update(fingerprintInput(build.id, rows)).digest("hex") };
}

test("return expressions accept only bounded i32 arithmetic and agree with Java overflow", () => {
  const plus = scalarFunction(["p0", "p1", "add"]);
  expect(plus.parameters).toEqual(["p0", "p1"]);
  expect(plus.evaluate([2147483647, 1])).toBe(-2147483648);
  expect(scalarFunction(["p0", "p1", "sub", 2, "mul", 10, "add"]).evaluate([7, 3])).toBe(18);
  expect(scalarFunction(["p0", "p0", "mul"]).evaluate([2147483647])).toBe(1);
  expect(scalarFunction([-2147483648]).evaluate([])).toBe(-2147483648);
  for (const bad of [[], [1, 2], ["p1"], ["p0", "add"], ["p4"], [1, 2, "call"], [1.5], [2147483648],
    [0, "0); run();"], [null], Array(32).fill("p0")]) {
    expect(expressionSchema.safeParse(bad).success).toBe(false);
  }
  expect(() => plus.evaluate([1])).toThrow();
  expect(() => plus.evaluate([2, Infinity])).toThrow();
});

test("data descriptors and legacy symbol lists are never promoted to functions", async () => {
  const { build } = await fixture(undefined, true);
  const index = reconstructionIndex(build);
  expect(index).toMatchObject({ objects: 1, untyped: 3, declared: 0, legacy: 1 });
  expect(index.functions).toHaveLength(0);
  expect(index.libraries[0]?.data).toEqual(["mono_aot_file_info"]);
  expect(() => androidProject(build, selection(build))).toThrow();
  const valid = symbolSchema.parse({ ...symbols, analysis });
  expect(classifySymbols(valid).unknown).toEqual(["demo_count"]);
  const row = analysis.functions[0]!;
  for (const invalid of [
    { functions: [row, row] }, { functions: [{ ...row, name: "other" }] },
    { functions: [{ ...row, entry: "0xGG" }] }, { functions: [{ ...row, code: marker }] },
    { functions: [{ ...row, name: "mono_aot_file_info" }], data: [] },
    { functions: [{ ...row, i32: ["p0", "read"] }] }, { data: [row.name] }, { data: ["absent"] },
  ]) expect(symbolSchema.safeParse({ ...symbols, analysis: { ...analysis, ...invalid } }).success).toBe(false);
});

test("project and compiler input contain only validated methods tied to their library and evidence", async () => {
  const { build, mobile } = await fixture();
  const info = reconstructionIndex(build);
  expect(info).toMatchObject({ declared: 2, untyped: 1, objects: 1 });
  const row = info.functions[0]!;
  expect(javaMethod(row, 0)).toContain("fn0_demo_add_1(int p0, int p1)");
  const request = selection(build);
  const project = androidProject(build, request);
  const zip = project.zip();
  expect(zip.readUInt32LE(0)).toBe(0x04034b50);
  expect(zip.readUInt32LE(zip.length - 22)).toBe(0x06054b50);
  const content = zip.toString("utf8");
  for (const expected of ["app/build.gradle", "AndroidManifest.xml", "MainActivity.java", "Recovered.java", "evidence.json",
    "return (p0 + p1);", "verification/CheckReturns.java", "verification/returns.tsv",
    "0\t-1\t0\t-1\n", "0\t-2147483648\t2147483647\t1\n", lib.sha256, "demo.add@1", "0x100"]) expect(content).toContain(expected);
  for (const forbidden of ["demo_branch", "demo_count", "PRIVATE_FIXTURE_MARKER", "android.permission.INTERNET",
    inventory.signerSha256, "mono_aot_file_info"]) expect(content).not.toContain(forbidden);
  expect(project.zip()).toEqual(zip);
  const data = JSON.parse(project.compileInput().toString());
  expect(data.applicationId).toStartWith("local.openhack.generated.");
  expect(data.applicationId).not.toBe(inventory.packageName);
  expect(data.manifest).not.toContain("uses-permission");
  expect(data.recovered).not.toContain("demo.add@1");
  expect(project.compileInput().toString()).not.toContain(inventory.packageName);
  expect(() => androidProject(build, { ...request, indices: [0, 0] })).toThrow();
  const different = await mobile.importSymbols(buildId, { ...symbols, analysis: {
    ...analysis, functions: [{ ...analysis.functions[0], i32: ["p0", "p1", "sub"] }],
  } });
  expect(() => androidProject(different, request)).toThrow(StaleSelection);
});

test("reconstruction API accepts references only, protects local origin and never needs the original upload", async () => {
  const calls: string[] = [];
  const { home, mobile, build } = await fixture(async data => {
    calls.push(data.toString());
    return Buffer.from("PK\x03\x04fixture");
  });
  const workspace = Object.assign(new LocalWorkspace({ home }), { mobile });
  const server = startDashboard({ workspace, port: 0 });
  const url = "http://127.0.0.1:" + server.port + "/api/mobile/" + buildId + "/reconstruct/";
  const headers = { "Content-Type": "application/json", "X-OpenHack-Client": "dashboard" };
  const choice = selection(build);
  const post = (format: string, value: unknown, h: HeadersInit = headers) =>
    fetch(url + format, { method: "POST", headers: h, body: JSON.stringify(value) });
  try {
    expect((await fetch(url + "project")).status).toBe(405);
    expect((await post("apk", choice, {})).status).toBe(403);
    expect((await post("apk", choice, { ...headers, Origin: "https://other.invalid" })).status).toBe(403);
    expect((await post("apk", { ...choice, source: marker })).status).toBe(400);
    expect((await post("apk", { ...choice, indices: [1] })).status).toBe(409);
    expect((await post("apk", { ...choice, fingerprint: buildId })).status).toBe(409);
    expect((await post("apk", { ...choice, indices: Array.from({ length: 1025 }, (_, i) => i) })).status).toBe(400);
    const project = await post("project", choice);
    expect(project.headers.get("content-disposition")).toContain(".zip");
    expect(project.headers.get("cache-control")).toBe("no-store");
    expect(Buffer.from(await project.arrayBuffer())).toEqual(androidProject(build, choice).zip());
    expect(calls).toHaveLength(0);
    const apk = await post("apk", choice);
    expect(apk.status).toBe(200);
    expect(apk.headers.get("content-type")).toBe("application/vnd.android.package-archive");
    expect(await apk.text()).toBe("PK\x03\x04fixture");
    expect(calls).toHaveLength(1);
    expect(await readdir(join(home, "mobile"))).toEqual([buildId + ".json"]);
    expect(await mobile.get(buildId)).toEqual(build);
  } finally { server.stop(true); await workspace.shutdown(); }
});

test("cancelled and failed compiler jobs release the slot and do not expose diagnostics", async () => {
  const begun = Promise.withResolvers<void>();
  const { mobile, build } = await fixture(async (_, signal) => {
    begun.resolve();
    return new Promise((_res, reject) => {
      signal.addEventListener("abort", () => reject(new Error(marker)), { once: true });
    });
  });
  const uploads = new MobileUploads();
  const controller = new AbortController();
  const running = uploads.reconstruct(mobile, buildId, selection(build), "apk", controller.signal);
  await begun.promise;
  expect(uploads.busy).toBe(true);
  await expect(uploads.reconstruct(mobile, buildId, selection(build), "apk", controller.signal)).rejects.toThrow("Wait");
  controller.abort();
  await expect(running).rejects.toThrow("cancelled");
  expect(uploads.busy).toBe(false);
  const failing = await fixture(async () => { throw new Error(marker); });
  await expect(uploads.reconstruct(failing.mobile, buildId, selection(build), "apk", new AbortController().signal))
    .rejects.toThrow("Build failed");
  expect(uploads.busy).toBe(false);
  const args = builderArgs("unit");
  expect(args).toContain("openhack-mobile-builder:1");
  for (const flag of ["--pull=never", "--network=none", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--rm"]) {
    expect(args).toContain(flag);
  }
  expect(args.join(" ")).not.toMatch(/--mount|--volume|docker\.sock|--env|--privileged/);
});

test("function preview separates supported expressions from metadata and unavailable bodies", async () => {
  const props = { busy: false, attached: false, attach: () => {}, importSymbols: () => {}, analyze: () => {}, download: () => {}, cancel: () => {}, notice: "" };
  const { build } = await fixture();
  const html = renderToStaticMarkup(<MobileReconstruction {...props} build={build} />);
  for (const label of ["Reconstruct from Ghidra", "Android Studio ZIP", "Build test APK",
    "Needs review", "Java preview", "Argument p0", "fn0_demo_add_1", "mono_aot_file_info"]) expect(html).toContain(label);
  expect(html).not.toContain("Select demo_branch");
  const old = await fixture(undefined, true);
  const legacy = renderToStaticMarkup(<MobileReconstruction {...props} build={old.build} />);
  expect(legacy).toContain("symbol-only");
  expect(legacy).not.toContain("Java preview");
  expect(legacy).toContain("Attach original package");
});

test("internal address labels remain separate from exports, field inputs are explicit and type checked", async () => {
  const { mobile } = await fixture();
  const field = { name: "FUN_a4", entry: "0xa4", internal: true, field: "u8" };
  const full = { ...analysis, discovered: 4, attempted: 2, functions: [
    field, { ...field, name: "FUN_a8", entry: "0xa8", field: "i32" },
  ] };
  const build = await mobile.importSymbols(buildId, { ...symbols, analysis: full });
  const result = reconstructionIndex(build);
  expect(result.libraries[0]?.discovered).toBe(4);
  expect(result.libraries[0]?.attempted).toBe(2);
  expect(result.functions[0]?.internal).toBe(true);
  expect(result.functions[0]?.field).toBe("u8");
  expect(model(result.functions[0]!).evaluate([258])).toBe(2);
  expect(model(result.functions[1]!).evaluate([-320])).toBe(-320);
  const project = androidProject(build, selection(build));
  expect(project.zip().toString()).toContain("return input.value & 255;");
  expect(project.zip().toString()).toContain("new Sample(args[0])");
  expect(project.zip().toString()).toContain("0\t255\t-1\n");
  expect(project.zip().toString()).toContain("1\t-1\t-1\n");
  for (const invalid of [
    { functions: [{ ...field, name: "missing" }] }, { functions: [field, field] },
    { functions: [{ ...field, field: "ptr" }] }, { functions: [{ ...field, i32: [7] }] },
    { functions: [{ ...field, entry: "0xaa" }] }, { functions: [{ ...field, internal: false }] },
    { attempted: 5 }, { discovered: 1 }, { attempted: -1 },
  ]) expect(symbolSchema.safeParse({ ...symbols, analysis: { ...full, ...invalid } }).success).toBe(false);
  expect(workerArgs("test", path, true)).toContain("functions");
  expect(workerArgs("test", path)).toContain("native");
});

test("identical return models share a preview count without losing distinct evidence", async () => {
  const { mobile } = await fixture();
  const functions = Array.from({ length: 5 }, (_, i) => ({
    name: "FUN_a" + i, entry: "0xa" + i, internal: true,
    ...(i < 2 ? { field: "i32" } : i === 2 ? { field: "u8" } : { i32: [i - 3] }),
  }));
  const build = await mobile.importSymbols(buildId, { ...symbols, analysis: {
    ...analysis, discovered: 5, attempted: 5, functions,
  } });
  const html = renderToStaticMarkup(<MobileReconstruction build={build} busy={false} attached={false}
    attach={() => {}} importSymbols={() => {}} analyze={() => {}} download={() => {}} cancel={() => {}} notice="" />);
  expect(html).toContain("5 ready · 4 distinct return expressions");
  expect(html).toContain("Show one per expression");
  expect(html).toContain("2 matching functions share this return expression");
  const content = androidProject(build, selection(build)).zip().toString();
  expect(content).toContain('"distinctReturnModels": 4');
  expect(content).toContain("fn0_FUN_a0");
  expect(content).toContain("fn1_FUN_a1");
});

test("repeating an export pass or failing discovery preserves completed internal analysis", async () => {
  const home = await mkdtemp(join(tmpdir(), "function-retry-"));
  homes.push(home);
  const bytes = Buffer.alloc(2048);
  bytes.write("PK\x03\x04");
  const id = createHash("sha256").update(bytes).digest("hex");
  const result = { ...symbols, apkSha256: id };
  const full = {
    ...analysis, discovered: 4, attempted: 2, limited: true, omitted: 1,
    functions: [...analysis.functions, { name: "FUN_a4", entry: "0xa4", internal: true, field: "u8" }],
  };
  let fail = false;
  const mobile = new AndroidArtifacts(home, async (_, file, _signal, discover) => {
    if (fail) throw new Error("worker cancelled");
    expect(file).toBe(path);
    return { ...result, analysis: discover ? full : analysis };
  });
  await mobile.importInventory({ ...inventory, sha256: id });
  const first = await mobile.native(id, bytes, path, undefined, true);
  expect(reconstructionIndex(first).functions).toHaveLength(2);
  const report = mobileMarkdown(first);
  expect(report).toContain("4 internal candidates · 2 checked");
  expect(report).toContain("1 field reads requiring sample input");
  expect(report).toContain("Analysis reached its limits");
  expect(report).not.toContain("FUN_a4");
  expect(await mobile.native(id, bytes, path)).toEqual(first);
  fail = true;
  await expect(mobile.native(id, bytes, path, undefined, true)).rejects.toThrow("worker cancelled");
  expect(await mobile.get(id)).toEqual(first);
  const imported = await mobile.importSymbols(id, { ...result, analysis });
  expect(reconstructionIndex(imported).functions).toHaveLength(1);
});

test("large Ghidra artifacts round-trip over bounded chunks without changing the general request limit", async () => {
  const { home, mobile } = await fixture();
  const workspace = Object.assign(new LocalWorkspace({ home }), { mobile });
  const server = startDashboard({ workspace, port: 0 });
  const base = "http://127.0.0.1:" + server.port + "/api/mobile/uploads";
  const headers = { "Content-Type": "application/json", "X-OpenHack-Client": "dashboard" };
  const post = (part: string, value: unknown) =>
    fetch(base + part, { method: "POST", headers, body: JSON.stringify(value) });
  const count = 1024;
  const extended = { ...symbols, analysis: { ...analysis, discovered: count, attempted: count,
    functions: Array.from({ length: count }, (_, i) => ({
      name: "FUN_" + i.toString(16), entry: "0x" + i.toString(16), internal: true, field: "u8",
    })),
  } };
  const data = Buffer.from(JSON.stringify(extended, null, 2));
  expect(data.length).toBeGreaterThan(65536);
  try {
    const key = "/" + (await (await post("", { sizes: [data.length] })).json()).id;
    expect((await post(key + "/metadata", { buildId })).status).toBe(409);
    for (let offset = 0; offset < data.length; offset += 65536) {
      const result = await fetch(base + key + "/chunks/" + offset, {
        method: "POST", headers: { ...headers, "Content-Type": "application/octet-stream" },
        body: new Uint8Array(data.subarray(offset, offset + 65536)),
      });
      expect(result.status).toBe(200);
    }
    const saved = await post(key + "/metadata", { buildId });
    expect(saved.status).toBe(201);
    const build = (await saved.json()).build;
    expect(reconstructionIndex(build).functions).toHaveLength(count);
    expect((await post(key + "/metadata", { buildId })).status).toBe(410);
    const request = selection(build);
    expect(JSON.stringify(request).length).toBeLessThan(65536);
    expect(androidProject(build, request).zip().toString()).toContain("fn1023_FUN_3ff");
    const transfers = new MobileUploads();
    const bad = Buffer.from("PRIVATE_FIXTURE_MARKER");
    const slot = transfers.create({ sizes: [bad.length] });
    transfers.append(slot.id, 0, bad);
    await expect(transfers.metadata(mobile, slot.id, buildId)).rejects.toThrow("Invalid JSON file.");
    expect(() => transfers.append(slot.id, 0, bad)).toThrow("expired");
  } finally { server.stop(true); await workspace.shutdown(); }
});
