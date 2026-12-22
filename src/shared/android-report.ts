import { buildSummary, componentKey, type AndroidBuild, type BuildComparison } from "./android-artifacts";

function list(values: string[]) {
  return values.length ? values.map(item => "- `" + item + "`").join("\n") : "None recorded.";
}
export function mobileMarkdown(build: AndroidBuild) {
  const { inventory: apk } = build;
  const lines = [
    "# " + apk.packageName + " · " + (apk.versionName ?? apk.versionCode),
    "Recorded " + build.createdAt + " · " + build.source + " · " + apk.tool.name + " " + apk.tool.version,
    apk.format.toUpperCase() + (apk.parts ? " · " + apk.parts + " parts" : "") + (apk.omittedApks ? " · " + apk.omittedApks + " alternative APKs omitted" : "") + " · SHA-256 `" + build.id + "` · " + apk.bytes + " bytes",
    "Signing certificate SHA-256 " + (apk.signerSha256 ?? "unknown"),
    "## AndroidManifest.xml",
    "Version code " + apk.versionCode + " · Min SDK " + (apk.minSdk ?? "unknown") + " · Target SDK " + (apk.targetSdk ?? "unknown"),
    "### Declared permissions", list(apk.permissions),
    "### Components", list(apk.components.map(componentKey)),
    "## Files", Object.entries(apk.files).map(([field, size]) => "- " + field + " · " + size).join("\n"),
    "## DEX · " + apk.dex.count + " · " + apk.dex.status, list(apk.dex.packages),
    "## Native libraries · " + buildSummary(build).nativeStatus,
  ];
  for (const lib of apk.libraries) {
    const evidence = build.native[lib.path];
    lines.push("### `" + lib.path + "`", lib.bytes + " bytes · SHA-256 `" + lib.sha256 + "`", "Symbols · " + (evidence?.status ?? "unavailable"));
    if (evidence?.status === "complete") {
      const row = evidence.inventory;
      lines.push(evidence.source + " · Ghidra " + row.tool.version + (row.project ? " · Project `" + row.project + "`" : ""),
        "#### Exported symbols", list(row.exports), "#### Dependencies", list(row.dependencies));
      const analysis = row.analysis;
      if (analysis) {
        const { functions, discovered, attempted, omitted, limited } = analysis;
        const fields = functions.filter(fn => fn.field).length;
        const expressions = functions.filter(fn => fn.i32).length;
        lines.push("#### Ghidra return models",
          functions.length + " functions recorded · " + expressions + " integer expressions · " + fields
          + " field reads requiring sample input · " + (functions.length - expressions - fields) + " without a model");
        if (discovered !== undefined) lines.push(discovered + " internal candidates" + (attempted === undefined ? "" : " · " + attempted + " checked"));
        if (omitted) lines.push(omitted + " export names omitted.");
        if (limited) lines.push("Analysis reached its limits. Counts cover saved evidence only.");
      }
    }
  }
  return lines.join("\n\n");
}

export function comparisonMarkdown(diff: BuildComparison) {
  const lines = ["# Android build comparison", "From `" + diff.baseline + "` to `" + diff.current + "`",
    "Identity · " + diff.identity, "Change in package size · " + diff.byteDelta + " bytes", "Change in DEX count · " + diff.dexDelta];
  for (const row of [...diff.manifest, ...diff.files]) lines.push(row.field + " · " + (row.from ?? "unknown") + " → " + (row.to ?? "unknown"));
  function section(title: string, delta: { added: string[]; removed: string[] } | null) {
    lines.push("## " + title);
    if (!delta) { lines.push("Inconclusive. A stage is incomplete."); return; }
    lines.push("Added", list(delta.added), "Removed", list(delta.removed));
  }
  section("Manifest permissions", diff.permissions);
  section("Manifest components", diff.components);
  section("DEX packages", diff.packages);
  section("Library paths", diff.libraries);
  for (const lib of diff.libraries.compared) {
    lines.push("## `" + lib.path + "`", lib.changed ? lib.from + " → " + lib.to + " · Δ " + lib.byteDelta + " bytes" : "Unchanged binary");
    if (lib.symbols) {
      section("Exports", lib.symbols.exports);
      section("Dependencies", lib.symbols.dependencies);
    } else lines.push("Symbol comparison inconclusive.");
  }
  return lines.join("\n\n");
}
