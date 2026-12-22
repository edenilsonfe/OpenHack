import { extname } from "node:path";
import { packageBytes, type AndroidArtifacts } from "../core/android-artifacts";
import { readRegular, readRegularBytes } from "../core/files";
import { APK_LIMIT, INVENTORY_LIMIT, MAX_APK_PARTS, packageFormat, type AndroidBuild } from "../shared/android-artifacts";
import { comparisonMarkdown, mobileMarkdown } from "../shared/android-report";
import type { CliValues } from "./args";

export const mobileHelp = `Read static metadata from Android packages you own or may review.
  mobile list [--json]
  mobile import <inventory.json|app.apk|app.aab|app.apks|app.xapk> [--json]
  mobile import <base.apk> <split.apk> ... [--json]
  mobile report <build-id> [--json]
  mobile diff <baseline-id> <build-id> [--review-identity] [--json]
  mobile symbols <build-id> <symbols.json> [--json]
  mobile native <build-id> <original-package> [split.apk ...] <lib/abi/libname.so> [--json]
  mobile remove <build-id> [--json]
Use local JSON inventories without Docker. Binary imports need the local offline SDK image.
Native metadata uses the optional local Ghidra image. Use the same files for native as for import.
Build IDs are SHA-256 digests of the package or the ordered split set. Single packages and sets have a 256 MiB limit.
Review a missing or changed signing certificate before using --review-identity.`;

export function validateMobile(args: string[], values: CliValues) {
  const action = args[1] ?? "list";
  const counts = new Map([["list", 0], ["import", 1], ["report", 1], ["diff", 2], ["symbols", 2], ["native", 3], ["remove", 1]]);
  const extra = args.slice(2).length - (counts.get(action) ?? Infinity);
  const maxExtra = action === "import" || action === "native" ? MAX_APK_PARTS - 1 : 0;
  if (extra < 0 || extra > maxExtra || (values["review-identity"] && action !== "diff")) throw new Error(mobileHelp);
  if (action === "import" && (extra || extname(args[2]!).toLowerCase() !== ".json")) packageFormat(args.slice(2));
  if (action === "native") packageFormat(args.slice(3, -1));
}

async function metadata(path: string) {
  if (extname(path).toLowerCase() !== ".json") throw new Error("Choose a JSON inventory.");
  try { return JSON.parse(await readRegular(path, INVENTORY_LIMIT)); }
  catch { throw new Error("Choose a readable JSON inventory up to 4 MiB."); }
}

async function binary(paths: string[]) {
  packageFormat(paths);
  const parts: Buffer[] = [];
  let remaining = APK_LIMIT;
  for (const path of paths) {
    try { parts.push(await readRegularBytes(path, remaining)); }
    catch { throw new Error("Choose readable Android packages up to 256 MiB in total."); }
    remaining -= parts.at(-1)!.length;
  }
  return packageBytes(parts);
}

export async function runMobileCli(service: AndroidArtifacts, values: CliValues, args: string[], json: (payload: unknown) => void) {
  const [, action = "list", a = "", b = ""] = args;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  const show = (build: AndroidBuild) => values.json ? json(build) : console.log(mobileMarkdown(build));
  try {
    switch (action) {
      case "list": {
        const result = await service.list();
        if (values.json) return json(result);
        if (result.invalid) console.error(result.invalid + " unreadable inventory files.");
        return console.log(result.builds.map(row => [row.id, row.packageName, row.versionCode, row.nativeStatus].join("  ")).join("\n") || "No Android builds yet.");
      }
      case "import":
        return show(extname(a).toLowerCase() === ".json" ? await service.importInventory(await metadata(a)) :
          await service.importApk(await binary(args.slice(2)), controller.signal));
      case "report": return show(await service.get(a));
      case "symbols": return show(await service.importSymbols(a, await metadata(b)));
      case "native": return show(await service.native(a, await binary(args.slice(3, -1)), args.at(-1)!, controller.signal));
      case "diff": {
        const result = await service.diff(a, b, values["review-identity"]);
        return values.json ? json(result) : console.log(comparisonMarkdown(result));
      }
      case "remove":
        await service.remove(a);
        return values.json ? json({ removed: a }) : console.log("Removed the saved inventory.");
      default: throw new Error(mobileHelp);
    }
  } catch (error) {
    if (controller.signal.aborted) { process.exitCode = 130; return; }
    if (error instanceof Error && !("code" in error)) throw error;
    throw new Error("Cannot access the local Android inventory. Check the build ID and data folder.");
  } finally {
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
  }
}
