import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { spawnSync, execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { create } from "tar";
import { runScan } from "../dist/scanner.js";
import { resolveExitCode } from "../dist/scan/exit-code.js";
import { renderTerminal } from "../dist/reports/terminal.js";
import { renderJson } from "../dist/reports/json.js";

const cliPath = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), "reposer-scan-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function cli(...args) {
  const result = spawnSync(process.execPath, [cliPath, ...args], { encoding: "utf8", timeout: 30_000 });
  if (result.error) throw result.error;
  assert.equal(result.signal, null);
  return result;
}

const check = (report, rule, surface = "local") =>
  report.checks.find(c => c.ruleId === rule && c.surface === surface);
const synthetic = "abcdefghijklmnopqrstuvwx123456";
const marker = "-----BEGIN PRIVATE KEY-----";
const block = marker + "\n" + Buffer.from("synthetic fixture only, not key material").toString("base64") + "\n-----END PRIVATE KEY-----\n";

test("empty local directory is complete with explicit non-applicable configuration rule", async t => {
  const dir = await fixture(t);
  const report = await runScan({ target: dir, surfaces: ["local"] });
  assert.equal(check(report, "secrets").status, "pass");
  assert.equal(check(report, "sensitive-files").status, "pass");
  assert.equal(check(report, "configuration").status, "not-applicable");
  assert.equal(report.outcome.complete, true);
  assert.equal(resolveExitCode(report.outcome), 0);
});

test("non-JS directory with no findings exits zero", async t => {
  const dir = await fixture(t);
  await writeFile(path.join(dir, "example.py"), "print(1)");
  const result = cli("scan", dir, "--surface", "local", "--format", "json");
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.outcome.complete, true);
  assert.equal(check(report, "configuration").status, "not-applicable");
});

