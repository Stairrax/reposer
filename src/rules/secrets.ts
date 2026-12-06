import { TextDecoder } from "node:util";
import type { CheckResult, RuleExplanation, SurfaceInventory } from "../types.js";
import type { ScanBudget } from "../scan/budget.js";
import { RuleRun } from "./shared.js";

interface Pattern {
  rule: RuleExplanation;
  expression: RegExp;
  group?: number;
  accept?: (match: RegExpMatchArray) => boolean;
  appliesTo?: (path: string) => boolean;
  classify?: (text: string, match: RegExpMatchArray) => RuleExplanation;
}

const privateBlock: RuleExplanation = {
  ruleId: "SEC-002", title: "Private key block candidate", category: "secret", risk: "critical",
  explanation: "Matching private-key boundaries enclose a plausible encoded body. The scanner has not established that the key is usable.",
  recommendation: "Inspect privately, exclude real private keys from distributed files and rotate any exposed key.",
};

const privateMarker: RuleExplanation = {
  ruleId: "SEC-005", title: "Isolated or incomplete private key marker", category: "secret", risk: "medium",
  explanation: "A private-key boundary was found without a supported complete encoded block. It may be a fixture, documentation or incomplete key material.",
  recommendation: "Review privately; do not treat a marker alone as proof of a leaked key.",
};

function classifyPrivateKey(text: string, match: RegExpMatchArray): RuleExplanation {
  const end = match.index! + match[0].length;
  const label = match[1];
  if (!label || (text[end] !== "\n" && text.slice(end, end + 2) !== "\r\n")) return privateMarker;
  const limit = Math.min(text.length, end + 65_536);
  let cursor = end + (text[end] === "\r" ? 2 : 1);
  let encoded = 0;
  let padded = false;
  let legacyHeader = 0;
  const footer = "-----END " + label + "-----";
  while (cursor < limit) {
    const next = text.indexOf("\n", cursor);
    const lineEnd = next === -1 ? text.length : next;
    if (lineEnd > limit || lineEnd - cursor > 1024) return privateMarker;
    const line = text.slice(cursor, lineEnd).replace(/\r$/, "");
    if (encoded === 0 && legacyHeader === 0 && line === "Proc-Type: 4,ENCRYPTED") {
      legacyHeader = 1;
      cursor = lineEnd + 1;
      continue;
    }
    if (legacyHeader === 1 || legacyHeader === 2) {
      if (legacyHeader === 1 && /^DEK-Info: [A-Za-z0-9-]+,[A-Fa-f0-9]+$/.test(line)) legacyHeader = 2;
      else if (legacyHeader === 2 && line === "") legacyHeader = 3;
      else return privateMarker;
      cursor = lineEnd + 1;
      continue;
    }
    if (line === footer) {
      return encoded >= 32 && encoded % 4 === 0 ? privateBlock : privateMarker;
    }
    if (padded || !/^[A-Za-z0-9+/]+={0,2}$/.test(line)) return privateMarker;
    encoded += line.length;
    padded = line.endsWith("=");
    cursor = lineEnd + 1;
  }
  return privateMarker;
}

const assignmentRule: RuleExplanation = {
  ruleId: "SEC-003", title: "Credential-like assignment", category: "secret", risk: "high",
  explanation: "A credential-like name is assigned a long token-shaped value. This is a format heuristic, not an entropy or validity test.",
  recommendation: "Review the assignment privately and move actual credentials to an appropriate secret store.",
};

function credentialName(match: RegExpMatchArray): boolean {
  const name = match[2]?.toLowerCase() ?? "";
  const parts = name.split(/[_-]+/).filter(Boolean);
  if (parts.at(-1) === "value") parts.pop();
  return ["password", "passwd", "passphrase", "secret", "token", "apikey"].includes(parts.at(-1) ?? "") ||
    parts.slice(-2).join("_") === "api_key" ||
    parts.slice(-3).join("_") === "secret_access_key";
}

function dockerfilePath(path: string): boolean {
  const name = path.split("/").at(-1)?.toLowerCase() ?? "";
  return name === "dockerfile" || name.startsWith("dockerfile.") || name.endsWith(".dockerfile");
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
    rule: privateMarker,
    expression: /-----BEGIN ((?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY)-----/gd,
    classify: classifyPrivateKey,
  },
  {
    rule: assignmentRule,
    expression: /(?<![A-Za-z0-9_-])(["']?)([A-Za-z_][A-Za-z0-9_-]{0,127})\1[ \t]*[:=][ \t]*(["'])([A-Za-z0-9_+./=-]{24,})\3/gd,
    group: 4,
    accept: credentialName,
  },
  {
    rule: assignmentRule,
    expression: /^[ \t]*(?:export[ \t]+)?(["']?)([A-Za-z_][A-Za-z0-9_-]{0,127})\1[ \t]*[:=][ \t]*([A-Za-z0-9_+./=-]{24,})(?:[ \t]+[#;][^\r\n]*)?[ \t]*\r?$/gmd,
    group: 3,
    accept: credentialName,
  },
  {
    rule: assignmentRule,
    expression: /^[ \t]*ENV[ \t]+(["']?)([A-Za-z_][A-Za-z0-9_-]{0,127})\1[ \t]*=[ \t]*([A-Za-z0-9_+./=-]{24,})[ \t]*\r?$/gimd,
    group: 3,
    accept: credentialName,
    appliesTo: dockerfilePath,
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
      if (pattern.appliesTo && !pattern.appliesTo(entry.path)) continue;
      let line = 1;
      let cursor = 0;
      let lastNewline = -1;
      for (const match of text.matchAll(pattern.expression)) {
        if (pattern.accept && !pattern.accept(match)) continue;
        const start = match.indices?.[pattern.group ?? 0]?.[0] ?? match.index;
        while (cursor < start) {
          if (text.charCodeAt(cursor) === 10) {
            line++;
            lastNewline = cursor;
          }
          cursor++;
        }
        if (!run.add({ rule: pattern.classify?.(text, match) ?? pattern.rule, surface: inv.surface, path: entry.path,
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
