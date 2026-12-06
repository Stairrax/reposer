import assert from "node:assert/strict";
import { cases as baselineCases, auditCases, r1Cases, r34Cases } from "./evaluation-cases.mjs";
import { ScanBudget } from "../dist/scan/budget.js";
import { runSecretsRule } from "../dist/rules/secrets.js";
import { runSensitiveFilesRule } from "../dist/rules/sensitive-files.js";
import { runConfigurationRule } from "../dist/rules/configuration.js";

const dataset = process.argv.includes("--r34") ? "audit-r34" : process.argv.includes("--r1") ? "audit-r1" : process.argv.includes("--audit") ? "audit-1" : 1;
const cases = dataset === "audit-r34" ? r34Cases : dataset === "audit-r1" ? r1Cases : dataset === "audit-1" ? auditCases : baselineCases;
const ruleIds = ["SEC-001", "SEC-002", "SEC-003", "SEC-004", "SEC-005", "SF-001", "SF-002", "CFG-001", "CFG-002"];
const rules = [runSecretsRule, runSensitiveFilesRule, runConfigurationRule];

function stats(tp, fp, fn, tn) {
  const ratio = (a, b) => b === 0 ? null : a / b;
  return { tp, fp, fn, tn, precision: ratio(tp, tp + fp), recall: ratio(tp, tp + fn),
    falsePositiveRate: ratio(fp, fp + tn), f1: ratio(2 * tp, 2 * tp + fp + fn) };
}

const results = [];
assert.equal(new Set(cases.map(c => c.id)).size, cases.length);
for (const item of cases) {
  const surface = item.surface ?? "local";
  const data = Buffer.from(item.text);
  const inv = {
    surface, entries: [{ path: item.path, kind: "file", surface, size: data.length }],
    skippedByPolicy: [], skippedUnintentionally: [],
    reader: { async read(name) {
      return name === item.path ? { status: "read", data: Uint8Array.from(data) }
        : { status: "unavailable", reason: "Unknown fixture path" };
    } },
  };
  const budget = new ScanBudget();
  const checks = [];
  for (const rule of rules) checks.push(await rule(inv, budget));
  assert.ok(checks.every(c => ["pass", "fail", "not-applicable"].includes(c.status)), item.id);
  const actual = [...new Set(checks.flatMap(c => c.findings.map(f => f.rule.ruleId)))].sort();
  const expected = [...new Set(item.expected)].sort();
  assert.ok([...actual, ...expected].every(id => ruleIds.includes(id)), item.id);
  results.push({ id: item.id, expected, actual,
    missed: expected.filter(id => !actual.includes(id)),
    unexpected: actual.filter(id => !expected.includes(id)) });
}

const perRule = Object.fromEntries(ruleIds.map(id => {
  let tp = 0, fp = 0, fn = 0, tn = 0;
  for (const row of results) {
    const expected = row.expected.includes(id);
    const actual = row.actual.includes(id);
    if (expected && actual) tp++;
    else if (actual) fp++;
    else if (expected) fn++;
    else tn++;
  }
  return [id, stats(tp, fp, fn, tn)];
}));
const totals = Object.values(perRule).reduce((a, b) => ({
  tp: a.tp + b.tp, fp: a.fp + b.fp, fn: a.fn + b.fn, tn: a.tn + b.tn,
}), { tp: 0, fp: 0, fn: 0, tn: 0 });
const negative = results.filter(r => r.expected.length === 0);
const falseAlarmCases = negative.filter(r => r.actual.length > 0).length;
console.log("EVALUATION_RESULT " + JSON.stringify({
  datasetVersion: dataset, cases: results.length, rules: ruleIds.length,
  exactMatches: results.filter(r => !r.missed.length && !r.unexpected.length).length,
  micro: stats(totals.tp, totals.fp, totals.fn, totals.tn),
  negativeCases: negative.length, falseAlarmCases,
  negativeCaseFalseAlarmRate: negative.length ? falseAlarmCases / negative.length : null,
  perRule, differences: results.filter(r => r.missed.length || r.unexpected.length),
}));
