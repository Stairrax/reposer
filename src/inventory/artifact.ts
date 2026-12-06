import { lstat, realpath } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { TarReader } from "tar/core";
import { ScanBudget } from "../scan/budget.js";
import type { ContentReadResult, InventoryEntry, SkippedEntry, SurfaceInventory } from "../types.js";
import { readRegularFile } from "./filesystem.js";
import { emptyInventory, policySkip, snapshot, unavailable, validPath, withContent } from "./shared.js";

export type ArchiveLayout = "npm" | "raw";

function archiveName(name: string, directory: boolean, layout: ArchiveLayout): string | null {
  const rawRoot = directory && /^(?:\.\/)+$|^\.$/.test(name);
  while (name.startsWith("./")) name = name.slice(2);
  if (layout === "raw" && rawRoot) return "";
  if (directory && name.endsWith("/")) name = name.slice(0, -1);
  if (layout === "npm") {
    if (directory && name === "package") return "";
    if (!name.startsWith("package/")) return null;
    name = name.slice("package/".length);
  }
  return validPath(name) ? name : null;
}

function allZero(data: Uint8Array): boolean {
  return data.every(byte => byte === 0);
}

export async function collectArtifact(
  archivePath: string,
  budget = new ScanBudget(),
  layout: ArchiveLayout = "npm",
): Promise<SurfaceInventory> {
  if (layout !== "npm" && layout !== "raw") throw new Error("Invalid archive layout");
  let raw: Uint8Array;
  try {
    const initial = await lstat(archivePath, { bigint: true });
    if (!initial.isFile() || initial.size > BigInt(budget.limits.maxArchiveBytes)) {
      return emptyInventory("artifact", "Archive must be a regular file within the archive size limit");
    }
    const file = await realpath(archivePath);
    const result = await readRegularFile(file, initial, budget.limits.maxArchiveBytes, budget);
    if (result.status !== "read") return emptyInventory("artifact", result.reason);
    const data = result.data;
    raw = data[0] === 0x1f && data[1] === 0x8b
      ? gunzipSync(data, { maxOutputLength: budget.limits.maxExpandedArchiveBytes })
      : data;
    if (raw.length > budget.limits.maxExpandedArchiveBytes || raw.length < 1024 ||
        raw.length % 512 !== 0 ||
        (raw[0] === 0x1f && raw[1] === 0x8b)) {
      return emptyInventory("artifact", "Invalid archive framing or expansion limit reached");
    }
  } catch {
    return emptyInventory("artifact", "Archive unreadable, invalid, or exceeds expansion limit");
  }

  if (allZero(raw)) return emptyInventory("artifact");
  const inventory: InventoryEntry[] = [];
  const contents = new Map<string, ContentReadResult>();
  const names = new Map<string, boolean>();
  const policy: SkippedEntry[] = [];
  const skipped: SkippedEntry[] = [];
  let stopped = false;
  try {
    const reader = new TarReader(raw, { strict: true, platform: "posix", maxMetaEntrySize: 64 * 1024 });
    for await (const entry of reader) {
      if (!budget.claimEntry()) {
        skipped.push({ path: ".", scope: "surface", reason: "Archive entry or time budget reached" });
        stopped = true;
        break;
      }
      const directory = entry.type === "Directory";
      const name = archiveName(entry.path, directory, layout);
      if (name === null || names.has(name)) {
        return emptyInventory("artifact", "Invalid or duplicate archive path");
      }
      names.set(name, directory);
      if (directory) continue;
      const size = entry.size;
      if (!Number.isSafeInteger(size) || size < 0) {
        return emptyInventory("artifact", "Invalid archive entry size");
      }
      const kind = entry.type === "File" || entry.type === "OldFile" || entry.type === "ContiguousFile" ? "file" :
        entry.type === "SymbolicLink" ? "symlink" : "other";
      const item: InventoryEntry = { surface: "artifact", path: name, kind, size };
      let result: ContentReadResult;
      if (kind !== "file") {
        result = policySkip("Non-regular archive entry not followed or read");
        policy.push({ path: name, reason: result.reason });
      } else if (!budget.claimContent(size)) {
        result = unavailable("Archive entry exceeds content budget");
      } else {
        const data = new Uint8Array(size);
        let offset = 0;
        for await (const chunk of entry.body) {
          if (chunk.length > size - offset || budget.remainingMs === 0) {
            return emptyInventory("artifact", "Invalid archive body or time budget reached");
          }
          data.set(chunk, offset);
          offset += chunk.length;
        }
        if (offset !== size) return emptyInventory("artifact", "Incomplete archive entry body");
        result = { status: "read", data };
      }
      inventory.push(withContent(item, result));
      contents.set(name, result);
    }

    for (const name of names.keys()) {
      const parts = name.split("/");
      for (let i = 1; i < parts.length; i++) {
        if (names.get(parts.slice(0, i).join("/")) === false) {
          return emptyInventory("artifact", "Archive file and directory paths conflict");
        }
      }
    }

    if (!stopped) {
      const tail = raw.subarray(reader.parser.position);
      if (tail.length < 1024 || !allZero(tail)) {
        return emptyInventory("artifact", "Missing archive end marker or ambiguous trailing data");
      }
    }
  } catch {
    return emptyInventory("artifact", "Archive parser rejected the input");
  }
  return snapshot("artifact", inventory, contents, policy, skipped);
}
