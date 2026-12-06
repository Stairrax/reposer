import { execFile } from "node:child_process";
import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { TextDecoder } from "node:util";
import { ScanBudget } from "../scan/budget.js";
import type { ContentReadResult, InventoryEntry, SkippedEntry, SurfaceInventory } from "../types.js";
import { emptyInventory, policySkip, snapshot, unavailable, validPath, withContent } from "./shared.js";

const oidPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

type GitResult =
  | { ok: true; output: Buffer }
  | { ok: false; code: number | string | null | undefined };

function git(cwd: string, args: string[], budget: ScanBudget, maxBuffer = budget.limits.maxGitOutputBytes, input?: string): Promise<GitResult> {
  const timeout = Math.min(budget.remainingMs, budget.limits.maxGitDurationMs);
  if (timeout === 0) return Promise.resolve({ ok: false, code: "deadline" });
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("GIT_")));
  Object.assign(env, {
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_NO_LAZY_FETCH: "1",
    GIT_ALLOW_PROTOCOL: "",
    GIT_NO_REPLACE_OBJECTS: "1",
    LC_ALL: "C",
  });
  budget.recordGitCommand();
  return new Promise(resolve => {
    const child = execFile("git", ["--no-pager", "--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "protocol.allow=never", ...args],
      { cwd, env, encoding: "buffer", timeout, maxBuffer, windowsHide: true },
      (err, stdout) => {
        resolve(err ? { ok: false, code: err.code } : { ok: true, output: stdout });
      });
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}

async function repoRoot(target: string, budget: ScanBudget): Promise<string | null> {
  try {
    const stat = await lstat(target);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return null;
    const root = await realpath(target);
    const result = await git(root, ["rev-parse", "--show-toplevel"], budget);
    if (!result.ok) return null;
    const actual = await realpath(decoder.decode(result.output).replace(/\r?\n$/, ""));
    return path.relative(root, actual) === "" ? root : null;
  } catch {
    return null;
  }
}

interface GitRecord {
  path: string;
  mode: string;
  oid: string;
  size?: number;
  stage?: string;
}

function parseRecord(record: Buffer, surface: "staged" | "committed"): GitRecord | "unrepresentable" | null {
  const tab = record.indexOf(9);
  if (tab < 0) return null;
  const header = record.subarray(0, tab).toString("latin1");
  let name: string | undefined;
  try { name = decoder.decode(record.subarray(tab + 1)); } catch {}
  const representable = name !== undefined && validPath(name);
  if (surface === "staged") {
    const m = /^(\d{6}) ([a-f0-9]+) ([0-3])$/.exec(header);
    if (!m || !oidPattern.test(m[2]!)) return null;
    if (!representable) return "unrepresentable";
    return { path: name!, mode: m[1]!, oid: m[2]!, stage: m[3]! };
  }
  const m = /^(\d{6}) (blob|commit) ([a-f0-9]+)\s+(\d+|-)\s*$/.exec(header);
  if (!m || !oidPattern.test(m[3]!)) return null;
  const size = m[4] === "-" ? undefined : Number(m[4]);
  if (size !== undefined && !Number.isSafeInteger(size)) return null;
  if (!representable) return "unrepresentable";
  return { path: name!, mode: m[1]!, oid: m[3]!, ...(size === undefined ? {} : { size }) };
}

interface SizedRecord {
  record: GitRecord;
  size: number;
}

const headerAllowance = 128;

function objectInput(records: readonly GitRecord[]): string {
  return records.map(record => record.oid + "\n").join("");
}

function parseSizes(output: Buffer, records: readonly GitRecord[]): (SizedRecord | null)[] | null {
  const lines = output.toString("latin1").split("\n");
  if (lines.pop() !== "" || lines.length !== records.length) return null;
  return records.map((record, i) => {
    const line = lines[i]!;
    if (line === record.oid + " missing") return null;
    const match = /^(\S+) blob (\d+)$/.exec(line);
    if (!match || match[1] !== record.oid) return null;
    const size = Number(match[2]);
    if (!Number.isSafeInteger(size) || size < 0 ||
        (record.size !== undefined && size !== record.size)) return null;
    return { record, size };
  });
}

export function parseBlobs(output: Buffer, records: readonly SizedRecord[]): (Buffer | null)[] | null {
  const result: (Buffer | null)[] = [];
  let cursor = 0;
  for (const { record, size } of records) {
    const newline = output.indexOf(10, cursor);
    if (newline < 0 || newline - cursor >= headerAllowance) return null;
    const header = output.toString("latin1", cursor, newline);
    if (header === record.oid + " missing") {
      result.push(null);
      cursor = newline + 1;
      continue;
    }
    if (header !== record.oid + " blob " + size) return null;
    const start = newline + 1;
    const end = start + size;
    if (end >= output.length || output[end] !== 10) return null;
    result.push(output.subarray(start, end));
    cursor = end + 1;
  }
  return cursor === output.length ? result : null;
}

async function readBlobs(root: string, records: readonly GitRecord[], budget: ScanBudget): Promise<Map<string, ContentReadResult>> {
  const contents = new Map<string, ContentReadResult>();
  const outputLimit = budget.limits.maxGitOutputBytes;
  const batchSize = Math.min(128, Math.floor(outputLimit / headerAllowance));
  if (batchSize < 1) return contents;

  for (let offset = 0; offset < records.length; offset += batchSize) {
    if (budget.remainingMs === 0) break;
    const group = records.slice(offset, offset + batchSize);
    const metadata = await git(root, ["cat-file", "--batch-check"], budget, outputLimit, objectInput(group));
    const sized = metadata.ok ? parseSizes(metadata.output, group) : null;
    if (!sized) continue;

    let pending: SizedRecord[] = [];
    let pendingBytes = 0;
    async function flush(): Promise<void> {
      if (!pending.length) return;
      const batch = pending;
      const limit = pendingBytes;
      pending = [];
      pendingBytes = 0;
      const response = await git(root, ["cat-file", "--batch"], budget, limit,
        objectInput(batch.map(item => item.record)));
      const blobs = response.ok ? parseBlobs(response.output, batch) : null;
      if (!blobs) return;
      for (let i = 0; i < batch.length; i++) {
        const blob = blobs[i];
        contents.set(batch[i]!.record.path, blob === null || blob === undefined
          ? unavailable("Git object became unavailable") : { status: "read", data: Buffer.from(blob) });
      }
    }

    for (const item of sized) {
      if (!item) continue;
      const cost = item.size + headerAllowance;
      if (cost > outputLimit || !budget.claimContent(item.size)) {
        contents.set(item.record.path, unavailable("Git object exceeds content or output budget"));
        continue;
      }
      if (pendingBytes + cost > outputLimit) await flush();
      pending.push(item);
      pendingBytes += cost;
    }
    await flush();
  }
  return contents;
}

async function committedListing(root: string, budget: ScanBudget): Promise<GitResult> {
  const head = await git(root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], budget);
  if (head.ok) {
    const oid = head.output.toString("latin1").trim();
    if (!oidPattern.test(oid)) return { ok: false, code: "invalid-head" };
    return git(root, ["ls-tree", "-r", "-l", "-z", oid], budget);
  }
  if (head.code !== 1) return head;
  const sym = await git(root, ["symbolic-ref", "--quiet", "HEAD"], budget);
  if (!sym.ok) return head;
  const ref = sym.output.toString("utf8").replace(/\r?\n$/, "");
  if (!ref.startsWith("refs/heads/") || ref.includes("\n") || ref.includes("\r")) return head;
  const exists = await git(root, ["show-ref", "--verify", "--quiet", ref], budget);
  if (!exists.ok && exists.code === 1) return { ok: true, output: Buffer.alloc(0) };
  return head;
}

async function collectGit(target: string, surface: "staged" | "committed", budget: ScanBudget): Promise<SurfaceInventory> {
  const root = await repoRoot(target, budget);
  if (!root) return emptyInventory(surface, "Git unavailable or target is not the repository root");
  const list = surface === "staged"
    ? await git(root, ["ls-files", "--stage", "-z"], budget)
    : await committedListing(root, budget);
  if (!list.ok) return emptyInventory(surface, "Git inventory unavailable or exceeds command limits");

  const records = new Map<string, GitRecord>();
  const conflicts = new Set<string>();
  const skipped: SkippedEntry[] = [];
  const policy: SkippedEntry[] = [];
  let start = 0;
  while (start < list.output.length) {
    if (!budget.claimEntry()) {
      skipped.push({ path: ".", scope: "surface", reason: "Inventory entry or time budget reached" });
      break;
    }
    const end = list.output.indexOf(0, start);
    if (end < 0) {
      skipped.push({ path: ".", scope: "surface", reason: "Incomplete Git record" });
      break;
    }
    const record = parseRecord(list.output.subarray(start, end), surface);
    start = end + 1;
    if (record === "unrepresentable") {
      skipped.push({ path: ".", scope: "unrepresentable", reason: "Git entry name cannot be represented in the supported path namespace" });
      continue;
    }
    if (!record) {
      skipped.push({ path: ".", scope: "surface", reason: "Unsupported Git record" });
      continue;
    }
    if (record.stage !== undefined && record.stage !== "0") {
      conflicts.add(record.path);
      continue;
    }
    if (records.has(record.path)) {
      conflicts.add(record.path);
      continue;
    }
    records.set(record.path, record);
  }
  for (const name of conflicts) {
    records.delete(name);
    skipped.push({ path: name, reason: "Unresolved or ambiguous Git entry" });
  }

  const entries: InventoryEntry[] = [];
  const regular = [...records.values()].filter(record => record.mode === "100644" || record.mode === "100755");
  const contents = await readBlobs(root, regular, budget);
  for (const record of records.values()) {
    const kind = record.mode === "120000" ? "symlink" :
      record.mode === "100644" || record.mode === "100755" ? "file" : "other";
    const entry: InventoryEntry = { surface, path: record.path, kind,
      ...(record.size === undefined ? {} : { size: record.size }) };
    let result: ContentReadResult;
    if (kind !== "file") {
      result = policySkip("Git link or non-regular entry not followed");
      policy.push({ path: record.path, reason: result.reason });
    } else {
      result = contents.get(record.path) ?? unavailable("Git blob unavailable, inconsistent or command budget reached");
    }
    entries.push(withContent(entry, result));
    contents.set(record.path, result);
  }

  return snapshot(surface, entries, contents, policy, skipped);
}

export function collectGitIndex(target: string, budget = new ScanBudget()): Promise<SurfaceInventory> {
  return collectGit(target, "staged", budget);
}

export function collectGitTree(target: string, budget = new ScanBudget()): Promise<SurfaceInventory> {
  return collectGit(target, "committed", budget);
}
