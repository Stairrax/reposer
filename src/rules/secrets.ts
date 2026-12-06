import { TextDecoder } from "node:util";
import type { CheckResult, RuleExplanation, SurfaceInventory } from "../types.js";
import type { ScanBudget } from "../scan/budget.js";
import { RuleRun } from "./shared.js";

interface Pattern {
  rule: RuleExplanation;
  expression: RegExp;
  group?: number;
}

const patterns: readonly Pattern[] = [
  {
    rule: {
      ruleId: "SEC-001", title: "AWS access key ID candidate", category: "secret", risk: "medium",
      explanation: "The text resembles an AWS access key identifier. An identifier alone is not proof of usable credentials.",
      recommendation: "Review the assignment and rotate credentials if any actual secret was exposed.",
    },
    expression: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/gd,
  },
  {
    rule: {
      ruleId: "SEC-002", title: "Private key marker", category: "secret", risk: "critical",
      explanation: "A private-key PEM marker was found. The scanner has not validated whether a complete or usable key is present.",
      recommendation: "Inspect privately, exclude real private keys from distributed files and rotate any exposed key.",
    },
    expression: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/gd,
  },
  {
    rule: {
      ruleId: "SEC-003", title: "Credential-like assignment", category: "secret", risk: "high",
      explanation: "A credential-like name is assigned a long quoted token-shaped value. This is a format heuristic, not an entropy or validity test.",
      recommendation: "Review the assignment privately and move actual credentials to an appropriate secret store.",
    },
    expression: /\b(?:password|passwd|secret|token|api[_-]?key)\s*[:=]\s*["']([A-Za-z0-9_-]{24,})["']/gid,
    group: 1,
  },
  {
    rule: {
      ruleId: "SEC-004", title: "GitHub token candidate", category: "secret", risk: "critical",
      explanation: "The text resembles a GitHub access token. No network request or credential validation was performed.",
      recommendation: "Review privately, revoke any real exposed token and use a least-privilege replacement.",
    },
    expression: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})\b/gd,
  },
];

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function textOf(data: Uint8Array): string | null {
  if (data.includes(0)) return null;
  try { return decoder.decode(data); } catch { return null; }
}

export async function runSecretsRule(inv: SurfaceInventory, budget: ScanBudget): Promise<CheckResult> {
  const run = new RuleRun("secrets", inv, budget, inv.entries.length);
  if (inv.unavailableReason !== undefined) return run.finish("not-checked", inv.unavailableReason);

  for (const entry of inv.entries) {
    if (entry.kind !== "file") {
      run.skip(entry.path, "policy", "Only regular file contents are inspected");
      continue;
    }
    if (budget.remainingMs === 0) {
      run.skip(entry.path, "unintentional", "Scan deadline reached");
      continue;
    }
    const result = await inv.reader.read(entry.path);
    if (result.status !== "read") {
      run.skip(entry.path, result.status === "policy-skip" ? "policy" : "unintentional", result.reason);
      continue;
    }
    const text = textOf(result.data);
    if (text === null) {
      run.skip(entry.path, "policy", "Non-UTF-8 or binary content excluded by text-rule policy");
      continue;
    }

    let complete = true;
    for (const pattern of patterns) {
      let line = 1;
      let cursor = 0;
      let lastNewline = -1;
      for (const match of text.matchAll(pattern.expression)) {
        const start = match.indices?.[pattern.group ?? 0]?.[0] ?? match.index;
        while (cursor < start) {
          if (text.charCodeAt(cursor) === 10) {
            line++;
            lastNewline = cursor;
          }
          cursor++;
        }
        if (!run.add({ rule: pattern.rule, surface: inv.surface, path: entry.path,
          line, column: start - lastNewline })) {
          complete = false;
          break;
        }
      }
      if (!complete || budget.remainingMs === 0) {
        complete = false;
        break;
      }
    }
    if (complete) run.coverage.filesScanned++;
    else run.skip(entry.path, "unintentional", "Finding or time budget reached during text inspection");
  }

  return run.finish();
}
