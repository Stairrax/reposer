import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { collectFilesystem } from "../dist/inventory/filesystem.js";
import { ScanBudget } from "../dist/scan/budget.js";

async function fixture(t) {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "reposer-parallel-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, "nested"));
  for (let i = 0; i < 16; i++) {
    await writeFile(path.join(dir, "nested", "file-" + i), "data");
  }
  await writeFile(path.join(dir, "root.txt"), "root");
  return dir;
}

test("bounded concurrent reads preserve inventory and byte evidence", async t => {
  const dir = await fixture(t);
  const a = await collectFilesystem(dir);
  const b = await collectFilesystem(dir, new ScanBudget(), 8);
  assert.equal(a.entries.length, 17);
  assert.deepEqual(b.entries, a.entries);
  assert.deepEqual(b.skippedUnintentionally, a.skippedUnintentionally);
  for (const entry of a.entries) assert.deepEqual(await a.reader.read(entry.path), await b.reader.read(entry.path));
});

test("parallel reads reserve content budget before allocating buffers", async t => {
  const dir = await fixture(t);
  const budget = new ScanBudget({ maxContentBytes: 16 });
  const inv = await collectFilesystem(dir, budget, 8);
  assert.equal(inv.entries.length, 17);
  assert.equal(budget.usage.contentBytes, 16);
  const reads = await Promise.all(inv.entries.map(e => inv.reader.read(e.path)));
  assert.equal(reads.filter(r => r.status === "read").length, 4);
  assert.equal(reads.filter(r => r.status === "unavailable").length, 13);
});

test("parallel inventory retains and drains admitted entries at entry cap", async t => {
  const dir = await fixture(t);
  const budget = new ScanBudget({ maxEntries: 7 });
  const inv = await collectFilesystem(dir, budget, 8);
  assert.equal(budget.usage.entries, 7);
  assert.equal(inv.entries.length, 6);
  assert.ok(inv.skippedUnintentionally.length > 0);
  for (const entry of inv.entries) assert.equal((await inv.reader.read(entry.path)).status, "read");
});

test("invalid local concurrency is rejected", async () => {
  for (const n of [0, 9, 1.5, NaN]) await assert.rejects(collectFilesystem(".", new ScanBudget(), n), RangeError);
});
