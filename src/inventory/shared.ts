import { createHash } from "node:crypto";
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

export function withContent(entry: InventoryEntry, result: ContentReadResult): InventoryEntry {
  return result.status === "read" ? { ...entry, contentHash: digest(result.data) } : entry;
}
