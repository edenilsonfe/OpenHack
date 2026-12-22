import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changedFilesSince, isValidGitRef } from "../../../src/harnesses/code-scanning/git-diff";
import { planSource } from "../../../src/harnesses/code-scanning/coverage";
import { inventory } from "../../../src/harnesses/code-scanning/project";
import { newReport, scan } from "../../../src/harnesses/code-scanning/scanner";
import { Store } from "../../../src/harnesses/code-scanning/store";
import type { AgentClient, AgentOptions } from "../../../src/harnesses/code-scanning/openai";
import { withReviews } from "./review-fixture";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

async function git(cwd: string, args: string[]) {
  const proc = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`git ${args.join(" ")} failed (${code}): ${err || out}`);
  return out;
}

async function initRepo() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "openhack-git-diff-")));
  roots.push(root);
  await git(root, ["init", "-b", "main"]);
  await git(root, ["config", "user.email", "test@example.com"]);
  await git(root, ["config", "user.name", "Test User"]);
  await mkdir(join(root, "src"), { recursive: true });
  await mkdir(join(root, "sub"), { recursive: true });
  await writeFile(join(root, "src", "unchanged.ts"), "export const keep = 1;\n");
  await writeFile(join(root, "src", "modified.ts"), "export const val = 1;\n");
  await writeFile(join(root, "sub", "inside.ts"), "export const inside = 1;\n");
  await git(root, ["add", "."]);
  await git(root, ["commit", "-m", "initial"]);
  return root;
}

const recon = { overview: "Diff fixture", stack: ["TypeScript"], entryPoints: [], trustBoundaries: [], risks: [] };

test("isValidGitRef accepts valid refs and rejects empty or flag-like/control strings", () => {
  expect(isValidGitRef("main")).toBe(true);
  expect(isValidGitRef("origin/main")).toBe(true);
  expect(isValidGitRef("HEAD~1")).toBe(true);
  expect(isValidGitRef("v2.1.1")).toBe(true);
  expect(isValidGitRef("")).toBe(false);
  expect(isValidGitRef("--exec=evil")).toBe(false);
  expect(isValidGitRef("main branch")).toBe(false);
  expect(isValidGitRef("main\nother")).toBe(false);
});

test("changedFilesSince returns modified and untracked files relative to root or subdirectory", async () => {
  const root = await initRepo();
  await writeFile(join(root, "src", "modified.ts"), "export const val = 2;\n");
  await writeFile(join(root, "src", "added file.ts"), "export const added = true;\n");
  await writeFile(join(root, "sub", "inside.ts"), "export const inside = 2;\n");

  await writeFile(join(root, "sub", "new.ts"), "export const added = 1;\n");
  const fromRoot = await changedFilesSince(root, "main");
  expect([...fromRoot].sort()).toEqual(["src/added file.ts", "src/modified.ts", "sub/inside.ts", "sub/new.ts"]);

  const fromSub = await changedFilesSince(join(root, "sub"), "main");
  expect([...fromSub].sort()).toEqual(["inside.ts", "new.ts"]);

  await expect(changedFilesSince(root, "nonexistent-ref")).rejects.toThrow("Unknown git ref");
});

test("changedFilesSince fails cleanly outside a git repository", async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "openhack-nogit-")));
  roots.push(dir);
  await expect(changedFilesSince(dir, "main")).rejects.toThrow("--diff requires a git repository");
});

test("planSource filters assignments to includePaths when provided", async () => {
  const root = await initRepo();
  const project = await inventory(root);
  const full = planSource(project).flat().map(seg => seg.path);
  expect(full).toContain("src/unchanged.ts");
  expect(full).toContain("src/modified.ts");

  const filtered = planSource(project, new Set(["src/modified.ts"])).flat().map(seg => seg.path);
  expect(filtered).toEqual(["src/modified.ts"]);
});

test("incremental diff scan reviews only changed files while keeping full snapshot context", async () => {
  const root = await initRepo();
  await writeFile(join(root, "src", "modified.ts"), "export const val = 2;\n");
  const seenPrompts: string[] = [];
  const client: AgentClient = {
    async run<T>(o: AgentOptions<T>) {
      seenPrompts.push(o.prompt);
      const value = o.name === "Recon" ? recon : { findings: [] };
      return o.schema.parse(withReviews(value, o.prompt));
    },
  };
  const report = newReport(root, "test");
  await scan({
    report,
    store: new Store(root, join(root, ".openhack")),
    client,
    steps: 8,
    workers: 2,
    diffBase: "main",
    signal: AbortSignal.timeout(15_000),
    onChange() {},
  });
  expect(report.state).toBe("complete");
  expect(report.execution?.diffBase).toBe("main");
  expect(report.execution?.diffFiles).toEqual(["src/modified.ts"]);
  const hunterTasks = report.execution!.tasks.filter(t => t.role === "research");
  expect(hunterTasks.length).toBeGreaterThan(0);
  for (const task of hunterTasks) {
    expect(task.segments!.map(s => s.path)).toEqual(["src/modified.ts"]);
  }
  expect(report.inventory.files).toBe(3);
  expect(seenPrompts.some(p => p.includes("Diff scope (main)"))).toBe(true);
});

test("incremental diff scan completes cleanly with zero LLM calls when nothing changed", async () => {
  const root = await initRepo();
  let calls = 0;
  const client: AgentClient = {
    async run<T>(o: AgentOptions<T>) {
      calls++;
      return o.schema.parse(withReviews(o.name === "Recon" ? recon : { findings: [] }, o.prompt));
    },
  };
  const report = newReport(root, "test");
  await scan({
    report,
    store: new Store(root, join(root, ".openhack")),
    client,
    steps: 8,
    workers: 2,
    diffBase: "main",
    signal: AbortSignal.timeout(15_000),
    onChange() {},
  });
  expect(report.state).toBe("complete");
  expect(report.phase).toBe("No changed source files to review");
  expect(calls).toBe(0);
  expect(report.execution?.diffFiles).toEqual([]);
});
