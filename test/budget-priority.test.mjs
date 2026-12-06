import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm, realpath } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { runScan } from "../dist/scanner.js";
import { ScanBudget } from "../dist/scan/budget.js";
import { resolveExitCode } from "../dist/scan/exit-code.js";
import { renderTerminal, safeText } from "../dist/reports/terminal.js";

async function repository(t) {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "reposer-priority-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  git("init", "-q");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("config", "commit.gpgsign", "false");
  git("config", "core.autocrlf", "false");
  const block = ["-----BEGIN ", "PRIVATE KEY-----\n",
    Buffer.from("synthetic block only, no usable material").toString("base64"),
    "\n-----END ", "PRIVATE KEY-----\n"].join("");
  await writeFile(path.join(dir, "snapshot.txt"), block);
  git("add", ".");
  git("commit", "-qm", "fixture");
  await writeFile(path.join(dir, "snapshot.txt"), ["-----BEGIN ", "PRIVATE KEY-----\n"].join(""));
  await writeFile(path.join(dir, "local.txt"), "a".repeat(4096));
  return { dir, bytes: Buffer.byteLength(block) };
}

test("surface permutations preserve observations under each shared cap", async t => {
  const { dir, bytes } = await repository(t);
  for (const limits of [{ maxFindings: 1 }, { maxContentBytes: bytes }, { maxEntries: 1 }]) {
    const a = await runScan({ target: dir, surfaces: ["local", "committed"], limits });
    const b = await runScan({ target: dir, surfaces: ["committed", "local"], limits });
    assert.deepEqual(a.requestedSurfaces, b.requestedSurfaces);
    assert.deepEqual(a.metrics.processingOrder, ["committed", "local"]);
    assert.deepEqual(a.findingGroups, b.findingGroups);
    assert.deepEqual(a.outcome, b.outcome);
    assert.deepEqual(a.metrics.budget.usage, b.metrics.budget.usage);
    assert.equal(a.outcome.complete, false);
    assert.equal(a.outcome.thresholdStatus, "exceeded");
    assert.equal(resolveExitCode(a.outcome), 1);
    assert.ok(a.findingGroups.some(g => g.rule.ruleId === "SEC-002" && g.surfaces.includes("committed")));
    assert.ok(a.metrics.budget.exhausted.length);
  }
});

test("incomplete below-threshold evidence is explicitly unknown", async t => {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "reposer-threshold-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, "fixture.txt"), "abcdef");
  const report = await runScan({ target: dir, surfaces: ["local"], limits: { maxFileBytes: 3 } });
  assert.equal(report.outcome.thresholdExceeded, false);
  assert.equal(report.outcome.thresholdStatus, "unknown");
  assert.equal(resolveExitCode(report.outcome), 2);
  assert.match(renderTerminal(report), /Threshold exceeded: unknown/);
});

test("unknown budget keys are rejected and denied claims are recorded", () => {
  assert.throws(() => new ScanBudget({ bogus: 1 }), RangeError);
  const budget = new ScanBudget({ maxEntries: 1, maxContentBytes: 4, maxFindings: 1 });
  assert.equal(budget.claimEntry(), true);
  assert.equal(budget.claimEntry(), false);
  assert.equal(budget.claimContent(4), true);
  assert.equal(budget.claimContent(1), false);
  assert.equal(budget.claimFinding(), true);
  assert.equal(budget.claimFinding(), false);
  assert.deepEqual(budget.exhausted, ["maxContentBytes", "maxEntries", "maxFindings"]);
});

test("terminal escapes invisible directional controls", () => {
  for (const code of [0x200b, 0x200e, 0x200f, 0x2060, 0x2066, 0xfeff]) {
    assert.equal(safeText(String.fromCharCode(code)), "\\u" + code.toString(16).padStart(4, "0"));
  }
});
