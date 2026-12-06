import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm, realpath } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { create } from "tar";
import { runScan } from "../dist/scanner.js";
import { resolveExitCode } from "../dist/scan/exit-code.js";

async function fixture(t) {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "reposer-four-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, stdio: "pipe" });
}

test("all four surfaces preserve independent presence and content evidence", async t => {
  const dir = await fixture(t);
  const release = await fixture(t);
  git(dir, "init", "-q");
  git(dir, "config", "user.name", "Fixture");
  git(dir, "config", "user.email", "fixture@example.invalid");
  git(dir, "config", "commit.gpgsign", "false");
  git(dir, "config", "core.autocrlf", "false");
  for (const [name, data] of Object.entries({
    "changed.txt": "committed",
    "same.txt": "same\n",
    "committed-only.txt": "old",
  })) await writeFile(path.join(dir, name), data);
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "fixture");
  git(dir, "rm", "committed-only.txt");
  await writeFile(path.join(dir, "changed.txt"), "staged");
  await writeFile(path.join(dir, "staged-only.txt"), "staged");
  git(dir, "add", ".");
  await rm(path.join(dir, "staged-only.txt"));
  await writeFile(path.join(dir, "changed.txt"), "local");
  await writeFile(path.join(dir, "local-only.txt"), "local");
  await mkdir(path.join(release, "package"));
  for (const [name, data] of Object.entries({
    "changed.txt": "artifact",
    "same.txt": "same\n",
    "artifact-only.txt": "release",
  })) await writeFile(path.join(release, "package", name), data);
  const archive = path.join(release, "fixture.tgz");
  await create({ cwd: release, file: archive, gzip: true }, ["package"]);
  const report = await runScan({ target: dir, artifact: archive });
  assert.equal(report.outcome.complete, true);
  assert.equal(resolveExitCode(report.outcome), 0);
  assert.equal(report.checks.length, 12);
  assert.deepEqual(report.requestedSurfaces, ["local", "staged", "committed", "artifact"]);
  const row = name => report.exposure.rows.find(r => r.path === name);
  for (const [name, surface] of [["local-only.txt", "local"], ["staged-only.txt", "staged"],
    ["committed-only.txt", "committed"], ["artifact-only.txt", "artifact"]]) {
    const expected = Object.fromEntries(report.requestedSurfaces.map(s => [s, s === surface ? "present" : "absent"]));
    assert.deepEqual(row(name).present, expected);
  }
  assert.equal(row("changed.txt").comparisons.length, 6);
  assert.ok(row("changed.txt").comparisons.every(c => c.relation === "different"));
  assert.equal(row("same.txt").comparisons.length, 6);
  assert.ok(row("same.txt").comparisons.every(c => c.relation === "same"));
  assert.match(row("artifact-only.txt").notes.join(" "), /absent from the inspected committed snapshot/);
});

test("shared content cap keeps known entries and makes the scan incomplete", async t => {
  const dir = await fixture(t);
  const release = await fixture(t);
  const data = Buffer.alloc(1024 * 1024, 97);
  for (let i = 0; i < 3; i++) await writeFile(path.join(dir, "large-" + i + ".txt"), data);
  await mkdir(path.join(release, "package"));
  await writeFile(path.join(release, "package", "release.txt"), data);
  const archive = path.join(release, "fixture.tgz");
  await create({ cwd: release, file: archive, gzip: true }, ["package"]);
  const report = await runScan({ target: dir, surfaces: ["local", "artifact"], artifact: archive,
    limits: { maxContentBytes: 2 * 1024 * 1024 } });
  assert.equal(report.outcome.surfacesInspected, true);
  assert.equal(report.outcome.rulesCompleted, false);
  assert.equal(report.outcome.hasToolErrors, false);
  assert.equal(resolveExitCode(report.outcome), 2);
  assert.equal(report.exposure.rows.length, 4);
  const local = report.checks.find(c => c.surface === "local" && c.ruleId === "secrets");
  const artifact = report.checks.find(c => c.surface === "artifact" && c.ruleId === "secrets");
  assert.equal(local.coverage.filesScanned, 1);
  assert.equal(local.coverage.filesSkippedUnintentionally, 2);
  assert.equal(artifact.coverage.filesScanned, 1);
  assert.equal(artifact.coverage.filesSkippedUnintentionally, 0);
  assert.equal(report.outcome.thresholdStatus, "unknown");
  assert.ok(report.metrics.budget.exhausted.includes("maxContentBytes"));
});
