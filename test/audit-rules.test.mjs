import { test } from "node:test";
import assert from "node:assert/strict";
import { auditCases, cases, r1Cases, r34Cases } from "../scripts/evaluation-cases.mjs";
import { runSecretsRule } from "../dist/rules/secrets.js";
import { ScanBudget } from "../dist/scan/budget.js";

for (const item of [...auditCases, ...r1Cases, ...r34Cases, cases.find(c => c.id === "assignment-json")]) {
  test("audit candidate fixture: " + item.id, async () => {
    const data = Buffer.from(item.text);
    const surface = item.surface ?? "local";
    const inv = {
      surface, entries: [{ path: item.path, kind: "file", surface, size: data.length }],
      skippedByPolicy: [], skippedUnintentionally: [],
      reader: { async read() { return { status: "read", data: Uint8Array.from(data) }; } },
    };
    const result = await runSecretsRule(inv, new ScanBudget());
    assert.deepEqual(result.findings.map(f => f.rule.ruleId).sort(), item.expected);
    assert.ok(["pass", "fail"].includes(result.status));
    assert.ok(!JSON.stringify(result.findings).includes(item.text));
    for (const finding of result.findings) assert.ok(finding.line > 0 && finding.column > 0);
  });
}
