import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runScan } from "../dist/scanner.js";
import { renderJson } from "../dist/reports/json.js";
import { renderTerminal } from "../dist/reports/terminal.js";
import { ReportLimitError } from "../dist/reports/bounded.js";
import { ScanBudget } from "../dist/scan/budget.js";
import { RuleRun } from "../dist/rules/shared.js";
import { buildScanOutcome } from "../dist/analysis/coverage.js";
import { buildScanPlan } from "../dist/scan/plan.js";
import { buildExposureMatrix } from "../dist/analysis/exposure.js";
import { resolveExitCode } from "../dist/scan/exit-code.js";

test("bounded JSON is lossless and measures UTF-8 bytes", async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "reposer-report-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, "fixture-кириллица.txt"), "synthetic");
  const report = await runScan({ target: dir, surfaces: ["local"] });
  const json = renderJson(report);
  assert.deepEqual(JSON.parse(json), JSON.parse(JSON.stringify(report)));
  const size = Buffer.byteLength(json);
  assert.equal(renderJson(report, size), json);
  assert.throws(() => renderJson(report, size - 1), ReportLimitError);
  const terminal = renderTerminal(report);
  assert.equal(renderTerminal(report, Buffer.byteLength(terminal)), terminal);
  assert.throws(() => renderTerminal(report, Buffer.byteLength(terminal) - 1), ReportLimitError);
});

test("rule skip detail cap preserves coverage counts and incomplete exit", () => {
  const entries = Array.from({ length: 1500 }, (_, i) => ({ surface: "local", kind: "file", path: "f" + i }));
  const inventory = { surface: "local", entries, skippedByPolicy: [], skippedUnintentionally: [] };
  const run = new RuleRun("fixture", inventory, new ScanBudget(), entries.length);
  for (const item of entries) run.skip(item.path, "unintentional", "Synthetic read failure");
  const check = run.finish();
  assert.equal(check.skipped.length, 1000);
  assert.equal(check.skippedDetailsOmitted, 500);
  assert.equal(check.coverage.filesSkippedUnintentionally, 1500);
  const outcome = buildScanOutcome({ plan: buildScanPlan(["local"], ["fixture"]),
    inventories: [inventory], checks: [check], failOn: "high" });
  assert.equal(outcome.thresholdStatus, "unknown");
  assert.equal(resolveExitCode(outcome), 2);
});

test("indexed exclusion checks preserve exact and subtree boundaries", () => {
  const skippedByPolicy = Array.from({ length: 5000 }, (_, i) =>
    ({ path: "skip" + i, scope: "subtree", reason: "fixture" }));
  skippedByPolicy.push({ path: "exact", scope: "entry", reason: "fixture" });
  const local = { surface: "local", entries: [], skippedByPolicy, skippedUnintentionally: [] };
  const names = ["skip4999/file", "skip4999", "skip49990/file", "exact", "exact/file", "other"];
  const artifact = { surface: "artifact", entries: names.map(path => ({ path, surface: "artifact", kind: "file" })),
    skippedByPolicy: [], skippedUnintentionally: [] };
  const actual = Object.fromEntries(buildExposureMatrix([local, artifact], ["local", "artifact"]).rows
    .map(row => [row.path, row.present.local]));
  assert.deepEqual(actual, {
    exact: "unknown", "exact/file": "absent", other: "absent",
    skip4999: "unknown", "skip4999/file": "unknown", "skip49990/file": "absent",
  });
});

test("expired budget denies all work claims", async () => {
  const budget = new ScanBudget({ maxDurationMs: 1 });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(budget.claimEntry(), false);
  assert.equal(budget.claimContent(1), false);
  assert.equal(budget.claimFinding(), false);
  assert.ok(budget.exhausted.includes("maxDurationMs"));
});

test("terminal output discloses omitted skip details", async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "reposer-terminal-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const report = await runScan({ target: dir, surfaces: ["local"] });
  const skips = Array.from({ length: 30 }, (_, i) => ({ path: "f" + i, reason: "fixture", kind: "policy" }));
  const check = { ...report.checks[0], skipped: skips, skippedDetailsOmitted: 5 };
  const out = renderTerminal({ ...report, checks: [check] });
  assert.match(out, /More skipped entries omitted; use --format json/);
  assert.match(out, /5 additional skip details omitted in all formats/);
  assert.ok(!out.includes("f29"));
});
