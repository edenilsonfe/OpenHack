import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Docker, toolEnvironment } from "../harnesses/pentest/docker";
import { INVENTORY_LIMIT } from "../shared/android-artifacts";
import type { Probe, Reader } from "./mobile/adapter-registry";
import { PART_LIMIT } from "./mobile/artifact-store";

export type MobileWorker = (input: Buffer, path?: string, signal?: AbortSignal, discover?: boolean) => Promise<unknown>;

function endpoint(): string {
  if (process.platform === "win32") return "npipe:////./pipe/docker_engine";
  const socket = join(homedir(), ".docker", "run", "docker.sock");
  return "unix://" + (existsSync(socket) ? socket : "/var/run/docker.sock");
}

// No bind mounts, uploaded plugins or platform-specific shell commands. Only fixed images get the bytes.
function sandbox(name: string) {
  return ["run", "--pull=never", "--rm", "--name", name, "-i", "--network=none", "--read-only",
    "--user=65534:65534", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--pids-limit=160", "--cpus=2",
    "--memory=3g", "--memory-swap=3g", "--tmpfs=/tmp:rw,nosuid,nodev,size=1g,mode=1777"];
}

export function workerArgs(name: string, path?: string, discover = false) {
  return [...sandbox(name), ...(path ? ["openhack-mobile-ghidra:3", discover ? "functions" : "native", path] : ["openhack-mobile-sdk:2", "inventory"])];
}

export function builderArgs(name: string) {
  return [...sandbox(name), "openhack-mobile-builder:1"];
}

export function recoveryArgs(name: string, reader: Reader, source: boolean, symbols: number) {
  return [...sandbox(name), "openhack-mobile-recovery:2", reader, source ? "source" : "index", String(symbols)];
}
export const isolatedProbe: Probe = async (reader,input,source,signal,symbols) => {
  const output = await run(symbols ? Buffer.concat([symbols,input]) : input,signal,"recover",undefined,false,
    {reader,source,symbols:symbols?.length ?? 0});
  return JSON.parse(output.toString("utf8"));
};

export type MobileCompiler = (data: Buffer, signal: AbortSignal) => Promise<Buffer>;
export const isolatedCompiler: MobileCompiler = (data, signal) => run(data, signal, "compile");
export const isolatedAppCompiler: MobileCompiler = (data, signal) => run(data, signal, "app");

export const isolatedWorker: MobileWorker = async (input, path, signal, discover = false) => {
  const output = await run(input, signal, "analyze", path, discover);
  try { return JSON.parse(output.toString("utf8")); }
  catch { throw new Error("The isolated worker returned an invalid inventory."); }
};

async function run(input: Buffer, signal: AbortSignal | undefined, action: "analyze" | "compile" | "recover" | "app", path?: string, discover = false,
  recovery?: {reader: Reader; source: boolean; symbols: number}) {
  const cli = await new Docker().command();
  if (!cli) throw new Error("Local Docker is unavailable. Import a JSON inventory instead.");
  signal?.throwIfAborted();
  const name = "openhack-mobile-" + crypto.randomUUID();
  const prefix = ["--host", endpoint()];
  // Ignore remote Docker contexts. Never forward the caller's environment to the image.
  const env = toolEnvironment({ PATH: process.env.PATH, HOME: homedir(), USERPROFILE: homedir(),
    SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP });
  const args = recovery ? recoveryArgs(name,recovery.reader,recovery.source,recovery.symbols)
    : action === "app" ? [...sandbox(name),"openhack-mobile-app:1"]
    : action === "compile" ? builderArgs(name) : workerArgs(name, path, discover);
  const limit = action === "recover" ? PART_LIMIT : action === "app" ? 24 * 1024 * 1024 : INVENTORY_LIMIT;
  const child = spawn(cli, [...prefix, ...args], {
    env, windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
  });
  const output: Buffer[] = [];
  let size = 0, interrupted = false;
  const abort = () => { interrupted = true; child.kill("SIGKILL"); };
  const timer = setTimeout(abort, action === "compile" ? 120_000 : discover ? 240_000 : path ? 180_000 : 300_000);
  signal?.addEventListener("abort", abort, { once: true });
  try {
    const exit = new Promise<number | null>(resolve => {
      child.once("error", () => resolve(null));
      child.once("close", resolve);
    });
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) abort();
      else output.push(chunk);
    });
    child.stdin.on("error", () => {}); // Missing image or a worker rejecting input early.
    child.stdin.end(input);
    const code = await exit;
    if (interrupted) throw new Error("Mobile analysis interrupted or exceeded its limits.");
    if (code === 2) throw new Error("Invalid Android package. Check the format, limits and matching base and split APKs.");
    if (code !== 0) throw new Error("Local worker unavailable. Check the image or import a JSON inventory.");
    return Buffer.concat(output);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    if (interrupted) await new Promise<void>(resolve => {
      const cleanup = spawn(cli, [...prefix, "rm", "-f", name], { env, windowsHide: true, stdio: "ignore", timeout: 10000 });
      cleanup.on("error", () => resolve());
      cleanup.on("close", () => resolve());
    });
  }
}
