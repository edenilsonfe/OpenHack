import { expect } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmod, link, lstat, stat, symlink as createSymlink } from "node:fs/promises";
import { join } from "node:path";
import { assertPrivateWindowsPath } from "../src/core/files";

const windows = process.platform === "win32";
const tools = join(process.env.SystemRoot ?? "C:\\Windows", "System32");

// Try a real symbolic link first. Without the Windows privilege, exercise the
// same boundary using an NTFS directory junction or a second link to the file.
export async function makeLink(target: string, alias: string) {
  if (!windows) return createSymlink(target, alias);
  const dir = await stat(target).then(info => info.isDirectory(), error => {
    if (error.code === "ENOENT") return true; // broken directory link fixture
    throw error;
  });
  try { await createSymlink(target, alias, dir ? "dir" : "file"); }
  catch (error) {
    if (!["EPERM", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    if (dir) await createSymlink(target, alias, "junction");
    else await link(target, alias);
  }
}

export async function expectPrivate(path: string, mode: 0o600 | 0o700) {
  const info = await lstat(path);
  expect(mode === 0o700 ? info.isDirectory() : info.isFile() && info.nlink === 1).toBe(true);
  if (windows) await assertPrivateWindowsPath(path);
  else expect(info.mode & 0o777).toBe(mode);
}

export async function setPublicRead(path: string, allow: boolean) {
  if (!windows) return chmod(path, allow ? 0o644 : 0o600);
  execFileSync(join(tools, "icacls.exe"), [path, ...(allow ? ["/grant", "*S-1-1-0:R"] : ["/remove:g", "*S-1-1-0"])]);
}

export async function denyRead(path: string) {
  if (!windows) {
    const mode = (await stat(path)).mode & 0o777;
    await chmod(path, 0);
    return () => chmod(path, mode);
  }
  const user = execFileSync(join(tools, "whoami.exe"), ["/user", "/fo", "csv", "/nh"], { encoding: "utf8" });
  const sid = user.match(/S-1-\d+(?:-\d+)+/)?.[0];
  if (!sid) throw new Error("Cannot identify the Windows test user");
  const tool = join(tools, "icacls.exe");
  execFileSync(tool, [path, "/deny", "*" + sid + ":(RD)"]);
  return () => { execFileSync(tool, [path, "/remove:d", "*" + sid]); };
}
