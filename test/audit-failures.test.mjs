import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm, realpath, lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { execFileSync, spawnSync } from "node:child_process";
import path from "node:path";
import { runScan } from "../dist/scanner.js";
import { ScanBudget } from "../dist/scan/budget.js";
import { readRegularFile } from "../dist/inventory/filesystem.js";
import { resolveExitCode } from "../dist/scan/exit-code.js";

async function fixture(t) {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "reposer-failure-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, stdio: "pipe", timeout: 30_000 });
}

function incomplete(report) {
  assert.equal(report.outcome.complete, false);
  assert.equal(report.outcome.hasToolErrors, false);
  assert.equal(report.outcome.thresholdStatus, "unknown");
  assert.equal(resolveExitCode(report.outcome), 2);
}

test("stale file metadata and deleted files do not produce snapshot bytes", async t => {
  const dir = await fixture(t);
  const file = path.join(dir, "fixture.txt");
  await writeFile(file, "first");
  const initial = await lstat(file, { bigint: true });
  await writeFile(file, "different length");
  assert.equal((await readRegularFile(file, initial, 1024, new ScanBudget())).status, "unavailable");
  const updated = await lstat(file, { bigint: true });
  await rm(file);
  assert.equal((await readRegularFile(file, updated, 1024, new ScanBudget())).status, "unavailable");
});

test("oversized Git listing does not establish an empty snapshot", async t => {
  const dir = await fixture(t);
  git(dir, "init", "-q");
  for (let i = 0; i < 16; i++) await writeFile(path.join(dir, "file-" + i + ".txt"), "synthetic");
  git(dir, "add", ".");
  const report = await runScan({ target: dir, surfaces: ["local", "staged"], limits: { maxGitOutputBytes: 512 } });
  incomplete(report);
  assert.equal(report.checks.find(c => c.surface === "staged").status, "not-checked");
  assert.equal(report.exposure.rows.length, 16);
  assert.ok(report.exposure.rows.every(row => row.present.staged === "unknown"));
});

const scannerUrl = new URL("../dist/scanner.js", import.meta.url).href;
const exitUrl = new URL("../dist/scan/exit-code.js", import.meta.url).href;

function scanWithPath(target, executablePath, timeout) {
  const program = [
    "import { runScan } from " + JSON.stringify(scannerUrl),
    "import { resolveExitCode } from " + JSON.stringify(exitUrl),
    "const report = await runScan({target: process.argv[1], surfaces: ['staged','local'], limits: {maxGitDurationMs: " + timeout + "}})",
    "console.log(JSON.stringify({report,code:resolveExitCode(report.outcome)}))",
  ].join(";\n");
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", program, target], {
    env: { ...process.env, PATH: executablePath }, encoding: "utf8", timeout: 10_000,
  });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
  return JSON.parse(child.stdout);
}

test("missing Git executable leaves other surfaces usable", { skip: process.platform === "win32" }, async t => {
  const dir = await fixture(t);
  const bin = await fixture(t);
  await writeFile(path.join(dir, "fixture.txt"), "synthetic");
  const { report, code } = scanWithPath(dir, bin, 500);
  incomplete(report);
  assert.equal(code, 2);
  assert.equal(report.metrics.collectors.staged.gitCommands, 1);
  assert.equal(report.exposure.rows[0].present.local, "present");
  assert.equal(report.exposure.rows[0].present.staged, "unknown");
});

test("Git command timeout leaves other surfaces usable", { skip: process.platform === "win32" }, async t => {
  const dir = await fixture(t);
  const bin = await fixture(t);
  await writeFile(path.join(dir, "fixture.txt"), "synthetic");
  await writeFile(path.join(bin, "git"), "#!/bin/sh\nexec /bin/sleep 5\n", { mode: 0o700 });
  const { report, code } = scanWithPath(dir, bin, 200);
  incomplete(report);
  assert.equal(code, 2);
  assert.equal(report.metrics.collectors.staged.gitCommands, 1);
  assert.ok(report.metrics.collectors.staged.durationMs < 4000);
  assert.equal(report.exposure.rows[0].present.staged, "unknown");
  assert.equal(report.exposure.rows[0].present.local, "present");
});

test("malformed manifest leaves independent local evidence available", async t => {
  const dir = await fixture(t);
  await mkdir(path.join(dir, "nested"));
  await writeFile(path.join(dir, "package.json"), "{");
  await writeFile(path.join(dir, "nested", "fixture.txt"), "synthetic");
  const report = await runScan({ target: dir, surfaces: ["local"] });
  incomplete(report);
  assert.equal(report.checks.find(c => c.ruleId === "configuration").status, "error");
  assert.equal(report.checks.find(c => c.ruleId === "secrets").status, "pass");
  assert.equal(report.exposure.rows.length, 2);
});
