import { test } from "node:test";
import assert from "node:assert/strict";
import { buildScanPlan } from "../dist/scan/plan.js";
import { buildScanOutcome } from "../dist/analysis/coverage.js";
import { resolveExitCode } from "../dist/scan/exit-code.js";

const reader = { async read() { return { status: "unavailable", reason: "fixture" }; } };
const inventory = (surface = "local", extra = {}) => ({
  surface, entries: [], skippedByPolicy: [], skippedUnintentionally: [], reader, ...extra,
});
const entry = { surface: "local", path: "example.txt", kind: "file" };
const coverage = (filesSeen = 0, filesApplicable = 0, filesScanned = 0, extra = {}) => ({
  filesSeen, filesApplicable, filesScanned,
  filesSkippedByPolicy: 0, filesSkippedUnintentionally: 0, ...extra,
});
const check = (status = "pass", extra = {}) => ({
  surface: "local", ruleId: "secrets", status, findings: [], coverage: coverage(), durationMs: 0,
  ...(["partial", "not-checked", "error"].includes(status) ? { reason: "fixture" } : {}), ...extra,
});
const finding = risk => ({
  rule: { ruleId: "FIXTURE", title: "Synthetic finding", category: "configuration", risk,
    explanation: "Synthetic", recommendation: "Review" },
  surface: "local", path: "example.txt",
});
const run = (extra = {}) => buildScanOutcome({
  plan: buildScanPlan(["local"], ["secrets"]),
  inventories: [inventory()], checks: [check()], failOn: "high", ...extra,
});

test("valid empty scope completes without findings", () => {
  const result = run();
  assert.equal(result.complete, true);
  assert.equal(result.hasFindings, false);
  assert.equal(resolveExitCode(result), 0);
});

test("not-applicable is complete", () => {
  assert.equal(resolveExitCode(run({ checks: [check("not-applicable")] })), 0);
});

test("known malformed input is incomplete, not an internal error", () => {
  const result = run({ checks: [check("error")] });
  assert.equal(result.hasRuleErrors, true);
  assert.equal(result.hasToolErrors, false);
  assert.equal(result.rulesCompleted, false);
  assert.equal(resolveExitCode(result), 2);
});

test("content skip makes a rule partial, not inventory incomplete", () => {
  const result = run({
    inventories: [inventory("local", { entries: [entry] })],
    checks: [check("partial", { coverage: coverage(1, 1, 0, { filesSkippedUnintentionally: 1 }) })],
  });
  assert.equal(result.surfacesInspected, true);
  assert.equal(result.rulesCompleted, false);
  assert.equal(resolveExitCode(result), 2);
});

test("unintended inventory omission prevents complete", () => {
  const result = run({ inventories: [inventory("local", {
    skippedUnintentionally: [{ path: "unknown", reason: "unreadable" }],
  })] });
  assert.equal(result.surfacesInspected, false);
  assert.equal(resolveExitCode(result), 2);
});

test("documented policy exclusions do not invalidate inventory completion", () => {
  const result = run({ inventories: [inventory("local", {
    skippedByPolicy: [{ path: "ignored", reason: "policy", scope: "subtree" }],
  })] });
  assert.equal(result.complete, true);
});

test("unavailable surface returns incomplete with an explicit not-checked result", () => {
  const result = run({ inventories: [inventory("local", { unavailableReason: "unavailable" })],
    checks: [check("not-checked")] });
  assert.equal(result.hasToolErrors, false);
  assert.equal(result.surfacesInspected, false);
  assert.equal(resolveExitCode(result), 2);
});

test("missing planned check is an internal contract error", () => {
  const result = run({ plan: buildScanPlan(["local"], ["secrets", "configuration"]) });
  assert.equal(result.rulesCompleted, false);
  assert.equal(result.toolErrors.some(e => e.code === "MISSING_CHECK"), true);
  assert.equal(resolveExitCode(result), 3);
});

test("no checks cannot pass", () => {
  assert.equal(resolveExitCode(run({ checks: [] })), 3);
});

test("duplicate and unexpected checks cannot satisfy a plan", () => {
  for (const checks of [[check(), check()], [check(), check("pass", { ruleId: "unknown" })]]) {
    assert.equal(resolveExitCode(run({ checks })), 3);
  }
});

test("missing and duplicate inventory records are contract errors", () => {
  for (const inventories of [[], [inventory(), inventory()]]) {
    assert.equal(resolveExitCode(run({ inventories })), 3);
  }
});

