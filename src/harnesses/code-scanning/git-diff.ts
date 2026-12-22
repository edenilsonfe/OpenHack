import { spawn } from "node:child_process";
import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

const INVALID_REF = /^-|[\s\0\x01-\x1f\x7f]/;

export function isValidGitRef(ref: string): boolean {
  return ref.length > 0 && ref.length <= 200 && !INVALID_REF.test(ref);
}

function runGit(cwd: string, args: string[], signal?: AbortSignal): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((done, reject) => {
    const child = spawn("git", ["-C", cwd, ...args], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const onAbort = () => { child.kill("SIGKILL"); reject(signal?.reason ?? new Error("Aborted")); };
    if (signal?.aborted) { onAbort(); return; }
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout?.on("data", chunk => { stdout += chunk.toString("utf8"); });
    child.stderr?.on("data", chunk => { stderr += chunk.toString("utf8"); });
    child.on("error", error => { signal?.removeEventListener("abort", onAbort); reject(error); });
    child.on("close", code => {
      signal?.removeEventListener("abort", onAbort);
      done({ code: code ?? -1, stdout, stderr });
    });
  });
}

/** Files modified, added, copied, renamed since `baseRef`, plus untracked files, relative to `root` using POSIX separators. */
export async function changedFilesSince(root: string, baseRef: string, signal?: AbortSignal): Promise<Set<string>> {
  const ref = baseRef.trim();
  if (!isValidGitRef(ref)) throw new Error(`Invalid git ref: ${baseRef}.`);
  const realRoot = await realpath(resolve(root));
  const top = await runGit(realRoot, ["rev-parse", "--show-toplevel"], signal);
  if (top.code !== 0 || !top.stdout.trim()) throw new Error("--diff requires a git repository.");
  const verified = await runGit(realRoot, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], signal);
  if (verified.code !== 0) throw new Error(`Unknown git ref: ${ref}.`);
  const realToplevel = await realpath(top.stdout.trim());

  const diff = await runGit(realRoot, ["diff", "--name-only", "-z", "--diff-filter=ACMR", ref, "--"], signal);
  if (diff.code !== 0) throw new Error(`Could not compute git diff against ${ref}.`);
  const untracked = await runGit(realRoot, ["ls-files", "--full-name", "--others", "--exclude-standard", "-z"], signal);
  if (untracked.code !== 0) throw new Error("Could not list untracked files.");

  const changed = new Set<string>();
  for (const raw of `${diff.stdout}${untracked.stdout}`.split("\0")) {
    if (!raw) continue;
    const full = resolve(realToplevel, raw);
    const rel = relative(realRoot, full);
    if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) continue;
    changed.add(rel.split(sep).join("/"));
  }
  return changed;
}
