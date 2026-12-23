// Materialize fixed trusted projects only. No package, sources or session state
// from a Mobile analysis are read while preparing the two offline runtimes.
import { join,resolve } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { template, templateHash } from "../src/core/mobile/android-template";

const output = process.argv[2];
if (!output) throw new Error("Provide an empty directory for the Android runtime projects.");
await mkdir(resolve(output), {recursive:true});
for (const target of ["compose","java"] as const) {
  const root=join(resolve(output),target);
  await mkdir(root);
  for (const [file,source] of Object.entries(template(target==="compose"))) {
    const path=join(root,file);
    await mkdir(join(path,".."),{recursive:true});
    await writeFile(path,source,{flag:"wx"});
  }
  await writeFile(join(root,"template.sha256"),templateHash(target==="compose"),{flag:"wx"});
}
