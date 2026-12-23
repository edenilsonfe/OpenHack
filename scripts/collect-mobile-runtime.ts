import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join,resolve } from "node:path";
import { sha } from "../src/core/mobile/application-graph";
import { template, templateHash } from "../src/core/mobile/android-template";

// Collect only local, unmodified OpenHack runtime builds into a fresh Docker context.
const folder=process.argv[2];
if (!folder) throw new Error("Specify a directory prepared by prepare-mobile-runtime.");
const runtimes=resolve(folder,"runtimes");
const files: Record<string,Buffer|string>={};
for(const name of ["compose","java"] as const) {
  const root=resolve(folder,name);
  for (const [file,source] of Object.entries(template(name==="compose"))) {
    if (await readFile(join(root,file),"utf8")!==source) throw new Error("Runtime template differs from this checkout.");
  }
  const bytes=await readFile(join(root,"app/build/outputs/apk/release/app-release-unsigned.apk"));
  if (bytes.length>18*1024*1024 || bytes.readUInt32LE(0)!==0x04034b50) throw new Error("Check the unsigned runtime APK.");
  const xml=await readFile(join(root,"app/build/intermediates/merged_manifests/release/processReleaseManifest/AndroidManifest.xml"),"utf8");
  if (!xml.includes('package="local.openhack.recovered.'+name+'"') || /<(?:uses-permission|permission|receiver|service)\b/.test(xml) ||
      (xml.match(/android:exported="true"/g)??[]).length!==1) throw new Error("Unexpected permissions or components in the app runtime.");
  files[name+".xml"]=xml;
  files[name+".apk"]=bytes;
  files[name+".digest"]=sha(bytes);
  files[name+".sha256"]=templateHash(name==="compose");
}
await mkdir(runtimes);
for (const [name,data] of Object.entries(files)) await writeFile(join(runtimes,name),data,{flag:"wx"});
