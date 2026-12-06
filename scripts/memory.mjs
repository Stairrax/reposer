import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm, realpath } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { runScan } from "../dist/scanner.js";
import { resolveExitCode } from "../dist/scan/exit-code.js";

if (typeof global.gc !== "function") throw new Error("Run with --expose-gc");
const dir = await realpath(await mkdtemp(path.join(tmpdir(), "reposer-memory-")));
const count = 100;
const repeats = 100;
const mib = n => Math.round(n / 1024 / 1024 * 100) / 100;

function git(...args) {
  return execFileSync("git", args, { cwd: dir, stdio: "pipe", timeout: 30_000 });
}

async function scan() {
  const report = await runScan({ target: dir });
  assert.equal(report.outcome.complete, true);
  assert.equal(resolveExitCode(report.outcome), 0);
  assert.equal(report.summary.findings, 0);
  assert.equal(report.exposure.rows.length, count);
  assert.ok(report.exposure.rows.every(row => row.comparisons.length === 3 &&
    row.comparisons.every(c => c.relation === "same")));
  return report.metrics.totalMs;
}

function sample(iteration) {
  global.gc();
  const mem = process.memoryUsage();
  return { iteration, rssMiB: mib(mem.rss), heapUsedMiB: mib(mem.heapUsed),
    externalMiB: mib(mem.external), arrayBuffersMiB: mib(mem.arrayBuffers),
    maxRssMiB: Math.round(process.resourceUsage().maxRSS / 1024 * 100) / 100 };
}

try {
  for (let i = 0; i < count; i++) await writeFile(path.join(dir, "fixture-" + i + ".txt"),
    "Synthetic memory fixture " + i + "\n" + "Sample text. ".repeat(128));
  git("init", "-q");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("config", "commit.gpgsign", "false");
  git("config", "core.autocrlf", "false");
  git("add", ".");
  git("commit", "-qm", "memory fixture");
  for (let i = 0; i < 5; i++) await scan();
  const samples = [sample(0)];
  const timings = [];
  for (let i = 1; i <= repeats; i++) {
    timings.push(await scan());
    if (i % 10 === 0) samples.push(sample(i));
  }
  const sorted = [...timings].sort((a, b) => a - b);
  const first = samples[0];
  const last = samples.at(-1);
  console.log("MEMORY_RESULT " + JSON.stringify({
    node: process.version, platform: process.platform, files: count, warmups: 5, repeats,
    completeScans: timings.length, medianMs: (sorted[49] + sorted[50]) / 2,
    samples, heapDeltaMiB: last.heapUsedMiB - first.heapUsedMiB,
    arrayBuffersDeltaMiB: last.arrayBuffersMiB - first.arrayBuffersMiB,
    rssDeltaMiB: last.rssMiB - first.rssMiB,
  }));
} finally {
  await rm(dir, { recursive: true, force: true });
}
