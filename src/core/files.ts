import { constants } from "node:fs";
import { mkdir, lstat, link, open, rename, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { dirname, join, resolve } from "node:path";

// NTFS does not expose access grants through stat.mode. Query SIDs, independent of
// the system language. Neither the file contents nor the path are PowerShell code.
export async function assertPrivateWindowsPath(path: string): Promise<void> {
  const system = process.env.SystemRoot ?? "C:\\Windows";
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$acl = Get-Acl -LiteralPath $env:OPENHACK_ACL_PATH",
    "$sid = [System.Security.Principal.SecurityIdentifier]",
    "if ($acl.GetOwner($sid).Value -ne [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value) { exit 1 }",
    "foreach ($rule in $acl.GetAccessRules($true, $true, $sid)) {",
    "  if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -in 'S-1-1-0','S-1-5-11','S-1-5-32-545') { exit 1 }",
    "}",
  ].join("\n");
  try {
    await promisify(execFile)(join(system, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
      { env: { SystemRoot: system, OPENHACK_ACL_PATH: path }, windowsHide: true, timeout: 8000 });
  } catch {
    throw new Error("Cannot verify owner-only permissions. Check the Windows file owner and access rules.");
  }
}

export function dataHome(home?: string): string {
  return resolve(home ?? process.env.OPENHACK_HOME ?? `${homedir()}/.openhack`);
}
export async function privateDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`Storage must be a real directory: ${path}`);
  // Windows uses inherited ACLs, not POSIX directory modes; fchmod fails there.
  if (process.platform === "win32") return;
  const directory = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await directory.chmod(0o700); } finally { await directory.close(); }
}
export async function regularDirectory(path: string): Promise<void> {
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`Storage must be a real directory: ${path}`);
}
export async function readRegular(path: string, maxBytes = 128 * 1024 * 1024): Promise<string> {
  return (await readRegularBytes(path, maxBytes)).toString("utf8");
}
export async function readRegularBytes(path: string, maxBytes: number): Promise<Buffer> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error("Storage must contain regular files only.");
    if (info.size > maxBytes) throw new Error("Storage file exceeds its supported size limit.");
    const chunks: Buffer[] = [];
    let size = 0;
    for (;;) {
      const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, maxBytes - size + 1));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
      if (!bytesRead) break;
      size += bytesRead;
      if (size > maxBytes) throw new Error("Storage file exceeds its supported size limit.");
      chunks.push(chunk.subarray(0, bytesRead));
    }
    return Buffer.concat(chunks, size);
  } finally { await handle.close(); }
}
async function syncDirectory(path: string): Promise<void> {
  if (process.platform === "win32") return;
  const directory = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await directory.sync(); }
  catch (error) { if (!hasCode(error, "EINVAL") && !hasCode(error, "ENOTSUP")) throw error; }
  finally { await directory.close(); }
}
export async function atomicJson(path: string, value: unknown, options: { durable?: boolean } = {}): Promise<void> {
  return atomicText(path, `${JSON.stringify(value, null, 2)}\n`, options);
}
export async function atomicText(path: string, content: string, options: { durable?: boolean } = {}): Promise<void> {
  const existing = await lstat(path).catch(error => { if (isMissing(error)) return null; throw error; });
  if (existing && (!existing.isFile() || existing.nlink !== 1)) throw new Error("Storage must contain regular files only.");
  const temp = `${path}.${crypto.randomUUID()}.tmp`;
  const handle = await open(temp, "wx", 0o600);
  try {
    try { await handle.writeFile(content); if (options.durable) await handle.sync(); }
    finally { await handle.close(); }
    // A concurrent Windows reader can briefly block replacement. Never
    // unlink the old file or expose a partially written snapshot.
    for (let attempt = 0; ; attempt++) {
      try { await rename(temp, path); break; }
      catch (error) {
        if (process.platform !== "win32" || attempt >= 6 ||
            !["EPERM", "EACCES", "EBUSY"].some(code => hasCode(error, code))) throw error;
        await Bun.sleep(5 * 2 ** attempt);
        const current = await lstat(path).catch(failure => { if (!isMissing(failure)) throw failure; });
        if (current && (!current.isFile() || current.nlink !== 1)) throw error;
      }
    }
    if (options.durable) await syncDirectory(dirname(path));
  } finally { await unlink(temp).catch(() => {}); }
}
export function isMissing(error: unknown): boolean {
  return hasCode(error, "ENOENT");
}
function hasCode(error: unknown, code: string): boolean { return !!error && typeof error === "object" && "code" in error && error.code === code; }
export function processAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return !(error && typeof error === "object" && "code" in error && error.code === "ESRCH"); }
}
/** Atomic nonempty publication prevents a crash between creating a lock and writing its owner. */
export async function processLock(path: string): Promise<() => Promise<void>> {
  return acquireLock(path, 0);
}
async function acquireLock(path: string, depth: number): Promise<() => Promise<void>> {
  if (depth > 8) throw new Error("Storage recovery is busy. Retry shortly.");
  const token = `${process.pid}:${crypto.randomUUID()}`;
  const claim = async () => {
    const temporary = `${path}.${crypto.randomUUID()}.tmp`;
    const handle = await open(temporary, "wx", 0o600);
    try {
      try { await handle.writeFile(token); } finally { await handle.close(); }
      await link(temporary, path);
    } finally { await unlink(temporary).catch(() => {}); }
  };
  try { await claim(); }
  catch (error) {
    if (!hasCode(error, "EEXIST")) throw error;
    // Recovery gates carry their own owner and can themselves recover after a crash.
    const releaseRecovery = await acquireLock(`${path}.recovery`, depth + 1);
    try {
      const existing = await readRegular(path, 512).catch(e => { if (isMissing(e)) return null; throw e; });
      if (existing !== null && !/^[1-9]\d*(?::[a-f0-9-]+)?$/.test(existing)) throw new Error(`Lock is incomplete or invalid: ${path}. Stop scan processes before removing it.`);
      if (existing && processAlive(Number(existing.split(":")[0]))) throw new Error("Another process owns this operation. Wait for it to finish.");
      if (existing) await unlink(path);
      await claim();
    } finally { await releaseRecovery(); }
  }
  return async () => {
    const existing = await readRegular(path, 512).catch(e => { if (isMissing(e)) return ""; throw e; });
    if (existing === token) await unlink(path);
  };
}
