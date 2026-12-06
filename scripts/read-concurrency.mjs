import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { performance } from "node:perf_hooks";
import path from "node:path";
import { collectFilesystem } from "../dist/inventory/filesystem.js";
import { ScanBudget } from "../dist/scan/budget.js";

const dir = await realpath(await mkdtemp(path.join(tmpdir(), "reposer-read-")));
const count = 1000;
const modes = [1, 2, 4, 8];
const timings = Object.fromEntries(modes.map(n => [n, []]));
let baseline;
try {
  for (let group = 0; group < 10; group++) {
    const sub = path.join(dir, "group-" + group);
    await mkdir(sub);
    for (let i = 0; i < 100; i++) {
      await writeFile(path.join(sub, "file-" + i + ".txt"),
        "Synthetic sample " + group + ":" + i + "\n" + "Example text. ".repeat(128));
    }
  }
  for (let round = 0; round < 4; round++) {
    for (const concurrency of [...modes.slice(round), ...modes.slice(0, round)]) {
      const budget = new ScanBudget();
      const start = performance.now();
      const inventory = await collectFilesystem(dir, budget, concurrency);
      const durationMs = performance.now() - start;
      assert.equal(inventory.unavailableReason, undefined);
      assert.deepEqual(inventory.skippedUnintentionally, []);
      assert.equal(inventory.entries.length, count);
      const entries = inventory.entries.map(e => [e.path, e.kind, e.size, e.contentHash, e.normalizedTextHash])
        .sort((a, b) => a[0].localeCompare(b[0]));
      assert.ok(entries.every(e => typeof e[3] === "string"));
      if (!baseline) baseline = entries;
      else assert.deepEqual(entries, baseline);
      timings[concurrency].push({ durationMs, contentBytes: budget.usage.contentBytes,
        rssMiB: process.memoryUsage().rss / 1024 / 1024 });
    }
  }
  console.log("READ_RESULT " + JSON.stringify({
    node: process.version, platform: process.platform, files: count,
    results: modes.map(concurrency => {
      const runs = timings[concurrency];
      const sorted = runs.map(r => r.durationMs).sort((a, b) => a - b);
      return { concurrency, medianMs: (sorted[1] + sorted[2]) / 2, runs };
    }),
  }));
} finally {
  await rm(dir, { recursive: true, force: true });
}
