import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Docker, toolEnvironment } from "../harnesses/pentest/docker";
import { INVENTORY_LIMIT } from "../shared/android-artifacts";

export type MobileWorker = (input: Buffer, path?: string, signal?: AbortSignal) => Promise<unknown>;

function endpoint(): string {
  if (process.platform === "win32") return "npipe:////./pipe/docker_engine";
  const socket = join(homedir(), ".docker", "run", "docker.sock");
  return "unix://" + (existsSync(socket) ? socket : "/var/run/docker.sock");
}

// No bind mounts, uploaded plugins or platform-specific shell commands. Only fixed images get the bytes.
export function workerArgs(name: string, path?: string) {
  return ["run", "--pull=never", "--rm", "--name", name, "-i", "--network=none", "--read-only",
    "--user=65534:65534", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--pids-limit=160", "--cpus=2",
    "--memory=3g", "--memory-swap=3g", "--tmpfs=/tmp:rw,nosuid,nodev,size=1g,mode=1777",
    ...(path ? ["openhack-mobile-ghidra:1", "native", path] : ["openhack-mobile-sdk:1", "inventory"])];
}

export const isolatedWorker: MobileWorker = async (input, path, signal) => {
  const cli = await new Docker().command();
  if (!cli) throw new Error("Local Docker is unavailable. Import a JSON inventory instead.");
  signal?.throwIfAborted();
  const name = "openhack-mobile-" + crypto.randomUUID();
  const prefix = ["--host", endpoint()];
  // Ignore remote Docker contexts. Never forward the caller's environment to the image.
  const env = toolEnvironment({ PATH: process.env.PATH, HOME: homedir(), USERPROFILE: homedir(),
    SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP });
  const child = spawn(cli, [...prefix, ...workerArgs(name, path)], {
    env, windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
  });
  const output: Buffer[] = [];
  let size = 0, interrupted = false;
  const abort = () => { interrupted = true; child.kill("SIGKILL"); };
  const timer = setTimeout(abort, path ? 180_000 : 120_000);
  signal?.addEventListener("abort", abort, { once: true });
  try {
    const exit = new Promise<number | null>(resolve => {
      child.once("error", () => resolve(null));
      child.once("close", resolve);
    });
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > INVENTORY_LIMIT) abort();
      else output.push(chunk);
    });
    child.stdin.on("error", () => {}); // Missing image or a worker rejecting input early.
    child.stdin.end(input);
    const code = await exit;
    if (interrupted) throw new Error("Mobile analysis interrupted or exceeded its limits.");
    if (code === 2) throw new Error("Invalid, oversized or unsupported APK. Split APKs and app bundles are unsupported.");
    if (code !== 0) throw new Error("Local worker unavailable. Check the image or import a JSON inventory.");
    try { return JSON.parse(Buffer.concat(output).toString("utf8")); }
    catch { throw new Error("The isolated worker returned an invalid inventory."); }
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    if (interrupted) await new Promise<void>(resolve => {
      const cleanup = spawn(cli, [...prefix, "rm", "-f", name], { env, windowsHide: true, stdio: "ignore", timeout: 10000 });
      cleanup.on("error", () => resolve());
      cleanup.on("close", () => resolve());
    });
  }
};
