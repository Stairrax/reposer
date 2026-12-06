import type { FindingGroup, ScanReport } from "../types.js";
import { BoundedText, MAX_REPORT_BYTES } from "./bounded.js";
import { resolveExitCode } from "../scan/exit-code.js";

export function safeText(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g,
    char => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"));
}

export function renderTerminal(report: ScanReport, maxBytes = MAX_REPORT_BYTES): string {
  const output = new BoundedText(maxBytes);
  let first = true;
  function push(...lines: string[]): void {
    for (const line of lines) {
      if (!first) output.append("\n");
      first = false;
      output.append(line);
    }
  }
  push("reposer scan", "Target: " + safeText(report.target), "", "Inventory coverage");
  for (const surface of report.requestedSurfaces) {
    const reason = report.summary.skippedSurfaces[surface];
    push("  " + surface + ": " + (reason ? "INCOMPLETE — " + safeText(reason) : "INSPECTED"));
    const timing = report.metrics.collectors[surface];
    if (timing) push("    " + timing.entries + " entries; " + timing.durationMs.toFixed(1) + " ms" +
      (timing.gitCommands ? "; " + timing.gitCommands + " Git commands" : ""));
    const skipped = report.exposure.unchecked[surface];
    for (const [label, items] of [["policy", skipped.byPolicy], ["unintentional", skipped.unintentionally]] as const) {
      if (items.length) push("    " + label + " inventory skips: " + items.length);
      for (const item of items.slice(0, 20)) push("      " + safeText(item.path) + ": " + safeText(item.reason));
      if (items.length > 20) push("      More entries omitted; use --format json");
    }
  }

  push("", "Rule coverage");
  for (const check of report.checks) {
    const c = check.coverage;
    push("  " + check.surface + "/" + check.ruleId + ": " + check.status.toUpperCase() +
      " (" + c.filesScanned + "/" + c.filesApplicable + " applicable; " +
      c.filesSkippedByPolicy + " policy, " + c.filesSkippedUnintentionally + " unintentional skips)");
    if (check.reason) push("    " + safeText(check.reason));
    for (const item of (check.skipped ?? []).slice(0, 20)) {
      push("    " + item.kind + ": " + safeText(item.path) + " — " + safeText(item.reason));
    }
    if ((check.skipped?.length ?? 0) > 20) push("    More skipped entries omitted; use --format json");
    if (check.skippedDetailsOmitted) push("    " + check.skippedDetailsOmitted + " additional skip details omitted in all formats");
  }

  const grouped = new Map<string, FindingGroup[]>();
  for (const finding of report.findingGroups) {
    const list = grouped.get(finding.rule.ruleId) ?? [];
    list.push(finding);
    grouped.set(finding.rule.ruleId, list);
  }
  push("", "Findings");
  if (!grouped.size) push(report.outcome.complete ? "  No findings within the inspected scope." : "  No findings in the inspected portions; scan incomplete.");
  for (const [id, findings] of grouped) {
    const rule = findings[0]!.rule;
    push("  " + safeText(id) + " [" + rule.risk + "] " + safeText(rule.title));
    push("    " + safeText(rule.explanation), "    Fix: " + safeText(rule.recommendation));
    for (const finding of findings) {
      const location = finding.line === undefined ? "" : ":" + finding.line + ":" + (finding.column ?? 1);
      push("    [" + finding.surfaces.join(", ") + "] " + safeText(finding.path) + location + " (" + finding.occurrences + " occurrences)");
    }
  }

  const comparisons = { same: 0, "line-endings-only": 0, different: 0, unknown: 0 };
  for (const row of report.exposure.rows) for (const comparison of row.comparisons) comparisons[comparison.relation]++;
  push("", "Content comparisons", "  Byte-identical: " + comparisons.same,
    "  LF/CRLF only (bytes differ): " + comparisons["line-endings-only"],
    "  Other byte differences: " + comparisons.different, "  Unknown: " + comparisons.unknown);
  const interesting = report.exposure.rows.filter(row => row.notes.length > 0);
  if (interesting.length) {
    push("", "Exposure transitions");
    for (const row of interesting.slice(0, 50)) {
      push("  " + safeText(row.path));
      for (const note of row.notes) push("    " + safeText(note));
    }
    if (interesting.length > 50) push("  More transitions omitted; use --format json");
  }
  if (report.metrics.budget.exhausted.length) push("Budget restrictions: " + report.metrics.budget.exhausted.join(", "));
  for (const error of report.outcome.toolErrors) push("Tool error: " + safeText(error.code));
  push("", "Summary", "  Findings: " + report.summary.findings + " occurrences at " + report.findingGroups.length + " rule/location groups",
    "  Timing: " + report.metrics.totalMs.toFixed(1) + " ms total; " + report.metrics.rulesMs.toFixed(1) + " ms rules; " + report.metrics.analysisMs.toFixed(1) + " ms analysis",
    "  Complete: " + (report.outcome.complete ? "yes" : "no"),
    "  Fail-on: " + report.outcome.failOn,
    "  Threshold exceeded: " + (report.outcome.thresholdStatus === "unknown" ? "unknown (scan incomplete)" : report.outcome.thresholdExceeded ? "yes" : "no"),
    "  Exit code: " + resolveExitCode(report.outcome));
  return output.finish();
}
