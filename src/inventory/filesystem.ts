import { constants, type BigIntStats } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import path from "node:path";
import type { ContentReadResult, InventoryEntry, SkippedEntry, SurfaceInventory } from "../types.js";
import { ScanBudget } from "../scan/budget.js";
import { emptyInventory, policySkip, snapshot, unavailable, validPath, withContent } from "./shared.js";

function sameFile(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size &&
    a.mode === b.mode && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

async function canonicalAt(file: string): Promise<boolean> {
  try {
    return path.relative(file, await realpath(file)) === "";
  } catch {
    return false;
  }
}

export async function readRegularFile(
  file: string,
  initial: BigIntStats,
  limit: number,
  budget: ScanBudget,
): Promise<ContentReadResult> {
  if (!initial.isFile() || initial.size > BigInt(limit) || initial.size < 0n) {
    return unavailable("Not a regular file within the size limit");
  }
  if (budget.remainingMs === 0) return unavailable("Scan deadline reached");
  let handle;
  try {
    if (!await canonicalAt(file)) return unavailable("File path changed or is not canonical");
    const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
    handle = await open(file, flags);
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || !sameFile(initial, before) || !await canonicalAt(file)) {
      return unavailable("File changed before reading");
    }
    const data = Buffer.alloc(Number(before.size));
    let offset = 0;
    while (offset < data.length) {
      if (budget.remainingMs === 0) return unavailable("Scan deadline reached");
      const { bytesRead } = await handle.read(data, offset, data.length - offset, offset);
      if (bytesRead === 0) return unavailable("File changed while reading");
      offset += bytesRead;
    }
    const extra = Buffer.alloc(1);
    const tail = await handle.read(extra, 0, 1, data.length);
    const after = await handle.stat({ bigint: true });
    const final = await lstat(file, { bigint: true });
    if (tail.bytesRead !== 0 || !sameFile(before, after) ||
        !sameFile(after, final) || !await canonicalAt(file)) {
      return unavailable("File changed while reading");
    }
    return { status: "read", data };
  } catch {
    return unavailable("File could not be read");
  } finally {
    await handle?.close();
  }
}

export async function collectFilesystem(target: string, budget = new ScanBudget()): Promise<SurfaceInventory> {
  let root: string;
  try {
    const original = await lstat(target);
    if (!original.isDirectory() || original.isSymbolicLink()) {
      return emptyInventory("local", "Target must be a regular directory");
    }
    root = await realpath(target);
  } catch {
    return emptyInventory("local", "Target directory is unavailable");
  }

  const entries: InventoryEntry[] = [];
  const contents = new Map<string, ContentReadResult>();
  const policy: SkippedEntry[] = [];
  const skipped: SkippedEntry[] = [];
  let stopped = false;

  async function walk(directory: string, prefix: string, depth: number): Promise<void> {
    if (depth > 64 || !await canonicalAt(directory)) {
      skipped.push({ path: prefix || ".", scope: "subtree", reason: "Directory depth or identity could not be verified" });
      return;
    }
    try {
      const initial = await lstat(directory, { bigint: true });
      if (!initial.isDirectory()) throw new Error("Directory changed");
      const dir = await opendir(directory);
      for await (const item of dir) {
        if (!budget.claimEntry()) {
          skipped.push({ path: ".", scope: "surface", reason: "Inventory entry or time budget reached" });
          stopped = true;
          break;
        }
        const relative = prefix ? prefix + "/" + item.name : item.name;
        if (!validPath(relative)) {
          skipped.push({ path: prefix || ".", scope: "subtree", reason: "Unsupported file name" });
          continue;
        }
        const file = path.join(directory, item.name);
        let stat;
        try {
          stat = await lstat(file, { bigint: true });
        } catch {
          skipped.push({ path: relative, scope: "subtree", reason: "Entry metadata unavailable" });
          continue;
        }

        if (item.name === ".git" || (item.name === "node_modules" && stat.isDirectory())) {
          policy.push({ path: relative, scope: stat.isDirectory() ? "subtree" : "entry", reason: "Git metadata or installed dependencies excluded by policy" });
          continue;
        }
        if (stat.isDirectory()) {
          await walk(file, relative, depth + 1);
          if (stopped) break;
          continue;
        }
        const kind = stat.isSymbolicLink() ? "symlink" : stat.isFile() ? "file" : "other";
        const entry: InventoryEntry = { surface: "local", path: relative, kind,
          ...(stat.size <= BigInt(Number.MAX_SAFE_INTEGER) ? { size: Number(stat.size) } : {}) };
        let result: ContentReadResult;
        if (kind !== "file") {
          result = policySkip("Non-regular entry is not followed or read");
          policy.push({ path: relative, reason: result.reason });
        } else if (entry.size === undefined || !budget.claimContent(entry.size)) {
          result = unavailable("File size or content budget exceeded");
        } else {
          result = await readRegularFile(file, stat, budget.limits.maxFileBytes, budget);
        }
        entries.push(withContent(entry, result));
        contents.set(relative, result);
      }
      const final = await lstat(directory, { bigint: true });
      if (!sameFile(initial, final) || !await canonicalAt(directory)) {
        skipped.push({ path: prefix || ".", scope: "subtree", reason: "Directory changed during inventory" });
      }
    } catch {
      skipped.push({ path: prefix || ".", scope: "subtree", reason: "Directory could not be fully enumerated" });
    }
  }

  await walk(root, "", 0);
  return snapshot("local", entries, contents, policy, skipped);
}