test("malformed package.json is a rule error, not a tool failure", async t => {
  const dir = await fixture(t);
  await writeFile(path.join(dir, "package.json"), "{");
  const result = cli("scan", dir, "--surface", "local", "--format", "json");
  assert.equal(result.status, 2, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(check(report, "configuration").status, "error");
  assert.equal(report.outcome.hasRuleErrors, true);
  assert.equal(report.outcome.hasToolErrors, false);
  assert.equal(report.outcome.complete, false);
  assert.match(renderTerminal(report), /Could not evaluate package.json/);
});

test("invalid files field is a rule error", async t => {
  const dir = await fixture(t);
  await writeFile(path.join(dir, "package.json"), JSON.stringify({ files: [42] }));
  const report = await runScan({ target: dir, surfaces: ["local"] });
  assert.equal(check(report, "configuration").status, "error");
  assert.equal(resolveExitCode(report.outcome), 2);
});

test("medium configuration finding respects risk threshold", async t => {
  const dir = await fixture(t);
  await writeFile(path.join(dir, "package.json"), JSON.stringify({ name: "fixture", files: ["**/*"] }));
  const high = cli("scan", dir, "--surface", "local", "--format", "json");
  const medium = cli("scan", dir, "--surface", "local", "--format", "json", "--fail-on", "medium");
  assert.equal(high.status, 0);
  assert.equal(medium.status, 1);
  const report = JSON.parse(high.stdout);
  assert.equal(report.outcome.complete, true);
  assert.equal(report.outcome.hasFindings, true);
  assert.equal(report.outcome.thresholdExceeded, false);
  assert.equal(check(report, "configuration").findings[0].rule.ruleId, "CFG-002");
});

test("different findings retain their own rule, risk and location without exporting values", async t => {
  const dir = await fixture(t);
  await writeFile(path.join(dir, "fixture.txt"),
    "header\nconst token = \"" + synthetic + "\";\n-----BEGIN PRIVATE KEY-----\n");
  const report = await runScan({ target: dir, surfaces: ["local"] });
  const findings = check(report, "secrets").findings;
  assert.deepEqual(findings.map(f => f.rule.ruleId).sort(), ["SEC-003", "SEC-005"]);
  const assignment = findings.find(f => f.rule.ruleId === "SEC-003");
  assert.equal(assignment.line, 2);
  assert.equal(assignment.column, 16);
  const terminal = renderTerminal(report);
  assert.match(terminal, /SEC-005 \[medium\]/);
  assert.match(terminal, /SEC-003 \[high\]/);
  assert.ok(!terminal.includes(synthetic));
  assert.ok(!renderJson(report).includes(synthetic));
  assert.equal(resolveExitCode(report.outcome), 1);
});

test("known finding keeps exit one when a Git surface is unavailable", async t => {
  const dir = await fixture(t);
  await writeFile(path.join(dir, "fixture.txt"), block);
  const result = cli("scan", dir, "--surface", "local", "--surface", "committed", "--format", "json");
  assert.equal(result.status, 1, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.outcome.complete, false);
  assert.equal(report.outcome.thresholdExceeded, true);
  assert.equal(report.outcome.hasToolErrors, false);
  assert.equal(check(report, "secrets", "committed").status, "not-checked");
});

test("unreadable-by-limit content prevents a successful complete report", async t => {
  const dir = await fixture(t);
  await writeFile(path.join(dir, "oversize.txt"), "12345");
  const report = await runScan({ target: dir, surfaces: ["local"], limits: { maxFileBytes: 4 } });
  assert.equal(report.outcome.surfacesInspected, true);
  assert.equal(report.outcome.rulesCompleted, false);
  assert.equal(check(report, "secrets").status, "partial");
  assert.equal(check(report, "secrets").skipped[0].path, "oversize.txt");
  assert.equal(resolveExitCode(report.outcome), 2);
});

test("entry budget prevents claiming absent configuration", async t => {
  const dir = await fixture(t);
  await writeFile(path.join(dir, "a.txt"), "a");
  await writeFile(path.join(dir, "b.txt"), "b");
  const report = await runScan({ target: dir, surfaces: ["local"], limits: { maxEntries: 1 } });
  assert.equal(report.outcome.surfacesInspected, false);
  assert.equal(check(report, "configuration").status, "partial");
  assert.equal(resolveExitCode(report.outcome), 2);
});

test("finding budget preserves existing findings and partial status", async t => {
  const dir = await fixture(t);
  await writeFile(path.join(dir, "fixture.txt"), block + block);
  const report = await runScan({ target: dir, surfaces: ["local"], limits: { maxFindings: 1 } });
  const result = check(report, "secrets");
  assert.equal(result.status, "partial");
  assert.equal(result.findings.length, 1);
  assert.equal(report.outcome.complete, false);
  assert.equal(resolveExitCode(report.outcome), 1);
});

test("binary exclusions are explicit policy skips", async t => {
  const dir = await fixture(t);
  await writeFile(path.join(dir, "binary.bin"), Buffer.from([0, 1, 2]));
  const report = await runScan({ target: dir, surfaces: ["local"] });
  const result = check(report, "secrets");
  assert.equal(result.status, "pass");
  assert.equal(result.coverage.filesSkippedByPolicy, 1);
  assert.equal(result.skipped[0].kind, "policy");
  assert.equal(report.outcome.complete, true);
});

test("local sensitive filenames are informational and templates do not trigger filename warnings", async t => {
  const dir = await fixture(t);
  await writeFile(path.join(dir, ".env"), "EXAMPLE=1");
  await writeFile(path.join(dir, ".env.example"), "EXAMPLE=1");
  const report = await runScan({ target: dir, surfaces: ["local"] });
  const findings = check(report, "sensitive-files").findings;
  assert.equal(findings.length, 1);
  assert.equal(findings[0].path, ".env");
  assert.equal(findings[0].rule.risk, "info");
  assert.equal(resolveExitCode(report.outcome), 0);
});

test("CLI rejects invalid requests without misclassifying them as incomplete scans", async t => {
  const dir = await fixture(t);
  const missing = path.join(dir, "missing.tgz");
  for (const args of [
    ["--fail-on", "toString"], ["--surface", "unknown"], ["--surface", "artifact"],
    ["--artifact", missing], ["--artifact", dir], ["--format", "other"],
    ["--unknown"], ["another-target"],
  ]) {
    const result = cli("scan", dir, "--surface", "local", ...args);
    assert.equal(result.status, 3, JSON.stringify(args));
    assert.equal(result.stdout, "");
  }
});

test("duplicate surfaces are deduplicated and warned about", async t => {
  const dir = await fixture(t);
  const result = cli("scan", dir, "--surface", "local", "--surface", "local", "--format", "json");
  assert.equal(result.status, 0);
  assert.match(result.stderr, /Duplicate surfaces removed/);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.requestedSurfaces, ["local"]);
  assert.equal(report.checks.length, 3);
});

test("an explicitly supplied archive is scanned even with explicit local surface", async t => {
  const dir = await fixture(t);
  const source = await fixture(t);
  await mkdir(path.join(source, "package"));
  await writeFile(path.join(source, "package", "release.txt"), "release fixture");
  const file = path.join(source, "release.tgz");
  await create({ cwd: source, file, gzip: true }, ["package/release.txt"]);
  const result = cli("scan", dir, "--surface", "local", "--artifact", file, "--format", "json");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /Artifact surface added/);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.requestedSurfaces, ["local", "artifact"]);
  assert.equal(report.exposure.rows[0].present.artifact, "present");
  assert.equal(report.exposure.rows[0].present.committed, "unknown");
});

