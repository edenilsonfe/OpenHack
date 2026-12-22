import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { AndroidArtifacts } from "../src/core/android-artifacts";
import { workerArgs } from "../src/core/android-worker";
import { LocalWorkspace } from "../src/core/workspace";
import { startDashboard } from "../src/server";
import { buildSummary, compareBuilds, inventorySchema } from "../src/shared/android-artifacts";
import { mobileMarkdown, comparisonMarkdown } from "../src/shared/android-report";
import { MobileComparison, MobileInventory } from "../web/src/pages/MobilePage";

const homes: string[] = [];
async function home() {
  const dir = await mkdtemp(join(tmpdir(), "mobile-"));
  homes.push(dir);
  return dir;
}
afterEach(async () => { for (const dir of homes.splice(0)) await rm(dir, { recursive: true, force: true }); });
const apk = Buffer.from("PK\x03\x04synthetic");
const sha256 = createHash("sha256").update(apk).digest("hex");
const secret = "PRIVATE_FIXTURE_MARKER";
const lib = { path: "lib/arm64-v8a/libhello.so", bytes: 42, sha256: "b".repeat(64) };
const build = {
  schema: 1, format: "apk", sha256, bytes: apk.length, packageName: "org.example.store", versionName: "3.1", versionCode: 31,
  signerSha256: "d".repeat(64), minSdk: 25, targetSdk: 35, tool: { name: "apkanalyzer", version: "12.0", log: secret },
  components: [{ type: "activity", name: "org.example.store.App", source: secret }], permissions: ["android.permission.INTERNET"],
  dex: { count: 1, packages: ["org.example.store"], status: "complete" },
  files: { count: 4, dexBytes: 120, nativeBytes: 84, resourceBytes: 0, otherBytes: 60 },
  libraries: [lib, { ...lib, path: "lib/x86_64/libhello.so" }], raw: secret,
};
const symbols = {
  schema: 1, apkSha256: sha256, path: lib.path, librarySha256: lib.sha256, tool: { name: "Ghidra", version: "12.0" },
  project: "Store31", exports: ["hello"], dependencies: ["libc.so"], strings: [secret],
};

test("import projects only metadata, preserves content identity and separates ABIs", async () => {
  const dir = await home(), mobile = new AndroidArtifacts(dir);
  const a = await mobile.importInventory(build);
  const b = await mobile.importInventory(build);
  expect(a).toEqual(b);
  expect((await mobile.list()).builds).toHaveLength(1);
  expect((await readdir(join(dir, "mobile")))).toEqual([sha256 + ".json"]);
  expect(await readFile(join(dir, "mobile", sha256 + ".json"), "utf8")).not.toContain(secret);
  const diff = compareBuilds(a, b);
  expect(diff.libraries.compared.map(l => l.changed)).toEqual([false, false]);
  expect(diff.permissions).toEqual({ added: [], removed: [] });
  expect(diff.manifest).toEqual([]);
  const pure = await mobile.importInventory({ ...build, sha256: "e".repeat(64), libraries: [], files: { ...build.files, nativeBytes: 0 } });
  expect(buildSummary(pure).nativeStatus).toBe("not-applicable");
  await expect(mobile.importInventory({ ...build, packageName: "org.example.conflict" })).rejects.toThrow("Conflicting");
});

test("incomplete evidence is inconclusive, and changes link to their manifest and native library", async () => {
  const mobile = new AndroidArtifacts(await home());
  await mobile.importInventory(build);
  for (const mismatch of [{ apkSha256: "f".repeat(64) }, { librarySha256: "f".repeat(64) }, { path: "lib/arm/libno.so" }]) {
    await expect(mobile.importSymbols(sha256, { ...symbols, ...mismatch })).rejects.toThrow("match");
  }
  const first = await mobile.importSymbols(sha256, symbols);
  const second = await mobile.importInventory({ ...build, sha256: "f".repeat(64), versionCode: 32, permissions: [...build.permissions, "android.permission.CAMERA"],
    libraries: [{ ...lib, sha256: "a".repeat(64) }, build.libraries[1]], dex: { ...build.dex, status: "partial", packages: [] } });
  const diff = compareBuilds(first, second);
  expect(diff.permissions.added).toEqual(["android.permission.CAMERA"]);
  expect(diff.packages).toBeNull();
  expect(diff.libraries.compared[0]).toMatchObject({ changed: true, symbols: null });
  const complete = await mobile.importSymbols(second.id, { ...symbols, apkSha256: second.id, librarySha256: "a".repeat(64), exports: ["new_symbol"] });
  const change = await mobile.diff(first.id, second.id);
  expect(change.libraries.compared[0]?.symbols?.exports).toEqual({ added: ["new_symbol"], removed: ["hello"] });
  const html = renderToStaticMarkup(<><MobileInventory build={complete} onSymbols={() => {}} /><MobileComparison diff={change} /></>);
  expect(html).toContain("android.permission.CAMERA");
  expect(html).toContain("Symbols inconclusive");
  expect(html).toContain("Library paths");
  expect(html).toContain("Binary changed");
  expect(comparisonMarkdown(change)).toContain("## Library paths");
  for (const output of [JSON.stringify(complete), mobileMarkdown(complete), comparisonMarkdown(change), html]) {
    expect(output).not.toContain(secret);
    expect(output).toContain("new_symbol");
  }
});

