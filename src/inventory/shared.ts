import { createHash } from "node:crypto";
import { TextDecoder } from "node:util";
import type { ContentReadResult, InventoryEntry, SkippedEntry, Surface, SurfaceInventory } from "../types.js";

export function validPath(path: string): boolean {
  return path.length > 0 && Buffer.byteLength(path) <= 4096 &&
    !path.startsWith("/") && !/^[A-Za-z]:/.test(path) &&
    !path.includes("\\") && !path.includes("\u0000") && !path.includes("\ufffd") &&
    path.split("/").every(part => part !== "" && part !== "." && part !== "..");
}

export function unavailable(reason: string): { status: "unavailable"; reason: string } {
  return { status: "unavailable", reason };
}

export function policySkip(reason: string): { status: "policy-skip"; reason: string } {
  return { status: "policy-skip", reason };
}

export function snapshot(
  surface: Surface,
  entries: readonly InventoryEntry[],
  contents: ReadonlyMap<string, ContentReadResult>,
  skippedByPolicy: readonly SkippedEntry[],
  skippedUnintentionally: readonly SkippedEntry[],
  unavailableReason?: string,
): SurfaceInventory {
  return {
    surface, entries, skippedByPolicy, skippedUnintentionally,
    ...(unavailableReason === undefined ? {} : { unavailableReason }),
    reader: {
      async read(path) {
        const result = contents.get(path);
        return result?.status === "read"
          ? { status: "read", data: Uint8Array.from(result.data) }
          : result ?? unavailable("No snapshot content for this path");
      },
    },
  };
}

export function emptyInventory(surface: Surface, reason?: string): SurfaceInventory {
  return snapshot(surface, [], new Map(), [], [], reason);
}

export function digest(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function withContent(entry: InventoryEntry, result: ContentReadResult): InventoryEntry {
  if (result.status !== "read") return entry;
  const contentHash = digest(result.data);
  if (result.data.includes(0)) return { ...entry, contentHash };
  try {
    const text = decoder.decode(result.data);
    const normalized = text.replace(/\r\n/g, "\n");
    const normalizedTextHash = text === normalized ? contentHash : digest(Buffer.from(normalized, "utf8"));
    return { ...entry, contentHash, normalizedTextHash };
  } catch {
    return { ...entry, contentHash };
  }
}