test("duplicate paths are contract errors", () => {
  const result = run({ inventories: [inventory("local", { entries: [entry, entry] })],
    checks: [check("pass", { coverage: coverage(2, 2, 2) })] });
  assert.equal(resolveExitCode(result), 3);
});

test("false pass with an unintentional content skip is rejected", () => {
  const result = run({ inventories: [inventory("local", { entries: [entry] })],
    checks: [check("pass", { coverage: coverage(1, 1, 0, { filesSkippedUnintentionally: 1 }) })] });
  assert.equal(resolveExitCode(result), 3);
});

test("finding below policy threshold does not make a completed scan fail", () => {
  const result = run({ inventories: [inventory("local", { entries: [entry] })],
    checks: [check("fail", { findings: [finding("medium")], coverage: coverage(1, 1, 1) })] });
  assert.equal(result.complete, true);
  assert.equal(result.hasFindings, true);
  assert.equal(result.thresholdExceeded, false);
  assert.equal(resolveExitCode(result), 0);
});

test("threshold finding retains priority when coverage is incomplete", () => {
  const result = run({ plan: buildScanPlan(["local", "committed"], ["secrets"]),
    inventories: [inventory("local", { entries: [entry] }), inventory("committed", { unavailableReason: "git unavailable" })],
    checks: [check("fail", { findings: [finding("critical")], coverage: coverage(1, 1, 1) }),
      check("not-checked", { surface: "committed" })] });
  assert.equal(result.complete, false);
  assert.equal(result.thresholdExceeded, true);
  assert.equal(result.hasToolErrors, false);
  assert.equal(resolveExitCode(result), 1);
});

test("partial check retains findings and threshold signal", () => {
  const result = run({
    inventories: [inventory("local", { entries: [entry, { ...entry, path: "other.txt" }] })],
    checks: [check("partial", { findings: [finding("critical")],
      coverage: coverage(2, 2, 1, { filesSkippedUnintentionally: 1 }) })],
  });
  assert.equal(result.complete, false);
  assert.equal(resolveExitCode(result), 1);
});

test("internal error has priority over confirmed findings", () => {
  const result = run({ inventories: [inventory("local", { entries: [entry] })],
    checks: [check("fail", { findings: [finding("critical")], coverage: coverage(1, 1, 1) })],
    toolErrors: [{ code: "INTERNAL_FAILURE" }] });
  assert.equal(result.thresholdExceeded, true);
  assert.equal(result.complete, false);
  assert.equal(resolveExitCode(result), 3);
});

test("invalid plans are rejected before execution", () => {
  assert.throws(() => buildScanPlan([], ["secrets"]));
  assert.throws(() => buildScanPlan(["local", "local"], ["secrets"]));
  assert.throws(() => buildScanPlan(["unknown"], ["secrets"]));
  assert.throws(() => buildScanPlan(["local"], []));
  assert.throws(() => buildScanPlan(["local"], ["secrets", "secrets"]));
});

test("omitted planned combination cannot be treated as complete", () => {
  const plan = buildScanPlan(["local"], ["secrets", "configuration"]);
  const result = run({ plan: { ...plan, checks: [plan.checks[0]] } });
  assert.equal(result.hasToolErrors, true);
  assert.equal(result.complete, false);
});

test("exit-code priority covers all boolean combinations", () => {
  for (const hasToolErrors of [false, true])
    for (const thresholdExceeded of [false, true])
      for (const complete of [false, true]) {
        const expected = hasToolErrors ? 3 : thresholdExceeded ? 1 : complete ? 0 : 2;
        assert.equal(resolveExitCode({ ...run(), hasToolErrors, thresholdExceeded, complete }), expected);
      }
});

test("invalid risk threshold and invalid check status are tool errors", () => {
  assert.equal(resolveExitCode(run({ failOn: "unknown" })), 3);
  assert.equal(resolveExitCode(run({ checks: [check("unknown")] })), 3);
});

test("invalid finding risk or surface cannot establish valid coverage", () => {
  for (const bad of [finding("unknown"), { ...finding("high"), surface: "committed" }]) {
    const outcome = run({ inventories: [inventory("local", { entries: [entry] })],
      checks: [check("fail", { findings: [bad], coverage: coverage(1, 1, 1) })] });
    assert.equal(outcome.hasToolErrors, true);
    assert.equal(resolveExitCode(outcome), 3);
  }
});
