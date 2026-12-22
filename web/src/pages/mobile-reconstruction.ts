import type { AndroidBuild } from "../../../src/shared/android-artifacts";
import { ApiError } from "../api";
import { evidenceKey, fingerprintInput, reconstructionIndex, type RecoveredFunction } from "../../../src/shared/ghidra-reconstruction";

export async function exportReconstruction(build: AndroidBuild, rows: RecoveredFunction[], format: "project" | "apk", signal: AbortSignal) {
  const id = build.id;
  const indices = new Map(reconstructionIndex(build).functions.map((fn, i) => [evidenceKey(fn), i]));
  const input = new TextEncoder().encode(fingerprintInput(id, rows));
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", input));
  const fingerprint = Array.from(hash, b => b.toString(16).padStart(2, "0")).join("");
  const endpoint = "/api/mobile/" + id + "/reconstruct/" + format;
  const response = await fetch(endpoint, {
    method: "POST", cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(140_000)]),
    headers: { "Content-Type": "application/json", "X-OpenHack-Client": "dashboard" },
    body: JSON.stringify({ indices: rows.map(f => indices.get(evidenceKey(f))), fingerprint }),
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => undefined);
    throw new ApiError(typeof payload?.error === "string" ? payload.error : "Could not create the file.", response.status);
  }
  const blob = await response.blob();
  const expected = format === "apk" ? "application/vnd.android.package-archive" : "application/zip";
  if (blob.type !== expected || !blob.size) throw new Error("OpenHack did not return a valid download.");
  signal.throwIfAborted();
  const link = document.createElement("a");
  link.download = "openhack-functions-" + id.slice(0, 12) + (format === "apk" ? ".apk" : ".zip");
  link.href = URL.createObjectURL(blob);
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
}
