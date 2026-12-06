import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, writeFile, rm, realpath } from "node:fs/promises";
import { tmpdir, platform, arch, release } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { runScan } from "../dist/scanner.js";
import { renderJson } from "../dist/reports/json.js";
import { renderTerminal } from "../dist/reports/terminal.js";
import { resolveExitCode } from "../dist/scan/exit-code.js";

const args = process.argv.slice(2);
if (args.length > 1 || args.some(arg => arg !== "--full")) throw new Error("Usage: npm run benchmark -- [--full]");
const full = args.includes("--full");

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, stdio: "pipe", timeout: 120_000 });
}

async function makeFiles(dir, count) {
  for (let offset = 0; offset < count; offset += 64) {
    await Promise.all(Array.from({ length: Math.min(64, count - offset) }, (_, j) => {
      const i = offset + j;
      return writeFile(path.join(dir, "fixture-" + String(i).padStart(6, "0") + ".txt"),
        "Synthetic document " + i + "\n" + "Sample text. ".repeat(6) + "\n");
    }));
  }
}

function measure(report, wallMs) {
  return {
    wallMs: Math.round(wallMs * 10) / 10,
    scanMs: Math.round(report.metrics.totalMs * 10) / 10,
    collectors: report.metrics.collectors,
    rulesMs: report.metrics.rulesMs,
    analysisMs: report.metrics.analysisMs,
    entries: Object.values(report.metrics.collectors).reduce((sum, c) => sum + c.entries, 0),
    gitCommands: Object.values(report.metrics.collectors).reduce((sum, c) => sum + c.gitCommands, 0),
    complete: report.outcome.complete,
    findings: report.summary.findings,
    exitCode: resolveExitCode(report.outcome),
    rssMiB: Math.round(process.memoryUsage().rss / 1024 / 1024 * 10) / 10,
    maxRssMiB: Math.round(process.resourceUsage().maxRSS / 1024 * 10) / 10,
  };
}

async function scenario(count, repeats, surfaces, expectedComplete) {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "reposer-bench-")));
  try {
    await makeFiles(dir, count);
    if (surfaces.includes("staged")) {
      git(dir, "init", "-q");
      git(dir, "config", "user.name", "Reposer benchmark");
      git(dir, "config", "user.email", "fixture@example.invalid");
      git(dir, "config", "commit.gpgsign", "false");
      git(dir, "config", "core.autocrlf", "false");
      git(dir, "add", ".");
      git(dir, "commit", "-qm", "synthetic benchmark");
    }
    const runs = [];
    for (let i = 0; i < repeats; i++) {
      const start = performance.now();
      const report = await runScan({ target: dir, surfaces });
      const result = measure(report, performance.now() - start);
      assert.equal(report.outcome.hasToolErrors, false);
      assert.equal(result.complete, expectedComplete);
      assert.equal(result.findings, 0);
      assert.equal(result.exitCode, expectedComplete ? 0 : 2);
      assert.equal(result.entries, expectedComplete ? count * surfaces.length : 50_000);
      if (expectedComplete) {
        assert.equal(report.exposure.rows.length, count);
        assert.ok(report.exposure.rows.every(row => row.comparisons.every(c => c.relation === "same")));
      } else {
        assert.ok(report.exposure.unchecked.local.unintentionally.length > 0);
      }
      const renderStart = performance.now();
      const json = renderJson(report);
      const terminal = renderTerminal(report);
      result.report = { jsonBytes: Buffer.byteLength(json), terminalBytes: Buffer.byteLength(terminal),
        renderMs: performance.now() - renderStart, rssMiB: Math.round(process.memoryUsage().rss / 1024 / 1024 * 10) / 10,
        maxRssMiB: Math.round(process.resourceUsage().maxRSS / 1024 * 10) / 10 };
      runs.push(result);
    }
    const sorted = runs.map(r => r.scanMs).sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    const medianMs = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
    return { files: count, surfaces, repeats, medianMs, runs };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const cases = [];
for (const count of full ? [100, 1000, 10000] : [100, 1000]) {
  const result = await scenario(count, 3, ["local", "staged", "committed"], true);
  cases.push(result);
  console.log("BENCH_CASE " + JSON.stringify(result));
}
if (full) {
  const result = await scenario(50_001, 1, ["local"], false);
  cases.push(result);
  console.log("BENCH_CASE " + JSON.stringify(result));
}

console.log("BENCH_RESULT " + JSON.stringify({
  node: process.version, git: execFileSync("git", ["--version"], { encoding: "utf8" }).trim(),
  platform: platform(), arch: arch(), osRelease: release(), full, cases,
}));