test("comparison requires a matching package and explicit review of unknown or changed signer", async () => {
  const mobile = new AndroidArtifacts(await home());
  const a = await mobile.importInventory(build);
  const b = await mobile.importInventory({ ...build, sha256: "a".repeat(64), signerSha256: null });
  const c = await mobile.importInventory({ ...build, sha256: "b".repeat(64), signerSha256: "c".repeat(64) });
  const d = await mobile.importInventory({ ...build, sha256: "c".repeat(64), packageName: "org.example.other" });
  for (const other of [b, c]) {
    expect(() => compareBuilds(a, other)).toThrow("Review");
    expect(compareBuilds(a, other, true).identity).not.toBe("matching");
  }
  expect(() => compareBuilds(a, d, true)).toThrow("different Android");
});

test("invalid paths, oversized inventories and ambiguous duplicates fail before writes", async () => {
  const service = new AndroidArtifacts(await home());
  for (const path of ["/tmp/libbad.so", "../test", "lib/../libbad.so", "lib\\a\\libbad.so", "C:/lib/abi/libbad.so", lib.path]) {
    expect(inventorySchema.safeParse({ ...build, libraries: [lib, { ...lib, path }] }).success).toBe(false);
  }
  await expect(service.importInventory({ ...build, bytes: 300 * 1024 * 1024 })).rejects.toThrow();
  await expect(service.importInventory({ ...build, format: "aab" })).rejects.toThrow();
  await expect(service.get("../keys")).rejects.toThrow();
  expect((await service.list()).builds).toEqual([]);
});

test("offline adapters pin the APK hash and never erase previous evidence on failure", async () => {
  const dir = await home();
  const loader = new AndroidArtifacts(dir, async (_, path) => path ? symbols : build);
  const unavailable = new AndroidArtifacts(dir, async () => { throw new Error("unavailable"); });
  const wrong = new AndroidArtifacts(dir, async () => ({ ...build, sha256: "a".repeat(64) }));
  await expect(wrong.importApk(apk)).rejects.toThrow("fingerprint");
  await expect(loader.importApk(Buffer.from("invalid"))).rejects.toThrow();
  const saved = await loader.importApk(apk);
  expect(saved.source).toBe("android-sdk");
  await expect(unavailable.native(sha256, apk, lib.path)).rejects.toThrow();
  expect((await loader.get(sha256)).native[lib.path]?.status).toBe("unavailable");
  const aborted = AbortSignal.abort();
  await expect(loader.native(sha256, apk, lib.path, aborted)).rejects.toThrow();
  expect((await loader.get(sha256)).native[lib.path]?.status).toBe("interrupted");
  const result = await loader.native(sha256, apk, lib.path);
  expect(result.native[lib.path]).toMatchObject({ source: "headless", status: "complete" });
  await expect(unavailable.native(sha256, apk, lib.path)).rejects.toThrow();
  expect((await loader.get(sha256)).native[lib.path]?.status).toBe("complete");
  expect((await loader.get(sha256)).inventory.permissions).toEqual(build.permissions);
  for (const path of [undefined, lib.path]) {
    const args = workerArgs("fixture", path);
    for (const flag of ["--pull=never", "--network=none", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--rm"]) expect(args).toContain(flag);
    expect(args.join(" ")).not.toMatch(/--mount|--volume|docker\.sock|--env|--privileged/);
  }
});

test("dashboard mutations require local client headers and expose only projected metadata", async () => {
  const workspace = new LocalWorkspace({ home: await home() });
  const server = startDashboard({ workspace, port: 0 });
  const base = "http://127.0.0.1:" + server.port + "/api/mobile";
  const send = (suffix: string, value: unknown, method = "POST") => fetch(base + suffix, { method,
    headers: { "Content-Type": "application/json", "X-OpenHack-Client": "dashboard" }, body: JSON.stringify(value) });
  try {
    expect((await fetch(base, { method: "POST", body: JSON.stringify(build) })).status).toBe(403);
    expect((await send("", build)).status).toBe(201);
    expect((await send("/" + sha256 + "/symbols", symbols)).status).toBe(200);
    expect(await (await fetch(base + "/" + sha256)).text()).not.toContain(secret);
    expect(await (await fetch(base)).text()).toContain(build.packageName);
    expect((await send("/" + sha256 + "/diff", { baseline: sha256 })).status).toBe(200);
    expect((await send("/" + sha256, {}, "DELETE")).status).toBe(200);
    expect((await fetch(base + "/" + sha256)).status).toBe(404);
  } finally { server.stop(true); await workspace.shutdown(); }
});

test("CLI import, list, diff, manual symbols, export and retention work without Docker", async () => {
  const dir = await home();
  const run = async (...args: string[]) => {
    const proc = Bun.spawn([process.execPath, resolve("src/cli/index.ts"), "mobile", ...args], {
      env: { ...process.env, OPENHACK_HOME: dir, OPENHACK_TELEMETRY: "0", OPENHACK_NO_UPDATE_CHECK: "1", PATH: dir },
      stdout: "pipe", stderr: "pipe",
    });
    const [code, out, err] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    expect(out + err).not.toContain(secret);
    return { code, out, err };
  };
  const path = join(dir, "input.json");
  await writeFile(path, JSON.stringify(build));
  expect((await run("import", path, "--json")).code).toBe(0);
  expect(JSON.parse((await run("list", "--json")).out).builds[0].id).toBe(sha256);
  await writeFile(path, JSON.stringify(symbols));
  expect((await run("symbols", sha256, path)).out).toContain("Ghidra");
  expect((await run("report", sha256)).out).toContain("AndroidManifest.xml");
  expect(JSON.parse((await run("diff", sha256, sha256, "--json")).out).identity).toBe("identical");
  expect((await run("list", "--review-identity")).code).toBe(1);
  expect((await run("remove", sha256)).code).toBe(0);
  expect((await run("report", sha256)).code).toBe(1);
}, 30000);
