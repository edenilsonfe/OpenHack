import { extname } from "node:path";
import type { AndroidArtifacts } from "../core/android-artifacts";
import { readRegular, readRegularBytes } from "../core/files";
import { APK_LIMIT, INVENTORY_LIMIT, type AndroidBuild } from "../shared/android-artifacts";
import { comparisonMarkdown, mobileMarkdown } from "../shared/android-report";
import type { CliValues } from "./args";

export const mobileHelp = `Read static metadata from a single Android APK you own or may review.
  mobile list [--json]
  mobile import <inventory.json|app.apk> [--json]
  mobile report <build-id> [--json]
  mobile diff <baseline-id> <build-id> [--review-identity] [--json]
  mobile symbols <build-id> <symbols.json> [--json]
  mobile native <build-id> <original.apk> <lib/abi/libname.so> [--json]
  mobile remove <build-id> [--json]
Use local JSON inventories without Docker. Binary imports need the local offline SDK image.
Native metadata uses the optional local Ghidra image. Build IDs are APK SHA-256 digests.
Review a missing or changed signing certificate before using --review-identity.`;

export function validateMobile(args: string[], values: CliValues) {
  const action = args[1] ?? "list";
  const counts = new Map([["list", 0], ["import", 1], ["report", 1], ["diff", 2], ["symbols", 2], ["native", 3], ["remove", 1]]);
  if (counts.get(action) !== args.slice(2).length || (values["review-identity"] && action !== "diff")) throw new Error(mobileHelp);
}

async function metadata(path: string) {
  if (extname(path).toLowerCase() !== ".json") throw new Error("Choose a JSON inventory.");
  try { return JSON.parse(await readRegular(path, INVENTORY_LIMIT)); }
  catch { throw new Error("Choose a readable JSON inventory up to 4 MiB."); }
}

async function binary(path: string) {
  if (extname(path).toLowerCase() !== ".apk") throw new Error("Choose a single .apk or .json file. App bundles and split APKs are unsupported.");
  try { return await readRegularBytes(path, APK_LIMIT); }
  catch { throw new Error("Choose a readable APK up to 256 MiB."); }
}

export async function runMobileCli(service: AndroidArtifacts, values: CliValues, args: string[], json: (payload: unknown) => void) {
  const [, action = "list", a = "", b = "", c = ""] = args;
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
          await service.importApk(await binary(a), controller.signal));
      case "report": return show(await service.get(a));
      case "symbols": return show(await service.importSymbols(a, await metadata(b)));
      case "native": return show(await service.native(a, await binary(b), c, controller.signal));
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