test("malformed but existing archive is incomplete rather than invocation error", async t => {
  const dir = await fixture(t);
  const file = path.join(dir, "bad.tar");
  await writeFile(file, "bad archive");
  const result = cli("scan", dir, "--surface", "artifact", "--artifact", file, "--format", "json");
  assert.equal(result.status, 2, result.stderr);
  assert.equal(JSON.parse(result.stdout).outcome.hasToolErrors, false);
});

test("report output never overwrites an existing file", async t => {
  const dir = await fixture(t);
  const file = path.join(dir, "report.json");
  await writeFile(file, "original");
  const result = cli("scan", dir, "--surface", "local", "--format", "json", "--out", file);
  assert.equal(result.status, 3);
  assert.equal(await readFile(file, "utf8"), "original");
});

test("a new report file can be created with no JSON on stdout", async t => {
  const dir = await fixture(t);
  const file = path.join(dir, "report.json");
  const result = cli("scan", dir, "--surface", "local", "--format", "json", "--out", file);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(JSON.parse(await readFile(file, "utf8")).outcome.complete, true);
});

test("terminal output escapes control characters in displayed paths", async t => {
  const dir = await fixture(t);
  const report = await runScan({ target: dir, surfaces: ["local"] });
  const output = renderTerminal({ ...report, target: "fixture\u001b[31m\nfake" });
  assert.ok(!output.includes("\u001b"));
  assert.match(output, /fixture\\u001b\[31m\\u000afake/);
});

test("isolated private key marker is a medium candidate, not critical", async t => {
  const dir = await fixture(t);
  await writeFile(path.join(dir, "fixture.txt"), marker + "\n");
  const report = await runScan({ target: dir, surfaces: ["local"] });
  const result = check(report, "secrets");
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].rule.ruleId, "SEC-005");
  assert.equal(result.findings[0].rule.risk, "medium");
  assert.equal(resolveExitCode(report.outcome), 0);
});

test("complete synthetic private key block remains a critical candidate", async t => {
  const dir = await fixture(t);
  await writeFile(path.join(dir, "fixture.txt"), block.replaceAll("\n", "\r\n"));
  const report = await runScan({ target: dir, surfaces: ["local"] });
  const result = check(report, "secrets");
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].rule.ruleId, "SEC-002");
  assert.equal(result.findings[0].rule.risk, "critical");
  assert.equal(resolveExitCode(report.outcome), 1);
  assert.ok(!renderJson(report).includes(Buffer.from("synthetic fixture only, not key material").toString("base64")));
});

test("incomplete or mismatched blocks remain visible as candidates", async t => {
  const dir = await fixture(t);
  await writeFile(path.join(dir, "fixture.txt"), block.replace("END PRIVATE", "END RSA PRIVATE"));
  const report = await runScan({ target: dir, surfaces: ["local"] });
  assert.equal(check(report, "secrets").findings[0].rule.ruleId, "SEC-005");
});

test("findings are grouped by rule and location across surfaces without losing raw occurrences", async t => {
  const dir = await fixture(t);
  const git = (...args) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  git("init", "-q");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("config", "commit.gpgsign", "false");
  git("config", "core.autocrlf", "false");
  await writeFile(path.join(dir, "fixture.txt"), marker + "\n");
  git("add", ".");
  git("commit", "-qm", "fixture");
  await writeFile(path.join(dir, "fixture.txt"), marker + "\r\n");
  const report = await runScan({ target: dir });
  assert.equal(report.outcome.complete, true);
  assert.equal(report.summary.findings, 3);
  assert.equal(report.findingGroups.length, 1);
  assert.deepEqual(report.findingGroups[0].surfaces, ["local", "staged", "committed"]);
  assert.equal(report.findingGroups[0].occurrences, 3);
  assert.equal(report.exposure.rows[0].comparisons[0].relation, "line-endings-only");
  assert.match(renderTerminal(report), /\[local, staged, committed\]/);
  for (const surface of report.requestedSurfaces) {
    assert.ok(report.metrics.collectors[surface].durationMs >= 0);
    assert.equal(report.metrics.collectors[surface].entries, 1);
  }
  assert.ok(report.metrics.totalMs >= report.metrics.rulesMs);
  assert.ok(report.metrics.analysisMs >= 0);
});
