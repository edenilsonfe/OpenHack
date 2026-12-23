import type { DragEvent } from "react";
import { request } from "../api";
import { packageFormat, packageSize, UPLOAD_CHUNK, INVENTORY_LIMIT, type AndroidBuild } from "../../../src/shared/android-artifacts";

export type MobileProgress =
  | { stage: "upload"; received: number; total: number }
  | { stage: "inventory" }
  | { stage: "metadata" }
  | { stage: "native"; path: string; done: number; total: number };

export function packageDropHandlers(busy: boolean, highlight: (active: boolean) => void, receive: (files: File[]) => void) {
  return {
    onDragOver(event: DragEvent<HTMLDivElement>) {
      event.preventDefault();
      const allowed = !busy && event.dataTransfer.types.includes("Files");
      event.dataTransfer.dropEffect = allowed ? "copy" : "none";
      highlight(allowed);
    },
    onDragLeave(event: DragEvent<HTMLDivElement>) {
      if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) highlight(false);
    },
    onDrop(event: DragEvent<HTMLDivElement>) {
      event.preventDefault();
      highlight(false);
      if (!busy && event.dataTransfer.files.length) receive(Array.from(event.dataTransfer.files));
    },
  };
}

export function releasePackage(id: string) {
  return request("/mobile/uploads/" + id, { method: "DELETE", body: "{}", keepalive: true }).catch(() => {});
}

export async function uploadPackage(files: File[], signal: AbortSignal, progress: (state: MobileProgress) => void) {
  packageFormat(files.map(file => file.name));
  return transfer(files, signal, progress);
}

export async function uploadMetadata(file: File, buildId: string, signal: AbortSignal, progress: (state: MobileProgress) => void) {
  if (file.size < 4 || file.size > INVENTORY_LIMIT || !/\.json$/i.test(file.name)) {
    throw new Error("Choose an inventory or Ghidra JSON file up to 4 MiB.");
  }
  return transfer([file], signal, progress, { buildId: buildId || undefined });
}

async function chunks(files: File[], signal: AbortSignal, progress: (state: MobileProgress) => void) {
  const sizes = files.map(file => file.size);
  packageSize(sizes);
  const total = sizes.reduce((n, size) => n + size, 0);
  let received = 0;
  progress({ stage: "upload", received, total });
  const { id } = await request<{ id: string }>("/mobile/uploads", {
    method: "POST", body: JSON.stringify({ sizes }), signal,
  });
  const base = "/mobile/uploads/" + id;
  try {
    for (const file of files) {
      for (let offset = 0; offset < file.size; offset += UPLOAD_CHUNK) {
        const chunk = file.slice(offset, offset + UPLOAD_CHUNK);
        const result = await request<{ received: number }>(base + "/chunks/" + received, {
          method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: chunk, signal,
        });
        if (result.received !== received + chunk.size) throw new Error("Upload interrupted. Choose the files again.");
        received = result.received;
        progress({ stage: "upload", received, total });
      }
    }
    signal.throwIfAborted();
    return {id, base};
  } catch (error) {
    await releasePackage(id);
    throw error;
  }
}

export async function uploadSymbols(file:File, signal:AbortSignal, progress:(state:MobileProgress)=>void) {
  if (file.size<4 || file.size>16*1024*1024 || new DataView(await file.slice(0,4).arrayBuffer()).getUint32(0)!==0x7f454c46) {
    throw new Error("Choose ELF debug symbols up to 16 MiB.");
  }
  return (await chunks([file], signal, progress)).id;
}

async function transfer(files: File[], signal: AbortSignal, progress: (state: MobileProgress) => void, metadata?: { buildId?: string }) {
  const {id,base}=await chunks(files,signal,progress);
  try {
    const stage = metadata ? "metadata" : "inventory";
    progress({ stage });
    const { build } = await request<{ build: AndroidBuild }>(base + "/" + stage, {
      method: "POST", body: JSON.stringify(metadata ?? {}), signal, timeoutMs: 330_000,
    });
    signal.throwIfAborted();
    return { id, build };
  } catch (error) {
    await releasePackage(id);
    throw error;
  }
}

export async function analyzeLibrary(id: string, path: string, signal: AbortSignal, discover = false) {
  const { build } = await request<{ build: AndroidBuild }>("/mobile/uploads/" + id + "/native", {
    method: "POST", body: JSON.stringify({ path, discover }), signal, timeoutMs: discover ? 270_000 : 210_000,
  });
  return build;
}
