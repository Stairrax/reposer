import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm, realpath } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { setImmediate as settle } from "node:timers/promises";
import { runScan } from "../dist/scanner.js";
import { resolveExitCode } from "../dist/scan/exit-code.js";

if (typeof global.gc !== "function") throw new Error("Run with --expose-gc");
const profiles = {
  full: ["local", "staged", "committed"],
  local: ["local"],
  git: ["staged", "committed"],
};
const profile = process.argv[2] ?? "full";
const repeats = Number(process.argv[3] ?? 100);
if (!Object.hasOwn(profiles, profile) || !Number.isSafeInteger(repeats) || repeats < 1 || repeats > 500 || process.argv.length > 4) {
  throw new Error("Usage: npm run benchmark:memory -- [full|local|git] [1..500]");
}
const surfaces = profiles[profile];
const dir = await realpath(await mkdtemp(path.join(tmpdir(), "reposer-memory-")));
const count = 100;
const mib = n => Math.round(n / 1024 / 1024 * 100) / 100;

function git(...args) {
  return execFileSync("git", args, { cwd: dir, stdio: "pipe", timeout: 30_000 });
}

async function scan() {
  const report = await runScan({ target: dir, surfaces });
  assert.equal(report.outcome.complete, true);
  assert.equal(resolveExitCode(report.outcome), 0);
  assert.equal(report.summary.findings, 0);
  assert.equal(report.exposure.rows.length, count);
  assert.ok(report.exposure.rows.every(row => row.comparisons.length === surfaces.length * (surfaces.length - 1) / 2 &&
    row.comparisons.every(c => c.relation === "same")));
  assert.ok(report.exposure.rows.every(row => surfaces.every(surface => row.present[surface] === "present")));
  return report.metrics.totalMs;
}

async function sample(iteration) {
  await settle();
  global.gc();
  await settle();
  global.gc();
  await settle();
  const activeResources = {};
  for (const type of process.getActiveResourcesInfo()) activeResources[type] = (activeResources[type] ?? 0) + 1;
  const mem = process.memoryUsage();
  return { iteration, activeResources, rssMiB: mib(mem.rss), heapUsedMiB: mib(mem.heapUsed),
    externalMiB: mib(mem.external), arrayBuffersMiB: mib(mem.arrayBuffers),
    maxRssMiB: Math.round(process.resourceUsage().maxRSS / 1024 * 100) / 100 };
}

try {
  for (let i = 0; i < count; i++) await writeFile(path.join(dir, "fixture-" + i + ".txt"),
    "Synthetic memory fixture " + i + "\n" + "Sample text. ".repeat(128));
  if (profile !== "local") {
    git("init", "-q");
    git("config", "user.name", "Fixture");
    git("config", "user.email", "fixture@example.invalid");
    git("config", "commit.gpgsign", "false");
    git("config", "core.autocrlf", "false");
    git("add", ".");
    git("commit", "-qm", "memory fixture");
  }
  for (let i = 0; i < 5; i++) await scan();
  const samples = [await sample(0)];
  const timings = [];
  for (let i = 1; i <= repeats; i++) {
    timings.push(await scan());
    if (i % 10 === 0 || i === repeats) samples.push(await sample(i));
  }
  const sorted = [...timings].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const medianMs = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  const first = samples[0];
  const last = samples.at(-1);
  console.log("MEMORY_RESULT " + JSON.stringify({
    node: process.version, platform: process.platform, profile, surfaces, files: count, warmups: 5, repeats,
    completeScans: timings.length, medianMs,
    samples, heapDeltaMiB: last.heapUsedMiB - first.heapUsedMiB,
    arrayBuffersDeltaMiB: last.arrayBuffersMiB - first.arrayBuffersMiB,
    rssDeltaMiB: last.rssMiB - first.rssMiB,
  }));
} finally {
  await rm(dir, { recursive: true, force: true });
}
