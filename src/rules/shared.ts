import { performance } from "node:perf_hooks";
import type { CheckResult, CheckStatus, Finding, RuleCoverage, RuleSkip, SurfaceInventory } from "../types.js";
import type { ScanBudget } from "../scan/budget.js";

type Counts = { -readonly [K in keyof RuleCoverage]: RuleCoverage[K] };

export class RuleRun {
  readonly coverage: Counts;
  readonly findings: Finding[] = [];
  readonly skipped: RuleSkip[] = [];
  private skippedDetailsOmitted = 0;
  readonly started = performance.now();

  constructor(readonly ruleId: string, readonly inventory: SurfaceInventory,
    readonly budget: ScanBudget, applicable: number) {
    this.coverage = {
      filesSeen: inventory.entries.length,
      filesApplicable: applicable,
      filesScanned: 0,
      filesSkippedByPolicy: 0,
      filesSkippedUnintentionally: 0,
    };
  }

  add(finding: Finding): boolean {
    if (!this.budget.claimFinding()) return false;
    this.findings.push(finding);
    return true;
  }

  skip(path: string, kind: RuleSkip["kind"], reason: string): void {
    if (this.skipped.length < 1000) this.skipped.push({ path, kind, reason });
    else this.skippedDetailsOmitted++;
    if (kind === "policy") this.coverage.filesSkippedByPolicy++;
    else this.coverage.filesSkippedUnintentionally++;
  }

  finish(explicit?: CheckStatus, reason?: string): CheckResult {
    const status = explicit ?? (
      this.coverage.filesSkippedUnintentionally > 0 ||
      this.inventory.skippedUnintentionally.length > 0 ? "partial" :
      this.findings.length > 0 ? "fail" : "pass"
    );
    const message = reason ?? (status === "partial" ? "Some required data was not inspected" : undefined);
    return {
      ruleId: this.ruleId, surface: this.inventory.surface, status,
      findings: this.findings, coverage: this.coverage, skipped: this.skipped,
      skippedDetailsOmitted: this.skippedDetailsOmitted,
      durationMs: Math.max(0, performance.now() - this.started),
      ...(message === undefined ? {} : { reason: message }),
    };
  }
}
